import dotenv from 'dotenv';

dotenv.config();

function parseList(value) {
  return String(value || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function publicOrigin(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

export const config = {
  botToken: process.env.BOT_TOKEN || '',
  apiId: parseInt(process.env.API_ID || '0', 10),
  apiHash: process.env.API_HASH || '',
  mongoUri: process.env.MONGODB_URI || '',
  adminIds: parseList(process.env.ADMIN_IDS),
  adminUsernames: parseList(process.env.ADMIN_USERNAMES).map((u) => u.replace(/^@/, '').toLowerCase()),
  port: Number(process.env.PORT || 3100),
  // On Render, RENDER_EXTERNAL_URL is the public HTTPS origin of this same service.
  // The Express server also serves web/dist, so the mini app URL is that origin.
  webAppUrl: publicOrigin(process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL || ''),
  miniAppOrigin: publicOrigin(
    process.env.MINIAPP_ORIGIN ||
      process.env.WEBAPP_URL ||
      process.env.RENDER_EXTERNAL_URL ||
      'http://localhost:5173'
  ),
  providers: {
    maxtg: {
      label: 'MaxTG',
      baseUrl: process.env.MAXTG_BASE_URL || 'https://www.max-tg.com/sub/api/',
      apiKey: process.env.MAXTG_API_KEY || '',
    },
    elitetg: {
      label: 'EliteTG',
      baseUrl: process.env.ELITETG_BASE_URL || 'https://elite-tg-api.com/sub/api/',
      apiKey: process.env.ELITETG_API_KEY || '',
    },
  },
  proxySeller: {
    apiKey: process.env.PROXY_SELLER_API_KEY || '',
    type: process.env.PROXY_SELLER_TYPE || 'isp',
    proto: process.env.PROXY_SELLER_PROTO || 'socks5',
    file: process.env.PROXIES_FILE || 'proxies.txt',
    accountsPerProxy: Math.max(1, Number(process.env.PROXY_ACCOUNTS_PER_PROXY || 3)),
    // Dead-proxy detection: consecutive failed probes before a proxy is
    // de-allocated, how long a single probe may take, how many proxies to probe
    // at once, and how often the automatic sweep runs.
    badFailStreak: Math.max(1, Number(process.env.PROXY_BAD_FAIL_STREAK || 2)),
    probeTimeoutMs: Math.max(3000, Number(process.env.PROXY_PROBE_TIMEOUT_MS || 15000)),
    probeConcurrency: Math.max(1, Number(process.env.PROXY_PROBE_CONCURRENCY || 8)),
    checkIntervalMs: Math.max(60_000, Number(process.env.PROXY_CHECK_INTERVAL_MS || 6 * 60 * 60 * 1000)),
  },
  outreachDefaults: {
    defaultDailyLimit: Number(process.env.DEFAULT_DAILY_LIMIT || 3),
    riskThresholdAbove: Number(process.env.RISK_THRESHOLD_ABOVE || 5),
    cycleHours: Number(process.env.SCHEDULER_CYCLE_HOURS || 24),
  },
  fallbackUnitPrice: Number(process.env.FALLBACK_UNIT_PRICE || 0.4),
  extensionToken: process.env.EXTENSION_TOKEN || '',
};

export const PROVIDER_IDS = ['maxtg', 'elitetg'];

export function requireEnv() {
  const missing = [];
  if (!config.botToken) missing.push('BOT_TOKEN');
  if (!config.apiId) missing.push('API_ID');
  if (!config.apiHash) missing.push('API_HASH');
  if (!config.mongoUri) missing.push('MONGODB_URI');
  if (missing.length) {
    throw new Error(`Missing required env vars: ${missing.join(', ')}`);
  }
}

export function envProviderKeys() {
  return {
    maxtg: config.providers.maxtg.apiKey || null,
    elitetg: config.providers.elitetg.apiKey || null,
  };
}
