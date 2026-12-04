const BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
const GET_CACHE_TTL_MS = 60_000;
const MAX_GET_CACHE_ENTRIES = 100;
const getCache = new Map();
const inFlightGets = new Map();
let cacheGeneration = 0;

const FRIENDLY_ERRORS = {
  0: 'The dashboard service is temporarily unreachable. It will retry automatically.',
  400: 'Please check your input and try again.',
  401: 'Your session has expired. Please refresh the page.',
  403: "You don't have permission to do that.",
  404: "We couldn't find what you're looking for.",
  409: 'That action could not be completed — please try again.',
  429: 'You are doing that too often. Please wait a moment.',
  500: 'Something went wrong on our end. Please try again.',
  502: 'We are having trouble reaching our services. Please try again.',
  503: 'Our services are temporarily unavailable. Please try again.',
  504: 'Our services took too long to respond. Please try again.',
};

function friendlyMessage(status, data) {
  // Only surface a server-provided message for non-server-error statuses,
  // and never show raw technical codes or internal stack traces.
  if (status < 500 && data?.message && typeof data.message === 'string') {
    return data.message;
  }
  return FRIENDLY_ERRORS[status] || 'Something went wrong. Please try again.';
}

// Retry transient failures (network errors, 502/503/504) with backoff
// so the app handles the brief startup window gracefully.
const MAX_RETRIES = 3;
function isRetryable(status) {
  return status === 0 || status === 502 || status === 503 || status === 504;
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(path, options = {}) {
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let response;
    let status = 0;
    try {
      response = await fetch(`${BASE}/api${path}`, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
      });
      status = response.status;
    } catch {
      status = 0;
    }

    if (response && response.ok) {
      const text = await response.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { error: 'bad_response', raw: text };
      }
      return data;
    }

    // Transient failure — retry with backoff before giving up.
    if (isRetryable(status) && attempt < MAX_RETRIES) {
      await sleep(400 * Math.pow(2, attempt));
      continue;
    }

    let data = null;
    if (response) {
      const text = await response.text();
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = { error: 'bad_response', raw: text };
      }
    }
    const error = new Error(friendlyMessage(status, data));
    error.status = status;
    error.data = data;
    throw error;
  }
  // Unreachable, but keep TypeScript/linters happy.
  const error = new Error(friendlyMessage(0, null));
  error.status = 0;
  error.data = null;
  throw error;
}

function invalidateGetCache() {
  cacheGeneration += 1;
  getCache.clear();
  inFlightGets.clear();
}

function get(path, { force = false } = {}) {
  const cached = getCache.get(path);
  if (!force && cached && Date.now() - cached.cachedAt < GET_CACHE_TTL_MS) {
    return Promise.resolve(cached.data);
  }

  const inFlight = inFlightGets.get(path);
  if (inFlight) return inFlight;

  const generation = cacheGeneration;
  const requestPromise = request(path)
    .then((data) => {
      if (generation === cacheGeneration) {
        getCache.delete(path);
        getCache.set(path, { data, cachedAt: Date.now() });
        if (getCache.size > MAX_GET_CACHE_ENTRIES) {
          getCache.delete(getCache.keys().next().value);
        }
      }
      return data;
    })
    .finally(() => {
      if (inFlightGets.get(path) === requestPromise) inFlightGets.delete(path);
    });
  inFlightGets.set(path, requestPromise);
  return requestPromise;
}

async function mutate(path, options) {
  const data = await request(path, options);
  invalidateGetCache();
  return data;
}

export const api = {
  get,
  getCached: (path) => getCache.get(path)?.data,
  post: (path, body) => mutate(path, { method: 'POST', body: JSON.stringify(body || {}) }),
  put: (path, body) => mutate(path, { method: 'PUT', body: JSON.stringify(body || {}) }),
  delete: (path, body) => mutate(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined }),
};

// Build an absolute URL for asset/media paths returned by the API.
export function resolveApiUrl(path) {
  if (!path) return null;
  return `${BASE}${path}`;
}
