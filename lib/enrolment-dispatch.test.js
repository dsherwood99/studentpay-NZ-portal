import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDelivery,
  CLAIM_STALE_MS,
  claimForSend,
  createMemoryDeliveryStore,
  createSalesforceTaskStore,
  UNKNOWN_SEND_OUTCOME,
} from './enrolment-delivery.js';
import {
  dispatchAuthorized,
  dispatchConfirmedEnrolmentEmails,
  deliverConfirmedEnrolment,
  resendNotification,
} from './enrolment-dispatch.js';
import {
  canaryRecipient,
  createRecordingTransport,
  createSalesforceEmailTransport,
  deliveryDestination,
  isHistoricalEnrolment,
  parseEmailSimpleResult,
} from './enrolment-email.js';
import {
  decideEmail,
  enrolmentFromSalesforce,
  normaliseProviderCode,
  SELF_ENROL,
  SIGNED_STAGE,
} from './enrolment-notifications.js';

const admin = {
  ok: true,
  role: 'admin',
  providerName: '',
};

const liveEnv = {
  NZ_ENROLMENT_EMAIL: 'live',
  NZ_ENROLMENT_EMAIL_SINCE: '2026-12-09T00:00:00.000Z',
  NZ_ENROLMENT_RECIPIENTS_BELA: 'enrolments@bela.example',
  NZ_ENROLMENT_RECIPIENTS_OCA: 'enrolments@oca.example',
  NZ_ENROLMENT_RECIPIENTS_OLI: 'office@oli.example',
};

const canaryEnv = {
  ...liveEnv,
  NZ_ENROLMENT_EMAIL: 'canary',
  NZ_ENROLMENT_CANARY_RECIPIENT: 'support@studentpay.co.nz',
};

function enrolment(overrides = {}) {
  const providerCode = overrides.providerCode || 'OLI_NZ';
  const opportunityId = overrides.opportunityId || '006RE00000new000AAA';
  return {
    eventId: `self_enrol_confirmed:${providerCode}:${opportunityId}`,
    opportunityId,
    providerCode,
    providerName: 'Online Learning Institute',
    courseName: 'Sample Online Course',
    planNumber: 'PLN-NEW',
    activatedAt: '2026-12-09T02:00:00.000Z',
    confirmedAt: overrides.confirmedAt || overrides.activatedAt || '2026-12-09T02:00:00.000Z',
    recipientEmail: 'office@oli.example',
    email: 'student@example.edu',
    ...overrides,
  };
}

function countingStore(store, writes) {
  const wrap = (name) => async (...args) => {
    writes.push(name);
    return store[name](...args);
  };

  return {
    get: (...args) => store.get(...args),
    insert: wrap('insert'),
    save: wrap('save'),
    compareAndSwap: wrap('compareAndSwap'),
    listByEventIds: (...args) => store.listByEventIds(...args),
  };
}

test('Bela, OCA and OLI recipients are validated against the enrolment provider', () => {
  assert.equal(normaliseProviderCode('BELA_NZ'), 'BELA');
  assert.equal(normaliseProviderCode('', 'Online Courses Australia'), 'OCA');
  assert.equal(normaliseProviderCode('OLI_NZ', 'Online Learning Institute'), 'OLI');

  const bela = decideEmail({
    providerCode: 'BELA_NZ',
    providerName: 'Bela Beauty College',
    studentEmail: 'payer@bela.example',
  }, liveEnv);
  assert.equal(bela.status, 'ready');
  assert.equal(bela.recipient, 'enrolments@bela.example');

  const oca = decideEmail({
    providerName: 'Online Courses Australia',
    recipient: 'enrolments@oca.example',
    studentEmail: 'payer@oca.example',
  }, liveEnv);
  assert.equal(oca.status, 'ready');
  assert.equal(oca.recipient, 'enrolments@oca.example');

  const oli = decideEmail({
    providerCode: 'OLI_NZ',
    providerName: 'Online Learning Institute',
    recipient: 'office@oli.example',
    studentEmail: 'taylor.morgan@example.edu',
  }, liveEnv);
  assert.equal(oli.status, 'ready');

  assert.equal(decideEmail({
    providerCode: 'OLI_NZ',
    recipient: 'other@example.edu',
  }, liveEnv).status, 'held');

  assert.equal(decideEmail({
    providerCode: 'BELA_NZ',
    recipient: 'payer@bela.example',
    studentEmail: 'payer@bela.example',
  }, liveEnv).reason, 'Payer emails are excluded.');
});

