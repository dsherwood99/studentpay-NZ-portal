import {
  authorisedLiveEnrolments,
  createNotificationRuntime,
  loadNotificationSession,
  notificationHttpResponse,
  notificationRuntimeAvailable,
  unavailableNotificationResponse,
} from '../../../../lib/enrolment-live.js';
import {
  dispatchAuthorized,
  dispatchConfirmedEnrolmentEmails,
} from '../../../../lib/enrolment-dispatch.js';

export const dynamic = 'force-dynamic';

async function handleDispatch(request) {
  if (!dispatchAuthorized(request, process.env)) {
    return Response.json({
      success: false,
      error: 'Dispatch is not authorised.',
    }, {
      status: 401,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  if (!notificationRuntimeAvailable(process.env)) {
    return unavailableNotificationResponse();
  }

  const dryRun = new URL(request.url).searchParams.get('dryRun') === '1';
  const session = await loadNotificationSession({
    publicMetadata: { role: 'admin' },
  });
  let records;

  try {
    records = await authorisedLiveEnrolments(process.env, session);
  } catch (error) {
    console.error('enrolment_notifications_unavailable', error?.column || error?.message || 'QUERY_FAILED');
    return unavailableNotificationResponse();
  }

  const { store, send } = createNotificationRuntime(process.env);
  const results = await dispatchConfirmedEnrolmentEmails({
    records: records || [],
    store,
    send: dryRun ? undefined : send,
    env: process.env,
    dryRun,
  });

  return notificationHttpResponse({
    status: 200,
    body: {
      success: true,
      dryRun,
      dispatched: results.length,
      sent: results.filter((item) => item.action === 'sent').length,
      skipped: results.filter((item) => item.action === 'skipped').length,
      failed: results.filter((item) => item.action === 'failed').length,
      results: results.map((item) => ({
        action: item.action,
        eventId: item.event?.eventId || item.eventId || '',
        reason: item.reason || '',
        sent: item.sent === true,
      })),
    },
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' },
  });
}

export async function GET(request) {
  return handleDispatch(request);
}

export async function POST(request) {
  return handleDispatch(request);
}
