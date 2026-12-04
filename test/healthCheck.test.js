import { describe, expect, it } from 'bun:test';
import {
  classifyAuthenticationError,
  extractSpamBotReply,
  parseSpamBotReply,
} from '../src/services/healthCheck.js';

describe('SpamBot restriction parsing', () => {
  it('recognizes the explicit no-limits response', () => {
    expect(parseSpamBotReply('Good news, no limits are currently applied to your account. You’re free as a bird!').state).toBe('good');
    expect(parseSpamBotReply('Good news, no limits are currently applied to your account. You are free as a bird!').state).toBe('limited_temp');
  });

  it('recognizes the exact permanent restriction response as a ban', () => {
    const reply = `Hello Dexhale OG!

I’m very sorry that you had to contact me. Unfortunately, some actions can trigger a harsh response from our anti-spam systems. If you think your account was limited by mistake, you can submit a complaint to our moderators.

While the account is limited, you will not be able to send messages to people who do not have your number in their phone contacts or add them to groups and channels. Of course, when people contact you first, you can always reply to them.`;
    expect(parseSpamBotReply(reply).state).toBe('banned');
    expect(parseSpamBotReply(reply.replace('Dexhale OG', 'James')).state).toBe('banned');
    expect(parseSpamBotReply(reply.replaceAll('\n', '\r\n')).state).toBe('banned');
    expect(parseSpamBotReply(reply.replace('I’m very sorry', "I'm very sorry")).state).toBe('limited_temp');
    expect(parseSpamBotReply(`${reply}!`).state).toBe('limited_temp');
    expect(parseSpamBotReply('This restriction is permanent and cannot be lifted.').state).toBe('limited_temp');
  });

  it('treats every other non-empty reply as a temporary restriction', () => {
    expect(parseSpamBotReply('Your account is limited until 15 Jan 2030, 17:30 UTC.').state).toBe('limited_temp');
    expect(parseSpamBotReply('Please contact support.').state).toBe('limited_temp');
    expect(parseSpamBotReply('').state).toBe('unknown');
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