test('OLI sends one Salesforce message to both approved recipients', async () => {
  const first = 'keenan@oli.example';
  const second = 'tom@oli.example';
  const env = {
    ...liveEnv,
    NZ_ENROLMENT_RECIPIENTS_OLI: `${first},${second}`,
    NZ_ENROLMENT_RECIPIENT_MODE_OLI: 'all',
  };
  const calls = [];
  const send = createSalesforceEmailTransport({
    env,
    invoke: async (input) => {
      calls.push(input);
      return [{ isSuccess: true }];
    },
  });
  const record = enrolment({ recipientEmail: 'old-agent@oli.example' });
  const store = createMemoryDeliveryStore();
  assert.equal((await deliverConfirmedEnrolment({ record, store, send, env })).sent, true);
  assert.equal((await deliverConfirmedEnrolment({ record, store, send, env })).sent, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].recipientAddresses, `${first},${second}`);
  assert.equal(calls[0].emailAddresses, undefined);
  assert.equal(decideEmail({ providerCode: 'OLI_NZ', studentEmail: first }, env).recipient, second);
  assert.equal(decideEmail({ providerCode: 'BELA_NZ' }, env).recipient, 'enrolments@bela.example');
});

test('agent assisted enrolments are not dispatched', () => {
  assert.equal(enrolmentFromSalesforce({
    Id: '006agent',
    Enrolment_Type__c: 'Agent Assisted',
    Education_Provider__c: 'Bela Beauty College',
    Provider_Code__c: 'BELA_NZ',
    StageName: SIGNED_STAGE,
    Checkout_Status__c: 'Confirmed',
    Sales_Agent_Email__c: 'enrolments@bela.example',
  }), null);
  assert.equal(enrolmentFromSalesforce({
    Id: '006self',
    Enrolment_Type__c: SELF_ENROL,
    Education_Provider__c: 'Bela Beauty College',
    Provider_Code__c: 'BELA_NZ',
    StageName: SIGNED_STAGE,
    Checkout_Status__c: 'Confirmed',
  }).providerName, 'Bela Beauty College');
});

test('historical exclusion uses confirmation time, not agreement accepted time', () => {
  const acceptedBeforeConfirmedAfter = enrolment({
    activatedAt: '2026-12-08T22:00:00.000Z',
    confirmedAt: '2026-12-09T01:00:00.000Z',
  });
  const confirmedBefore = enrolment({
    activatedAt: '2026-12-09T02:00:00.000Z',
    confirmedAt: '2026-12-08T22:00:00.000Z',
  });
  assert.equal(isHistoricalEnrolment(acceptedBeforeConfirmedAfter, liveEnv), false);
  assert.equal(isHistoricalEnrolment(confirmedBefore, liveEnv), true);
  assert.equal(isHistoricalEnrolment(enrolment(), {}), true);
});

test('dispatch sends one provider email and suppresses confirmation retries', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const send = createRecordingTransport(sent);
  const record = enrolment();

  const first = await dispatchConfirmedEnrolmentEmails({
    records: [record],
    store,
    send,
    env: liveEnv,
  });
  const second = await dispatchConfirmedEnrolmentEmails({
    records: [record],
    store,
    send,
    env: liveEnv,
  });

  assert.equal(first[0].action, 'sent');
  assert.equal(second[0].action, 'duplicate');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'office@oli.example');
  assert.match(sent[0].subject, /Sample Online Course/);
  assert.match(sent[0].text, /portal\.studentpay\.co\.nz\/notifications/);
  assert.equal(sent[0].text.includes('student@example.edu'), false);
});

test('a failed send stays retryable and does not throw', async () => {
  const store = createMemoryDeliveryStore();
  let attempts = 0;
  async function send() {
    attempts += 1;
    if (attempts === 1) {
      return { status: 'failed', errorCategory: 'NO_SINGLE_MAIL_PERMISSION' };
    }
    return { status: 'sent', sentAt: '2026-12-09T03:00:00.000Z' };
  }

  const first = await deliverConfirmedEnrolment({
    record: enrolment(),
    store,
    send,
    env: liveEnv,
  });
  assert.equal(first.action, 'failed');
  assert.equal(first.event.retryable, true);
  assert.equal(first.event.emailStatus, 'failed');

  const recovered = await deliverConfirmedEnrolment({
    record: enrolment(),
    store,
    send,
    env: liveEnv,
  });
  assert.equal(recovered.action, 'sent');
  assert.equal(recovered.event.emailStatus, 'sent');
  assert.equal(attempts, 2);
});

