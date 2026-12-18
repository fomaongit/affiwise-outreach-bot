// Pure classification of a single proxy probe against its prior health state.
// Keeping this separate from the database/network plumbing makes the
// "consecutive failures" rule easy to reason about and test.
//
// Returns:
//   status    — the health status to persist
//   failStreak — the new consecutive-failure counter
//   isBad     — true when the proxy should be de-allocated
export function classifyProxyProbe(prevHealth = {}, probeResult = {}, threshold = 2) {
  if (probeResult?.ok) {
    return { status: 'good', failStreak: 0, isBad: false };
  }
  const failStreak = (prevHealth.failStreak || 0) + 1;
  const isBad = failStreak >= Math.max(1, threshold);
  return {
    status: isBad ? 'bad' : (prevHealth.status || 'unknown'),
    failStreak,
    isBad,
  };
}
