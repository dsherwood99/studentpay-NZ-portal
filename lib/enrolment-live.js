import { attachDeliveries, createSalesforceTaskStore } from './enrolment-delivery.js';
import { createSalesforceEmailTransport } from './enrolment-email.js';
import {
  NOTIFICATION_UNAVAILABLE,
  notificationsPreviewEnabled,
  querySelfEnrolOpportunities,
  sessionFromScope,
} from './enrolment-notifications.js';
import { resolveProviderScope } from './provider-scope.js';
import {
  fetchAllSalesforceRecords,
  getSalesforceToken,
  salesforceMutate,
  usesSalesforceJwt,
} from './salesforce.js';

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': 'noindex, nofollow',
};

export function extractInvalidField(error) {
  const text = String(error?.column || error?.message || '');
  const match = text.match(/No such column '([^']+)'/i);
  return match ? match[1] : String(error?.column || '');
}

export async function querySalesforceSoql(soql) {
  const tokenData = await getSalesforceToken();
  try {
    const records = await fetchAllSalesforceRecords({
      instanceUrl: tokenData.instance_url,
      accessToken: tokenData.access_token,
      initialQuery: soql,
    });
    return { records };
  } catch (error) {
    const wrapped = new Error(error instanceof Error ? error.message : 'Salesforce query failed.');
    wrapped.column = extractInvalidField(error);
    throw wrapped;
  }
}

export async function authorisedLiveEnrolments(env, session, queryFn = querySalesforceSoql) {
  if (!session?.ok || notificationsPreviewEnabled(env)) {
    return undefined;
  }

  if (session.empty || !session.educationProviderPredicate) {
    return [];
  }

  return querySelfEnrolOpportunities({ query: queryFn }, session.educationProviderPredicate);
}

export function unavailableNotificationResponse() {
  return Response.json({
    success: false,
    error: NOTIFICATION_UNAVAILABLE,
  }, {
    status: 503,
    headers: PRIVATE_HEADERS,
  });
}

export function notificationHttpResponse(result) {
  if (typeof result.body === 'string') {
    return new Response(result.body, {
      status: result.status,
      headers: result.headers,
    });
  }

  return Response.json(result.body, {
    status: result.status,
    headers: result.headers,
  });
}

export async function loadNotificationSession(user) {
  return sessionFromScope(user, resolveProviderScope(user));
}

export function notificationRuntimeAvailable(env = process.env) {
  return usesSalesforceJwt()
    || Boolean(env.SALESFORCE_CLIENT_ID && env.SALESFORCE_CLIENT_SECRET);
}

export function createNotificationRuntime(env = process.env) {
  const query = async (soql) => {
    const result = await querySalesforceSoql(soql);
    return result.records || [];
  };

  return {
    store: createSalesforceTaskStore({
      query,
      insert: async (fields) => salesforceMutate({
        method: 'POST',
        path: '/services/data/v61.0/sobjects/Task',
        body: fields,
      }),
      update: async (id, fields, options = {}) => salesforceMutate({
        method: 'PATCH',
        path: `/services/data/v61.0/sobjects/Task/${id}`,
        body: fields,
        headers: options.ifUnmodifiedSince
          ? { 'If-Unmodified-Since': new Date(options.ifUnmodifiedSince).toUTCString() }
          : undefined,
      }),
    }),
    send: createSalesforceEmailTransport({
      env,
      invoke: async (input) => salesforceMutate({
        method: 'POST',
        path: '/services/data/v61.0/actions/standard/emailSimple',
        body: { inputs: [input] },
      }),
    }),
  };
}

export async function withDeliveries(records, store) {
  if (!store || !Array.isArray(records) || records.length === 0) {
    return records;
  }

  try {
    return await attachDeliveries(store, records);
  } catch (error) {
    console.error('enrolment_delivery_unavailable', error?.message || 'QUERY_FAILED');
    return records;
  }
}

export { PRIVATE_HEADERS };
