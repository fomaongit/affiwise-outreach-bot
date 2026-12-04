import { Account, Purchase, PurchaseOrder } from '../models/db.js';
import { providerMeta } from '../providers/index.js';
import { getNumber, getCode } from '../providers/index.js';
import { getApiKey, invalidateStock, invalidateBalances } from './providerService.js';
import { pickProxyForNewAccount, reassignUnboundAccounts } from './proxyService.js';
import { createClient, sendCodeWithRetry, sleep } from '../helpers/telegram.js';
import { Api } from 'telegram/tl/index.js';
import { configureAccountProfile } from './profileSetup.js';
import { getProviderPassword, persistProviderPassword } from './purchaseCredentials.js';

const runtimes = new Map();
const orderLocks = new Map();
const controls = new Map();

function makeStoppedError(stage = 'stopped') {
  const error = new Error('Purchase stopped.');
  error.code = 'BUY_STOPPED';
  error.stage = stage;
  return error;
}

async function assertNotStopped(control, stage = 'unknown') {
  if (control?.shouldStop && (await control.shouldStop())) throw makeStoppedError(stage);
}

async function sleepWithStop(delayMs, control, stage = 'sleep') {
  let remaining = Math.max(0, Number(delayMs) || 0);
  while (remaining > 0) {
    const slice = Math.min(250, remaining);
    await sleep(slice);
    remaining -= slice;
    await assertNotStopped(control, stage);
  }
}

function setRuntime(orderId, value) {
  runtimes.set(String(orderId), value);
}

function patchRuntime(orderId, patch) {
  const current = runtimes.get(String(orderId)) || { orderId: String(orderId) };
  runtimes.set(String(orderId), { ...current, ...patch });
}

export function getOrderRuntime(orderId) {
  return runtimes.get(String(orderId)) || null;
}

function createControl(orderId) {
  const state = { stop: false, client: null };
  const control = {
    setStage: (stage) => patchRuntime(orderId, { stage }),
    shouldStop: async () => state.stop,
    registerClient: (client) => {
      state.client = client;
    },
    unregisterClient: (client) => {
      if (!client || state.client === client) state.client = null;
    },
    registerPurchase: () => {},
    unregisterPurchase: () => {},
  };
  controls.set(String(orderId), { control, state });
  return control;
}

export function cancelOrder(orderId) {
  const entry = controls.get(String(orderId));
  if (!entry) return false;
  entry.state.stop = true;
  const client = entry.state.client;
  if (client) {
    Promise.resolve(client.disconnect?.()).catch(() => {});
  }
  return true;
}

function withOrderLock(key, task) {
  const previous = orderLocks.get(key) || Promise.resolve();
  const next = previous.then(task, task);
  orderLocks.set(
    key,
    next.catch(() => {})
  );
  return next;
}

async function apiCall(providerId, apiKey, action, params, purchaseDoc, control) {
  await assertNotStopped(control, `before:${action}`);
  const logSink = purchaseDoc
    ? async (entry) => {
        purchaseDoc.api_responses.push(entry);
        await purchaseDoc.save().catch(() => {});
      }
    : null;
  const { providerRequest } = await import('../providers/index.js');
  const payload = await providerRequest(providerId, apiKey, action, params, { logSink });
  await assertNotStopped(control, `after:${action}`);
  return payload;
}

async function createPurchase(providerId, apiKey, country, batchId, control) {
  control?.setStage?.('get-number');
  const payload = await apiCall(providerId, apiKey, 'getNumber', { country }, null, control);
  const result = payload?.result && typeof payload.result === 'object' ? payload.result : payload;
  if (!result?.phone || !result?.hash_code) {
    throw new Error(`${providerMeta(providerId).label} failed to issue a number: ${JSON.stringify(payload)}`);
  }
  const purchase = await Purchase.create({
    provider: providerId,
    batchId,
    phone: result.phone,
    country: result.country || country,
    hash_code: result.hash_code,
    price: String(result.price || ''),
    wallet: Number(result.wallet || 0),
    server: String(result.server || '1'),
    api_responses: [{ action: 'getNumber', timestamp: new Date(), request_params: { country }, response: payload }],
  });
  control?.registerPurchase?.(purchase, 'created-purchase');
  return purchase;
}

