import { randomUUID } from 'node:crypto';
import { Api } from 'telegram/tl/index.js';
import { Account, Conversation, ConversationMessage, Lead, SchedulerState } from '../models/db.js';
import { createClient, sleep } from '../helpers/telegram.js';
import {
  buildInputPeer,
  buildMessageData,
  latestIncomingMessage,
  previewFromMessage,
  proxyConfig,
  userDisplayName,
} from '../services/conversationService.js';
import { leadDmUsernames } from '../services/leadIdentity.js';

// ---------------------------------------------------------------------------
// Conversation sync worker
// ---------------------------------------------------------------------------
// Periodically reconciles each bot account's private chats against Telegram and
// persists the conversation list + recent messages to MongoDB. The dashboard
// then reads straight from the DB — no per-click Telegram calls, no rate-limit
// storms, instant load.
//
// Scope: only conversations whose other party is either a known lead (matched
// by the lead's Telegram DM @username) or Telegram's SpamBot. Everything else
// (channels, groups, random DMs, the Telegram service account) is ignored.
//
// Read receipts: an outgoing message is READ when its id is <= the dialog's
// readOutboxMaxId (the peer's read watermark, exposed by Api.Dialog).
// Blocked state: users.GetFullUser -> fullUser.settings.blockContact.
// ---------------------------------------------------------------------------

const INSTANCE_ID = randomUUID();
const SPAMBOT_USERNAME = 'spambot';
const SPAMBOT_ID = '178220800';

// Near-real-time (default 2 min) with built-in throttling to stay under
// Telegram's per-account request limits: one getDialogs + one getMessages per
// conversation, plus sleeps between accounts and chats, and concurrency=2.
const SYNC_INTERVAL_MS = Math.max(60_000, Number(process.env.CONVERSATION_SYNC_INTERVAL_MS || 2 * 60 * 1000));
const ACCOUNT_CONCURRENCY = Math.max(1, Number(process.env.CONVERSATION_SYNC_CONCURRENCY || 2));
const DIALOG_LIMIT = Math.max(20, Number(process.env.CONVERSATION_DIALOG_LIMIT || 200));
const MESSAGE_LIMIT = Math.max(20, Number(process.env.CONVERSATION_MESSAGE_LIMIT || 120));
const PER_ACCOUNT_SLEEP_MS = Math.max(0, Number(process.env.CONVERSATION_SYNC_ACCOUNT_SLEEP_MS || 1500));
const PER_CONVERSATION_SLEEP_MS = Math.max(0, Number(process.env.CONVERSATION_SYNC_CHAT_SLEEP_MS || 500));
const PER_ACCOUNT_JITTER_MS = Math.max(0, Number(process.env.CONVERSATION_SYNC_JITTER_MS || 1000));
const LEASE_KEY = 'conversation_sync';
const LEASE_TTL_MS = 5 * 60 * 1000;
const INITIAL_SYNC_DELAY_MS = Math.max(0, Number(process.env.CONVERSATION_SYNC_INITIAL_DELAY_MS || 5000));

let timer = null;
let syncing = false;
let stopped = false;

// --- helpers ---------------------------------------------------------------

function cleanHandle(value) {
  return String(value || '').replace(/^@/, '').trim();
}

// Build a lookup of known leads keyed by Telegram DM @username (never the
// public channel link) and by telegram user id.
function buildLeadIndex(leads) {
  const byUsername = new Map();
  const byId = new Map();
  for (const lead of leads) {
    for (const username of leadDmUsernames(lead)) {
      if (!byUsername.has(username)) byUsername.set(username, lead);
    }

    if (lead.telegramUserId) byId.set(String(lead.telegramUserId), lead);
  }
  return { byUsername, byId };
}

async function detectBlocked(client, peer) {
  try {
    const result = await client.invoke(ApiUsersGetFullUser(peer));
    return Boolean(result?.fullUser?.settings?.blockContact);
  } catch {
    return false;
  }
}

// gramjs re-exports Api from telegram/tl; we need users.GetFullUser.
function ApiUsersGetFullUser(peer) {
  return new Api.users.GetFullUser({ id: peer });
}

// --- per-account sync ------------------------------------------------------

