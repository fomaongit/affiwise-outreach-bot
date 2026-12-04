// Claude (Anthropic) integration:
// 1. Translate outreach messages to the lead's language when non-English.
// 2. Detect stop/unsubscribe requests in replies.

const API_KEY = process.env.CLAUDE_API_KEY;
// Org/user-scoped keys (sk-ant-usr-…) must declare which workspace to bill.
// Workspace-scoped keys ignore this. Set CLAUDE_WORKSPACE_ID to satisfy the former.
const WORKSPACE_ID = process.env.CLAUDE_WORKSPACE_ID;
const MODEL = process.env.CLAUDE_MODEL || 'claude-haiku-5-5';
const API_URL = 'https://api.anthropic.com/v1/messages';

function isEnglish(language) {
  if (!language) return true;
  const lang = String(language).trim().toLowerCase();
  return lang === '' || lang.startsWith('en') || lang === 'english';
}

async function callClaude(system, user, { maxTokens = 400, temperature = null } = {}) {
  if (!API_KEY) return null;
  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'anthropic-version': '2023-06-01',
        ...(WORKSPACE_ID ? { 'anthropic-workspace-id': WORKSPACE_ID } : {}),
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: maxTokens,
        ...(temperature !== null ? { temperature } : {}),
        system,
        messages: [{ role: 'user', content: user }],
      }),
    });
    if (!response.ok) {
      const text = await response.text();
      console.error(`[CLAUDE] HTTP ${response.status}: ${text.slice(0, 300)}`);
      return null;
    }
    const data = await response.json();
    const block = data.content?.find?.((b) => b.type === 'text');
    return block?.text?.trim() || null;
  } catch (error) {
    console.error('[CLAUDE] request failed:', error.message);
    return null;
  }
}

// Translate a message to the target language. Returns the translated text, or
// the original if English or translation fails.
export async function translateMessage(text, targetLanguage) {
  if (!text || isEnglish(targetLanguage)) return text;
  const system = `You are a literal translation engine. Translate the user's message from English into ${targetLanguage}.
Absolute rules:
- Produce a faithful, word-for-word translation. Never paraphrase, reword, summarise, embellish, soften, or interpret.
- Preserve every sentence in the same order and with the same meaning. Add nothing and omit nothing.
- Preserve ALL line breaks, blank lines, punctuation, and emoji exactly as in the source.
- Never translate, transliterate, or alter proper nouns, brand names, usernames, @handles or URLs (e.g. James, Affiwise, Tobias, TopFollow & Follower plus, @affiwise) — copy them character-for-character.
- Do not add any greeting, closing, quotation marks, labels, notes, or explanation.
- Output ONLY the translated message text — nothing else.`;
  const translated = await callClaude(system, text, { maxTokens: 600, temperature: 0 });
  return translated || text;
}

// Classify a lead's reply using AI only (no keyword/regex matching).
// Returns { verdict: 'positive' | 'neutral' | 'stop' | null }.
//   positive — shows interest (asks about the offer, pricing, a call, says yes)
//   stop     — declines, asks to stop/unsubscribe, hostile, do-not-contact
//   neutral  — ambiguous, greeting, auto-reply, off-topic
//   null     — AI unavailable or unparseable; caller should NOT act on it.
export async function classifyReply(replyText) {
  const text = String(replyText || '').trim();
  if (!text) return { verdict: null, reason: 'empty' };

  const system = `You are a sales-ops classifier for a B2B outreach campaign.
Classify the prospect's reply into exactly one label:
- STOP: they decline, say no, ask to stop / unsubscribe / be removed from contact, or are hostile.
- POSITIVE: they show interest — asking about the offer, pricing, details, a call, saying yes, or engaging constructively.
- NEUTRAL: anything else (ambiguous, a greeting with no intent, an auto-reply, or off-topic).
Judge intent from meaning, never from keywords alone. Respond with exactly one word: STOP, POSITIVE, or NEUTRAL.`;

  const result = await callClaude(system, `Reply: """${text}"""`, { maxTokens: 16 });
  const word = String(result || '').trim().toUpperCase();
  if (word.includes('STOP')) return { verdict: 'stop', raw: result };
  if (word.includes('POSITIVE')) return { verdict: 'positive', raw: result };
  if (word.includes('NEUTRAL')) return { verdict: 'neutral', raw: result };
  return { verdict: null, reason: 'unparseable', raw: result };
}

// Detect whether a reply is a stop/unsubscribe request (AI-classified).
export async function isStopRequest(replyText) {
  const { verdict } = await classifyReply(replyText);
  return verdict === 'stop';
}
