import 'dotenv/config';
import { connectDB } from '../src/models/db.js';
import { listProxies, reassignUnboundAccounts } from '../src/services/proxyService.js';

async function main() {
  await connectDB();

  console.log('--- BEFORE REBALANCE ---');
  let list = await listProxies();
  printDistribution(list);

  console.log('\nRunning reassignUnboundAccounts (includes rebalance pass)...');
  const reassigned = await reassignUnboundAccounts();
  console.log(`Reassigned/rebalanced: ${reassigned}`);

  console.log('\n--- AFTER REBALANCE ---');
  list = await listProxies();
  printDistribution(list);

  process.exit(0);
}

function printDistribution(list) {
  const active = list.filter((p) => p.active);
  const withCountry = {};
  for (const p of active) {
    const c = p.country || '??';
    if (!withCountry[c]) withCountry[c] = [];
    withCountry[c].push(`${p.assigned}/${p.capacity}`);
  }
  for (const [country, rows] of Object.entries(withCountry).sort()) {
    console.log(`  ${country}: ${rows.join(', ')}`);
  }
  const full = active.filter((p) => p.assigned >= p.capacity).length;
  const empty = active.filter((p) => p.assigned === 0).length;
  const loads = active.map((p) => p.assigned);
  const avg = loads.length ? (loads.reduce((a, b) => a + b, 0) / loads.length).toFixed(2) : '0';
  console.log(`  full (7/7): ${full}, empty (0/7): ${empty}, avg load: ${avg}`);
}

main().catch((error) => {
  console.error('Fatal:', error.message);
  process.exit(1);
});
