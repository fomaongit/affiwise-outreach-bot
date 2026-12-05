import React, { useEffect, useRef, useState } from 'react';
import { api, resolveApiUrl } from '../api.js';
import Skeleton from '../components/Skeleton.jsx';

const LIMIT = 12;

function avatarUrlFor(accountId) {
  if (!accountId) return null;
  return resolveApiUrl(`/api/conversations/account-avatar?accountId=${encodeURIComponent(accountId)}`);
}

function relativeTime(value) {
  if (!value) return '';
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return '';
  const diff = Date.now() - then;
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return 'just now';
  if (diff < hour) return `${Math.floor(diff / minute)}m ago`;
  if (diff < day) return `${Math.floor(diff / hour)}h ago`;
  if (diff < 7 * day) return `${Math.floor(diff / day)}d ago`;
  return new Date(value).toLocaleDateString();
}

function BubbleIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

function ChevronLeftIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export default function RepliesPage({ onOpenConversation }) {
  const initial = api.getCached(`/conversations/replies?page=1&limit=${LIMIT}`);
  const [replies, setReplies] = useState(() => initial?.replies ?? null);
  const [total, setTotal] = useState(() => initial?.total ?? 0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(() => initial?.pages || 1);
  const [loading, setLoading] = useState(() => !initial);
  const [error, setError] = useState(null);
  const loadVersion = useRef(0);

  async function load(targetPage = page, { force = false } = {}) {
    const version = ++loadVersion.current;
    const path = `/conversations/replies?page=${targetPage}&limit=${LIMIT}`;
    const cached = api.getCached(path);
    if (cached) {
      setReplies(cached.replies || []);
      setTotal(cached.total || 0);
      setPages(cached.pages || 1);
      setLoading(false);
    } else {
      setLoading(true);
    }
    try {
      const data = await api.get(path, { force });
      if (version !== loadVersion.current) return;
      setReplies(data?.replies || []);
      setTotal(data?.total || 0);
      setPages(data?.pages || 1);
      setError(null);
    } catch (err) {
      if (version === loadVersion.current) setError(err.message);
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
  }

  useEffect(() => {
    // Always hit the server when the tab opens: a chat answered by the bot
    // (auto-handover included) must not linger behind a stale client cache.
    load(page, { force: true });
    const id = setInterval(() => load(page, { force: true }), 30000);
    return () => clearInterval(id);
  }, [page]);

  const firstLoad = replies === null;

  return (
    <div className="page">
      {error && <div className="alert error">{error}</div>}

      <section className="replies-head">
        <div>
          <h2 className="replies-title">
            <span className="replies-title-icon"><BubbleIcon /></span>
            Replies
          </h2>
          <p className="muted small" style={{ margin: 0 }}>
            Chats where the lead's message is the latest — open one to read and reply.
          </p>
        </div>
        {!firstLoad && <span className="replies-count">{total} waiting</span>}
      </section>

      {firstLoad ? (
        <div className="reply-list" aria-hidden="true">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="reply-card" key={index}>
              <span className="reply-card-avatar"><Skeleton width={44} height={44} /></span>
              <span className="reply-card-main">
                <Skeleton width={170} height={14} />
                <Skeleton width="70%" height={12} />
              </span>
            </div>
          ))}
        </div>
      ) : replies.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>No replies waiting right now.</p>
        </div>
      ) : (
        <>
          <div className={`reply-list ${loading ? 'is-loading' : ''}`}>
            {replies.map((reply) => (
              <button
                type="button"
                key={`${reply.accountId}:${reply.peerId}`}
                className="reply-card"
                onClick={() => onOpenConversation?.({ accountId: reply.accountId, peerId: reply.peerId })}
              >
                <span className="reply-card-avatar">
                  <img
                    src={avatarUrlFor(reply.accountId)}
                    alt=""
                    loading="lazy"
                    onError={(event) => { event.currentTarget.style.display = 'none'; }}
                  />
                </span>
                <span className="reply-card-main">
                  <span className="reply-card-top">
                    <span className="reply-card-name">
                      {reply.fullName || (reply.username ? `@${reply.username}` : 'Unknown')}
                    </span>
                    <span className="reply-card-time">{relativeTime(reply.lastMessageAt)}</span>
                  </span>
                  <span className="reply-card-preview">{reply.lastMessagePreview || 'Reply'}</span>
                  <span className="reply-card-meta">
                    <span className="reply-card-account">
                      via {reply.accountLabel || reply.accountUsername || reply.accountNumber || 'account'}
                    </span>
                    {reply.unreadCount > 0 && <span className="reply-card-unread">{reply.unreadCount} new</span>}
                  </span>
                </span>
              </button>
            ))}
          </div>

          {pages > 1 && (
            <div className="pager">
              <button
                type="button"
                className="pager-btn"
                disabled={loading || page <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
                aria-label="Previous page"
                title="Previous"
              >
                <ChevronLeftIcon />
              </button>
              <span className="muted small">
                {loading ? <Skeleton width={88} height={12} /> : `Page ${page} of ${pages}`}
              </span>
              <button
                type="button"
                className="pager-btn"
                disabled={loading || page >= pages}
                onClick={() => setPage((current) => Math.min(pages, current + 1))}
                aria-label="Next page"
                title="Next"
              >
                <ChevronRightIcon />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