test('historical enrolments are claimed as skipped and never emailed', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const records = [
    enrolment({
      activatedAt: '2026-11-16T06:02:49.000Z',
      confirmedAt: '2026-11-16T06:02:49.000Z',
      opportunityId: '006RE00000old000AAA',
      providerCode: 'BELA_NZ',
      providerName: 'Bela Beauty College',
      recipientEmail: '',
    }),
    enrolment(),
  ];

  const results = await dispatchConfirmedEnrolmentEmails({
    records,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
  });

  assert.equal(results[0].action, 'skipped');
  assert.equal(results[1].action, 'sent');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'office@oli.example');
});

test('canary mode redirects a valid provider send to the StudentPay inbox', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const result = await deliverConfirmedEnrolment({
    record: enrolment(),
    store,
    send: createRecordingTransport(sent),
    env: canaryEnv,
  });

  assert.equal(result.action, 'sent');
  assert.equal(canaryRecipient(canaryEnv), 'support@studentpay.co.nz');
  assert.equal(deliveryDestination('office@oli.example', canaryEnv), 'support@studentpay.co.nz');
  assert.equal(sent[0].to, 'support@studentpay.co.nz');
  assert.equal(result.event.intendedRecipient, 'office@oli.example');
  assert.match(result.event.reason, /canary inbox support@studentpay\.co\.nz/);
});

test('live sending stays off until the email flag is enabled', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const result = await deliverConfirmedEnrolment({
    record: enrolment(),
    store,
    send: createRecordingTransport(sent),
    env: {
      ...liveEnv,
      NZ_ENROLMENT_EMAIL: '',
    },
  });

  assert.equal(result.action, 'ignored');
  assert.equal(result.reason, 'email_disabled');
  assert.equal(sent.length, 0);
});

test('concurrent first claims and retries keep a single sender', async () => {
  const store = createMemoryDeliveryStore();
  const event = {
    eventId: 'self_enrol_confirmed:OLI:006race',
    opportunityId: '006race000000000AAA',
    providerCode: 'OLI',
  };
  const [first, second] = await Promise.all([
    claimForSend(store, event),
    claimForSend(store, event),
  ]);
  const created = [first, second].filter((item) => item.created);
  assert.equal(created.length, 1);
  assert.equal(first.event.deliveryId, second.event.deliveryId);

  await store.save({
    ...first.event,
    emailStatus: 'failed',
    retryable: true,
    claimedAt: first.event.claimedAt,
    claimGeneration: first.event.claimGeneration,
  });
  const [retryOne, retryTwo] = await Promise.all([
    claimForSend(store, event),
    claimForSend(store, event),
  ]);
  assert.equal([retryOne, retryTwo].filter((item) => item.created).length, 1);
});

test('Salesforce task store elects the earliest insert as the winner', async () => {
  const rows = [];
  const store = createSalesforceTaskStore({
    async query() {
      return rows;
    },
    async insert(fields) {
      const id = `00T${String(rows.length + 1).padStart(15, '0')}`;
      rows.push({
        Id: id,
        Subject: fields.Subject,
        Description: fields.Description,
        CreatedDate: `2026-12-09T00:00:0${rows.length}Z`,
        WhatId: fields.WhatId,
      });
      return { id };
    },
    async update() {
      return { ok: true };
    },
  });

  const first = await store.insert({
    eventId: 'self_enrol_confirmed:OLI:006a',
    opportunityId: '006aaaaaaaaaaaaAAA',
    emailStatus: 'pending',
  });
  const second = await store.insert({
    eventId: 'self_enrol_confirmed:OLI:006a',
    opportunityId: '006aaaaaaaaaaaaAAA',
    emailStatus: 'pending',
  });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.event.deliveryId, first.event.deliveryId);
  assert.equal(applyDelivery(first.event, { status: 'sent', sentAt: '2026-12-09T03:00:00.000Z' }).retryable, false);
});

