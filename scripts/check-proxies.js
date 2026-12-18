import { loadProxyPool } from '../src/services/proxyService.js';
import { throughProxy } from '../src/helpers/proxyProbe.js';

const ECHO_HOST = 'ip-api.com';
const ECHO_PATH = '/json/?fields=status,country,countryCode,query,proxy,hosting';

// ip-api returns ISO 3166-1 alpha-2 (GB); humans/panels often use UK, EL, etc.
const COUNTRY_ALIASES = { UK: 'GB', EL: 'GR', EN: 'GB' };
const normalizeCountry = (code) => (code ? COUNTRY_ALIASES[String(code).toUpperCase()] || String(code).toUpperCase() : null);

function isMismatch(result) {
  if (!result?.ok) return false;
  const expected = normalizeCountry(result.country);
  const actual = normalizeCountry(result.exitCountry);
  return Boolean(expected && actual && expected !== actual);
}

// Second opinion for a suspected country mismatch: some geo DBs misplace IPs.
async function confirmCountry(proxy) {
  try {
    const json = await throughProxy(proxy, 'ipwho.is', '/');
    if (json?.success === false || !json?.country_code) return null;
    return { ip: json.ip, code: json.country_code, name: json.country };
  } catch {
    return null;
  }
}

async function checkProxy(proxy) {
  const started = Date.now();
  try {
    const json = await throughProxy(proxy, ECHO_HOST, ECHO_PATH);
    if (!json || json.status !== 'success') {
      return { ...proxy, ok: false, error: 'bad echo response' };
    }
    return {
      ...proxy,
      ok: true,
      ms: Date.now() - started,
      exitIp: json.query,
      exitCountry: json.countryCode,
      exitCountryName: json.country,
      flaggedProxy: Boolean(json.proxy),
      datacenter: Boolean(json.hosting),
    };
  } catch (error) {
    return { ...proxy, ok: false, error: error.message };
  }
}

async function main() {
  const pool = await loadProxyPool({ force: true });
  if (!pool.proxies.length) {
    console.error(`No proxies loaded (source: ${pool.source || 'none'}, error: ${pool.error || 'n/a'})`);
    process.exit(1);
  }

  console.log(`Loaded ${pool.proxies.length} proxies from ${pool.source} (${pool.filePath || 'api'}).`);
  const results = await Promise.all(pool.proxies.map(checkProxy));

  // Confirm suspected mismatches against a second geo DB before reporting them.
  await Promise.all(results.filter(isMismatch).map(async (result) => {
    const second = await confirmCountry(result);
    result.secondOpinion = second;
    if (second && normalizeCountry(second.code) === normalizeCountry(result.country)) {
      result.exitCountry = second.code;
      result.exitCountryName = `${second.name} (confirmed via ipwho.is)`;
      result.reclassified = true;
    }
  }));

  console.log('\n=== Results ===');
  for (const result of results) {
    const tag = result.country ? `[${result.country}]` : '[--]';
    if (!result.ok) {
      console.log(`${tag} ${result.username} -> FAILED: ${result.error}`);
      continue;
    }
    const mismatch = isMismatch(result) ? `  <-- MISMATCH (expected ${result.country})` : '';
    const flag = result.flaggedProxy ? ' [flagged-proxy]' : result.datacenter ? ' [datacenter]' : '';
    console.log(`${tag} ${result.username} -> ${result.exitIp} ${result.exitCountryName} (${result.exitCountry}) ${result.ms}ms${mismatch}${flag}`);
  }

  const ok = results.filter((result) => result.ok);
  const mismatched = ok.filter(isMismatch);
  const flagged = ok.filter((result) => result.flaggedProxy || result.datacenter);
  const reclassified = ok.filter((result) => result.reclassified);
  console.log(`\nSummary: ${ok.length}/${results.length} working, ${mismatched.length} country mismatches, ${flagged.length} flagged as proxy/datacenter.`);
  if (reclassified.length) {
    console.log(`Note: ${reclassified.map((result) => result.username).join(', ')} were re-classified by the second geo source (first DB was wrong).`);
  }
  process.exit(ok.length === results.length && !mismatched.length ? 0 : 1);
}

main().catch((error) => {
  console.error('checker crashed:', error.message);
  process.exit(1);
});
