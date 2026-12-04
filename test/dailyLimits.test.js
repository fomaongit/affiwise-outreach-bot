import { describe, expect, it } from 'bun:test';
import { getDailyMessageCapacity } from '../src/scheduler/dailyLimits.js';

describe('daily outreach capacity', () => {
  it('calculates one message cap across every eligible account', () => {
    const accounts = Array.from({ length: 19 }, () => ({ outreach: {} }));

    expect(getDailyMessageCapacity(accounts, 3)).toBe(57);
    expect(getDailyMessageCapacity(accounts, 5)).toBe(95);
  });

  it('respects an account-specific override without another global cap', () => {
    const accounts = [
      { outreach: { dailyLimit: 2 } },
      { outreach: {} },
    ];

    expect(getDailyMessageCapacity(accounts, 5)).toBe(7);
  });

  it('subtracts messages already sent in the current cycle before rebuilding', () => {
    const accounts = Array.from({ length: 19 }, (_, index) => ({ _id: String(index), outreach: {} }));
    const sentByAccount = new Map([['0', 2], ['1', 1]]);

    expect(getDailyMessageCapacity(accounts, 5, sentByAccount)).toBe(92);
  });
});
