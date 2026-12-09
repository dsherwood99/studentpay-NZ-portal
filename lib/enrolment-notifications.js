import { canaryRecipient, emailCutoff } from './enrolment-email.js';
import { escapeSoqlLiteral } from './provider-scope.js';

export const SELF_ENROL = 'Self Enrol';
export const SIGNED_STAGE = 'Payment Plan Signed';
export const ACTIVE_STAGE = 'Payment Plan Active';
export const CONFIRMED_CHECKOUT = 'Confirmed';
export const PROVIDER_STATUS = 'Confirmed';
export const PORTAL_ORIGIN = 'https://portal.studentpay.co.nz';
export const NOTIFICATION_UNAVAILABLE = 'Notifications are temporarily unavailable.';

const SIGNED_STAGES = new Set([SIGNED_STAGE, ACTIVE_STAGE]);

const PREVIEW_PROVIDER = 'Online Learning Institute';

/**
 * Preview inbox only. Production always reads Salesforce Self Enrol opportunities.
 */
export const PREVIEW_ENROLMENTS = Object.freeze([
  {
    eventId: 'self_enrol_confirmed:OLI:preview-oli',
    opportunityId: 'preview-oli',
    providerCode: 'OLI',
    providerName: PREVIEW_PROVIDER,
    courseName: 'Sample Online Course',
    courseCode: 'SAMPLE-100',
    planNumber: 'PLN-0000099001',
    activatedAt: '2026-11-19T01:00:00.000Z',
    stage: SIGNED_STAGE,
    checkoutId: 'PREVIEW-CHECKOUT-OLI',
    checkoutStatus: CONFIRMED_CHECKOUT,
    providerOrderId: 'HOSTED-preview-oli',
    firstName: 'Taylor',
    lastName: 'Morgan',
    dateOfBirth: '2004-03-12',
    email: 'taylor.morgan@example.edu',
    mobile: '+64 21 000 0000',
    street: '1 Example Street',
    suburb: 'Auckland',
    state: 'Auckland',
    postcode: '1010',
    country: 'New Zealand',
    totalAmount: 2400,
    upfrontAmount: 200,
    instalmentAmount: 50,
    instalmentCount: 44,
    frequency: 'Weekly',
    firstPaymentDate: '2026-12-01',
    recipientEmail: 'office@onlinelearninginstitute.example',
    recipientName: 'Online enrolment',
  },
]);

function text(value) {
  return String(value || '').trim();
}

export function notificationsPreviewEnabled(env = process.env) {
  return String(env.NZ_ENROLMENT_NOTIFICATIONS || '').toLowerCase() === 'preview';
}

export function activationEventId(opportunityId, providerCode = '') {
  const id = text(opportunityId);
  const provider = text(providerCode).toUpperCase();
  if (!id) {
    return '';
  }

  return provider
    ? `self_enrol_confirmed:${provider}:${id}`
    : `self_enrol_confirmed:${id}`;
}

export function canAccessProvider(session, providerName) {
  if (!session?.ok) {
    return false;
  }

  if (session.role === 'admin') {
    return true;
  }

  return text(session.providerName) !== '' && text(session.providerName) === text(providerName);
}

export function evaluateSelfEnrol(input = {}) {
  if (text(input.enrolmentType) !== SELF_ENROL) {
    return { notify: false, reason: 'not_self_enrol' };
  }

  if (!SIGNED_STAGES.has(text(input.stage))) {
    return { notify: false, reason: 'stage_not_signed' };
  }

  const checkoutStatus = text(input.checkoutStatus);
  if (checkoutStatus && checkoutStatus !== CONFIRMED_CHECKOUT) {
    return { notify: false, reason: 'checkout_not_confirmed' };
  }

  if (!text(input.providerName)) {
    return { notify: false, reason: 'missing_provider' };
  }

  return { notify: true, reason: 'activated' };
}

