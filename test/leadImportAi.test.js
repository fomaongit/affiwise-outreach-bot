import { describe, expect, test } from 'bun:test';
import { chunkDocument, needsAiFallback, parseAiLeadRows } from '../src/services/leadImportAi.js';
import { normalizeLeadRow } from '../src/services/leadImport.js';

describe('needsAiFallback', () => {
  test('triggers when rows parsed but none were usable', () => {
    expect(needsAiFallback({ inserted: 0, duplicates: 0, skipped: 12 })).toBe(true);
  });

  test('does not trigger when something imported', () => {
    expect(needsAiFallback({ inserted: 3, duplicates: 0, skipped: 9 })).toBe(false);
  });

  test('does not trigger on all-duplicates', () => {
    expect(needsAiFallback({ inserted: 0, duplicates: 5, skipped: 0 })).toBe(false);
  });

  test('does not trigger when nothing was parsed at all', () => {
    expect(needsAiFallback({ inserted: 0, duplicates: 0, skipped: 0 })).toBe(false);
  });
});

describe('chunkDocument', () => {
  test('keeps every line and splits under the size cap', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `row-${i}-xxxxxxxxxx`);
    const chunks = chunkDocument(lines.join('\n'), 100);
    expect(chunks.length).toBeGreaterThan(1);
    const rejoined = chunks.join('\n').split('\n');
    expect(rejoined).toEqual(lines);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(100);
  });

  test('hard-slices a single over-long line so nothing is dropped', () => {
    const longLine = 'a'.repeat(250);
    const chunks = chunkDocument(longLine, 100);
    expect(chunks.join('').length).toBe(250);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(100);
  });
});

describe('parseAiLeadRows', () => {
  test('parses a bare JSON array', () => {
    const rows = parseAiLeadRows('[{"Telegram DM link":"@alpha","Name / handle":"Alpha"}]');
    expect(rows).toEqual([{ 'Telegram DM link': '@alpha', 'Name / handle': 'Alpha' }]);
  });

  test('tolerates markdown fences and surrounding prose', () => {
    const raw = 'Here you go:\n```json\n[{"Telegram DM link":"beta"}]\n```\nDone.';
    expect(parseAiLeadRows(raw)).toEqual([{ 'Telegram DM link': 'beta' }]);
  });

  test('drops empty rows and empty values', () => {
    const rows = parseAiLeadRows('[{"Telegram DM link":"","Niche":"  "},{"Telegram DM link":"@beta"}]');
    expect(rows).toEqual([{ 'Telegram DM link': '@beta' }]);
  });

  test('returns [] on unparseable output', () => {
    expect(parseAiLeadRows('sorry, I cannot help with that')).toEqual([]);
    expect(parseAiLeadRows(null)).toEqual([]);
  });
});

describe('AI rows flow into the canonical normalizer', () => {
  test('canonical labels produce a valid lead', () => {
    const lead = normalizeLeadRow({
      'Telegram DM link': 'https://t.me/SomeBrand',
      'Name / handle': 'Some Brand',
      Niche: 'crypto signals',
      Audience: '12,300',
      Language: 'English',
    });
    expect(lead).not.toBeNull();
    expect(lead.handle).toBe('somebrand');
    expect(lead.channelName).toBe('Some Brand');
    expect(lead.niche).toBe('crypto signals');
    expect(lead.audience).toBe(12300);
  });

  test('a row without a telegram handle is rejected', () => {
    expect(normalizeLeadRow({ 'Name / handle': 'No Handle Here' })).toBeNull();
  });
});
