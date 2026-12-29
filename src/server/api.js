import { Router } from 'express';
import mongoose from 'mongoose';
import { PROVIDER_IDS } from '../config.js';
import { PurchaseOrder, Lead, SendJob, Admin, Account } from '../models/db.js';
import {
  getProviderStates,
  getStocks,
  getBalances,
  setApiKey,
  invalidateStock,
} from '../services/providerService.js';
import { buildQuote } from '../services/purchaseService.js';
import { createOrderFromQuote, runOrder, getOrderRuntime, cancelOrder } from '../services/buyEngine.js';
import {
  getSettings,
  getOverview,
  getQuantityAnalytics,
  getMetadataAnalytics,
  listAccounts,
  deleteAccounts,
  deleteBannedAccounts,
  getOrders,
} from '../services/accountService.js';
import { proxyPoolSummary, invalidateProxyPool, addProxies, removeProxy, listProxies, seedFromFile, reassignUnboundAccounts, checkProxyHealth, flushBadProxies } from '../services/proxyService.js';
import { getVariantRequiredFields, normalizeVariant } from '../services/outreachTemplates.js';
import { listVariants, createVariant, updateVariant, deleteVariant } from '../services/variantService.js';
import { extractTelegramUsername, parseLeadCsv } from '../services/leadImport.js';
import { importLeadRows } from '../services/leadImportService.js';
import { needsAiFallback, extractLeadsWithAi, isAiImportAvailable } from '../services/leadImportAi.js';
import {
  listConversationAccounts,
  listAccountConversations,
  listLeadReplies,
  getConversationMessages,
  refreshConversation,
  getMessageMedia,
  getAccountAvatar,
  sendConversationMessage,
} from '../services/conversationService.js';
import { runConversationSync } from '../workers/conversationSyncWorker.js';
import {
  runSchedulerTick,
  rebuildDailyPlan,
  getSchedulerModes,
  setSchedulerMode,
} from '../scheduler/scheduler.js';
import { getHomeOutreachMetrics } from '../services/outreachMetrics.js';
import {
  listHoldAccounts,
  setAccountOnHold,
  setAccountsOnHold,
  randomlyHoldAccounts,
  listMasterSchedulerAccounts,
  listUnengagedLeads,
  saveMasterSchedule,
} from '../services/advancedSchedulerService.js';
import datamollRouter from './datamollRoutes.js';

