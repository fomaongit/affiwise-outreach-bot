// One-off / manual trigger: populate the conversations + messages collections
// from Telegram for every account. Usage: `bun scripts/sync-conversations.js`
import { connectDB } from '../src/models/db.js';
import { runConversationSync } from '../src/workers/conversationSyncWorker.js';

async function main() {
  await connectDB();
  console.log('[SYNC] running first-time conversation sync for all accounts...');
  const result = await runConversationSync();
  console.log('[SYNC] result:', JSON.stringify(result));
  process.exit(0);
}

main().catch((error) => {
  console.error('[SYNC] failed:', error.message);
  process.exit(1);
});
