import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export function countryCodeFromPhoneNumber(value) {
  const input = String(value || '').trim();
  if (!input) return null;

  let international = input;
  if (international.startsWith('00')) {
    international = `+${international.slice(2)}`;
  } else if (!international.startsWith('+') && /^\d+$/.test(international)) {
    international = `+${international}`;
  }

  try {
    return parsePhoneNumberFromString(international)?.country || null;
  } catch {
    return null;
  }
}

export function groupPhoneNumbersByCountry(numbers) {
  const counts = new Map();
  for (const number of numbers) {
    const countryCode = countryCodeFromPhoneNumber(number) || 'unknown';
    counts.set(countryCode, (counts.get(countryCode) || 0) + 1);
  }

  return [...counts.entries()]
    .map(([countryCode, count]) => ({
      countryCode: countryCode === 'unknown' ? null : countryCode,
      count,
    }))
    .sort((left, right) => right.count - left.count);
}
