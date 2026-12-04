import { describe, expect, test } from 'bun:test';
import {
  isFutureSameDaySchedule,
  prepareSameDayScheduleSlot,
} from '../src/scheduler/sameDaySchedule.js';

describe('same-day master schedule validation', () => {
  const now = new Date('2026-12-03T13:00:00.000Z');
  const timezoneOffsetMinutes = -60;

  test('accepts a future time on the current local day', () => {
    expect(isFutureSameDaySchedule({
      time: '14:05',
      scheduledAt: '2026-12-03T13:05:00.000Z',
      timezoneOffsetMinutes,
      now,
    })).toBe(true);
  });

  test('preserves the timezone offset for validation after target checks', () => {
    const prepared = prepareSameDayScheduleSlot({
      time: '14:05',
      scheduledAt: '2026-12-03T13:05:00.000Z',
      timezoneOffsetMinutes,
    });

    expect(prepared.timezoneOffsetMinutes).toBe(timezoneOffsetMinutes);
    expect(isFutureSameDaySchedule({ ...prepared, now })).toBe(true);
  });

  test('rejects a time that has passed', () => {
    expect(isFutureSameDaySchedule({
      time: '13:59',
      scheduledAt: '2026-12-03T12:59:00.000Z',
      timezoneOffsetMinutes,
      now,
    })).toBe(false);
  });

  test('rejects tomorrow and mismatched local times', () => {
    expect(isFutureSameDaySchedule({
      time: '14:05',
      scheduledAt: '2026-12-04T13:05:00.000Z',
      timezoneOffsetMinutes,
      now,
    })).toBe(false);
    expect(isFutureSameDaySchedule({
      time: '14:10',
      scheduledAt: '2026-12-03T13:05:00.000Z',
      timezoneOffsetMinutes,
      now,
    })).toBe(false);
  });
});
