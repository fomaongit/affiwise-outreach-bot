const DEVICE_POOL = [
  { deviceModel: 'Samsung Galaxy S21', systemVersion: 'Android 12', appVersion: '9.3.3', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Samsung Galaxy S22 Ultra', systemVersion: 'Android 13', appVersion: '9.6.7', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Samsung Galaxy A52', systemVersion: 'Android 11', appVersion: '9.2.1', langCode: 'en', systemLangCode: 'en-GB' },
  { deviceModel: 'Samsung Galaxy A73 5G', systemVersion: 'Android 12', appVersion: '9.4.5', langCode: 'en', systemLangCode: 'en-IN' },
  { deviceModel: 'Samsung Galaxy M32', systemVersion: 'Android 11', appVersion: '9.1.8', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Xiaomi Redmi Note 11', systemVersion: 'Android 12', appVersion: '9.3.1', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Xiaomi 12 Pro', systemVersion: 'Android 13', appVersion: '9.5.2', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Huawei P30 Pro', systemVersion: 'Android 10', appVersion: '8.9.3', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'OnePlus 10 Pro', systemVersion: 'Android 13', appVersion: '9.6.2', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'OPPO Reno 8', systemVersion: 'Android 12', appVersion: '9.4.3', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Pixel 6', systemVersion: 'Android 13', appVersion: '9.5.4', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Pixel 7 Pro', systemVersion: 'Android 13', appVersion: '9.6.5', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'iPhone 13 Pro Max', systemVersion: '15.6', appVersion: '9.3.3', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'iPhone 14 Pro', systemVersion: '16.2', appVersion: '9.6.0', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'iPhone 15', systemVersion: '17.0', appVersion: '9.7.1', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Infinix Note 12', systemVersion: 'Android 12', appVersion: '9.3.4', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Tecno Camon 19 Pro', systemVersion: 'Android 12', appVersion: '9.3.3', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Motorola Edge 30', systemVersion: 'Android 12', appVersion: '9.4.2', langCode: 'en', systemLangCode: 'en-US' },
  { deviceModel: 'Realme GT 2 Pro', systemVersion: 'Android 12', appVersion: '9.4.4', langCode: 'en', systemLangCode: 'en-IN' },
  { deviceModel: 'Asus ROG Phone 6', systemVersion: 'Android 12', appVersion: '9.4.7', langCode: 'en', systemLangCode: 'en-US' },
];

const USER_AGENT_POOL = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
];

export function randomFingerprint() {
  const base = DEVICE_POOL[Math.floor(Math.random() * DEVICE_POOL.length)];
  const userAgent = USER_AGENT_POOL[Math.floor(Math.random() * USER_AGENT_POOL.length)];
  return { ...base, userAgent };
}

const fingerprintCache = new Map();

// FNV-1a hash so a given account always maps to the same device/UA pair.
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Deterministic per account: the same accountId always yields the same
// fingerprint, across restarts, so the device identity never rotates.
export function getAccountFingerprint(accountId) {
  const key = String(accountId);
  if (!fingerprintCache.has(key)) {
    const h = hashString(key);
    const device = DEVICE_POOL[h % DEVICE_POOL.length];
    const userAgent = USER_AGENT_POOL[(h >>> 8) % USER_AGENT_POOL.length];
    fingerprintCache.set(key, { ...device, userAgent });
  }
  return fingerprintCache.get(key);
}
