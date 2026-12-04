import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import 'dotenv/config';

export async function waitForBackend({
  url,
  child,
  timeoutMs = 60_000,
  pollMs = 200,
  fetchImpl = fetch,
  sleepImpl = sleep,
  now = Date.now,
  shouldStop = () => false,
}) {
  const startedAt = now();
  while (now() - startedAt < timeoutMs) {
    if (shouldStop()) throw new Error('Development startup was interrupted.');
    if (child.exitCode !== null) {
      throw new Error(`Backend exited with code ${child.exitCode} before it became reachable.`);
    }
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(1_000) });
      if (response) return response.status;
    } catch {}
    await sleepImpl(pollMs);
  }
  throw new Error(`Backend did not become reachable at ${url} within ${timeoutMs}ms.`);
}

if (import.meta.main) {
  const root = process.cwd();
  const port = Number(process.env.PORT || 3100);
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  const children = [];
  let stopping = false;

  function stopAll(exitCode = 0) {
    if (stopping) return;
    stopping = true;
    process.exitCode = exitCode;
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
  }

  function monitor(child, name) {
    child.once('error', (error) => {
      console.error(`[dev] ${name} failed to start: ${error.message}`);
      stopAll(1);
    });
    child.once('exit', (code, signal) => {
      if (stopping) return;
      console.error(`[dev] ${name} exited (${signal || code}); stopping the other process.`);
      stopAll(code ?? 1);
    });
  }

  process.once('SIGINT', () => stopAll(0));
  process.once('SIGTERM', () => stopAll(0));

  try {
    const backend = spawn(process.execPath, ['--watch', 'src/index.js'], {
      cwd: root,
      stdio: 'inherit',
      windowsHide: true,
    });
    children.push(backend);
    monitor(backend, 'backend');

    await waitForBackend({ url: healthUrl, child: backend, shouldStop: () => stopping });
    if (!stopping) {
      console.log(`[dev] Backend is reachable at ${healthUrl}; starting Vite.`);
      const web = spawn(process.execPath, ['run', '--cwd', 'web', 'dev'], {
        cwd: root,
        stdio: 'inherit',
        windowsHide: true,
        env: process.env,
      });
      children.push(web);
      monitor(web, 'web');
    }
  } catch (error) {
    if (!stopping) console.error(`[dev] ${error.message}`);
    stopAll(1);
  }
}