const router = Router();

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function boolParam(value) {
  return value === true || value === 'true' || value === '1';
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

router.get('/health', (req, res) => {
  res.json({ ok: true, at: new Date().toISOString() });
});

router.get('/home/stats', asyncRoute(async (req, res) => {
  const schedulableAccounts = await Account.find({
    status: 'active',
    session: { $ne: null },
    outreachOnHold: { $ne: true },
    'proxy.bound': true,
    'proxy.proxyKey': { $ne: null },
  }, { _id: 1 }).lean();
  const schedulableAccountIds = schedulableAccounts.map((account) => String(account._id));

  const [accounts, activeAccounts, outreachMetrics, scheduled, proxies, modes] = await Promise.all([
    Account.countDocuments({}),
    Account.countDocuments({ status: 'active' }),
    getHomeOutreachMetrics(),
    SendJob.countDocuments({
      scheduleType: { $ne: 'master' },
      status: 'pending',
      accountId: { $in: schedulableAccountIds },
    }),
    proxyPoolSummary(),
    getSchedulerModes(),
  ]);

  res.json({
    outreachRunning: modes.outreachEnabled,
    masterSchedulerRunning: modes.masterSchedulerEnabled,
    outreachAutoPaused: modes.outreachAutoPaused,
    autoPausedReason: modes.autoPausedReason,
    counts: {
      accounts,
      activeAccounts,
      sentSoFar: outreachMetrics.sentSoFar,
      sentToday: outreachMetrics.sentToday,
      repliesSoFar: outreachMetrics.repliesSoFar,
      repliesToday: outreachMetrics.repliesToday,
      positiveRepliesSoFar: outreachMetrics.positiveRepliesSoFar,
      positiveRepliesToday: outreachMetrics.positiveRepliesToday,
      negativeRepliesSoFar: outreachMetrics.negativeRepliesSoFar,
      negativeRepliesToday: outreachMetrics.negativeRepliesToday,
      ignoredSoFar: outreachMetrics.ignoredSoFar,
      scheduled,
    },
    pendingProxies: proxies?.unboundAccounts || 0,
    proxiesNeeded: proxies?.proxiesNeeded || 0,
  });
}));

router.post('/outreach/start', asyncRoute(async (req, res) => {
  const modes = await setSchedulerMode('outreach', true);
  res.json({ ok: true, running: modes.outreachEnabled, ...modes });
}));

router.post('/outreach/stop', asyncRoute(async (req, res) => {
  const modes = await setSchedulerMode('outreach', false);
  res.json({ ok: true, running: modes.outreachEnabled, ...modes });
}));

router.get('/overview', asyncRoute(async (req, res) => {
  res.json(await getOverview());
}));

router.get('/providers', asyncRoute(async (req, res) => {
  const [states, balances] = await Promise.all([getProviderStates(), getBalances()]);
  res.json({ providers: states, balances });
}));

router.put('/providers/:providerId/key', asyncRoute(async (req, res) => {
  const { providerId } = req.params;
  if (!PROVIDER_IDS.includes(providerId)) return res.status(404).json({ error: 'unknown_provider' });
  const { apiKey } = req.body || {};
  await setApiKey(providerId, apiKey);
  invalidateStock(providerId);
  res.json({ ok: true, providers: await getProviderStates() });
}));

router.get('/admins', asyncRoute(async (req, res) => {
  const admins = await Admin.find({}).sort({ createdAt: 1 }).lean();
  res.json({
    admins: admins.map((admin) => ({
      id: String(admin._id),
      userId: admin.userId,
      username: admin.username,
      createdAt: admin.createdAt,
    })),
  });
}));

router.post('/admins', asyncRoute(async (req, res) => {
  const { userId, username } = req.body || {};
  const cleanUserId = userId ? String(userId).trim() : null;
  const cleanUsername = username ? String(username).trim().replace(/^@/, '').toLowerCase() : null;
  if (!cleanUserId && !cleanUsername) return res.status(400).json({ error: 'userId_or_username_required' });

  const existing = await Admin.findOne({
    $or: [cleanUserId ? { userId: cleanUserId } : {}, cleanUsername ? { username: cleanUsername } : {}].filter(Boolean),
  }).lean();
  if (existing) {
    return res.status(409).json({ error: 'admin_already_exists' });
  }

  const admin = await Admin.create({ userId: cleanUserId, username: cleanUsername });
  res.status(201).json({ ok: true, admin: { id: String(admin._id), userId: admin.userId, username: admin.username } });
}));

router.delete('/admins/:id', asyncRoute(async (req, res) => {
  const result = await Admin.deleteOne({ _id: req.params.id });
  if (!result.deletedCount) return res.status(404).json({ error: 'not_found' });
  res.json({ ok: true });
}));

router.get('/stock', asyncRoute(async (req, res) => {
  const force = boolParam(req.query.force);
  const stocks = await getStocks({ force });
  res.json({
    stocks: PROVIDER_IDS.reduce((acc, providerId) => {
      const stock = stocks[providerId];
      acc[providerId] = {
        provider: providerId,
        keySet: stock.keySet,
        error: stock.error,
        entries: stock.entries,
      };
      return acc;
    }, {}),
  });
}));

router.post('/quote', asyncRoute(async (req, res) => {
  const { items, autoProvider = true, forcedProvider = null } = req.body || {};
  const quote = await buildQuote({ items, autoProvider, forcedProvider });
  res.json(quote);
}));

router.post('/orders', asyncRoute(async (req, res) => {
  const { items, autoProvider = true, forcedProvider = null } = req.body || {};
  const quote = await buildQuote({ items, autoProvider, forcedProvider });
  if (!quote.ok) return res.status(400).json(quote);
  if (!quote.canProceed) {
    return res.status(409).json({ error: 'cannot_proceed', quote });
  }
  const order = await createOrderFromQuote(quote, { startedBy: req.body?.startedBy || 'miniapp' });
  res.status(202).json({ ok: true, order: order.toObject(), quote });
  runOrder(String(order._id)).catch((error) => console.error('[ORDER] run failed:', error.message));
}));

router.get('/orders', asyncRoute(async (req, res) => {
  res.json(await getOrders({ limit: req.query.limit }));
}));

router.get('/orders/:id', asyncRoute(async (req, res) => {
  const order = await PurchaseOrder.findById(req.params.id).lean();
  if (!order) return res.status(404).json({ error: 'not_found' });
  res.json({ order, runtime: getOrderRuntime(req.params.id) });
}));

router.post('/orders/:id/cancel', asyncRoute(async (req, res) => {
  const cancelled = cancelOrder(req.params.id);
  if (!cancelled) {
    await PurchaseOrder.updateOne(
      { _id: req.params.id, status: { $in: ['quoted', 'awaiting_funds'] } },
      { $set: { status: 'cancelled', completedAt: new Date() } }
    ).catch(() => {});
  }
  const order = await PurchaseOrder.findById(req.params.id).lean();
  res.json({ ok: true, cancelled, order });
}));

router.get('/accounts', asyncRoute(async (req, res) => {
  res.json(await listAccounts({
    page: req.query.page,
    limit: req.query.limit,
    country: req.query.country,
    provider: req.query.provider,
    status: req.query.status,
    search: req.query.search,
  }));
}));

router.get('/accounts/hold-list', asyncRoute(async (req, res) => {
  res.json(await listHoldAccounts({ page: req.query.page, limit: req.query.limit }));
}));

router.post('/accounts/hold', asyncRoute(async (req, res) => {
  const { accountId, accountIds, number, onHold, quantity } = req.body || {};
  if (quantity != null) {
    return res.json({ ok: true, ...await randomlyHoldAccounts(quantity) });
  }
  if (typeof onHold !== 'boolean') return res.status(400).json({ error: 'onHold_boolean_required' });
  if (Array.isArray(accountIds)) {
    return res.json({ ok: true, ...await setAccountsOnHold(accountIds, onHold), onHold });
  }
  res.json({ ok: true, ...await setAccountOnHold({ accountId, number, onHold }) });
}));

router.delete('/accounts/:id', asyncRoute(async (req, res) => {
  const result = await deleteAccounts([req.params.id]);
  res.json({ ok: true, ...result });
}));

router.delete('/accounts', asyncRoute(async (req, res) => {
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids_required' });
  const result = await deleteAccounts(ids);
  res.json({ ok: true, ...result });
}));

// Flush every account Telegram has permanently banned.
router.post('/accounts/flush-banned', asyncRoute(async (req, res) => {
  res.json({ ok: true, ...await deleteBannedAccounts() });
}));

router.get('/analytics/quantity', asyncRoute(async (req, res) => {
  res.json(await getQuantityAnalytics({ days: Number(req.query.days) || 14 }));
}));

router.get('/analytics/metadata', asyncRoute(async (req, res) => {
  res.json(await getMetadataAnalytics());
}));

router.get('/proxies', asyncRoute(async (req, res) => {
  const [summary, list] = await Promise.all([proxyPoolSummary(), listProxies()]);
  res.json({ ...summary, list });
}));

router.post('/proxies', asyncRoute(async (req, res) => {
  const lines = req.body?.lines;
  if (lines == null) return res.status(400).json({ error: 'lines_required' });
  const result = await addProxies(lines);
  const [summary, list] = await Promise.all([proxyPoolSummary(), listProxies()]);
  res.json({ ok: true, result, summary, list });
}));

router.delete('/proxies/:key', asyncRoute(async (req, res) => {
  const key = decodeURIComponent(req.params.key);
  const result = await removeProxy(key);
  if (!result.removed && result.reason === 'not_found') return res.status(404).json({ error: 'not_found' });
  const [summary, list] = await Promise.all([proxyPoolSummary(), listProxies()]);
  res.json({ ok: true, result, summary, list });
}));

router.post('/proxies/seed', asyncRoute(async (req, res) => {
  const result = await seedFromFile();
  const [summary, list] = await Promise.all([proxyPoolSummary(), listProxies()]);
  res.json({ ok: true, result, summary, list });
}));

router.post('/proxies/reload', asyncRoute(async (req, res) => {
  invalidateProxyPool();
  const reassigned = await reassignUnboundAccounts().catch(() => 0);
  const summary = await proxyPoolSummary();
  res.json({ ...summary, reassigned });
}));

// Probe every active proxy for liveness. Dead/expired proxies are de-allocated
// and their accounts re-homed automatically; survivors are marked healthy.
router.post('/proxies/check', asyncRoute(async (req, res) => {
  const result = await checkProxyHealth();
  const [summary, list] = await Promise.all([proxyPoolSummary(), listProxies()]);
  res.json({ ok: true, result, summary, list });
}));

// Permanently remove every proxy flagged bad.
router.post('/proxies/flush-bad', asyncRoute(async (req, res) => {
  const result = await flushBadProxies();
  const [summary, list] = await Promise.all([proxyPoolSummary(), listProxies()]);
  res.json({ ok: true, result, summary, list });
}));

router.get('/settings', asyncRoute(async (req, res) => {
  const settings = await getSettings();
  res.json({
    outreach: settings.outreach,
    scheduler: settings.scheduler,
    riskThresholdAbove: settings.outreach.riskThresholdAbove,
  });
}));

router.put('/settings/outreach', asyncRoute(async (req, res) => {
  const { defaultDailyLimit, riskThresholdAbove } = req.body || {};
  for (const [name, value] of Object.entries({ defaultDailyLimit, riskThresholdAbove })) {
    if (value != null && (!Number.isInteger(Number(value)) || Number(value) < 1)) {
      return res.status(400).json({ error: 'invalid_limit', message: `${name} must be a positive whole number.` });
    }
  }

  let outreach;
  const plan = await rebuildDailyPlan(async () => {
    const settings = await getSettings();
    if (defaultDailyLimit != null) settings.outreach.defaultDailyLimit = Number(defaultDailyLimit);
    if (riskThresholdAbove != null) settings.outreach.riskThresholdAbove = Number(riskThresholdAbove);
    await settings.save();
    outreach = settings.outreach;
  });
  if (plan.skipped) {
    return res.status(409).json({
      error: plan.skipped,
      message: 'The scheduler is updating its queue. Settings were not changed; please save again in a moment.',
    });
  }
  res.json({ ok: true, outreach, plan });
}));

router.get('/scheduler/state', asyncRoute(async (req, res) => {
  const [settings, jobs] = await Promise.all([
    getSettings(),
    SendJob.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);
  res.json({
    scheduler: settings.scheduler,
    jobs: jobs.map((row) => ({ status: row._id || 'pending', count: row.count })),
  });
}));

router.post('/scheduler/tick', asyncRoute(async (req, res) => {
  res.json(await runSchedulerTick({ boot: boolParam(req.query.boot) }));
}));

router.post('/master-scheduler/control', asyncRoute(async (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  if (enabled && !await SendJob.exists({ scheduleType: 'master', status: 'pending' })) {
    return res.status(409).json({ error: 'no_master_jobs', message: 'Configure at least one account before starting the master scheduler.' });
  }
  const modes = await setSchedulerMode('master', enabled);
  res.json({ ok: true, running: modes.masterSchedulerEnabled, ...modes });
}));

router.get('/master-scheduler/state', asyncRoute(async (req, res) => {
  const [modes, configuredAccounts, pendingJobs] = await Promise.all([
    getSchedulerModes(),
    Account.countDocuments({ 'masterSchedule.enabled': true }),
    SendJob.countDocuments({ scheduleType: 'master', status: 'pending' }),
  ]);
  res.json({ ...modes, configuredAccounts, pendingJobs });
}));

router.get('/master-scheduler/accounts', asyncRoute(async (req, res) => {
  res.json(await listMasterSchedulerAccounts({ page: req.query.page, limit: req.query.limit }));
}));

router.get('/master-scheduler/leads', asyncRoute(async (req, res) => {
  res.json(await listUnengagedLeads({
    page: req.query.page,
    limit: req.query.limit,
    search: req.query.search,
  }));
}));

router.put('/master-scheduler/accounts/:id', asyncRoute(async (req, res) => {
  const result = await saveMasterSchedule(req.params.id, req.body?.slots);
  res.json({ ok: true, ...result });
}));

router.get('/leads', asyncRoute(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 10));
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.variant) filter.variant = req.query.variant;
  if (req.query.language) filter.language = req.query.language;
  const search = String(req.query.search || '').trim();
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [
      { identifier: rx },
      { handle: rx },
      { channelName: rx },
      { niche: rx },
      { link: rx },
      { variant: rx },
    ];
  }
  const [items, total] = await Promise.all([
    Lead.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Lead.countDocuments(filter),
  ]);
  res.json({ items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) });
}));

