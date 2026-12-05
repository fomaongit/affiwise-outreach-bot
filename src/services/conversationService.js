import { Api } from 'telegram/tl/index.js';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { Account, Conversation, ConversationMessage } from '../models/db.js';
import { createClient } from '../helpers/telegram.js';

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
      mediaUrl: message.mediaUrl,
      mimeType: message.mimeType,
      fileName: message.fileName,
    })),
    blocked: conversation.blocked,
  };
}

// --- Live media (on demand, only when an attachment is viewed) -------------

// The bot account's current profile photo, streamed live from Telegram so the
// dashboard always reflects the real avatar.
export async function getAccountAvatar(accountId) {
  return withClient(accountId, async (client) => {
    try {
      const buffer = await client.downloadProfilePhoto('me');
      if (!buffer || typeof buffer === 'string') return null;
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
