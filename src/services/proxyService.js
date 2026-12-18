import fs from 'node:fs';
import path from 'node:path';
import fetch from 'node-fetch';
import { config } from '../config.js';
import { Account, Proxy } from '../models/db.js';
import { probeProxy } from '../helpers/proxyProbe.js';
import { classifyProxyProbe } from './proxyHealthRules.js';

let poolCache = null;
let poolLoadedAt = 0;
let reassignmentQueue = Promise.resolve();
const POOL_TTL_MS = 60000;
let healthCheckRunning = false;

// Common non-ISO -> ISO 3166-1 alpha-2 mappings. ip-api returns ISO codes
// (e.g. "GB" for the UK), so we normalize user-supplied tags the same way.
const COUNTRY_ALIASES = {
  UK: 'GB',
  UNITEDKINGDOM: 'GB',
  ENGLAND: 'GB',
  USA: 'US',
  UNITEDSTATES: 'US',
  RUS: 'RU',
  RUSSIANFEDERATION: 'RU',
  KOR: 'KR',
  SOUTHKOREA: 'KR',
};

function normalizeCountryCode(code) {
  if (!code) return null;
  const upper = String(code).toUpperCase().replace(/[^A-Z]/g, '');
  if (!upper) return null;
  return COUNTRY_ALIASES[upper] || (upper.length >= 2 ? upper.slice(0, 2) : null);
}

const geoCache = new Map();
const geoInFlight = new Map();
const GEO_TIMEOUT_MS = 3000;

async function geolocateCountry(host) {
  if (!host) return null;
  if (geoCache.has(host)) return geoCache.get(host);
  if (geoInFlight.has(host)) return geoInFlight.get(host);

  const promise = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), GEO_TIMEOUT_MS);
      const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(host)}?fields=status,countryCode`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      const json = await res.json().catch(() => null);
      if (json?.status === 'success' && json.countryCode) {
        const code = normalizeCountryCode(json.countryCode);
        geoCache.set(host, code);
        return code;
      }
      geoCache.set(host, null);
      return null;
    } catch {
      geoCache.set(host, null);
      return null;
    } finally {
      geoInFlight.delete(host);
    }
  })();

  geoInFlight.set(host, promise);
  return promise;
}

async function fillCountries(proxies) {
  const missing = proxies.filter((p) => !p.country);
  if (!missing.length) return;
  await Promise.all(
    missing.map(async (p) => {
      const code = await geolocateCountry(p.host);
      if (code) p.country = code;
    })
  );
}

function normalizeProxy(raw) {
  if (!raw) return null;
  const host = raw.host || raw.ip || raw.address || raw.server || null;
  const port = Number(raw.port);
  const username = raw.username || raw.login || raw.user || null;
  const password = raw.password || raw.pass || null;
  if (!host || !port) return null;
  const country = normalizeCountryCode(raw.country || raw.geo?.country || raw.countryCode || null);
  // ISP proxies often share one gateway IP and are distinguished by auth.
  // The key MUST include credentials or identical-gateway proxies collapse into one.
  const keyParts = [host, port];
  if (username) keyParts.push(username);
  if (password) keyParts.push(password);
  return { key: keyParts.join(':'), host, port, username, password, country };
}

export function parseProxyLine(line) {
  let trimmed = String(line || '').trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  // Optional trailing geo tag, e.g. "... #UK" or "... # uk"
  let tagCountry = null;
  const hashMatch = trimmed.match(/\s*#\s*([A-Za-z]{2,3})\s*$/);
  if (hashMatch) {
    tagCountry = hashMatch[1].toUpperCase();
    trimmed = trimmed.slice(0, hashMatch.index).trim();
  }
  const withCountry = (proxy) => {
    if (proxy && !proxy.country && tagCountry) proxy.country = normalizeCountryCode(tagCountry);
    return proxy;
  };

  // host:port@username:password (proxy-seller ISP export format)
  const hostFirst = trimmed.match(/^([^:@\s]+):(\d+)@([^:@\s]+):(.+)$/);
  if (hostFirst) {
    return withCountry(normalizeProxy({ host: hostFirst[1], port: hostFirst[2], username: hostFirst[3], password: hostFirst[4] }));
  }

  // username:password@host:port
  const authFirst = trimmed.match(/^([^:@\s]+):([^@\s]*)@([^:@\s]+):(\d+)$/);
  if (authFirst) {
    return withCountry(normalizeProxy({ username: authFirst[1], password: authFirst[2], host: authFirst[3], port: authFirst[4] }));
  }

  const urlMatch = trimmed.match(/^(socks5|socks4|http|https):\/\/([^:@/]+):([^@/]*)@([^:]+):(\d+)$/);
  if (urlMatch) return withCountry(normalizeProxy({ username: urlMatch[2], password: urlMatch[3], host: urlMatch[4], port: urlMatch[5] }));

  if (trimmed.includes(',')) {
    const [host, port, username, password, country] = trimmed.split(',').map((part) => part.trim());
    return withCountry(normalizeProxy({ host, port, username, password, country }));
  }

  const parts = trimmed.split(':');
  if (parts.length >= 2) {
    return withCountry(normalizeProxy({ host: parts[0], port: parts[1], username: parts[2], password: parts[3], country: parts[4] }));
  }
  return null;
}

function readProxyFile() {
  const filePath = path.isAbsolute(config.proxySeller.file)
    ? config.proxySeller.file
    : path.resolve(process.cwd(), config.proxySeller.file);
  if (!fs.existsSync(filePath)) return { proxies: [], source: null, filePath };
  const content = fs.readFileSync(filePath, 'utf8');
  const proxies = content
    .split(/\r?\n/)
    .map(parseProxyLine)
    .filter(Boolean);
  return { proxies, source: 'file', filePath };
}

async function fetchProxySellerApi() {
  if (!config.proxySeller.apiKey) return { proxies: [], source: null };
  const url = `https://proxy-seller.com/personal/api/v1/${config.proxySeller.apiKey}/proxy/list/${config.proxySeller.type}`;
  const response = await fetch(url, { method: 'GET' });
  const json = await response.json().catch(() => null);
  if (json?.status !== 'success' || !json?.data) {
    const message = json?.errors?.[0]?.message || `HTTP ${response.status}`;
    throw new Error(`proxy-seller lookup failed: ${message}`);
  }
  const list = json.data[config.proxySeller.type] || [];
  const proxies = list.map(normalizeProxy).filter(Boolean);
  return { proxies, source: 'api' };
}

