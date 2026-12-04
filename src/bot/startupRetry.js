const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_NETWORK',
  'ERR_SOCKET_CLOSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const PERMANENT_NETWORK_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_INVALID_URL',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function errorChain(error) {
  const chain = [];
  const seen = new Set();
  const pending = [error];
  while (pending.length && chain.length < 12) {
    const current = pending.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    chain.push(current);
    seen.add(current);
    if (current.cause) pending.push(current.cause);
    if (Array.isArray(current.errors)) pending.push(...current.errors);
  }
  return chain;
}

export function getBotStartupHttpStatus(error) {
  for (const item of errorChain(error)) {
    const value = item.response?.error_code ?? item.statusCode ?? item.status;
    const status = Number(value);
    if (Number.isInteger(status) && status >= 100 && status <= 599) return status;
  }
  return null;
}

export function getBotStartupErrorReason(error) {
  const status = getBotStartupHttpStatus(error);
  if (status !== null) return `HTTP ${status}`;
  for (const item of errorChain(error)) {
    const code = item.code || item.errno;
    if (code) return String(code);
  }
  return error?.name || 'UnknownError';
}

export function isRetryableBotStartupError(error) {
  const status = getBotStartupHttpStatus(error);
  if (status !== null) return status === 408 || status === 425 || status === 429 || status >= 500;

  const chain = errorChain(error);
  if (chain.some((item) => PERMANENT_NETWORK_CODES.has(
    String(item.code || item.errno || '').toUpperCase()
  ))) return false;

  for (const item of chain) {
    const code = String(item.code || item.errno || '').toUpperCase();
    if (item.name === 'FetchError' || item.name === 'AbortError' || item.type === 'system') return true;
    if (TRANSIENT_NETWORK_CODES.has(code)) return true;
    if (item.message === 'Unable to connect. Is the computer able to access the url?') return true;
  }
  return false;
}

export function getBotStartupRetryDelay(attempt, error, random = Math.random) {
  const retryAfter = Number(
    error?.parameters?.retry_after ??
    error?.response?.parameters?.retry_after
  );
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.ceil(retryAfter * 1_000);
  }

  const retryIndex = Math.max(0, Math.floor(Number(attempt) || 1) - 1);
  const baseDelay = Math.min(60_000, 1_000 * (2 ** Math.min(retryIndex, 6)));
  const jitter = 0.8 + Math.min(1, Math.max(0, Number(random()) || 0)) * 0.4;
  return Math.min(60_000, Math.round(baseDelay * jitter));
}

export function launchBotWithRetry({
  launch,
  onRetry,
  onPermanentFailure,
  isStopped = () => false,
  schedule = (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    timer.unref?.();
    return timer;
  },
  cancel = clearTimeout,
}) {
  let stopped = false;
  let attempt = 0;
  let timer = null;

  const run = async () => {
    if (stopped || isStopped()) return;
    attempt += 1;
    try {
      await launch(attempt);
    } catch (error) {
      if (stopped || isStopped()) return;
      if (!isRetryableBotStartupError(error)) {
        onPermanentFailure(error, attempt);
        return;
      }
      const delayMs = getBotStartupRetryDelay(attempt, error);
      onRetry(error, { attempt, delayMs });
      timer = schedule(() => {
        timer = null;
        void run();
      }, delayMs);
    }
  };

  void run();
  return () => {
    stopped = true;
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  };
}
