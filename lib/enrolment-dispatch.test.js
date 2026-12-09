import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyDelivery,
  claimActivation,
  createMemoryDeliveryStore,
  createSalesforceTaskStore,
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
    recipientEmail: 'office@oli.example',
    email: 'student@example.edu',
    ...overrides,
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

test('historical inbox entries are excluded until the cutoff', () => {
  const historical = enrolment({
    activatedAt: '2026-11-16T06:02:49.000Z',
    opportunityId: '006RE00000old000AAA',
  });
  const fresh = enrolment();
  assert.equal(isHistoricalEnrolment(historical, liveEnv), true);
  assert.equal(isHistoricalEnrolment(fresh, liveEnv), false);
  assert.equal(isHistoricalEnrolment(fresh, {}), true);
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

test('concurrent claims keep a single delivery record', async () => {
  const store = createMemoryDeliveryStore();
  const event = {
    eventId: 'self_enrol_confirmed:OLI:006race',
    opportunityId: '006race000000000',
    providerCode: 'OLI',
    emailStatus: 'pending',
  };
  const [first, second] = await Promise.all([
    claimActivation(store, event),
    claimActivation(store, event),
  ]);
  const created = [first, second].filter((item) => item.created);
  assert.equal(created.length, 1);
  assert.equal(first.event.deliveryId, second.event.deliveryId);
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

test('dispatch requires a configured secret', () => {
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer secret' }),
  }, {}), false);
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer secret' }),
  }, { NZ_ENROLMENT_DISPATCH_KEY: 'secret' }), true);
  assert.equal(dispatchAuthorized({
    headers: new Headers({ authorization: 'Bearer other' }),
  }, { CRON_SECRET: 'secret' }), false);
});

test('Salesforce emailSimple success and permission failures are parsed', () => {
  assert.equal(parseEmailSimpleResult([{ isSuccess: true, outputValues: { taskId: '00T123' } }]).ok, true);
  assert.equal(parseEmailSimpleResult([{
    isSuccess: false,
    errors: [{ statusCode: 'NO_SINGLE_MAIL_PERMISSION', message: 'Send Email is not enabled.' }],
  }]).code, 'NO_SINGLE_MAIL_PERMISSION');
});
