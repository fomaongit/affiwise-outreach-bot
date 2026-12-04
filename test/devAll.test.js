import { describe, expect, test } from 'bun:test';
import { waitForBackend } from '../scripts/dev-all.js';

describe('dev:all backend readiness', () => {
  test('starts Vite once the backend responds, including during database startup', async () => {
    const status = await waitForBackend({
      url: 'http://127.0.0.1:3100/api/health',
      child: { exitCode: null },
      fetchImpl: async () => ({ status: 503 }),
      sleepImpl: async () => {},
    });
    expect(status).toBe(503);
  });

  test('retries connection failures until the backend responds', async () => {
    let attempts = 0;
    const status = await waitForBackend({
      url: 'http://127.0.0.1:3100/api/health',
      child: { exitCode: null },
      fetchImpl: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error('connection refused');
        return { status: 200 };
      },
      sleepImpl: async () => {},
    });
    expect(status).toBe(200);
    expect(attempts).toBe(3);
  });

  test('fails promptly if the backend exits before listening', async () => {
    await expect(waitForBackend({
      url: 'http://127.0.0.1:3100/api/health',
      child: { exitCode: 1 },
      fetchImpl: async () => {
        throw new Error('should not fetch');
      },
    })).rejects.toThrow('Backend exited with code 1');
  });

  test('times out when the backend never becomes reachable', async () => {
    let clock = 0;
    await expect(waitForBackend({
      url: 'http://127.0.0.1:3100/api/health',
      child: { exitCode: null },
      timeoutMs: 1,
      pollMs: 1,
      fetchImpl: async () => {
        throw new Error('connection refused');
      },
      sleepImpl: async (duration) => {
        clock += duration;
      },
      now: () => clock,
    })).rejects.toThrow('did not become reachable');
  });
});
