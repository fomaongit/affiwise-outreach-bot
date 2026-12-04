import { describe, expect, test } from 'bun:test';
import { canDispatchScheduledLead, replyJobCancellation } from '../src/scheduler/replyJobState.js';
import { shouldClearStartedFeedback } from '../web/src/pages/advanceSchedulerState.js';

describe('reply and Master Scheduler state', () => {
  test('reply cancellation targets only pending jobs for that lead', () => {
    expect(replyJobCancellation('lead-123')).toEqual({
      filter: { leadId: 'lead-123', status: 'pending' },
      update: { $set: { status: 'skipped', lastError: 'lead-replied' } },
    });
  });

  test('only scheduled leads can be dispatched', () => {
    expect(canDispatchScheduledLead({ status: 'scheduled' })).toBe(true);
    expect(canDispatchScheduledLead({ status: 'replied' })).toBe(false);
    expect(canDispatchScheduledLead({ status: 'do_not_contact' })).toBe(false);
    expect(canDispatchScheduledLead({ status: 'sent' })).toBe(false);
  });

  test('clears the started notice after the scheduler stops or its queue drains', () => {
    const started = 'Master scheduler started for 1 configured account(s).';
    expect(shouldClearStartedFeedback(started, { running: false, pendingJobs: 2 })).toBe(true);
    expect(shouldClearStartedFeedback(started, { running: true, pendingJobs: 0 })).toBe(true);
    expect(shouldClearStartedFeedback(started, { running: true, pendingJobs: 1 })).toBe(false);
    expect(shouldClearStartedFeedback('Schedule saved.', { running: false, pendingJobs: 0 })).toBe(false);
  });
});