function proxyDocToEntry(doc) {
  return {
    key: doc.key,
    host: doc.host,
    port: doc.port,
    username: doc.username,
    password: doc.password,
    country: doc.country,
  };
}

export async function loadProxyPool({ force = false } = {}) {
  if (!force && poolCache && Date.now() - poolLoadedAt < POOL_TTL_MS) return poolCache;

  const dbProxies = await Proxy.find({ active: true }).lean();
  let result;

  if (dbProxies.length) {
    result = { proxies: dbProxies.map(proxyDocToEntry), source: 'db', filePath: null, error: null };
    // Backfill country for any legacy proxies stored without one. Fire-and-forget.
    const missing = result.proxies.filter((p) => !p.country);
    if (missing.length) {
      (async () => {
        await fillCountries(missing).catch(() => {});
        const updates = missing.filter((p) => p.country).map((p) =>
          Proxy.updateOne({ key: p.key }, { $set: { country: p.country } }).catch(() => {})
        );
        await Promise.all(updates);
        invalidateProxyPool();
      })();
    }
  } else {
    // Fallback: load from file or API, then persist to DB so the pool is durable.
    const fileResult = readProxyFile();
    if (fileResult.proxies.length) {
      result = { ...fileResult, error: null };
    } else {
      try {
        const apiResult = await fetchProxySellerApi();
        result = { proxies: apiResult.proxies, source: apiResult.source, filePath: null, error: null };
      } catch (error) {
        result = { proxies: [], source: null, filePath: fileResult.filePath, error: error.message };
      }
    }
    if (result.proxies.length) {
      await fillCountries(result.proxies).catch(() => {});
      await persistProxies(result.proxies, result.source).catch(() => {});
    }
  }

  const seen = new Set();
  result.proxies = result.proxies.filter((proxy) => {
    if (seen.has(proxy.key)) return false;
    seen.add(proxy.key);
    return true;
  });

  poolCache = result;
  poolLoadedAt = Date.now();
  return result;
}

export function invalidateProxyPool() {
  poolCache = null;
  poolLoadedAt = 0;
}

