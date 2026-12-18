import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Skeleton, { SkeletonRows } from '../components/Skeleton.jsx';
import SlideTabs from '../components/SlideTabs.jsx';

const HEALTH_MAP = {
  active: { label: 'Active', className: 'ok' },
  paused: { label: 'Inactive (insufficient proxies)', className: 'muted' },
  limited: { label: 'Restricted (temporarily)', className: 'warn' },
  needs_relogin: { label: 'Re-login needed', className: 'warn' },
  banned: { label: 'Banned', className: 'error' },
};

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Inactive (insufficient proxies)' },
  { value: 'limited', label: 'Restricted (temporarily)' },
  { value: 'needs_relogin', label: 'Re-login needed' },
  { value: 'banned', label: 'Banned' },
];

const PROXY_SAMPLE = `host:port@username:password
79.127.208.74:50100@user_1:pass1
79.127.208.74:50100@user_2:pass2`;

function mask(value) {
  if (!value) return '-';
  if (value.length <= 4) return value;
  return `${value.slice(0, 2)}${'•'.repeat(Math.max(2, value.length - 4))}${value.slice(-2)}`;
}

const SUB_TABS = [
  { key: 'accounts', label: 'Accounts' },
  { key: 'proxies', label: 'Proxies' },
];

export default function AccountsPage() {
  const [subTab, setSubTab] = useState('accounts');
  const [data, setData] = useState({ items: [], total: 0, page: 1, limit: 25 });
  const [proxies, setProxies] = useState(null);
  const [filters, setFilters] = useState({ search: '', provider: '', status: '' });
  const [page, setPage] = useState(1);
  const [error, setError] = useState(null);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [proxyLoading, setProxyLoading] = useState(false);
  const [proxyLoaded, setProxyLoaded] = useState(false);
  const [selected, setSelected] = useState(new Set());
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [bannedCount, setBannedCount] = useState(0);

  // Proxy form state
  const [proxyLines, setProxyLines] = useState('');
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyChecking, setProxyChecking] = useState(false);
  const [proxyFeedback, setProxyFeedback] = useState(null);
  const proxyFileRef = useRef(null);
  const accountsLoadVersion = useRef(0);

  async function loadAccounts() {
    const version = ++accountsLoadVersion.current;
    setAccountsLoading(true);
    setAccountsLoaded(false);
    try {
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
      const accounts = await api.get(`/accounts?${params.toString()}`);
      if (version !== accountsLoadVersion.current) return;
      setData(accounts);
      setAccountsLoaded(true);
      setError(null);
      setSelected(new Set());
      api.get('/analytics/quantity')
        .then((q) => setBannedCount((q?.byStatus || []).filter((r) => r.status === 'banned').reduce((s, r) => s + r.count, 0)))
        .catch(() => {});
    } catch (err) {
      if (version === accountsLoadVersion.current) setError(err.message);
    } finally {
      if (version === accountsLoadVersion.current) setAccountsLoading(false);
    }
  }

  async function loadProxies() {
    setProxyLoading(true);
    setProxyLoaded(false);
    try {
      const result = await api.get('/proxies');
      setProxies(result);
      setProxyLoaded(true);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setProxyLoading(false);
    }
  }

  useEffect(() => {
    if (subTab === 'accounts') loadAccounts();
    else loadProxies();
  }, [subTab, page, filters]);

  const pages = Math.max(1, Math.ceil((data.total || 0) / (data.limit || 25)));
  const allChecked = data.items.length > 0 && data.items.every((a) => selected.has(a.id));

  function toggleAll() {
    setSelected(allChecked ? new Set() : new Set(data.items.map((a) => a.id)));
  }
  function toggleOne(id) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function openBulkLogout() {
    if (!selected.size) return;
    setConfirm({ ids: Array.from(selected), count: selected.size, bulk: true });
  }
  function openSingleLogout(account) {
    setConfirm({ ids: [account.id], count: 1, bulk: false, label: account.username ? `@${account.username}` : account.number });
  }
  function openFlushBanned() {
    if (!bannedCount) return;
    setConfirm({ type: 'flush', count: bannedCount });
  }
  async function executeLogout() {
    if (!confirm) return;
    setBusy(true);
    try {
      if (confirm.type === 'flush') {
        await api.post('/accounts/flush-banned', {});
      } else if (confirm.ids.length === 1) {
        await api.delete(`/accounts/${confirm.ids[0]}`);
      } else {
        await api.delete('/accounts', { ids: confirm.ids });
      }
      setConfirm(null);
      loadAccounts();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  // Proxy actions
  async function addProxies() {
    if (!proxyLines.trim()) return;
    setProxyBusy(true);
    setError(null);
    setProxyFeedback(null);
    try {
      const result = await api.post('/proxies', { lines: proxyLines.split(/\r?\n/) });
      setProxies({ ...result.summary, list: result.list });
      setProxyLines('');
      setProxyFeedback(`Added ${result.result.added}${result.result.reactivated ? `, reactivated ${result.result.reactivated}` : ''} proxy(ies).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setProxyBusy(false);
    }
  }

  async function onProxyFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      setProxyLines(text);
    } catch (err) {
      setError(err.message);
    }
  }

  async function removeProxy(key) {
    if (!window.confirm('Remove this proxy? It will be deleted, and assigned accounts will be Inactive (insufficient proxies) until proxies are added again. They will then be re-assigned at random.')) return;
    setProxyBusy(true);
    setError(null);
    try {
      const result = await api.delete(`/proxies/${encodeURIComponent(key)}`);
      setProxies({ ...result.summary, list: result.list });
      setProxyFeedback(`Proxy removed. ${result.result.pausedAccounts} account(s) marked Inactive (insufficient proxies).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setProxyBusy(false);
    }
  }

  async function checkProxies() {
    setProxyChecking(true);
    setError(null);
    setProxyFeedback(null);
    try {
      const result = await api.post('/proxies/check', {});
      setProxies({ ...result.summary, list: result.list });
      const dead = result.result?.deallocated || 0;
      setProxyFeedback(
        dead
          ? `Checked ${result.result.checked} proxies — ${dead} dead/expired de-allocated, ${result.result.reassigned} account(s) re-homed.`
          : `Checked ${result.result.checked} proxies — all ${result.result.ok} responding.`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setProxyChecking(false);
    }
  }

  function openFlushBad() {
    if (!badProxies.length) return;
    setConfirm({ type: 'flush-bad', count: badProxies.length });
  }

  async function executeFlushBad() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.post('/proxies/flush-bad', {});
      setProxies({ ...result.summary, list: result.list });
      setProxyFeedback(`Flushed ${result.result.flushed} bad proxy(ies). ${result.result.reassigned} account(s) re-homed.`);
      setConfirm(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const proxyList = proxies?.list || [];
  const badProxies = proxyList.filter((p) => p.bad);
  const activeProxies = proxyList.filter((p) => p.active && !p.bad);
  const inactiveProxies = proxyList.filter((p) => !p.active && !p.bad);

  return (
    <div className="page">
      {error && <div className="alert error">{error}</div>}

      <SlideTabs
        className="sub-tabs"
        itemClassName="sub-tab"
        indicatorClassName="slide-indicator"
        items={SUB_TABS}
        value={subTab}
        onChange={setSubTab}
      />

      {subTab === 'accounts' && (
        <section className="card">
          <div className="accounts-toolbar">
            <h2 style={{ margin: 0 }}>Accounts ({accountsLoading || !accountsLoaded ? <Skeleton width={36} height={18} /> : data.total})</h2>
            <div className="accounts-toolbar-actions">
              <button className="btn ghost" onClick={openFlushBanned} disabled={!bannedCount || busy}>
                Flush banned{bannedCount ? ` (${bannedCount})` : ''}
              </button>
              {selected.size > 0 && (
                <button className="btn danger" onClick={openBulkLogout}>Logout {selected.size} selected</button>
              )}
            </div>
          </div>

          <div className="row">
            <label className="field grow"><span>Search</span>
            <input value={filters.search} onChange={(e) => { accountsLoadVersion.current += 1; setAccountsLoading(true); setPage(1); setFilters((f) => ({ ...f, search: e.target.value })); }} placeholder="phone / username / id" />
            </label>
            <label className="field"><span>Provider</span>
              <select value={filters.provider} onChange={(e) => { accountsLoadVersion.current += 1; setAccountsLoading(true); setPage(1); setFilters((f) => ({ ...f, provider: e.target.value })); }}>
                <option value="">All</option>
                <option value="maxtg">MaxTG</option>
                <option value="elitetg">EliteTG</option>
                <option value="manual">Manual</option>
              </select>
            </label>
            <label className="field"><span>Account health</span>
              <select value={filters.status} onChange={(e) => { accountsLoadVersion.current += 1; setAccountsLoading(true); setPage(1); setFilters((f) => ({ ...f, status: e.target.value })); }}>
                {STATUS_FILTERS.map((s) => (<option key={s.value} value={s.value}>{s.label}</option>))}
              </select>
            </label>
          </div>

          <div className="table-wrap">
            <table>
              <colgroup>
                <col style={{ width: 36 }} />
                <col style={{ width: 140 }} />
                <col style={{ width: 130 }} />
                <col style={{ width: 130 }} />
                <col style={{ width: 70 }} />
                <col style={{ width: 90 }} />
              </colgroup>
              <thead>
                <tr>
                  <th><label className="check"><input type="checkbox" checked={allChecked} disabled={accountsLoading || !accountsLoaded} onChange={toggleAll} aria-label="Select all" /></label></th>
                  <th>Phone</th>
                  <th>Username</th>
                  <th>Account Health</th>
                  <th>Sent</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {accountsLoading || !accountsLoaded ? <SkeletonRows columns={6} rows={5} /> : data.items.map((account) => {
                  const health = HEALTH_MAP[account.status] || { label: account.status, className: 'muted' };
                  return (
                    <tr key={account.id}>
                      <td><label className="check"><input type="checkbox" checked={selected.has(account.id)} onChange={() => toggleOne(account.id)} aria-label={`Select ${account.number}`} /></label></td>
                      <td>{account.number}</td>
                      <td>{account.username ? `@${account.username}` : '—'}</td>
                      <td><span className={`pill ${health.className}`}>{health.label}</span></td>
                      <td>{account.outreach?.sentTotal ?? 0}</td>
                      <td><button className="btn ghost small" onClick={() => openSingleLogout(account)}>Logout</button></td>
                    </tr>
                  );
                })}
                {!accountsLoading && accountsLoaded && !data.items.length && <tr><td colSpan="6" className="muted">No accounts.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="pager">
            <button className="ghost" disabled={accountsLoading || page <= 1} onClick={() => { accountsLoadVersion.current += 1; setAccountsLoading(true); setPage((p) => p - 1); }}>Prev</button>
            <span className="muted small">{accountsLoading || !accountsLoaded ? <Skeleton width={82} height={12} /> : `Page ${page} / ${pages}`}</span>
            <button className="ghost" disabled={accountsLoading || !accountsLoaded || page >= pages} onClick={() => { accountsLoadVersion.current += 1; setAccountsLoading(true); setPage((p) => p + 1); }}>Next</button>
          </div>
        </section>
      )}

      {subTab === 'proxies' && (
        <>
          {proxyFeedback && <div className="alert info">{proxyFeedback}</div>}
          {proxies && proxies.unboundAccounts > 0 && (
            <div className="alert warn">
              <strong>Proxy shortage.</strong> {proxies.unboundAccounts} account(s) have no proxy assigned and will not send.
              {proxies.proxiesNeeded > 0
                ? <> Buy <strong>{proxies.proxiesNeeded}</strong> more prox{proxies.proxiesNeeded === 1 ? 'y' : 'ies'} (1 per {proxies.accountsPerProxy} accounts) to cover the remaining accounts.</>
                : ' Available proxy slots will be assigned automatically.'}
            </div>
          )}

          <div className="accounts-toolbar">
            <h2 style={{ margin: 0 }}>Proxies</h2>
            <div className="accounts-toolbar-actions">
              <button className="btn ghost" onClick={checkProxies} disabled={proxyChecking || proxyBusy}>
                {proxyChecking ? 'Checking...' : 'Check proxies now'}
              </button>
              <button className="btn danger" onClick={openFlushBad} disabled={!badProxies.length || busy || proxyBusy}>
                Flush bad{badProxies.length ? ` (${badProxies.length})` : ''}
              </button>
            </div>
          </div>
          <div className="muted small" style={{ marginTop: -6, marginBottom: 12 }}>
            Dead or expired proxies are detected automatically, de-allocated, and their accounts re-homed onto the remaining pool.
          </div>

          <section className="card">
            <h2>Add proxies</h2>
            <div className="muted small" style={{ marginBottom: 10 }}>
              Paste proxies in <code>host:port@username:password</code> format (one per line). Blank lines and <code># comments</code> are ignored.
            </div>
            <textarea
              className="proxy-input"
              rows={6}
              value={proxyLines}
              onChange={(e) => setProxyLines(e.target.value)}
              placeholder={PROXY_SAMPLE}
              spellCheck={false}
            />
            <div className="actions">
              <button className="primary" disabled={proxyBusy || !proxyLines.trim()} onClick={addProxies}>
                {proxyBusy ? 'Adding...' : 'Add proxies'}
              </button>
              <button className="ghost" onClick={() => proxyFileRef.current?.click()}>
                Upload file
              </button>
              <input
                ref={proxyFileRef}
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                style={{ display: 'none' }}
                onChange={(e) => onProxyFile(e.target.files?.[0])}
              />
            </div>
          </section>

          {badProxies.length > 0 && (
            <section className="card">
              <h2>Bad proxies ({badProxies.length})</h2>
              <div className="muted small" style={{ marginBottom: 10 }}>
                These proxies failed repeated health checks and were de-allocated. Their accounts were re-homed automatically. Flush them to remove them permanently.
              </div>
              <div className="table-wrap">
                <table>
                  <colgroup>
                    <col style={{ width: 200 }} />
                    <col style={{ width: 150 }} />
                    <col style={{ width: 90 }} />
                    <col />
                    <col style={{ width: 90 }} />
                  </colgroup>
                  <thead>
                    <tr><th>Host:Port</th><th>Username</th><th>Failures</th><th>Reason</th><th></th></tr>
                  </thead>
                  <tbody>
                    {badProxies.map((proxy) => (
                      <tr key={proxy.key}>
                        <td>{proxy.host}:{proxy.port}</td>
                        <td>{mask(proxy.username)}</td>
                        <td><span className="risky">{proxy.health?.failStreak ?? 0}</span></td>
                        <td className="muted small">{proxy.health?.lastError || 'unreachable'}</td>
                        <td><button className="btn danger small" onClick={openFlushBad} disabled={busy}>Flush</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {(proxyLoading || !proxyLoaded) ? (
            <section className="card">
              <h2>Pool capacity</h2>
              <div className="stat-row">
                {Array.from({ length: 4 }, (_, index) => (
                  <div className="stat" key={index}><span className="stat-value"><Skeleton width={48} height={22} /></span><span className="stat-label"><Skeleton width={88} height={12} /></span></div>
                ))}
              </div>
            </section>
          ) : proxies && (
            <section className="card">
              <h2>Pool capacity</h2>
              <div className="stat-row">
                <div className="stat"><span className="stat-value">{activeProxies.length}</span><span className="stat-label">active proxies</span></div>
                <div className="stat"><span className="stat-value">{proxies.used}/{proxies.capacity}</span><span className="stat-label">slots used</span></div>
                <div className="stat"><span className="stat-value">{proxies.remaining}</span><span className="stat-label">free slots</span></div>
                <div className="stat"><span className="stat-value">{proxies.unboundAccounts}</span><span className="stat-label">unbound accounts</span></div>
              </div>
              {proxies.error && <div className="alert warn" style={{ marginTop: 12 }}>{proxies.error}</div>}
            </section>
          )}

          <section className="card">
            <h2>Active proxies ({proxyLoading || !proxyLoaded ? <Skeleton width={30} height={16} /> : activeProxies.length})</h2>
            {proxyLoading || !proxyLoaded ? (
              <div className="table-wrap">
                <table><tbody><SkeletonRows columns={4} rows={3} /></tbody></table>
              </div>
            ) : !activeProxies.length ? (
              <div className="muted small">No active proxies. Add some above or upload a file.</div>
            ) : (
              <div className="table-wrap">
                <table>
                  <colgroup>
                    <col style={{ width: 200 }} />
                    <col style={{ width: 150 }} />
                    <col style={{ width: 120 }} />
                    <col style={{ width: 90 }} />
                  </colgroup>
                  <thead>
                    <tr><th>Host:Port</th><th>Username</th><th>Assigned</th><th></th></tr>
                  </thead>
                  <tbody>
                    {activeProxies.map((proxy) => (
                      <tr key={proxy.key}>
                        <td>{proxy.host}:{proxy.port}</td>
                        <td>{mask(proxy.username)}</td>
                        <td><span className={proxy.assigned >= proxy.capacity ? 'risky' : 'safe'}>{proxy.assigned}/{proxy.capacity}</span></td>
                        <td><button className="btn ghost small" onClick={() => removeProxy(proxy.key)} disabled={proxyBusy}>Remove</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {(proxyLoading || !proxyLoaded) ? (
            <section className="card">
              <h2>Inactive proxies (<Skeleton width={30} height={16} />)</h2>
              <div className="table-wrap">
                <table><tbody><SkeletonRows columns={3} rows={2} /></tbody></table>
              </div>
            </section>
          ) : inactiveProxies.length > 0 && (
            <section className="card">
              <h2>Inactive proxies ({inactiveProxies.length})</h2>
              <div className="muted small" style={{ marginBottom: 10 }}>
                These inactive proxy records are not used. Adding proxies reassigns accounts without a proxy at random across the available pool.
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>Host:Port</th><th>Username</th><th>Assigned (inactive)</th></tr>
                  </thead>
                  <tbody>
                    {inactiveProxies.map((proxy) => (
                      <tr key={proxy.key}>
                        <td>{proxy.host}:{proxy.port}</td>
                        <td>{mask(proxy.username)}</td>
                        <td>{proxy.assigned}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {confirm && (
        <div className="modal-overlay" onClick={() => !busy && setConfirm(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>
              {confirm.type === 'flush-bad' ? 'Flush bad proxies?' : confirm.type === 'flush' ? 'Flush banned accounts?' : 'Confirm logout'}
            </h3>
            <p className="muted">
              {confirm.type === 'flush-bad'
                ? `This will permanently remove all ${confirm.count} bad prox${confirm.count > 1 ? 'ies' : 'y'} from the database.`
                : confirm.type === 'flush'
                  ? `This will permanently remove all ${confirm.count} banned account${confirm.count > 1 ? 's' : ''} from the database.`
                  : confirm.bulk
                    ? `This will permanently remove ${confirm.count} account${confirm.count > 1 ? 's' : ''} from the database.`
                    : `This will permanently remove ${confirm.label} from the database.`}
              {' '}This action cannot be undone.
            </p>
            <div className="modal-actions">
              <button className="btn ghost" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
              <button className="btn danger" disabled={busy} onClick={confirm.type === 'flush-bad' ? executeFlushBad : executeLogout}>
                {busy
                  ? 'Removing...'
                  : confirm.type === 'flush-bad'
                    ? `Flush ${confirm.count} prox${confirm.count > 1 ? 'ies' : 'y'}`
                    : confirm.type === 'flush'
                      ? `Flush ${confirm.count} account${confirm.count > 1 ? 's' : ''}`
                      : `Logout ${confirm.count} account${confirm.count > 1 ? 's' : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
