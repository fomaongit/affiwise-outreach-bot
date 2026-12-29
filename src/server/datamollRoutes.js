import { Router } from 'express';
import { config } from '../config.js';
import { listLoggedInNumbers, startLogin, finishLogin } from '../services/datamollService.js';

const router = Router();

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function requireExtensionToken(req, res, next) {
  const expected = config.extensionToken;
  if (!expected) return next();
  const provided = req.headers['x-extension-token'];
  if (provided !== expected) {
    return res.status(401).json({ error: 'unauthorized', message: 'Invalid extension token.' });
  }
  return next();
}

router.use(requireExtensionToken);

router.get('/logged-numbers', asyncRoute(async (req, res) => {
  res.json({ ok: true, numbers: await listLoggedInNumbers() });
}));

router.post('/login-start', asyncRoute(async (req, res) => {
  const result = await startLogin({ phoneNumber: req.body?.phoneNumber });
  res.json(result);
}));

router.post('/login-finish', asyncRoute(async (req, res) => {
  const result = await finishLogin({
    phoneNumber: req.body?.phoneNumber,
    phoneCodeHash: req.body?.phoneCodeHash,
    code: req.body?.code,
    password: req.body?.password,
  });
  res.json(result);
}));

export default router;
