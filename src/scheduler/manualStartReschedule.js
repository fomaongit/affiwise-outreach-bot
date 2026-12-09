// Decides whether turning outreach on by hand should rebuild today's plan.
// Rebuild only when MORE than 45 minutes are left today AND MORE than 5 healthy
// accounts can send — otherwise there is too little time left or too few senders
// to be worth reshuffling the queue.
export const MANUAL_START_MIN_WINDOW_MINUTES = 45;
export const MANUAL_START_MIN_HEALTHY_ACCOUNTS = 5;

export function manualStartReschedulePlan({ minutesLeft, healthyAccounts }) {
  if (!(minutesLeft > MANUAL_START_MIN_WINDOW_MINUTES)) {
    return { rescheduled: false, reason: 'not-enough-time-left', minutesLeft, healthyAccounts };
  }
  if (!(healthyAccounts > MANUAL_START_MIN_HEALTHY_ACCOUNTS)) {
    return { rescheduled: false, reason: 'not-enough-healthy-accounts', minutesLeft, healthyAccounts };
  }
  return { rescheduled: true, minutesLeft, healthyAccounts };
}