router.post('/leads', asyncRoute(async (req, res) => {
  const rawDmLink = String(req.body?.dmLink || '').trim();
  const handle = extractTelegramUsername(rawDmLink);
  const channelName = String(req.body?.channelName || '').trim();
  const niche = String(req.body?.niche || '').trim();
  const link = String(req.body?.link || '').trim();
  const language = String(req.body?.language || '').trim();
  const rawVariant = req.body?.variant ? String(req.body.variant).trim() : '';
  const variant = normalizeVariant(rawVariant);
  if (!rawDmLink) {
    return res.status(400).json({
      error: 'telegram_dm_link_required',
      message: 'Enter the Telegram DM username or its t.me link.',
    });
  }
  if (!handle || !/^[a-z0-9_]{5,32}$/.test(handle)) {
    return res.status(400).json({
      error: 'invalid_telegram_dm_link',
      message: 'Enter a valid Telegram username or a t.me link to that username.',
    });
  }
  if (!language) {
    return res.status(400).json({ error: 'language_required', message: 'Language is required.' });
  }
  if (rawVariant && !variant) {
    return res.status(400).json({
      error: 'invalid_variant',
      message: 'Choose one of the listed outreach variants.',
    });
  }
  const requiredFields = getVariantRequiredFields(variant);
  if (requiredFields.includes('channelName') && !channelName) {
    return res.status(400).json({
      error: 'channel_name_required',
      message: `Channel name is required for variant ${variant || 'automatic assignment'}.`,
    });
  }
  if (requiredFields.includes('niche') && !niche) {
    return res.status(400).json({
      error: 'niche_required',
      message: `Niche is required for variant ${variant || 'automatic assignment'}.`,
    });
  }

  const handlePattern = new RegExp(`^${escapeRegex(handle)}$`, 'i');
  if (await Lead.findOne({ handle: handlePattern }).lean()) {
    return res.status(409).json({ error: 'handle_already_exists', message: 'A lead with this handle already exists.' });
  }

  try {
    const lead = await Lead.create({
      identifier: handle,
      type: 'username',
      handle,
      channelName: channelName || null,
      niche: niche || null,
      link: link || null,
      language,
      variant,
    });
    return res.status(201).json({ ok: true, lead });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'handle_already_exists', message: 'A lead with this handle already exists.' });
    throw error;
  }
}));

