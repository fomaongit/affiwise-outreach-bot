import { describe, expect, test } from 'bun:test';
import { parseCountryEntries, findCountryEntry } from '../src/providers/index.js';
import { affinityScore, suggestCountries, profileFor } from '../src/services/countryAffinity.js';
import { parseProxyLine } from '../src/services/proxyService.js';
import {
  VARIANT_KEYS,
  DEFAULT_VARIANTS,
  assignVariant,
  deriveRequiredFields,
  getVariantKeys,
  getVariantRequiredFields,
  getVariantText,
  normalizeVariant,
  setVariantRegistry,
} from '../src/services/outreachTemplates.js';
import { sanitizeVariantKey } from '../src/services/variantService.js';
import { normalizeLeadRow, parseLeadCsv } from '../src/services/leadImport.js';

describe('provider country parsing', () => {
  const payload = {
    countries: { 1: { US: 0.5, GB: 0.7, DE: 0.6 } },
    cuantity: { 1: { US: 240, GB: 0, DE: 12 } },
  };

  test('parses price and quantity maps and sorts by availability', () => {
    const entries = parseCountryEntries(payload);
    expect(entries.map((entry) => entry.countryCode)).toEqual(['US', 'DE', 'GB']);
    expect(entries.find((entry) => entry.countryCode === 'US')).toMatchObject({ price: 0.5, available: 240 });
    expect(entries.find((entry) => entry.countryCode === 'GB')).toMatchObject({ price: 0.7, available: 0 });
  });

  test('findCountryEntry matches case-insensitively and returns null when missing', () => {
    expect(findCountryEntry(payload, 'de')).toMatchObject({ countryCode: 'DE', available: 12 });
    expect(findCountryEntry(payload, 'ZZ')).toBeNull();
  });
});

describe('country affinity suggestions', () => {
  test('same country scores zero affinity', () => {
    expect(affinityScore('US', 'US')).toBe(0);
  });

  test('ranks closer profiles first when the requested country is out of stock', () => {
    const candidates = [
      { countryCode: 'ES', available: 50, price: 0.9 },
      { countryCode: 'US', available: 10, price: 0.8 },
      { countryCode: 'DE', available: 30, price: 0.85 },
    ];
    const suggestions = suggestCountries('GB', candidates, 3, 0.7);
    expect(suggestions.map((entry) => entry.countryCode)).toEqual(['US', 'DE', 'ES']);
    expect(suggestions[0].reason).toBe('closest_profile');
    expect(profileFor('US').name).toBe('United States');
  });

  test('falls back to price closeness when profiles are equally unrelated', () => {
    const candidates = [
      { countryCode: 'AA', available: 5, price: 1.0 },
      { countryCode: 'BB', available: 5, price: 5.0 },
    ];
    const suggestions = suggestCountries('ZZ', candidates, 2, 4.5);
    expect(suggestions[0].countryCode).toBe('BB');
    expect(suggestions[0].reason).toBe('price_closest');
  });

  test('never suggests the requested country itself', () => {
    const suggestions = suggestCountries('US', [{ countryCode: 'US', available: 99, price: 1 }], 5, 1);
    expect(suggestions).toEqual([]);
  });
});

describe('proxy line parsing', () => {
  test('parses host:port@username:password (proxy-seller ISP export)', () => {
    const proxy = parseProxyLine('79.127.208.74:50100@F1fUDeig_1:JfOmwnG1yt');
    expect(proxy).toMatchObject({ host: '79.127.208.74', port: 50100, username: 'F1fUDeig_1', password: 'JfOmwnG1yt' });
    expect(proxy.country).toBeNull();
  });

  test('reads a trailing #COUNTRY geo tag', () => {
    const proxy = parseProxyLine('79.127.208.74:50100@qVDbIwYv_3:cqZhueLMay #US');
    expect(proxy.country).toBe('US');
    expect(proxy.username).toBe('qVDbIwYv_3');
  });

  test('does not confuse user:pass@host:port with host:port@user:pass', () => {
    const authFirst = parseProxyLine('alice:secret@10.0.0.5:1080');
    expect(authFirst).toMatchObject({ host: '10.0.0.5', port: 1080, username: 'alice', password: 'secret' });
  });

  test('keeps same-gateway proxies distinct (credentials are part of the key)', () => {
    const a = parseProxyLine('79.127.208.74:50100@F1fUDeig_1:JfOmwnG1yt');
    const b = parseProxyLine('79.127.208.74:50100@F1fUDeig_2:JfOmwnG1yt');
    expect(a.key).not.toBe(b.key);
  });

  test('ignores comments and blank lines', () => {
    expect(parseProxyLine('# --- UK ---')).toBeNull();
    expect(parseProxyLine('   ')).toBeNull();
  });
});

