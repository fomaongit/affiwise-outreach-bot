import { randomUUID } from 'node:crypto';
import { Account, Lead, SchedulerState, SendJob } from '../models/db.js';
import { createClient, sleep, markAsRead } from '../helpers/telegram.js';
import { classifyReply } from '../services/claudeService.js';
import { resolveLeadPeer, sendHandoverForLead } from '../services/outreachService.js';
import { replyJobCancellation } from '../scheduler/replyJobState.js';

// ---------------------------------------------------------------------------
// Reply worker
// ---------------------------------------------------------------------------
// A stable, DB-backed reconciliation worker for detecting lead replies.
//
// Every cycle, for each account that has pending outreach, it fetches the
// account's chatrooms (getDialogs) and inspects the LAST message of each chat.
// If that message is INCOMING (from the lead, not from us) and newer than the
// outbound watermark, it is a reply. Replies are persisted durably to the DB
// (watermark message ids), so restarts can never double-fire the handover.
//
// Classification is AI-only (Claude): positive / neutral / stop — never regex.
//   stop            -> send thank-you, mark do_not_contact
//   positive/neutral-> send handover (message 2); positive also flags positiveReply
//   null (AI down)  -> keep as "replied", take no action (safe default)
// ---------------------------------------------------------------------------

const INSTANCE_ID = randomUUID();
const HANDOVER_TARGET = '@affiwise';
const STOP_THANK_YOU = 'Thanks for your time — all the best with your community.';

const SCAN_INTERVAL_MS = Math.max(60_000, Number(process.env.REPLY_SCAN_INTERVAL_MS || 3 * 60 * 1000));
const ACCOUNT_CONCURRENCY = Math.max(1, Number(process.env.REPLY_SCAN_CONCURRENCY || 2));
const DIALOG_LIMIT = Math.max(20, Number(process.env.REPLY_DIALOG_LIMIT || 200));
const PER_LEAD_SLEEP_MS = Math.max(0, Number(process.env.REPLY_PER_LEAD_SLEEP_MS || 500));
const PER_ACCOUNT_JITTER_MS = Math.max(0, Number(process.env.REPLY_ACCOUNT_JITTER_MS || 1500));
const FALLBACK_FETCH_LIMIT = 15;
const LEASE_KEY = 'reply';
const LEASE_TTL_MS = 5 * 60 * 1000;

let timer = null;
let scanning = false;
let stopped = false;

// --- helpers ---------------------------------------------------------------

function messageSenderId(message) {
  return message?.senderId ?? message?.fromId?.userId ?? message?.peerId?.userId ?? null;
}

// True when the message was sent by us (this account), not by the lead.
function isOutgoing(message, myUserId) {
  if (!message) return false;
  if (message.out === true) return true;
  const sender = messageSenderId(message);
  return sender != null && String(sender) === String(myUserId);
}

function cleanHandle(value) {
  return String(value || '').replace(/^@/, '').trim();
}

// Build an index of chatrooms keyed by username and by peer id.
function buildChatroomIndex(dialogs) {
  const byUsername = new Map();
  const byId = new Map();
  for (const dialog of dialogs) {
    const entity = dialog.entity || {};
    const username = entity.username ? String(entity.username).toLowerCase() : null;
    if (username) byUsername.set(username, dialog);
    const id = entity.id != null ? String(entity.id) : dialog.id != null ? String(dialog.id) : null;
    if (id) byId.set(id, dialog);
  }
  return { byUsername, byId };
}

// Find the chatroom for a lead using its identifier / handle / channelId.
function findChatroom(index, lead) {
  const handles = [lead.telegramUserId, lead.identifier, lead.handle, lead.channelId].map(cleanHandle).filter(Boolean);
  for (const handle of handles) {
    if (/^\d+$/.test(handle)) {
      if (index.byId.has(handle)) return index.byId.get(handle);
      if (index.byId.has(`-${handle}`)) return index.byId.get(`-${handle}`);
    } else {
      const username = handle.toLowerCase();
      if (index.byUsername.has(username)) return index.byUsername.get(username);
    }
  }
  return null;
}

// Resolve the newest incoming message for a lead that is newer than our
// outbound watermark and hasn't been processed before. Prefers the dialog's
// last message (cheap); falls back to a per-chat fetch when the chat isn't in
// the dialog list.
async function detectReply({ client, chatroom, lead, myUserId }) {
  const outboundId = Number(lead.lastOutboundMessageId || 0);
  const lastProcessed = Number(lead.lastIncomingMessageId || 0);
  const isCandidate = (message) =>
    message != null &&
    !isOutgoing(message, myUserId) &&
    String(message.message || '').trim().length > 0 &&
    Number(message.id) > outboundId &&
    Number(message.id) > lastProcessed;

  if (chatroom?.message) {
    // The chatroom's last message is authoritative: if it's ours, they haven't replied.
    return isCandidate(chatroom.message) ? chatroom.message : null;
  }

  const peer = await resolveLeadPeer(client, lead);
  if (!peer) return null;
  try {
    const entity = await client.getEntity(peer);
    const messages = await client.getMessages(entity, { limit: FALLBACK_FETCH_LIMIT });
    const incoming = messages.filter(isCandidate).sort((a, b) => Number(b.id) - Number(a.id));
    return incoming[0] || null;
  } catch {
    return null;
  }
}

