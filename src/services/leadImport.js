import { getVariantRequiredFields, normalizeVariant } from './outreachTemplates.js';

const HEADER_MAP = {
  platform: 'platform',
  namehandle: 'channelName',
  name: 'legacyHandle',
  handle: 'legacyHandle',
  audience: 'audience',
  language: 'language',
  country: 'country',
  profilechannellink: 'link',
  profilelink: 'link',
  channellink: 'link',
  link: 'link',
  channelid: 'channelId',
  startpagelink: 'startPageLink',
  openingmessagevariant: 'variant',
  variant: 'variant',
  telegramdmlink: 'dmLink',
  niche: 'niche',
  subcategory: 'niche',
  subcategorywhattheysell: 'niche',
  channelname: 'channelName',
  notes: 'notes',
};

function splitCsvLine(line) {
  const cells = [];
  let current = '';
  let quoted = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }

  cells.push(current.trim());
  return cells;
}

export function parseLeadCsv(text) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim());
  if (!lines.length) return [];

  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = splitCsvLine(line);
    const counts = new Map();
    const row = {};

    headers.forEach((header, index) => {
      const count = (counts.get(header) || 0) + 1;
      counts.set(header, count);
      const key = count === 1 ? header : `${header} (${count})`;
      row[key] = cells[index] || '';
    });

    return row;
  });
}

export function extractTelegramUsername(value) {
  const raw = String(value || '').normalize('NFKC').replace(/[\p{Cf}\u1160\u3164]/gu, '').trim();
  if (!raw) return null;

  let candidate = raw;
  const urlMatch = raw.match(/^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me)\/([^/?#]+)/i);
  if (urlMatch) candidate = urlMatch[1];
  else candidate = raw.replace(/^@/, '').split(/[/?#]/, 1)[0];

  candidate = candidate.replace(/[\p{Cf}\u1160\u3164]/gu, '').replace(/^@/, '').trim();
  if (!candidate || candidate.startsWith('+') || /^(joinchat|c|s)$/i.test(candidate)) return null;
  return candidate.toLowerCase();
}

export function normalizeLeadRow(row) {
  const values = {};
  let rawVariant = '';

  for (const [header, rawValue] of Object.entries(row || {})) {
    const key = String(header).toLowerCase().replace(/[^a-z0-9]/g, '');
    let mapped = HEADER_MAP[key];
    if (!mapped && /^telegramdmlink\d+$/.test(key)) mapped = 'dmLink';
    if (!mapped && /^profilechannellink\d+$/.test(key)) mapped = 'link';
    if (!mapped) continue;

    const value = String(rawValue || '').trim();
    if (!value) continue;

    if (mapped === 'variant') {
      rawVariant = value;
      values.variant = value;
    } else if (mapped === 'niche') {
      if (key === 'niche' || !values.niche) values.niche = value;
    } else if (mapped === 'dmLink') {
      if (!values.dmLink) values.dmLink = value;
    } else if (mapped === 'link') {
      if (!values.link) values.link = value;
    } else if (mapped === 'channelName') {
      if (!values.channelName) values.channelName = value;
    } else {
      values[mapped] = value;
    }
  }

  const contactSource = values.dmLink;
  const handle = extractTelegramUsername(contactSource);
  const channelName = values.channelName || values.legacyHandle || null;
  const channelId = values.channelId || null;
  const audience = values.audience
    ? Number(String(values.audience).replace(/[^0-9]/g, '')) || null
    : null;
  const variant = normalizeVariant(values.variant);

  if (!handle) return null;
  const templateData = {
    channelName: String(channelName || '').trim(),
    niche: String(values.niche || '').trim(),
  };
  const missingTemplateFields = getVariantRequiredFields(variant)
    .some((field) => !templateData[field]);
  if (missingTemplateFields) return null;

  return {
    platform: values.platform || null,
    identifier: handle,
    type: handle && /^\d+$/.test(handle) ? 'id' : 'username',
    handle,
    channelName,
    audience,
    language: values.language || 'English',
    country: values.country || null,
    link: values.link || null,
    channelId,
    startPageLink: values.startPageLink || null,
    niche: templateData.niche || null,
    notes: values.notes || null,
    variant,
    status: 'new',
    sequenceStep: 0,
    suppressFollowUps: false,
    manualScheduleOnly: false,
    _variantUnrecognized: Boolean(rawVariant && !variant),
  };
}
