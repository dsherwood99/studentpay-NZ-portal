'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { NOTIFICATION_UNAVAILABLE, notificationsForProvider } from '../../lib/enrolment-notifications.js';

const READ_KEY = 'nz-enrolment-notification-reads';
const READ_EVENT = 'nz-notification-reads';

function readIds() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(READ_KEY) || '[]');
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
}

export function markNotificationRead(eventId) {
  const ids = readIds();
  ids.add(eventId);
  window.localStorage.setItem(READ_KEY, JSON.stringify([...ids]));
  window.dispatchEvent(new Event(READ_EVENT));
}

export function useReadNotifications() {
  const [ids, setIds] = useState(() => new Set());

  useEffect(() => {
    function sync() {
      setIds(readIds());
    }

    sync();
    window.addEventListener(READ_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(READ_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  function mark(eventId) {
    markNotificationRead(eventId);
    setIds(readIds());
  }

  return [ids, mark];
}

function isRead(item, storedIds) {
  return storedIds.has(item.eventId);
}

function when(value) {
  const raw = String(value || '');
  if (raw.includes('T')) {
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) {
      return new Intl.DateTimeFormat('en-NZ', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Pacific/Auckland',
      }).format(date);
    }
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    const date = new Date(`${raw.slice(0, 10)}T00:00:00`);
    if (!Number.isNaN(date.getTime())) {
      return new Intl.DateTimeFormat('en-NZ', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      }).format(date);
    }
  }

  return raw || 'Date unavailable';
}

function displayValue(value) {
  if (value === null || value === undefined || value === '') {
    return '—';
  }

  const raw = String(value);
  if (raw.includes('T') || /^\d{4}-\d{2}-\d{2}/.test(raw)) {
    return when(raw);
  }

  return raw;
}

function money(value) {
  if (value === null || value === undefined || value === '') {
    return '—';
  }

  const amount = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(amount)) {
    return String(value);
  }

  return new Intl.NumberFormat('en-NZ', {
    style: 'currency',
    currency: 'NZD',
    minimumFractionDigits: 2,
  }).format(amount);
}

function emailLabel(status) {
  const value = String(status || '').toLowerCase();
  if (value === 'sent') return 'Email sent';
  if (value === 'pending') return 'Email pending';
  if (value === 'held') return 'Email held';
  if (value === 'ready') return 'Email ready';
  if (value === 'failed') return 'Email failed';
  if (value === 'skipped') return 'Email skipped';
  return status ? `Email ${status}` : 'Email';
}

function emailClass(status) {
  const value = String(status || 'unknown').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return value || 'unknown';
}

function DownloadIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4v10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="m7.5 10.5 4.5 4.5 4.5-4.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 19h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function NotificationMarks({ item, read }) {
  return (
    <span className="notification-marks">
      <span className="notification-chip notification-chip-provider">{item.providerName || 'Provider'}</span>
      <span className="notification-chip notification-chip-type">Enrolment confirmed</span>
      <span className={`notification-chip notification-chip-read ${read ? 'is-read' : 'is-unread'}`}>
        {read ? 'Read' : 'Unread'}
      </span>
    </span>
  );
}

function EmailStatus({ email }) {
  if (!email) {
    return null;
  }

  return (
    <p className="notification-email-row">
      <span className={`notification-chip notification-chip-email is-${emailClass(email.status)}`}>
        {emailLabel(email.status)}
      </span>
      {email.reason ? <span className="notification-email-reason">{email.reason}</span> : null}
    </p>
  );
}

