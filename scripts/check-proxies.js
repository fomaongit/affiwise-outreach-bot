import net from 'node:net';
import { loadProxyPool } from '../src/services/proxyService.js';

const ECHO_HOST = 'ip-api.com';
const ECHO_PATH = '/json/?fields=status,country,countryCode,query,proxy,hosting';
const TARGET_PORT = 80;

// ip-api returns ISO 3166-1 alpha-2 (GB); humans/panels often use UK, EL, etc.
const COUNTRY_ALIASES = { UK: 'GB', EL: 'GR', EN: 'GB' };
const normalizeCountry = (code) => (code ? COUNTRY_ALIASES[String(code).toUpperCase()] || String(code).toUpperCase() : null);

function isMismatch(result) {
  if (!result?.ok) return false;
  const expected = normalizeCountry(result.country);
  const actual = normalizeCountry(result.exitCountry);
  return Boolean(expected && actual && expected !== actual);
}

// Minimal SOCKS5 CONNECT with optional username/password auth.
function socks5Connect(proxy, targetHost, targetPort, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxy.host, port: proxy.port });
    let buffer = Buffer.alloc(0);
    let stage = 'greeting';
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(error);
    };
    const done = () => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners('data');
      socket.removeAllListeners('error');
      socket.setTimeout(0);
      resolve(socket);
    };

    socket.setTimeout(timeoutMs, () => fail(new Error('connect timeout')));
    socket.on('error', fail);
    socket.on('connect', () => {
      const methods = proxy.username ? [0x00, 0x02] : [0x00];
      socket.write(Buffer.from([0x05, methods.length, ...methods]));
    });

    const sendConnect = () => {
      const hostBuf = Buffer.from(targetHost);
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort);
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));
    };

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);

      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        if (buffer[0] !== 0x05) return fail(new Error(`bad socks version ${buffer[0]}`));
        const method = buffer[1];
        buffer = buffer.subarray(2);
        if (method === 0x02) {
          if (!proxy.username) return fail(new Error('proxy requires auth but no credentials'));
          stage = 'auth';
          const user = Buffer.from(proxy.username);
          const pass = Buffer.from(proxy.password || '');
          socket.write(Buffer.concat([Buffer.from([0x01, user.length]), user, Buffer.from([pass.length]), pass]));
        } else if (method === 0x00) {
          stage = 'connect';
          sendConnect();
        } else {
          return fail(new Error(`no acceptable auth method (got ${method})`));
        }
      }

      if (stage === 'auth') {
        if (buffer.length < 2) return;
        const status = buffer[1];
        buffer = buffer.subarray(2);
        if (status !== 0x00) return fail(new Error(`auth rejected (status ${status})`));
        stage = 'connect';
        sendConnect();
      }

      if (stage === 'connect') {
        if (buffer.length < 10) return;
        const rep = buffer[1];
        buffer = buffer.subarray(10);
        if (rep !== 0x00) return fail(new Error(`connect failed (rep ${rep})`));
        stage = 'ready';
        done();
      }
    });
  });
}

function httpGetThroughSocket(socket, host, path, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let data = '';
    socket.setTimeout(timeoutMs, () => reject(new Error('http timeout')));
    socket.on('error', reject);
    socket.on('data', (chunk) => { data += chunk.toString('utf8'); });
    socket.on('end', () => resolve(data));
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: curl/8.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
  });
}

function parseBody(raw) {
  const index = raw.indexOf('\r\n\r\n');
  const body = index >= 0 ? raw.slice(index + 4) : raw;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function throughProxy(proxy, host, path) {
  const socket = await socks5Connect(proxy, host, TARGET_PORT);
  try {
    const raw = await httpGetThroughSocket(socket, host, path);
    return parseBody(raw);
  } finally {
    try { socket.destroy(); } catch {}
  }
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
