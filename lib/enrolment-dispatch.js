import {
  canaryRecipient,
  deliveryDestination,
  emailCutoff,
  emailDeliveryMode,
  isHistoricalEnrolment,
  sendingEnabled,
} from './enrolment-email.js';
import { applyDelivery, claimActivation } from './enrolment-delivery.js';
import {
  buildActivationEmail,
  decideEmail,
  planEmailDelivery,
} from './enrolment-notifications.js';

function text(value) {
  return String(value || '').trim();
}

function denied(session) {
  if (session?.ok) {
    return null;
  }

  return {
    status: 401,
    body: { success: false, error: 'You must be signed in.' },
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  };
}

function headers() {
  return { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' };
}

export function dispatchAuthorized(request, env = process.env) {
  const expected = text(env.NZ_ENROLMENT_DISPATCH_KEY) || text(env.CRON_SECRET);
  if (!expected) {
    return false;
  }

  const header = request?.headers?.get?.('authorization') || request?.headers?.get?.('Authorization') || '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7) : '';
  return Boolean(bearer) && bearer === expected;
}

async function persist(store, event) {
  if (!store || typeof store.save !== 'function' || !event) {
    return event;
  }

  return store.save(event);
}

async function sendActivation({ record, decision, env, send, destination }) {
  const message = buildActivationEmail({
    ...record,
    recipientEmail: decision.recipient,
  }, env);

  return send({
    to: destination,
    subject: message.subject,
    text: message.text,
    opportunityId: record.opportunityId,
    eventId: record.eventId,
  });
}

export async function deliverConfirmedEnrolment({
  record,
  store,
  send,
  env = process.env,
  force = false,
  dryRun = false,
} = {}) {
  if (!record?.eventId) {
    return { action: 'ignored', reason: 'missing_event' };
  }

  const decision = decideEmail({
    providerCode: record.providerCode,
    providerName: record.providerName,
    recipient: record.recipientEmail,
    studentEmail: record.email,
  }, env);

  if (!force && !sendingEnabled(env)) {
    return { action: 'ignored', reason: 'email_disabled', decision };
  }

  if (!force && emailCutoff(env) == null) {
    return { action: 'ignored', reason: 'cutoff_unconfigured', decision };
  }

  if (!force && isHistoricalEnrolment(record, env)) {
    const claimed = await claimActivation(store, {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
      intendedRecipient: decision.recipient,
    });
    const skipped = applyDelivery(claimed.event || {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
    }, {
      status: 'skipped',
      reason: 'Historical enrolment is excluded.',
      recipient: decision.recipient,
    });
    await persist(store, skipped);
    return { action: 'skipped', reason: 'historical', event: skipped, decision };
  }

  if (decision.status !== 'ready') {
    const claimed = await claimActivation(store, {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
      intendedRecipient: decision.recipient,
    });
    const held = applyDelivery(claimed.event || {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
    }, {
      status: 'held',
      reason: decision.reason,
      recipient: decision.recipient,
    });
    await persist(store, held);
    return { action: 'held', reason: decision.reason, event: held, decision };
  }

  const planned = planEmailDelivery(decision, env);
  if (planned.status !== 'ready') {
    return { action: 'ignored', reason: planned.reason, decision: planned };
  }

  const destination = deliveryDestination(decision.recipient, env);
  if (!destination) {
    return { action: 'held', reason: 'Canary recipient is not configured.', decision };
  }

  if (dryRun) {
    return {
      action: 'dry_run',
      reason: '',
      decision,
      destination,
      intendedRecipient: decision.recipient,
      eventId: record.eventId,
    };
  }

  const claimed = await claimActivation(store, {
    eventId: record.eventId,
    providerCode: record.providerCode,
    opportunityId: record.opportunityId,
    intendedRecipient: decision.recipient,
    recipient: destination,
  });

  if (!claimed.event) {
    return { action: 'failed', reason: 'delivery_record_unavailable', retryable: true, decision };
  }

  if (!force && claimed.event.emailStatus === 'sent') {
    return { action: 'duplicate', event: claimed.event, decision };
  }

  if (!force && claimed.event.emailStatus === 'skipped') {
    return { action: 'skipped', reason: claimed.event.reason, event: claimed.event, decision };
  }

  if (!force && !claimed.created && claimed.event.emailStatus === 'pending') {
    return { action: 'duplicate', event: claimed.event, decision };
  }

  if (typeof send !== 'function') {
    const failed = applyDelivery(claimed.event, {
      status: 'failed',
      errorCategory: 'transport_not_configured',
      reason: 'Email transport is not configured.',
    });
    await persist(store, failed);
    return { action: 'failed', reason: failed.reason, event: failed, sent: false, decision };
  }

  let outcome;
  try {
    outcome = await sendActivation({ record, decision, env, send, destination });
  } catch (error) {
    outcome = {
      status: 'failed',
      errorCategory: error?.code || 'delivery_failed',
      reason: error instanceof Error ? error.message : 'The provider notification could not be sent.',
    };
  }

  const delivered = applyDelivery(claimed.event, {
    ...outcome,
    recipient: destination,
  });
  delivered.intendedRecipient = decision.recipient;
  if (delivered.emailStatus === 'sent' && emailDeliveryMode(env) === 'canary') {
    delivered.reason = `Sent to canary inbox ${destination}.`;
  }
  await persist(store, delivered);

  return {
    action: delivered.emailStatus === 'sent' ? 'sent' : 'failed',
    reason: delivered.reason,
    event: delivered,
    sent: delivered.emailStatus === 'sent',
    destination,
    decision,
  };
}

export async function dispatchConfirmedEnrolmentEmails({
  records = [],
  store,
  send,
  env = process.env,
  dryRun = false,
} = {}) {
  const results = [];
  for (const record of records) {
    try {
      results.push(await deliverConfirmedEnrolment({
        record,
        store,
        send,
        env,
        dryRun,
      }));
    } catch (error) {
      results.push({
        action: 'failed',
        reason: error instanceof Error ? error.message : 'The provider notification could not be sent.',
        eventId: record?.eventId,
        sent: false,
        retryable: true,
      });
    }
  }

  return results;
}

export async function resendNotification({
  session,
  env = process.env,
  eventId,
  sourceRecords,
  store,
  send,
} = {}) {
  const signedOut = denied(session);
  if (signedOut) {
    return signedOut;
  }

  if (session.role !== 'admin') {
    return {
      status: 403,
      body: { success: false, error: 'Only a StudentPay administrator can resend a notification.' },
      headers: headers(),
    };
  }

  const record = (sourceRecords || []).find((item) => item.eventId === eventId) || null;
  if (!record) {
    return {
      status: 404,
      body: { success: false, error: 'That enrolment is not available to this account.' },
      headers: { 'Cache-Control': 'private, no-store' },
    };
  }

  if (isHistoricalEnrolment(record, env) && sendingEnabled(env)) {
    return {
      status: 200,
      body: {
        success: true,
        eventId: record.eventId,
        emailStatus: 'skipped',
        reason: 'Historical enrolment is excluded.',
        sent: false,
      },
      headers: headers(),
    };
  }

  const decision = planEmailDelivery(decideEmail({
    providerCode: record.providerCode,
    providerName: record.providerName,
    recipient: record.recipientEmail,
    studentEmail: record.email,
  }, env), env);

  if (decision.status !== 'ready') {
    return {
      status: 200,
      body: {
        success: true,
        eventId: record.eventId,
        emailStatus: decision.status,
        reason: decision.reason,
        sent: false,
      },
      headers: headers(),
    };
  }

  if (!sendingEnabled(env) || typeof send !== 'function') {
    return {
      status: 200,
      body: {
        success: true,
        eventId: record.eventId,
        emailStatus: 'pending',
        reason: sendingEnabled(env) ? 'Email transport is not configured.' : 'Live email delivery is not enabled.',
        sent: false,
      },
      headers: headers(),
    };
  }

  const result = await deliverConfirmedEnrolment({
    record,
    store,
    send,
    env,
    force: true,
  });

  return {
    status: 200,
    body: {
      success: true,
      eventId: record.eventId,
      emailStatus: result.event?.emailStatus || result.action,
      reason: result.reason || '',
      sent: result.sent === true,
      recipient: result.destination || canaryRecipient(env) || decision.recipient,
    },
    headers: headers(),
  };
}
