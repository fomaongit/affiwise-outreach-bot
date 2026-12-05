import { setOutreachHandler } from '../scheduler/scheduler.js';
import { createClient, markAsRead } from '../helpers/telegram.js';
import { Api } from 'telegram/tl/index.js';
import { Button } from 'telegram/tl/custom/button.js';
import {
  getVariantText,
  getVariantRequiredFields,
  assignVariant,
  handoverMessage,
  HANDOVER_BUTTON,
  followUp1Message,
  followUp2Message,
  leadName,
  fillTemplate,
} from './outreachTemplates.js';
import { translateMessage } from './claudeService.js';
import { sleep } from '../helpers/telegram.js';

function leadContext(lead) {
  const name = leadName(lead);
  return {
    name: name.charAt(0).toUpperCase() + name.slice(1),
    channelName: String(lead.channelName || '').trim(),
    niche: String(lead.niche || '').trim(),
  };
}

export async function resolveLeadPeer(client, lead) {
  if (lead.telegramPeerType === 'chat' && lead.telegramUserId) {
    return new Api.InputPeerChat({ chatId: BigInt(lead.telegramUserId) });
  }
  if (lead.telegramPeerType === 'channel' && lead.telegramUserId && lead.telegramAccessHash) {
    return new Api.InputPeerChannel({
      channelId: BigInt(lead.telegramUserId),
      accessHash: BigInt(lead.telegramAccessHash),
    });
  }
  if (lead.telegramPeerType === 'user' && lead.telegramUserId && lead.telegramAccessHash) {
    return new Api.InputPeerUser({
      userId: BigInt(lead.telegramUserId),
      accessHash: BigInt(lead.telegramAccessHash),
    });
  }
  const identifier = lead.identifier || lead.handle;
  if (lead.type === 'phone' && identifier) return client.getEntity(identifier);
  return identifier;
}

async function sendVariantMessage(client, lead) {
  // Prefer the lead's assigned "Opening message variant"; otherwise pick one at
  // random so identical copy is not blasted from the same account/IP.
  const variant = lead.variant || assignVariant();
  const ctx = leadContext(lead);
  const missingFields = getVariantRequiredFields(variant)
    .filter((field) => !ctx[field]);
  if (missingFields.length) {
    return { skipped: true, reason: `missing-template-fields:${missingFields.join(',')}` };
  }
  let text = getVariantText(variant, ctx);
  text = fillTemplate(text, lead); // any [field] / {field} placeholders from the lead document
  text = await translateMessage(text, lead.language);

  const peer = await resolveLeadPeer(client, lead);
  if (!peer) return { skipped: true, reason: 'no-identifier' };

  const sent = await client.sendMessage(peer, { message: text });
  await markAsRead(client, peer, sent);
  return { ok: true, text, variant, messageId: sent?.id ?? null };
}

async function sendHandover(client, lead) {
  const ctx = leadContext(lead);
  let text = handoverMessage(ctx);
  text = fillTemplate(text, lead);
  text = await translateMessage(text, lead.language);

  const peer = await resolveLeadPeer(client, lead);
  const sent = await client.sendMessage(peer, { message: text });
  await markAsRead(client, peer, sent);
  return { ok: true, text, messageId: sent?.id ?? null };
}

// Telegram errors that mean the lead can never be reached again: they blocked
// us, deleted the account, or disabled inbound messages. A follow-up that fails
// with one of these closes the lead as ignored instead of retrying forever.
const LEAD_UNREACHABLE_ERRORS = [
  'USER_IS_BLOCKED',
  'YOU_BLOCKED_USER',
  'USER_PRIVACY_RESTRICTED',
  'USER_NOT_MUTUAL_CONTACT',
  'PEER_ID_INVALID',
  'CHANNEL_PRIVATE',
  'CHAT_WRITE_FORBIDDEN',
  'USERNAME_NOT_OCCUPIED',
];

export function isLeadUnreachableError(error) {
  const message = error?.errorMessage || error?.message || String(error || '');
  return LEAD_UNREACHABLE_ERRORS.some((code) => message.includes(code));
}

// Send a follow-up message (step 1 = follow-up 1, step 2 = follow-up 2).
// Used by the scheduler when a lead has not replied within the cadence window.
export async function sendFollowUp(client, lead, step) {
  const ctx = leadContext(lead);
  const baseText = step === 2 ? followUp2Message(ctx) : followUp1Message(ctx);
  let text = fillTemplate(baseText, lead);
  text = await translateMessage(text, lead.language);

  const peer = await resolveLeadPeer(client, lead);
  if (!peer) return { skipped: true, reason: 'no-identifier' };

  const sent = await client.sendMessage(peer, { message: text });
  await markAsRead(client, peer, sent);
  return { ok: true, text, step, messageId: sent?.id ?? null };
}

// Main outbound send — called by the scheduler for each due job.
export async function sendOutreach({ account, lead }) {
  if (!account?.session) return { skipped: true, reason: 'account-missing-session' };
  if (!lead?.identifier && !lead?.handle) return { skipped: true, reason: 'lead-missing-identifier' };
  if (lead.status === 'do_not_contact') return { skipped: true, reason: 'do-not-contact' };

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
  try {
    await client.connect();
    const result = await sendVariantMessage(client, lead);
    if (result.skipped) return result;
    return { sent: true, text: result.text, variant: result.variant, messageId: result.messageId };
  } catch (error) {
    const message = error?.errorMessage || error?.message || 'unknown';
    if (message.includes('PEER_ID_INVALID') || message.includes('USERNAME_NOT_OCCUPIED')) {
      return { skipped: true, reason: 'invalid-peer' };
    }
    // PEER_FLOOD = spam-restricted from messaging non-contacts. Unlike FLOOD_WAIT
    // there is no wait time — the account must be quarantined immediately so it
    // stops dragging its proxy neighbours down.
    if (message.includes('PEER_FLOOD')) {
      return { skipped: true, reason: 'peer-flood', quarantine: true };
    }
    if (message.includes('FLOOD_WAIT')) {
      return { skipped: true, reason: 'flood-wait' };
    }
    throw error;
  } finally {
    await client.disconnect().catch(() => {});
  }
}

// Send the handover (message 2) — called when a lead replies and it's not a stop.
// Pass an existing `client` to reuse an open connection instead of dialing a new one.
export async function sendHandoverForLead({ account, lead, client: existingClient = null }) {
  if (!account?.session) return { skipped: true, reason: 'account-missing-session' };
  if (existingClient) return sendHandover(existingClient, lead);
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
  try {
    await client.connect();
    return await sendHandover(client, lead);
  } finally {
    await client.disconnect().catch(() => {});
  }
}

export function registerOutreachHandler() {
  setOutreachHandler((context) => sendOutreach(context));
}