const PROVIDER_CODE_ALIASES = Object.freeze({
  BELA: 'BELA',
  BELA_NZ: 'BELA',
  OCA: 'OCA',
  OCA_NZ: 'OCA',
  OLI: 'OLI',
  OLI_NZ: 'OLI',
});

export function normaliseProviderCode(providerCode = '', providerName = '') {
  const code = text(providerCode).toUpperCase();
  if (PROVIDER_CODE_ALIASES[code]) {
    return PROVIDER_CODE_ALIASES[code];
  }

  const name = text(providerName).toUpperCase();
  if (name.includes('BELA')) {
    return 'BELA';
  }
  if (name.includes('ONLINE COURSES')) {
    return 'OCA';
  }
  if (name.includes('ONLINE LEARNING')) {
    return 'OLI';
  }

  return code.replace(/_NZ$/, '');
}

function uniqueEmails(values) {
  return [...new Set(values.map((item) => text(item).toLowerCase()).filter(Boolean))];
}

function parseRecipientList(value) {
  return uniqueEmails(String(value || '').split(/[,;\s]+/));
}

function parseProviderRecipientMap(value) {
  if (!value) {
    return {};
  }

  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([code, emails]) => [
        normaliseProviderCode(code),
        uniqueEmails(Array.isArray(emails) ? emails : parseRecipientList(emails)),
      ]),
    );
  }

  try {
    return parseProviderRecipientMap(JSON.parse(String(value)));
  } catch {
    return {};
  }
}

export function approvedRecipients(env = process.env) {
  return parseRecipientList(env.NZ_ENROLMENT_RECIPIENTS);
}

export function approvedRecipientsForProvider(providerCode, env = process.env, providerName = '') {
  const code = normaliseProviderCode(providerCode, providerName);
  const fromEnv = parseRecipientList(env[`NZ_ENROLMENT_RECIPIENTS_${code}`]);
  const fromJson = parseProviderRecipientMap(env.NZ_ENROLMENT_PROVIDER_RECIPIENTS)[code] || [];
  const specific = uniqueEmails([...fromEnv, ...fromJson]);
  const global = approvedRecipients(env);

  if (specific.length && global.length) {
    return specific.filter((item) => global.includes(item));
  }

  if (specific.length) {
    return specific;
  }

  return global;
}

export function resolveRecipient(input = {}, env = process.env) {
  const code = normaliseProviderCode(input.providerCode, input.providerName);
  const recorded = text(input.recipient || input.recipientEmail).toLowerCase();
  const student = text(input.studentEmail || input.email).toLowerCase();
  const approved = approvedRecipientsForProvider(code, env, input.providerName);
  const sending = String(env.NZ_ENROLMENT_EMAIL || '').toLowerCase() === 'live'
    || String(env.NZ_ENROLMENT_EMAIL || '').toLowerCase() === 'canary';

  if (text(env[`NZ_ENROLMENT_RECIPIENT_MODE_${code}`]).toLowerCase() === 'all') {
    const recipients = approved.filter((address) => address !== student);
    return recipients.length
      ? { status: 'ready', reason: '', recipient: recipients.join(',') }
      : { status: 'held', reason: 'No approved provider recipients are available.', recipient: '' };
  }

  if (recorded && student && recorded === student) {
    return { status: 'held', reason: 'Payer emails are excluded.', recipient: recorded };
  }

  if (approved.length) {
    if (recorded && approved.includes(recorded)) {
      return { status: 'ready', reason: '', recipient: recorded };
    }

    if (recorded) {
      return {
        status: 'held',
        reason: 'Recipient is not on the provider-approved list.',
        recipient: recorded,
      };
    }

    if (approved.length === 1) {
      return { status: 'ready', reason: '', recipient: approved[0] };
    }

    return { status: 'held', reason: 'No recipient is recorded.', recipient: '' };
  }

  if (!recorded) {
    return { status: 'held', reason: 'No recipient is recorded.', recipient: '' };
  }

  if (sending) {
    return {
      status: 'held',
      reason: 'No approved recipients are configured for this provider.',
      recipient: recorded,
    };
  }

  return { status: 'ready', reason: '', recipient: recorded };
}

