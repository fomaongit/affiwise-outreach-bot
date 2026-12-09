import { Api } from 'telegram/tl/index.js';
import { CustomFile } from 'telegram/client/uploads.js';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { Account, Conversation, ConversationMessage } from '../models/db.js';
import { createClient } from '../helpers/telegram.js';
import { countIncomingAfterLastReply } from './replyUnread.js';

// ---------------------------------------------------------------------------
// Conversation service (DB-backed, read-only)
// ---------------------------------------------------------------------------
// The dashboard reads conversations and messages straight from MongoDB. A
// background worker (conversationSyncWorker) is the only thing that talks to
// Telegram to populate those collections. The only live Telegram call left
// here is getMessageMedia, which streams a single attachment on demand.
// ---------------------------------------------------------------------------

// --- Telegram-side helpers (shared with the sync worker) -------------------

export function proxyConfig(account) {
  return account.proxy?.bound
    ? {
        host: account.proxy.host,
        port: account.proxy.port,
        username: account.proxy.username,
        password: account.proxy.password,
        socksType: 5,
      }
    : null;
}

export function senderId(message) {
  return message?.senderId ?? message?.fromId?.userId ?? message?.peerId?.userId ?? null;
}

export function userDisplayName(entity) {
  const parts = [entity?.firstName, entity?.lastName].filter(Boolean);
  const full = parts.join(' ').trim();
  if (full) return full;
  if (entity?.username) return `@${entity.username}`;
  if (entity?.id != null) return `User ${entity.id}`;
  return 'Unknown';
}

export function messageKind(message) {
  if (message.voice) return 'voice';
  if (message.videoNote) return 'video';
  if (message.video) return 'video';
  if (message.audio) return 'audio';
  if (message.photo) return 'photo';
  if (message.document) return 'document';
  return 'text';
}

const MEDIA_KINDS = new Set(['photo', 'video', 'audio', 'voice', 'document']);

// Message window pulled during an on-demand live refresh.
const LIVE_MESSAGE_LIMIT = Math.max(20, Number(process.env.CONVERSATION_MESSAGE_LIMIT || 120));

export function mediaMimeType(message, kind) {
  if (kind === 'photo') return 'image/jpeg';
  const doc = message.document || message.video || message.audio || message.voice;
  return doc?.mimeType || null;
}

export function mediaFileName(message) {
  const doc = message.document;
  const attr = (doc?.attributes || []).find((item) => item.className === 'DocumentAttributeFilename');
  return attr?.fileName || message.file?.name || null;
}

export function previewFromMessage(message) {
  const text = String(message?.message || '').trim();
  if (text) return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
  switch (messageKind(message)) {
    case 'photo':
      return 'Photo';
    case 'video':
      return 'Video';
    case 'voice':
      return 'Voice note';
    case 'audio':
      return 'Audio';
    case 'document':
      return 'Document';
    default:
      return 'Message';
  }
}

// Newest message that came from the peer (not us). gramjs returns the window
// newest-first, so the first non-outgoing message is the peer's latest. Used to
// keep SpamBot conversations highlight on SpamBot's newest notice rather than
// the /start we send during health checks.
export function latestIncomingMessage(messages = []) {
  if (!Array.isArray(messages)) return null;
  return messages.find((message) => !message?.out) || null;
}

export function buildInputPeer(peerId, accessHash) {
  // Access hashes are required to address a peer from a fresh (uncached) client.
  if (accessHash != null && accessHash !== '') {
    return new Api.InputPeerUser({ userId: BigInt(peerId), accessHash: BigInt(accessHash) });
  }
  return peerId;
}

export function mediaUrlFor(accountId, peerId, accessHash, messageId) {
  const params = new URLSearchParams({
    accountId: String(accountId),
    peerId: String(peerId),
    messageId: String(messageId),
  });
  if (accessHash != null && accessHash !== '') params.set('accessHash', String(accessHash));
  return `/api/conversations/media?${params.toString()}`;
}