export function NotificationBell({ notifications = [], unavailable = false, providerFilter = '' }) {
  const [open, setOpen] = useState(false);
  const [storedIds, mark] = useReadNotifications();
  const visible = notificationsForProvider(notifications, providerFilter);
  const unread = visible.filter((item) => !isRead(item, storedIds));
  const recent = visible.slice(0, 5);

  return (
    <div className="notification-bell">
      <button
        type="button"
        className="notification-bell-button"
        aria-expanded={open}
        aria-label={unread.length ? `Notifications, ${unread.length} unread` : 'Notifications'}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3.5a5 5 0 0 0-5 5v2.2c0 .7-.2 1.4-.7 2L4.6 15h14.8l-1.7-2.3a3.4 3.4 0 0 1-.7-2V8.5a5 5 0 0 0-5-5Z" fill="none" stroke="currentColor" strokeWidth="1.7" />
          <path d="M9.5 16.5a2.5 2.5 0 0 0 5 0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        </svg>
        {unread.length > 0 ? <span className="notification-count">{unread.length}</span> : null}
      </button>
      {open ? (
        <div className="notification-menu" role="menu">
          {unavailable ? <p className="notification-menu-empty">{NOTIFICATION_UNAVAILABLE}</p> : recent.length === 0 ? <p className="notification-menu-empty">No new notifications</p> : recent.map((item) => {
            const read = isRead(item, storedIds);
            return (
              <Link
                key={item.eventId}
                className={read ? 'is-read' : 'is-unread'}
                href={item.href}
                role="menuitem"
                onClick={() => mark(item.eventId)}
              >
                <strong className="notification-provider">{item.providerName}</strong>
                <span className="notification-menu-course">{item.courseName}</span>
                <span className="notification-menu-meta">{item.planNumber}</span>
                <time dateTime={item.activatedAt || undefined}>{when(item.activatedAt)}</time>
                <span className={`notification-chip notification-chip-read ${read ? 'is-read' : 'is-unread'}`}>{read ? 'Read' : 'Unread'}</span>
              </Link>
            );
          })}
          <Link className="notification-view-all" href="/notifications">View all notifications</Link>
        </div>
      ) : null}
    </div>
  );
}