export function decideEmail(input = {}, env = process.env) {
  return resolveRecipient(input, env);
}

export function planEmailDelivery(decision, env = process.env) {
  if (decision?.status !== 'ready') {
    return decision;
  }

  const mode = String(env.NZ_ENROLMENT_EMAIL || '').toLowerCase();
  if (mode === 'canary') {
    if (!canaryRecipient(env)) {
      return { status: 'pending', reason: 'Canary recipient is not configured.' };
    }

    return { status: 'ready', reason: '' };
  }

  if (mode !== 'live') {
    return { status: 'pending', reason: 'Live email delivery is not enabled.' };
  }

  return { status: 'ready', reason: '' };
}

export function buildActivationEmail(record, env = process.env) {
  const course = text(record.courseName) || 'Online course';
  const plan = text(record.planNumber) || 'Unavailable';
  const provider = text(record.providerName);
  const student = [text(record.firstName), text(record.lastName)].filter(Boolean).join(' ');
  const origin = text(env.NZ_PORTAL_ORIGIN) || PORTAL_ORIGIN;
  const href = `${origin.replace(/\/$/, '')}/notifications/${encodeURIComponent(record.eventId || '')}`;

  return {
    subject: `StudentPay — New Online Enrolment Confirmed — ${course}`,
    href,
    text: [
      provider ? `Hi ${provider} team,` : 'Hi there,',
      '',
      'Congratulations on your new online enrolment!',
      '',
      ...(student ? [`Student: ${student}`] : []),
      `Course: ${course}`,
      `StudentPay Plan: ${plan}`,
      'Status: Confirmed',
      '',
      'Sign in to your StudentPay Provider Portal to view the enrolment details or download the CSV.',
      '',
      href,
      '',
      'Kind regards,',
      'StudentPay',
    ].join('\n'),
  };
}

function emailFor(record, admin, env) {
  const decision = record.emailStatus
    ? { status: record.emailStatus, reason: record.emailReason || '' }
    : planEmailDelivery(decideEmail({
      providerCode: record.providerCode,
      providerName: record.providerName,
      recipient: record.recipientEmail,
      studentEmail: record.email,
    }, env), env);

  if (!admin) {
    return undefined;
  }

  return {
    status: decision.status,
    reason: decision.reason,
    recipient: record.recipientEmail || '',
  };
}

export function notificationInboxState({ ok = false, data = {} } = {}) {
  if (!ok || data.success !== true) {
    return {
      enabled: true,
      persistent: false,
      notifications: [],
      unavailable: true,
    };
  }

  return {
    enabled: data.enabled !== false,
    persistent: false,
    notifications: data.enabled === false ? [] : (data.notifications || []),
    unavailable: false,
  };
}

export function notificationsForProvider(notifications = [], providerName = '') {
  if (!providerName) {
    return notifications;
  }
  return notifications.filter((item) => item.providerName === providerName);
}

export function presentNotification(record, { admin = false, env = process.env } = {}) {
  return {
    eventId: record.eventId,
    title: 'New Online Enrolment Confirmed',
    courseName: record.courseName,
    planNumber: record.planNumber,
    activatedAt: record.activatedAt,
    providerName: record.providerName,
    providerStatus: PROVIDER_STATUS,
    href: `/notifications/${encodeURIComponent(record.eventId)}`,
    read: record.read === true,
    email: emailFor(record, admin, env),
  };
}

export function presentEnrolment(record) {
  return {
    eventId: record.eventId,
    providerName: record.providerName,
    providerCode: record.providerCode,
    firstName: record.firstName,
    lastName: record.lastName,
    dateOfBirth: record.dateOfBirth,
    email: record.email,
    mobile: record.mobile,
    street: record.street,
    suburb: record.suburb,
    state: record.state,
    postcode: record.postcode,
    country: record.country || 'New Zealand',
    courseName: record.courseName,
    courseCode: record.courseCode,
    totalAmount: record.totalAmount,
    upfrontAmount: record.upfrontAmount,
    instalmentAmount: record.instalmentAmount,
    instalmentCount: record.instalmentCount,
    frequency: record.frequency,
    firstPaymentDate: record.firstPaymentDate,
    planNumber: record.planNumber,
    checkoutId: record.checkoutId,
    providerOrderId: record.providerOrderId,
    completedAt: record.activatedAt,
    providerStatus: PROVIDER_STATUS,
  };
}