async function fetchPurchaseCode(providerId, apiKey, purchaseDoc, options = {}, control) {
  const { maxAttempts = 2, delayMs = 3000, forceRefresh = false } = options;
  let code = purchaseDoc.telegram.code || null;
  let password = purchaseDoc.telegram.password || null;

  if (code && !forceRefresh) {
    if (purchaseDoc.telegram.status !== 'code_received') {
      purchaseDoc.telegram.status = 'code_received';
      await purchaseDoc.save().catch(() => {});
    }
    return { code, password };
  }

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await assertNotStopped(control, 'before:getCode');
    const payload = await apiCall(providerId, apiKey, 'getCode', { hash_code: purchaseDoc.hash_code }, purchaseDoc, control);
    const result = payload?.result && typeof payload.result === 'object' ? payload.result : payload;

    const suppliedPassword = getProviderPassword(payload);
    if (suppliedPassword) password = await persistProviderPassword(purchaseDoc, suppliedPassword);
    if (result?.code) {
      code = result.code;
      purchaseDoc.telegram.code = code;
      purchaseDoc.telegram.status = 'code_received';
      await purchaseDoc.save().catch(() => {});
      return { code, password };
    }
    if (payload?.error === 'WITE_CODE') break;
    if (attempt < maxAttempts - 1) await sleepWithStop(delayMs, control, 'waiting-for-code');
  }
  return { code, password };
}

async function apply2FA(client, password) {
  const passwordInfo = await client.invoke(new Api.account.GetPassword());
  const { computeCheck } = await import('telegram/Password.js');
  const passwordHash = await computeCheck(passwordInfo, password);
  await client.invoke(new Api.auth.CheckPassword({ password: passwordHash }));
}

