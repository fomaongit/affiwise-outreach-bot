import { countryFlag, countryName } from './countries.js';

export function countryLabel(countryCode) {
  const code = String(countryCode || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) {
    return { name: 'Unknown', flagUrl: '' };
  }
  return { name: countryName(code), flagUrl: countryFlag(code) };
}
