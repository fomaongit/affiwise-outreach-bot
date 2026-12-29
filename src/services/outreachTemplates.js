// Outreach message templates.
// Sender is "James" from Affiwise.
// Each lead is assigned one variant, chosen from its "Opening message variant".
// Placeholders in the copy:
//   [Channel Name] -> ctx.channelName (the lead's Name / handle)
//   [niche]        -> ctx.niche (the lead's Niche)

export const VARIANTS = {
  A: {
    label: 'Additional revenue stream',
    text: (ctx) =>
      `Hey there, James here from Affiwise.

I came across your channel ${ctx.channelName}.

We’re a financial affiliate network and we partner with community owners in the ${ctx.niche} niche to help you earn additional revenue streams from your existing audience.

Would you be open to exploring a partnership?`,
  },
  B: {
    label: 'Commission hook',
    text: (ctx) =>
      `Hey there, James here from Affiwise.

We’re a financial affiliate network and we pay community owners up to $500 commission per qualified referral when they promote our partnered trading platforms.

I came across your channel ${ctx.channelName} and feel that you could be a strong fit.

Would you be open to exploring a partnership?`,
  },
  C: {
    label: 'Monetisation question',
    text: (ctx) =>
      `Hey there, James from Affiwise here with a quick question.

Are you currently monetising ${ctx.channelName} through financial partnerships, or is that something you'd be open to exploring?

We pay community owners up to $500 commission per qualified referral you send to our partnered trading platforms.`,
  },
  D: {
    label: 'Audience benefit',
    text: (ctx) =>
      `Hey there, James from Affiwise.

We’re a financial affiliate network and we are partnering with ${ctx.niche} communities to offer eligible members a 60-day trading system trial, alongside a commission model for community owners.

We pay community owners up to $500 per qualified referral.

Would you be interested in discussing it?`,
  },
  E: {
    label: 'Curiosity-led partnership',
    text: (ctx) =>
      `Hey there, James from Affiwise.

I came across ${ctx.channelName} and thought there could be a good fit for a commercial partnership.

We pay community owners up to $500 commission per qualified referral when they promote our partnered trading platforms.

Are you open to exploring a partnership?`,
  },
  F: {
    label: 'Ultra-short',
    text: (ctx) =>
      `Hey there, are you open to paid partnerships for ${ctx.channelName}?

James here from Affiwise, a financial affiliate network.`,
  },
  G: {
    label: 'Existing audience leverage',
    text: (ctx) =>
      `Hey there, James from Affiwise here.

We work with ${ctx.niche} community owners looking for additional revenue alongside their existing business.

I thought ${ctx.channelName} could be a good fit for our financial affiliate programme.

Would you be open to a conversation?`,
  },
  H: {
    label: 'Broker monetisation discovery',
    text: (ctx) =>
      `Hey there, have you ever explored monetising ${ctx.channelName} through broker referral partnerships?

I'm James from Affiwise and would be interested in discussing whether there's a fit for your audience.`,
  },
  'I-1': {
    label: 'Existing trader funnels: higher CPA',
    text: () =>
      `Hey there, James from Affiwise.

We’re a financial affiliate network and we have offers that pay up to $1,000 per qualified trader you refer to our partnered trading platforms.

I was wondering if you'd be interested in discussing a potential partnership?`,
  },
  'I-2': {
    label: 'Existing trader funnels: twice-monthly pay',
    text: (ctx) =>
      `Hey there, James from Affiwise.

We’re a financial affiliate network and we have offers that pay audience owners weekly and up to $1,000 commission per referral.

I came across your channel ${ctx.channelName} and thought there may be a good opportunity to work together.

Are you open to exploring a partnership?`,
  },
  'I-3': {
    label: 'Existing trader funnels: retention platform',
    text: () =>
      `Hey, James here from Affiwise, we’re a forex IB network.

We're partnering with audience owners in the trading space to offer their communities access to fully automated trading systems.

Here's an example of one of our automated trading systems you can offer to your clients: https://www.myfxbook.com/members/almfx/imperemont/12370626

If you're interested in exploring a partnership, please message us on @affiwise and we can talk more!`,
  },
};

export const VARIANT_KEYS = Object.keys(VARIANTS);

const VARIANT_REQUIRED_FIELDS = {
  A: ['channelName', 'niche'],
  B: ['channelName'],
  C: ['channelName'],
  D: ['niche'],
  E: ['channelName'],
  F: ['channelName'],
  G: ['channelName', 'niche'],
  H: ['channelName'],
  'I-1': [],
  'I-2': ['channelName'],
  'I-3': [],
};

export function normalizeVariant(value) {
  const normalized = String(value || '').trim().toUpperCase().replace(/[–—]/g, '-');
  if (VARIANTS[normalized]) return normalized;
  const prefix = normalized.match(/^(I-[1-3]|[A-H])(?=$|[\s:-])/);
  return prefix && VARIANTS[prefix[1]] ? prefix[1] : null;
}

export function getVariantRequiredFields(variant) {
  const key = normalizeVariant(variant);
  if (key) return [...VARIANT_REQUIRED_FIELDS[key]];
  return ['channelName', 'niche'];
}

export function getVariantText(variant, ctx) {
  const key = normalizeVariant(variant);
  if (!key) throw new Error('A valid outreach variant is required.');
  const missing = getVariantRequiredFields(key)
    .filter((field) => !String(ctx?.[field] || '').trim());
  if (missing.length) throw new Error(`Missing template fields: ${missing.join(', ')}.`);
  return VARIANTS[key].text(ctx || {});
}

export function assignVariant(seed) {
  const normalized = normalizeVariant(seed);
  if (normalized) return normalized;
  const idx = Math.floor(Math.random() * VARIANT_KEYS.length);
  return VARIANT_KEYS[idx];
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

// Fill [field] / {field} placeholders in a template from the lead document.
// Placeholder matching is pure token replacement (not NLP), so it does not
// classify intent. Intent classification is AI-only (Claude).
const PLACEHOLDER_RE = /\[([a-zA-Z_][\w]*)\]|\{([a-zA-Z_][\w]*)\}/g;

export function fillTemplate(text, lead) {
  if (!text || !lead) return text;
  return String(text).replace(PLACEHOLDER_RE, (match, bracketKey, braceKey) => {
    const key = bracketKey || braceKey;
    const value = lookupLeadField(lead, key);
    return value != null && String(value).trim() !== '' ? String(value) : match;
  });
}

function lookupLeadField(lead, key) {
  const lower = String(key).toLowerCase();
  for (const [k, v] of Object.entries(lead)) {
    if (k.toLowerCase() === lower && v != null) return v;
  }
  if (lower === 'name') return leadName(lead);
  return null;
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