export function studentNameFromOpportunity(row = {}) {
  const formFirst = text(row.Form_Student_First_Name__c);
  const formLast = text(row.Form_Student_Last_Name__c);
  if (formFirst || formLast) {
    return { firstName: formFirst, lastName: formLast };
  }

  const contact = row.Payer_Contact__r || null;
  const enrolmentEmail = text(row.Email__c).toLowerCase();
  const contactEmail = text(contact?.Email).toLowerCase();
  const sameContact = text(contact?.Id || row.Payer_Contact__c) !== ''
    && text(row.Payer_Contact__c) === text(contact?.Id || row.Payer_Contact__c);
  const emailMatches = enrolmentEmail !== '' && enrolmentEmail === contactEmail;

  if (contact && sameContact && emailMatches) {
    return {
      firstName: text(contact.FirstName),
      lastName: text(contact.LastName),
    };
  }

  const fullName = text(contact?.Name);
  if (fullName && emailMatches) {
    const [firstName, ...rest] = fullName.split(/\s+/);
    return { firstName: firstName || '', lastName: rest.join(' ') };
  }

  return { firstName: '', lastName: '' };
}

export function mapSelfEnrolOpportunity(row = {}) {
  const names = studentNameFromOpportunity(row);
  const activatedAt = row.Student_Agreement_Accepted_At__c
    || row.Agreement_Date__c
    || row.CreatedDate
    || '';

  return {
    eventId: activationEventId(row.Id, row.Provider_Code__c),
    opportunityId: row.Id,
    providerCode: text(row.Provider_Code__c).toUpperCase(),
    providerName: row.Education_Provider__c || '',
    courseName: row.Course_Name__c || '',
    courseCode: row.Enrolment_Course_Code__c || '',
    planNumber: row.Plan_Number__c || '',
    activatedAt,
    confirmedAt: row.Checkout_Confirmed_At__c || row.confirmationHistoryAt || '',
    checkoutId: row.Checkout_ID__c || '',
    checkoutStatus: row.Checkout_Status__c || '',
    providerOrderId: row.Provider_Order_ID__c || '',
    firstName: names.firstName,
    lastName: names.lastName,
    dateOfBirth: row.Date_of_Birth__c || '',
    email: row.Email__c || '',
    mobile: row.Mobile__c || '',
    street: row.Street_Address__c || '',
    suburb: row.City_Suburb__c || '',
    state: row.State_Province_or_Region__c || '',
    postcode: row.Postal_Code__c || '',
    country: row.Country__c || 'New Zealand',
    totalAmount: row.Amount ?? '',
    upfrontAmount: row.Upfront_Payment__c ?? '',
    instalmentAmount: row.Value_of_Each_Instalment__c ?? '',
    instalmentCount: row.Number_of_Installments__c ?? '',
    frequency: row.Payment_Frequency__c || '',
    firstPaymentDate: row.First_Payment_Date__c || '',
    recipientEmail: row.Sales_Agent_Email__c || '',
    recipientName: row.Sales_Agent_Name__c || '',
    providerStatus: PROVIDER_STATUS,
  };
}

export function enrolmentFromSalesforce(row = {}) {
  const decision = evaluateSelfEnrol({
    enrolmentType: row.Enrolment_Type__c,
    stage: row.StageName,
    checkoutStatus: row.Checkout_Status__c,
    providerName: row.Education_Provider__c,
  });

  if (!decision.notify) {
    return null;
  }

  return mapSelfEnrolOpportunity(row);
}

