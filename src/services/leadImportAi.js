// AI-assisted lead import — a FALLBACK for files whose columns don't match the
// expected headers (typos, unexpected row names, odd delimiters) even though the
// underlying data is valid. We ask Claude to reshape the document into the
// importer's canonical columns, then stream the result through the exact same
// normalizer as a well-formed CSV.
//
// The model is only ever asked to RETURN DATA, never to produce executable code,
// so no generated parser is run against the upload.

import { callClaude } from './claudeService.js';

const API_KEY = process.env.CLAUDE_API_KEY;
const CHUNK_CHARS = 12000;
const MAX_CHUNKS = 40;
const MAX_OUTPUT_TOKENS = 4096;

// Canonical column labels the importer already understands (see HEADER_MAP in
// leadImport.js). The model must emit these exact names so its output flows
// through normalizeLeadRow untouched.
const FIELD_SPEC = [
  ['Telegram DM link', "the prospect's Telegram username or t.me link — the contact account (REQUIRED)"],
  ['Name / handle', 'the channel or brand name used in the opening message (REQUIRED)'],
  ['Niche', 'what they sell / their sub-category (REQUIRED for some message variants)'],
  ['Audience', 'audience size, digits only'],
  ['Language', 'language of the audience, e.g. English'],
  ['Country', 'country name or 2-letter code'],
  ['Profile / channel link', 'profile or channel URL'],
  ['Channel ID', 'numeric Telegram channel id if present'],
  ['Start page link', 'start-page URL if present'],
  ['Opening message variant', 'one of A-H or I-1..I-3 if stated'],
  ['Platform', 'platform if stated'],
  ['Notes', 'free-text notes'],
];

const SYSTEM_PROMPT = `You convert messy lead spreadsheets into a strict JSON format for an outreach importer.

Rules:
- The document may use unexpected column names, typos, or unusual headers. Infer what each column actually contains from the values, not just the header text.
- Output ONE JSON object per lead row.
- Each object MUST use exactly these keys (omit a key when there is no value):
${FIELD_SPEC.map(([label, hint]) => `  - "${label}": ${hint}`).join('\n')}
- "Telegram DM link" is mandatory: use the Telegram username (e.g. @name or name) or a t.me link. Never invent one — if a row has no Telegram handle, skip that row.
- "Name / handle" and "Niche" are needed for the opening message. Copy them verbatim from the source; do not paraphrase or translate.
- Never fabricate, pad, translate, or infer data that is not present. Copy values character-for-character.
- Preserve the original order of rows.
- Respond with ONLY a JSON array (no prose, no markdown fences, no explanations). If there are no usable rows, respond with [].`;

// Split a document into chunks of whole lines that stay under `maxChars`.
// A single over-long line is hard-sliced so nothing is dropped.
export function chunkDocument(text, maxChars = CHUNK_CHARS) {
  const lines = String(text || '').split(/\r?\n/);
  const chunks = [];
  let current = '';
  for (const line of lines) {
    const pieces = line.length > maxChars
      ? line.match(new RegExp(`.{1,${maxChars}}`, 'g')) || [line]
      : [line];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 1 > maxChars) {
        chunks.push(current);
        current = '';
      }
      current = current ? `${current}\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// Pull a JSON array of row objects out of the model's reply. Tolerates markdown
// fences or surrounding prose by locating the first '[' … last ']'.
export function parseAiLeadRows(raw) {
  if (!raw) return [];
  let text = String(raw).trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end === -1 || end < start) return [];
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.leads) ? parsed.leads : [];
  return list
    .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
    .map((entry) => {
      const row = {};
      for (const [key, value] of Object.entries(entry)) {
        const clean = value === null || value === undefined ? '' : String(value).trim();
        if (clean) row[key] = clean;
      }
      return row;
    })
    .filter((row) => Object.keys(row).length);
}

// True when the standard parse produced rows but none of them were usable —
// the signature of unrecognized columns rather than genuinely empty data.
export function needsAiFallback(result) {
  if (!result) return false;
  return !result.inserted && !result.duplicates && (result.skipped || 0) > 0;
}

export function isAiImportAvailable() {
  return Boolean(API_KEY);
}

// Ask Claude to reshape a document into canonical lead rows, chunking large
// uploads. Returns an array of row objects, or null if the model never replied
// (unconfigured / request failure).
export async function extractLeadsWithAi(text) {
  if (!API_KEY) return null;
  const chunks = chunkDocument(text).slice(0, MAX_CHUNKS);
  const rows = [];
  let replied = false;
  for (const chunk of chunks) {
    const reply = await callClaude(SYSTEM_PROMPT, chunk, { maxTokens: MAX_OUTPUT_TOKENS, temperature: 0 });
    if (reply === null) continue;
    replied = true;
    rows.push(...parseAiLeadRows(reply));
  }
  return replied ? rows : null;
}