async function loginAndStore(providerId, apiKey, purchaseDoc, proxyConfig, control) {
  await assertNotStopped(control, 'login:start');
  purchaseDoc.telegram.status = 'code_sent';
  await purchaseDoc.save();

  let client = createClient('', null, proxyConfig);
  control?.setStage?.('telegram-connect');
  control?.registerClient?.(client, 'telegram-connect');
  await assertNotStopped(control, 'telegram:connect');
  await client.connect();

  try {
    let retries = 0;
    const maxRetries = 2;
    let phoneCodeHash = purchaseDoc.telegram.phone_code_hash;

    if (!phoneCodeHash) {
      control?.setStage?.('telegram-send-code');
      const sendCodeResult = await sendCodeWithRetry(client, purchaseDoc.phone, 3, proxyConfig);
      if (!sendCodeResult.success) throw new Error(sendCodeResult.error || 'Failed to send Telegram code.');
      if (sendCodeResult.client) {
        client = sendCodeResult.client;
        control?.registerClient?.(client, 'telegram-send-code-migrate');
      }
      phoneCodeHash = sendCodeResult.phoneCodeHash;
      purchaseDoc.telegram.phone_code_hash = phoneCodeHash;
      await purchaseDoc.save();
    }

    control?.setStage?.('waiting-for-code');
    let { code, password } = await fetchPurchaseCode(providerId, apiKey, purchaseDoc, {}, control);
    if (!code) throw new Error(`${providerMeta(providerId).label} did not return a login code.`);

    while (retries <= maxRetries) {
      try {
        control?.setStage?.('telegram-sign-in');
        await assertNotStopped(control, 'telegram:sign-in');
        await client.invoke(new Api.auth.SignIn({ phoneNumber: purchaseDoc.phone, phoneCodeHash, phoneCode: code }));
        break;
      } catch (error) {
        if (error?.errorMessage === 'PHONE_CODE_EXPIRED' && retries < maxRetries) {
          control?.setStage?.('telegram-code-expired');
          retries += 1;
          const resend = await sendCodeWithRetry(client, purchaseDoc.phone, 3, proxyConfig);
          if (!resend.success) throw new Error(resend.error || 'Failed to re-send Telegram code.');
          if (resend.client) {
            client = resend.client;
            control?.registerClient?.(client, 'telegram-resend-code-migrate');
          }
          phoneCodeHash = resend.phoneCodeHash;
          purchaseDoc.telegram.phone_code_hash = phoneCodeHash;
          await purchaseDoc.save();
          control?.setStage?.('waiting-for-fresh-code');
          const refreshed = await fetchPurchaseCode(providerId, apiKey, purchaseDoc, { maxAttempts: 2, delayMs: 5000, forceRefresh: true }, control);
          code = refreshed.code;
          password = refreshed.password || password;
          if (!code) throw new Error('No fresh code after expiry.');
          continue;
        }
        if (error?.code === 401 && error?.errorMessage === 'SESSION_PASSWORD_NEEDED') {
          if (!password) {
            control?.setStage?.('waiting-for-password');
            const refreshed = await fetchPurchaseCode(providerId, apiKey, purchaseDoc, { maxAttempts: 1, delayMs: 0, forceRefresh: false }, control);
            password = refreshed.password || password;
          }
          if (!password) throw new Error('Account requires 2FA but no password was returned.');
          control?.setStage?.('telegram-2fa');
          await assertNotStopped(control, 'telegram:2fa');
          await apply2FA(client, password);
          break;
        }
        throw error;
      }
    }

    control?.setStage?.('telegram-get-me');
    const me = await client.getMe();
    const sessionString = client.session.save();

    // Configure the account's public profile (name, james username, logo avatar) while still connected.
    const profile = await configureAccountProfile(client).catch((error) => ({
      name: false, username: null, avatar: false, deletedPhotos: 0, error: error.message,
    }));

    purchaseDoc.telegram.session_string = sessionString;
    purchaseDoc.telegram.user_id = me.id?.toString() || null;
    purchaseDoc.telegram.username = profile.username || me.username || null;
    purchaseDoc.telegram.password = password || purchaseDoc.telegram.password || null;
    purchaseDoc.telegram.status = 'logged_in';
    purchaseDoc.telegram.error = profile.error || null;
    await purchaseDoc.save();

    const proxyData = proxyConfig
      ? {
          bound: true,
          proxyKey: proxyConfig.proxyKey || `${proxyConfig.host || proxyConfig.ip}:${proxyConfig.port}`,
          host: proxyConfig.host || proxyConfig.ip,
          port: Number(proxyConfig.port),
          username: proxyConfig.username || null,
          password: proxyConfig.password || null,
          country: proxyConfig.country || null,
          boundAt: new Date(),
        }
      : undefined;

    const update = {
      number: purchaseDoc.phone,
      userId: purchaseDoc.telegram.user_id,
      username: purchaseDoc.telegram.username,
      session: sessionString,
      password: purchaseDoc.telegram.password || null,
      source: providerId,
      provider: providerId,
      purchaseId: String(purchaseDoc._id),
      country: purchaseDoc.country,
      status: 'active',
      'health.status': 'good',
      'health.locked': false,
      'health.lastSuccessAt': new Date(),
    };
    if (proxyData) update.proxy = proxyData;

    const account = await Account.findOneAndUpdate(
      { number: purchaseDoc.phone },
      { $set: update, $setOnInsert: { 'outreach.sentToday': 0, 'outreach.sentTotal': 0 } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    await reassignUnboundAccounts().catch((error) => {
      console.error('[PROXY] failed to assign available slots after account purchase:', error.message);
    });

    return { purchaseDoc, account, profile };
  } catch (error) {
    purchaseDoc.telegram.status = 'failed';
    purchaseDoc.telegram.error = error.message;
    await purchaseDoc.save().catch(() => {});
    throw error;
  } finally {
    control?.unregisterClient?.(client);
    try {
      await client?.disconnect();
    } catch {}
  }
}

export async function buyOne(providerId, apiKey, country, { batchId = null, control = null } = {}) {
  const purchase = await createPurchase(providerId, apiKey, country, batchId, control);
  control?.registerPurchase?.(purchase, 'created-purchase');
  try {
    const { proxy } = await pickProxyForNewAccount({ preferredCountry: country });
    const proxyConfig = proxy
      ? { host: proxy.host, port: proxy.port, username: proxy.username, password: proxy.password, country: proxy.country, proxyKey: proxy.key }
      : null;
    const { purchaseDoc, account, profile } = await loginAndStore(providerId, apiKey, purchase, proxyConfig, control);
    return { purchase: purchaseDoc, account, profile };
  } finally {
    control?.unregisterPurchase?.(purchase);
  }
}

export async function createOrderFromQuote(quote, { startedBy = null } = {}) {
  const allocation = quote.allocation || [];
  const totalCost = allocation.reduce((sum, row) => sum + Number(row.totalCost || 0), 0);
  const order = await PurchaseOrder.create({
    requested: quote.requested || [],
    allocation,
    totalCost: Math.round(totalCost * 100) / 100,
    autoProvider: quote.autoProvider !== false,
    forcedProvider: quote.forcedProvider || null,
    status: 'running',
    startedBy: startedBy ? String(startedBy) : null,
  });
  return order;
}

export async function runOrder(orderId, { control = null } = {}) {
  const effectiveControl = control || createControl(String(orderId));
  return withOrderLock(String(orderId), async () => {
    const order = await PurchaseOrder.findById(orderId);
    if (!order) throw new Error('Order not found.');
    if (order.status === 'completed') return order;

    order.status = 'running';
    order.notes = null;
    await order.save();
    setRuntime(orderId, { orderId: String(orderId), stage: 'starting', done: 0, total: 0, startedAt: new Date().toISOString() });

    const expected = order.allocation.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    patchRuntime(orderId, { total: expected });

    try {
      for (const row of order.allocation) {
        const apiKey = await getApiKey(row.provider);
        if (!apiKey) throw new Error(`${providerMeta(row.provider).label} API key is not set.`);
        for (let index = 0; index < row.quantity; index++) {
          await assertNotStopped(effectiveControl, 'before-buy');
          patchRuntime(orderId, { stage: `${row.provider} ${row.country} ${index + 1}/${row.quantity}` });
          try {
            const { purchase, account } = await buyOne(row.provider, apiKey, row.country, { batchId: String(order._id), control: effectiveControl });
            order.results.push({
              provider: row.provider,
              country: row.country,
              phone: purchase.phone,
              purchaseId: String(purchase._id),
              accountId: String(account._id),
              status: 'logged_in',
            });
          } catch (error) {
            if (error?.code === 'BUY_STOPPED') throw error;
            order.results.push({ provider: row.provider, country: row.country, status: 'failed', error: error.message });
          }
          order.attempts += 1;
          await order.save();
          patchRuntime(orderId, { done: order.results.filter((entry) => entry.status === 'logged_in').length });
        }
      }

      const succeeded = order.results.filter((entry) => entry.status === 'logged_in').length;
      order.status = succeeded === 0 ? 'failed' : succeeded < expected ? 'partial' : 'completed';
      order.completedAt = new Date();
      await order.save();
      invalidateStock();
      invalidateBalances();
      return order;
    } catch (error) {
      order.status = error?.code === 'BUY_STOPPED' ? 'cancelled' : 'failed';
      order.notes = error.message;
      order.completedAt = new Date();
      await order.save().catch(() => {});
      throw error;
    } finally {
      runtimes.delete(String(orderId));
      controls.delete(String(orderId));
    }
  });
}
