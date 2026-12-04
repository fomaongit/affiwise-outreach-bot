import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Skeleton, { SkeletonRows } from '../components/Skeleton.jsx';
import { shouldClearStartedFeedback } from './advanceSchedulerState.js';

const PAGE_SIZE = 7;

function Pagination({ page, pages, onChange }) {
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <button type="button" className="btn ghost small" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
      <span className="muted small">Page {page} of {pages}</span>
      <button type="button" className="btn ghost small" disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button>
    </div>
  );
}

function localTimeValue(now = new Date()) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

function sameDayOccurrence(time, now) {
  const [hours, minutes] = time.split(':').map(Number);
  const scheduled = new Date(now);
  scheduled.setHours(hours, minutes, 0, 0);
  return scheduled > now ? scheduled.toISOString() : null;
}

function defaultTime(index) {
  return `${String(9 + index * 3).padStart(2, '0')}:00`;
}

function formatSchedulerDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function describeJobError(error) {
  if (!error) return '';
  if (/lead-replied/i.test(error)) return 'The recipient replied before this send.';
  if (/sentToday/i.test(error)) return 'The send was recorded, but its account counter needs attention.';
  if (/PEER_FLOOD/i.test(error)) return 'Telegram blocked this account from sending.';
  if (/FLOOD_WAIT/i.test(error)) return 'Telegram asked this account to wait before sending.';
  if (/USERNAME|PHONE|peer|resolve/i.test(error)) return 'Telegram could not resolve the target.';
  return 'The send attempt did not complete.';
}

function activitySummary(activity) {
  const latest = activity?.latest;
  if (!latest) return null;
  if (latest.sentAt) {
    return {
      label: 'Sent',
      tone: latest.status === 'sent' ? 'ok' : 'warn',
      detail: latest.status === 'sent'
        ? formatSchedulerDate(latest.sentAt)
        : `Recorded ${formatSchedulerDate(latest.sentAt)}; tracking needs attention.`,
    };
  }
  const labels = {
    failed: 'Failed',
    skipped: 'Skipped',
    rescheduled: 'Rescheduled',
  };
  return {
    label: labels[latest.status] || 'No result',
    tone: latest.status === 'failed' ? 'error' : 'muted',
    detail: `${formatSchedulerDate(latest.scheduledAt)}${latest.lastError ? ` · ${describeJobError(latest.lastError)}` : ''}`,
  };
}

