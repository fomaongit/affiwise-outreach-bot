import { describe, expect, test } from 'bun:test';
import {
  getBotStartupErrorReason,
  getBotStartupHttpStatus,
  getBotStartupRetryDelay,
  isRetryableBotStartupError,
  launchBotWithRetry,
} from '../src/bot/startupRetry.js';

describe('bot startup retry policy', () => {
  test('retries common network failures and wrapped causes', () => {
    expect(isRetryableBotStartupError({ name: 'FetchError' })).toBe(true);
    expect(isRetryableBotStartupError({
      name: 'TypeError',
      cause: { code: 'ECONNREFUSED' },
    })).toBe(true);
    expect(isRetryableBotStartupError({
      name: 'AggregateError',
      errors: [{ code: 'ECONNREFUSED' }],
    })).toBe(true);
    expect(isRetryableBotStartupError({
      message: 'Unable to connect. Is the computer able to access the url?',
    })).toBe(true);
  });

  test('retries rate limits and server errors but fails fast on permanent API errors', () => {
    expect(isRetryableBotStartupError({ response: { error_code: 429 } })).toBe(true);
    expect(isRetryableBotStartupError({ response: { error_code: 503 } })).toBe(true);
    expect(isRetryableBotStartupError({ response: { error_code: 401 } })).toBe(false);
    expect(isRetryableBotStartupError({ response: { error_code: 409 } })).toBe(false);
    expect(isRetryableBotStartupError({ response: { error_code: 400 } })).toBe(false);
    expect(isRetryableBotStartupError({
      name: 'FetchError',
      cause: { code: 'CERT_HAS_EXPIRED' },
    })).toBe(false);
  });

  test('reports HTTP status and safe error reason', () => {
    const error = { response: { error_code: 409 } };
    expect(getBotStartupHttpStatus(error)).toBe(409);
    expect(getBotStartupErrorReason(error)).toBe('HTTP 409');
    expect(getBotStartupErrorReason({ cause: { code: 'ECONNRESET' } })).toBe('ECONNRESET');
  });

  test('backs off with jitter and honors Telegram retry_after', () => {
    expect(getBotStartupRetryDelay(1, null, () => 0.5)).toBe(1_000);
    expect(getBotStartupRetryDelay(2, null, () => 0.5)).toBe(2_000);
    expect(getBotStartupRetryDelay(20, null, () => 0.5)).toBe(60_000);
    expect(getBotStartupRetryDelay(1, { parameters: { retry_after: 7 } })).toBe(7_000);
  });

  test('retries a transient launch failure and stops after the next launch succeeds', async () => {
    let calls = 0;
    let scheduled;
    let resolveRetry;
    let resolveSuccess;
    const retryScheduled = new Promise((resolve) => { resolveRetry = resolve; });
    const launchSucceeded = new Promise((resolve) => { resolveSuccess = resolve; });

    const stop = launchBotWithRetry({
      launch: async () => {
        calls += 1;
        if (calls === 1) throw { code: 'ECONNRESET' };
        resolveSuccess();
      },
      onRetry: (_error, details) => resolveRetry(details),
      onPermanentFailure: () => {},
      schedule: (callback, delayMs) => {
        scheduled = { callback, delayMs };
        return scheduled;
      },
      cancel: () => {},
    });

    const retry = await retryScheduled;
    expect(calls).toBe(1);
    expect(retry.attempt).toBe(1);
    expect(scheduled.delayMs).toBeGreaterThanOrEqual(800);
    expect(scheduled.delayMs).toBeLessThanOrEqual(1_200);
    scheduled.callback();
    await launchSucceeded;
    expect(calls).toBe(2);
    stop();
  });

  test('stops retrying after a permanent startup failure', async () => {
    let resolveFailure;
    const permanentFailure = new Promise((resolve) => { resolveFailure = resolve; });
    const stop = launchBotWithRetry({
      launch: async () => { throw { response: { error_code: 401 } }; },
      onRetry: () => {},
      onPermanentFailure: (_error, attempt) => resolveFailure(attempt),
      schedule: () => { throw new Error('Permanent failures must not be scheduled'); },
    });

    expect(await permanentFailure).toBe(1);
    stop();
  });
});