// Change the opening-message variant assigned to a single lead from the
// dashboard. Only the variant is editable here; the send pipeline reads it
// straight from the lead document.
router.put('/leads/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'invalid_lead_id', message: 'That lead could not be found.' });
  }
  const lead = await Lead.findById(id);
  if (!lead) {
    return res.status(404).json({ error: 'lead_not_found', message: 'That lead could not be found.' });
  }
  const rawVariant = req.body?.variant != null ? String(req.body.variant).trim() : '';
  const variant = rawVariant ? normalizeVariant(rawVariant) : null;
  if (rawVariant && !variant) {
    return res.status(400).json({ error: 'invalid_variant', message: 'Choose one of the listed outreach variants.' });
  }
  const requiredFields = getVariantRequiredFields(variant);
  const missing = requiredFields.filter((field) => !String(lead[field] ?? '').trim());
  if (missing.length) {
    return res.status(400).json({
      error: 'missing_template_fields',
      message: `This lead is missing ${missing.join(', ')} that variant ${variant || 'automatic assignment'} needs. Add them before switching.`,
    });
  }
  lead.variant = variant;
  await lead.save();
  res.json({ ok: true, lead });
}));

router.post('/leads/import', asyncRoute(async (req, res) => {
  const list = Array.isArray(req.body?.leads) ? req.body.leads : [];
  const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
  const rows = csvText ? parseLeadCsv(csvText) : list;
  let result = await importLeadRows(rows);
  let aiAssisted = false;

  // Fallback: the file parsed into rows but none were usable — usually because
  // its columns use unexpected names or typos. The data may still be valid, so
  // ask Claude to reshape it into the canonical columns and import that.
  if (needsAiFallback(result) && csvText) {
    if (!isAiImportAvailable()) {
      return res.status(400).json({
        error: 'no_valid_leads',
        message: "We couldn't find the expected columns in this file (a Telegram DM link / handle column is required). AI-assisted import is not configured.",
      });
    }
    const aiRows = await extractLeadsWithAi(csvText);
    if (aiRows && aiRows.length) {
      result = await importLeadRows(aiRows);
      aiAssisted = true;
    }
    if (!result.inserted && !result.duplicates) {
      return res.status(400).json({
        error: 'no_valid_leads',
        message: "We couldn't extract any leads from this file, even with AI assistance. Please check that it contains Telegram handles.",
      });
    }
  }

  if (!result.inserted && !result.duplicates) return res.status(400).json({ error: 'no_valid_leads' });
  res.json({ ok: true, ...result, aiAssisted });
}));

