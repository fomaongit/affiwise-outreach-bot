export function getProviderPassword(payload) {
  const result = payload?.result && typeof payload.result === 'object'
    ? payload.result
    : payload;
  return typeof result?.password === 'string' && result.password.length > 0
    ? result.password
    : null;
}

export async function persistProviderPassword(purchaseDoc, password) {
  if (!purchaseDoc?.telegram) throw new Error('Purchase Telegram credentials are unavailable.');

  const value = typeof password === 'string' && password.length > 0
    ? password
    : purchaseDoc.telegram.password || null;
  if (value && value !== purchaseDoc.telegram.password) {
    purchaseDoc.telegram.password = value;
    await purchaseDoc.save().catch(() => {});
  }
  return value;
}
