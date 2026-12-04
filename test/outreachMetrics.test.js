import { describe, expect, test } from 'bun:test';
import {
  firstDmSentFilter,
  sentTodayFilter,
  repliesSoFarFilter,
  repliesTodayFilter,
  positiveRepliesSoFarFilter,
  positiveRepliesTodayFilter,
  negativeRepliesSoFarFilter,
  negativeRepliesTodayFilter,
  ignoredSoFarFilter,
  excludeHistoricalMasterLeads,
  utcDayRange,
} from '../src/services/outreachMetrics.js';

function matches(doc, filter) {
  return evalFilter(doc, filter);
}

function evalFilter(doc, filter) {
  if (filter == null || typeof filter !== 'object') return true;
  if (Array.isArray(filter.$or) && !filter.$or.some((part) => evalFilter(doc, part))) return false;
  if (Array.isArray(filter.$and) && !filter.$and.every((part) => evalFilter(doc, part))) return false;
  for (const [key, spec] of Object.entries(filter)) {
    if (key === '$or' || key === '$and') continue;
    if (!matchField(doc[key], spec)) return false;
  }
  return true;
}

function matchField(value, spec) {
  if (spec && typeof spec === 'object' && !Array.isArray(spec) && !(spec instanceof Date)) {
    if ('$ne' in spec) {
      const expected = spec.$ne;
      if (expected == null) return value != null;
      return value !== expected;
    }
    if ('$nin' in spec) return !spec.$nin.includes(value);
    if ('$gte' in spec || '$lt' in spec) {
      if (value == null) return false;
      const t = new Date(value).getTime();
      if ('$gte' in spec && t < new Date(spec.$gte).getTime()) return false;
      if ('$lt' in spec && t >= new Date(spec.$lt).getTime()) return false;
      return true;
    }
  }
  if (spec === null) return value == null;
  return value === spec;
}

const now = new Date('2026-12-03T15:00:00.000Z');
const { start, end } = utcDayRange(now);
const today = new Date('2026-12-03T08:00:00.000Z');
const yesterday = new Date('2026-12-02T08:00:00.000Z');

describe('utc day range', () => {
  test('is midnight-to-midnight UTC', () => {
    expect(start.toISOString()).toBe('2026-12-03T00:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-04T00:00:00.000Z');
  });
});

describe('sent so far / sent today (first DM only)', () => {
  const soFar = firstDmSentFilter();
  const todayFilter = sentTodayFilter(now);

  test('counts a lead after the initial DM', () => {
    expect(matches({ sentAt: yesterday, sequenceStep: 1 }, soFar)).toBe(true);
  });

  test('does not count unsent leads', () => {
    expect(matches({ sentAt: null, sequenceStep: 0 }, soFar)).toBe(false);
  });

  test('still counts after follow-ups or handover because sentAt stays set', () => {
    expect(matches({ sentAt: yesterday, followup1SentAt: now, followup2SentAt: now, sequenceStep: 3 }, soFar)).toBe(true);
    expect(matches({ sentAt: yesterday, status: 'handed_over', sequenceStep: 2 }, soFar)).toBe(true);
  });

  test('sent today only counts first DMs stamped today', () => {
    expect(matches({ sentAt: today }, todayFilter)).toBe(true);
    expect(matches({ sentAt: yesterday }, todayFilter)).toBe(false);
    expect(matches({ sentAt: null }, todayFilter)).toBe(false);
  });

  test('excludes Master Scheduler sends', () => {
    expect(matches({ sentAt: today, scheduleType: 'master' }, soFar)).toBe(false);
    expect(matches({ sentAt: today, scheduleType: 'automatic' }, soFar)).toBe(true);
    expect(matches({ sentAt: today, scheduleType: 'master' }, todayFilter)).toBe(false);
  });
});

describe('replies so far / replies today', () => {
  const soFar = repliesSoFarFilter();
  const todayFilter = repliesTodayFilter(now);

  test('counts every inbound reply', () => {
    expect(matches({ replyReceivedAt: now, replyClass: 'positive' }, soFar)).toBe(true);
    expect(matches({ replyReceivedAt: now, replyClass: 'stop' }, soFar)).toBe(true);
    expect(matches({ replyReceivedAt: now, replyClass: null }, soFar)).toBe(true);
  });

  test('does not count leads we messaged who have not written back', () => {
    expect(matches({ sentAt: now, replyReceivedAt: null, followup1SentAt: now }, soFar)).toBe(false);
  });

  test('replies today is scoped to the UTC day', () => {
    expect(matches({ replyReceivedAt: today }, todayFilter)).toBe(true);
    expect(matches({ replyReceivedAt: yesterday }, todayFilter)).toBe(false);
  });

  test('excludes Master Scheduler replies', () => {
    expect(matches({ replyReceivedAt: now, scheduleType: 'master' }, soFar)).toBe(false);
    expect(matches({ replyReceivedAt: now, scheduleType: 'master' }, todayFilter)).toBe(false);
  });
});

