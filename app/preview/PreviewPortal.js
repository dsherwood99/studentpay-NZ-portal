'use client';

import { useEffect, useState } from 'react';
import { UserButton, useUser } from '@clerk/nextjs';
import PortalShell from '../components/PortalShell';
import NewEnrolment from './NewEnrolment';
import { notificationInboxState } from '../../lib/enrolment-notifications.js';
import './preview.css';

export default function PreviewPortal({
  section = 'dashboard',
  enrolmentEventId = '',
}) {
  const { user, isLoaded: userIsLoaded } = useUser();

  const firstName =
    user?.firstName ||
    user?.fullName ||
    user?.primaryEmailAddress?.emailAddress ||
    'there';

  const [plans, setPlans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [providerName, setProviderName] = useState('');
  const [collections, setCollections] = useState(null);
  const [collectionsLoading, setCollectionsLoading] = useState(true);
  const [collectionsError, setCollectionsError] = useState('');
  const [enrolmentEnabled, setEnrolmentEnabled] = useState(false);
  const [agentName, setAgentName] = useState('');
  const [needsAgentName, setNeedsAgentName] = useState(false);
  const [enrolmentOpen, setEnrolmentOpen] = useState(false);
  const [enrolmentKey, setEnrolmentKey] = useState(0);
  const [notifications, setNotifications] = useState([]);
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [notificationsUnavailable, setNotificationsUnavailable] = useState(false);
  const [enrolmentDetail, setEnrolmentDetail] = useState(null);

  useEffect(() => {
    async function loadPlans() {
      try {
        const response = await fetch('/api/plans', {
          cache: 'no-store',
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(
            typeof data.error === 'string'
              ? data.error
              : 'Unable to load payment plans.'
          );
        }

        setPlans(data.plans || []);
        setProviderName(data.providerName || '');
      } catch (error) {
        console.error('Unable to load plans:', error);
        setErrorMessage(
          error instanceof Error
            ? error.message
            : 'Unable to load payment plans.'
        );
      } finally {
        setLoading(false);
      }
    }

    loadPlans();
  }, []);

  useEffect(() => {
    async function loadCollections() {
      try {
        const response = await fetch('/api/dashboard/collections', {
          cache: 'no-store',
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
          throw new Error(
            typeof data.error === 'string'
              ? data.error
              : 'Unable to load collections.'
          );
        }

        setCollections(data);
      } catch (error) {
        console.error('Unable to load collections:', error);
        setCollectionsError(
          error instanceof Error
            ? error.message
            : 'Unable to load collections.'
        );
      } finally {
        setCollectionsLoading(false);
      }
    }

    loadCollections();
  }, []);

  useEffect(() => {
    async function loadEnrolment() {
      try {
        const response = await fetch('/api/enrolments', { cache: 'no-store' });
        const data = await response.json().catch(() => ({}));

        if (!response.ok || !data.enabled) {
          setEnrolmentEnabled(false);
          return;
        }

        setEnrolmentEnabled(true);
        setProviderName((current) => current || data.providerName || '');
        setAgentName(data.agentName || '');
        setNeedsAgentName(Boolean(data.needsAgentName));
      } catch {
        setEnrolmentEnabled(false);
      }
    }

    loadEnrolment();
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadNotifications() {
      try {
        const response = await fetch('/api/enrolment-notifications', {
          cache: 'no-store',
        });
        const data = await response.json().catch(() => ({}));
        if (cancelled) {
          return;
        }
        const inbox = notificationInboxState({ ok: response.ok, data });
        setNotificationsEnabled(inbox.enabled);
        setNotificationsUnavailable(inbox.unavailable);
        setNotifications(inbox.notifications);
      } catch {
        if (!cancelled) {
          setNotificationsEnabled(true);
          setNotificationsUnavailable(true);
          setNotifications([]);
        }
      }
    }

    loadNotifications();
    return () => {
      cancelled = true;
    };
  }, [providerName]);

  useEffect(() => {
    if (!enrolmentEventId) {
      return undefined;
    }

    let cancelled = false;

    async function loadEnrolmentDetail() {
      try {
        const response = await fetch(
          `/api/enrolment-notifications/${encodeURIComponent(enrolmentEventId)}`,
          { cache: 'no-store' },
        );
        const data = await response.json().catch(() => ({}));
        if (cancelled) {
          return;
        }
        if (!response.ok || !data.enrolment) {
          setEnrolmentDetail(null);
          return;
        }
        const match = notifications.find((item) => item.eventId === data.enrolment.eventId);
        setEnrolmentDetail({ enrolment: data.enrolment, email: match?.email || null });
      } catch {
        if (!cancelled) {
          setEnrolmentDetail(null);
        }
      }
    }

    loadEnrolmentDetail();
    return () => {
      cancelled = true;
    };
  }, [enrolmentEventId, notifications]);

  return (
    <PortalShell
      firstName={userIsLoaded ? firstName : ''}
      providerName={providerName}
      plans={plans}
      loading={loading}
      errorMessage={errorMessage}
      collections={collections}
      collectionsLoading={collectionsLoading}
      collectionsError={collectionsError}
      accountSlot={<UserButton afterSignOutUrl="/sign-in" />}
      enrolmentEnabled={enrolmentEnabled && section !== 'notifications'}
      onNewEnrolment={() => setEnrolmentOpen(true)}
      section={section}
      notifications={notifications}
      notificationsEnabled={notificationsEnabled}
      notificationsUnavailable={notificationsUnavailable}
      enrolmentDetail={section === 'notifications' && enrolmentEventId && enrolmentDetail?.enrolment?.eventId === enrolmentEventId ? enrolmentDetail : null}
      enrolmentView={
        enrolmentOpen ? (
          <NewEnrolment
            key={enrolmentKey}
            providerName={providerName}
            agentName={agentName}
            needsAgentName={needsAgentName}
            onCancel={() => setEnrolmentOpen(false)}
            onCreated={(_enrolment, options) => {
              if (options?.another) {
                setEnrolmentKey((current) => current + 1);
              }
            }}
          />
        ) : null
      }
    />
  );
}
