import 'dotenv/config';
import { connectDB, Account } from '../src/models/db.js';
import { loadProxyPool, reassignUnboundAccounts, proxyPoolSummary } from '../src/services/proxyService.js';

async function main() {
  await connectDB();

  // Non-restricted = not banned, not permanently restricted.
  const baseFilter = {
    status: { $ne: 'banned' },
    'health.restrictionType': { $ne: 'permanent' },
  };

  const totalNonRestricted = await Account.countDocuments(baseFilter);
  const bound = await Account.countDocuments({ ...baseFilter, 'proxy.bound': true, 'proxy.proxyKey': { $ne: null } });
  const missing = await Account.countDocuments({
    ...baseFilter,
    $or: [{ 'proxy.bound': { $ne: true } }, { 'proxy.proxyKey': null }],
  });

  const byStatus = await Account.aggregate([
    { $match: baseFilter },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);

  console.log('--- BEFORE ---');
  console.log(`Non-restricted accounts: ${totalNonRestricted}`);
  console.log(`  with proxy bound:     ${bound}`);
  console.log(`  missing proxy:        ${missing}`);
  console.log('By status:', JSON.stringify(byStatus));

  const summary = await proxyPoolSummary();
  console.log(`Proxy pool: ${summary.used}/${summary.capacity} used across ${summary.count} proxies (${summary.remaining} free slots)`);

  if (missing > 0) {
    console.log('\nRunning reassignUnboundAccounts...');
    const reassigned = await reassignUnboundAccounts();
    console.log(`Reassigned: ${reassigned}`);
  }

  // Re-check.
  const boundAfter = await Account.countDocuments({ ...baseFilter, 'proxy.bound': true, 'proxy.proxyKey': { $ne: null } });
  const missingAfter = await Account.countDocuments({
    ...baseFilter,
    $or: [{ 'proxy.bound': { $ne: true } }, { 'proxy.proxyKey': null }],
  });
  const summaryAfter = await proxyPoolSummary();

  console.log('\n--- AFTER ---');
  console.log(`  with proxy bound:     ${boundAfter}`);
  console.log(`  missing proxy:        ${missingAfter}`);
  console.log(`Proxy pool: ${summaryAfter.used}/${summaryAfter.capacity} used (${summaryAfter.remaining} free slots)`);

  if (missingAfter > 0) {
    console.log(`\nWARNING: ${missingAfter} non-restricted accounts still have no proxy.`);
    console.log(`Free pool slots remaining: ${summaryAfter.remaining}`);
    if (summaryAfter.remaining === 0) {
      console.log('The proxy pool is fully saturated — add more proxies to cover these accounts.');
    }
    // Show a sample of unassigned accounts.
    const sample = await Account.find({
      ...baseFilter,
      $or: [{ 'proxy.bound': { $ne: true } }, { 'proxy.proxyKey': null }],
    }, { number: 1, country: 1, status: 1, source: 1 }).limit(10).lean();
    console.log('Sample unassigned:', JSON.stringify(sample, null, 2));
  } else {
    console.log('\nAll non-restricted accounts now have a proxy assigned.');
  }

  process.exit(0);
}

main().catch((error) => {
  console.error('Fatal:', error.message);
  process.exit(1);
});