// Build a plain message object from a gramjs CustomMessage. Used by the sync
// worker to persist messages and by nothing else at request time.
export function buildMessageData(message, { myUserId, readOutboxMaxId, accountId, peerId, accessHash }) {
  if (!message) return null;
  const kind = messageKind(message);
  const text = String(message.message || '');
  const outgoing = message.out === true || (myUserId != null && String(senderId(message)) === String(myUserId));
  const hasMedia = MEDIA_KINDS.has(kind);

  return {
    telegramMessageId: Number(message.id),
    direction: outgoing ? 'outgoing' : 'incoming',
    kind,
    text: kind === 'text' ? text || null : null,
    caption: kind === 'text' ? null : text || null,
    previewText: previewFromMessage(message),
    sentAt: message.date ? new Date(message.date * 1000) : null,
    // Read receipt: an outgoing message is read once the peer's read watermark
    // (readOutboxMaxId, from Api.Dialog) has passed its id. Incoming messages
    // are always treated as read from our perspective.
    isRead: outgoing ? Number(message.id) <= Number(readOutboxMaxId || 0) : true,
    replyToMessageId: message.replyToMsgId != null ? Number(message.replyToMsgId) : null,
    mediaUrl: hasMedia ? mediaUrlFor(accountId, peerId, accessHash, message.id) : null,
    mimeType: hasMedia ? mediaMimeType(message, kind) : null,
    fileName: hasMedia ? mediaFileName(message) : null,
  };
}

export async function withClient(accountId, handler) {
  const account = await Account.findById(accountId).lean();
  if (!account) throw httpError('account_not_found', 404);
  if (!account.session) throw httpError('account_session_missing', 404);

  const client = createClient(account.session, String(account._id), proxyConfig(account));
  try {
    await client.connect();
    return await handler(client, account);
  } finally {
    await client.disconnect().catch(() => {});
  }
}

function httpError(message, statusCode = 500) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

// --- Account label ---------------------------------------------------------

function normalizePhone(value) {
  const input = String(value || '').trim();
  if (!input) return null;
  if (input.startsWith('00')) return `+${input.slice(2)}`;
  if (input.startsWith('+')) return input;
  if (/^\d+$/.test(input)) return `+${input}`;
  return input;
}

function compactPhone(account) {
  const normalized = normalizePhone(account?.number);
  try {
    const parsed = normalized ? parsePhoneNumberFromString(normalized) : null;
    if (parsed) return parsed.format('E.164');
  } catch {
    /* keep raw */
  }
  return normalized ? String(normalized).replace(/\s+/g, '') : null;
}

// "+15551234567 @username" — compact international number then the @handle.
export function formatAccountLabel(account) {
  const phone = compactPhone(account);
  const handle = account?.username ? `@${account.username}` : '';
  if (phone && handle) return `${phone} ${handle}`;
  return phone || handle || String(account?._id);
}

// --- DB-backed read API ----------------------------------------------------

// Bot accounts that have at least one stored conversation with a lead.
export async function listConversationAccounts() {
  const accountIds = await Conversation.distinct('accountId', { leadId: { $ne: null } });
  if (!accountIds.length) return { accounts: [] };

  const accounts = await Account.find(
    { _id: { $in: accountIds }, session: { $ne: null } },
    { number: 1, username: 1, status: 1, country: 1 }
  ).lean();

  accounts.sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true }));

  return {
    accounts: accounts.map((account) => ({
      id: String(account._id),
      number: account.number || null,
      username: account.username || null,
      country: account.country || null,
      status: account.status || null,
      label: formatAccountLabel(account),
    })),
  };
}

