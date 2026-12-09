import { describe, expect, test } from 'bun:test';
import { countIncomingAfterLastReply } from '../src/services/replyUnread.js';

function msg(conversationId, direction, telegramMessageId) {
  return { conversationId, direction, telegramMessageId };
}

describe('countIncomingAfterLastReply', () => {
  test('never replied -> counts every incoming message', () => {
    const counts = countIncomingAfterLastReply([
      msg('c1', 'incoming', 1),
      msg('c1', 'incoming', 2),
      msg('c1', 'incoming', 3),
    ]);
    expect(counts.get('c1')).toBe(3);
  });

  test('counts only the messages sent after our latest reply', () => {
    const counts = countIncomingAfterLastReply([
      msg('c1', 'incoming', 1),
      msg('c1', 'outgoing', 2),
      msg('c1', 'incoming', 3),
      msg('c1', 'incoming', 4),
    ]);
    expect(counts.get('c1')).toBe(2);
  });

  test('our message is the latest -> no count at all', () => {
    const counts = countIncomingAfterLastReply([
      msg('c1', 'incoming', 1),
      msg('c1', 'incoming', 2),
      msg('c1', 'outgoing', 3),
    ]);
    expect(counts.has('c1')).toBe(false);
  });

  test('uses the newest outgoing message across several replies', () => {
    const counts = countIncomingAfterLastReply([
      msg('c1', 'outgoing', 1),
      msg('c1', 'incoming', 2),
      msg('c1', 'outgoing', 5),
      msg('c1', 'incoming', 6),
    ]);
    expect(counts.get('c1')).toBe(1);
  });

  test('handles conversations independently and ignores input order', () => {
    const counts = countIncomingAfterLastReply([
      msg('c2', 'incoming', 9),
      msg('c1', 'outgoing', 2),
      msg('c2', 'outgoing', 10),
      msg('c1', 'incoming', 3),
    ]);
    expect(counts.get('c1')).toBe(1);
    expect(counts.has('c2')).toBe(false);
  });

  test('empty input -> empty map', () => {
    expect(countIncomingAfterLastReply([]).size).toBe(0);
  });
});
