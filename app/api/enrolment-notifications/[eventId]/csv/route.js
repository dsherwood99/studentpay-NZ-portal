import { currentUser } from '@clerk/nextjs/server';
import {
  authorisedLiveEnrolments,
  loadNotificationSession,
  notificationHttpResponse,
  unavailableNotificationResponse,
} from '../../../../../lib/enrolment-live.js';
import { enrolmentCsvResponse } from '../../../../../lib/enrolment-notifications.js';

export const dynamic = 'force-dynamic';

export async function GET(_request, context) {
  const params = await context.params;
  const session = await loadNotificationSession(await currentUser());
  let records;

  try {
    records = await authorisedLiveEnrolments(process.env, session);
  } catch (error) {
    console.error('enrolment_notifications_unavailable', error?.column || error?.message || 'QUERY_FAILED');
    return unavailableNotificationResponse();
  }

  const result = enrolmentCsvResponse(
    session,
    process.env,
    decodeURIComponent(params.eventId || ''),
    { downloadedAt: new Date().toISOString() },
    records,
  );

  if (result.audit) {
    console.info(JSON.stringify({
      audit: 'enrolment_csv_download',
      user: result.audit.user,
      provider: result.audit.provider,
      eventId: result.audit.eventId,
      downloadedAt: result.audit.downloadedAt,
    }));
  }

  return notificationHttpResponse(result);
}
