'use client';

import { use } from 'react';
import PreviewPortal from '../../preview/PreviewPortal';

export default function EnrolmentNotificationPage({ params }) {
  const { eventId } = use(params);
  return (
    <PreviewPortal
      section="notifications"
      enrolmentEventId={decodeURIComponent(eventId || '')}
    />
  );
}
