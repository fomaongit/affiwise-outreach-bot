import { extractTelegramUsername } from './leadImport.js';

// Official Telegram chats that must never count as a lead reply
// (SpamBot health checks, login codes, service notifications).
export const TELEGRAM_SERVICE_USERNAMES = new Set(['spambot', 'telegram']);
export const TELEGRAM_SERVICE_IDS = new Set(['777000', '42777', '178220800']);

export function leadDmUsernames(lead) {
  const names = new Set();
  const values = [lead?.handle];
  if (lead?.type !== 'id' && lead?.type !== 'phone') values.push(lead?.identifier);
  for (const value of values) {
    const username = extractTelegramUsername(value);
    if (username) names.add(username);
  }
  return names;
}

export function dialogUsername(entity) {
  return extractTelegramUsername(entity?.username);
}

export function isIgnoredTelegramService(entity) {
  if (!entity) return false;
  const id = entity.id != null ? String(entity.id) : '';
  if (TELEGRAM_SERVICE_IDS.has(id)) return true;
  const username = dialogUsername(entity);
  return Boolean(username && TELEGRAM_SERVICE_USERNAMES.has(username));
}

export function isPrivateUserEntity(entity) {
  if (!entity) return false;
  const className = entity.className || '';
  if (className === 'Channel' || className === 'Chat') return false;
  if (entity.broadcast || entity.megagroup) return false;
  return true;
}

// True when this Telegram user is the outreach DM target for the lead
// (username equals the lead's Telegram DM link / handle). Channel links,
// numeric channel ids, and Telegram service accounts never match.
export function chatMatchesLeadDm(entity, lead) {
  if (!entity || isIgnoredTelegramService(entity) || !isPrivateUserEntity(entity)) return false;
  const username = dialogUsername(entity);
  if (!username) return false;
  return leadDmUsernames(lead).has(username);
}

export function buildUsernameChatIndex(dialogs = []) {
  const byUsername = new Map();
  for (const dialog of dialogs) {
    if (dialog?.isUser === false) continue;
    const entity = dialog?.entity || {};
    const username = dialogUsername(entity);
    if (!username || isIgnoredTelegramService(entity)) continue;
    if (!byUsername.has(username)) byUsername.set(username, dialog);
  }
  return { byUsername };
}

export function findLeadChatroom(index, lead) {
  if (!index?.byUsername) return null;
  for (const username of leadDmUsernames(lead)) {
    const dialog = index.byUsername.get(username);
    if (dialog && chatMatchesLeadDm(dialog.entity, lead)) return dialog;
  }
  return null;
}
