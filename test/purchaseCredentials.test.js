import { describe, expect, it } from 'bun:test';
import { getProviderPassword, persistProviderPassword } from '../src/services/purchaseCredentials.js';

describe('provider 2FA credential persistence', () => {
  it('extracts and stores a password returned by the shared provider getCode contract', async () => {
    let saves = 0;
    const purchase = {
      telegram: { password: null },
      async save() {
        saves += 1;
      },
    };
    const payload = { result: { code: '12345', password: 'two factor secret' } };
    const password = getProviderPassword(payload);

    await persistProviderPassword(purchase, password);

    expect(purchase.telegram.password).toBe('two factor secret');
    expect(saves).toBe(1);
  });

  it('accepts an unwrapped provider response', () => {
    expect(getProviderPassword({ code: '12345', password: 'two factor secret' })).toBe('two factor secret');
  });

  it('keeps the existing password when a provider omits it', async () => {
    let saves = 0;
    const purchase = {
      telegram: { password: 'existing secret' },
      async save() {
        saves += 1;
      },
    };

    expect(getProviderPassword({ result: { code: '12345' } })).toBeNull();
    await persistProviderPassword(purchase, null);

    expect(purchase.telegram.password).toBe('existing secret');
    expect(saves).toBe(0);
  });
});
