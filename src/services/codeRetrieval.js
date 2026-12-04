import { Account } from '../models/db.js';
import { createClient, sleep } from '../helpers/telegram.js';

// Telegram's official service account. It DMs login codes, so an account that is
// already logged in can read the freshest code for a new-device login from here.
const TELEGRAM_SERVICE_ID = 777000;
const DEFAULT_MAX_AGE_MS = 12 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_MS = 2_000;

export function extractLoginCode(text) {
  const match = String(text || '').match(/Login code:\s*(\d{5,6})/i);
  return match?.[1] || null;
}

function messageDateMs(message) {
  const value = message?.date;
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric * 1000 : 0;
}

async function recordCode(accountId, message) {
  await Account.updateOne(
    { _id: accountId },
    { $set: { lastCodeMessageId: Number(message.id), lastCodeAt: new Date(messageDateMs(message) || Date.now()) } }
  ).catch(() => {});
}

// Reads the latest login code + stores it as a watermark so the same code is
// never handed out twice. Runs the account's own session through its bound proxy.
export async function retrieveLoginCode(
  account,
  { timeoutMs = DEFAULT_TIMEOUT_MS, pollMs = DEFAULT_POLL_MS, maxAgeMs = DEFAULT_MAX_AGE_MS } = {}
) {
  if (!account?.session) return { code: null, reason: 'no_session' };

  const client = createClient(account.session, String(account._id), account.proxy?.bound ? account.proxy : null);
  try {
    await client.connect();
    const service = await client.getEntity(TELEGRAM_SERVICE_ID);

    const prevDeliveredId = Number(account.lastCodeMessageId || 0);
    const startedAt = Date.now();
    const isFresh = (message) =>
      Number(message?.id || 0) > prevDeliveredId &&
      Boolean(extractLoginCode(message?.message)) &&
      startedAt - messageDateMs(message) <= maxAgeMs;

    const initial = await client.getMessages(service, { limit: 10 });
    const hit = (initial || []).find(isFresh);
    if (hit) {
      await recordCode(account._id, hit);
      return { code: extractLoginCode(hit.message), at: new Date(messageDateMs(hit)) };
    }

    let baselineId = Math.max(prevDeliveredId, initial?.[0]?.id ? Number(initial[0].id) : 0);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleep(pollMs);
      const messages = await client.getMessages(service, { limit: 3 });
      const latest = messages?.[0] || null;
      if (!latest?.id || Number(latest.id) <= baselineId) continue;
      baselineId = Number(latest.id);
      const code = extractLoginCode(latest.message);
      if (code && Date.now() - messageDateMs(latest) <= maxAgeMs && Number(latest.id) > prevDeliveredId) {
        await recordCode(account._id, latest);
        return { code, at: new Date(messageDateMs(latest)) };
      }
    }
    return { code: null, reason: 'timeout' };
  } catch (error) {
    return { code: null, reason: error?.errorMessage || error?.message || 'error' };
  } finally {
    await client.disconnect().catch(() => {});
  }
}