// Remove a lead together with the send jobs that still point at it, so the
// scheduler never keeps a slot reserved for a lead that no longer exists.
async function deleteLeadsByFilter(filter) {
  const targets = await Lead.find(filter, { _id: 1 }).lean();
  if (!targets.length) return 0;
  await SendJob.deleteMany({ leadId: { $in: targets.map((lead) => String(lead._id)) } });
  const result = await Lead.deleteMany({ _id: { $in: targets.map((lead) => lead._id) } });
  return result.deletedCount || 0;
}

router.delete('/leads/:id', asyncRoute(async (req, res) => {
  const id = String(req.params.id || '');
  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({ error: 'invalid_lead_id', message: 'That lead could not be found.' });
  }
  const deleted = await deleteLeadsByFilter({ _id: id });
  if (!deleted) return res.status(404).json({ error: 'lead_not_found', message: 'That lead no longer exists.' });
  res.json({ ok: true, deleted });
}));

router.delete('/leads', asyncRoute(async (req, res) => {
  const all = req.body?.all === true;
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : [])
    .map((id) => String(id))
    .filter((id) => mongoose.isValidObjectId(id));
  if (!all && !ids.length) {
    return res.status(400).json({ error: 'no_leads_selected', message: 'Select at least one lead to delete.' });
  }
  const deleted = await deleteLeadsByFilter(all ? {} : { _id: { $in: ids } });
  res.json({ ok: true, deleted });
}));