export async function detachAccountProxy(accountId) {
  const result = await Account.updateOne(
    { _id: accountId },
    {
      $set: {
        'proxy.bound': false,
        'proxy.proxyKey': null,
        'proxy.host': null,
        'proxy.port': null,
        'proxy.username': null,
        'proxy.password': null,
        'proxy.country': null,
        'proxy.boundAt': null,
      },
    }
  );
  invalidateProxyPool();
  return (result.modifiedCount || 0) > 0;
}

async function persistProxies(proxies, source = 'manual') {
  if (!proxies.length) return { added: 0, reactivated: 0 };
  let added = 0;
  let reactivated = 0;
  for (const proxy of proxies) {
    const existing = await Proxy.findOne({ key: proxy.key }).lean();
    if (!existing) {
      await Proxy.create({
        key: proxy.key,
        host: proxy.host,
        port: proxy.port,
        username: proxy.username,
        password: proxy.password,
        country: proxy.country,
        source,
        active: true,
      });
      added += 1;
    } else if (!existing.active) {
      await Proxy.updateOne(
        { key: proxy.key },
        {
          $set: {
            active: true,
            source,
            country: proxy.country || existing.country,
            // Re-adding a proxy gives it a clean slate so a stale "bad" flag
            // doesn't keep it out of the pool.
            'health.status': 'unknown',
            'health.failStreak': 0,
            'health.lastError': null,
            'health.badSince': null,
          },
        }
      );
      reactivated += 1;
    } else {
      await Proxy.updateOne(
        { key: proxy.key },
        { $set: { host: proxy.host, port: proxy.port, username: proxy.username, password: proxy.password, country: proxy.country || existing.country, source } }
      );
    }
  }
  return { added, reactivated };
}

async function usageByProxyKey() {
  const rows = await Account.aggregate([
    { $match: { 'proxy.bound': true, 'proxy.proxyKey': { $ne: null } } },
    { $group: { _id: '$proxy.proxyKey', count: { $sum: 1 } } },
  ]);
  return rows.reduce((acc, row) => {
    acc[row._id] = row.count;
    return acc;
  }, {});
}

// Pick the best free proxy for an account, balancing country affinity with
// even load distribution.
//
// Priority:
//   1. Least-loaded proxy whose country matches the account's country.
//   2. If that proxy would be pushed to capacity and an other-country proxy
//      has strictly more headroom, spill over to the other-country proxy.
//   3. Otherwise (no better alternative) fill the same-country proxy.
//   4. If no same-country free proxy exists, use the globally least-loaded
//      free proxy.
//
// `loadByKey` maps proxy key -> number of accounts currently bound to it.
function selectProxy(proxies, loadByKey, perProxy, preferredCountry) {
  const free = proxies.filter((p) => (loadByKey[p.key] || 0) < perProxy);
  if (!free.length) return { proxy: null, reason: 'pool_exhausted' };

  const byLoad = (a, b) => (loadByKey[a.key] || 0) - (loadByKey[b.key] || 0);
  const country = preferredCountry ? String(preferredCountry).toUpperCase() : null;

  if (country) {
    const sameCountry = free.filter((p) => p.country === country).sort(byLoad);
    if (sameCountry.length) {
      const leastSame = sameCountry[0];
      const sameLoad = loadByKey[leastSame.key] || 0;
      // Country priority: keep using same-country proxies as long as the
      // chosen one isn't about to hit its capacity ceiling.
      if (sameLoad + 1 < perProxy) {
        return { proxy: leastSame, reason: null };
      }
      // The least-loaded same-country proxy would become full. If an
      // other-country proxy has strictly more headroom, spill the account
      // over there instead of saturating same-country slots.
      const otherCountry = free.filter((p) => p.country !== country).sort(byLoad);
      if (otherCountry.length) {
        const otherLoad = loadByKey[otherCountry[0].key] || 0;
        if (otherLoad < sameLoad) {
          return { proxy: otherCountry[0], reason: 'country_spillover' };
        }
      }
      // No better alternative — fill the same-country proxy (last resort).
      return { proxy: leastSame, reason: null };
    }
  }

  // No country preference or no matching-country proxies: pick the globally
  // least-loaded free proxy so the pool stays evenly utilised.
  const sorted = [...free].sort(byLoad);
  return { proxy: sorted[0], reason: country ? 'no_matching_country' : null };
}

