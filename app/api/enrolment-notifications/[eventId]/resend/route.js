import { currentUser } from '@clerk/nextjs/server';
import { resendNotification } from '../../../../../lib/enrolment-dispatch.js';
import {
  authorisedLiveEnrolments,
  createNotificationRuntime,
  loadNotificationSession,
  notificationHttpResponse,
  notificationRuntimeAvailable,
  unavailableNotificationResponse,
} from '../../../../../lib/enrolment-live.js';

export const dynamic = 'force-dynamic';

export async function POST(_request, context) {
  const params = await context.params;
  const session = await loadNotificationSession(await currentUser());
  let records;

  try {
    records = await authorisedLiveEnrolments(process.env, session);
  } catch (error) {
    console.error('enrolment_notifications_unavailable', error?.column || error?.message || 'QUERY_FAILED');
    return unavailableNotificationResponse();
  }

  const runtime = notificationRuntimeAvailable(process.env)
    ? createNotificationRuntime(process.env)
    : {};

  return notificationHttpResponse(
    await resendNotification({
      session,
      env: process.env,
      eventId: decodeURIComponent(params.eventId || ''),
      sourceRecords: records,
      store: runtime.store,
      send: runtime.send,
    }),
  );
}