describe('positive replies (explicit Claude positive)', () => {
  const soFar = positiveRepliesSoFarFilter();
  const todayFilter = positiveRepliesTodayFilter(now);

  test('counts Claude-positive replies', () => {
    expect(matches({ replyReceivedAt: now, replyClass: 'positive', positiveReply: true }, soFar)).toBe(true);
  });

  test('counts a handover-failed positive (replyClass positive, flag not persisted)', () => {
    expect(matches({ replyReceivedAt: now, replyClass: 'positive', positiveReply: false }, soFar)).toBe(true);
  });

  test('excludes stop, greeting, and unclassified replies', () => {
    expect(matches({ replyReceivedAt: now, replyClass: 'stop', positiveReply: false }, soFar)).toBe(false);
    expect(matches({ replyReceivedAt: now, replyClass: 'neutral', positiveReply: false }, soFar)).toBe(false);
    expect(matches({ replyReceivedAt: now, replyClass: null, positiveReply: false }, soFar)).toBe(false);
  });

  test('is scoped to today', () => {
    expect(matches({ replyReceivedAt: today, replyClass: 'positive' }, todayFilter)).toBe(true);
    expect(matches({ replyReceivedAt: yesterday, replyClass: 'positive' }, todayFilter)).toBe(false);
  });

  test('excludes Master Scheduler replies from both sentiment buckets', () => {
    expect(matches(
      { replyReceivedAt: now, scheduleType: 'master', replyClass: 'positive', positiveReply: true },
      soFar
    )).toBe(false);
    expect(matches(
      { replyReceivedAt: now, scheduleType: 'master', replyClass: 'stop', positiveReply: false },
      todayFilter
    )).toBe(false);
  });
});

describe('negative replies (anything not explicitly positive)', () => {
  const soFar = negativeRepliesSoFarFilter();
  const todayFilter = negativeRepliesTodayFilter(now);

  test('counts stop, greeting, and unclassified replies', () => {
    expect(matches({ replyReceivedAt: now, replyClass: 'stop', positiveReply: false }, soFar)).toBe(true);
    expect(matches({ replyReceivedAt: now, replyClass: 'neutral', positiveReply: false }, soFar)).toBe(true);
    expect(matches({ replyReceivedAt: now, replyClass: null, positiveReply: false }, soFar)).toBe(true);
  });

  test('excludes explicit positive replies', () => {
    expect(matches({ replyReceivedAt: now, replyClass: 'positive', positiveReply: true }, soFar)).toBe(false);
    expect(matches({ replyReceivedAt: now, replyClass: 'positive', positiveReply: false }, soFar)).toBe(false);
  });

  test('never counts a non-reply', () => {
    expect(matches({ replyReceivedAt: null, replyClass: null }, soFar)).toBe(false);
  });

  test('positive + negative partition every reply', () => {
    const reply = { replyReceivedAt: now, replyClass: 'neutral', positiveReply: false };
    const pos = matches(reply, positiveRepliesSoFarFilter());
    const neg = matches(reply, soFar);
    expect(pos || neg).toBe(true);
    expect(pos && neg).toBe(false);
  });

  test('is scoped to today', () => {
    expect(matches({ replyReceivedAt: today, replyClass: 'stop' }, todayFilter)).toBe(true);
    expect(matches({ replyReceivedAt: yesterday, replyClass: 'stop' }, todayFilter)).toBe(false);
  });
});

describe('ignored so far', () => {
  const filter = ignoredSoFarFilter();

  test('counts a lead closed as ignored with no reply', () => {
    expect(matches({ ignoredAt: now, followup2SentAt: now, status: 'no_response', replyReceivedAt: null }, filter)).toBe(true);
  });

  test('counts a lead who blocked us before the cadence finished', () => {
    expect(matches({ ignoredAt: now, followup1SentAt: now, followup2SentAt: null, status: 'no_response', replyReceivedAt: null }, filter)).toBe(true);
  });

  test('counts legacy no_response with follow-up 2 sent but no ignoredAt', () => {
    expect(matches({ ignoredAt: null, status: 'no_response', followup2SentAt: now, replyReceivedAt: null }, filter)).toBe(true);
  });

  test('does not count someone who later replied', () => {
    expect(matches({ ignoredAt: now, replyReceivedAt: now }, filter)).toBe(false);
  });

  test('a first DM with no follow-up and no reply is not ignored', () => {
    expect(matches({ sentAt: now, ignoredAt: null, followup2SentAt: null, status: 'sent', replyReceivedAt: null }, filter)).toBe(false);
  });

  test('excludes Master Scheduler leads from ignored', () => {
    expect(matches({
      scheduleType: 'master',
      ignoredAt: now,
      status: 'no_response',
      replyReceivedAt: null,
    }, filter)).toBe(false);
  });
});

describe('historical Master Scheduler analytics exclusion', () => {
  test('excludes leads linked to already-sent Master Scheduler jobs', () => {
    const filter = excludeHistoricalMasterLeads(firstDmSentFilter(), ['master-lead']);
    expect(matches({ _id: 'master-lead', sentAt: today }, filter)).toBe(false);
    expect(matches({ _id: 'regular-lead', sentAt: today }, filter)).toBe(true);
  });
});
