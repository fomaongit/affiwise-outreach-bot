import { describe, expect, test } from 'bun:test';
import {
  MANUAL_START_MIN_HEALTHY_ACCOUNTS,
  MANUAL_START_MIN_WINDOW_MINUTES,
  manualStartReschedulePlan,
} from '../src/scheduler/manualStartReschedule.js';

describe('manual outreach start reschedule decision', () => {
  test('reschedules when more than 45 minutes remain and more than 5 accounts are healthy', () => {
    expect(manualStartReschedulePlan({ minutesLeft: 120, healthyAccounts: 12 })).toEqual({
      rescheduled: true,
      minutesLeft: 120,
      healthyAccounts: 12,
    });
  });

  test('does nothing when 45 minutes or fewer remain', () => {
    expect(manualStartReschedulePlan({ minutesLeft: 45, healthyAccounts: 12 })).toEqual({
      rescheduled: false,
      reason: 'not-enough-time-left',
      minutesLeft: 45,
      healthyAccounts: 12,
    });
  });

  test('does nothing when 5 or fewer accounts are healthy', () => {
    expect(manualStartReschedulePlan({ minutesLeft: 120, healthyAccounts: 5 })).toEqual({
      rescheduled: false,
      reason: 'not-enough-healthy-accounts',
      minutesLeft: 120,
      healthyAccounts: 5,
    });
  });

  test('treats the thresholds as strict (46 minutes and 6 accounts are enough)', () => {
    expect(manualStartReschedulePlan({ minutesLeft: 46, healthyAccounts: 6 }).rescheduled).toBe(true);
  });

  test('exposes the documented thresholds', () => {
    expect(MANUAL_START_MIN_WINDOW_MINUTES).toBe(45);
    expect(MANUAL_START_MIN_HEALTHY_ACCOUNTS).toBe(5);
  });
});
