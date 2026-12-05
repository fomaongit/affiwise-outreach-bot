import React, { useEffect, useState } from 'react';
import { api, resolveApiUrl } from '../api.js';
import Skeleton from '../components/Skeleton.jsx';

function avatarUrlFor(accountId) {
  if (!accountId) return null;
  return resolveApiUrl(`/conversations/account-avatar?accountId=${encodeURIComponent(accountId)}`);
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

export default function RepliesPage({ onOpenConversation }) {
  const cached = api.getCached('/conversations/replies');
  const [replies, setReplies] = useState(() => cached?.replies ?? null);
  const [error, setError] = useState(null);

  async function load({ force = false } = {}) {
    try {
      const data = await api.get('/conversations/replies', { force });
      setReplies(data?.replies || []);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
    const id = setInterval(() => load({ force: true }), 30000);
    return () => clearInterval(id);
  }, []);

  const loading = replies === null;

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
        {!loading && <span className="replies-count">{replies.length} waiting</span>}
      </section>

      {loading ? (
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
        <div className="reply-list">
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
      )}
    </div>
  );
}
