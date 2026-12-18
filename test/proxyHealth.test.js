import { describe, expect, test } from 'bun:test';
import { classifyProxyProbe } from '../src/services/proxyHealthRules.js';

const ok = { ok: true };
const fail = { ok: false, error: 'connect timeout' };

describe('classifyProxyProbe', () => {
  test('a successful probe resets the streak and marks the proxy good', () => {
    const verdict = classifyProxyProbe({ status: 'bad', failStreak: 4 }, ok, 2);
    expect(verdict).toEqual({ status: 'good', failStreak: 0, isBad: false });
  });

  test('a single failure below the threshold does not condemn the proxy', () => {
    const verdict = classifyProxyProbe({ status: 'good', failStreak: 0 }, fail, 2);
    expect(verdict.status).toBe('good');
    expect(verdict.failStreak).toBe(1);
    expect(verdict.isBad).toBe(false);
  });

  test('consecutive failures at the threshold declare the proxy bad', () => {
    const verdict = classifyProxyProbe({ status: 'good', failStreak: 1 }, fail, 2);
    expect(verdict.status).toBe('bad');
    expect(verdict.failStreak).toBe(2);
    expect(verdict.isBad).toBe(true);
  });

  test('threshold of 1 flags a proxy bad on the first failure', () => {
    const verdict = classifyProxyProbe({ status: 'unknown', failStreak: 0 }, fail, 1);
    expect(verdict.status).toBe('bad');
    expect(verdict.isBad).toBe(true);
  });

  test('an unknown prior state stays unknown when a failure is not fatal yet', () => {
    const verdict = classifyProxyProbe({}, fail, 3);
    expect(verdict.status).toBe('unknown');
    expect(verdict.failStreak).toBe(1);
    expect(verdict.isBad).toBe(false);
  });
});