const ENROLMENT_COLUMNS = [
  'Id',
  'CreatedDate',
  'Plan_Number__c',
  'Education_Provider__c',
  'Provider_Code__c',
  'Enrolment_Type__c',
  'StageName',
  'Checkout_Status__c',
  'Checkout_ID__c',
  'Provider_Order_ID__c',
  'Course_Name__c',
  'Enrolment_Course_Code__c',
  'Form_Student_First_Name__c',
  'Form_Student_Last_Name__c',
  'Date_of_Birth__c',
  'Email__c',
  'Mobile__c',
  'Street_Address__c',
  'City_Suburb__c',
  'State_Province_or_Region__c',
  'Postal_Code__c',
  'Country__c',
  'Amount',
  'Upfront_Payment__c',
  'Value_of_Each_Instalment__c',
  'Number_of_Installments__c',
  'Payment_Frequency__c',
  'First_Payment_Date__c',
  'Sales_Agent_Email__c',
  'Sales_Agent_Name__c',
  'Agreement_Date__c',
  'Student_Agreement_Accepted_At__c',
  'Payer_Contact__c',
  'Payer_Contact__r.FirstName',
  'Payer_Contact__r.LastName',
  'Payer_Contact__r.Email',
  'Payer_Contact__r.Name',
];

export const DISPATCH_PAGE_SIZE = 200;

export function soqlDateTime(value) {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) {
    return '';
  }

  return at.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function parseDispatchCursor(value) {
  const raw = String(value || '');
  const [at, id] = raw.split('|');
  if (!at || !id || !soqlDateTime(at)) {
    return null;
  }

  return { at, id };
}

export function encodeDispatchCursor(record) {
  const at = soqlDateTime(record?.confirmedAt);
  const id = String(record?.opportunityId || record?.Id || '');
  if (!at || !id) {
    return '';
  }

  return `${at}|${id}`;
}

export function buildSelfEnrolNotificationQuery(educationProviderPredicate) {
  if (!educationProviderPredicate) {
    return null;
  }

  return `SELECT ${ENROLMENT_COLUMNS.join(', ')} FROM Opportunity WHERE Enrolment_Type__c = '${SELF_ENROL}' AND StageName IN ('${SIGNED_STAGE}', '${ACTIVE_STAGE}') AND ${educationProviderPredicate} ORDER BY Agreement_Date__c DESC NULLS LAST LIMIT 50`;
}

const DISPATCH_COLUMNS = [...ENROLMENT_COLUMNS, 'Checkout_Confirmed_At__c'];

export function buildSelfEnrolDispatchQuery({ sinceIso, cursor, pageSize = DISPATCH_PAGE_SIZE } = {}) {
  const since = soqlDateTime(sinceIso);
  if (!since) {
    return null;
  }

  const size = Math.min(Math.max(Number(pageSize) || DISPATCH_PAGE_SIZE, 1), 200);
  let where = `Enrolment_Type__c = '${SELF_ENROL}' AND StageName IN ('${SIGNED_STAGE}', '${ACTIVE_STAGE}') AND Checkout_Status__c = '${CONFIRMED_CHECKOUT}' AND Checkout_Confirmed_At__c >= ${since}`;
  const parsed = cursor && cursor.at ? cursor : parseDispatchCursor(cursor);
  if (parsed?.at && parsed?.id) {
    const at = soqlDateTime(parsed.at);
    where += ` AND ((Checkout_Confirmed_At__c > ${at}) OR (Checkout_Confirmed_At__c = ${at} AND Id > '${escapeSoqlLiteral(parsed.id)}'))`;
  }

  return `SELECT ${DISPATCH_COLUMNS.join(', ')} FROM Opportunity WHERE ${where} ORDER BY Checkout_Confirmed_At__c ASC, Id ASC LIMIT ${size}`;
}

