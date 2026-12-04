import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { Api } from 'telegram/tl/index.js';
import { Logger } from 'telegram/extensions/index.js';
import { config } from '../config.js';
import { getAccountFingerprint, randomFingerprint } from './fingerprint.js';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

// Emit a read receipt for a chat so the peer sees double ticks on their side.
// Safe to call on any client state; failures are swallowed.
export async function markAsRead(client, peer, message) {
  if (!client || !peer) return false;
  try {
    await client.markAsRead(peer, message);
    return true;
  } catch (error) {
    console.warn('[TELEGRAM] read receipt failed:', error?.message || error);
    return false;
  }
}

export function getDCAddress(dcId) {
  const dcMap = {
    1: '149.154.175.53',
    2: '149.154.167.51',
    3: '149.154.175.100',
    4: '149.154.167.91',
    5: '91.108.56.133',
  };
  return dcMap[dcId] || null;
}

export function toGramProxy(proxy) {
  if (!proxy) return null;
  const host = proxy.host || proxy.ip;
  const port = Number(proxy.port);
  if (!host || !port) return null;
  return {
    ip: host,
    port,
    socksType: Number(proxy.socksType || 5),
    username: proxy.username || undefined,
    password: proxy.password || undefined,
    timeout: Number(proxy.timeout || 10),
  };
}

export function createClient(sessionString = '', accountId = null, proxyConfig = null) {
  const fp = accountId ? getAccountFingerprint(accountId) : randomFingerprint();
  const clientOptions = {
    connectionRetries: 5,
    requestRetries: 3,
    autoReconnect: true,
    retryDelay: 1000,
    timeout: 30000,
    baseLogger: new Logger('none'),
    deviceModel: fp.deviceModel,
    systemVersion: fp.systemVersion,
    appVersion: fp.appVersion,
    langCode: fp.langCode,
    systemLangCode: fp.systemLangCode,
    userAgent: fp.userAgent,
    useIPv6: false,
  };

  const proxy = toGramProxy(proxyConfig);
  if (proxy) clientOptions.proxy = proxy;

  const client = new TelegramClient(new StringSession(sessionString), config.apiId, config.apiHash, clientOptions);
  client.setLogLevel('none');
  return client;
}

export async function sendCodeWithRetry(client, phone, maxRetries = 3, migrateProxyConfig = null) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const result = await client.invoke(
        new Api.auth.SendCode({
          phoneNumber: phone,
          apiId: config.apiId,
          apiHash: config.apiHash,
          settings: new Api.CodeSettings({
            allowFlashcall: true,
            currentNumber: true,
            allowAppHash: true,
            allowMissedCall: true,
          }),
        })
      );
      return { success: true, phoneCodeHash: result.phoneCodeHash };
    } catch (error) {
      if (error?.message?.startsWith('PHONE_MIGRATE_')) {
        const dcId = parseInt(error.message.split('_').pop(), 10);
        try {
          await client.disconnect().catch(() => {});
          await sleep(2000);
          const fp = randomFingerprint();
          const migrateOptions = {
            useWSS: false,
            autoReconnect: true,
            timeout: 30000,
            requestRetries: 3,
            connectionRetries: 5,
            retryDelay: 1000,
            initialServerAddress: getDCAddress(dcId),
            deviceModel: fp.deviceModel,
            systemVersion: fp.systemVersion,
            appVersion: fp.appVersion,
            langCode: fp.langCode,
            systemLangCode: fp.systemLangCode,
          };
          const migratedProxy = toGramProxy(migrateProxyConfig);
          if (migratedProxy) migrateOptions.proxy = migratedProxy;
          const newClient = new TelegramClient(new StringSession(''), config.apiId, config.apiHash, migrateOptions);
          newClient.setLogLevel('none');
          await newClient.connect();
          const result = await newClient.invoke(
            new Api.auth.SendCode({
              phoneNumber: phone,
              apiId: config.apiId,
              apiHash: config.apiHash,
              settings: new Api.CodeSettings({
                allowFlashcall: true,
                currentNumber: true,
                allowAppHash: true,
                allowMissedCall: true,
              }),
            })
          );
          return { success: true, phoneCodeHash: result.phoneCodeHash, client: newClient };
        } catch (migrateError) {
          if (attempt === maxRetries) return { success: false, error: migrateError.message };
        }
      } else if (attempt === maxRetries) {
        return { success: false, error: error.message };
      }
      await sleep(2000 * attempt);
    }
  }
  return { success: false, error: 'Max retries exceeded' };
}

async function finalizeLogin(client) {
  const me = await client.getMe();
  const session = client.session.save();
  await client.disconnect().catch(() => {});
  return { success: true, username: me.username || null, userId: me.id?.toString() || null, session };
}

async function applyTwoFactorPassword(client, password) {
  const passwordInfo = await client.invoke(new Api.account.GetPassword());
  const { computeCheck } = await import('telegram/Password.js');
  const hash = await computeCheck(passwordInfo, password);
  await client.invoke(new Api.auth.CheckPassword({ password: hash }));
}

export async function loginWithCode(client, phoneNumber, phoneCodeHash, code) {
  try {
    await client.invoke(new Api.auth.SignIn({ phoneNumber, phoneCodeHash, phoneCode: code }));
    return await finalizeLogin(client);
  } catch (error) {
    if (error?.code === 401 && error?.errorMessage === 'SESSION_PASSWORD_NEEDED') {
      return { success: false, needsPassword: true };
    }
    await client.disconnect().catch(() => {});
    return { success: false, error: error.message };
  }
}

export async function loginWith2FA(client, password) {
  try {
    await applyTwoFactorPassword(client, password);
    return await finalizeLogin(client);
  } catch (error) {
    if (error?.errorMessage === 'PASSWORD_HASH_INVALID') {
      return { success: false, wrongPassword: true, error: 'Wrong password.' };
    }
    await client.disconnect().catch(() => {});
    return { success: false, error: error.message };
  }
}

export function isFloodError(error) {
  return error?.errorMessage === 'FLOOD_WAIT' || /^FLOOD_WAIT/.test(error?.message || '');
}

export function getFloodSeconds(error) {
  const match = String(error?.errorMessage || error?.message || '').match(/FLOOD_WAIT_?(\d+)/);
  return match ? Number(match[1]) : 0;
}

export function isAuthError(error) {
  const message = error?.errorMessage || error?.message || '';
  return ['AUTH_KEY_UNREGISTERED', 'SESSION_REVOKED', 'SESSION_EXPIRED', 'USER_DEACTIVATED', 'AUTH_KEY_DUPLICATED'].some((token) =>
    message.includes(token)
  );
}

export function isAccountBanned(error) {
  return ['USER_DEACTIVATED_BAN', 'PEER_ID_INVALID', 'INPUT_USER_DEACTIVATED'].some((token) =>
    String(error?.errorMessage || error?.message || '').includes(token)
  );
}
