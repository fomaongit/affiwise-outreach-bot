import path from 'node:path';
import fs from 'node:fs';
import mongoose from 'mongoose';
import express from 'express';
import { config } from '../config.js';
import apiRouter from './api.js';

let serverInstance = null;

function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  const allowed = [config.miniAppOrigin, `http://localhost:${config.port}`, config.webAppUrl].filter(Boolean);
  const isExtension = origin && origin.startsWith('chrome-extension://');
  if (origin && (isExtension || allowed.includes(origin) || allowed.some((entry) => origin.startsWith(entry)))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Telegram-Init-Data, X-Extension-Token');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  return next();
}

export function createServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(corsMiddleware);

  app.get('/ping', (_req, res) => {
    res.type('text/plain').send('hello world');
  });

  // While the DB is still connecting, answer API calls with a friendly 503 so the
  // frontend shows "starting up" and retries, instead of a raw connection error.
  app.use('/api', (req, res, next) => {
    if (mongoose.connection.readyState === 1) return next();
    return res.status(503).json({
      error: {
        code: 'starting',
        message: "We're getting things ready. Please try again in a moment.",
      },
    });
  });

  app.use('/api', apiRouter);

  const distDir = path.resolve(process.cwd(), 'web', 'dist');
  const hasDist = fs.existsSync(path.join(distDir, 'index.html'));
  if (hasDist) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(distDir, 'index.html')));
  } else if (process.env.RENDER) {
    throw new Error('web/dist is missing. Set Render Build Command to `bun install && bun run build` so the mini app is bundled into this process.');
  } else {
    console.warn('[SERVER] web/dist not found — API only. Run `bun run build` (or `bun run dev:all` locally) to serve the dashboard from this process.');
  }

  return app;
}

export function startServer() {
  if (serverInstance) return serverInstance;
  const app = createServer();
  serverInstance = app.listen(config.port, '0.0.0.0', () => {
    const distReady = fs.existsSync(path.resolve(process.cwd(), 'web', 'dist', 'index.html'));
    console.log(`[SERVER] listening on 0.0.0.0:${config.port}${distReady ? ' (API + mini app)' : ' (API only)'}`);
  });
  serverInstance.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[SERVER] port ${config.port} is already in use — is another instance running? Stop it and try again.`);
    } else {
      console.error('[SERVER] failed to start:', error.message);
    }
    process.exit(1);
  });
  return serverInstance;
}

export function stopServer() {
  if (serverInstance) serverInstance.close();
  serverInstance = null;
}