export function buildCheckoutConfirmationHistoryQuery({ sinceIso, cursor, pageSize = DISPATCH_PAGE_SIZE } = {}) {
  const since = soqlDateTime(sinceIso);
  if (!since) {
    return null;
  }

  const size = Math.min(Math.max(Number(pageSize) || DISPATCH_PAGE_SIZE, 1), 200);
  let where = `Field = 'Checkout_Status__c' AND CreatedDate >= ${since}`;
  const parsed = cursor && cursor.at ? cursor : parseDispatchCursor(cursor);
  if (parsed?.at && parsed?.id) {
    const at = soqlDateTime(parsed.at);
    where += ` AND ((CreatedDate > ${at}) OR (CreatedDate = ${at} AND Id > '${escapeSoqlLiteral(parsed.id)}'))`;
  }

  return `SELECT Id, OpportunityId, NewValue, CreatedDate FROM OpportunityFieldHistory WHERE ${where} ORDER BY CreatedDate ASC, Id ASC LIMIT ${size}`;
}

function withoutSoqlColumn(soql, column) {
  return soql
    .replace(`, ${column}`, '')
    .replace(`${column}, `, '')
    .replace(`, ${column.replaceAll('.', '_')}`, '');
}

export async function querySelfEnrolOpportunities(client, educationProviderPredicate) {
  let current = buildSelfEnrolNotificationQuery(educationProviderPredicate);
  if (!current || !client) {
    return [];
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const result = await client.query(current);
      return (result?.records || [])
        .map((row) => enrolmentFromSalesforce(row))
        .filter(Boolean);
    } catch (error) {
      const column = String(error?.column || '');
      const next = column && current.includes(column)
        ? withoutSoqlColumn(current, column)
        : current;
      if (!column || next === current) {
        throw error;
      }
      console.error('enrolment_notification_field_unavailable', column);
      current = next;
    }
  }

  throw new Error('Salesforce query failed.');
}

async function queryOpportunitiesById(client, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) {
    return [];
  }

  let current = `SELECT ${ENROLMENT_COLUMNS.join(', ')} FROM Opportunity WHERE Id IN (${unique.map((id) => `'${escapeSoqlLiteral(id)}'`).join(',')})`;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const result = await client.query(current);
      return result?.records || [];
    } catch (error) {
      const column = String(error?.column || '');
      const next = column && current.includes(column)
        ? withoutSoqlColumn(current, column)
        : current;
      if (!column || next === current) {
        throw error;
      }
      current = next;
    }
  }

  return [];
}

async function queryDispatchFromOpportunity(client, sinceIso, pageSize) {
  const records = [];
  let cursor = null;

  for (let page = 0; page < 20; page += 1) {
    let current = buildSelfEnrolDispatchQuery({ sinceIso, cursor, pageSize });
    let rows = [];
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const result = await client.query(current);
        rows = result?.records || [];
        break;
      } catch (error) {
        const column = String(error?.column || '');
        if (column === 'Checkout_Confirmed_At__c') {
          return null;
        }
        const next = column && current.includes(column)
          ? withoutSoqlColumn(current, column)
          : current;
        if (!column || next === current) {
          throw error;
        }
        current = next;
      }
    }

    for (const row of rows) {
      const mapped = enrolmentFromSalesforce({
        ...row,
        confirmationHistoryAt: row.Checkout_Confirmed_At__c,
      });
      if (mapped) {
        records.push(mapped);
      }
    }

    if (rows.length < pageSize) {
      break;
    }

    const last = rows[rows.length - 1];
    cursor = {
      at: last.Checkout_Confirmed_At__c,
      id: last.Id,
    };
    if (!cursor.at || !cursor.id) {
      break;
    }
  }

  return records;
}