async function syncAccount(account, leadIndex) {
  const accountId = String(account._id);
  const client = createClient(account.session, accountId, proxyConfig(account));
  const result = { accountId, conversations: 0, messages: 0, failed: false, error: null };

  try {
    await client.connect();
    const me = await client.getMe();
    const myUserId = me?.id != null ? String(me.id) : null;

    let dialogs = [];
    try {
      dialogs = await client.getDialogs({ limit: DIALOG_LIMIT });
    } catch (error) {
      result.failed = true;
      result.error = error.message;
      return result;
    }

    const now = new Date();

    for (const dialog of dialogs) {
      if (!dialog.isUser) continue;
      const entity = dialog.entity;
      if (!entity || entity.self) continue;

      const username = entity.username ? cleanHandle(entity.username).toLowerCase() : null;
      const isSpambot = username === SPAMBOT_USERNAME || String(entity.id) === SPAMBOT_ID;

      // Skip other bots (SpamBot is an official bot but explicitly in scope).
      if (entity.bot && !isSpambot) continue;

      // SpamBot is always in scope; everyone else must be a known lead
      // (matched by @username or by telegram user id).
      const lead = isSpambot
        ? null
        : (username ? leadIndex.byUsername.get(username) : null) || leadIndex.byId.get(String(entity.id));
      if (!isSpambot && !lead) continue;

      const peerId = String(entity.id);
      const accessHash = entity.accessHash != null ? String(entity.accessHash) : null;
      const readOutboxMaxId = Number(dialog.dialog?.readOutboxMaxId || 0);
      const last = dialog.message;

      // Fetch the recent window up-front so SpamBot threads can highlight
      // SpamBot's own latest notice rather than our trailing /start.
      let messages = [];
      let fetched = true;
      try {
        messages = await client.getMessages(entity, { limit: MESSAGE_LIMIT });
      } catch (error) {
        result.error = error.message;
        fetched = false;
      }

      // SpamBot conversations highlight SpamBot's newest message, other chats
      // highlight the true last message.
      const highlight = isSpambot
        ? (latestIncomingMessage(messages) || last)
        : last;

      const conversationDoc = {
        accountId,
        peerId,
        accessHash,
        username: entity.username || null,
        fullName: userDisplayName(entity),
        isSpambot,
        leadId: lead ? String(lead._id) : null,
        lastMessageAt: highlight?.date ? new Date(highlight.date * 1000) : null,
        lastMessagePreview: highlight ? previewFromMessage(highlight) : null,
        lastMessageDirection: highlight ? (highlight.out ? 'outgoing' : 'incoming') : null,
        unreadCount: Number(dialog.unreadCount || 0),
        readOutboxMaxId,
        syncedAt: now,
      };

      // Blocked detection is best-effort and only meaningful for leads.
      if (lead) {
        try {
          const peer = buildInputPeer(peerId, accessHash);
          conversationDoc.blocked = await detectBlocked(client, peer);
        } catch {
          conversationDoc.blocked = false;
        }
      } else {
        conversationDoc.blocked = false;
      }

      const stored = await Conversation.findOneAndUpdate(
        { accountId, peerId },
        { $set: conversationDoc },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );

      // The message window was already fetched above; if that failed, keep the
      // stored conversation but leave its messages untouched.
      if (!fetched) continue;

      const messageDocs = messages
        .map((message) =>
          buildMessageData(message, {
            myUserId,
            readOutboxMaxId,
            accountId,
            peerId,
            accessHash,
          })
        )
        .filter(Boolean)
        .map((data) => ({ ...data, conversationId: stored._id }));

      await ConversationMessage.deleteMany({ conversationId: stored._id });
      if (messageDocs.length) {
        await ConversationMessage.insertMany(messageDocs, { ordered: false }).catch(() => {});
      }

      result.conversations += 1;
      result.messages += messageDocs.length;

      if (PER_CONVERSATION_SLEEP_MS) await sleep(PER_CONVERSATION_SLEEP_MS);
    }
  } catch (error) {
    result.failed = true;
    result.error = error.message;
  } finally {
    await client.disconnect().catch(() => {});
  }

  return result;
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, worker);
  await Promise.all(workers);
  return results;
}

async function acquireLease() {
  const now = new Date();
  const expires = new Date(now.getTime() + LEASE_TTL_MS);
  try {
    return await SchedulerState.findOneAndUpdate(
      {
        key: LEASE_KEY,
        $or: [{ lockOwner: null }, { lockExpiresAt: { $lt: now } }, { lockOwner: INSTANCE_ID }],
      },
      { $set: { lockOwner: INSTANCE_ID, lockExpiresAt: expires, lastTickAt: now } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
  } catch (error) {
    if (error?.code === 11000) return null;
    throw error;
  }
}

// --- public entry point ----------------------------------------------------

export async function runConversationSync() {
  if (syncing) return { skipped: 'already-syncing' };
  syncing = true;
  try {
    const lease = await acquireLease();
    if (!lease) return { skipped: 'locked' };

    const accounts = await Account.find(
      { session: { $ne: null }, status: { $ne: 'banned' } },
      { session: 1, number: 1, username: 1, proxy: 1 }
    ).lean();

    if (!accounts.length) return { accounts: 0, conversations: 0, messages: 0 };

    const leads = await Lead.find({}, { identifier: 1, type: 1, handle: 1, telegramUserId: 1 }).lean();
    const leadIndex = buildLeadIndex(leads);

    const results = await mapWithConcurrency(accounts, ACCOUNT_CONCURRENCY, async (account, index) => {
      if (PER_ACCOUNT_JITTER_MS) await sleep(Math.random() * PER_ACCOUNT_JITTER_MS * (index + 1));
      if (stopped) return { accountId: String(account._id), skipped: 'stopped' };
      const result = await syncAccount(account, leadIndex);
      if (PER_ACCOUNT_SLEEP_MS) await sleep(PER_ACCOUNT_SLEEP_MS);
      return result;
    });

    const summary = results.reduce(
      (acc, entry) => {
        acc.accounts += 1;
        acc.conversations += entry.conversations || 0;
        acc.messages += entry.messages || 0;
        if (entry.failed) acc.failed += 1;
        return acc;
      },
      { accounts: 0, conversations: 0, messages: 0, failed: 0 }
    );

    console.log(
      `[CONV-SYNC] done — accounts=${summary.accounts} conversations=${summary.conversations} messages=${summary.messages} failed=${summary.failed}`
    );
    return summary;
  } finally {
    syncing = false;
  }
}

export function startConversationSyncWorker() {
  if (timer) return;
  stopped = false;
  setTimeout(() => {
    if (!stopped) runConversationSync().catch((error) => console.error('[CONV-SYNC] initial sync failed:', error.message));
  }, INITIAL_SYNC_DELAY_MS).unref?.();
  timer = setInterval(() => {
    runConversationSync().catch((error) => console.error('[CONV-SYNC] sync failed:', error.message));
  }, SYNC_INTERVAL_MS);
  timer.unref?.();
  console.log(`[CONV-SYNC] worker started (interval ${Math.round(SYNC_INTERVAL_MS / 1000)}s, concurrency ${ACCOUNT_CONCURRENCY})`);
}

export function stopConversationSyncWorker() {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
  console.log('[CONV-SYNC] worker stopped');
}
