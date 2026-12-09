import { escapeSoqlLiteral } from './provider-scope.js';

function text(value) {
  return String(value || '').trim();
}

function cloneEvent(event) {
  return event ? { ...event } : null;
}

export function parseDeliveryRecord(raw) {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const eventId = text(raw.eventId);
  if (!eventId) {
    return null;
  }

  return {
    eventId,
    deliveryId: text(raw.deliveryId),
    eventType: text(raw.eventType) || 'self_enrol_confirmed',
    providerCode: text(raw.providerCode).toUpperCase(),
    opportunityId: text(raw.opportunityId),
    attempts: Number(raw.attempts || 0),
    emailStatus: text(raw.emailStatus) || 'pending',
    reason: text(raw.reason),
    recipient: text(raw.recipient).toLowerCase(),
    intendedRecipient: text(raw.intendedRecipient).toLowerCase(),
    sentAt: text(raw.sentAt),
    errorCategory: text(raw.errorCategory),
    retryable: raw.retryable !== false && text(raw.emailStatus) !== 'sent' && text(raw.emailStatus) !== 'skipped',
  };
}

export function parseTaskDescription(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parseDeliveryRecord({ ...fallback, ...parsed });
  } catch {
    return parseDeliveryRecord(fallback);
  }
}

export function taskStatusFor(event) {
  const status = text(event?.emailStatus);
  if (status === 'sent' || status === 'skipped' || status === 'held') {
    return 'Completed';
  }

  return 'In Progress';
}

export function createMemoryDeliveryStore(initial = []) {
  const map = new Map();
  for (const item of initial) {
    const parsed = parseDeliveryRecord(item);
    if (parsed) {
      map.set(parsed.eventId, parsed);
    }
  }

  return {
    async get(eventId) {
      return cloneEvent(map.get(text(eventId)));
    },
    async insert(event) {
      const parsed = parseDeliveryRecord(event);
      if (!parsed) {
        return { created: false, event: null };
      }

      const existing = map.get(parsed.eventId);
      if (existing) {
        return { created: false, event: cloneEvent(existing) };
      }

      const stored = {
        ...parsed,
        deliveryId: parsed.deliveryId || `mem:${parsed.eventId}`,
      };
      map.set(parsed.eventId, stored);
      return { created: true, event: cloneEvent(stored) };
    },
    async save(event) {
      const parsed = parseDeliveryRecord(event);
      if (!parsed) {
        return null;
      }

      const stored = {
        ...(map.get(parsed.eventId) || {}),
        ...parsed,
        deliveryId: parsed.deliveryId || map.get(parsed.eventId)?.deliveryId || `mem:${parsed.eventId}`,
      };
      map.set(parsed.eventId, stored);
      return cloneEvent(stored);
    },
    async listByEventIds(eventIds = []) {
      const out = new Map();
      for (const id of eventIds) {
        const event = map.get(text(id));
        if (event) {
          out.set(event.eventId, cloneEvent(event));
        }
      }
      return out;
    },
  };
}

function opportunityId(value) {
  const id = text(value);
  return /^006[a-zA-Z0-9]{12,15}$/.test(id) ? id : '';
}

function taskFields(event) {
  const parsed = parseDeliveryRecord(event);
  const whatId = opportunityId(parsed?.opportunityId);
  return {
    Subject: parsed.eventId,
    Status: taskStatusFor(parsed),
    Priority: 'Normal',
    Description: JSON.stringify({
      eventId: parsed.eventId,
      eventType: parsed.eventType,
      providerCode: parsed.providerCode,
      opportunityId: parsed.opportunityId,
      attempts: parsed.attempts,
      emailStatus: parsed.emailStatus,
      reason: parsed.reason,
      recipient: parsed.recipient,
      intendedRecipient: parsed.intendedRecipient,
      sentAt: parsed.sentAt,
      errorCategory: parsed.errorCategory,
      retryable: parsed.retryable,
    }),
    ...(whatId ? { WhatId: whatId } : {}),
  };
}

function fromTask(row) {
  return parseTaskDescription(row?.Description, {
    eventId: row?.Subject,
    deliveryId: row?.Id,
    opportunityId: row?.WhatId,
  });
}

