import { Api } from 'telegram/tl/index.js';
import { Account, Lead } from '../models/db.js';
import { createClient, sleep } from '../helpers/telegram.js';

let lastPhoneResolveAt = 0;

function targetInput(raw) {
  let value = String(raw || '').trim();
  const link = value.match(/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{5,32})\/?$/i);
  if (link) value = link[1];
  if (value.startsWith('@')) value = value.slice(1);
  if (/^\+[0-9\s()-]+$/.test(value)) {
    const phone = `+${value.replace(/\D/g, '')}`;
    if (phone.length < 9 || phone.length > 16) throw new Error('Enter a valid phone number in international format.');
    return { type: 'phone', value: phone };
  }
  if (/^-?\d{5,20}$/.test(value)) return { type: 'id', value: value.replace(/^-/, '') };
  if (/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value)) return { type: 'username', value: value.toLowerCase() };
  throw new Error('Enter a Telegram @username, international phone number, or numeric Telegram ID.');
}

function entityId(entity) {
  const id = entity?.id;
  return id == null ? null : String(id);
}

function entityPeerType(entity) {
  if (entity?.className === 'Channel') return 'channel';
  if (entity?.className === 'Chat') return 'chat';
  return 'user';
}

function proxyConfig(account) {
  return {
    host: account.proxy.host,
    port: account.proxy.port,
    username: account.proxy.username,
    password: account.proxy.password,
    socksType: 5,
  };
}

export async function resolveTelegramTarget(accountId, rawTarget) {
  const account = await Account.findById(accountId).lean();
  if (
    !account
    || account.status !== 'active'
    || !account.session
    || !account.proxy?.bound
    || !account.proxy?.proxyKey
  ) {
    throw Object.assign(new Error('Choose an active account with a session and its assigned proxy.'), { statusCode: 409 });
  }

  const target = targetInput(rawTarget);
  const client = createClient(account.session, String(account._id), proxyConfig(account));
  try {
    await client.connect();
    let entity;
    if (target.type === 'username') {
      entity = await client.getEntity(target.value);
    } else if (target.type === 'phone') {
      const waitMs = Math.max(0, 3000 - (Date.now() - lastPhoneResolveAt));
      if (waitMs) await sleep(waitMs);
      lastPhoneResolveAt = Date.now();
      const resolved = await client.invoke(new Api.contacts.ResolvePhone({ phone: target.value }));
      const peerId = resolved?.peer?.userId == null ? null : String(resolved.peer.userId);
      entity = resolved?.users?.find((user) => entityId(user) === peerId) || resolved?.users?.[0];
      if (!entity) throw new Error('Telegram could not resolve this phone number. The user may not be discoverable by phone.');
    } else {
      const dialogs = await client.getDialogs({ limit: 1000 });
      const dialog = dialogs.find((entry) => (
        entityId(entry.entity) === target.value
        || String(entry.id) === target.value
        || String(entry.id).replace(/^-100/, '') === target.value
      ));
      entity = dialog?.entity;
      if (!entity) {
        try {
          entity = await client.getEntity(BigInt(target.value));
        } catch {
          entity = null;
        }
      }
      if (!entity) {
        throw new Error('A numeric Telegram ID is not enough by itself. This account must already have the target cached from a dialog/contact so Telegram can supply its access hash. Use a username or discoverable phone number instead.');
      }
    }

    const peerType = entityPeerType(entity);
    const id = entityId(entity);
    if (!id) throw new Error('Telegram resolved the target without a usable peer ID.');
    if (peerType !== 'chat' && entity.accessHash == null) {
      throw new Error('Telegram did not provide a peer access hash for this target.');
    }
    return {
      account,
      type: target.type,
      identifier: target.value,
      handle: target.type === 'username' ? target.value : null,
      channelName: target.type === 'username' ? `@${target.value}` : 'your channel',
      telegramPeerType: peerType,
      telegramUserId: id,
      telegramAccessHash: entity.accessHash == null ? null : String(entity.accessHash),
    };
  } catch (error) {
    if (error.statusCode) throw error;
    const message = String(error?.errorMessage || error?.message || '');
    if (/PHONE_NOT_OCCUPIED/i.test(message)) {
      throw Object.assign(new Error('No Telegram account is discoverable with that phone number.'), { statusCode: 400 });
    }
    if (/USERNAME_NOT_OCCUPIED|USERNAME_INVALID/i.test(message)) {
      throw Object.assign(new Error('Telegram could not find that username.'), { statusCode: 400 });
    }
    throw Object.assign(new Error(`Telegram could not resolve this target: ${message || 'unknown error'}`), { statusCode: 400 });
  } finally {
    await client.disconnect().catch(() => {});
  }
}

export async function findReusableUnengagedLead(target) {
  const clauses = [{ identifier: target.identifier }];
  if (target.handle) clauses.push({ handle: target.handle });
  return Lead.findOne({ status: 'new', $or: clauses }).lean();
}