describe('outreach variants', () => {
  const context = { channelName: '@sample_channel', niche: 'finance' };

  test('normalizes the three numbered I variants and includes them in automatic assignment', () => {
    expect(VARIANT_KEYS).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I-1', 'I-2', 'I-3']);
    expect(normalizeVariant('i-1')).toBe('I-1');
    expect(normalizeVariant('I–2')).toBe('I-2');
    expect(normalizeVariant('I-3 - Existing trader funnels')).toBe('I-3');
    expect(normalizeVariant('I-4')).toBeNull();
    expect(assignVariant('i-3')).toBe('I-3');
  });

  test('declares required copy fields for each variant and for automatic assignment', () => {
    expect(getVariantRequiredFields('A')).toEqual(['channelName', 'niche']);
    expect(getVariantRequiredFields('D')).toEqual(['niche']);
    expect(getVariantRequiredFields('I-1')).toEqual([]);
    expect(getVariantRequiredFields('')).toEqual(['channelName', 'niche']);
  });

  test('renders I-1 through I-3 with the channel and niche substitutions', () => {
    expect(getVariantText('I-1', context)).toContain('up to $1,000 per qualified trader');
    expect(getVariantText('I-2', context)).toContain('I came across your channel @sample_channel');
    expect(getVariantText('I-3', context)).toContain('We work with channel owners in the finance niche');
    expect(getVariantText('I-3', context)).toContain('up to $1,000 per funded trader on top, twice a month.');
  });

  test('uses the revised A-H message details', () => {
    expect(getVariantText('A', context)).toContain('James here from Affiwise.\n\nI came across your channel @sample_channel.');
    expect(getVariantText('B', context)).toContain('up to $500 commission per qualified referral');
    expect(getVariantText('D', context)).toContain('We pay community owners up to $500 per qualified referral.');
    expect(getVariantText('E', context)).toContain('when they promote our partnered trading platforms.');
  });

  test('does not render generic values when a required field is missing', () => {
    expect(() => getVariantText('A', { channelName: '@sample_channel' }))
      .toThrow('Missing template fields: niche.');
  });
});

describe('lead CSV import mapping', () => {
  test('uses the DM link for contact and preserves channel fields with duplicate headers', () => {
    const csv = [
      'Name / handle,Audience,Language,Telegram DM link,Profile / channel link,Sub-category / what they sell,Opening message variant,Niche,Telegram DM link,Profile / channel link',
      '@public_channel,12345,English,https://t.me/ContactBot,https://t.me/public_channel,Crypto,I-3,Investing,https://t.me/OtherBot,https://t.me/+invite',
    ].join('\n');
    const [source] = parseLeadCsv(csv);
    const lead = normalizeLeadRow(source);

    expect(lead.handle).toBe('contactbot');
    expect(lead.identifier).toBe('contactbot');
    expect(lead.channelName).toBe('@public_channel');
    expect(lead.link).toBe('https://t.me/public_channel');
    expect(lead.niche).toBe('Investing');
    expect(lead.variant).toBe('I-3');
    expect(lead.audience).toBe(12345);
  });

  test('removes invisible Unicode padding from Telegram DM usernames', () => {
    const lead = normalizeLeadRow({
      'Name / handle': '@public_channel',
      'Telegram DM link': 'https://t.me/VIRUSx57\u3164',
      Niche: 'crypto',
    });

    expect(lead.handle).toBe('virusx57');
    expect(lead.identifier).toBe('virusx57');
  });

  test('leaves unknown variants unset and marks them for automatic assignment', () => {
    const lead = normalizeLeadRow({
      'Name / handle': '@public_channel',
      'Telegram DM link': 'https://t.me/ContactBot',
      'Opening message variant': 'I',
      Niche: 'finance',
    });

    expect(lead.variant).toBeNull();
    expect(lead._variantUnrecognized).toBe(true);
  });

  test('does not use a channel link or channel name as the DM target', () => {
    expect(normalizeLeadRow({
      'Name / handle': '@public_channel',
      'Profile / channel link': 'https://t.me/public_channel',
      'Opening message variant': 'I-1',
    })).toBeNull();
  });

  test('does not substitute a channel link for a missing channel name', () => {
    const lead = normalizeLeadRow({
      'Telegram DM link': 'https://t.me/ContactBot',
      'Profile / channel link': 'https://t.me/public_channel',
      'Opening message variant': 'I-1',
    });

    expect(lead.channelName).toBeNull();
    expect(lead.link).toBe('https://t.me/public_channel');
  });

  test('skips rows missing fields required by their selected or automatic variant', () => {
    expect(normalizeLeadRow({
      'Telegram DM link': 'https://t.me/ContactBot',
      'Opening message variant': 'D',
      'Name / handle': '@public_channel',
    })).toBeNull();

    expect(normalizeLeadRow({
      'Telegram DM link': 'https://t.me/ContactBot',
      'Name / handle': '@public_channel',
    })).toBeNull();
  });
});

describe('variant registry and CRUD helpers', () => {
  test('derives required fields from [field] / {field} placeholders', () => {
    expect(deriveRequiredFields('Hi [channelName] in the [niche] niche')).toEqual(['channelName', 'niche']);
    expect(deriveRequiredFields('Plain copy with no tokens')).toEqual([]);
    expect(deriveRequiredFields('Hi [firstName]')).toEqual([]);
    expect(deriveRequiredFields('Hi {niche}')).toEqual(['niche']);
  });

  test('sanitises keys for creation and rejects unusable ones', () => {
    expect(sanitizeVariantKey(' j ')).toBe('J');
    expect(sanitizeVariantKey('i–4')).toBe('I-4');
    expect(sanitizeVariantKey('a')).toBe('A');
    expect(sanitizeVariantKey('')).toBeNull();
    expect(sanitizeVariantKey('has space')).toBeNull();
    expect(sanitizeVariantKey('toolongkeyvalue123456')).toBeNull();
  });

  test('resolves the live database variants pushed into the registry', () => {
    try {
      setVariantRegistry([
        { key: 'A', label: 'Alpha', text: 'Hi [channelName]' },
        { key: 'Z', label: 'Zed', text: 'No placeholders' },
      ]);
      expect(getVariantKeys()).toEqual(['A', 'Z']);
      expect(normalizeVariant('z')).toBe('Z');
      expect(normalizeVariant('B')).toBeNull();
      expect(getVariantRequiredFields('A')).toEqual(['channelName']);
      expect(getVariantRequiredFields('Z')).toEqual([]);
      expect(assignVariant('z')).toBe('Z');
      expect(getVariantText('A', { channelName: '@chan' })).toContain('Hi @chan');
    } finally {
      setVariantRegistry(DEFAULT_VARIANTS);
    }
  });
});
