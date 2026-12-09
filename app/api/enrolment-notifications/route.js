import { currentUser } from '@clerk/nextjs/server';
import {
  authorisedLiveEnrolments,
  createNotificationRuntime,
  loadNotificationSession,
  notificationHttpResponse,
  notificationRuntimeAvailable,
  unavailableNotificationResponse,
  withDeliveries,
} from '../../../lib/enrolment-live.js';
import { notificationsResponse } from '../../../lib/enrolment-notifications.js';

export const dynamic = 'force-dynamic';

export async function GET() {
  const session = await loadNotificationSession(await currentUser());
  let records;

  try {
    records = await authorisedLiveEnrolments(process.env, session);
  } catch (error) {
    console.error('enrolment_notifications_unavailable', error?.column || error?.message || 'QUERY_FAILED');
    return unavailableNotificationResponse();
  }

  if (records && notificationRuntimeAvailable(process.env)) {
    records = await withDeliveries(records, createNotificationRuntime(process.env).store);
  }

  return notificationHttpResponse(notificationsResponse(session, process.env, records));
}
