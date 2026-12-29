// Outreach message templates.
// Sender is "James" from Affiwise.
// Each lead is assigned one variant, chosen from its "Opening message variant".
//
// Variants are no longer hardcoded at send time: DEFAULT_VARIANTS is the seed
// that variantService.js writes into the database on first boot. From then on
// the database is the source of truth and is loaded back into the in-memory
// registry below (see setVariantRegistry) so the synchronous import/send paths
// keep working without a database round-trip.
//
// Placeholders in the copy (fillTemplate):
//   [Channel Name] -> ctx.channelName (the lead's Name / handle)
//   [niche]        -> ctx.niche (the lead's Niche)

export const DEFAULT_VARIANTS = [
  {
    key: 'A',
    label: 'Additional revenue stream',
    text: `Hey there, James here from Affiwise.

I came across your channel [channelName].

We’re a financial affiliate network and we partner with community owners in the [niche] niche to help you earn additional revenue streams from your existing audience.

Would you be open to exploring a partnership?`,
  },
  {
    key: 'B',
    label: 'Commission hook',
    text: `Hey there, James here from Affiwise.

We’re a financial affiliate network and we pay community owners up to $500 commission per qualified referral when they promote our partnered trading platforms.

I came across your channel [channelName] and feel that you could be a strong fit.

Would you be open to exploring a partnership?`,
  },
  {
    key: 'C',
    label: 'Monetisation question',
    text: `Hey there, James from Affiwise here with a quick question.

Are you currently monetising [channelName] through financial partnerships, or is that something you'd be open to exploring?

We pay community owners up to $500 commission per qualified referral you send to our partnered trading platforms.`,
  },
  {
    key: 'D',
    label: 'Audience benefit',
    text: `Hey there, James from Affiwise.

We’re a financial affiliate network and we are partnering with [niche] communities to offer eligible members a 60-day trading system trial, alongside a commission model for community owners.

We pay community owners up to $500 per qualified referral.

Would you be interested in discussing it?`,
  },
  {
    key: 'E',
    label: 'Curiosity-led partnership',
    text: `Hey there, James from Affiwise.

I came across [channelName] and thought there could be a good fit for a commercial partnership.

We pay community owners up to $500 commission per qualified referral when they promote our partnered trading platforms.

Are you open to exploring a partnership?`,
  },
  {
    key: 'F',
    label: 'Ultra-short',
    text: `Hey there, are you open to paid partnerships for [channelName]?

James here from Affiwise, a financial affiliate network.`,
  },
  {
    key: 'G',
    label: 'Existing audience leverage',
    text: `Hey there, James from Affiwise here.

We work with [niche] community owners looking for additional revenue alongside their existing business.

I thought [channelName] could be a good fit for our financial affiliate programme.

Would you be open to a conversation?`,
  },
  {
    key: 'H',
    label: 'Broker monetisation discovery',
    text: `Hey there, have you ever explored monetising [channelName] through broker referral partnerships?

I'm James from Affiwise and would be interested in discussing whether there's a fit for your audience.`,
  },
  {
    key: 'I-1',
    label: 'Existing trader funnels: higher CPA',
    text: `Hey there, James from Affiwise.

We’re a financial affiliate network and we have offers that pay up to $1,000 per qualified trader you refer to our partnered trading platforms.

I was wondering if you'd be interested in discussing a potential partnership?`,
  },
  {
    key: 'I-2',
    label: 'Existing trader funnels: twice-monthly pay',
    text: `Hey there, James from Affiwise.

We’re a financial affiliate network and we have offers that pay audience owners weekly and up to $1,000 commission per referral.

I came across your channel [channelName] and thought there may be a good opportunity to work together.

Are you open to exploring a partnership?`,
  },
  {
    key: 'I-3',
    label: 'Existing trader funnels: retention platform',
    text: `Hey there, James from Affiwise.

We work with channel owners in the [niche] niche to help keep their traders active and depositing, using our own copy trading platform and trading systems, and we have broker partnerships in our affiliate platform that will pay up to $1,000 per funded trader on top, twice a month.

I was wondering if you'd be open to discussing a potential partnership?`,
  },
];

// Copy fields a variant can require, in the order they should be validated.
const CONTEXT_FIELDS = ['name', 'channelName', 'niche'];

// Fill [field] / {field} placeholders in a template from the lead document.
// Placeholder matching is pure token replacement (not NLP), so it does not
// classify intent. Intent classification is AI-only (Claude).
export function fillTemplate(text, source) {
  if (!text || !source) return text;
  const re = /\[([a-zA-Z_][\w]*)\]|\{([a-zA-Z_][\w]*)\}/g;
  return String(text).replace(re, (match, bracketKey, braceKey) => {
    const key = bracketKey || braceKey;
    const value = lookupSourceField(source, key);
    return value != null && String(value).trim() !== '' ? String(value) : match;
  });
}

function lookupSourceField(source, key) {
  const lower = String(key).toLowerCase();
  for (const [k, v] of Object.entries(source)) {
    if (k.toLowerCase() === lower && v != null) return v;
  }
  if (lower === 'name') return leadName(source);
  return null;
}

