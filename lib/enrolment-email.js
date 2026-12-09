export const NZ_ENROLMENT_SENDER = 'support@studentpay.co.nz';
export const NZ_ENROLMENT_SENDER_NAME = 'StudentPay Support';
export const NZ_ENROLMENT_SENDER_TYPE = 'OrgWideEmailAddress';

function text(value) {
  return String(value || '').trim();
}

export function emailDeliveryMode(env = process.env) {
  return String(env.NZ_ENROLMENT_EMAIL || '').toLowerCase();
}

export function sendingEnabled(env = process.env) {
  const mode = emailDeliveryMode(env);
  return mode === 'live' || mode === 'canary';
}

export function canaryRecipient(env = process.env) {
  return text(env.NZ_ENROLMENT_CANARY_RECIPIENT).toLowerCase()
    || (emailDeliveryMode(env) === 'canary' ? NZ_ENROLMENT_SENDER : '');
}

export function enrolmentSender(env = process.env) {
  return text(env.NZ_ENROLMENT_EMAIL_FROM) || NZ_ENROLMENT_SENDER;
}

export function emailCutoff(env = process.env) {
  const raw = text(env.NZ_ENROLMENT_EMAIL_SINCE);
  if (!raw) {
    return null;
  }

  const at = Date.parse(raw);
  return Number.isFinite(at) ? at : null;
}

export function confirmationTimestamp(record = {}) {
  return text(record.confirmedAt || record.Checkout_Confirmed_At__c);
}

export function isHistoricalEnrolment(record, env = process.env) {
  const since = emailCutoff(env);
  if (since == null) {
    return true;
  }

  const at = Date.parse(confirmationTimestamp(record));
  if (!Number.isFinite(at)) {
    return true;
  }

  return at < since;
}

export function deliveryDestination(recipient, env = process.env) {
  if (emailDeliveryMode(env) === 'canary') {
    return canaryRecipient(env);
  }

  return text(recipient).toLowerCase();
}

export function parseEmailSimpleResult(payload) {
  const row = Array.isArray(payload)
    ? payload[0]
    : payload?.actionInvocations?.[0] || payload?.results?.[0] || payload;

  if (row?.isSuccess === true) {
    const outputs = row.outputValues || {};
    return {
      ok: true,
      messageId: String(outputs.taskId || outputs.Id || outputs.id || ''),
    };
  }

  const error = Array.isArray(row?.errors) ? row.errors[0] : row?.errors || row;
  const code = String(error?.statusCode || error?.errorCode || 'delivery_failed');
  return {
    ok: false,
    code,
    message: String(error?.message || code),
  };
}

export function createSalesforceEmailTransport({ invoke, env = process.env } = {}) {
  const fromAddress = enrolmentSender(env);

  return async function sendProviderEmail({ to, subject, text: body, opportunityId } = {}) {
    const recipient = text(to).toLowerCase();
    if (!recipient || !subject || !body) {
      return { status: 'failed', errorCategory: 'invalid_message' };
    }

    if (typeof invoke !== 'function') {
      return { status: 'failed', errorCategory: 'transport_not_configured' };
    }

    try {
      const result = await invoke({
        ...(recipient.includes(',')
          ? { recipientAddresses: recipient }
          : { emailAddresses: recipient }),
        emailSubject: subject,
        emailBody: body,
        senderType: NZ_ENROLMENT_SENDER_TYPE,
        senderAddress: fromAddress,
        useLineBreaks: true,
        logEmailOnSend: Boolean(opportunityId),
        relatedRecordId: opportunityId || undefined,
      });
      const parsed = parseEmailSimpleResult(result?.data ?? result);
      if (!parsed.ok || result?.ok === false) {
        return {
          status: 'failed',
          errorCategory: parsed.code || 'delivery_failed',
          reason: parsed.message || 'Salesforce emailSimple failed.',
        };
      }

      return {
        status: 'sent',
        sentAt: new Date().toISOString(),
        messageId: parsed.messageId,
      };
    } catch (error) {
      return {
        status: 'failed',
        errorCategory: error?.code || 'delivery_failed',
        reason: error instanceof Error ? error.message : 'Salesforce emailSimple failed.',
      };
    }
  };
}

export function createRecordingTransport(sent = []) {
  return async function sendProviderEmail(message) {
    sent.push(message);
    return {
      status: 'sent',
      sentAt: message.sentAt || '2026-12-09T01:00:00.000Z',
      messageId: `msg:${sent.length}`,
    };
  };
}