async function queryDispatchFromFieldHistory(client, sinceIso, pageSize) {
  const confirmed = new Map();
  let cursor = null;

  for (let page = 0; page < 20; page += 1) {
    const soql = buildCheckoutConfirmationHistoryQuery({ sinceIso, cursor, pageSize });
    const result = await client.query(soql);
    const rows = result?.records || [];
    for (const row of rows) {
      if (String(row.NewValue || '') !== CONFIRMED_CHECKOUT || !row.OpportunityId) {
        continue;
      }
      if (!confirmed.has(row.OpportunityId)) {
        confirmed.set(row.OpportunityId, row.CreatedDate);
      }
    }

    if (rows.length < pageSize) {
      break;
    }

    const last = rows[rows.length - 1];
    cursor = { at: last.CreatedDate, id: last.Id };
    if (!cursor.at || !cursor.id) {
      break;
    }
  }

  const opportunities = await queryOpportunitiesById(client, [...confirmed.keys()]);
  return opportunities
    .map((row) => enrolmentFromSalesforce({
      ...row,
      confirmationHistoryAt: confirmed.get(row.Id),
    }))
    .filter(Boolean)
    .sort((left, right) => String(left.confirmedAt).localeCompare(String(right.confirmedAt))
      || String(left.opportunityId).localeCompare(String(right.opportunityId)));
}

export async function queryDispatchEnrolments(client, env = process.env, { pageSize = DISPATCH_PAGE_SIZE } = {}) {
  const since = emailCutoff(env);
  if (since == null || !client) {
    return [];
  }

  const sinceIso = new Date(since).toISOString();
  try {
    const fromOpportunity = await queryDispatchFromOpportunity(client, sinceIso, pageSize);
    if (fromOpportunity) {
      return fromOpportunity;
    }
  } catch (error) {
    if (String(error?.column || error?.message || '').includes('Checkout_Confirmed_At__c')) {
      console.error('enrolment_dispatch_field_unavailable', 'Checkout_Confirmed_At__c');
    } else {
      throw error;
    }
  }

  try {
    return await queryDispatchFromFieldHistory(client, sinceIso, pageSize);
  } catch (error) {
    console.error('enrolment_dispatch_history_unavailable', error?.message || 'QUERY_FAILED');
    return [];
  }
}

function recordsFor(env, sourceRecords) {
  if (sourceRecords) {
    return sourceRecords;
  }

  if (notificationsPreviewEnabled(env)) {
    return PREVIEW_ENROLMENTS;
  }

  return [];
}

function visibleRecords(session, env, sourceRecords) {
  if (!session?.ok) {
    return [];
  }

  return recordsFor(env, sourceRecords).filter((record) => canAccessProvider(session, record.providerName));
}

