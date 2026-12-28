import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Skeleton, { SkeletonRows } from '../components/Skeleton.jsx';
import { getVariantRequiredFields, VARIANT_KEYS } from '../../../src/services/outreachTemplates.js';

const STATUS_LABELS = {
  new: 'Awaiting engagement',
  scheduled: 'Scheduled',
  sent: 'Sent',
  delivered: 'Delivered',
  replied: 'Replied',
  handed_over: 'Handed over',
  do_not_contact: 'Do not contact',
  failed: 'Failed',
  excluded: 'Excluded',
};

const VARIANT_OPTIONS = VARIANT_KEYS;

function telegramUrl(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([^/?#]+)/i);
  const username = (match ? match[1] : raw).replace(/^@/, '');
  if (!/^[a-z0-9_]{5,32}$/i.test(username)) return null;
  return `https://t.me/${username}`;
}

function safeExternalUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const tgUrl = telegramUrl(raw);
  if (tgUrl) return tgUrl;
  try {
    const parsed = new URL(raw);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function telegramLinkLabel(value) {
  const url = telegramUrl(value);
  return url ? `@${url.split('/').pop()}` : String(value || '');
}

function sameTelegramUsername(first, second) {
  const firstUrl = telegramUrl(first);
  const secondUrl = telegramUrl(second);
  return Boolean(firstUrl && secondUrl && firstUrl.toLowerCase() === secondUrl.toLowerCase());
}

export default function LeadsPage() {
  const initialLeads = api.getCached('/leads?page=1&limit=10');
  const [leads, setLeads] = useState(() => initialLeads?.items || []);
  const [total, setTotal] = useState(() => initialLeads?.total || 0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(() => initialLeads?.pages || 1);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(() => !initialLeads);
  const [loaded, setLoaded] = useState(() => Boolean(initialLeads));
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState(null);
  const [importMsg, setImportMsg] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [confirm, setConfirm] = useState(null);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [newLead, setNewLead] = useState({
    dmLink: '',
    channelName: '',
    niche: '',
    link: '',
    language: 'English',
    variant: '',
  });
  const fileRef = useRef(null);
  const loadVersion = useRef(0);
  const requiredTemplateFields = getVariantRequiredFields(newLead.variant);

  async function load(targetPage = page) {
    const version = ++loadVersion.current;
    setSelected(new Set());
    const params = new URLSearchParams({ page: String(targetPage), limit: '10' });
    if (status) params.set('status', status);
    const path = `/leads?${params.toString()}`;
    const cached = api.getCached(path);
    if (cached) {
      setLeads(cached.items || []);
      setTotal(cached.total || 0);
      setPages(cached.pages || 1);
      setLoaded(true);
      setLoading(false);
    } else {
      setLoading(true);
      setLoaded(false);
    }
    setError(null);
    try {
      const data = await api.get(path);
      if (version !== loadVersion.current) return;
      setLeads(data.items);
      setTotal(data.total);
      setPages(data.pages);
      setLoaded(true);
    } catch (err) {
      if (version === loadVersion.current) setError(err.message);
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }

  useEffect(() => { load(); }, [status, page]);

  async function onFile(file) {
    if (!file) return;
    setError(null);
    setImportMsg(null);
    setImporting(true);
    try {
      const text = await file.text();
      const data = await api.post('/leads/import', { csv: text });
      const details = [
        `${data.duplicates} duplicate(s) skipped`,
        data.skipped ? `${data.skipped} row(s) skipped because a Telegram DM username or required template field was missing` : '',
        data.variantUnrecognized ? `${data.variantUnrecognized} unknown variant(s) left for automatic assignment` : '',
      ].filter(Boolean);
      const assisted = data.aiAssisted ? ' (AI-assisted column detection)' : '';
      setImportMsg(`Imported ${data.inserted} new lead(s)${assisted}. ${details.join('. ')}.`);
      setPage(1);
      if (page === 1) load(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  }

  async function addLead(event) {
    event.preventDefault();
    setCreating(true);
    setError(null);
    setImportMsg(null);
    try {
      const result = await api.post('/leads', newLead);
      setImportMsg(`Added lead for @${result.lead.handle}. It is awaiting engagement.`);
      setNewLead({
        dmLink: '',
        channelName: '',
        niche: '',
        link: '',
        language: 'English',
        variant: '',
      });
      setPage(1);
      if (page === 1) load(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  const allChecked = leads.length > 0 && leads.every((lead) => selected.has(String(lead._id)));

  function toggleAll() {
    setSelected(allChecked ? new Set() : new Set(leads.map((lead) => String(lead._id))));
  }

  function toggleOne(id) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function openBulkDelete() {
    if (!selected.size) return;
    setConfirmText('');
    setConfirm({ type: 'bulk', ids: Array.from(selected), count: selected.size });
  }

  function openDeleteAll() {
    setConfirmText('');
    setConfirm({ type: 'all', count: null });
    // The visible total follows the status filter, so ask the API for the real
    // count of every lead before showing the confirmation.
    api.get('/leads?page=1&limit=1', { force: true })
      .then((data) => setConfirm((current) => (current?.type === 'all' ? { ...current, count: data.total } : current)))
      .catch(() => {});
  }

  async function executeDelete() {
    if (!confirm) return;
    setDeleting(true);
    setError(null);
    setImportMsg(null);
    try {
      const result = confirm.type === 'all'
        ? await api.delete('/leads', { all: true })
        : confirm.ids.length === 1
          ? await api.delete(`/leads/${confirm.ids[0]}`)
          : await api.delete('/leads', { ids: confirm.ids });
      const deleted = result?.deleted || 0;
      setImportMsg(`Deleted ${deleted} lead${deleted === 1 ? '' : 's'}.`);
      setConfirm(null);
      setConfirmText('');
      setSelected(new Set());
      setPage(1);
      load(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setDeleting(false);
    }
  }

  function submitConfirm(event) {
    event.preventDefault();
    if (deleting) return;
    if (confirm?.type === 'all' && confirmText.trim().toUpperCase() !== 'DELETE ALL') return;
    executeDelete();
  }

  return (
    <div className="page">
      {error && <div className="alert error">{error}</div>}
      {importMsg && <div className="alert success">{importMsg}</div>}

      <section className="card">
        <h2>Upload leads</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          Upload a CSV (or text/TSV) with columns such as Name / handle, Telegram DM link, Profile / channel link, Audience, Language, Niche, and Opening message variant (A-H or I-1-I-3). Telegram DM link is the contact account; Name / handle supplies the channel name used in the message. If the columns aren&apos;t recognized, AI-assisted detection will try to map them automatically.
        </p>
        <label className="upload-drop" onClick={() => fileRef.current?.click()}>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
            disabled={importing}
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          <strong>{importing ? 'Importing leads...' : 'Click to upload CSV'}</strong>
          {!importing && <div className="small muted">or drag &amp; drop a file</div>}
        </label>
      </section>

      <section className="card">
        <h2>Add a lead</h2>
        <p className="muted small" style={{ marginTop: 0 }}>
          Telegram DM is the recipient. Channel name, channel link, and niche are separate lead details.
        </p>
        <form className="lead-create-form" onSubmit={addLead}>
          <label className="field">
            <span>Opening variant</span>
            <select
              value={newLead.variant}
              onChange={(event) => setNewLead((previous) => ({ ...previous, variant: event.target.value }))}
            >
              <option value="">Choose automatically</option>
              {VARIANT_OPTIONS.map((variant) => (
                <option key={variant} value={variant}>{variant}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Telegram DM link or username</span>
            <input
              value={newLead.dmLink}
              onChange={(event) => setNewLead((previous) => ({ ...previous, dmLink: event.target.value }))}
              placeholder="@username or https://t.me/username"
              required
            />
          </label>
          {requiredTemplateFields.includes('channelName') && (
            <label className="field">
              <span>Channel name</span>
              <input
                value={newLead.channelName}
                onChange={(event) => setNewLead((previous) => ({ ...previous, channelName: event.target.value }))}
                placeholder="The name used in the message"
                required
              />
            </label>
          )}
          {requiredTemplateFields.includes('niche') && (
            <label className="field">
              <span>Niche</span>
              <input
                value={newLead.niche}
                onChange={(event) => setNewLead((previous) => ({ ...previous, niche: event.target.value }))}
                placeholder="e.g. investing, crypto"
                required
              />
            </label>
          )}
          <label className="field">
            <span>Channel/profile link (optional)</span>
            <input
              value={newLead.link}
              onChange={(event) => setNewLead((previous) => ({ ...previous, link: event.target.value }))}
              placeholder="https://t.me/channelname"
            />
          </label>
          <label className="field">
            <span>Language</span>
            <input
              value={newLead.language}
              onChange={(event) => setNewLead((previous) => ({ ...previous, language: event.target.value }))}
              placeholder="English"
              required
            />
          </label>
          <button className="btn primary" disabled={creating}>{creating ? 'Adding…' : 'Add lead'}</button>
        </form>
      </section>

      <section className="card">
        <div className="accounts-toolbar">
          <h2 style={{ margin: 0 }}>Leads ({loading || !loaded ? <Skeleton width={36} height={18} /> : total})</h2>
          <div className="accounts-toolbar-actions">
            {selected.size > 0 && (
              <button className="btn danger" onClick={openBulkDelete} disabled={deleting}>
                Delete {selected.size} selected
              </button>
            )}
            <button className="btn danger" onClick={openDeleteAll} disabled={deleting || total === 0}>
              Delete all leads
            </button>
            <select
              style={{ width: 'auto', minWidth: 140 }}
              value={status}
              onChange={(e) => {
                loadVersion.current += 1;
                setLoading(true);
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="">All statuses</option>
              {Object.entries(STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        </div>

        {loading || !loaded ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th></th><th>Telegram DM</th><th>Channel</th><th>Niche</th><th>Variant</th><th>Language</th><th>Audience</th><th>Status</th><th>Sent</th></tr>
              </thead>
              <tbody><SkeletonRows columns={9} rows={5} /></tbody>
            </table>
          </div>
        ) : leads.length === 0 ? (
          <div className="muted">No leads yet. Upload a CSV to get started.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 48 }}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={allChecked}
                        onChange={toggleAll}
                        aria-label="Select all leads on this page"
                      />
                    </label>
                  </th>
                  <th>Telegram DM</th>
                  <th>Channel</th>
                  <th>Niche</th>
                  <th>Variant</th>
                  <th>Language</th>
                  <th>Audience</th>
                  <th>Status</th>
                  <th>Sent</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((lead) => (
                  <tr
                    key={String(lead._id)}
                    className="selectable-row"
                    onClick={(event) => {
                      if (event.target.closest('a,button,input,select,label')) return;
                      toggleOne(String(lead._id));
                    }}
                  >
                    <td>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={selected.has(String(lead._id))}
                          onChange={() => toggleOne(String(lead._id))}
                          aria-label={`Select ${lead.identifier || lead.handle || 'lead'}`}
                        />
                      </label>
                    </td>
                    <td>
                      {lead.identifier ? (
                        <a href={telegramUrl(lead.identifier) || undefined} target="_blank" rel="noreferrer">
                          {telegramLinkLabel(lead.identifier)}
                        </a>
                      ) : '—'}
                    </td>
                    <td>
                      {lead.channelName && !sameTelegramUsername(lead.channelName, lead.link) && (
                        <div>{lead.channelName}</div>
                      )}
                      {lead.link && (
                        <a href={safeExternalUrl(lead.link) || undefined} target="_blank" rel="noreferrer">
                          {telegramLinkLabel(lead.link)}
                        </a>
                      )}
                      {!lead.channelName && !lead.link && '—'}
                    </td>
                    <td>{lead.niche || '—'}</td>
                    <td>{lead.variant || '—'}</td>
                    <td>{lead.language || '—'}</td>
                    <td>{lead.audience != null ? lead.audience.toLocaleString() : '—'}</td>
                    <td><span className={`pill ${lead.status === 'new' ? 'muted' : lead.status}`}>{STATUS_LABELS[lead.status] || lead.status}</span></td>
                    <td>{lead.sentAt ? new Date(lead.sentAt).toLocaleDateString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="pager">
          <button className="btn ghost small" disabled={loading || page <= 1} onClick={() => { loadVersion.current += 1; setLoading(true); setPage((current) => current - 1); }}>Previous</button>
          <span className="muted small">{loading || !loaded ? <Skeleton width={88} height={12} /> : `Page ${page} of ${pages}`}</span>
          <button className="btn ghost small" disabled={loading || !loaded || page >= pages} onClick={() => { loadVersion.current += 1; setLoading(true); setPage((current) => current + 1); }}>Next</button>
        </div>
      </section>

      {confirm && (
        <div className="modal-overlay" onClick={() => !deleting && setConfirm(null)}>
          <form className="modal" onSubmit={submitConfirm} onClick={(event) => event.stopPropagation()}>
            <h3>{confirm.type === 'all' ? 'Delete all leads?' : 'Delete selected leads?'}</h3>
            <p className="muted">
              {confirm.type === 'all'
                ? `This will permanently delete every lead${confirm.count ? ` (${confirm.count})` : ''} in the database, along with their scheduled send jobs.`
                : `This will permanently delete ${confirm.count} selected lead${confirm.count === 1 ? '' : 's'} and their scheduled send jobs.`}
              {' '}This action cannot be undone.
            </p>
            {confirm.type === 'all' && (
              <label className="field">
                <span>Type DELETE ALL to confirm</span>
                <input
                  value={confirmText}
                  onChange={(event) => setConfirmText(event.target.value)}
                  placeholder="DELETE ALL"
                  autoFocus
                />
              </label>
            )}
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={deleting} onClick={() => { setConfirm(null); setConfirmText(''); }}>Cancel</button>
              <button
                type="submit"
                className="btn danger"
                disabled={deleting || (confirm.type === 'all' && confirmText.trim().toUpperCase() !== 'DELETE ALL')}
              >
                {deleting
                  ? 'Deleting…'
                  : confirm.type === 'all'
                    ? 'Delete all leads'
                    : `Delete ${confirm.count}`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