test('admin resend uses the same delivery record and reports the actual send', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const record = enrolment();
  const sourceRecords = [record];

  const disabled = await resendNotification({
    session: admin,
    env: { NZ_ENROLMENT_NOTIFICATIONS: 'preview' },
    eventId: record.eventId,
    sourceRecords,
    store,
    send: createRecordingTransport(sent),
  });
  assert.equal(disabled.body.sent, false);
  assert.equal(disabled.body.emailStatus, 'pending');

  const historical = await resendNotification({
    session: admin,
    env: liveEnv,
    eventId: record.eventId,
    sourceRecords: [enrolment({
      ...record,
      activatedAt: '2026-11-01T00:00:00.000Z',
      confirmedAt: '2026-11-01T00:00:00.000Z',
    })],
    store,
    send: createRecordingTransport(sent),
  });
  assert.equal(historical.body.sent, false);
  assert.equal(historical.body.emailStatus, 'skipped');

  const sentResult = await resendNotification({
    session: admin,
    env: liveEnv,
    eventId: record.eventId,
    sourceRecords,
    store,
    send: createRecordingTransport(sent),
  });
  assert.equal(sentResult.body.sent, true);
  assert.equal(sentResult.body.emailStatus, 'sent');
  assert.equal(sent.length, 1);

  const failed = await resendNotification({
    session: admin,
    env: liveEnv,
    eventId: record.eventId,
    sourceRecords,
    store,
    send: async () => {
      throw new Error('SMTP unavailable');
    },
  });
  assert.equal(failed.body.sent, false);
  assert.equal(failed.body.emailStatus, 'failed');
  assert.match(failed.body.reason, /SMTP unavailable/);
});

test('dispatch accepts the deployed Vercel cron bearer or the manual dispatch key', () => {
  const cron = { CRON_SECRET: 'cron-secret-16chars', NZ_ENROLMENT_DISPATCH_KEY: 'manual-dispatch-key' };
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer cron-secret-16chars' }),
  }, cron), true);
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer manual-dispatch-key' }),
  }, cron), true);
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer cron-secret-16chars' }),
  }, { CRON_SECRET: 'cron-secret-16chars' }), true);
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer other' }),
  }, cron), false);
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer cron-secret-16chars' }),
  }, {}), false);
});

test('Salesforce emailSimple success and permission failures are parsed', () => {
  assert.equal(parseEmailSimpleResult([{ isSuccess: true, outputValues: { taskId: '00T123' } }]).ok, true);
  assert.equal(parseEmailSimpleResult([{
    isSuccess: false,
    errors: [{ statusCode: 'NO_SINGLE_MAIL_PERMISSION', message: 'Send Email is not enabled.' }],
  }]).code, 'NO_SINGLE_MAIL_PERMISSION');
});

test('dryRun never writes Tasks or sends for historical, held, or eligible rows', async () => {
  const writes = [];
  const sent = [];
  const store = countingStore(createMemoryDeliveryStore(), writes);
  const records = [
    enrolment({
      confirmedAt: '2026-11-16T06:02:49.000Z',
      opportunityId: '006RE00000old000AAA',
    }),
    enrolment({
      providerCode: 'OLI_NZ',
      opportunityId: '006RE00000held00AAA',
      recipientEmail: 'payer@example.edu',
      email: 'payer@example.edu',
    }),
    enrolment(),
  ];

  const results = await dispatchConfirmedEnrolmentEmails({
    records,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
    dryRun: true,
  });

  assert.deepEqual(results.map((item) => item.action), ['skipped', 'held', 'dry_run']);
  assert.equal(writes.length, 0);
  assert.equal(sent.length, 0);
  assert.equal(await store.get(records[0].eventId), null);
  assert.equal(await store.get(records[2].eventId), null);
});

test('a plan accepted before the cutoff and confirmed after it is emailed once', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const acceptedBefore = enrolment({
    activatedAt: '2026-12-08T22:00:00.000Z',
    confirmedAt: '2026-12-09T01:00:00.000Z',
  });
  const confirmedBefore = enrolment({
    opportunityId: '006RE00000oldcfmAAA',
    activatedAt: '2026-12-09T02:00:00.000Z',
    confirmedAt: '2026-12-08T22:00:00.000Z',
  });

  const results = await dispatchConfirmedEnrolmentEmails({
    records: [acceptedBefore, confirmedBefore],
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
  });

  assert.equal(results[0].action, 'sent');
  assert.equal(results[1].action, 'skipped');
  assert.equal(sent.length, 1);
});