function findRecord(session, env, eventId, sourceRecords) {
  return visibleRecords(session, env, sourceRecords).find((record) => record.eventId === eventId) || null;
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

export function notificationsResponse(session, env = process.env, sourceRecords) {
  const signedOut = denied(session);
  if (signedOut) {
    return signedOut;
  }

  const admin = session.role === 'admin';
  return {
    status: 200,
    body: {
      success: true,
      enabled: true,
      preview: notificationsPreviewEnabled(env) && !sourceRecords,
      notifications: visibleRecords(session, env, sourceRecords).map((record) => presentNotification(record, { admin, env })),
    },
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  };
}

export function enrolmentResponse(session, env = process.env, eventId, sourceRecords) {
  const signedOut = denied(session);
  if (signedOut) {
    return signedOut;
  }

  const record = findRecord(session, env, eventId, sourceRecords);
  if (!record) {
    return {
      status: 404,
      body: { success: false, error: 'That enrolment is not available to this account.' },
      headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
    };
  }

  return {
    status: 200,
    body: { success: true, enrolment: presentEnrolment(record) },
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  };
}

function csvCell(value) {
  let textValue = String(value ?? '');
  if (/^[=+@]/.test(textValue) || /^-(?!\d)/.test(textValue)) {
    textValue = `'${textValue}`;
  }
  return `"${textValue.replaceAll('"', '""')}"`;
}

const CSV_COLUMNS = Object.freeze([
  ['First name', (record) => record.firstName],
  ['Last name', (record) => record.lastName],
  ['Date of birth', (record) => record.dateOfBirth],
  ['Email', (record) => record.email],
  ['Mobile', (record) => record.mobile],
  ['Street', (record) => record.street],
  ['Suburb', (record) => record.suburb],
  ['Region', (record) => record.state],
  ['Postcode', (record) => record.postcode],
  ['Country', (record) => record.country],
  ['Course name', (record) => record.courseName],
  ['Course code', (record) => record.courseCode],
  ['Total plan amount', (record) => record.totalAmount],
  ['Upfront amount', (record) => record.upfrontAmount],
  ['Instalment amount', (record) => record.instalmentAmount],
  ['Instalment count', (record) => record.instalmentCount],
  ['Frequency', (record) => record.frequency],
  ['First payment date', (record) => record.firstPaymentDate],
  ['Plan number', (record) => record.planNumber],
  ['Checkout ID', (record) => record.checkoutId],
  ['Provider order ID', (record) => record.providerOrderId],
  ['Enrolment completed', (record) => record.activatedAt],
  ['Plan status', () => PROVIDER_STATUS],
]);

export function buildEnrolmentCsv(record) {
  const header = CSV_COLUMNS.map(([heading]) => csvCell(heading)).join(',');
  const row = CSV_COLUMNS.map(([, value]) => csvCell(value(record))).join(',');
  return `\uFEFF${header}\n${row}\n`;
}

export function auditEnrolmentDownload({ user, provider, eventId, downloadedAt }) {
  return {
    user: text(user),
    provider: text(provider),
    eventId: text(eventId),
    downloadedAt: downloadedAt || new Date().toISOString(),
  };
}

export function enrolmentCsvResponse(session, env = process.env, eventId, audit = {}, sourceRecords) {
  const detail = enrolmentResponse(session, env, eventId, sourceRecords);
  if (!detail.body?.enrolment) {
    return detail;
  }

  const record = findRecord(session, env, eventId, sourceRecords);
  const downloadedAt = audit.downloadedAt || new Date().toISOString();
  const entry = auditEnrolmentDownload({
    user: audit.user || session.displayName || session.email || '',
    provider: record.providerName,
    eventId: record.eventId,
    downloadedAt,
  });

  return {
    status: 200,
    body: buildEnrolmentCsv(record),
    audit: entry,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="enrolment-${record.planNumber || 'details'}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
    },
  };
}

export function resendResponse(session, env = process.env, eventId, sourceRecords) {
  const signedOut = denied(session);
  if (signedOut) {
    return signedOut;
  }

  if (session.role !== 'admin') {
    return {
      status: 403,
      body: { success: false, error: 'Only a StudentPay administrator can resend a notification.' },
      headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
    };
  }

  const record = findRecord(session, env, eventId, sourceRecords);
  if (!record) {
    return {
      status: 404,
      body: { success: false, error: 'That enrolment is not available to this account.' },
      headers: { 'Cache-Control': 'private, no-store' },
    };
  }

  const decision = planEmailDelivery(decideEmail({
    providerCode: record.providerCode,
    providerName: record.providerName,
    recipient: record.recipientEmail,
    studentEmail: record.email,
  }, env), env);
  const emailStatus = decision.status === 'ready'
    ? { status: 'pending', reason: 'Email transport is not configured.' }
    : decision;

  return {
    status: 200,
    body: {
      success: true,
      eventId: record.eventId,
      emailStatus: emailStatus.status,
      reason: emailStatus.reason,
      sent: false,
    },
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  };
}

export function sessionFromScope(user, scope) {
  if (!scope?.ok) {
    return { ok: false, status: scope?.status || 401 };
  }

  if (scope.empty) {
    return {
      ok: true,
      empty: true,
      role: scope.role || '',
      providerName: '',
      displayName: user?.firstName || user?.fullName || '',
      email: user?.primaryEmailAddress?.emailAddress || '',
      userId: user?.id || '',
    };
  }

  return {
    ok: true,
    empty: false,
    role: scope.role,
    providerName: scope.providerName || '',
    educationProviderPredicate: scope.educationProviderPredicate,
    displayName: user?.firstName || user?.fullName || '',
    email: user?.primaryEmailAddress?.emailAddress || '',
    userId: user?.id || '',
  };
}
