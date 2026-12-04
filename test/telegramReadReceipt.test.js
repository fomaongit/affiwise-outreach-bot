import { describe, expect, test } from 'bun:test';
import { markAsRead } from '../src/helpers/telegram.js';

describe('Telegram read receipts', () => {
  test('marks the exact incoming message as read', async () => {
    const peer = { id: 'peer-1' };
    const message = { id: 42, message: 'no' };
    const calls = [];
    const client = {
      async markAsRead(...args) {
        calls.push(args);
      },
    };

    expect(await markAsRead(client, peer, message)).toBe(true);
    expect(calls).toEqual([[peer, message]]);
  });

  test('reports a failed receipt without throwing into the reply flow', async () => {
    const client = {
      async markAsRead() {
        throw new Error('read history unavailable');
      },
    };
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      expect(await markAsRead(client, { id: 'peer-1' }, { id: 42 })).toBe(false);
    } finally {
      console.warn = originalWarn;
    }
  });
});
