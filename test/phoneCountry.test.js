import { describe, expect, test } from 'bun:test';
import { countryCodeFromPhoneNumber, groupPhoneNumbersByCountry } from '../src/services/phoneCountry.js';

describe('phone-number country analytics', () => {
  test('uses the number calling code instead of account purchase metadata', () => {
    expect(countryCodeFromPhoneNumber('+918293683165')).toBe('IN');
    expect(countryCodeFromPhoneNumber('+442083661177')).toBe('GB');
  });

  test('supports international 00 prefixes and returns null for unparseable values', () => {
    expect(countryCodeFromPhoneNumber('00918929683165')).toBe('IN');
    expect(countryCodeFromPhoneNumber('not-a-number')).toBeNull();
  });

  test('groups by parsed ISO country code and counts unknown numbers', () => {
    expect(groupPhoneNumbersByCountry([
      '+918293683165',
      '+918609058438',
      '+14155552671',
      'invalid',
    ])).toEqual([
      { countryCode: 'IN', count: 2 },
      { countryCode: 'US', count: 1 },
      { countryCode: null, count: 1 },
    ]);
  });
});
