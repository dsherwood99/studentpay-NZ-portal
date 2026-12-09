import { timingSafeEqual } from 'node:crypto';
import {
  canaryRecipient,
  deliveryDestination,
  emailCutoff,
  emailDeliveryMode,
  isHistoricalEnrolment,
  sendingEnabled,
} from './enrolment-email.js';
import { applyDelivery, claimForSend } from './enrolment-delivery.js';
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

function bearerMatches(header, secret) {
  const expected = `Bearer ${secret}`;
  if (header === expected) {
    return true;
  }

  if (!header.toLowerCase().startsWith('bearer ')) {
    return false;
  }

  const token = Buffer.from(header.slice(7));
  const value = Buffer.from(secret);
  return token.length === value.length && timingSafeEqual(token, value);
}

export function dispatchAuthorized(request, env = process.env) {
  const header = request?.headers?.get?.('authorization') || request?.headers?.get?.('Authorization') || '';
  const secrets = [env.CRON_SECRET, env.NZ_ENROLMENT_DISPATCH_KEY].map(text).filter(Boolean);
  if (!header || secrets.length === 0) {
    return false;
  }

  return secrets.some((secret) => bearerMatches(header, secret));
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

function deliveryResult(extra = {}) {
  return {
    sendAccepted: false,
    deliveryPersisted: false,
    inboxReceived: null,
    sent: false,
    ...extra,
  };
}

async function persistDelivery(store, event) {
  const saved = await persist(store, event);
  return saved || event;
}

export async function deliverConfirmedEnrolment({
  record,
  store,
  send,
  env = process.env,
  force = false,
  dryRun = false,
  now = new Date(),
} = {}) {
  if (!record?.eventId) {
    return deliveryResult({ action: 'ignored', reason: 'missing_event' });
  }

  const canaryOpportunityId = text(env.NZ_ENROLMENT_CANARY_OPPORTUNITY_ID);
  if (emailDeliveryMode(env) === 'canary' && canaryOpportunityId &&
      record.opportunityId !== canaryOpportunityId) {
    return deliveryResult({ action: 'ignored', reason: 'outside_canary', eventId: record.eventId });
  }

  const decision = decideEmail({
    providerCode: record.providerCode,
    providerName: record.providerName,
    recipient: record.recipientEmail,
    studentEmail: record.email,
  }, env);

  const historical = !force && isHistoricalEnrolment(record, env);
  const planned = decision.status === 'ready' ? planEmailDelivery(decision, env) : decision;
  const destination = planned.status === 'ready' ? deliveryDestination(decision.recipient, env) : '';

  if (dryRun) {
    if (!sendingEnabled(env)) {
      return deliveryResult({ action: 'ignored', reason: 'email_disabled', decision, eventId: record.eventId });
    }
    if (emailCutoff(env) == null) {
      return deliveryResult({ action: 'ignored', reason: 'cutoff_unconfigured', decision, eventId: record.eventId });
    }
    if (historical) {
      return deliveryResult({
        action: 'skipped',
        reason: 'historical',
        decision,
        eventId: record.eventId,
      });
    }
    if (decision.status !== 'ready') {
      return deliveryResult({
        action: 'held',
        reason: decision.reason,
        decision,
        eventId: record.eventId,
      });
    }
    if (planned.status !== 'ready' || !destination) {
      return deliveryResult({
        action: 'ignored',
        reason: planned.reason || 'Canary recipient is not configured.',
        decision: planned,
        eventId: record.eventId,
      });
    }

    return deliveryResult({
      action: 'dry_run',
      reason: '',
      decision,
      destination,
      intendedRecipient: decision.recipient,
      eventId: record.eventId,
    });
  }

  if (!force && !sendingEnabled(env)) {
    return deliveryResult({ action: 'ignored', reason: 'email_disabled', decision });
  }

  if (!force && emailCutoff(env) == null) {
    return deliveryResult({ action: 'ignored', reason: 'cutoff_unconfigured', decision });
  }

  if (historical) {
    const claimed = await claimForSend(store, {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
      intendedRecipient: decision.recipient,
    }, { now, force: true });
    const skipped = applyDelivery(claimed.event || {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
    }, {
      status: 'skipped',
      reason: 'Historical enrolment is excluded.',
      recipient: decision.recipient,
    });
    await persistDelivery(store, skipped);
    return deliveryResult({ action: 'skipped', reason: 'historical', event: skipped, decision });
  }

  if (decision.status !== 'ready') {
    const claimed = await claimForSend(store, {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
      intendedRecipient: decision.recipient,
    }, { now, force: true });
    const held = applyDelivery(claimed.event || {
      eventId: record.eventId,
      providerCode: record.providerCode,
      opportunityId: record.opportunityId,
    }, {
      status: 'held',
      reason: decision.reason,
      recipient: decision.recipient,
    });
    await persistDelivery(store, held);
    return deliveryResult({ action: 'held', reason: decision.reason, event: held, decision });
  }

  if (planned.status !== 'ready') {
    return deliveryResult({ action: 'ignored', reason: planned.reason, decision: planned });
  }

  if (!destination) {
    return deliveryResult({ action: 'held', reason: 'Canary recipient is not configured.', decision });
  }

  const claimed = await claimForSend(store, {
    eventId: record.eventId,
    providerCode: record.providerCode,
    opportunityId: record.opportunityId,
    intendedRecipient: decision.recipient,
    recipient: destination,
  }, { now, force });

  if (!claimed.event) {
    return deliveryResult({ action: 'failed', reason: 'delivery_record_unavailable', retryable: true, decision });
  }

  if (!force && claimed.reason === 'sent') {
    return deliveryResult({
      action: 'duplicate',
      event: claimed.event,
      decision,
      sendAccepted: true,
      deliveryPersisted: true,
    });
  }

  if (!force && claimed.reason === 'skipped') {
    return deliveryResult({ action: 'skipped', reason: claimed.event.reason, event: claimed.event, decision });
  }

  if (!force && !claimed.created && claimed.reason === 'in_flight') {
    return deliveryResult({ action: 'duplicate', event: claimed.event, decision });
  }

  if (!force && (claimed.reason === 'held' || claimed.event?.emailStatus === 'held') && !claimed.created) {
    return deliveryResult({
      action: 'held',
      reason: claimed.event?.reason || 'held',
      event: claimed.event,
      decision,
      sendAccepted: claimed.event?.sendAccepted === true,
    });
  }

  if (claimed.reason === 'persist_only' || (claimed.event.sendAccepted && claimed.event.emailStatus !== 'sent')) {
    const delivered = applyDelivery({
      ...claimed.event,
      sendAccepted: true,
    }, {
      status: 'sent',
      sentAt: claimed.event.sentAt || now.toISOString(),
      messageId: claimed.event.messageId,
      recipient: destination,
    });
    delivered.intendedRecipient = decision.recipient;
    if (emailDeliveryMode(env) === 'canary') {
      delivered.reason = `Sent to canary inbox ${destination}.`;
    }
    try {
      await persistDelivery(store, delivered);
      return deliveryResult({
        action: 'sent',
        reason: delivered.reason,
        event: delivered,
        sent: true,
        sendAccepted: true,
        deliveryPersisted: true,
        destination,
        decision,
      });
    } catch (error) {
      return deliveryResult({
        action: 'sent',
        reason: error instanceof Error ? error.message : 'Delivery record could not be saved.',
        event: claimed.event,
        sent: true,
        sendAccepted: true,
        deliveryPersisted: false,
        destination,
        decision,
      });
    }
  }

  if (typeof send !== 'function') {
    const failed = applyDelivery(claimed.event, {
      status: 'failed',
      errorCategory: 'transport_not_configured',
      reason: 'Email transport is not configured.',
    });
    await persistDelivery(store, failed);
    return deliveryResult({ action: 'failed', reason: failed.reason, event: failed, decision });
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

  const sendAccepted = outcome.status === 'sent';
  if (sendAccepted) {
    try {
      await persistDelivery(store, {
        ...claimed.event,
        sendAccepted: true,
        messageId: outcome.messageId || '',
        sentAt: outcome.sentAt || now.toISOString(),
        emailStatus: 'sending',
        recipient: destination,
        intendedRecipient: decision.recipient,
      });
    } catch {
      // Keep going so a later persist of sent can still be attempted.
    }
  }

  const delivered = applyDelivery(claimed.event, {
    ...outcome,
    recipient: destination,
  });
  delivered.intendedRecipient = decision.recipient;
  if (delivered.emailStatus === 'sent' && emailDeliveryMode(env) === 'canary') {
    delivered.reason = `Sent to canary inbox ${destination}.`;
  }

  try {
    await persistDelivery(store, delivered);
    return deliveryResult({
      action: delivered.emailStatus === 'sent' ? 'sent' : 'failed',
      reason: delivered.reason,
      event: delivered,
      sent: delivered.emailStatus === 'sent',
      sendAccepted,
      deliveryPersisted: true,
      destination,
      decision,
    });
  } catch (error) {
    return deliveryResult({
      action: sendAccepted ? 'sent' : 'failed',
      reason: error instanceof Error ? error.message : 'Delivery record could not be saved.',
      event: {
        ...claimed.event,
        sendAccepted,
        messageId: outcome.messageId || claimed.event.messageId,
      },
      sent: sendAccepted,
      sendAccepted,
      deliveryPersisted: false,
      destination,
      decision,
    });
  }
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
