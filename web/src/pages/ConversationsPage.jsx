import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, resolveApiUrl } from '../api.js';
import Skeleton from '../components/Skeleton.jsx';

const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const listDateFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function formatTime(value) {
  if (!value) return '';
  return timeFormatter.format(new Date(value));
}

function formatListDate(value) {
  if (!value) return '';
  const date = new Date(value);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay ? formatTime(value) : listDateFormatter.format(date);
}

function inferTextPreview(message) {
  if (message.previewText) return message.previewText;
  switch (message.kind) {
    case 'photo': return 'Photo';
    case 'video': return 'Video';
    case 'voice': return 'Voice note';
    case 'audio': return 'Audio';
    case 'document': return 'Document';
    default: return 'Message';
  }
}

function getFileLabel(message) {
  const mime = String(message.mimeType || '').toLowerCase();
  if (message.kind === 'video') return 'Video file';
  if (mime.includes('zip') || mime.includes('rar') || mime.includes('7z') || mime.includes('tar')) return 'Zip file';
  if (mime.includes('pdf')) return 'PDF file';
  if (mime.includes('word') || mime.includes('document')) return 'Doc file';
  if (mime.includes('sheet') || mime.includes('excel') || mime.includes('csv')) return 'Sheet file';
  if (mime.includes('presentation') || mime.includes('powerpoint')) return 'Slide file';
  if (mime.startsWith('image/')) return 'Image file';
  if (mime.startsWith('audio/')) return 'Audio file';
  return 'File';
}

function BackIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

function compactPhone(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (!digits) return raw.replace(/\s+/g, '');
  return `+${digits.replace(/^00/, '')}`;
}

function AccountLabel({ account, placeholder = 'Select an account', avatarUrl }) {
  if (!account) return <span className="conv-account-placeholder">{placeholder}</span>;
  const phone = compactPhone(account.number);
  const username = account.username ? `@${account.username}` : '';
  return (
    <span className="conv-account-label">
      {avatarUrl && (
        <span className="conv-account-avatar-wrap">
          <img
            className="conv-account-avatar"
            src={avatarUrl}
            alt=""
            loading="lazy"
            onError={(event) => { event.currentTarget.style.display = 'none'; }}
          />
        </span>
      )}
      {phone && <span className="conv-account-phone">{phone}</span>}
      {phone && username && <span className="conv-account-gap"> </span>}
      {username && <span className="conv-account-user">{username}</span>}
      {!phone && !username && <span className="conv-account-phone">{account.label || account.id}</span>}
    </span>
  );
}

function avatarUrlFor(accountId) {
  if (!accountId) return null;
  return resolveApiUrl(`/conversations/account-avatar?accountId=${encodeURIComponent(accountId)}`);
}

