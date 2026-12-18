import { Account, Purchase, PurchaseOrder, SendJob, Lead, Settings } from '../models/db.js';
import mongoose from 'mongoose';
import { PROVIDER_IDS } from '../config.js';
import { getProviderStates } from './providerService.js';
import { proxyPoolSummary, reassignUnboundAccounts } from './proxyService.js';
import { groupPhoneNumbersByCountry } from './phoneCountry.js';

export async function getSettings() {
  return Settings.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global' } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

function startOfDay(date = new Date()) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export async function getQuantityAnalytics() {
  const [total, byStatus, bySource, accounts] = await Promise.all([
    Account.countDocuments({}),
    Account.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Account.aggregate([{ $group: { _id: '$source', count: { $sum: 1 } } }]),
    Account.find({}, { number: 1, _id: 0 }).lean(),
  ]);

  return {
    total,
    byStatus: byStatus.map((row) => ({ status: row._id || 'active', count: row.count })),
    bySource: bySource.map((row) => ({ source: row._id || 'manual', count: row.count })),
    byCountry: groupPhoneNumbersByCountry(accounts.map((account) => account.number)),
  };
}

export async function getMetadataAnalytics() {
  const settings = await getSettings();
  const defaultLimit = Number(settings?.outreach?.defaultDailyLimit || 3);
  const riskThreshold = Number(settings?.outreach?.riskThresholdAbove || 5);

  const [total, withSession, withPassword, withUserId, withUsername, withCountry, withProxy, healthRows, risky] = await Promise.all([
    Account.countDocuments({}),
    Account.countDocuments({ session: { $ne: null } }),
    Account.countDocuments({ password: { $ne: null } }),
    Account.countDocuments({ userId: { $ne: null } }),
    Account.countDocuments({ username: { $ne: null } }),
    Account.countDocuments({ country: { $ne: null } }),
    Account.countDocuments({ 'proxy.bound': true }),
    Account.aggregate([{ $group: { _id: '$health.status', count: { $sum: 1 } } }]),
    Account.countDocuments({ $expr: { $gt: [{ $ifNull: ['$outreach.dailyLimit', defaultLimit] }, riskThreshold] } }),
  ]);

  return {
    total,
    completeness: {
      session: { have: withSession, missing: total - withSession },
      password: { have: withPassword, missing: total - withPassword },
      userId: { have: withUserId, missing: total - withUserId },
      username: { have: withUsername, missing: total - withUsername },
      country: { have: withCountry, missing: total - withCountry },
      proxy: { have: withProxy, missing: total - withProxy },
    },
    health: healthRows.map((row) => ({ status: row._id || 'unchecked', count: row.count })),
    riskyAccounts: risky,
    defaults: { defaultDailyLimit: defaultLimit, riskThresholdAbove: riskThreshold },
  };
}

export async function getOverview() {
  const [settings, quantity, metadata, providers, proxies, leads, jobs] = await Promise.all([
    getSettings(),
    getQuantityAnalytics(),
    getMetadataAnalytics(),
    getProviderStates(),
    proxyPoolSummary(),
    Lead.aggregate([
      { $match: { suppressFollowUps: { $ne: true } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
    SendJob.aggregate([
      { $match: { scheduleType: { $ne: 'master' } } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
  ]);

  const today = startOfDay();
  const [accountsSentToday, pendingJobs] = await Promise.all([
    SendJob.distinct('accountId', {
      scheduleType: { $ne: 'master' },
      status: 'sent',
      sentAt: { $gte: today },
    }),
    SendJob.countDocuments({ scheduleType: { $ne: 'master' }, status: 'pending' }),
  ]);

  return {
    settings: {
      outreach: settings.outreach,
      scheduler: settings.scheduler,
    },
    quantity,
    metadata,
    providers,
    proxies,
    outreach: {
      leads: leads.map((row) => ({ status: row._id || 'new', count: row.count })),
      jobs: jobs.map((row) => ({ status: row._id || 'pending', count: row.count })),
      accountsActiveToday: accountsSentToday.length,
      pendingJobs,
    },
  };
}

export async function listAccounts({ page = 1, limit = 25, country = null, provider = null, status = null, search = null } = {}) {
  const filter = {};
  if (country) filter.country = String(country).toUpperCase();
  if (provider && PROVIDER_IDS.includes(provider)) filter.provider = provider;
  if (status) {
    const statuses = String(status).split(',').map((s) => s.trim()).filter(Boolean);
    filter.status = statuses.length > 1 ? { $in: statuses } : statuses[0];
  }
  if (search) {
    const regex = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ number: regex }, { username: regex }, { userId: regex }];
  }

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
  const safePage = Math.max(1, Number(page) || 1);
  const [items, total] = await Promise.all([
    Account.find(filter)
      .sort({ createdAt: -1 })
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit)
      .lean(),
    Account.countDocuments(filter),
  ]);

  return {
    items: items.map((account) => ({
      id: String(account._id),
      number: account.number,
      username: account.username,
      userId: account.userId,
      source: account.source,
      provider: account.provider,
      country: account.country,
      status: account.status,
      hasSession: Boolean(account.session),
      hasPassword: Boolean(account.password),
      proxy: account.proxy?.bound
        ? { bound: true, host: account.proxy.host, port: account.proxy.port, country: account.proxy.country }
        : { bound: false },
      health: account.health,
      outreach: account.outreach,
      createdAt: account.createdAt,
    })),
    total,
    page: safePage,
    limit: safeLimit,
  };
}

export async function deleteAccounts(ids) {
  const list = Array.isArray(ids) ? ids : [ids];
  if (!list.length) return { deleted: 0 };
  const ObjectId = mongoose.Types.ObjectId;
  const objectIds = list
    .map((id) => {
      try {
        return new ObjectId(String(id));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  if (!objectIds.length) return { deleted: 0 };
  const result = await Account.deleteMany({ _id: { $in: objectIds } });
  const deleted = result.deletedCount || 0;
  const reassigned = deleted ? await reassignUnboundAccounts() : 0;
  return { deleted, reassigned };
}

// Remove every account Telegram has permanently restricted or banned, so a
// pool clogged with dead sessions can be flushed in one action.
export async function deleteBannedAccounts() {
  const banned = await Account.find({ status: 'banned' }, { _id: 1 }).lean();
  if (!banned.length) return { deleted: 0, reassigned: 0 };
  return deleteAccounts(banned.map((account) => String(account._id)));
}

export async function getOrders({ limit = 20 } = {}) {
  const orders = await PurchaseOrder.find({}).sort({ createdAt: -1 }).limit(Math.min(100, Number(limit) || 20)).lean();
  const purchases = await Purchase.find({}).sort({ createdAt: -1 }).limit(50).lean();
  return {
    orders: orders.map((order) => ({
      id: String(order._id),
      requested: order.requested,
      allocation: order.allocation,
      totalCost: order.totalCost,
      status: order.status,
      autoProvider: order.autoProvider,
      forcedProvider: order.forcedProvider,
      attempts: order.attempts,
      results: order.results,
      createdAt: order.createdAt,
      completedAt: order.completedAt,
    })),
    recentPurchases: purchases.map((purchase) => ({
      id: String(purchase._id),
      provider: purchase.provider,
      phone: purchase.phone,
      country: purchase.country,
      status: purchase.telegram?.status,
      username: purchase.telegram?.username,
      createdAt: purchase.createdAt,
    })),
  };
}
