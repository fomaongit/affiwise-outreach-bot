import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api, resolveApiUrl } from '../api.js';
import Skeleton from '../components/Skeleton.jsx';

const timeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const listDateFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

// Cheap equality so live polling doesn't re-render (and re-scroll) when
// nothing actually changed.
function sameThread(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  if (a.length === 0) return true;
  if (a[0].id !== b[0].id) return false;
  const lastA = a[a.length - 1];
  const lastB = b[b.length - 1];
  if (lastA.id !== lastB.id) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].isRead !== b[i].isRead) return false;
  }
  return true;
}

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

function ReplyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 17l-5-5 5-5" />
      <path d="M4 12h11a5 5 0 0 1 5 5v1" />
    </svg>
  );
}

function ImageIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9" r="1.6" />
      <path d="M4 17l4.5-4.5 3 3 3.5-3.5L20 17" />
    </svg>
  );
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4.5 12l15-7-7 15-2.2-5.3L4.5 12z" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 12.5l4.2 4.2L19 7" />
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

function ChevronDownIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

function messagePreview(message) {
  if (!message) return '';
  if (message.text) return message.text;
  if (message.caption) return message.caption;
  return inferTextPreview(message);
}

function formatDuration(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds || 0));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function stripDataUrlPrefix(dataUrl) {
  const value = String(dataUrl || '');
  const comma = value.indexOf(',');
  return comma !== -1 ? value.slice(comma + 1) : value;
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
  return resolveApiUrl(`/api/conversations/account-avatar?accountId=${encodeURIComponent(accountId)}`);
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

export default function ConversationsPage({ target = null }) {
  const [accounts, setAccounts] = useState(null);
  const [accountId, setAccountId] = useState(target?.accountId || '');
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
  const [atBottom, setAtBottom] = useState(true);

  // Composer (manual replies)
  const [composerText, setComposerText] = useState('');
  const [sending, setSending] = useState(false);
  const [composerError, setComposerError] = useState(null);
  const [replyTarget, setReplyTarget] = useState(null);
  const [pendingImage, setPendingImage] = useState(null);
  const [pendingVoice, setPendingVoice] = useState(null);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const threadRef = useRef(null);
  const fileInputRef = useRef(null);
  const recorderRef = useRef(null);
  const recordChunksRef = useRef([]);
  const recordTimerRef = useRef(null);
  const recordSecondsRef = useRef(0);
  const recordCancelledRef = useRef(false);

  // Deep-link target handed over from the Replies tab; opened once the
  // conversation list for that account has loaded.
  const pendingTargetRef = useRef(
    target?.accountId && target?.peerId ? { accountId: target.accountId, peerId: target.peerId } : null
  );

  // Distinguish an account switch (reset the view) from a background refresh
  // after sending (keep the open conversation).
  const didInitRef = useRef(false);
  const prevAccountIdRef = useRef(accountId);
  const prevMessageCountRef = useRef(0);

  // Live-refresh plumbing (reads current values without restarting pollers).
  const selectedRef = useRef(null);
  const accountIdRef = useRef(accountId);
  const liveInFlightRef = useRef(false);
  const livePendingRef = useRef(false);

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
  // A plain refresh (reloadKey) keeps the open conversation; only an account
  // switch resets the view back to the list.
  useEffect(() => {
    if (!accountId) {
      setConversations([]);
      return undefined;
    }
    const accountChanged = !didInitRef.current || prevAccountIdRef.current !== accountId;
    prevAccountIdRef.current = accountId;
    didInitRef.current = true;

    let cancelled = false;
    setConvError(null);
    if (accountChanged) {
      setConvLoading(true);
      setSelected(null);
      setMessages([]);
      setPane('list');
      setSearch('');
    }

    api.get(`/conversations/list?accountId=${encodeURIComponent(accountId)}`, { force: true })
      .then((data) => {
        if (cancelled) return;
        const list = data?.conversations || [];
        setConversations(list);

        // Open the conversation we were deep-linked to, if it's in this list.
        const pending = pendingTargetRef.current;
        if (pending && pending.accountId === accountId) {
          const match = list.find((conversation) => conversation.id === pending.peerId);
          if (match) {
            setSelected(match);
            setPane('chat');
            setSearch('');
          }
          pendingTargetRef.current = null;
        }
      })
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

  // Keep current values available to the live poller without restarting it.
  useEffect(() => { selectedRef.current = selected; }, [selected]);
  useEffect(() => { accountIdRef.current = accountId; }, [accountId]);

  // Pull the open conversation straight from Telegram (near-real-time).
  // If a refresh is already running we queue exactly one follow-up pass, so a
  // send that lands mid-refresh is still picked up immediately afterwards.
  const refreshLive = useCallback(async () => {
    const conversation = selectedRef.current;
    const account = accountIdRef.current;
    if (!conversation || !account) return;
    if (liveInFlightRef.current) { livePendingRef.current = true; return; }
    liveInFlightRef.current = true;
    try {
      const data = await api.post('/conversations/refresh', { accountId: account, peerId: conversation.id });
      // Bail if the user moved on while we were waiting.
      if (selectedRef.current?.id === conversation.id && accountIdRef.current === account) {
        const next = data?.messages || [];
        setMessages((prev) => (sameThread(prev, next) ? prev : next));
        setBlocked(Boolean(data?.blocked));
        const latest = next[next.length - 1];
        if (latest) {
          setConversations((prev) => prev.map((item) => (item.id === conversation.id
            ? {
              ...item,
              lastMessagePreview: latest.previewText ?? item.lastMessagePreview,
              lastMessageAt: latest.sentAt ?? item.lastMessageAt,
              lastMessageDirection: latest.direction,
            }
            : item)));
        }
      }
    } catch {
      // Offline / no session / rate-limited — keep showing the stored view.
    } finally {
      liveInFlightRef.current = false;
    }
    if (livePendingRef.current) {
      livePendingRef.current = false;
      refreshLive();
    }
  }, []);

  // Poll the open conversation every few seconds (paused when the tab is
  // hidden) so replies — like an instant SpamBot response — show up promptly.
  useEffect(() => {
    if (!accountId || !selected) return undefined;
    let cancelled = false;
    let timer = null;
    const tick = async () => {
      if (cancelled) return;
      const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
      if (visible) await refreshLive();
      if (!cancelled) timer = setTimeout(tick, 12000);
    };
    // Quick first pass so a freshly opened chat is current right away.
    timer = setTimeout(tick, 800);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [accountId, selected?.id, refreshLive]);

  // Re-arm the scroll-to-bottom pin whenever a different chat is opened, so
  // opening a conversation always lands on the latest message (not the top or
  // the last-read position).
  useEffect(() => {
    prevMessageCountRef.current = 0;
    setAtBottom(true);
  }, [selected?.id]);

  // Keep the thread pinned to the newest message, but don't yank the user back
  // down while they're reading older messages.
  useEffect(() => {
    const node = threadRef.current;
    if (!node || msgLoading) return;
    const count = messages.length;
    const previous = prevMessageCountRef.current;
    prevMessageCountRef.current = count;
    if (count === previous && count !== 0) return;
    const nearBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 140;
    if (count === 0 || previous === 0 || nearBottom) {
      node.scrollTop = node.scrollHeight;
      setAtBottom(true);
    }
  }, [messages, msgLoading]);

  // Show the jump-to-latest button only once the user scrolls away from the
  // bottom, and hide it again as soon as they return.
  function handleThreadScroll() {
    const node = threadRef.current;
    if (!node) return;
    setAtBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 80);
  }

  function scrollThreadToBottom() {
    const node = threadRef.current;
    if (!node) return;
    node.scrollTo({ top: node.scrollHeight, behavior: 'smooth' });
    setAtBottom(true);
  }

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return conversations;
    return conversations.filter((conversation) => (
      String(conversation.fullName || '').toLowerCase().includes(query)
      || String(conversation.username || '').toLowerCase().includes(query)
    ));
  }, [conversations, search]);

  // Look up quoted messages for reply rendering.
  const messageById = useMemo(() => {
    const map = new Map();
    for (const message of messages) map.set(message.telegramMessageId, message);
    return map;
  }, [messages]);

  function resetComposer() {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recordCancelledRef.current = true;
      recorder.stop();
    }
    setComposerText('');
    setReplyTarget(null);
    setPendingImage(null);
    setPendingVoice(null);
    setComposerError(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  function openConversation(conversation) {
    setSelected(conversation);
    setPane('chat');
    resetComposer();
  }

  const activeAccount = accounts?.find((account) => account.id === accountId) || null;

  async function submitMessage(payload) {
    if (!selected) return;
    setSending(true);
    setComposerError(null);
    try {
      await api.post('/conversations/send', {
        accountId,
        peerId: selected.id,
        accessHash: selected.accessHash || null,
        replyToMessageId: replyTarget?.telegramMessageId ?? null,
        ...payload,
      });
      resetComposer();
      setReloadKey((key) => key + 1);
      // Catch instant replies (e.g. SpamBot answering /start) right away.
      refreshLive();
      setTimeout(() => refreshLive(), 2000);
      setTimeout(() => refreshLive(), 5000);
    } catch (error) {
      setComposerError(error.message);
    } finally {
      setSending(false);
    }
  }

  function handleSend() {
    if (sending || !selected) return;
    if (pendingImage) {
      submitMessage({
        kind: 'photo',
        text: composerText.trim(),
        mediaBase64: pendingImage.base64,
        mimeType: pendingImage.mimeType,
        fileName: pendingImage.fileName,
      });
      return;
    }
    const text = composerText.trim();
    if (text) submitMessage({ kind: 'text', text });
  }

  async function handlePickImage(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setComposerError(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setPendingImage({
        fileName: file.name,
        mimeType: file.type || 'image/jpeg',
        base64: stripDataUrlPrefix(dataUrl),
        dataUrl,
      });
    } catch (error) {
      setComposerError(error.message);
    }
  }

  function clearPendingImage() {
    setPendingImage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function startRecording() {
    if (sending || !selected) return;
    setComposerError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setComposerError('Voice recording is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferred = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/webm'];
      const mimeType = preferred.find((type) => MediaRecorder.isTypeSupported?.(type)) || '';
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recordChunksRef.current = [];
      recordCancelledRef.current = false;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) recordChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        clearInterval(recordTimerRef.current);
        setRecording(false);
        setRecordSeconds(0);
        if (recordCancelledRef.current) {
          recordChunksRef.current = [];
          return;
        }
        const type = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(recordChunksRef.current, { type });
        recordChunksRef.current = [];
        if (!blob.size) return;
        try {
          const dataUrl = await readFileAsDataUrl(blob);
          // Don't send straight away — let the user play it back first.
          setPendingVoice({
            dataUrl,
            base64: stripDataUrlPrefix(dataUrl),
            mimeType: type,
            fileName: type.includes('ogg') ? 'voice.ogg' : 'voice.webm',
            duration: recordSecondsRef.current,
          });
        } catch (error) {
          setComposerError(error.message);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setRecordSeconds(0);
      recordSecondsRef.current = 0;
      recordTimerRef.current = setInterval(() => {
        recordSecondsRef.current += 1;
        setRecordSeconds(recordSecondsRef.current);
      }, 1000);
    } catch {
      setComposerError('Microphone access was denied.');
    }
  }

  // Finish the current take: keep it for preview, or drop it when cancelled.
  function stopRecording(shouldKeep = true) {
    recordCancelledRef.current = !shouldKeep;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  function sendVoice() {
    if (!pendingVoice) return;
    submitMessage({
      kind: 'voice',
      mediaBase64: pendingVoice.base64,
      mimeType: pendingVoice.mimeType,
      fileName: pendingVoice.fileName,
    });
  }

  // Stop any in-flight recording when leaving the page.
  useEffect(() => () => {
    clearInterval(recordTimerRef.current);
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recordCancelledRef.current = true;
      recorder.stop();
    }
  }, []);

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

          <div className="conv-thread" ref={threadRef} onScroll={handleThreadScroll}>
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
              const quoted = message.replyToMessageId ? messageById.get(message.replyToMessageId) : null;
              return (
                <div key={message.id} className={`conv-msg ${outgoing ? 'outgoing' : 'incoming'}`}>
                  <button
                    type="button"
                    className="conv-msg-reply"
                    title="Reply"
                    aria-label="Reply to this message"
                    onClick={() => setReplyTarget(message)}
                  >
                    <ReplyIcon />
                  </button>
                  <div className={`conv-bubble ${outgoing ? 'outgoing' : 'incoming'} ${message.mediaUrl ? 'has-media' : ''}`}>
                    {quoted && (
                      <div className="conv-quote">
                        <span className="conv-quote-name">
                          {quoted.direction === 'outgoing' ? 'You' : (selected.fullName || 'Them')}
                        </span>
                        <span className="conv-quote-text">{messagePreview(quoted)}</span>
                      </div>
                    )}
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

          {selected && !atBottom && (
            <button
              type="button"
              className="conv-scroll-btn"
              onClick={scrollThreadToBottom}
              aria-label="Jump to latest messages"
              title="Jump to latest"
            >
              <ChevronDownIcon />
            </button>
          )}

          {selected && (
            <div className="conv-composer">
              {composerError && <div className="alert error small conv-composer-error">{composerError}</div>}

              {replyTarget && (
                <div className="conv-reply-banner">
                  <span className="conv-reply-banner-bar" aria-hidden="true" />
                  <span className="conv-reply-banner-body">
                    <span className="conv-reply-banner-name">
                      {replyTarget.direction === 'outgoing' ? 'You' : (selected.fullName || 'Them')}
                    </span>
                    <span className="conv-reply-banner-text">{messagePreview(replyTarget)}</span>
                  </span>
                  <button
                    type="button"
                    className="conv-composer-x"
                    onClick={() => setReplyTarget(null)}
                    aria-label="Cancel reply"
                  >
                    <CloseIcon />
                  </button>
                </div>
              )}

              {pendingImage && (
                <div className="conv-attach-preview">
                  <img src={pendingImage.dataUrl} alt="Attachment preview" />
                  <button
                    type="button"
                    className="conv-composer-x"
                    onClick={clearPendingImage}
                    aria-label="Remove attachment"
                  >
                    <CloseIcon />
                  </button>
                </div>
              )}

              {pendingVoice ? (
                <div className="conv-recording conv-voice-preview">
                  <audio className="conv-voice-audio" controls src={pendingVoice.dataUrl} />
                  <span className="conv-recording-time">{formatDuration(pendingVoice.duration)}</span>
                  <button
                    type="button"
                    className="conv-icon-btn"
                    onClick={() => setPendingVoice(null)}
                    disabled={sending}
                    title="Discard"
                    aria-label="Discard voice note"
                  >
                    <TrashIcon />
                  </button>
                  <button
                    type="button"
                    className="conv-icon-btn accent"
                    onClick={sendVoice}
                    disabled={sending}
                    title="Send"
                    aria-label="Send voice note"
                  >
                    <SendIcon />
                  </button>
                </div>
              ) : recording ? (
                <div className="conv-recording">
                  <span className="conv-recording-dot" aria-hidden="true" />
                  <span className="conv-recording-time">{formatDuration(recordSeconds)}</span>
                  <span className="conv-recording-hint">Recording voice note…</span>
                  <button
                    type="button"
                    className="conv-icon-btn"
                    onClick={() => stopRecording(false)}
                    title="Cancel"
                    aria-label="Cancel recording"
                  >
                    <CloseIcon />
                  </button>
                  <button
                    type="button"
                    className="conv-icon-btn accent"
                    onClick={() => stopRecording(true)}
                    title="Done"
                    aria-label="Done recording"
                  >
                    <CheckIcon />
                  </button>
                </div>
              ) : (
                <div className="conv-composer-row">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={handlePickImage}
                  />
                  <button
                    type="button"
                    className="conv-icon-btn"
                    title="Attach image"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending || blocked}
                    aria-label="Attach image"
                  >
                    <ImageIcon />
                  </button>
                  <button
                    type="button"
                    className="conv-icon-btn"
                    title="Record voice note"
                    onClick={startRecording}
                    disabled={sending || blocked}
                    aria-label="Record voice note"
                  >
                    <MicIcon />
                  </button>
                  <textarea
                    className="conv-composer-input"
                    rows={1}
                    placeholder={pendingImage ? 'Add a caption (optional)…' : (blocked ? 'This lead has blocked the account.' : 'Type a message…')}
                    value={composerText}
                    disabled={sending || blocked}
                    onChange={(event) => setComposerText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        handleSend();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="conv-icon-btn accent conv-send-btn"
                    onClick={handleSend}
                    disabled={sending || blocked || (!composerText.trim() && !pendingImage)}
                    title="Send"
                    aria-label="Send message"
                  >
                    <SendIcon />
                  </button>
                </div>
              )}
            </div>
          )}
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
            <CloseIcon />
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