export function NotificationList({ notifications = [], unavailable = false, providerFilter = '' }) {
  const [storedIds, mark] = useReadNotifications();
  const visible = notificationsForProvider(notifications, providerFilter);
  const unread = visible.filter((item) => !isRead(item, storedIds));

  if (unavailable) {
    return <div className="preview-message preview-error">{NOTIFICATION_UNAVAILABLE}</div>;
  }

  if (!visible.length) {
    return (
      <section className="notification-page" aria-label="Online enrolment notifications">
        <header className="notification-page-head">
          <div>
            <span className="notification-kicker">Inbox</span>
            <h2>Notifications</h2>
          </div>
        </header>
        <div className="notification-empty">No new notifications</div>
      </section>
    );
  }

  return (
    <section className="notification-page" aria-label="Online enrolment notifications">
      <header className="notification-page-head">
        <div>
          <span className="notification-kicker">Inbox</span>
          <h2>Notifications</h2>
          <p>Confirmed online enrolments, newest first.</p>
        </div>
        <span className={`notification-unread-total ${unread.length ? 'has-unread' : ''}`}>
          {unread.length} unread
        </span>
      </header>
      <ul className="notification-list">
        {visible.map((item) => {
          const read = isRead(item, storedIds);
          return (
            <li key={item.eventId} className={read ? 'is-read' : 'is-unread'}>
              <Link className="notification-card" href={item.href} onClick={() => mark(item.eventId)}>
                <span className="notification-card-copy">
                  <NotificationMarks item={item} read={read} />
                  <strong className="notification-card-title">{item.courseName || 'Online enrolment'}</strong>
                  <span className="notification-card-meta">
                    <span>{item.planNumber}</span>
                    <time dateTime={item.activatedAt || undefined}>{when(item.activatedAt)}</time>
                  </span>
                </span>
                <span className="notification-card-open">View</span>
              </Link>
              <EmailStatus email={item.email} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function EnrolmentDetail({ enrolment, adminEmail = null }) {
  const [downloading, setDownloading] = useState(false);
  const [resending, setResending] = useState(false);

  const sections = [
    {
      title: 'Student details',
      rows: [
        ['First name', displayValue(enrolment.firstName)],
        ['Last name', displayValue(enrolment.lastName)],
        ['Date of birth', displayValue(enrolment.dateOfBirth)],
      ],
    },
    {
      title: 'Contact details',
      rows: [
        ['Email', displayValue(enrolment.email)],
        ['Mobile', displayValue(enrolment.mobile)],
      ],
    },
    {
      title: 'Address',
      rows: [
        ['Street', displayValue(enrolment.street)],
        ['Suburb', displayValue(enrolment.suburb)],
        ['Region', displayValue(enrolment.state)],
        ['Postcode', displayValue(enrolment.postcode)],
        ['Country', displayValue(enrolment.country)],
      ],
    },
    {
      title: 'Course and plan',
      rows: [
        ['Course', displayValue(enrolment.courseName)],
        ['Course code', displayValue(enrolment.courseCode)],
        ['Total plan amount', money(enrolment.totalAmount)],
        ['Upfront amount', money(enrolment.upfrontAmount)],
        ['Instalment amount', money(enrolment.instalmentAmount)],
        ['Instalment count', displayValue(enrolment.instalmentCount)],
        ['Frequency', displayValue(enrolment.frequency)],
        ['First payment date', displayValue(enrolment.firstPaymentDate)],
        ['StudentPay plan', displayValue(enrolment.planNumber)],
      ],
    },
    {
      title: 'Enrolment references',
      rows: [
        ['Checkout ID', displayValue(enrolment.checkoutId)],
        ['Provider order', displayValue(enrolment.providerOrderId)],
        ['Enrolment completed', displayValue(enrolment.completedAt)],
        ['Status', displayValue(enrolment.providerStatus || 'Confirmed')],
      ],
    },
  ];

  async function download() {
    if (downloading) {
      return;
    }
    setDownloading(true);
    try {
      const response = await fetch(`/api/enrolment-notifications/${encodeURIComponent(enrolment.eventId)}/csv`, {
        cache: 'no-store',
      });
      if (!response.ok) {
        window.alert('The enrolment CSV is not available for this account.');
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `enrolment-${enrolment.planNumber || 'details'}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  }

  async function resend() {
    if (resending) {
      return;
    }
    setResending(true);
    try {
      const response = await fetch(`/api/enrolment-notifications/${encodeURIComponent(enrolment.eventId)}/resend`, {
        method: 'POST',
        cache: 'no-store',
      });
      const data = await response.json().catch(() => ({}));
      window.alert(data.sent ? 'Notification sent.' : (data.reason || 'The notification was not sent.'));
    } finally {
      setResending(false);
    }
  }

  return (
    <section className="enrolment-detail" aria-label="Enrolment details">
      <Link className="notification-back" href="/notifications">Back to notifications</Link>
      <header className="enrolment-hero">
        <div className="enrolment-hero-copy">
          <span className="notification-marks">
            <span className="notification-chip notification-chip-provider">{enrolment.providerName || 'Provider'}</span>
            <span className="notification-chip notification-chip-type">Enrolment confirmed</span>
            <span className="notification-chip notification-chip-status">{enrolment.providerStatus || 'Confirmed'}</span>
          </span>
          <h2>{enrolment.courseName || 'New Online Enrolment Confirmed'}</h2>
          <p className="enrolment-plan">{enrolment.planNumber || 'Plan unavailable'}</p>
          <p className="enrolment-when">Completed {displayValue(enrolment.completedAt)}</p>
        </div>
        <div className="enrolment-actions">
          <button
            type="button"
            className="notification-download"
            onClick={download}
            disabled={downloading}
          >
            <DownloadIcon />
            {downloading ? 'Preparing CSV…' : 'Download CSV'}
          </button>
          {adminEmail ? (
            <div className="notification-email-panel">
              <EmailStatus email={adminEmail} />
              <button
                type="button"
                className="notification-resend"
                onClick={resend}
                disabled={resending}
              >
                {resending ? 'Sending…' : 'Resend email'}
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <div className="enrolment-sections">
        {sections.map((section) => (
          <section key={section.title} className="enrolment-section">
            <h3>{section.title}</h3>
            <dl>
              {section.rows.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </section>
  );
}
