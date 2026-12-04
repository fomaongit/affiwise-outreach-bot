import { describe, expect, it } from 'bun:test';
import { extractLoginCode } from '../src/services/codeRetrieval.js';

describe('Telegram login code extraction', () => {
  it('extracts only a code explicitly labeled as a Telegram login code', () => {
    expect(extractLoginCode('Login code: 12345. Do not give this code to anyone.')).toBe('12345');
    expect(extractLoginCode('Login code: 123456')).toBe('123456');
  });

  it('does not treat unrelated numbers as login codes', () => {
    expect(extractLoginCode('Your phone number is +15551234567')).toBeNull();
    expect(extractLoginCode('Use 12345 to verify your account')).toBeNull();
    expect(extractLoginCode('Login code: 1234')).toBeNull();
  });
});