// ---------------------------------------------------------------------------
// Outreach message variants (CRUD)
// ---------------------------------------------------------------------------
router.get('/variants', asyncRoute(async (req, res) => {
  res.json({ items: await listVariants() });
}));

router.post('/variants', asyncRoute(async (req, res) => {
  const variant = await createVariant({
    key: req.body?.key,
    label: req.body?.label,
    text: req.body?.text,
  });
  res.status(201).json({ ok: true, variant });
}));

router.put('/variants/:key', asyncRoute(async (req, res) => {
  const result = await updateVariant(req.params.key, {
    key: req.body?.key,
    label: req.body?.label,
    text: req.body?.text,
  });
  res.json({ ok: true, ...result });
}));

router.delete('/variants/:key', asyncRoute(async (req, res) => {
  const result = await deleteVariant(req.params.key);
  res.json({ ok: true, ...result });
}));

// ---------------------------------------------------------------------------
// Conversations (read-only, live from Telegram)
// ---------------------------------------------------------------------------
router.get('/conversations/accounts', asyncRoute(async (req, res) => {
  res.json(await listConversationAccounts());
}));

router.get('/conversations/list', asyncRoute(async (req, res) => {
  const accountId = String(req.query.accountId || '').trim();
  if (!accountId) return res.status(400).json({ error: 'account_id_required' });
  res.json(await listAccountConversations(accountId));
}));