// Conversations (across every bot account) whose most recent message came from
// the lead — i.e. a reply waiting on us. Newest first, paginated.
export async function listLeadReplies({ page, limit } = {}) {
  const paging = {
    page: Math.max(1, Number(page) || 1),
    limit: Math.min(100, Math.max(1, Number(limit) || 12)),
  };

  const query = {
    leadId: { $ne: null },
    isSpambot: false,
    lastMessageDirection: 'incoming',
  };

  const [conversations, total] = await Promise.all([
    Conversation.find(query)
      .sort({ lastMessageAt: -1 })
      .skip((paging.page - 1) * paging.limit)
      .limit(paging.limit)
      .lean(),
    Conversation.countDocuments(query),
  ]);

  const meta = {
    total,
    ...paging,
    pages: Math.max(1, Math.ceil(total / paging.limit)),
  };

  if (!conversations.length) return { replies: [], ...meta };

  const accountIds = [...new Set(conversations.map((conversation) => String(conversation.accountId)))];
  const accounts = await Account.find(
    { _id: { $in: accountIds } },
    { number: 1, username: 1, country: 1, status: 1 }
  ).lean();
  const accountMap = new Map(accounts.map((account) => [String(account._id), account]));

  // "n new" is derived from the stored thread (messages the lead sent after our
  // last reply) rather than Telegram's dialog.unreadCount, which the bot's own
  // read receipts keep resetting.
  const unreadByConversation = await countLeadMessagesSinceLastReply(
    conversations.map((conversation) => conversation._id)
  );

  return {
    replies: conversations
      .filter((conversation) => accountMap.has(String(conversation.accountId)))
      .map((conversation) => {
        const account = accountMap.get(String(conversation.accountId));
        return {
          accountId: String(conversation.accountId),
          accountLabel: formatAccountLabel(account),
          accountNumber: account.number || null,
          accountUsername: account.username || null,
          peerId: conversation.peerId,
          accessHash: conversation.accessHash,
          fullName: conversation.fullName,
          username: conversation.username,
          lastMessagePreview: conversation.lastMessagePreview,
          lastMessageAt: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
          unreadCount: unreadByConversation.get(String(conversation._id)) || 0,
        };
      }),
    ...meta,
  };
}

// Per-conversation count of lead messages received after our last reply.
async function countLeadMessagesSinceLastReply(conversationIds) {
  if (!conversationIds.length) return new Map();

  const messages = await ConversationMessage.find(
    { conversationId: { $in: conversationIds } },
    { conversationId: 1, direction: 1, telegramMessageId: 1 }
  ).lean();

  return countIncomingAfterLastReply(messages);
}

// Mark a conversation's latest message as outgoing the moment we answer, so
// lead-reply views (e.g. the Replies tab) drop it without waiting for the next
// Telegram sync.
export async function markConversationAnswered({ accountId, leadId = null, peerId = null, preview = null, at = new Date() } = {}) {
  if (!accountId) return false;
  const filter = { accountId: String(accountId) };
  if (peerId != null && String(peerId)) filter.peerId = String(peerId);
  else if (leadId != null && String(leadId)) filter.leadId = String(leadId);
  else return false;

  const $set = { lastMessageAt: at, lastMessageDirection: 'outgoing' };
  if (preview) $set.lastMessagePreview = preview;
  const result = await Conversation.updateMany(filter, { $set });
  return (result.matchedCount ?? result.n ?? 0) > 0;
}

// Stored conversations for an account (leads + SpamBot), newest first.
export async function listAccountConversations(accountId) {
  const conversations = await Conversation.find({ accountId: String(accountId) })
    .sort({ lastMessageAt: -1 })
    .lean();

  return {
    conversations: conversations.map((conversation) => ({
      id: conversation.peerId,
      telegramId: Number(conversation.peerId),
      accessHash: conversation.accessHash,
      fullName: conversation.fullName,
      username: conversation.username,
      isSpambot: conversation.isSpambot,
      leadId: conversation.leadId,
      lastMessageAt: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
      lastMessagePreview: conversation.lastMessagePreview,
      lastMessageDirection: conversation.lastMessageDirection,
      unreadCount: conversation.unreadCount || 0,
    })),
  };
}

