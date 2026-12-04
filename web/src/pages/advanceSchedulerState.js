export function shouldClearStartedFeedback(feedback, { running, pendingJobs }) {
  return String(feedback || '').startsWith('Master scheduler started')
    && (!running || Number(pendingJobs) === 0);
}
