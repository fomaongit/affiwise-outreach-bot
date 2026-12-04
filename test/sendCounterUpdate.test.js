import { describe, expect, test } from 'bun:test';
import { buildSentCounterUpdate } from '../src/scheduler/sendCounterUpdate.js';

describe('successful-send counter update', () => {
  const sentAt = new Date('2026-12-03T15:00:00.000Z');

  test('resets the daily count when the counter window is stale', () => {
    const update = buildSentCounterUpdate({
      outreach: { windowStartedAt: new Date(sentAt.getTime() - 3 * 24 * 60 * 60 * 1000) },
    }, sentAt);

    expect(update.$set['outreach.sentToday']).toBe(1);
    expect(update.$set['outreach.windowStartedAt']).toBe(sentAt);
    expect(update.$inc['outreach.sentTotal']).toBe(1);
    expect(update.$inc).not.toHaveProperty('outreach.sentToday');
    expect(Object.keys(update.$set).filter((path) => path in update.$inc)).toEqual([]);
  });

  test('increments the daily count within the current window', () => {
    const update = buildSentCounterUpdate({
      outreach: { windowStartedAt: sentAt },
    }, sentAt);

    expect(update.$inc['outreach.sentToday']).toBe(1);
    expect(update.$inc['outreach.sentTotal']).toBe(1);
    expect(update.$set).not.toHaveProperty('outreach.sentToday');
    expect(Object.keys(update.$set).filter((path) => path in update.$inc)).toEqual([]);
  });
});
