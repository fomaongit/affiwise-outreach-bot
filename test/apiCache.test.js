import { afterEach, describe, expect, it } from 'bun:test';
import { api } from '../web/src/api.js';

const originalFetch = globalThis.fetch;

describe('API GET cache', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('reuses fresh GET results and clears them after a successful write', async () => {
    let requestCount = 0;
    globalThis.fetch = async () => new Response(
      JSON.stringify({ request: ++requestCount }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );

    const path = `/__cache_test/${crypto.randomUUID()}`;
    const first = await api.get(path);
    const cached = await api.get(path);

    expect(cached).toEqual(first);
    expect(api.getCached(path)).toEqual(first);
    expect(requestCount).toBe(1);

    await api.post('/__cache_test/write', {});
    const refreshed = await api.get(path);

    expect(refreshed.request).toBe(3);
    expect(requestCount).toBe(3);
  });
});
