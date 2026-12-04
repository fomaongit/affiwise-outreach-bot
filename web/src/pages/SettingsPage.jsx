import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import Skeleton, { SkeletonRows } from '../components/Skeleton.jsx';

export default function SettingsPage() {
  const [providers, setProviders] = useState([]);
  const [keyInputs, setKeyInputs] = useState({});
  const [admins, setAdmins] = useState([]);
  const [newAdmin, setNewAdmin] = useState({ userId: '', username: '' });
  const [outreach, setOutreach] = useState(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(null);

  async function load() {
    setLoading(true);
    try {
      const [providersData, adminsData, settingsData] = await Promise.all([
        api.get('/providers'),
        api.get('/admins'),
        api.get('/settings'),
      ]);
      setProviders(providersData.providers || []);
      setAdmins(adminsData.admins || []);
      setOutreach(settingsData.outreach);
      setLoaded(true);
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  async function saveKey(providerId) {
    const apiKey = keyInputs[providerId] || '';
    if (!apiKey.trim()) return;
    setBusy(true); setError(null); setSaved(null);
    try {
      const result = await api.put(`/providers/${providerId}/key`, { apiKey });
      setProviders(result.providers || []);
      setKeyInputs((prev) => ({ ...prev, [providerId]: '' }));
      setSaved(`${providerId} API key saved.`);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function clearKey(providerId) {
    if (!window.confirm(`Clear the API key for ${providerId}?`)) return;
    setBusy(true); setError(null);
    try {
      const result = await api.put(`/providers/${providerId}/key`, { apiKey: null });
      setProviders(result.providers || []);
      setSaved(`${providerId} API key cleared.`);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function addAdmin() {
    if (!newAdmin.userId.trim() && !newAdmin.username.trim()) return;
    setBusy(true); setError(null);
    try {
      await api.post('/admins', { userId: newAdmin.userId.trim() || null, username: newAdmin.username.trim() || null });
      setNewAdmin({ userId: '', username: '' });
      await load();
    } catch (err) { setError(err.status === 409 ? 'That admin already exists.' : err.message); }
    finally { setBusy(false); }
  }

  async function removeAdmin(id) {
    if (!window.confirm('Remove this admin? They will lose bot access.')) return;
    setBusy(true); setError(null);
    try { await api.delete(`/admins/${id}`); await load(); }
    catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function saveOutreach() {
    setBusy(true); setError(null); setSaved(null);
    try {
      const data = await api.put('/settings/outreach', outreach);
      setOutreach(data.outreach);
      setSaved('Outreach settings saved.');
      setTimeout(() => setSaved(null), 2000);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  const risky = outreach && Number(outreach.defaultDailyLimit) > Number(outreach.riskThresholdAbove);

  return (
    <div className="page">
      {error && <div className="alert error">{error}</div>}
      {saved && <div className="alert success">{saved}</div>}

      <section className="card">
        <h2>Provider API keys</h2>
        <div className="muted small" style={{ marginBottom: 14 }}>
          Set the MaxTG and EliteTG API keys. Keys are stored in the database and take effect immediately.
        </div>
        <div className="rows">
          {loading || !loaded ? Array.from({ length: 2 }, (_, index) => (
            <div key={`provider-skeleton-${index}`} className="provider-card" style={{ marginBottom: 12 }}>
              <div className="provider-head"><Skeleton width={100} height={18} /><Skeleton width={74} height={20} /></div>
              <Skeleton width="45%" height={12} />
              <div className="row"><Skeleton height={40} /><Skeleton width={72} height={40} /></div>
            </div>
          )) : providers.map((provider) => (
            <div key={provider.provider} className="provider-card" style={{ marginBottom: 12 }}>
              <div className="provider-head">
                <strong>{provider.label}</strong>
                <span className={`badge ${provider.keySet ? 'ok' : 'muted'}`}>
                  {provider.keySet ? `key set (${provider.keySource})` : 'no key'}
                </span>
              </div>
              {provider.maskedKey && (
                <div className="muted small" style={{ marginBottom: 10 }}>
                  Current: <code>{provider.maskedKey}</code>
                </div>
              )}
              <div className="row">
                <label className="field grow">
                  <span>{provider.label} API key</span>
                  <input
                    type="password"
                    value={keyInputs[provider.provider] || ''}
                    onChange={(e) => setKeyInputs((prev) => ({ ...prev, [provider.provider]: e.target.value }))}
                    placeholder={provider.keySet ? '•••• (enter new key to replace)' : 'paste API key'}
                  />
                </label>
                <button className="primary" disabled={busy || !keyInputs[provider.provider]?.trim()} onClick={() => saveKey(provider.provider)}>Save</button>
                {provider.keySet && (
                  <button className="ghost" disabled={busy} onClick={() => clearKey(provider.provider)}>Clear</button>
                )}
              </div>
            </div>
          ))}
          {!loading && loaded && !providers.length && <div className="muted small">No providers configured.</div>}
        </div>
      </section>

      <section className="card">
        <h2>Outreach limits</h2>
        {loading || !loaded || !outreach ? (
          <div className="row">
            {Array.from({ length: 3 }, (_, index) => (
              <div className="field" key={index}><Skeleton width={130} height={12} /><Skeleton height={40} /></div>
            ))}
          </div>
        ) : outreach && (
          <>
            <div className="row">
              <label className="field">
                <span>Messages per account / day</span>
                <input type="number" min="1" value={outreach.defaultDailyLimit}
                  onChange={(e) => setOutreach((s) => ({ ...s, defaultDailyLimit: Math.max(1, Number(e.target.value) || 1) }))} />
              </label>
              <label className="field">
                <span>Risky above</span>
                <input type="number" min="1" value={outreach.riskThresholdAbove}
                  onChange={(e) => setOutreach((s) => ({ ...s, riskThresholdAbove: Math.max(1, Number(e.target.value) || 1) }))} />
              </label>
              <label className="field">
                <span>Leads per account / day</span>
                <input type="number" min="1" value={outreach.leadsPerAccountPerDay}
                  onChange={(e) => setOutreach((s) => ({ ...s, leadsPerAccountPerDay: Math.max(1, Number(e.target.value) || 1) }))} />
              </label>
            </div>
            {risky && <div className="alert warn">Risky: {outreach.defaultDailyLimit}/day exceeds the safe threshold of {outreach.riskThresholdAbove}. Keep at or below 5 for safety.</div>}
            <div className="actions"><button className="primary" onClick={saveOutreach} disabled={busy}>Save settings</button></div>
          </>
        )}
      </section>

      <section className="card">
        <h2>Bot admins</h2>
        <div className="muted small" style={{ marginBottom: 14 }}>
          Users listed here can control the bot. Add by Telegram numeric ID, @username, or both.
        </div>
        <div className="row">
          <label className="field">
            <span>User ID</span>
            <input value={newAdmin.userId} onChange={(e) => setNewAdmin((p) => ({ ...p, userId: e.target.value }))} placeholder="123456789" />
          </label>
          <label className="field grow">
            <span>Username</span>
            <input value={newAdmin.username} onChange={(e) => setNewAdmin((p) => ({ ...p, username: e.target.value }))} placeholder="endurenow" />
          </label>
          <button className="primary" disabled={busy || (!newAdmin.userId.trim() && !newAdmin.username.trim())} onClick={addAdmin}>Add admin</button>
        </div>

        {loading || !loaded ? (
          <div className="table-wrap" style={{ marginTop: 16 }}>
            <table><tbody><SkeletonRows columns={4} rows={3} /></tbody></table>
          </div>
        ) : admins.length > 0 ? (
          <div className="table-wrap" style={{ marginTop: 16 }}>
            <table>
              <thead><tr><th>User ID</th><th>Username</th><th>Added</th><th></th></tr></thead>
              <tbody>
                {admins.map((admin) => (
                  <tr key={admin.id}>
                    <td>{admin.userId || '-'}</td>
                    <td>{admin.username ? `@${admin.username}` : '-'}</td>
                    <td className="muted small">{admin.createdAt ? new Date(admin.createdAt).toLocaleDateString() : '-'}</td>
                    <td><button className="btn ghost small" disabled={busy} onClick={() => removeAdmin(admin.id)}>Remove</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="muted small" style={{ marginTop: 14 }}>No admins configured yet.</div>
        )}
      </section>
    </div>
  );
}