// Persist the reply, then act on the AI verdict.
async function handleReply({ client, account, lead, message, myUserId, chatPeer }) {
  const replyText = String(message.message || '').trim();
  const incomingId = Number(message.id);
  const receivedAt = message.date ? new Date(message.date * 1000) : new Date();
  let peer = chatPeer;
  if (!peer) {
    try {
      peer = await resolveLeadPeer(client, lead);
    } catch {
      peer = lead.identifier || lead.handle;
    }
  }

  // Emit a read receipt immediately so the lead sees double ticks on their reply.
  if (!await markAsRead(client, peer, message)) {
    console.warn(`[REPLY] read receipt could not be emitted for lead ${lead._id}`);
  }

  // Persist reply state first so a crash mid-flow never loses the reply.
  await Lead.updateOne(
    { _id: lead._id },
    {
      $set: {
        status: 'replied',
        lastIncomingMessageId: incomingId,
        lastIncomingAt: receivedAt,
        replyReceivedAt: lead.replyReceivedAt || receivedAt,
        replyText,
      },
    }
  );
  const cancellation = replyJobCancellation(lead._id);
  await SendJob.updateMany(cancellation.filter, cancellation.update).catch((error) => {
    console.error(`[REPLY] could not cancel pending jobs for lead ${lead._id}:`, error.message);
  });

  const { verdict } = await classifyReply(replyText);

  if (verdict === 'stop') {
    const latestAccount = await Account.findById(account._id, { outreachOnHold: 1 }).lean();
    if (!latestAccount?.outreachOnHold) {
      try {
        const sent = await client.sendMessage(peer, { message: STOP_THANK_YOU });
        await markAsRead(client, peer, sent);
      } catch {}
      await markAsRead(client, peer);
    }
    await Lead.updateOne(
      { _id: lead._id },
      { $set: { status: 'do_not_contact', replyClass: 'stop', positiveReply: false, handoverPending: false } }
    );
    return 'stop';
  }

  if (verdict === 'positive' || verdict === 'neutral') {
    const latestAccount = await Account.findById(account._id, { outreachOnHold: 1 }).lean();
    if (latestAccount?.outreachOnHold) {
      await Lead.updateOne(
        { _id: lead._id },
        {
          $set: {
            status: 'replied',
            replyClass: verdict,
            positiveReply: verdict === 'positive',
            handoverPending: true,
          },
        }
      );
      return 'pending-handover';
    }
    try {
      await sendHandoverForLead({ account, lead, client });
      await markAsRead(client, peer);
      await Lead.updateOne(
        { _id: lead._id },
        {
          $set: {
            status: 'handed_over',
            handedOver: true,
            handedOverTo: HANDOVER_TARGET,
            sequenceStep: 2,
            handoverPending: false,
            replyClass: verdict,
            positiveReply: verdict === 'positive',
          },
        }
      );
      return verdict;
    } catch (error) {
      await Lead.updateOne({ _id: lead._id }, { $set: { handoverPending: true, replyClass: verdict } }).catch(() => {});
      console.error(`[REPLY] handover failed for lead ${lead._id}:`, error.message);
      return 'handover_failed';
    }
  }

  // AI unavailable / unparseable: keep the persisted "replied" state, do nothing.
  console.warn(`[REPLY] reply for lead ${lead._id} could not be classified (AI unavailable) — left as "replied"`);
  return 'unclassified';
}