export function createSalesforceTaskStore({ query, insert, update } = {}) {
  async function recordsFor(eventIds) {
    const ids = [...new Set((eventIds || []).map((id) => text(id)).filter(Boolean))];
    if (!ids.length || typeof query !== 'function') {
      return [];
    }

    const listed = ids.map((id) => `'${escapeSoqlLiteral(id)}'`).join(',');
    const rows = await query(
      `SELECT Id, Subject, Status, Description, WhatId, CreatedDate FROM Task WHERE Subject IN (${listed}) ORDER BY CreatedDate ASC, Id ASC`,
    );
    return Array.isArray(rows) ? rows : rows?.records || [];
  }

  async function winner(eventId) {
    const rows = (await recordsFor([eventId])).filter((row) => text(row.Subject) === text(eventId));
    if (!rows.length) {
      return null;
    }

    return fromTask(rows[0]);
  }

  return {
    async get(eventId) {
      return winner(eventId);
    },
    async insert(event) {
      const parsed = parseDeliveryRecord(event);
      if (!parsed || typeof insert !== 'function') {
        return { created: false, event: parsed };
      }

      const result = await insert(taskFields(parsed));
      const deliveryId = text(result?.id || result?.data?.id);
      if (!deliveryId) {
        return { created: false, event: null };
      }

      const stored = { ...parsed, deliveryId };
      const elected = (await winner(parsed.eventId)) || stored;
      return {
        created: elected.deliveryId === deliveryId,
        event: elected,
      };
    },
    async save(event) {
      const parsed = parseDeliveryRecord(event);
      if (!parsed) {
        return null;
      }

      const current = (await winner(parsed.eventId)) || parsed;
      const merged = { ...current, ...parsed, deliveryId: parsed.deliveryId || current.deliveryId };
      if (merged.deliveryId && typeof update === 'function') {
        await update(merged.deliveryId, taskFields(merged));
      }

      return merged;
    },
    async listByEventIds(eventIds = []) {
      const out = new Map();
      const rows = await recordsFor(eventIds);
      for (const row of rows) {
        const parsed = fromTask(row);
        if (!parsed || out.has(parsed.eventId)) {
          continue;
        }
        out.set(parsed.eventId, parsed);
      }
      return out;
    },
  };
}

export async function claimActivation(store, event = {}) {
  const eventId = text(event.eventId);
  if (!eventId || !store) {
    return { created: false, eventId, event: null };
  }

  const existing = await store.get(eventId);
  if (existing) {
    return { created: false, eventId, event: existing };
  }

  const pending = parseDeliveryRecord({
    ...event,
    eventId,
    emailStatus: event.emailStatus || 'pending',
    retryable: event.retryable !== false,
  });
  const inserted = await store.insert(pending);
  const winner = inserted.event || (await store.get(eventId));
  return {
    created: Boolean(inserted.created && winner?.deliveryId && winner.deliveryId === inserted.event?.deliveryId),
    eventId,
    event: winner,
  };
}

export function applyDelivery(event, outcome = {}) {
  const attempts = Number(event?.attempts || 0) + 1;

  if (outcome.status === 'sent') {
    return {
      ...event,
      eventId: event.eventId,
      attempts,
      emailStatus: 'sent',
      reason: '',
      sentAt: outcome.sentAt || '',
      recipient: text(outcome.recipient || event.recipient).toLowerCase(),
      errorCategory: '',
      retryable: false,
    };
  }

  if (outcome.status === 'skipped') {
    return {
      ...event,
      eventId: event.eventId,
      attempts,
      emailStatus: 'skipped',
      reason: outcome.reason || '',
      recipient: text(outcome.recipient || event.recipient).toLowerCase(),
      errorCategory: '',
      retryable: false,
    };
  }

  if (outcome.status === 'held') {
    return {
      ...event,
      eventId: event.eventId,
      attempts,
      emailStatus: 'held',
      reason: outcome.reason || '',
      recipient: text(outcome.recipient || event.recipient).toLowerCase(),
      errorCategory: '',
      retryable: true,
    };
  }

  return {
    ...event,
    eventId: event.eventId,
    attempts,
    emailStatus: 'failed',
    reason: outcome.reason || 'The provider notification could not be sent.',
    sentAt: event.sentAt || '',
    errorCategory: outcome.errorCategory || 'delivery_failed',
    retryable: true,
  };
}

export async function attachDeliveries(store, records = []) {
  if (!store || !records.length) {
    return records;
  }

  const deliveries = await store.listByEventIds(records.map((record) => record.eventId));
  return records.map((record) => {
    const delivery = deliveries.get(record.eventId);
    if (!delivery) {
      return record;
    }

    return {
      ...record,
      emailStatus: delivery.emailStatus,
      emailReason: delivery.reason || delivery.errorCategory || '',
      recipientEmail: delivery.intendedRecipient || record.recipientEmail,
    };
  });
}
