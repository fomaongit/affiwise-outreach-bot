import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Skeleton, { SkeletonRows } from '../components/Skeleton.jsx';

const AUTO_REQUIRED_FIELDS = ['channelName', 'niche'];
const CONTEXT_FIELDS = ['name', 'channelName', 'niche'];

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

// Mirror the server-side derivation: which lead fields a message references
// through [field] / {field} placeholders.
function detectVariantFields(text) {
  const re = /\[([a-zA-Z_][\w]*)\]|\{([a-zA-Z_][\w]*)\}/g;
  const seen = new Set();
  const fields = [];
  for (const match of String(text || '').matchAll(re)) {
    const key = match[1] || match[2];
    if (CONTEXT_FIELDS.includes(key) && !seen.has(key)) {
      seen.add(key);
      fields.push(key);
    }
  }
  return fields;
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function EditIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
      <path d="M13.5 6.5l3 3" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 7h16" />
      <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7" />
      <path d="M6.5 7l.8 11.2A1.6 1.6 0 0 0 8.9 19.7h6.2a1.6 1.6 0 0 0 1.6-1.5L17.5 7" />
      <path d="M10 11v5M14 11v5" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function ChevronIcon({ open }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s var(--ease)' }}>
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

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
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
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
  const [variants, setVariants] = useState(() => api.getCached('/variants')?.items || []);
  const [variantsLoading, setVariantsLoading] = useState(() => !api.getCached('/variants'));
  const [variantEditor, setVariantEditor] = useState(null);
  const [savingVariant, setSavingVariant] = useState(false);
  const [variantDelete, setVariantDelete] = useState(null);
  const [deletingVariant, setDeletingVariant] = useState(false);
  const [expandedVariant, setExpandedVariant] = useState(null);
  const [leadVariantSaving, setLeadVariantSaving] = useState(null);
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
  const selectedVariant = variants.find((variant) => variant.key === newLead.variant);
  const requiredTemplateFields = selectedVariant ? selectedVariant.requiredFields : AUTO_REQUIRED_FIELDS;

  async function load(targetPage = page) {
    const version = ++loadVersion.current;
    setSelected(new Set());
    const params = new URLSearchParams({ page: String(targetPage), limit: '10' });
    if (status) params.set('status', status);
    if (search) params.set('search', search);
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

  useEffect(() => { load(); }, [status, page, search]);

  // Debounce the search box, then commit it and jump back to the first page so
  // results are never shown for an out-of-range page.
  useEffect(() => {
    if (searchInput === search) return undefined;
    const handle = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(handle);
  }, [searchInput, search]);

  async function loadVariants({ force = false } = {}) {
    if (!force) {
      const cached = api.getCached('/variants');
      if (cached?.items) {
        setVariants(cached.items);
        setVariantsLoading(false);
        return;
      }
    }
    setVariantsLoading(true);
    try {
      const data = await api.get('/variants', { force });
      setVariants(data.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setVariantsLoading(false);
    }
  }

  useEffect(() => { loadVariants(); }, []);

  function openVariantCreate() {
    setError(null);
    setVariantEditor({ mode: 'create', originalKey: null, key: '', label: '', text: '' });
  }

  function openVariantEdit(variant) {
    setError(null);
    setVariantEditor({ mode: 'edit', originalKey: variant.key, key: variant.key, label: variant.label || '', text: variant.text || '' });
  }

  async function saveVariant(event) {
    event.preventDefault();
    if (!variantEditor || savingVariant) return;
    setSavingVariant(true);
    setError(null);
    setImportMsg(null);
    const { mode, originalKey, key, label, text } = variantEditor;
    try {
      if (mode === 'create') {
        await api.post('/variants', { key, label, text });
        setImportMsg(`Added variant ${key.trim().toUpperCase()}.`);
      } else {
        const result = await api.put(`/variants/${encodeURIComponent(originalKey)}`, { key, label, text });
        const renamed = result?.renamedLeads ? ` ${result.renamedLeads} lead(s) re-pointed.` : '';
        setImportMsg(`Updated variant ${result?.variant?.key || key}.${renamed}`);
      }
      setVariantEditor(null);
      await loadVariants({ force: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setSavingVariant(false);
    }
  }

  async function executeVariantDelete() {
    if (!variantDelete || deletingVariant) return;
    setDeletingVariant(true);
    setError(null);
    setImportMsg(null);
    try {
      const result = await api.delete(`/variants/${encodeURIComponent(variantDelete.key)}`);
      const cleared = result?.clearedLeads ? ` ${result.clearedLeads} lead(s) set back to automatic assignment.` : '';
      setImportMsg(`Deleted variant ${variantDelete.key}.${cleared}`);
      setVariantDelete(null);
      await loadVariants({ force: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setDeletingVariant(false);
    }
  }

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

  async function changeLeadVariant(lead, nextVariant) {
    const id = String(lead._id);
    const previous = lead.variant || null;
    const next = nextVariant || null;
    if (previous === next) return;
    setLeadVariantSaving(id);
    setError(null);
    setImportMsg(null);
    // Optimistic: show the choice immediately and revert if the server rejects it.
    setLeads((current) => current.map((item) => (String(item._id) === id ? { ...item, variant: next } : item)));
    try {
      await api.put(`/leads/${id}`, { variant: nextVariant });
      setImportMsg(`Variant set to ${next || 'automatic assignment'}.`);
    } catch (err) {
      setLeads((current) => current.map((item) => (String(item._id) === id ? { ...item, variant: previous } : item)));
      setError(err.message);
    } finally {
      setLeadVariantSaving(null);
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
              {variants.map((variant) => (
                <option key={variant.key} value={variant.key}>
                  {variant.label ? `${variant.key}: ${variant.label}` : variant.key}
                </option>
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
          <h2 style={{ margin: 0 }}>Message variants</h2>
          <div className="accounts-toolbar-actions">
            <button className="btn primary" onClick={openVariantCreate}>
              <PlusIcon /> New variant
            </button>
          </div>
        </div>
        <p className="muted small" style={{ marginTop: 0 }}>
          Each lead is assigned one opening variant. Reference lead details with [channelName] and [niche]; a variant that uses them requires those fields when adding a lead.
        </p>
        {variantsLoading ? (
          <div className="variant-list">
            {[0, 1, 2].map((row) => (
              <div className="variant-row" key={row}>
                <div className="variant-head">
                  <Skeleton width={34} height={26} />
                  <div className="variant-meta"><Skeleton width={180} height={16} /></div>
                  <Skeleton width={120} height={34} />
                </div>
              </div>
            ))}
          </div>
        ) : variants.length === 0 ? (
          <div className="muted">No variants yet. Add one so leads have opening copy to send.</div>
        ) : (
          <div className="variant-list">
            {variants.map((variant) => {
              const open = expandedVariant === variant.key;
              return (
                <div className="variant-row" key={variant.key}>
                  <div className="variant-head">
                    <span className="variant-key">{variant.key}</span>
                    <div className="variant-meta">
                      <div className="variant-label">{variant.label || <span className="muted">No label</span>}</div>
                      {variant.requiredFields.length > 0 && (
                        <div className="variant-fields">
                          {variant.requiredFields.map((field) => (
                            <span className="variant-chip" key={field}>{field}</span>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="variant-actions">
                      <button
                        type="button"
                        className="conv-icon-btn"
                        onClick={() => setExpandedVariant(open ? null : variant.key)}
                        aria-label={open ? 'Hide message' : 'Show message'}
                        title={open ? 'Hide message' : 'Show message'}
                      >
                        <ChevronIcon open={open} />
                      </button>
                      <button
                        type="button"
                        className="conv-icon-btn"
                        onClick={() => openVariantEdit(variant)}
                        aria-label={`Edit variant ${variant.key}`}
                        title="Edit"
                      >
                        <EditIcon />
                      </button>
                      <button
                        type="button"
                        className="conv-icon-btn"
                        onClick={() => setVariantDelete(variant)}
                        aria-label={`Delete variant ${variant.key}`}
                        title="Delete"
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </div>
                  <div className={`variant-message${open ? ' open' : ''}`}>{variant.text}</div>
                </div>
              );
            })}
          </div>
        )}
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
            <input
              className="leads-search"
              type="search"
              value={searchInput}
              onChange={(event) => setSearchInput(event.target.value)}
              placeholder="Search leads"
              aria-label="Search leads"
            />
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
          <div className="muted">{search ? `No leads match “${search}”.` : 'No leads yet. Upload a CSV to get started.'}</div>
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
                    <td>
                      <select
                        className="variant-select"
                        value={lead.variant || ''}
                        disabled={leadVariantSaving === String(lead._id)}
                        onChange={(event) => changeLeadVariant(lead, event.target.value)}
                        aria-label={`Opening variant for ${lead.identifier || lead.handle || 'lead'}`}
                      >
                        <option value="">Automatic</option>
                        {lead.variant && !variants.some((variant) => variant.key === lead.variant) && (
                          <option value={lead.variant}>{lead.variant}</option>
                        )}
                        {variants.map((variant) => (
                          <option key={variant.key} value={variant.key}>
                            {variant.label ? `${variant.key}: ${variant.label}` : variant.key}
                          </option>
                        ))}
                      </select>
                    </td>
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

      {variantEditor && (
        <div className="modal-overlay" onClick={() => !savingVariant && setVariantEditor(null)}>
          <form className="modal variant-modal" onSubmit={saveVariant} onClick={(event) => event.stopPropagation()}>
            <h3>{variantEditor.mode === 'create' ? 'New variant' : `Edit variant ${variantEditor.originalKey}`}</h3>
            <div className="variant-modal-grid">
              <label className="field">
                <span>Letter or key</span>
                <input
                  value={variantEditor.key}
                  onChange={(event) => setVariantEditor((previous) => ({ ...previous, key: event.target.value }))}
                  placeholder="e.g. J or I-4"
                  maxLength={16}
                  autoFocus
                  required
                />
              </label>
              <label className="field">
                <span>Label (optional)</span>
                <input
                  value={variantEditor.label}
                  onChange={(event) => setVariantEditor((previous) => ({ ...previous, label: event.target.value }))}
                  placeholder="e.g. Commission hook"
                />
              </label>
            </div>
            <label className="field">
              <span>Message</span>
              <textarea
                value={variantEditor.text}
                onChange={(event) => setVariantEditor((previous) => ({ ...previous, text: event.target.value }))}
                rows={10}
                placeholder="Hey there, James here from Affiwise..."
                required
              />
            </label>
            <div className="variant-hint">
              {detectVariantFields(variantEditor.text).length > 0 ? (
                <>
                  Uses
                  {detectVariantFields(variantEditor.text).map((field) => (
                    <span className="variant-chip" key={field}>{field}</span>
                  ))}
                </>
              ) : (
                <span className="muted">No lead fields referenced. Add [channelName] or [niche] to personalise the copy.</span>
              )}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={savingVariant} onClick={() => setVariantEditor(null)}>Cancel</button>
              <button type="submit" className="btn primary" disabled={savingVariant}>
                {savingVariant ? 'Saving…' : variantEditor.mode === 'create' ? 'Add variant' : 'Save changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {variantDelete && (
        <div className="modal-overlay" onClick={() => !deletingVariant && setVariantDelete(null)}>
          <div className="modal" onClick={(event) => event.stopPropagation()}>
            <h3>Delete variant {variantDelete.key}?</h3>
            <p className="muted">
              Leads using this variant will fall back to automatic assignment. This action cannot be undone.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn ghost" disabled={deletingVariant} onClick={() => setVariantDelete(null)}>Cancel</button>
              <button type="button" className="btn danger" disabled={deletingVariant} onClick={executeVariantDelete}>
                {deletingVariant ? 'Deleting…' : 'Delete variant'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