export async function pickProxyForNewAccount({ preferredCountry = null } = {}) {
  const pool = await loadProxyPool();
  if (!pool.proxies.length) return { proxy: null, reason: pool.error || 'no_proxies' };
  const usage = await usageByProxyKey();
  const perProxy = config.proxySeller.accountsPerProxy;
  return selectProxy(pool.proxies, usage, perProxy, preferredCountry);
}

export async function bindProxyToAccount(account) {
  if (!account) return { bound: false, reason: 'no_account' };
  if (account.proxy?.bound) return { bound: true, reason: 'already_bound', proxy: account.proxy };

  const { proxy, reason } = await pickProxyForNewAccount({ preferredCountry: account.country });
  if (!proxy) return { bound: false, reason };

  await Account.updateOne(
    { _id: account._id, 'proxy.bound': { $ne: true } },
    {
      $set: {
        proxy: {
          bound: true,
          proxyKey: proxy.key,
          host: proxy.host,
          port: proxy.port,
          username: proxy.username,
          password: proxy.password,
          country: proxy.country,
          boundAt: new Date(),
        },
      },
    }
  );
  return { bound: true, reason: null, proxy };
}

export async function seedFromFile() {
  const fileResult = readProxyFile();
  if (!fileResult.proxies.length) return { seeded: 0, source: null, filePath: fileResult.filePath };

  // Only bootstrap from the file when the DB pool is empty. Once proxies exist
  // in the DB (added via UI upload or a previous seed), the file is ignored —
  // the DB is the source of truth and the file must not silently overwrite it.
  const dbCount = await Proxy.countDocuments({}).catch(() => 0);
  if (dbCount > 0) {
    return { seeded: 0, source: 'db', filePath: fileResult.filePath, skipped: 'db_not_empty' };
  }

  await fillCountries(fileResult.proxies);
  const { added, reactivated } = await persistProxies(fileResult.proxies, 'file');
  invalidateProxyPool();
  return { seeded: added + reactivated, added, reactivated, source: 'file', filePath: fileResult.filePath };
}

