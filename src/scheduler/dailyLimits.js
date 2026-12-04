export function getDailyMessageLimit(account, defaultLimit = 3) {
  const value = Number(account?.outreach?.dailyLimit || defaultLimit || 3);
  return Number.isFinite(value) ? Math.max(1, value) : 3;
}

export function getRemainingDailyMessageLimit(account, defaultLimit = 3, alreadySent = 0) {
  const sent = Number(alreadySent);
  return Math.max(0, getDailyMessageLimit(account, defaultLimit) - (Number.isFinite(sent) ? Math.max(0, sent) : 0));
}

export function getDailyMessageCapacity(accounts, defaultLimit = 3, sentByAccount = new Map()) {
  return accounts.reduce((total, account) => (
    total + getRemainingDailyMessageLimit(account, defaultLimit, sentByAccount.get(String(account._id)) || 0)
  ), 0);
}