// Stored message history for one conversation, oldest first.
export async function getConversationMessages({ accountId, peerId }) {
  const conversation = await Conversation.findOne({
    accountId: String(accountId),
    peerId: String(peerId),
  }).lean();

  if (!conversation) {
    return { conversation: null, messages: [], blocked: false };
  }

  const messages = await ConversationMessage.find({ conversationId: conversation._id })
    .sort({ telegramMessageId: 1 })
    .lean();

  return {
    conversation: {
      id: conversation.peerId,
      telegramId: Number(conversation.peerId),
      accessHash: conversation.accessHash,
      fullName: conversation.fullName,
      username: conversation.username,
      isSpambot: conversation.isSpambot,
      isBotBlocked: conversation.blocked,
    },
    messages: messages.map((message) => ({
      id: `${conversation.peerId}:${message.telegramMessageId}`,
      telegramMessageId: message.telegramMessageId,
      direction: message.direction,
      kind: message.kind,
      text: message.text,
      caption: message.caption,
      previewText: message.previewText,
      sentAt: message.sentAt ? message.sentAt.toISOString() : null,
      isRead: message.isRead,
      replyToMessageId: message.replyToMessageId ?? null,
      mediaUrl: message.mediaUrl,
      mimeType: message.mimeType,
      fileName: message.fileName,
    })),
    blocked: conversation.blocked,
  };
}

// --- Live conversation refresh (on demand) ---------------------------------