// A variant's required fields are the lead fields its copy references via
// placeholders. Restricting to CONTEXT_FIELDS keeps the fields a lead form /
// importer can actually supply; other placeholders are still filled at send
// time when the lead document happens to carry them.
export function deriveRequiredFields(text) {
  const re = /\[([a-zA-Z_][\w]*)\]|\{([a-zA-Z_][\w]*)\}/g;
  const seen = new Set();
  const required = [];
  for (const match of String(text || '').matchAll(re)) {
    const key = match[1] || match[2];
    if (CONTEXT_FIELDS.includes(key) && !seen.has(key)) {
      seen.add(key);
      required.push(key);
    }
  }
  return required;
}

function buildVariant(def) {
  const text = String(def?.text || '');
  return {
    key: String(def?.key || '').trim().toUpperCase(),
    label: String(def?.label || '').trim(),
    text,
    requiredFields: Array.isArray(def?.requiredFields) && def.requiredFields.length
      ? [...def.requiredFields]
      : deriveRequiredFields(text),
  };
}

// In-memory registry of the current variant set. Seeded from DEFAULT_VARIANTS so
// the module is usable before the database is up (tests, first boot), then
// replaced by the database contents via setVariantRegistry.
const registry = new Map();

function loadRegistry(defs) {
  registry.clear();
  for (const def of defs || []) {
    const entry = buildVariant(def);
    if (entry.key) registry.set(entry.key, entry);
  }
}

loadRegistry(DEFAULT_VARIANTS);

// The default variant keys, in declared order. Kept for reference/back-compat;
// runtime code should prefer getVariantKeys() so database variants are included.
export const VARIANT_KEYS = DEFAULT_VARIANTS.map((def) => def.key);

export function getVariantKeys() {
  return [...registry.keys()];
}

export function setVariantRegistry(defs) {
  if (!Array.isArray(defs)) return;
  loadRegistry(defs);
}

export function getVariantLabel(variant) {
  const key = normalizeVariant(variant);
  return key ? registry.get(key).label : '';
}

export function normalizeVariant(value) {
  const normalized = String(value || '').trim().toUpperCase().replace(/[–—]/g, '-');
  if (!normalized) return null;
  if (registry.has(normalized)) return normalized;
  // Tolerate a key followed by a description, e.g. "I-3 - Existing trader funnels".
  const prefix = normalized.match(/^([A-Z0-9][A-Z0-9-]*?)(?=$|[\s:.])/);
  return prefix && registry.has(prefix[1]) ? prefix[1] : null;
}

export function getVariantRequiredFields(variant) {
  const key = normalizeVariant(variant);
  if (key) return [...registry.get(key).requiredFields];
  return ['channelName', 'niche'];
}

export function getVariantText(variant, ctx = {}) {
  const key = normalizeVariant(variant);
  if (!key) throw new Error('A valid outreach variant is required.');
  const entry = registry.get(key);
  const missing = entry.requiredFields.filter((field) => !String(ctx?.[field] ?? '').trim());
  if (missing.length) throw new Error(`Missing template fields: ${missing.join(', ')}.`);
  return fillTemplate(entry.text, ctx || {});
}

export function assignVariant(seed) {
  const normalized = normalizeVariant(seed);
  if (normalized) return normalized;
  const pool = registry.size ? [...registry.keys()] : [...VARIANT_KEYS];
  return pool[Math.floor(Math.random() * pool.length)];
}

// Message 2: handover after any reply.
export function handoverMessage(ctx) {
  return `Brilliant, thanks.
Tobias, our founder, looks after our partners personally and can walk you through how it works and what would suit your audience. Tap below to message him directly👇🏻

@affiwise`;
}

// --- Follow-ups (sent when there is no reply) ----------------------------
// Follow-up 1: 3 days after message 1.
// Follow-up 2: 4 days after follow-up 1.
// After follow-up 2, the lead is marked `no_response` and we stop reaching out.
export function followUp1Message(ctx) {
  return `Just bumping this in case it got buried. No pressure either way.`;
}

export function followUp2Message(ctx) {
  return `Last one from me. If it's not for you, no problem at all. If you're curious, just reply and I'll introduce you to Tobias, our founder.`;
}

export const FOLLOWUP_DELAYS = {
  // Follow-up 1 is sent this long after message 1 (sentAt).
  afterMessage1Ms: 3 * 24 * 60 * 60 * 1000,
  // Follow-up 2 is sent this long after follow-up 1 (followup1SentAt).
  afterFollowUp1Ms: 4 * 24 * 60 * 60 * 1000,
};

// Build a name for the lead from whatever is available on the lead document.
// The user will soon provide a richer lead document; keep this greedy so any
// reasonable `name`/`firstName`/`fullName` field works.
export function leadName(lead) {
  const raw =
    lead?.name ||
    lead?.firstName ||
    lead?.fullName ||
    lead?.channelName ||
    lead?.handle ||
    lead?.identifier;
  return String(raw || 'there').trim() || 'there';
}

// "Chat with Tobias" opens a chat with @affiwise.
// Telegram URL buttons cannot pre-fill text in a user-to-user chat, so we open the
// chat directly. The handover message itself instructs the prospect.
export const HANDOVER_BUTTON = {
  label: 'Chat with Tobias',
  url: 'https://t.me/affiwise',
};

export const HANDOVER_PREFILL =
  'Hey Tobias, your team reached out to me about an Affiwise partnership. I\'d like to hear more.';