// Fill free slots from the active pool with accounts that have no usable proxy.
async function reassignUnboundAccountsNow() {
  const pool = await loadProxyPool({ force: true });
  if (!pool.proxies.length) return 0;

  const pending = await Account.find({
    status: { $ne: 'banned' },
    'health.restrictionType': { $ne: 'permanent' },
    $or: [
      { status: 'paused' },
      { 'proxy.bound': { $ne: true } },
      { 'proxy.proxyKey': null },
    ],
  }).sort({ createdAt: 1 }).lean();

  const perProxy = config.proxySeller.accountsPerProxy;

  // Paused accounts are pending re-homing and must not consume capacity.
  const rows = await Account.aggregate([
    { $match: { 'proxy.bound': true, 'proxy.proxyKey': { $ne: null }, status: { $ne: 'paused' } } },
    { $group: { _id: '$proxy.proxyKey', count: { $sum: 1 } } },
  ]);
  // loadByKey tracks accounts already bound plus the ones we assign in this pass.
  const loadByKey = rows.reduce((acc, row) => { acc[row._id] = row.count; return acc; }, {});

  // Process accounts with a known country first so they get country-matched
  // proxies while capacity is still available. Shuffle within each group so the
  // spread isn't dominated by insertion order.
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  const withCountry = shuffle(pending.filter((a) => a.country));
  const withoutCountry = shuffle(pending.filter((a) => !a.country));
  const order = [...withCountry, ...withoutCountry];

  let reassigned = 0;
  for (const account of order) {
    const { proxy } = selectProxy(pool.proxies, loadByKey, perProxy, account.country);
    if (!proxy) break;

    loadByKey[proxy.key] = (loadByKey[proxy.key] || 0) + 1;
    const set = {
      proxy: {
        bound: true,
        proxyKey: proxy.key,
        host: proxy.host,
        port: proxy.port,
        username: proxy.username,
        password: proxy.password,
        country: proxy.country,
        boundAt: new Date(),
      },
    };
    if (account.status === 'paused') set.status = 'active';
    const result = await Account.updateOne(
      {
        _id: account._id,
        status: { $ne: 'banned' },
        'health.restrictionType': { $ne: 'permanent' },
        $or: [
          { status: 'paused' },
          { 'proxy.bound': { $ne: true } },
          { 'proxy.proxyKey': null },
        ],
      },
      { $set: set }
    );
    if (result.modifiedCount) reassigned += 1;
    else loadByKey[proxy.key] -= 1;
  }

  // Second pass: rebalance already-bound accounts so the pool is evenly
  // distributed instead of some proxies sitting at 7/7 while others are 0/7.
  // Sources are proxies noticeably above the average load; destinations are
  // proxies at or below the average. Same-country destinations are preferred
  // as a tiebreaker, but we spill over to other-country proxies when needed.
  const usageAfter = await usageByProxyKey();
  const load = { ...usageAfter };
  const loads = pool.proxies.map((p) => load[p.key] || 0);
  const avg = loads.length ? loads.reduce((a, b) => a + b, 0) / loads.length : 0;
  const overThreshold = Math.ceil(avg) + 1;
  const underThreshold = Math.floor(avg);

  if (overThreshold > underThreshold) {
    const saturatedKeys = new Set(
      pool.proxies.filter((p) => (load[p.key] || 0) >= overThreshold).map((p) => p.key)
    );

    for (const satKey of saturatedKeys) {
      const satAccounts = await Account.find({
        'proxy.proxyKey': satKey,
        status: { $nin: ['banned', 'paused'] },
        'health.restrictionType': { $ne: 'permanent' },
      }).lean();
      if (!satAccounts.length) continue;

      for (const account of satAccounts) {
        // Stop once this source is no longer overloaded.
        if ((load[satKey] || 0) < overThreshold) break;

        // Destinations: proxies at or below average with at least 1 free slot,
        // sorted by most free slots first, same-country as tiebreaker.
        const destCandidates = pool.proxies
          .filter((p) => p.key !== satKey && (load[p.key] || 0) <= underThreshold && (load[p.key] || 0) < perProxy)
          .sort((a, b) => {
            const aFree = perProxy - (load[a.key] || 0);
            const bFree = perProxy - (load[b.key] || 0);
            if (aFree !== bFree) return bFree - aFree;
            const aSame = a.country === account.country ? 0 : 1;
            const bSame = b.country === account.country ? 0 : 1;
            return aSame - bSame;
          });
        if (!destCandidates.length) break;
        const dest = destCandidates[0];

        await Account.updateOne(
          { _id: account._id, 'proxy.proxyKey': satKey },
          {
            $set: {
              'proxy.proxyKey': dest.key,
              'proxy.host': dest.host,
              'proxy.port': dest.port,
              'proxy.username': dest.username,
              'proxy.password': dest.password,
              'proxy.country': dest.country,
              'proxy.boundAt': new Date(),
            },
          }
        ).catch(() => {});
        load[satKey] = (load[satKey] || 0) - 1;
        load[dest.key] = (load[dest.key] || 0) + 1;
        reassigned += 1;
      }
    }
  }

  invalidateProxyPool();
  return reassigned;
}

export function reassignUnboundAccounts() {
  const task = reassignmentQueue.then(reassignUnboundAccountsNow, reassignUnboundAccountsNow);
  reassignmentQueue = task.catch(() => {});
  return task;
}

export async function addProxies(lines) {
  const list = Array.isArray(lines) ? lines : String(lines || '').split(/\r?\n/);
  const parsed = [];
  const errors = [];
  for (let i = 0; i < list.length; i++) {
    const proxy = parseProxyLine(list[i]);
    if (proxy) parsed.push(proxy);
    else if (String(list[i] || '').trim()) errors.push({ line: i + 1, raw: String(list[i]).trim(), error: 'unparseable' });
  }
  if (!parsed.length) return { added: 0, skipped: 0, reactivated: 0, errors, total: 0 };

  await fillCountries(parsed);

  const existingKeys = new Set((await Proxy.find({ key: { $in: parsed.map((p) => p.key) } }).lean()).map((p) => p.key));
  const { added, reactivated } = await persistProxies(parsed, 'manual');
  const skipped = existingKeys.size - reactivated;

  // The pool just changed — re-home every paused account at random across the
  // now-active proxies, then mark them active again.
  invalidateProxyPool();
  const reassigned = await reassignUnboundAccounts();
  return { added, skipped: Math.max(0, skipped), reactivated, reassigned, errors, total: parsed.length };
}

