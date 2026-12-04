import { describe, expect, test } from 'bun:test';
import {
  leadDmUsernames,
  chatMatchesLeadDm,
  isIgnoredTelegramService,
  buildUsernameChatIndex,
  findLeadChatroom,
} from '../src/services/leadIdentity.js';

const lead = {
  type: 'username',
  handle: 'james29676',
  identifier: 'james29676',
  link: 'https://t.me/some_channel',
  channelId: '178220800',
  telegramUserId: '777000',
};

describe('lead DM usernames', () => {
  test('uses the Telegram DM handle, not the channel link or numeric ids', () => {
    expect([...leadDmUsernames(lead)]).toEqual(['james29676']);
  });

  test('accepts a t.me DM link stored as the handle', () => {
    expect([...leadDmUsernames({ handle: 'https://t.me/ContactBot' })]).toEqual(['contactbot']);
  });
});

describe('service-account exclusion', () => {
  test('ignores SpamBot and Telegram login/service chats', () => {
    expect(isIgnoredTelegramService({ username: 'SpamBot', id: 178220800 })).toBe(true);
    expect(isIgnoredTelegramService({ username: null, id: 777000 })).toBe(true);
    expect(isIgnoredTelegramService({ username: 'james29676', id: 111 })).toBe(false);
  });
});

describe('chatMatchesLeadDm', () => {
  test('requires the dialog username to match the lead DM handle', () => {
    expect(chatMatchesLeadDm({ username: 'james29676', id: 99, className: 'User' }, lead)).toBe(true);
    expect(chatMatchesLeadDm({ username: 'some_channel', id: 99, className: 'User' }, lead)).toBe(false);
    expect(chatMatchesLeadDm({ username: 'spambot', id: 178220800 }, lead)).toBe(false);
    expect(chatMatchesLeadDm({ username: null, id: 777000 }, lead)).toBe(false);
  });

  test('rejects channels even when the username matches the DM handle', () => {
    expect(chatMatchesLeadDm({ username: 'james29676', id: 99, className: 'Channel', broadcast: true }, lead)).toBe(false);
  });
});

describe('findLeadChatroom', () => {
  test('does not bind a lead to SpamBot or Telegram even when channelId / telegramUserId collide', () => {
    const index = buildUsernameChatIndex([
      { isUser: true, entity: { username: 'SpamBot', id: 178220800 } },
      { isUser: true, entity: { username: null, id: 777000 } },
      { isUser: true, entity: { username: 'james29676', id: 42 } },
    ]);
    const chatroom = findLeadChatroom(index, lead);
    expect(chatroom.entity.username).toBe('james29676');
  });

  test('returns null when no dialog username matches the DM handle', () => {
    const index = buildUsernameChatIndex([
      { isUser: true, entity: { username: 'random_user', id: 1 } },
    ]);
    expect(findLeadChatroom(index, lead)).toBeNull();
  });
});
