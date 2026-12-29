import mongoose from 'mongoose';
import { config } from '../src/config.js';
import { Account, DB_NAME, Conversation, ConversationMessage } from '../src/models/db.js';

async function main() {
  if (!config.mongoUri) throw new Error('MONGODB_URI missing');
  await mongoose.connect(config.mongoUri, { dbName: DB_NAME });
  console.log('DB:', DB_NAME);

  const byStatus = await Account.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
  console.log('STATUS COUNTS:', JSON.stringify(byStatus));

  const rows = await Account.find(
    { status: { $in: ['banned', 'limited', 'needs_relogin'] } },
    { number: 1, source: 1, status: 1, health: 1, createdAt: 1, session: 1 }
  ).lean();

  const byReason = new Map();
  for (const a of rows) {
    const key = `${a.status} :: ${a.health?.reason || 'null'}`;
    byReason.set(key, (byReason.get(key) || 0) + 1);
  }
  console.log('\nREASON BREAKDOWN:');
  for (const [key, count] of [...byReason.entries()].sort()) console.log(`  ${count}  ${key}`);

  console.log('\nBANNED / RELOGIN SAMPLES (up to 20):');
  for (const a of rows.filter((r) => r.status !== 'limited').slice(0, 20)) {
    console.log(`  ${a.number} | ${a.status} | ${a.source} | session=${Boolean(a.session)} | checkedAt=${a.health?.checkedAt?.toISOString?.() || 'null'} | createdAt=${a.createdAt?.toISOString?.() || 'null'} | reason="${a.health?.reason || ''}"`);
  }

  console.log('\nLIMITED SAMPLES (up to 10):');
  for (const a of rows.filter((r) => r.status === 'limited').slice(0, 10)) {
    console.log(`  ${a.number} | ${a.source} | until=${a.health?.restrictedUntil || 'null'} | type=${a.health?.restrictionType || 'null'} | reason="${a.health?.reason || ''}"`);
  }

  console.log('\nSPAMBOT CONVERSATION PREVIEWS:');
  for (const a of rows.slice(0, 14)) {
    const convo = await Conversation.findOne({ accountId: String(a._id), isSpambot: true }, { lastMessagePreview: 1, lastMessageAt: 1 }).lean();
    console.log(`  ${a.number} | ${a.status} | convo=${convo ? 'YES' : 'none'} | ${convo?.lastMessageAt?.toISOString?.() || ''} | "${(convo?.lastMessagePreview || '').replace(/\s+/g, ' ').slice(0, 160)}"`);
  }

  console.log('\nFULL SPAMBOT HISTORY (banned):');
  for (const a of rows.filter((r) => r.status === 'banned')) {
    const convo = await Conversation.findOne({ accountId: String(a._id), isSpambot: true }, { _id: 1, lastMessageAt: 1, syncedAt: 1, lastMessagePreview: 1 }).lean();
    console.log(`\n== ${a.number} | checkedAt=${a.health?.checkedAt?.toISOString?.()} | convo.lastMessageAt=${convo?.lastMessageAt?.toISOString?.() || 'none'} | syncedAt=${convo?.syncedAt?.toISOString?.() || 'none'}`);
    if (!convo) continue;
    const msgs = await ConversationMessage.find({ conversationId: convo._id }, { telegramMessageId: 1, direction: 1, text: 1, sentAt: 1 }).sort({ telegramMessageId: 1 }).lean();
    for (const m of msgs) {
      console.log(`   [${m.direction}] id=${m.telegramMessageId} ${m.sentAt?.toISOString?.() || ''} :: ${(m.text || '').replace(/\s+/g, ' ').slice(0, 220)}`);
    }
  }

  const spambotConvos = await Conversation.countDocuments({ isSpambot: true });
  const totalConvos = await Conversation.countDocuments({});
  console.log(`\nSPAMBOT CONVOS STORED: ${spambotConvos} (of ${totalConvos} total)`);

  const phraseA = await ConversationMessage.countDocuments({ text: /very sorry that you had to contact me/i });
  const phraseB = await ConversationMessage.countDocuments({ text: /some phone numbers may trigger/i });
  const phraseC = await ConversationMessage.countDocuments({ text: /some actions can trigger/i });
  const phraseToS = await ConversationMessage.countDocuments({ text: /blocked for violations of the telegram terms of service/i });
  console.log(`\nSTAMBOT PHRASE COUNTS: "very sorry..."=${phraseA} | "some phone numbers..."=${phraseB} | "some actions..."=${phraseC} | "...ToS block"=${phraseToS}`);

  const sample = await ConversationMessage.find({ text: /very sorry that you had to contact me|blocked for violations of the telegram terms of service/i }, { conversationId: 1, text: 1 }).limit(400).lean();
  const convoIds = [...new Set(sample.map((m) => String(m.conversationId)))];
  for (const cid of convoIds.slice(0, 12)) {
    const convo = await Conversation.findById(cid, { accountId: 1, isSpambot: 1, peerId: 1 }).lean();
    const acct = convo ? await Account.findById(convo.accountId, { number: 1, status: 1 }).lean() : null;
    const msg = sample.find((m) => String(m.conversationId) === cid);
    const which = /very sorry/i.test(msg.text) ? 'VERY-SORRY' : 'TOS-BLOCK';
    console.log(`  ${which} | isSpambot=${convo?.isSpambot} | account=${acct?.number} status=${acct?.status}`);
  }

  const newestCreated = await Account.find({}, { createdAt: 1 }).sort({ createdAt: -1 }).limit(5).lean();
  console.log('\nNEWEST ACCOUNT createdAt:', newestCreated.map((a) => a.createdAt?.toISOString?.()).join(', '));

  await mongoose.disconnect();
  process.exit(0);
}

main().catch((error) => {
  console.error('AUDIT FAILED:', error.message);
  process.exit(1);
});
