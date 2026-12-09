import { describe, expect, it } from 'bun:test';
import {
  classifyAuthenticationError,
  extractSpamBotReply,
  parseRestrictionDate,
  parseSpamBotReply,
} from '../src/services/healthCheck.js';

describe('SpamBot restriction parsing', () => {
  it('recognizes the no-limits response regardless of apostrophe or wording', () => {
    expect(parseSpamBotReply('Good news, no limits are currently applied to your account. You’re free as a bird!').state).toBe('good');
    expect(parseSpamBotReply('Good news, no limits are currently applied to your account. You are free as a bird!').state).toBe('good');
  });

  it('recognizes the permanent "very sorry" restriction as a ban', () => {
    const reply = `Hello Dexhale OG!

I’m very sorry that you had to contact me. Unfortunately, some actions can trigger a harsh response from our anti-spam systems. If you think your account was limited by mistake, you can submit a complaint to our moderators.

While the account is limited, you will not be able to send messages to people who do not have your number in their phone contacts or add them to groups and channels. Of course, when people contact you first, you can always reply to them.`;
    expect(parseSpamBotReply(reply).state).toBe('banned');
    expect(parseSpamBotReply(reply.replace('Dexhale OG', 'James')).state).toBe('banned');
    expect(parseSpamBotReply(reply.replaceAll('\n', '\r\n')).state).toBe('banned');
    expect(parseSpamBotReply(reply.replace('I’m very sorry', "I'm very sorry")).state).toBe('banned');
    expect(parseSpamBotReply(`${reply}!`).state).toBe('banned');
  });

  it('recognizes the Terms-of-Service block notice as a ban', () => {
    expect(parseSpamBotReply('Your account was blocked for violations of the Telegram Terms of Service based on user reports confirmed by our moderators.').state).toBe('banned');
  });

  it('treats every other non-empty reply as a temporary restriction', () => {
    expect(parseSpamBotReply('This restriction is permanent and cannot be lifted.').state).toBe('limited_temp');
    expect(parseSpamBotReply('Please contact support.').state).toBe('limited_temp');
    expect(parseSpamBotReply('').state).toBe('unknown');
  });

  it('captures the automatic release date of a temporary restriction', () => {
    const reply = `Dear Sam,

I’m afraid some Telegram users found your messages annoying and forwarded them to our team of moderators for inspection. The moderators have confirmed the report and your account is now limited until 25 Nov 2026, 17:36 UTC.

Your account will be automatically released on 25 Nov 2026, 17:36 UTC.`;
    const parsed = parseSpamBotReply(reply);
    expect(parsed.state).toBe('limited_temp');
    expect(parsed.until?.toISOString()).toBe('2026-11-25T17:36:00.000Z');
    expect(parseSpamBotReply('Your account is limited until 15 Jan 2030, 17:30 UTC.').until?.toISOString()).toBe('2030-01-15T17:30:00.000Z');
  });

  it('parses restriction dates independently', () => {
    expect(parseRestrictionDate('no date here')).toBeNull();
    expect(parseRestrictionDate('limited until 1 Mar 2027 09:05 UTC')?.toISOString()).toBe('2027-03-01T09:05:00.000Z');
  });

  it('only uses messages sent by SpamBot, never the account own /start message', () => {
    expect(extractSpamBotReply([
      { senderId: '12345', message: '/start' },
      { senderId: '178220800', message: 'Good news, no limits are currently applied to your account. You’re free as a bird!' },
    ])).toBe('Good news, no limits are currently applied to your account. You’re free as a bird!');
    expect(extractSpamBotReply([
      { id: 10, senderId: '178220800', message: 'stale reply' },
      { id: 12, senderId: '12345', message: '/start' },
      { id: 13, senderId: '178220800', message: 'new reply' },
    ], 10)).toBe('new reply');
    expect(extractSpamBotReply([
      { id: 10, senderId: '178220800', message: 'stale reply' },
    ], 10)).toBe('');
    expect(extractSpamBotReply([{ senderId: '12345', message: '/start' }])).toBe('');
  });
});

describe('Telegram authentication error classification', () => {
  it('classifies deactivated accounts as banned', () => {
    expect(classifyAuthenticationError({ errorMessage: 'USER_DEACTIVATED' })).toBe('banned');
  });

  it('treats revoked sessions as re-login errors, not bans', () => {
    expect(classifyAuthenticationError({ errorMessage: 'AUTH_KEY_UNREGISTERED' })).toBe('needs_relogin');
    expect(classifyAuthenticationError({ message: 'SESSION_REVOKED' })).toBe('needs_relogin');
  });

  it('does not classify unrelated Telegram errors as revoked sessions', () => {
    expect(classifyAuthenticationError({ message: 'FLOOD_WAIT_30' })).toBeNull();
    expect(classifyAuthenticationError({ message: 'NETWORK_TIMEOUT' })).toBeNull();
  });
});