// Pause + detach every account bound to a proxy key. They keep no proxy until
// re-homed. Banned accounts are left alone (they carry no usable proxy anyway).
async function detachBoundAccounts(key) {
  const result = await Account.updateMany(
    { 'proxy.proxyKey': key, status: { $nin: ['paused', 'banned'] } },
    {
      $set: {
        status: 'paused',
        'proxy.bound': false,
        'proxy.proxyKey': null,
        'proxy.host': null,
        'proxy.port': null,
        'proxy.username': null,
        'proxy.password': null,
        'proxy.country': null,
        'proxy.boundAt': null,
      },
    }
  );
  return result.modifiedCount || 0;
}

export async function removeProxy(key) {
  const proxy = await Proxy.findOne({ key }).lean();
  if (!proxy) return { removed: false, reason: 'not_found', pausedAccounts: 0 };

  // Hard delete — a removed proxy is gone, not hidden. Its accounts are paused
  // and will be re-homed when capacity is available.
  await Proxy.deleteOne({ key });

  const pausedAccounts = await detachBoundAccounts(key);

  invalidateProxyPool();
  // Re-home the paused accounts onto other proxies right away.
  const reassigned = pausedAccounts ? await reassignUnboundAccounts() : 0;
  return { removed: true, pausedAccounts, reassigned };
}

// Mark a proxy as dead/expired and pull it out of the pool without deleting it.
// Its accounts are detached and immediately re-homed onto the remaining live
// proxies. The record stays (active:false, health.status:'bad') so it shows up
// in the dashboard's bad-proxies section until the operator flushes it.
export async function deallocateProxy(key, { reason = 'Proxy is dead or expired' } = {}) {
  const proxy = await Proxy.findOne({ key }).lean();
  if (!proxy) return { ok: false, reason: 'not_found', pausedAccounts: 0, reassigned: 0 };

  await Proxy.updateOne(
    { key },
    {
      $set: {
        active: false,
        'health.status': 'bad',
        'health.lastError': reason,
        'health.badSince': proxy.health?.badSince || new Date(),
      },
    }
  );

  const pausedAccounts = await detachBoundAccounts(key);

  invalidateProxyPool();
  const reassigned = pausedAccounts ? await reassignUnboundAccounts() : 0;
  return { ok: true, pausedAccounts, reassigned };
}

// Run `fn` over `items` with a bounded number of concurrent workers.
async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

// Probe every active proxy and classify it. A proxy is only declared dead after
// `config.proxySeller.badFailStreak` consecutive failures, so one flaky probe
// never de-allocates a working proxy. Dead proxies are de-allocated and their
// accounts re-homed automatically.
export async function checkProxyHealth({ keys = null, timeoutMs = config.proxySeller.probeTimeoutMs } = {}) {
  if (healthCheckRunning) return { busy: true, checked: 0, ok: 0, failed: 0, deallocated: 0, reassigned: 0, bad: [] };
  healthCheckRunning = true;
  try {
    const filter = { active: true };
    if (Array.isArray(keys) && keys.length) filter.key = { $in: keys };
    const docs = await Proxy.find(filter).lean();
    if (!docs.length) return { checked: 0, ok: 0, failed: 0, deallocated: 0, reassigned: 0, bad: [] };

    const threshold = config.proxySeller.badFailStreak;
    const probes = await mapWithConcurrency(docs, config.proxySeller.probeConcurrency, (doc) => probeProxy(doc, { timeoutMs }));

    let ok = 0;
    let failed = 0;
    let deallocated = 0;
    let reassigned = 0;
    const bad = [];

    for (let i = 0; i < docs.length; i += 1) {
      const doc = docs[i];
      const result = probes[i];
      const checkedAt = new Date();
      const verdict = classifyProxyProbe(doc.health, result, threshold);

      if (result.ok) {
        ok += 1;
        await Proxy.updateOne(
          { key: doc.key },
          {
            $set: {
              'health.status': verdict.status,
              'health.failStreak': verdict.failStreak,
              'health.lastCheckedAt': checkedAt,
              'health.lastOkAt': checkedAt,
              'health.lastError': null,
              'health.lastLatencyMs': result.ms,
              'health.exitIp': result.exitIp,
            },
          }
        ).catch(() => {});
        continue;
      }

      failed += 1;
      await Proxy.updateOne(
        { key: doc.key },
        {
          $set: {
            'health.status': verdict.status,
            'health.failStreak': verdict.failStreak,
            'health.lastCheckedAt': checkedAt,
            'health.lastError': result.error || 'probe failed',
            'health.lastLatencyMs': result.ms,
          },
        }
      ).catch(() => {});

      if (verdict.isBad) {
        const outcome = await deallocateProxy(doc.key, { reason: result.error || 'probe failed' }).catch(() => null);
        if (outcome?.ok) {
          deallocated += 1;
          reassigned += outcome.reassigned || 0;
        }
        bad.push({
          key: doc.key,
          host: doc.host,
          port: doc.port,
          username: doc.username,
          country: doc.country,
          error: result.error || 'probe failed',
          failStreak: verdict.failStreak,
        });
      }
    }

    invalidateProxyPool();
    return { checked: docs.length, ok, failed, deallocated, reassigned, bad, threshold };
  } finally {
    healthCheckRunning = false;
  }
}

