// "n new" badge for a lead reply: how many messages the lead sent after our most
// recent reply.
// - No outgoing message in the thread -> every incoming message counts.
// - Our message is the newest one      -> zero (nothing new from the lead).
// Message ids increase per chat, so "after our last reply" is simply
// "telegramMessageId greater than the id of our latest outgoing message".
export function countIncomingAfterLastReply(messages = []) {
  const lastOutgoingId = new Map();
  for (const message of messages) {
    if (message?.direction !== 'outgoing') continue;
    const key = String(message.conversationId);
    const id = Number(message.telegramMessageId) || 0;
    if (id > (lastOutgoingId.get(key) ?? -1)) lastOutgoingId.set(key, id);
  }

  const counts = new Map();
  for (const message of messages) {
    if (message?.direction !== 'incoming') continue;
    const key = String(message.conversationId);
    const id = Number(message.telegramMessageId) || 0;
    if (id > (lastOutgoingId.get(key) ?? -1)) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}
