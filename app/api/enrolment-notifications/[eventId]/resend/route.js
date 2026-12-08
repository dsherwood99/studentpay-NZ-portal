import { currentUser } from '@clerk/nextjs/server';
import {
  authorisedLiveEnrolments,
  loadNotificationSession,
  notificationHttpResponse,
  unavailableNotificationResponse,
} from '../../../../../lib/enrolment-live.js';
import { resendResponse } from '../../../../../lib/enrolment-notifications.js';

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

  return notificationHttpResponse(
    resendResponse(
      session,
      process.env,
      decodeURIComponent(params.eventId || ''),
      records,
    ),
  );
}
