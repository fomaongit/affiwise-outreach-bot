import { ProviderConfig } from '../models/db.js';
import { PROVIDER_IDS, config, envProviderKeys } from '../config.js';
import { getBalance, getCountries, parseCountryEntries, providerMeta } from '../providers/index.js';

const stockCache = new Map();
const STOCK_TTL_MS = 20000;
const balanceCache = new Map();
const BALANCE_TTL_MS = 15000;
const PROVIDER_TIMEOUT_MS = 10000;

async function ensureConfig(providerId) {
  return ProviderConfig.findOneAndUpdate(
    { provider: providerId },
    { $setOnInsert: { provider: providerId } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

export async function getApiKey(providerId) {
  const doc = await ensureConfig(providerId);
  if (doc?.apiKey) return doc.apiKey;
  return envProviderKeys()[providerId] || null;
}

export async function setApiKey(providerId, apiKey) {
  const doc = await ensureConfig(providerId);
  doc.apiKey = apiKey ? String(apiKey).trim() : null;
  await doc.save();
  return doc;
}

export async function getProviderStates() {
  const docs = await Promise.all(PROVIDER_IDS.map((providerId) => ensureConfig(providerId)));
  const envKeys = envProviderKeys();
  return PROVIDER_IDS.map((providerId, index) => {
    const doc = docs[index];
    const key = doc.apiKey || envKeys[providerId] || null;
    return {
      provider: providerId,
      label: providerMeta(providerId).label,
      keySet: Boolean(key),
      maskedKey: key ? `${key.slice(0, 4)}***${key.slice(-4)}` : null,
      keySource: doc.apiKey ? 'custom' : envKeys[providerId] ? 'env' : null,
      enabled: doc.enabled !== false && Boolean(key),
      lastBalance: doc.lastBalance ?? null,
      lastBalanceAt: doc.lastBalanceAt || null,
    };
  });
}

export async function getStock(providerId, { force = false } = {}) {
  const cached = stockCache.get(providerId);
  if (!force && cached && Date.now() - cached.at < STOCK_TTL_MS) return cached.value;

  const apiKey = await getApiKey(providerId);
  if (!apiKey) {
    const value = { provider: providerId, keySet: false, entries: [], byCode: {}, error: 'no_api_key' };
    stockCache.set(providerId, { at: Date.now(), value });
    return value;
  }

  try {
    const data = await getCountries(providerId, apiKey);
    const entries = parseCountryEntries(data);
    const byCode = {};
    for (const entry of entries) byCode[entry.countryCode] = entry;
    const value = { provider: providerId, keySet: true, entries, byCode, error: null };
    stockCache.set(providerId, { at: Date.now(), value });
    return value;
  } catch (error) {
    const value = { provider: providerId, keySet: true, entries: [], byCode: {}, error: error.message };
    stockCache.set(providerId, { at: Date.now(), value });
    return value;
  }
}

export async function getStocks(options = {}) {
  const results = await Promise.all(PROVIDER_IDS.map((providerId) => getStock(providerId, options)));
  return PROVIDER_IDS.reduce((acc, providerId, index) => {
    acc[providerId] = results[index];
    return acc;
  }, {});
}

export function invalidateStock(providerId = null) {
  if (providerId) stockCache.delete(providerId);
  else stockCache.clear();
}

export function invalidateBalances(providerId = null) {
  if (providerId) balanceCache.delete(providerId);
  else balanceCache.clear();
}

export async function getBalances({ strict = false, force = false } = {}) {
  const out = {};
  await Promise.all(
    PROVIDER_IDS.map(async (providerId) => {
      const cached = balanceCache.get(providerId);
      if (!force && cached && Date.now() - cached.at < BALANCE_TTL_MS) {
        out[providerId] = cached.value;
        return;
      }
      const apiKey = await getApiKey(providerId);
      if (!apiKey) {
        const value = { provider: providerId, ok: false, error: 'no_api_key', balance: null };
        out[providerId] = value;
        balanceCache.set(providerId, { at: Date.now(), value });
        return;
      }
      try {
        const balance = await getBalance(providerId, apiKey);
        const value = { provider: providerId, ok: true, error: null, balance };
        out[providerId] = value;
        balanceCache.set(providerId, { at: Date.now(), value });
        await ProviderConfig.updateOne(
          { provider: providerId },
          { $set: { lastBalance: balance, lastBalanceAt: new Date() } }
        ).catch(() => {});
      } catch (error) {
        const value = { provider: providerId, ok: false, error: error.message, balance: null };
        out[providerId] = value;
        if (strict) throw error;
      }
    })
  );
  return out;
}

export function providerLabel(providerId) {
  return providerMeta(providerId).label;
}

export function fallbackPrice() {
  return config.fallbackUnitPrice;
}
