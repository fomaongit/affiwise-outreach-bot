export function buildSentCounterUpdate(account, sentAt) {
  const endOfDay = new Date(sentAt);
  endOfDay.setHours(24, 0, 0, 0);
  const staleWindowCutoff = endOfDay.getTime() - 24 * 60 * 60 * 1000;
  const windowStartedAt = account.outreach?.windowStartedAt;
  const windowStale = !windowStartedAt
    || new Date(windowStartedAt).getTime() < staleWindowCutoff;

  const set = { 'outreach.lastSentAt': sentAt };
  const inc = { 'outreach.sentTotal': 1 };
  if (windowStale) {
    set['outreach.windowStartedAt'] = sentAt;
    set['outreach.sentToday'] = 1;
  } else {
    inc['outreach.sentToday'] = 1;
  }

  return { $set: set, $inc: inc };
}