// Pull one conversation's latest messages straight from Telegram, persist them,
// and return the stored view. Used by the dashboard to get near-real-time
// updates for the chat the user is actually looking at (e.g. an instant
// SpamBot reply) instead of waiting for the background sync worker.
export async function refreshConversation({ accountId, peerId }) {
  const accountIdStr = String(accountId);
  const peerIdStr = String(peerId);

  await withClient(accountIdStr, async (client) => {
    const existing = await Conversation.findOne({ accountId: accountIdStr, peerId: peerIdStr }).lean();
    const existingHash = existing?.accessHash || null;

    const peer = buildInputPeer(peerIdStr, existingHash);
    const me = await client.getMe().catch(() => null);
    const myUserId = me?.id != null ? String(me.id) : null;

    // Read watermark + unread count for this single peer.
    let dialog = null;
    try {
      const result = await client.invoke(new Api.messages.GetPeerDialogs({ peers: [peer] }));
      dialog = result?.dialogs?.[0] || null;
    } catch {
      dialog = null;
    }
    const readOutboxMaxId = Number(dialog?.readOutboxMaxId || 0);

    let entity = null;
    try {
      entity = await client.getEntity(peer);
    } catch {
      entity = null;
    }
    const accessHash = entity?.accessHash != null ? String(entity.accessHash) : existingHash;

    let messages = null;
    try {
      messages = await client.getMessages(peer, { limit: LIVE_MESSAGE_LIMIT });
    } catch {
      messages = null;
    }

    const last = Array.isArray(messages) ? messages[0] : null;
    // SpamBot conversations highlight SpamBot's latest notice, not our /start.
    const highlight = (existing?.isSpambot && Array.isArray(messages))
      ? (latestIncomingMessage(messages) || last)
      : last;
    const conversationDoc = {
      accessHash,
      username: entity?.username || existing?.username || null,
      fullName: entity ? userDisplayName(entity) : (existing?.fullName || null),
      lastMessageAt: highlight?.date ? new Date(highlight.date * 1000) : (existing?.lastMessageAt || null),
      lastMessagePreview: highlight ? previewFromMessage(highlight) : (existing?.lastMessagePreview || null),
      lastMessageDirection: highlight ? (highlight.out ? 'outgoing' : 'incoming') : (existing?.lastMessageDirection || null),
      unreadCount: Number(dialog?.unreadCount ?? existing?.unreadCount ?? 0),
      readOutboxMaxId,
      syncedAt: new Date(),
    };

    const stored = await Conversation.findOneAndUpdate(
      { accountId: accountIdStr, peerId: peerIdStr },
      { $set: conversationDoc },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    // Only replace the stored window when the fetch actually succeeded.
    if (Array.isArray(messages)) {
      const messageDocs = messages
        .map((message) =>
          buildMessageData(message, { myUserId, readOutboxMaxId, accountId: accountIdStr, peerId: peerIdStr, accessHash })
        )
        .filter(Boolean)
        .map((data) => ({ ...data, conversationId: stored._id }));

      await ConversationMessage.deleteMany({ conversationId: stored._id });
      if (messageDocs.length) {
        await ConversationMessage.insertMany(messageDocs, { ordered: false }).catch(() => {});
      }
    }
  });

  return getConversationMessages({ accountId: accountIdStr, peerId: peerIdStr });
}

// --- Live media (on demand, only when an attachment is viewed) -------------

// The bot account's current profile photo, streamed live from Telegram so the
// dashboard always reflects the real avatar.
export async function getAccountAvatar(accountId) {
  return withClient(accountId, async (client) => {
    try {
      const buffer = await client.downloadProfilePhoto('me');
      if (!buffer || typeof buffer === 'string' || buffer.length === 0) return null;
      return { buffer, mimeType: 'image/jpeg' };
    } catch {
      return null;
    }
  });
}

export async function getMessageMedia({ accountId, peerId, accessHash, messageId }) {
  return withClient(accountId, async (client, account) => {
    const peer = buildInputPeer(peerId, accessHash);
    const entity = await client.getEntity(peer);
    const [message] = await client.getMessages(entity, { ids: [Number(messageId)] });
    if (!message || !message.media) return null;

    const buffer = await message.downloadMedia();
    if (!buffer || typeof buffer === 'string') return null;

    const kind = messageKind(message);
    return {
      buffer,
      mimeType: mediaMimeType(message, kind) || 'application/octet-stream',
      fileName: mediaFileName(message),
      accountId: String(account._id),
    };
  });
}

// --- Manual send (dashboard composer) --------------------------------------

// Kept under the server's 10mb JSON body limit: base64 inflates the payload by
// ~33%, so 7mb of raw media is the practical ceiling.
const MAX_UPLOAD_BYTES = Math.max(1, Number(process.env.CONVERSATION_MAX_UPLOAD_MB || 7)) * 1024 * 1024;

const PHOTO_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

// Audio files must carry a recognised extension so gramjs attaches the voice
// attribute (utils.isAudio) — Telegram ignores the voice flag otherwise.
const AUDIO_EXT = {
  'audio/ogg': 'ogg',
  'audio/opus': 'ogg',
  'audio/webm': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/x-m4a': 'm4a',
};

function normalizeKind(kind) {
  const value = String(kind || 'text').toLowerCase();
  if (value === 'text' || value === 'photo' || value === 'voice') return value;
  throw httpError('unsupported_kind', 400);
}

function decodeBase64Media(mediaBase64) {
  const raw = String(mediaBase64 || '').trim();
  if (!raw) throw httpError('media_required', 400);
  const commaIndex = raw.indexOf(',');
  const payload = raw.startsWith('data:') && commaIndex !== -1 ? raw.slice(commaIndex + 1) : raw;
  const buffer = Buffer.from(payload, 'base64');
  if (!buffer.length) throw httpError('media_invalid', 400);
  if (buffer.length > MAX_UPLOAD_BYTES) throw httpError('media_too_large', 413);
  return buffer;
}

function safeFileName(name, mimeType, fallbackExt) {
  const base = String(name || '').replace(/[^\w.\-]+/g, '_').replace(/^_+/, '');
  if (base && /\.[a-z0-9]+$/i.test(base)) return base;
  const ext = (mimeType && (PHOTO_EXT[mimeType] || AUDIO_EXT[mimeType])) || fallbackExt;
  return `${base || 'file'}.${ext}`;
}

// Persist a freshly sent message so it shows in the dashboard immediately,
// before the next conversation sync pulls it back from Telegram.
async function recordOutgoingMessage({ client, sent, accountId, peerId, accessHash, kind, body, replyToMessageId }) {
  if (!sent?.id) return null;
  const conversation = await Conversation.findOne({ accountId, peerId }).lean();
  if (!conversation) return null;

  let myUserId = null;
  try {
    const me = await client.getMe();
    myUserId = me?.id != null ? String(me.id) : null;
  } catch {
    /* ignore */
  }

  const built = buildMessageData(sent, { myUserId, readOutboxMaxId: 0, accountId, peerId, accessHash });
  if (!built) return null;

  const doc = {
    ...built,
    conversationId: conversation._id,
    kind,
    text: kind === 'text' ? body || null : null,
    caption: kind === 'text' ? null : body || built.caption || null,
    isRead: false,
    replyToMessageId: replyToMessageId != null ? Number(replyToMessageId) : null,
  };

  await ConversationMessage.updateOne(
    { conversationId: conversation._id, telegramMessageId: doc.telegramMessageId },
    { $set: doc },
    { upsert: true }
  );

  await Conversation.updateOne(
    { _id: conversation._id },
    {
      $set: {
        lastMessageAt: doc.sentAt || new Date(),
        lastMessagePreview: doc.previewText,
        lastMessageDirection: 'outgoing',
      },
    }
  );

  return {
    id: `${peerId}:${doc.telegramMessageId}`,
    telegramMessageId: doc.telegramMessageId,
    direction: 'outgoing',
    kind: doc.kind,
    text: doc.text,
    caption: doc.caption,
    previewText: doc.previewText,
    sentAt: doc.sentAt ? doc.sentAt.toISOString() : null,
    isRead: false,
    replyToMessageId: doc.replyToMessageId,
    mediaUrl: doc.mediaUrl,
    mimeType: doc.mimeType,
    fileName: doc.fileName,
  };
}

// Send a manual message as the bot account: a plain text reply, a photo with an
// optional caption, or a recorded voice note. `replyToMessageId` quotes an
// existing message.
export async function sendConversationMessage({
  accountId,
  peerId,
  accessHash,
  kind: rawKind,
  text,
  mediaBase64,
  mimeType,
  fileName,
  replyToMessageId,
}) {
  const kind = normalizeKind(rawKind);
  const body = String(text || '').trim();
  if (kind === 'text' && !body) throw httpError('text_required', 400);

  const replyTo = replyToMessageId != null && replyToMessageId !== '' ? Number(replyToMessageId) : undefined;

  return withClient(accountId, async (client) => {
    const peer = buildInputPeer(peerId, accessHash);

    let sent;
    if (kind === 'text') {
      sent = await client.sendMessage(peer, { message: body, replyTo });
    } else {
      const buffer = decodeBase64Media(mediaBase64);
      const name = safeFileName(fileName, mimeType, kind === 'photo' ? 'jpg' : 'ogg');
      const file = new CustomFile(name, buffer.length, '', buffer);
      const uploaded = await client.uploadFile({ file });

      if (kind === 'photo') {
        sent = await client.sendFile(peer, {
          file: uploaded,
          caption: body || '',
          replyTo,
          supportsStreaming: true,
        });
      } else {
        try {
          sent = await client.sendFile(peer, { file: uploaded, voiceNote: true, replyTo });
        } catch {
          // Some browser recordings are not in a container Telegram accepts as a
          // voice note — fall back to sending the audio as a regular file.
          sent = await client.sendFile(peer, { file: uploaded, replyTo });
        }
      }
    }

    const message = await recordOutgoingMessage({
      client,
      sent,
      accountId,
      peerId,
      accessHash,
      kind,
      body,
      replyToMessageId,
    }).catch(() => null);

    return { ok: true, message };
  });
}