// Scan a single account: connect once, reconcile all its pending leads.
async function scanAccount({ accountId, leads }) {
  const account = await Account.findById(accountId).lean();
  if (!account?.session || account.status === 'banned') {
    return { accountId, skipped: 'no-session' };
  }

  const proxyConfig = account.proxy?.bound
    ? {
        host: account.proxy.host,
        port: account.proxy.port,
        username: account.proxy.username,
        password: account.proxy.password,
        socksType: 5,
      }
    : null;

  const client = createClient(account.session, String(account._id), proxyConfig);
  const result = { accountId, checked: 0, replied: 0, positive: 0, neutral: 0, stop: 0, failed: 0 };

  try {
    await client.connect();
    const me = await client.getMe();
    const myUserId = me?.id ?? null;

    let chatroomIndex = { byUsername: new Map(), byId: new Map() };
    try {
      const dialogs = await client.getDialogs({ limit: DIALOG_LIMIT });
      chatroomIndex = buildChatroomIndex(dialogs);
    } catch (error) {
      console.error(`[REPLY] getDialogs failed for account ${accountId}:`, error.message);
    }

    for (const lead of leads) {
      result.checked += 1;
      const latestAccount = lead.handoverPending
        ? await Account.findById(accountId, { outreachOnHold: 1 }).lean()
        : null;
      if (lead.handoverPending && !latestAccount?.outreachOnHold) {
        try {
          await sendHandoverForLead({ account, lead, client });
          await markAsRead(client, await resolveLeadPeer(client, lead));
          await Lead.updateOne(
            { _id: lead._id, handoverPending: true },
            {
              $set: {
                status: 'handed_over',
                handedOver: true,
                handedOverTo: HANDOVER_TARGET,
                sequenceStep: 2,
                handoverPending: false,
              },
            }
          );
          result.replied += 1;
          continue;
        } catch (error) {
          console.error(`[REPLY] queued handover for lead ${lead._id} failed:`, error.message);
        }
      }
      const chatroom = findChatroom(chatroomIndex, lead);
      const message = await detectReply({ client, chatroom, lead, myUserId });
      if (message) {
        const outcome = await handleReply({
          client,
          account,
          lead,
          message,
          myUserId,
          chatPeer: chatroom?.entity,
        });
        if (outcome === 'stop') result.stop += 1;
        else if (outcome === 'positive') { result.positive += 1; result.replied += 1; }
        else if (outcome === 'neutral') { result.neutral += 1; result.replied += 1; }
        else if (outcome === 'handover_failed') result.failed += 1;
      }
      if (PER_LEAD_SLEEP_MS) await sleep(PER_LEAD_SLEEP_MS);
    }
  } catch (error) {
    console.error(`[REPLY] account ${accountId} scan failed:`, error.message);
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

// Acquire a cross-instance lease so only one server scans at a time.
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
    // The 'reply' lease document already exists (unique key) but is held by
    // another live instance — e.g. a previous server process that has not yet
    // expired after a restart. The upsert then tries to insert a second doc
    // and MongoDB raises E11000. Treat that as "locked"; the lease self-heals
    // once it expires.
    if (error?.code === 11000) return null;
    throw error;
  }
}

// One full reconciliation pass across every account with pending leads.
export async function runReplyScan() {
  if (scanning) return { skipped: 'already-scanning' };
  scanning = true;
  try {
    const leads = await Lead.find({
      status: { $in: ['sent', 'delivered', 'replied', 'no_response'] },
      assignedAccountId: { $ne: null },
    }).lean();
    if (!leads.length) return { accounts: 0, checked: 0, replied: 0 };

    const lease = await acquireLease();
    if (!lease) return { skipped: 'locked' };

    const byAccount = new Map();
    for (const lead of leads) {
      if (!byAccount.has(lead.assignedAccountId)) byAccount.set(lead.assignedAccountId, []);
      byAccount.get(lead.assignedAccountId).push(lead);
    }

    const jobs = Array.from(byAccount.entries()).map(([accountId, accountLeads]) => ({ accountId, leads: accountLeads }));
    const results = await mapWithConcurrency(jobs, ACCOUNT_CONCURRENCY, async (job, index) => {
      if (PER_ACCOUNT_JITTER_MS) await sleep(Math.random() * PER_ACCOUNT_JITTER_MS * (index + 1));
      if (stopped) return { accountId: job.accountId, skipped: 'stopped' };
      return scanAccount(job);
    });

    const summary = results.reduce(
      (acc, entry) => {
        acc.accounts += 1;
        acc.checked += entry.checked || 0;
        acc.replied += entry.replied || 0;
        acc.positive += entry.positive || 0;
        acc.neutral += entry.neutral || 0;
        acc.stop += entry.stop || 0;
        acc.failed += entry.failed || 0;
        return acc;
      },
      { accounts: 0, checked: 0, replied: 0, positive: 0, neutral: 0, stop: 0, failed: 0 }
    );

    if (summary.replied || summary.stop || summary.failed) {
      console.log(
        `[REPLY] scan done — accounts=${summary.accounts} checked=${summary.checked} replied=${summary.replied} positive=${summary.positive} neutral=${summary.neutral} stop=${summary.stop} failed=${summary.failed}`
      );
    }
    return summary;
  } finally {
    scanning = false;
  }
}

// Backwards-compatible alias (older callers used checkReplies).
export const checkReplies = runReplyScan;

export function startReplyWorker() {
  if (timer) return;
  stopped = false;
  // Initial pass shortly after boot, then on a fixed interval.
  setTimeout(() => {
    if (!stopped) runReplyScan().catch((error) => console.error('[REPLY] initial scan failed:', error.message));
  }, 30_000).unref?.();
  timer = setInterval(() => {
    runReplyScan().catch((error) => console.error('[REPLY] scan failed:', error.message));
  }, SCAN_INTERVAL_MS);
  timer.unref?.();
  console.log(`[REPLY] worker started (interval ${Math.round(SCAN_INTERVAL_MS / 1000)}s, concurrency ${ACCOUNT_CONCURRENCY})`);
}

export function stopReplyWorker() {
  stopped = true;
  if (timer) clearInterval(timer);
  timer = null;
  console.log('[REPLY] worker stopped');
}
