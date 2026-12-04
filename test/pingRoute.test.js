import { describe, expect, it } from 'bun:test';
import { createServer } from '../src/server/index.js';

describe('ping route', () => {
  it('returns hello world without requiring database readiness', async () => {
    const app = createServer();
    let server;
    await new Promise((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', resolve);
      server.once('error', reject);
    });

    try {
      const { port } = server.address();
      const response = await fetch(`http://127.0.0.1:${port}/ping`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('hello world');
    } finally {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