test('overlapping cron and manual dispatch do not double-send', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const record = enrolment();
  const [cron, manual] = await Promise.all([
    dispatchConfirmedEnrolmentEmails({
      records: [record],
      store,
      send: createRecordingTransport(sent),
      env: liveEnv,
    }),
    dispatchConfirmedEnrolmentEmails({
      records: [record],
      store,
      send: createRecordingTransport(sent),
      env: liveEnv,
    }),
  ]);

  const actions = [...cron, ...manual].map((item) => item.action);
  assert.equal(actions.filter((action) => action === 'sent').length, 1);
  assert.equal(sent.length, 1);
});

test('an expired claim with an unknown send outcome is held for reconciliation', async () => {
  const store = createMemoryDeliveryStore();
  const sent = [];
  const record = enrolment();
  const claimedAt = new Date('2026-12-09T01:00:00.000Z');
  const claimed = await claimForSend(store, record, { now: claimedAt });
  assert.equal(claimed.created, true);
  assert.equal(claimed.event.emailStatus, 'sending');

  const overlapping = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
    now: claimedAt,
  });
  assert.equal(overlapping.action, 'duplicate');
  assert.equal(sent.length, 0);

  const held = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
    now: new Date(claimedAt.getTime() + CLAIM_STALE_MS + 1),
  });
  assert.equal(held.action, 'held');
  assert.equal(held.reason, UNKNOWN_SEND_OUTCOME);
  assert.equal(held.event.emailStatus, 'held');
  assert.equal(held.event.retryable, false);
  assert.equal(sent.length, 0);

  const later = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
    now: new Date(claimedAt.getTime() + CLAIM_STALE_MS * 2),
  });
  assert.equal(later.action, 'held');
  assert.equal(later.reason, UNKNOWN_SEND_OUTCOME);
  assert.equal(sent.length, 0);
});

test('a crash after emailSimple accepts, or both delivery-state writes failing, cannot auto-duplicate', async () => {
  const inner = createMemoryDeliveryStore();
  const store = {
    get: (...args) => inner.get(...args),
    insert: (...args) => inner.insert(...args),
    compareAndSwap: (...args) => inner.compareAndSwap(...args),
    listByEventIds: (...args) => inner.listByEventIds(...args),
    async save() {
      throw new Error('both delivery-state writes failed');
    },
  };
  const sent = [];
  const record = enrolment();
  const claimedAt = new Date('2026-12-09T01:00:00.000Z');

  const first = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
    now: claimedAt,
  });
  assert.equal(first.sendAccepted, true);
  assert.equal(first.deliveryPersisted, false);
  assert.equal(sent.length, 1);
  const persisted = await inner.get(record.eventId);
  assert.equal(persisted.emailStatus, 'sending');
  assert.equal(persisted.sendAccepted, false);

  const retry = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
    now: new Date(claimedAt.getTime() + CLAIM_STALE_MS + 1),
  });
  assert.equal(retry.action, 'held');
  assert.equal(retry.reason, UNKNOWN_SEND_OUTCOME);
  assert.equal(retry.sendAccepted, false);
  assert.equal(sent.length, 1);
  assert.equal((await inner.get(record.eventId)).emailStatus, 'held');
});

test('Salesforce send acceptance is kept when saving the delivery record fails', async () => {
  const inner = createMemoryDeliveryStore();
  const store = {
    get: (...args) => inner.get(...args),
    insert: (...args) => inner.insert(...args),
    compareAndSwap: (...args) => inner.compareAndSwap(...args),
    listByEventIds: (...args) => inner.listByEventIds(...args),
    async save(event) {
      if (event.emailStatus === 'sent') {
        throw new Error('task save failed');
      }
      return inner.save(event);
    },
  };
  const sent = [];
  const record = enrolment();

  const first = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
  });
  assert.equal(first.sendAccepted, true);
  assert.equal(first.deliveryPersisted, false);
  assert.equal(first.inboxReceived, null);
  assert.equal(sent.length, 1);
  assert.equal((await inner.get(record.eventId)).sendAccepted, true);

  const retry = await deliverConfirmedEnrolment({
    record,
    store,
    send: createRecordingTransport(sent),
    env: liveEnv,
  });
  assert.equal(retry.sendAccepted, true);
  assert.equal(retry.deliveryPersisted, false);
  assert.equal(sent.length, 1);
});
