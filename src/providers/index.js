import fetch from 'node-fetch';
import { config, PROVIDER_IDS } from '../config.js';

export { PROVIDER_IDS };

export function providerMeta(providerId) {
  const entry = config.providers[providerId];
  if (!entry) throw new Error(`Unknown provider: ${providerId}`);
  return entry;
}

export function maskApiKey(apiKey = '') {
  if (!apiKey) return 'Not set';
  if (apiKey.length <= 8) return `${apiKey.slice(0, 2)}***${apiKey.slice(-2)}`;
  return `${apiKey.slice(0, 4)}***${apiKey.slice(-4)}`;
}

export function normalizePayload(payload) {
  if (payload && typeof payload === 'object' && payload.result && typeof payload.result === 'object') {
    return payload.result;
  }
  return payload;
}

function buildRequestUrl(providerId, apiKey, action, params = {}) {
  const { baseUrl } = providerMeta(providerId);
  const url = new URL(baseUrl);
  url.searchParams.append('apiKay', apiKey);
  url.searchParams.append('action', action);
  for (const [key, value] of Object.entries(params)) {
    if (value == null) continue;
    url.searchParams.append(key, String(value));
  }
  return url;
}

export async function providerRequest(providerId, apiKey, action, params = {}, options = {}) {
  if (!apiKey) throw new Error(`${providerMeta(providerId).label} API key is required.`);
  const { logSink = null, signal = null, timeoutMs = 10000 } = options;
  const url = buildRequestUrl(providerId, apiKey, action, params);
  const entry = { provider: providerId, action, timestamp: new Date(), request_params: params, response: null };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const fetchSignal = signal ?? controller.signal;

  try {
    const response = await fetch(url.toString(), { method: 'GET', signal: fetchSignal });
    const rawText = await response.text();
    let json;
    try {
      json = JSON.parse(rawText);
    } catch {
      entry.response = { ok: false, error: 'NON_JSON_RESPONSE', status: response.status, raw: rawText.slice(0, 1000) };
      if (logSink) await logSink(entry);
      throw new Error(`${providerMeta(providerId).label} returned non-JSON content (status ${response.status}).`);
    }
    entry.response = json;
    if (logSink) await logSink(entry);
    return json;
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(`${providerMeta(providerId).label} request timed out after ${timeoutMs}ms.`);
    }
    if (!entry.response) {
      entry.response = { ok: false, error: error.message };
      if (logSink) await logSink(entry);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function getBalance(providerId, apiKey, options = {}) {
  const payload = await providerRequest(providerId, apiKey, 'getBalance', {}, options);
  if (payload?.ok === false) throw new Error(`${providerMeta(providerId).label} balance failed: ${payload.error || 'UNKNOWN'}`);
  return Number(normalizePayload(payload)?.wallet || 0);
}

export async function getInfo(providerId, apiKey, options = {}) {
  const payload = await providerRequest(providerId, apiKey, 'getInfo', {}, options);
  if (payload?.ok === false) throw new Error(`${providerMeta(providerId).label} info failed: ${payload.error || 'UNKNOWN'}`);
  return normalizePayload(payload);
}

export async function getCountries(providerId, apiKey, options = {}) {
  const payload = await providerRequest(providerId, apiKey, 'getCountrys', {}, options);
  if (payload?.ok === false) throw new Error(`${providerMeta(providerId).label} countries failed: ${payload.error || 'UNKNOWN'}`);
  return normalizePayload(payload);
}

export function parseCountryEntries(data) {
  const prices = data?.countries?.['1'] || {};
  const counts = data?.cuantity?.['1'] || {};
  return Object.keys(prices)
    .map((countryCode) => ({
      countryCode: String(countryCode).toUpperCase(),
      price: Number(prices[countryCode] || 0),
      available: Number(counts[countryCode] || 0),
    }))
    .sort((a, b) => (b.available !== a.available ? b.available - a.available : a.countryCode.localeCompare(b.countryCode)));
}

export function findCountryEntry(data, countryCode) {
  const normalized = String(countryCode || '').trim().toUpperCase();
  if (!normalized) return null;
  return parseCountryEntries(data).find((entry) => entry.countryCode === normalized) || null;
}

export async function getNumber(providerId, apiKey, country, options = {}) {
  const payload = await providerRequest(providerId, apiKey, 'getNumber', { country }, options);
  const result = normalizePayload(payload);
  if (!result?.phone || !result?.hash_code) {
    throw new Error(`${providerMeta(providerId).label} getNumber failed: ${JSON.stringify(payload)}`);
  }
  return { payload, result };
}

export async function getCode(providerId, apiKey, hashCode, options = {}) {
  const payload = await providerRequest(providerId, apiKey, 'getCode', { hash_code: hashCode }, options);
  return { payload, result: normalizePayload(payload) };
}