export default function AdvancePage() {
  const [holdData, setHoldData] = useState({ items: [], total: 0, page: 1, pages: 1 });
  const [holdLoading, setHoldLoading] = useState(true);
  const [holdLoaded, setHoldLoaded] = useState(false);
  const [holdPage, setHoldPage] = useState(1);
  const [selectedHoldIds, setSelectedHoldIds] = useState(new Set());
  const [phoneNumber, setPhoneNumber] = useState('');
  const [randomQuantity, setRandomQuantity] = useState('');
  const [masterData, setMasterData] = useState({ items: [], total: 0, page: 1, pages: 1 });
  const [masterLoading, setMasterLoading] = useState(true);
  const [masterLoaded, setMasterLoaded] = useState(false);
  const [masterPage, setMasterPage] = useState(1);
  const [masterRunning, setMasterRunning] = useState(false);
  const [configuredAccounts, setConfiguredAccounts] = useState(0);
  const [masterPendingJobs, setMasterPendingJobs] = useState(0);
  const [masterStateLoaded, setMasterStateLoaded] = useState(false);
  const [masterBusy, setMasterBusy] = useState(false);
  const [minimumSendTime, setMinimumSendTime] = useState(() => localTimeValue());
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [slots, setSlots] = useState([]);
  const [leadSearch, setLeadSearch] = useState('');
  const [activeTargetSlot, setActiveTargetSlot] = useState(null);
  const [leadPage, setLeadPage] = useState(1);
  const [leadData, setLeadData] = useState({ items: [], total: 0, page: 1, pages: 1 });
  const [leadLoading, setLeadLoading] = useState(true);
  const [leadLoaded, setLeadLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [scheduleError, setScheduleError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const holdLoadVersion = useRef(0);
  const masterLoadVersion = useRef(0);
  const leadLoadVersion = useRef(0);

  async function loadHold(page = holdPage) {
    const version = ++holdLoadVersion.current;
    setHoldLoading(true);
    setHoldLoaded(false);
    try {
      const data = await api.get(`/accounts/hold-list?page=${page}&limit=${PAGE_SIZE}`);
      if (version !== holdLoadVersion.current) return;
      setHoldData(data);
      setHoldLoaded(true);
      setSelectedHoldIds(new Set());
    } finally {
      if (version === holdLoadVersion.current) setHoldLoading(false);
    }
  }

  async function loadMaster(page = masterPage, { showLoading = true } = {}) {
    const version = ++masterLoadVersion.current;
    if (showLoading) {
      setMasterLoading(true);
      setMasterLoaded(false);
    }
    try {
      const data = await api.get(`/master-scheduler/accounts?page=${page}&limit=${PAGE_SIZE}`);
      if (version !== masterLoadVersion.current) return;
      setMasterData(data);
      setMasterLoaded(true);
    } finally {
      if (version === masterLoadVersion.current) setMasterLoading(false);
    }
  }

  async function loadMasterState() {
    const data = await api.get('/master-scheduler/state');
    const pendingJobs = Number(data.pendingJobs) || 0;
    const running = Boolean(data.masterSchedulerEnabled) && pendingJobs > 0;
    setMasterRunning(running);
    setConfiguredAccounts(Number(data.configuredAccounts) || 0);
    setMasterPendingJobs(pendingJobs);
    setMasterStateLoaded(true);
    setFeedback((current) => (
      shouldClearStartedFeedback(current, { running, pendingJobs }) ? null : current
    ));
  }

  async function loadLeads(page = leadPage, search = leadSearch) {
    const version = ++leadLoadVersion.current;
    setLeadLoading(true);
    setLeadLoaded(false);
    const params = new URLSearchParams({ page: String(page), limit: '100' });
    if (search.trim()) params.set('search', search.trim());
    try {
      const data = await api.get(`/master-scheduler/leads?${params.toString()}`);
      if (version !== leadLoadVersion.current) return;
      setLeadData(data);
      setLeadLoaded(true);
    } finally {
      if (version === leadLoadVersion.current) setLeadLoading(false);
    }
  }

  useEffect(() => {
    loadHold(holdPage).catch((err) => setError(err.message));
  }, [holdPage]);

  useEffect(() => {
    loadMaster(masterPage).catch((err) => setError(err.message));
  }, [masterPage]);

  useEffect(() => {
    loadMasterState().catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      Promise.all([
        loadMaster(masterPage, { showLoading: false }),
        loadMasterState(),
      ]).catch((err) => setError(err.message));
    }, 15000);
    return () => clearInterval(timer);
  }, [masterPage]);

  useEffect(() => {
    const timer = setInterval(() => setMinimumSendTime(localTimeValue()), 15000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => loadLeads().catch((err) => setError(err.message)), 250);
    return () => clearTimeout(timer);
  }, [leadSearch, leadPage]);

  async function runHoldAction(action, body) {
    setBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const result = await api.post('/accounts/hold', body);
      const numbers = result.numbers || [];
      const status = action === 'release' ? 'removed from hold' : 'put on hold';
      setFeedback(`${numbers.length} account(s) ${status}${numbers.length ? `: ${numbers.join(', ')}` : '.'}`);
      await loadHold();
      await loadMaster();
      await loadMasterState();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleHoldSelection(accountId) {
    setSelectedHoldIds((previous) => {
      const next = new Set(previous);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      return next;
    });
  }

  function editSchedule(account) {
    setSelectedAccount(account);
    setSlots((account.masterSchedule?.slots || []).map((slot) => ({
      time: slot.time,
      leadId: slot.leadId,
      target: slot.target || '',
      leadLabel: slot.label || slot.target || '',
    })));
    setLeadSearch('');
    setActiveTargetSlot(null);
    setScheduleError(null);
    setError(null);
    setFeedback(null);
  }

  function changeSlotCount(value) {
    const count = Math.max(0, Math.min(selectedAccount?.dailyLimit || 0, Number(value) || 0));
    setSlots((previous) => Array.from({ length: count }, (_, index) => previous[index] || ({
      time: defaultTime(index),
      leadId: '',
      target: '',
    })));
  }

  function updateSlot(index, key, value) {
    setSlots((previous) => previous.map((slot, slotIndex) => (
      slotIndex === index ? { ...slot, [key]: value } : slot
    )));
  }

  function displayAccountState(account) {
    if (account.onHold) return 'On hold';
    if (['limited', 'banned', 'needs_relogin'].includes(account.status)) return 'Restricted';
    if (account.status === 'paused') return 'Inactive (insufficient proxies)';
    return account.status;
  }

  async function saveSchedule(event) {
    event.preventDefault();
    if (!selectedAccount) return;
    if (slots.some((slot) => !slot.time || !slot.target.trim())) {
      setScheduleError('Enter a Telegram target and send time for every message.');
      return;
    }
    const submittedAt = new Date();
    const scheduledSlots = slots.map((slot) => {
      const scheduledAt = sameDayOccurrence(slot.time, submittedAt);
      return {
        ...slot,
        scheduledAt,
        timezoneOffsetMinutes: scheduledAt
          ? new Date(scheduledAt).getTimezoneOffset()
          : submittedAt.getTimezoneOffset(),
      };
    });
    if (scheduledSlots.some((slot) => !slot.scheduledAt)) {
      setScheduleError('Choose a send time later today. Past times cannot roll over to tomorrow.');
      return;
    }

    setBusy(true);
    setScheduleError(null);
    setError(null);
    setFeedback(null);
    try {
      const result = await api.put(`/master-scheduler/accounts/${encodeURIComponent(selectedAccount.id)}`, {
        slots: scheduledSlots.map((slot) => ({
          time: slot.time,
          leadId: slot.leadId || null,
          target: slot.target,
          scheduledAt: slot.scheduledAt,
          timezoneOffsetMinutes: slot.timezoneOffsetMinutes,
        })),
      });
      setFeedback(`Scheduled ${result.scheduled} message(s); replaced ${result.replaced} previously queued message(s) for ${selectedAccount.number}.`);
      const accountId = selectedAccount.id;
      const wasConfigured = Boolean(selectedAccount.masterSchedule?.enabled);
      const nextScheduledAt = result.slots?.reduce((earliest, slot) => (
        !earliest || new Date(slot.scheduledAt) < new Date(earliest) ? slot.scheduledAt : earliest
      ), null);
      setMasterData((current) => ({
        ...current,
        items: current.items.map((account) => account.id === accountId
          ? {
              ...account,
              masterSchedule: { enabled: Boolean(result.enabled), slots: result.slots || [] },
              activity: {
                ...account.activity,
                pendingCount: result.scheduled || 0,
                nextScheduledAt,
              },
            }
          : account),
      }));
      if (!wasConfigured && result.enabled) setConfiguredAccounts((count) => count + 1);
      setSelectedAccount(null);
      setSlots([]);
      setScheduleError(null);
      void Promise.all([loadMaster(), loadMasterState(), loadLeads(leadPage)])
        .catch((err) => setError(`Saved, but the page could not refresh: ${err.message}`));
    } catch (err) {
      setScheduleError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleMasterScheduler() {
    setMasterBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const enabled = !masterRunning;
      await api.post('/master-scheduler/control', { enabled });
      setMasterRunning(enabled);
      setFeedback(enabled
        ? `Master scheduler started for ${configuredAccounts} configured account(s).`
        : 'Master scheduler stopped. Remaining messages stay queued.');
      void loadMasterState().catch((err) => setError(err.message));
    } catch (err) {
      setError(err.message);
    } finally {
      setMasterBusy(false);
    }
  }

  function chooseLead(slotIndex, lead) {
    setSlots((previous) => previous.map((slot, index) => (
      index === slotIndex
        ? { ...slot, target: lead.target, leadId: lead.id, leadLabel: lead.channelName }
        : slot
    )));
    setLeadSearch('');
    setActiveTargetSlot(null);
  }

  async function clearMasterSchedule() {
    if (!selectedAccount) return;
    setSlots([]);
    setBusy(true);
    setError(null);
    try {
      const result = await api.put(`/master-scheduler/accounts/${encodeURIComponent(selectedAccount.id)}`, { slots: [] });
      setFeedback(`Master schedule cleared. ${result.replaced} queued message(s) were released for the next automatic planning cycle.`);
      const accountId = selectedAccount.id;
      setMasterData((current) => ({
        ...current,
        items: current.items.map((account) => account.id === accountId
          ? {
              ...account,
              masterSchedule: { enabled: false, slots: [] },
              activity: { ...account.activity, pendingCount: 0, nextScheduledAt: null },
            }
          : account),
      }));
      setConfiguredAccounts((count) => Math.max(0, count - (selectedAccount.masterSchedule?.enabled ? 1 : 0)));
      setSelectedAccount(null);
      void Promise.all([loadMaster(), loadMasterState(), loadLeads(leadPage)])
        .catch((err) => setError(`Schedule cleared, but the page could not refresh: ${err.message}`));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      {error && <div className="alert error">{error}</div>}
      {feedback && <div className="alert success">{feedback}</div>}

      <section className="card">
        <h2>Put on hold</h2>
        <div className="alert info" role="note">
          On hold prevents this account from sending scheduled outreach, follow-ups, and automated reply handovers. Queued outreach stays in place and resumes after the hold is removed. Reply detection, read receipts, and account health checks continue normally.
        </div>

        <div className="advance-actions">
          <form className="advance-action" onSubmit={(event) => {
            event.preventDefault();
            runHoldAction('hold', { number: phoneNumber, onHold: true });
            setPhoneNumber('');
          }}>
            <label className="field">
              <span>Hold a specific phone number</span>
              <input
                value={phoneNumber}
                onChange={(event) => setPhoneNumber(event.target.value)}
                placeholder="+1 555 010 1234"
                required
              />
            </label>
            <button className="btn primary" disabled={busy}>Put on hold</button>
          </form>

          <form className="advance-action" onSubmit={(event) => {
            event.preventDefault();
            runHoldAction('hold', { quantity: Number(randomQuantity) });
            setRandomQuantity('');
          }}>
            <label className="field">
              <span>Random active accounts</span>
              <input
                type="number"
                min="1"
                max="500"
                value={randomQuantity}
                onChange={(event) => setRandomQuantity(event.target.value)}
                placeholder="Quantity"
                required
              />
            </label>
            <button className="btn primary" disabled={busy}>Hold random</button>
          </form>
        </div>

        <div className="advance-list-heading">
          <h3>Accounts ({holdLoading || !holdLoaded ? <Skeleton width={36} height={18} /> : holdData.total})</h3>
          <button
            className="btn ghost small"
            disabled={busy || selectedHoldIds.size === 0}
            onClick={() => runHoldAction('hold', { accountIds: [...selectedHoldIds], onHold: true })}
          >
            Hold selected ({selectedHoldIds.size})
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Select</th><th>Phone</th><th>Username</th><th>State</th><th></th></tr>
            </thead>
            <tbody>
              {holdLoading || !holdLoaded ? <SkeletonRows columns={5} rows={5} /> : holdData.items.map((account) => (
                <tr
                  key={account.id}
                  className={!account.onHold ? 'selectable-row' : ''}
                  onClick={(event) => {
                    if (account.onHold || event.target.closest('button,input,select,a')) return;
                    toggleHoldSelection(account.id);
                  }}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${account.number} to hold`}
                      checked={selectedHoldIds.has(account.id)}
                      disabled={account.onHold || busy}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleHoldSelection(account.id)}
                    />
                  </td>
                  <td>{account.number}</td>
                  <td>{account.username ? `@${account.username}` : '—'}</td>
                  <td><span className={`pill ${account.onHold ? 'warn' : 'ok'}`}>{displayAccountState(account)}</span></td>
                  <td>
                    {account.onHold && (
                      <button className="btn ghost small" disabled={busy} onClick={() => runHoldAction('release', { accountId: account.id, onHold: false })}>
                        Remove hold
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!holdLoading && holdLoaded && !holdData.items.length && <tr><td colSpan="5" className="muted">No accounts found.</td></tr>}
            </tbody>
          </table>
        </div>
        {holdLoading || !holdLoaded
          ? <div className="pager"><Skeleton width={90} height={12} /></div>
          : <Pagination page={holdData.page} pages={holdData.pages} onChange={(page) => {
              holdLoadVersion.current += 1;
              setHoldLoading(true);
              setHoldPage(page);
            }} />}
      </section>

      <section className="card">
        <div className="master-scheduler-heading">
          <div>
            <h2>Master Scheduler</h2>
            <p className="muted small">Configure targets and send times per account. Each account uses its assigned proxy.</p>
            <div className="master-scheduler-meta" aria-live="polite">
              <span className={`scheduler-state ${masterRunning ? 'enabled' : 'stopped'}`}>
                {masterStateLoaded ? masterRunning ? 'Enabled' : 'Stopped' : <Skeleton width={62} height={14} />}
              </span>
              <span className="muted small">
                {masterStateLoaded ? `${masterPendingJobs} queued messages` : <><Skeleton width={28} height={12} /> queued messages</>}
              </span>
            </div>
          </div>
          <button
            type="button"
            className={`btn master-run-button ${masterRunning ? 'is-running' : 'is-stopped'}`}
            disabled={!masterStateLoaded || masterBusy || (!masterRunning && configuredAccounts === 0)}
            onClick={toggleMasterScheduler}
          >
            {!masterStateLoaded
              ? <Skeleton width={72} height={16} />
              : masterBusy ? (masterRunning ? 'Stopping…' : 'Starting…') : masterRunning ? 'Stop' : 'Schedule'}
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Phone</th><th>Username</th><th>Schedule status</th><th></th></tr>
            </thead>
            <tbody>
              {masterLoading || !masterLoaded ? <SkeletonRows columns={4} rows={5} /> : masterData.items.map((account) => (
                <tr key={account.id}>
                  <td>{account.number}</td>
                  <td>{account.username ? `@${account.username}` : '—'}</td>
                  <td>
                    <div className="master-job-state">
                      <span className={`pill ${account.activity?.pendingCount ? 'warn' : 'muted'}`}>
                        {account.activity?.pendingCount
                          ? `${account.activity.pendingCount} queued`
                          : 'No queued messages'}
                      </span>
                      {account.activity?.nextScheduledAt && (
                        <span className="master-job-detail">Next {formatSchedulerDate(account.activity.nextScheduledAt)}</span>
                      )}
                      {(() => {
                        const summary = activitySummary(account.activity);
                        return summary && (
                          <span className={`master-last-result ${summary.tone}`}>
                            Latest: {summary.label}{summary.detail ? ` · ${summary.detail}` : ''}
                          </span>
                        );
                      })()}
                    </div>
                  </td>
                  <td>
                    <button className="btn ghost small" disabled={busy} onClick={() => editSchedule(account)}>
                      {account.masterSchedule?.enabled ? 'Edit' : 'Configure'}
                    </button>
                  </td>
                </tr>
              ))}
              {!masterLoading && masterLoaded && !masterData.items.length && <tr><td colSpan="4" className="muted">No active accounts with an assigned proxy are available.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="master-scheduler-note muted small">
          “Sent” means Telegram accepted the message; it does not confirm the recipient read it.
        </p>
        {masterLoading || !masterLoaded
          ? <div className="pager"><Skeleton width={90} height={12} /></div>
          : <Pagination page={masterData.page} pages={masterData.pages} onChange={(page) => {
              setSelectedAccount(null);
              masterLoadVersion.current += 1;
              setMasterLoading(true);
              setMasterPage(page);
            }} />}
      </section>

      {selectedAccount && (
        <div className="modal-overlay" onClick={() => !busy && setSelectedAccount(null)}>
          <form
            className="modal master-modal"
            onClick={(event) => event.stopPropagation()}
            onSubmit={saveSchedule}
          >
            <div className="advance-list-heading">
              <h3>Configure {selectedAccount.number}</h3>
              <button type="button" className="btn ghost small" disabled={busy} onClick={() => setSelectedAccount(null)}>Close</button>
            </div>

            {scheduleError && <div className="alert error" role="alert">{scheduleError}</div>}

            <label className="field master-count">
              <span>Messages for this account (max {selectedAccount.dailyLimit})</span>
              <input
                type="number"
                min="1"
                max={selectedAccount.dailyLimit}
                value={slots.length}
                onChange={(event) => changeSlotCount(event.target.value)}
              />
            </label>
            <p className="muted small">
              Telegram usernames resolve publicly; phone numbers must be discoverable by this account, and numeric IDs need an existing dialog or cached contact. Targets are checked through this account’s proxy before saving.
            </p>

            {slots.map((slot, index) => (
              <div className="master-slot" key={index}>
                <label className="field">
                  <span>Message {index + 1} target</span>
                  <div className="target-autocomplete">
                    <input
                      value={slot.target}
                      onFocus={() => {
                        setActiveTargetSlot(index);
                        setLeadSearch(slot.target);
                      }}
                      onChange={(event) => {
                        const target = event.target.value;
                        updateSlot(index, 'target', target);
                        updateSlot(index, 'leadId', '');
                        leadLoadVersion.current += 1;
                        setLeadLoading(true);
                        setActiveTargetSlot(index);
                        setLeadSearch(target);
                        setLeadPage(1);
                      }}
                      placeholder="@username, +phone, or numeric ID"
                      required
                    />
                    {activeTargetSlot === index && leadSearch.trim().length >= 2 && (
                      <div className="target-suggestions">
                        {leadLoading || !leadLoaded
                          ? Array.from({ length: 3 }, (_, skeletonIndex) => (
                              <div className="target-suggestion" key={`lead-skeleton-${skeletonIndex}`}>
                                <Skeleton width="76%" height={14} />
                                <Skeleton width="42%" height={12} />
                              </div>
                            ))
                          : leadData.items.slice(0, 8).map((lead) => (
                          <button
                            type="button"
                            className="target-suggestion"
                            key={lead.id}
                            onClick={() => chooseLead(index, lead)}
                          >
                            <strong>{lead.channelName || lead.target}</strong>
                            <span>{lead.language} · saved lead</span>
                          </button>
                        ))}
                        {!leadLoading && leadLoaded && !leadData.items.length && (
                          <div className="target-suggestion-empty">No saved lead matches. The entered target will be checked by Telegram when saved.</div>
                        )}
                      </div>
                    )}
                  </div>
                </label>
                <label className="field">
                  <span>Send time</span>
                  <div
                    className="time-picker-control"
                    onClick={(event) => {
                      const input = event.currentTarget.querySelector('input[type="time"]');
                      if (!input) return;
                      if (typeof input.showPicker === 'function') {
                        try { input.showPicker(); } catch { input.focus(); }
                      } else {
                        input.focus();
                      }
                    }}
                  >
                    <input
                      type="time"
                      min={minimumSendTime}
                      value={slot.time}
                      onChange={(event) => updateSlot(index, 'time', event.target.value)}
                      required
                    />
                  </div>
                </label>
              </div>
            ))}

            <div className="modal-actions master-modal-actions">
              {selectedAccount.masterSchedule?.enabled && (
                <button className="btn danger" type="button" disabled={busy} onClick={clearMasterSchedule}>
                  Clear schedule
                </button>
              )}
              <button className="btn ghost" type="button" disabled={busy} onClick={() => setSelectedAccount(null)}>Cancel</button>
              <button className="btn primary" disabled={busy || !slots.length}>
                {busy ? 'Checking targets…' : 'Save configuration'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
