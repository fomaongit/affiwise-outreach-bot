import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Skeleton from '../components/Skeleton.jsx';
import { countryLabel } from '../utils/countryNames.js';

function Bars({ rows, labelKey = 'label', valueKey = 'count', loading = false }) {
  if (loading) {
    return (
      <div className="bars" aria-hidden="true">
        {Array.from({ length: 3 }, (_, index) => (
          <div className="bar-row" key={index}>
            <span className="bar-label"><Skeleton height={12} /></span>
            <div className="bar-track"><Skeleton height={8} style={{ borderRadius: 99 }} /></div>
            <span className="bar-value"><Skeleton width={24} height={12} /></span>
          </div>
        ))}
      </div>
    );
  }
  const max = Math.max(1, ...rows.map((row) => Number(row[valueKey]) || 0));
  if (!rows.length) return <div className="muted small">No data yet.</div>;
  return (
    <div className="bars">
      {rows.map((row, index) => (
        <div className="bar-row" key={index}>
          <span className="bar-label">{row[labelKey]}</span>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(Number(row[valueKey]) / max) * 100}%` }} />
          </div>
          <span className="bar-value">{row[valueKey]}</span>
        </div>
      ))}
    </div>
  );
}

const ACCOUNTS_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <circle cx="9" cy="7" r="4" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
  </svg>
);
const SENT_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="22" y1="2" x2="11" y2="13" />
    <polygon points="22 2 15 22 11 13 2 9 22 2" />
  </svg>
);
const REPLIES_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
  </svg>
);
const NEGATIVE_REPLIES_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <path d="M8 15s1.5-2 4-2 4 2 4 2" />
    <path d="M9 9h.01M15 9h.01" />
  </svg>
);
const POSITIVE_REPLIES_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <path d="M8 14s1.5 2 4 2 4-2 4-2" />
    <path d="M9 9h.01M15 9h.01" />
  </svg>
);
const SCHEDULED_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);
const IGNORED_ICON = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 12s3.2-6 9-6 9 6 9 6-3.2 6-9 6-9-6-9-6z" />
    <circle cx="12" cy="12" r="2.5" />
    <path d="m4 4 16 16" />
  </svg>
);

export default function HomePage() {
  const initialStats = api.getCached('/home/stats');
  const [stats, setStats] = useState(() => initialStats ?? null);
  const [quantity, setQuantity] = useState(() => api.getCached('/analytics/quantity') ?? null);
  const [running, setRunning] = useState(() => Boolean(initialStats?.outreachRunning));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [startMsg, setStartMsg] = useState(null);
  const [confirmAction, setConfirmAction] = useState(null); // null | 'start' | 'stop'
  const loadVersion = useRef(0);

  async function load({ force = false } = {}) {
    const version = ++loadVersion.current;
    const [statsResult, quantityResult] = await Promise.allSettled([
      api.get('/home/stats', { force }),
      api.get('/analytics/quantity', { force }),
    ]);
    if (version !== loadVersion.current) return;

    const errors = [];
    if (statsResult.status === 'fulfilled') {
      const s = statsResult.value;
      setStats(s);
      setRunning(!!s.outreachRunning);
    } else {
      errors.push(statsResult.reason);
    }
    if (quantityResult.status === 'fulfilled') setQuantity(quantityResult.value);
    else errors.push(quantityResult.reason);
    setError(errors[0]?.message || null);
  }

  useEffect(() => {
    load();
    const id = setInterval(() => load({ force: true }), 15000);
    return () => clearInterval(id);
  }, []);

  async function toggle() {
    if (!confirmAction) return;
    setBusy(true);
    setError(null);
    setStartMsg(null);
    try {
      if (confirmAction === 'stop') {
        await api.post('/outreach/stop', {});
        setRunning(false);
        setStartMsg('Outreach stopped.');
      } else {
        await api.post('/outreach/start', {});
        setRunning(true);
        const accounts = stats?.counts?.activeAccounts ?? 0;
        if (accounts > 0) {
          setStartMsg('Outreach started. The scheduler will send according to the 24h plan.');
        } else {
          setStartMsg('Scheduler is running. Add accounts on the Accounts tab to begin sending.');
        }
      }
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
      setConfirmAction(null);
      setTimeout(() => setStartMsg(null), 4000);
    }
  }

  const counts = stats?.counts || {};

  const kpis = [
    {
      label: 'Active accounts',
      value: counts.activeAccounts ?? 0,
      icon: ACCOUNTS_ICON,
      tone: 'indigo',
    },
    {
      label: 'Sent today',
      value: counts.sentToday ?? 0,
      icon: SENT_ICON,
      tone: 'blue',
      title: 'First messages sent today (UTC). Follow-ups and handover messages are not counted.',
    },
    {
      label: 'Sent so far',
      value: counts.sentSoFar ?? 0,
      icon: SENT_ICON,
      tone: 'violet',
      title: 'First messages sent, all time. Follow-ups and handover messages are not counted.',
    },
    {
      label: 'Replies today',
      value: counts.repliesToday ?? 0,
      icon: REPLIES_ICON,
      tone: 'cyan',
      title: 'Inbound replies received today (UTC). Positive + negative.',
    },
    {
      label: 'Replies so far',
      value: counts.repliesSoFar ?? 0,
      icon: REPLIES_ICON,
      tone: 'teal',
      title: 'Inbound replies received, all time. Positive + negative.',
    },
    {
      label: 'Positive replies today',
      value: counts.positiveRepliesToday ?? 0,
      icon: POSITIVE_REPLIES_ICON,
      tone: 'emerald',
      title: 'Replies Claude classified as explicitly positive today (UTC).',
    },
    {
      label: 'Positive replies so far',
      value: counts.positiveRepliesSoFar ?? 0,
      icon: POSITIVE_REPLIES_ICON,
      tone: 'green',
      title: 'Replies Claude classified as explicitly positive, all time.',
    },
    {
      label: 'Negative replies today',
      value: counts.negativeRepliesToday ?? 0,
      icon: NEGATIVE_REPLIES_ICON,
      tone: 'amber',
      title: 'Replies today (UTC) that were not explicitly positive (stop, greeting, auto-reply, or unclassified).',
    },
    {
      label: 'Negative replies so far',
      value: counts.negativeRepliesSoFar ?? 0,
      icon: NEGATIVE_REPLIES_ICON,
      tone: 'orange',
      title: 'Replies that were not explicitly positive, all time.',
    },
    {
      label: 'Ignored so far',
      value: counts.ignoredSoFar ?? 0,
      icon: IGNORED_ICON,
      tone: 'rose',
      title: 'Leads who never replied after the full follow-up cadence, or who blocked us before the cadence finished. All time.',
    },
    {
      label: 'Queued (active accounts)',
      value: counts.scheduled ?? 0,
      icon: SCHEDULED_ICON,
      tone: 'pink',
      title: 'Pending jobs assigned to active, unheld accounts with sessions and bound proxies.',
    },
  ];
  const healthCounts = new Map();
  for (const row of quantity?.byStatus || []) {
    const label = ['limited', 'banned', 'needs_relogin'].includes(row.status)
      ? 'Restricted'
      : row.status === 'paused'
        ? 'Inactive (insufficient proxies)'
        : row.status.charAt(0).toUpperCase() + row.status.slice(1);
    healthCounts.set(label, (healthCounts.get(label) || 0) + row.count);
  }
  const healthRows = [...healthCounts].map(([label, count]) => ({ label, count }));

  return (
    <div className="page">
      {error && <div className="alert error">{error}</div>}
      {startMsg && <div className="alert success">{startMsg}</div>}

      <section className="home-hero">
        <button
          className={`start-stop-btn ${running ? 'running' : ''}`}
          onClick={() => setConfirmAction(running ? 'stop' : 'start')}
          disabled={busy || stats === null}
          aria-pressed={running === true}
        >
          <span className="state-icon">{stats === null ? <Skeleton width={18} height={18} /> : running ? '⏸' : '▶'}</span>
          <span className="state-action">{stats === null ? <Skeleton width={66} height={18} /> : running ? 'Running' : 'Start'}</span>
          <span className="state-label">outreach</span>
        </button>
        <p className="home-subtitle">
          {stats === null
            ? <Skeleton width="min(360px, 80vw)" height={14} />
            : running
              ? 'Outreach is live — sending per the 24h schedule.'
              : 'Tap to start the outreach scheduler.'}
        </p>
      </section>

      <section className="stat-grid">
        {kpis.map((kpi) => (
          <div className={`kpi-card${kpi.tone ? ` kpi-${kpi.tone}` : ''}`} key={kpi.label} title={kpi.title}>
            <div className="kpi-top">
              <div className="kpi-icon">{kpi.icon}</div>
            </div>
            <div className="kpi-num">
              {stats === null ? <Skeleton width={48} height={28} /> : Number(kpi.value || 0).toLocaleString()}
            </div>
            <div className="kpi-lbl">{kpi.label}</div>
          </div>
        ))}
      </section>

      {stats?.pendingProxies > 0 && (
        <div className="alert warn">
          {stats.pendingProxies} account(s) have no proxy.{' '}
          {stats.proxiesNeeded > 0
            ? `Buy ${stats.proxiesNeeded} more ${stats.proxiesNeeded === 1 ? 'proxy' : 'proxies'} on the Accounts tab to cover the remaining accounts.`
            : 'Available proxy slots will be assigned automatically.'}
        </div>
      )}

      <div className="dash-analytics">
        <section className="card">
          <h2>Account overview</h2>
          <div className="stat-row">
            <div className="stat">
              <span className="stat-value">{quantity === null ? <Skeleton width={42} height={22} /> : quantity.total ?? 0}</span>
              <span className="stat-label">Total accounts</span>
            </div>
            <div className="stat">
              <span className="stat-value">
                {quantity === null
                  ? <Skeleton width={42} height={22} />
                  : (quantity.byStatus || []).filter((r) => r.status === 'active').reduce((s, r) => s + r.count, 0)}
              </span>
              <span className="stat-label">Active</span>
            </div>
            <div className="stat">
              <span className="stat-value">
                {quantity === null
                  ? <Skeleton width={42} height={22} />
                  : (quantity.byStatus || []).filter((r) => ['banned', 'limited', 'needs_relogin'].includes(r.status)).reduce((s, r) => s + r.count, 0)}
              </span>
              <span className="stat-label">Restricted</span>
            </div>
          </div>

          <h3>By health</h3>
          <Bars rows={healthRows} loading={quantity === null} />

          <h3>By country</h3>
          <Bars loading={quantity === null} rows={(quantity?.byCountry || []).map((row) => {
            const country = countryLabel(row.countryCode);
            return {
              label: <>{country.flagUrl && <img className="country-flag" src={country.flagUrl} alt="" loading="lazy" />}{country.name}</>,
              count: row.count,
            };
          })} />
        </section>
      </div>

      {confirmAction && (
        <div className="modal-overlay" onClick={() => !busy && setConfirmAction(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{confirmAction === 'stop' ? 'Stop outreach?' : 'Start outreach?'}</h3>
            <p className="muted">
              {confirmAction === 'stop'
                ? 'This pauses the outreach scheduler. Pending jobs stay queued and resume when you start again.'
                : 'This starts the outreach scheduler. It will send messages per the 24h schedule using your active accounts.'}
            </p>
            <div className="modal-actions">
              <button className="btn ghost" disabled={busy} onClick={() => setConfirmAction(null)}>Cancel</button>
              <button
                className={confirmAction === 'stop' ? 'btn danger' : 'primary'}
                disabled={busy}
                onClick={toggle}
              >
                {busy ? 'Working...' : confirmAction === 'stop' ? 'Stop outreach' : 'Start outreach'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