// Permanently delete every proxy flagged bad. Any accounts still bound to them
// are detached and re-homed first.
export async function flushBadProxies() {
  const bad = await Proxy.find({ 'health.status': 'bad' }).lean();
  if (!bad.length) return { flushed: 0, pausedAccounts: 0, reassigned: 0 };

  let pausedAccounts = 0;
  for (const proxy of bad) {
    pausedAccounts += await detachBoundAccounts(proxy.key);
  }
  const result = await Proxy.deleteMany({ 'health.status': 'bad' });

  invalidateProxyPool();
  const reassigned = pausedAccounts ? await reassignUnboundAccounts() : 0;
  return { flushed: result.deletedCount || 0, pausedAccounts, reassigned };
}

export async function listProxies() {
  const [docs, usage] = await Promise.all([Proxy.find({}).sort({ country: 1, createdAt: 1 }).lean(), usageByProxyKey()]);
  const perProxy = config.proxySeller.accountsPerProxy;
  return docs.map((doc) => {
    const health = doc.health || {};
    const status = health.status || 'unknown';
    return {
      key: doc.key,
      host: doc.host,
      port: doc.port,
      username: doc.username,
      country: doc.country,
      source: doc.source,
      active: doc.active,
      bad: status === 'bad',
      health: {
        status,
        failStreak: health.failStreak || 0,
        lastCheckedAt: health.lastCheckedAt || null,
        lastOkAt: health.lastOkAt || null,
        lastError: health.lastError || null,
        lastLatencyMs: health.lastLatencyMs ?? null,
        exitIp: health.exitIp || null,
        badSince: health.badSince || null,
      },
      assigned: usage[doc.key] || 0,
      capacity: perProxy,
      createdAt: doc.createdAt,
    };
  });
}

export async function proxyPoolSummary() {
  const pool = await loadProxyPool();
  const usage = await usageByProxyKey();
  const perProxy = config.proxySeller.accountsPerProxy;
  const capacity = pool.proxies.length * perProxy;
  const used = pool.proxies.reduce((sum, proxy) => sum + (usage[proxy.key] || 0), 0);
  const badCount = await Proxy.countDocuments({ 'health.status': 'bad' }).catch(() => 0);

  const unboundAccounts = await Account.countDocuments({
    status: { $ne: 'banned' },
    'health.restrictionType': { $ne: 'permanent' },
    $or: [
      { status: 'paused' },
      { 'proxy.bound': { $ne: true } },
      { 'proxy.proxyKey': null },
    ],
  });
  const remaining = Math.max(0, capacity - used);
  const proxiesNeeded = Math.ceil(Math.max(0, unboundAccounts - remaining) / perProxy);

  return {
    source: pool.source,
    count: pool.proxies.length,
    capacity,
    used,
    remaining,
    badCount,
    accountsPerProxy: perProxy,
    unboundAccounts,
    proxiesNeeded,
    error: pool.error,
    entries: pool.proxies.map((proxy) => ({
      key: proxy.key,
      country: proxy.country,
      assigned: usage[proxy.key] || 0,
      capacity: perProxy,
    })),
  };
}