function AccountSelect({ accounts, value, onChange, disabled }) {
  const wrapRef = useRef(null);
  const [open, setOpen] = useState(false);
  const selected = accounts.find((account) => account.id === value) || null;
  const selectedAvatar = selected ? avatarUrlFor(selected.id) : null;

  useEffect(() => {
    function onDocClick(event) {
      if (!wrapRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  return (
    <div className={`conv-account-select ${open ? 'open' : ''} ${disabled ? 'disabled' : ''}`} ref={wrapRef}>
      <button
        type="button"
        className="conv-account-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <AccountLabel
          account={selected}
          avatarUrl={selectedAvatar}
          placeholder={accounts.length ? 'Select an account' : 'No accounts with conversations'}
        />
        <span className="conv-account-caret" aria-hidden="true">▾</span>
      </button>
      {open && accounts.length > 0 && (
        <ul className="conv-account-menu" role="listbox">
          {accounts.map((account) => (
            <li key={account.id}>
              <button
                type="button"
                role="option"
                aria-selected={account.id === value}
                className={`conv-account-option ${account.id === value ? 'active' : ''}`}
                onClick={() => {
                  onChange(account.id);
                  setOpen(false);
                }}
              >
                <AccountLabel account={account} avatarUrl={avatarUrlFor(account.id)} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function ConversationsPage() {
  const [accounts, setAccounts] = useState(null);
  const [accountId, setAccountId] = useState('');
  const [accountsError, setAccountsError] = useState(null);

  const [conversations, setConversations] = useState([]);
  const [convLoading, setConvLoading] = useState(false);
  const [convError, setConvError] = useState(null);
  const [search, setSearch] = useState('');

  const [selected, setSelected] = useState(null);
  const [messages, setMessages] = useState([]);
  const [msgLoading, setMsgLoading] = useState(false);
  const [msgError, setMsgError] = useState(null);
  const [blocked, setBlocked] = useState(false);

  const [pane, setPane] = useState('list');
  const [reloadKey, setReloadKey] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [expandedImage, setExpandedImage] = useState(null);

  const threadRef = useRef(null);

  // Load the list of bot accounts that have at least one conversation.
  useEffect(() => {
    let cancelled = false;
    api.get('/conversations/accounts', { force: true })
      .then((data) => {
        if (cancelled) return;
        const list = data?.accounts || [];
        setAccounts(list);
        setAccountId((current) => current || list[0]?.id || '');
      })
      .catch((error) => {
        if (cancelled) return;
        setAccounts([]);
        setAccountsError(error.message);
      });
    return () => { cancelled = true; };
  }, []);

  // Load conversations whenever the selected account changes (or on refresh).
  useEffect(() => {
    if (!accountId) {
      setConversations([]);
      return undefined;
    }
    let cancelled = false;
    setConvLoading(true);
    setConvError(null);
    setSelected(null);
    setMessages([]);
    setPane('list');
    setSearch('');

    api.get(`/conversations/list?accountId=${encodeURIComponent(accountId)}`, { force: true })
      .then((data) => { if (!cancelled) setConversations(data?.conversations || []); })
      .catch((error) => {
        if (cancelled) return;
        setConversations([]);
        setConvError(error.message);
      })
      .finally(() => { if (!cancelled) setConvLoading(false); });

    return () => { cancelled = true; };
  }, [accountId, reloadKey]);

  // Load the message history of the open conversation.
  useEffect(() => {
    if (!accountId || !selected) return undefined;
    let cancelled = false;
    setMsgLoading(true);
    setMsgError(null);
    setMessages([]);
    setBlocked(false);

    const params = new URLSearchParams({ accountId, peerId: selected.id });
    if (selected.accessHash) params.set('accessHash', selected.accessHash);

    api.get(`/conversations/messages?${params.toString()}`, { force: true })
      .then((data) => {
        if (cancelled) return;
        setMessages(data?.messages || []);
        setBlocked(Boolean(data?.blocked));
      })
      .catch((error) => { if (!cancelled) setMsgError(error.message); })
      .finally(() => { if (!cancelled) setMsgLoading(false); });

    return () => { cancelled = true; };
  }, [accountId, selected, reloadKey]);

  // Keep the thread pinned to the newest message.
  useEffect(() => {
    const node = threadRef.current;
    if (!node || msgLoading) return;
    node.scrollTop = node.scrollHeight;
  }, [messages, msgLoading]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return conversations;
    return conversations.filter((conversation) => (
      String(conversation.fullName || '').toLowerCase().includes(query)
      || String(conversation.username || '').toLowerCase().includes(query)
    ));
  }, [conversations, search]);

  function openConversation(conversation) {
    setSelected(conversation);
    setPane('chat');
  }

  const activeAccount = accounts?.find((account) => account.id === accountId) || null;

  async function triggerSync() {
    setSyncing(true);
    try {
      await api.post('/conversations/sync');
      setReloadKey((key) => key + 1);
      if (accountId) setAccountId(accountId);
    } catch (error) {
      setAccountsError(error.message);
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className={`page conv-page pane-${pane}`}>
      <div className="card conv-toolbar">
        <div className="conv-toolbar-row">
          <div className="field conv-account-field">
            <span>Select a bot account to view its conversations with the leads.</span>
            <AccountSelect
              accounts={accounts || []}
              value={accountId}
              onChange={setAccountId}
              disabled={!accounts?.length}
            />
          </div>
          <button
            className="btn small"
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
            disabled={!accountId || convLoading || syncing}
          >
            Refresh
          </button>
          <button
            className="btn small"
            type="button"
            onClick={triggerSync}
            disabled={syncing}
            title="Pull the latest conversations and messages from Telegram now"
          >
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
        {accountsError && <div className="alert error small">{accountsError}</div>}
        {activeAccount && !accountsError && (
          <span className="muted small">
            {conversations.length} conversation{conversations.length === 1 ? '' : 's'}
            {activeAccount.country ? ` · ${activeAccount.country}` : ''}
          </span>
        )}
      </div>

      <div className="conv-body">
        <aside className="card conv-list-col">
          <div className="conv-list-head">
            <input
              type="search"
              className="conv-search"
              placeholder="Search conversations"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>

          <div className="conv-list">
            {convLoading && Array.from({ length: 6 }, (_, index) => (
              <div className="conv-item conv-item-skeleton" key={`conv-skeleton-${index}`} aria-hidden="true">
                <Skeleton width={40} height={40} style={{ borderRadius: 10 }} />
                <div className="conv-skeleton-lines">
                  <Skeleton width="60%" />
                  <Skeleton width="80%" />
                </div>
              </div>
            ))}

            {!convLoading && convError && <div className="conv-empty">{convError}</div>}

            {!convLoading && !convError && filtered.map((conversation) => (
              <button
                key={conversation.id}
                type="button"
                className={`conv-item ${selected?.id === conversation.id ? 'active' : ''}`}
                onClick={() => openConversation(conversation)}
              >
                <span className="conv-avatar">{(conversation.fullName || '?').charAt(0).toUpperCase()}</span>
                <span className="conv-meta">
                  <span className="conv-row">
                    <strong>{conversation.fullName}</strong>
                    <span className="conv-date">{formatListDate(conversation.lastMessageAt)}</span>
                  </span>
                  <span className="conv-row">
                    <span className="conv-username">
                      {conversation.username ? `@${conversation.username}` : `ID ${conversation.telegramId}`}
                    </span>
                    {conversation.unreadCount > 0 && <span className="conv-unread">{conversation.unreadCount}</span>}
                  </span>
                  <span className="conv-preview">
                    {conversation.lastMessageDirection === 'outgoing' ? 'You: ' : ''}
                    {conversation.lastMessagePreview || 'No messages yet'}
                  </span>
                </span>
              </button>
            ))}

            {!convLoading && !convError && !filtered.length && (
              <div className="conv-empty">
                {conversations.length ? 'No conversations match your search.' : 'This account has no conversations yet.'}
              </div>
            )}
          </div>
        </aside>

        <section className="card conv-chat-col">
          <div className="conv-chat-header">
            <button
              type="button"
              className="conv-back"
              onClick={() => setPane('list')}
              aria-label="Back to conversations"
            >
              <BackIcon />
            </button>
            {selected ? (
              <div className="conv-chat-title">
                <strong>{selected.fullName}</strong>
                <span>{selected.username ? `@${selected.username}` : `ID ${selected.telegramId}`}</span>
              </div>
            ) : (
              <div className="conv-chat-title">
                <strong>Select a conversation</strong>
                <span>Choose a chat from the list to read the messages.</span>
              </div>
            )}
            {selected && blocked && <span className="conv-blocked">Blocked</span>}
          </div>

          <div className="conv-thread" ref={threadRef}>
            {msgLoading && (
              <div className="conv-thread-state">
                <Skeleton width="60%" />
                <Skeleton width="45%" style={{ marginTop: 10 }} />
                <Skeleton width="70%" style={{ marginTop: 10 }} />
              </div>
            )}

            {!msgLoading && msgError && <div className="conv-thread-state">{msgError}</div>}

            {!msgLoading && !msgError && !selected && (
              <div className="conv-thread-state">Pick a conversation to read the messages.</div>
            )}

            {!msgLoading && !msgError && selected && !messages.length && (
              <div className="conv-thread-state">No messages in this conversation yet.</div>
            )}

            {!msgLoading && !msgError && selected && messages.map((message) => {
              const outgoing = message.direction === 'outgoing';
              const mediaSrc = resolveApiUrl(message.mediaUrl);
              return (
                <div key={message.id} className={`conv-msg ${outgoing ? 'outgoing' : 'incoming'}`}>
                  <div className={`conv-bubble ${outgoing ? 'outgoing' : 'incoming'} ${message.mediaUrl ? 'has-media' : ''}`}>
                    {message.kind === 'photo' && mediaSrc && (
                      <button
                        type="button"
                        className="conv-img-button"
                        onClick={() => setExpandedImage({ src: mediaSrc, alt: message.caption || 'Photo' })}
                        title="Expand image"
                      >
                        <img className="conv-img" src={mediaSrc} alt={message.caption || 'Photo'} loading="lazy" />
                      </button>
                    )}

                    {message.kind === 'video' && mediaSrc && (
                      <video className="conv-video" controls preload="metadata" src={mediaSrc} />
                    )}

                    {(message.kind === 'voice' || message.kind === 'audio') && mediaSrc && (
                      <audio className="conv-audio" controls preload="metadata" src={mediaSrc} />
                    )}

                    {message.kind === 'document' && mediaSrc && (
                      <a className="conv-file" href={mediaSrc} target="_blank" rel="noreferrer">
                        <span className="conv-file-badge">{getFileLabel(message)}</span>
                        <span className="conv-file-name">{message.fileName || inferTextPreview(message)}</span>
                        <span className="conv-file-meta">Open file</span>
                      </a>
                    )}

                    {(message.text || message.caption) && (
                      <div className="conv-text">{message.text || message.caption}</div>
                    )}

                    <div className="conv-foot">
                      <span>{formatTime(message.sentAt)}</span>
                      {outgoing && (
                        <span className={`conv-ticks ${message.isRead ? 'read' : ''}`} title={message.isRead ? 'Read' : 'Sent'}>
                          {message.isRead ? '✓✓' : '✓'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="conv-readonly">Read-only — messages are shown for reference only.</div>
        </section>
      </div>

      {expandedImage && createPortal(
        <div className="conv-lightbox" onClick={() => setExpandedImage(null)}>
          <button
            type="button"
            className="conv-lightbox-close"
            onClick={() => setExpandedImage(null)}
            aria-label="Close image"
          >
            ✕
          </button>
          <div className="conv-lightbox-dialog" onClick={(event) => event.stopPropagation()}>
            <img className="conv-lightbox-img" src={expandedImage.src} alt={expandedImage.alt} />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
