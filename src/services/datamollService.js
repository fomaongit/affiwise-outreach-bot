import { Account } from '../models/db.js';
import { createClient, sendCodeWithRetry } from '../helpers/telegram.js';
import { Api } from 'telegram/tl/index.js';
import { configureAccountProfile } from './profileSetup.js';
import { pickProxyForNewAccount } from './proxyService.js';
import { countryCodeFromPhoneNumber } from './phoneCountry.js';

export async function listLoggedInNumbers() {
  const rows = await Account.find({ session: { $ne: null, $ne: '' } }, { number: 1 }).lean();
  return rows.map((row) => row.number);
}

// login-start opens the Telegram connection and hands it to login-finish so the
// same auth key performs both SendCode and SignIn (Telegram binds the
// phoneCodeHash to that key) and we pay the MTProto handshake only once.
const pendingLogins = new Map();
const PENDING_TTL_MS = 5 * 60 * 1000;

function dropPending(number) {
  const entry = pendingLogins.get(number);
  if (!entry) return null;
  clearTimeout(entry.timer);
  pendingLogins.delete(number);
  return entry;
}

export async function startLogin({ phoneNumber }) {
  const number = String(phoneNumber || '').trim();
  if (!number) throw new Error('phoneNumber is required.');
  const t0 = Date.now();

  const preferredCountry = countryCodeFromPhoneNumber(number);
  const { proxy } = await pickProxyForNewAccount({ preferredCountry });
  const proxyConfig = proxy
    ? { host: proxy.host, port: proxy.port, username: proxy.username, password: proxy.password, country: proxy.country, proxyKey: proxy.key }
    : null;
  const tProxy = Date.now();

  const client = createClient('', null, proxyConfig);
  await client.connect();
  const tConnect = Date.now();

  let activeClient = client;
  try {
    const result = await sendCodeWithRetry(client, number, 3, proxyConfig);
    if (!result.success) throw new Error(result.error || 'Failed to send Telegram code.');
    if (result.client && result.client !== client) {
      await client.disconnect().catch(() => {});
      activeClient = result.client;
    }

    const previous = dropPending(number);
    if (previous) await previous.client.disconnect().catch(() => {});

    const timer = setTimeout(() => {
      const stale = dropPending(number);
      stale?.client.disconnect().catch(() => {});
    }, PENDING_TTL_MS);
    timer.unref?.();

    pendingLogins.set(number, { client: activeClient, proxyConfig, phoneCodeHash: result.phoneCodeHash, timer });

    console.log(`[datamoll] start ${number}: proxy=${tProxy - t0}ms connect=${tConnect - tProxy}ms sendCode=${Date.now() - tConnect}ms total=${Date.now() - t0}ms`);
    return { ok: true, phoneCodeHash: result.phoneCodeHash, proxy: proxyConfig };
  } catch (error) {
    await activeClient.disconnect().catch(() => {});
    throw error;
  }
}

export async function finishLogin({ phoneNumber, phoneCodeHash, code, password }) {
  const number = String(phoneNumber || '').trim();
  const codeValue = String(code || '').trim();
  if (!number) throw new Error('phoneNumber is required.');
  if (!phoneCodeHash) throw new Error('phoneCodeHash is required.');
  if (!codeValue) throw new Error('code is required.');

  const pending = dropPending(number);
  if (!pending) throw new Error('Login session expired. Start the sign-in again.');

  const client = pending.client;
  const proxyConfig = pending.proxyConfig;

  const t0 = Date.now();
  if (!client.connected) await client.connect();
  const tConnect = Date.now();

  try {
    try {
      await client.invoke(new Api.auth.SignIn({ phoneNumber: number, phoneCodeHash, phoneCode: codeValue }));
    } catch (error) {
      if (error?.code === 401 && error?.errorMessage === 'SESSION_PASSWORD_NEEDED') {
        if (!password) throw new Error('Account requires 2FA but no password was supplied.');
        const passwordInfo = await client.invoke(new Api.account.GetPassword());
        const { computeCheck } = await import('telegram/Password.js');
        await client.invoke(new Api.auth.CheckPassword({ password: await computeCheck(passwordInfo, password) }));
      } else {
        throw error;
      }
    }
    const tSignIn = Date.now();

    const me = await client.getMe();
    const sessionString = client.session.save();
    const tMe = Date.now();
    const profile = await configureAccountProfile(client).catch((error) => ({
      name: false, username: null, avatar: false, deletedPhotos: 0, error: error.message,
    }));
    const tProfile = Date.now();

    const proxyData = proxyConfig
      ? {
          bound: true,
          proxyKey: proxyConfig.proxyKey || `${proxyConfig.host}:${proxyConfig.port}`,
          host: proxyConfig.host,
          port: Number(proxyConfig.port),
          username: proxyConfig.username || null,
          password: proxyConfig.password || null,
          country: proxyConfig.country || null,
          boundAt: new Date(),
        }
      : undefined;

    const account = await Account.findOneAndUpdate(
      { number },
      {
        $set: {
          number,
          username: profile.username || me.username || null,
          userId: me.id?.toString() || null,
          session: sessionString,
          password: password || 'skip',
          source: 'datamoll',
          provider: 'datamoll',
          country: countryCodeFromPhoneNumber(number) || proxyConfig?.country || null,
          status: 'active',
          'health.status': 'good',
          'health.locked': false,
          'health.lastSuccessAt': new Date(),
          ...(proxyData ? { proxy: proxyData } : {}),
        },
        $setOnInsert: { 'outreach.sentToday': 0, 'outreach.sentTotal': 0 },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    console.log(
      `[datamoll] finish ${number}: connect=${tConnect - t0}ms signIn=${tSignIn - tConnect}ms getMe=${tMe - tSignIn}ms profile=${tProfile - tMe}ms db=${Date.now() - tProfile}ms total=${Date.now() - t0}ms`
    );

    return {
      ok: true,
      account: {
        id: String(account._id),
        number: account.number,
        username: account.username,
        userId: account.userId,
        country: account.country,
        proxyBound: account.proxy?.bound || false,
        proxyKey: account.proxy?.proxyKey || null,
      },
    };
  } finally {
    await client.disconnect().catch(() => {});
  }
}
