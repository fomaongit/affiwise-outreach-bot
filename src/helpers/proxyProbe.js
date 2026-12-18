import net from 'node:net';

// Minimal SOCKS5 client used to prove a proxy is actually alive. A proxy can
// accept a TCP connection yet still be dead (expired credentials, exhausted
// plan, upstream refused) — so we complete the handshake and route a real
// request through it before calling it healthy.

// SOCKS5 CONNECT with optional username/password auth. Resolves with the open
// socket once the proxy is ready to relay traffic.
export function socks5Connect(proxy, targetHost, targetPort, timeoutMs = 15000) {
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

export function httpGetThroughSocket(socket, host, path, timeoutMs = 15000) {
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

export async function throughProxy(proxy, host, path, { timeoutMs = 15000, port = 80 } = {}) {
  const socket = await socks5Connect(proxy, host, port, timeoutMs);
  try {
    const raw = await httpGetThroughSocket(socket, host, path, timeoutMs);
    return parseBody(raw);
  } finally {
    try { socket.destroy(); } catch {}
  }
}

// Probe a proxy end-to-end: open a SOCKS5 tunnel and fetch a small echo page.
// Returns { ok, ms, exitIp, exitCountry } on success, or { ok:false, error }.
export async function probeProxy(proxy, { timeoutMs = 15000, host = 'ip-api.com', path = '/json/?fields=status,countryCode,query' } = {}) {
  const started = Date.now();
  try {
    const json = await throughProxy(proxy, host, path, { timeoutMs });
    if (!json || json.status !== 'success') {
      return { ok: false, error: 'bad echo response', ms: Date.now() - started };
    }
    return {
      ok: true,
      ms: Date.now() - started,
      exitIp: json.query || null,
      exitCountry: json.countryCode || null,
    };
  } catch (error) {
    return { ok: false, error: error?.message || 'probe failed', ms: Date.now() - started };
  }
}