// Chats whose latest message is a reply from the lead (across all accounts).
router.get('/conversations/replies', asyncRoute(async (req, res) => {
  res.json(await listLeadReplies({ page: req.query.page, limit: req.query.limit }));
}));

router.get('/conversations/messages', asyncRoute(async (req, res) => {
  const accountId = String(req.query.accountId || '').trim();
  const peerId = String(req.query.peerId || '').trim();
  const accessHash = req.query.accessHash ? String(req.query.accessHash).trim() : null;
  if (!accountId || !peerId) return res.status(400).json({ error: 'account_and_peer_required' });
  res.json(await getConversationMessages({ accountId, peerId, accessHash, limit: req.query.limit }));
}));

// Force-pull one conversation from Telegram (near-real-time refresh of the
// chat the dashboard is currently showing).
router.post('/conversations/refresh', asyncRoute(async (req, res) => {
  const accountId = String(req.body?.accountId || '').trim();
  const peerId = String(req.body?.peerId || '').trim();
  if (!accountId || !peerId) return res.status(400).json({ error: 'account_and_peer_required' });
  res.json(await refreshConversation({ accountId, peerId }));
}));

router.get('/conversations/media', asyncRoute(async (req, res) => {
  const accountId = String(req.query.accountId || '').trim();
  const peerId = String(req.query.peerId || '').trim();
  const accessHash = req.query.accessHash ? String(req.query.accessHash).trim() : null;
  const messageId = String(req.query.messageId || '').trim();
  if (!accountId || !peerId || !messageId) return res.status(400).json({ error: 'missing_media_params' });

  const media = await getMessageMedia({ accountId, peerId, accessHash, messageId });
  if (!media?.buffer) return res.status(404).json({ error: 'media_not_found' });

  res.setHeader('Content-Type', media.mimeType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(media.fileName || 'media')}"`);
  res.send(media.buffer);
}));

router.get('/conversations/account-avatar', asyncRoute(async (req, res) => {
  const accountId = String(req.query.accountId || '').trim();
  if (!accountId) return res.status(400).json({ error: 'account_id_required' });

  const avatar = await getAccountAvatar(accountId);
  if (!avatar?.buffer?.length) return res.status(404).json({ error: 'avatar_not_found' });

  res.setHeader('Content-Type', avatar.mimeType || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.send(avatar.buffer);
}));

// Send a manual message (text / photo / voice note) from the conversation panel.
router.post('/conversations/send', asyncRoute(async (req, res) => {
  const accountId = String(req.body?.accountId || '').trim();
  const peerId = String(req.body?.peerId || '').trim();
  if (!accountId || !peerId) return res.status(400).json({ error: 'account_and_peer_required' });

  const result = await sendConversationMessage({
    accountId,
    peerId,
    accessHash: req.body?.accessHash ? String(req.body.accessHash) : null,
    kind: req.body?.kind || 'text',
    text: req.body?.text,
    mediaBase64: req.body?.mediaBase64,
    mimeType: req.body?.mimeType || null,
    fileName: req.body?.fileName || null,
    replyToMessageId: req.body?.replyToMessageId ?? null,
  });

  res.json(result);
}));

// Manually trigger a conversation sync (useful right after adding leads/accounts).
router.post('/conversations/sync', asyncRoute(async (req, res) => {
  const result = await runConversationSync();
  res.json(result);
}));

router.use('/datamoll', datamollRouter);

router.use((error, req, res, next) => {
  console.error('[API] error:', error.message);
  res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'internal_error', message: error.message });
});

export default router;
