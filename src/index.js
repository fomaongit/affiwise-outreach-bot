import mongoose from 'mongoose';
import { requireEnv } from './config.js';
import { connectDB } from './models/db.js';
import { startBot, stopBot, seedAdmins } from './bot/bot.js';
import { startServer, stopServer } from './server/index.js';
import { restoreScheduler, stopScheduler } from './scheduler/scheduler.js';
import { registerOutreachHandler } from './services/outreachService.js';
import { seedVariants } from './services/variantService.js';
import { startConversationSyncWorker, stopConversationSyncWorker } from './workers/conversationSyncWorker.js';
import { seedFromFile, reassignUnboundAccounts } from './services/proxyService.js';

let shuttingDown = false;

async function main() {
  requireEnv();

  // Bind the HTTP server BEFORE connecting to the DB so the mini-app never sees
  // ECONNREFUSED during startup. While the DB is connecting, /api returns a
  // friendly 503 and the frontend retries automatically.
  startServer();

  await connectDB();

  await seedAdmins();

  // Load outreach message variants from the database into the in-memory
  // registry so the send/import paths can resolve them synchronously.
  await seedVariants();

  registerOutreachHandler();
  await restoreScheduler();

  // Populate the read-only conversations view from Telegram in the background.
  startConversationSyncWorker();

  // bot.launch() starts a long-polling loop that never resolves; do not await it.
  startBot().catch((error) => console.error('[BOT] launch failed:', error.message));

  console.log('[APP] Outreach bot is running.');

  // Seed proxies in the background — geo-lookup (ip-api) can be slow.
  seedFromFile()
    .then((seed) => {
      if (seed) {
        console.log(`[PROXY] seeded ${seed.seeded || 0} proxies from ${seed.source || 'file'} (added=${seed.added || 0}, reactivated=${seed.reactivated || 0})`);
      }
    })
    .catch((error) => {
      console.error('[PROXY] seed failed:', error.message);
      return null;
    })
    .then(async () => {
      const reassigned = await reassignUnboundAccounts();
      if (reassigned) console.log(`[PROXY] assigned available slots to ${reassigned} account(s)`);
    })
    .catch((error) => console.error('[PROXY] account reassignment failed:', error.message));
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[APP] ${signal} received, shutting down...`);
  stopScheduler();
  stopConversationSyncWorker();
  stopServer();
  stopBot(signal);
  await mongoose.disconnect().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main().catch((error) => {
  console.error('[APP] fatal:', error.message);
  process.exit(1);
});
