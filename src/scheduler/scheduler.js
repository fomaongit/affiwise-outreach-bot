import { randomUUID } from 'node:crypto';
import { Account, Lead, SendJob, SchedulerState } from '../models/db.js';
import { getSettings } from '../services/accountService.js';
import { startReplyWorker, stopReplyWorker } from '../workers/replyWorker.js';
import { runHealthChecks, runDueRestrictionChecks } from '../services/healthCheck.js';
import { createClient, sleep } from '../helpers/telegram.js';
import { sendFollowUp, isLeadUnreachableError } from '../services/outreachService.js';
import { FOLLOWUP_DELAYS } from '../services/outreachTemplates.js';
import { canDispatchScheduledLead } from './replyJobState.js';
import { buildSentCounterUpdate } from './sendCounterUpdate.js';
import { getDailyMessageCapacity, getRemainingDailyMessageLimit } from './dailyLimits.js';
import { manualStartReschedulePlan } from './manualStartReschedule.js';
import { checkProxyHealth } from '../services/proxyService.js';
import { config } from '../config.js';

const INSTANCE_ID = randomUUID();
const LOCK_TTL_MS = 90_000;
const TICK_MS = 60_000;
const BOOT_GRACE_MS = 10 * 60 * 1000;

let tickTimer = null;
let healthTimer = null;
let proxyHealthTimer = null;
let outreachHandler = null;
let running = false;
let lockHeldLocally = false;

export function isSchedulerRunning() {
  return running;
}

export async function getSchedulerModes() {
  const state = await SchedulerState.findOne({ key: 'outreach' }, {
    outreachEnabled: 1,
    masterSchedulerEnabled: 1,
    outreachAutoPaused: 1,
    autoPausedReason: 1,
  }).lean();
  return {
    outreachEnabled: Boolean(state?.outreachEnabled),
    masterSchedulerEnabled: Boolean(state?.masterSchedulerEnabled),
    outreachAutoPaused: Boolean(state?.outreachAutoPaused),
    autoPausedReason: state?.autoPausedReason || null,
  };
}

export async function setSchedulerMode(mode, enabled) {
  const field = mode === 'master' ? 'masterSchedulerEnabled' : 'outreachEnabled';
  const update = { $set: { [field]: Boolean(enabled) } };
  // A manual start/stop always clears the auto-pause marker, so the scheduler
  // never silently re-enables itself against the operator's intent.
  if (mode === 'outreach') {
    update.$set.outreachAutoPaused = false;
    update.$set.autoPausedAt = null;
    update.$set.autoPausedReason = null;
  }
  const state = await SchedulerState.findOneAndUpdate(
    { key: 'outreach' },
    update,
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  let manualReschedule = null;
  if (mode === 'master' && enabled) await rescheduleOverdueMaster(new Date());
  // A manual outreach start does not wait for the next 24h cycle: when there is
  // still a useful slice of the day left and enough healthy accounts, rebuild
  // the queue and spread the sends over the remaining hours so unchatted leads
  // still get a first message today. Runs before startScheduler so the fresh
  // plan is in place before the boot tick reads it.
  if (mode === 'outreach' && enabled) {
    manualReschedule = await rescheduleOnOutreachStart({ now: new Date() }).catch((error) => {
      console.error('[SCHEDULER] manual-start reschedule failed:', error.message);
      return { rescheduled: false, reason: 'error' };
    });
  }
  if (state.outreachEnabled || state.masterSchedulerEnabled) startScheduler();
  else stopScheduler();
  return {
    outreachEnabled: Boolean(state.outreachEnabled),
    masterSchedulerEnabled: Boolean(state.masterSchedulerEnabled),
    outreachAutoPaused: Boolean(state.outreachAutoPaused),
    autoPausedReason: state.autoPausedReason || null,
    manualReschedule,
  };
}

// Automatically pause outreach because no account can send (all restricted,
// banned or otherwise unusable). The scheduler keeps ticking so it can detect
// the recovery and resume by itself.
export async function autoPauseOutreach(reason = 'no-usable-accounts') {
  const state = await SchedulerState.findOneAndUpdate(
    { key: 'outreach' },
    { $set: { outreachEnabled: false, outreachAutoPaused: true, autoPausedAt: new Date(), autoPausedReason: reason } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
  console.log(`[SCHEDULER] auto-paused outreach (${reason}) — will resume when an account recovers`);
  return state;
}

// Undo an automatic pause once an account is usable again.
export async function autoResumeOutreach() {
  const state = await SchedulerState.findOneAndUpdate(
    { key: 'outreach' },
    { $set: { outreachEnabled: true, outreachAutoPaused: false, autoPausedAt: null, autoPausedReason: null } },
    { new: true }
  );
  startScheduler();
  console.log('[SCHEDULER] auto-resumed outreach — an account is active again');
  return state;
}

async function rescheduleOverdueMaster(now) {
  const overdue = await SendJob.find(
    { scheduleType: 'master', status: 'pending', scheduledAt: { $lte: now } },
    { _id: 1, accountId: 1, leadId: 1 }
  ).sort({ scheduledAt: 1 }).lean();
  const nextByAccount = new Map();
  for (const job of overdue) {
    const offset = (nextByAccount.get(job.accountId) || 0) + 1;
    nextByAccount.set(job.accountId, offset);
    const scheduledAt = new Date(now.getTime() + offset * 60_000);
    await SendJob.updateOne({ _id: job._id, status: 'pending' }, { $set: { scheduledAt } });
    await Lead.updateOne(
      { _id: job.leadId, status: 'scheduled', assignedAccountId: job.accountId },
      { $set: { scheduledAt } }
    );
  }
  for (const [accountId] of nextByAccount) {
    const jobs = await SendJob.find(
      { accountId, scheduleType: 'master', status: 'pending' },
      { scheduledAt: 1 }
    ).lean();
    if (jobs.length) {
      await Account.updateOne(
        { _id: accountId, 'masterSchedule.enabled': true },
        { $set: { 'masterSchedule.expiresAt': new Date(Math.max(...jobs.map((job) => job.scheduledAt.getTime())) + 5 * 60_000) } }
      );
    }
  }
}

export async function restoreScheduler() {
  const modes = await getSchedulerModes();
  await reconcileDailyPlanIfNeeded().catch((error) => {
    console.error('[SCHEDULER] daily plan reconciliation failed:', error.message);
  });
  // A scheduler left auto-paused must keep ticking so it can resume itself.
  if (modes.outreachEnabled || modes.masterSchedulerEnabled || modes.outreachAutoPaused) startScheduler();
  else startReplyWorker();
  return modes;
}

export function setOutreachHandler(handler) {
  outreachHandler = handler;
}

async function acquireLock() {
  if (lockHeldLocally) return null;
  const now = new Date();
  const expires = new Date(now.getTime() + LOCK_TTL_MS);
  const doc = await SchedulerState.findOneAndUpdate(
    {
      key: 'outreach',
      $or: [{ lockOwner: null }, { lockExpiresAt: { $lt: now } }, { lockOwner: INSTANCE_ID }],
    },
    { $set: { lockOwner: INSTANCE_ID, lockExpiresAt: expires, lastTickAt: now } },
    { new: true }
  );
  if (doc) lockHeldLocally = true;
  return doc;
}

async function releaseLock(state) {
  try {
    await SchedulerState.updateOne(
      { _id: state._id, lockOwner: INSTANCE_ID },
      { $set: { lockOwner: null, lockExpiresAt: null } }
    );
  } finally {
    lockHeldLocally = false;
  }
}

function cycleIdFor(date, cycleHours) {
  const windowMs = Math.max(1, cycleHours) * 60 * 60 * 1000;
  return String(Math.floor(date.getTime() / windowMs));
}

function endOfLocalDay(date) {
  const copy = new Date(date);
  copy.setHours(24, 0, 0, 0);
  return copy;
}

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function spreadSchedule(count, fromMs, untilMs) {
  const span = Math.max(0, untilMs - fromMs);
  const step = span / (count + 1);
  return Array.from({ length: count }, (_, index) => new Date(fromMs + step * (index + 1)));
}

async function releaseLeads(jobs) {
  const releases = jobs.filter((job) => job.leadId && job.accountId);
  if (!releases.length) return;
  await Lead.bulkWrite(releases.map((job) => ({
    updateOne: {
      filter: {
        _id: job.leadId,
        status: 'scheduled',
        assignedAccountId: String(job.accountId),
      },
      update: { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } },
    },
  })));
}

async function rolloverExpiredJobs(currentCycleId) {
  const stale = await SendJob.find({
    status: 'pending',
    scheduleType: { $ne: 'master' },
    cycleId: { $ne: currentCycleId },
  }).lean();
  if (!stale.length) return 0;
  await SendJob.updateMany({ _id: { $in: stale.map((job) => job._id) } }, { $set: { status: 'skipped', lastError: 'cycle-rollover' } });
  await releaseLeads(stale);
  return stale.length;
}

async function expireMasterSchedules(now = new Date()) {
  const configured = await Account.find(
    { 'masterSchedule.enabled': true },
    { masterSchedule: 1, updatedAt: 1 }
  ).lean();
  let expiredCount = 0;
  for (const account of configured) {
    const pending = await SendJob.find({
      accountId: String(account._id),
      scheduleType: 'master',
      status: 'pending',
    }, { _id: 1, leadId: 1, scheduledAt: 1 }).lean();

    if (!pending.length) {
      const recentlyConfigured = account.updatedAt
        && now.getTime() - new Date(account.updatedAt).getTime() < 30_000;
      if (recentlyConfigured) continue;
      await Account.updateOne(
        { _id: account._id, 'masterSchedule.enabled': true },
        { $set: { masterSchedule: { enabled: false, expiresAt: null, slots: [] } } }
      );
      expiredCount += 1;
      continue;
    }

    let expiresAt = account.masterSchedule?.expiresAt;
    if (!expiresAt) {
      expiresAt = new Date(Math.max(...pending.map((job) => job.scheduledAt.getTime())) + 5 * 60_000);
      await Account.updateOne(
        { _id: account._id, 'masterSchedule.enabled': true },
        { $set: { 'masterSchedule.expiresAt': expiresAt } }
      );
    }

    if (new Date(expiresAt) <= now) {
      await SendJob.updateMany(
        { _id: { $in: pending.map((job) => job._id) }, status: 'pending' },
        { $set: { status: 'skipped', lastError: 'master-schedule-expired' } }
      );
      await Lead.updateMany(
        {
          _id: { $in: pending.map((job) => job.leadId) },
          status: 'scheduled',
          assignedAccountId: String(account._id),
        },
        { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
      );
      await Account.updateOne(
        { _id: account._id, 'masterSchedule.enabled': true },
        { $set: { masterSchedule: { enabled: false, expiresAt: null, slots: [] } } }
      );
      expiredCount += 1;
    }
  }
  return expiredCount;
}

async function disableIdleMasterScheduler() {
  if (await SendJob.exists({ scheduleType: 'master', status: 'pending' })) return false;
  const update = await SchedulerState.updateOne(
    { key: 'outreach', masterSchedulerEnabled: true },
    { $set: { masterSchedulerEnabled: false } }
  );
  if (!update.modifiedCount) return false;

  // A configuration may be saved while the last job is being completed.
  if (await SendJob.exists({ scheduleType: 'master', status: 'pending' })) {
    await SchedulerState.updateOne(
      { key: 'outreach', masterSchedulerEnabled: false },
      { $set: { masterSchedulerEnabled: true } }
    );
    return false;
  }
  return true;
}

export async function buildDailyPlan(cycleId) {
  const settings = await getSettings();
  const defaultLimit = Math.max(1, Number(settings?.outreach?.defaultDailyLimit || 3));

  const accounts = await Account.find({
    session: { $ne: null },
    status: 'active',
    outreachOnHold: { $ne: true },
    'masterSchedule.enabled': { $ne: true },
    'proxy.bound': true,
    'proxy.proxyKey': { $ne: null },
  }).lean();
  if (!accounts.length) return { created: 0, target: 0 };

  const sentRows = await SendJob.aggregate([
    {
      $match: {
        cycleId,
        scheduleType: { $ne: 'master' },
        status: 'sent',
      },
    },
    { $group: { _id: '$accountId', count: { $sum: 1 } } },
  ]);
  const sentByAccount = new Map(sentRows.map((row) => [row._id, row.count]));
  const capacity = new Map();
  for (const account of accounts) {
    const accountId = String(account._id);
    capacity.set(
      accountId,
      getRemainingDailyMessageLimit(account, defaultLimit, sentByAccount.get(accountId) || 0)
    );
  }

  const target = getDailyMessageCapacity(accounts, defaultLimit, sentByAccount);
  if (!target) return { created: 0, target };
  const leads = shuffle(await Lead.find({ status: 'new', manualScheduleOnly: { $ne: true } }).limit(target).lean());
  if (!leads.length) return { created: 0, target };

  // Build one slot per (account, daily send). Group slots by proxy and merge the
  // groups round-robin so that two accounts sharing a proxy never fire
  // back-to-back — each proxy's sends end up spread across the day rather than
  // bursting together from the same exit IP.
  const slotsByProxy = new Map();
  for (const account of accounts) {
    const key = account.proxy?.proxyKey || String(account._id);
    if (!slotsByProxy.has(key)) slotsByProxy.set(key, []);
    const count = capacity.get(String(account._id)) || 0;
    for (let i = 0; i < count; i += 1) slotsByProxy.get(key).push({ accountId: String(account._id), country: account.country });
  }
  const proxyGroups = [...slotsByProxy.values()];
  const orderedSlots = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const group of proxyGroups) {
      const slot = group.shift();
      if (slot) {
        orderedSlots.push(slot);
        progressed = true;
      }
    }
  }
  if (!orderedSlots.length) return { created: 0, target };

  const now = new Date();
  const dayEnd = endOfLocalDay(now);
  const times = spreadSchedule(orderedSlots.length, now.getTime(), dayEnd.getTime());

  // Assign leads to slots, preferring a lead whose country matches the account.
  const remaining = [...leads];
  const takeLeadForCountry = (country) => {
    const cc = String(country || 'unknown').toUpperCase();
    let idx = remaining.findIndex((l) => String(l.country || 'unknown').toUpperCase() === cc);
    if (idx === -1) idx = 0;
    return remaining.splice(idx, 1)[0];
  };

  const jobs = [];
  for (let index = 0; index < orderedSlots.length; index += 1) {
    const lead = takeLeadForCountry(orderedSlots[index].country);
    if (!lead) break;
    jobs.push({
      cycleId,
      accountId: orderedSlots[index].accountId,
      leadId: String(lead._id),
      country: lead.country || null,
      scheduledAt: times[index],
      status: 'pending',
    });
  }

  if (!jobs.length) return { created: 0, target };

  // Re-check account mode before claiming leads: a master schedule or hold may
  // have been applied while this daily plan was being assembled.
  const accountIds = [...new Set(jobs.map((job) => job.accountId))];
  const eligibleAccounts = await Account.find(
    {
      _id: { $in: accountIds },
      status: 'active',
      outreachOnHold: { $ne: true },
      'masterSchedule.enabled': { $ne: true },
      'proxy.bound': true,
      'proxy.proxyKey': { $ne: null },
    },
    { _id: 1 }
  ).lean();
  const eligibleAccountIds = new Set(eligibleAccounts.map((account) => String(account._id)));
  const eligibleJobs = jobs.filter((job) => eligibleAccountIds.has(job.accountId));
  if (!eligibleJobs.length) return { created: 0, target };

  // Atomically claim only leads that remain unengaged. This avoids racing with
  // an explicit master-schedule selection.
  const claimedJobs = [];
  for (const job of eligibleJobs) {
    const claim = await Lead.updateOne(
      { _id: job.leadId, status: 'new' },
      {
        $set: {
          status: 'scheduled',
          assignedAccountId: job.accountId,
          scheduledAt: job.scheduledAt,
        },
      }
    );
    if (claim.modifiedCount === 1) claimedJobs.push(job);
  }
  if (!claimedJobs.length) return { created: 0, target };

  let createdJobs;
  try {
    createdJobs = await SendJob.insertMany(claimedJobs);
  } catch (error) {
    await SendJob.bulkWrite(claimedJobs.map((job) => ({
      updateOne: {
        filter: {
          cycleId,
          accountId: job.accountId,
          leadId: job.leadId,
          status: 'pending',
          scheduleType: { $ne: 'master' },
        },
        update: { $set: { status: 'skipped', lastError: 'automatic-plan-creation-failed' } },
      },
    }))).catch(() => {});
    await releaseLeads(claimedJobs);
    throw error;
  }

  // A master plan can be saved between the first re-check and insertMany.
  // Cancel any automatic job that lost that race and return its lead to the pool.
  const stillEligible = await Account.find(
    {
      _id: { $in: [...new Set(claimedJobs.map((job) => job.accountId))] },
      status: 'active',
      outreachOnHold: { $ne: true },
      'masterSchedule.enabled': { $ne: true },
      'proxy.bound': true,
      'proxy.proxyKey': { $ne: null },
    },
    { _id: 1 }
  ).lean();
  const stillEligibleIds = new Set(stillEligible.map((account) => String(account._id)));
  const racedJobs = createdJobs.filter((job) => !stillEligibleIds.has(job.accountId));
  if (racedJobs.length) {
    await SendJob.updateMany(
      { _id: { $in: racedJobs.map((job) => job._id) }, status: 'pending' },
      { $set: { status: 'skipped', lastError: 'account-mode-changed-during-planning' } }
    );
    await releaseLeads(racedJobs);
  }

  return { created: createdJobs.length - racedJobs.length, target };
}

async function replacePendingDailyPlan(cycleId) {
  const pending = await SendJob.find(
    { status: 'pending', scheduleType: { $ne: 'master' } },
    { accountId: 1, leadId: 1 }
  ).lean();
  if (pending.length) {
    await SendJob.updateMany(
      { _id: { $in: pending.map((job) => job._id) }, status: 'pending' },
      { $set: { status: 'skipped', lastError: 'daily-plan-rebuilt' } }
    );
    await releaseLeads(pending);
  }
  return buildDailyPlan(cycleId);
}

export async function reconcileDailyPlanIfNeeded() {
  const state = await acquireLock();
  if (!state) return { skipped: 'locked' };

  try {
    const settings = await getSettings();
    const now = new Date();
    const cycleHours = Math.max(1, Number(settings?.scheduler?.cycleHours || 24));
    const cycleId = cycleIdFor(now, cycleHours);
    const dailyLimit = Math.max(1, Number(settings?.outreach?.defaultDailyLimit || 3));
    const hasExistingPlan = Boolean(state.currentCycleId || state.outreachEnabled);

    if (!hasExistingPlan && state.lastPlannedDefaultDailyLimit == null) {
      return { skipped: 'no-existing-plan' };
    }
    if (state.currentCycleId === cycleId && state.lastPlannedDefaultDailyLimit === dailyLimit) {
      return { reconciled: false, cycleId };
    }

    await expireMasterSchedules(now);
    if (state.currentCycleId !== cycleId) {
      await rolloverExpiredJobs(cycleId);
      state.cycleStartedAt = now;
    }
    const plan = await replacePendingDailyPlan(cycleId);
    state.currentCycleId = cycleId;
    state.lastPlannedDefaultDailyLimit = dailyLimit;
    await state.save();
    return { ...plan, cycleId, reconciled: true };
  } finally {
    await releaseLock(state);
  }
}

export async function rebuildDailyPlan(updateSettings = async () => {}) {
  const state = await acquireLock();
  if (!state) return { skipped: 'scheduler-busy' };

  try {
    await updateSettings();
    const now = new Date();
    const settings = await getSettings();
    const cycleHours = Math.max(1, Number(settings?.scheduler?.cycleHours || 24));
    const cycleId = cycleIdFor(now, cycleHours);

    await expireMasterSchedules(now);
    if (state.currentCycleId !== cycleId) {
      await rolloverExpiredJobs(cycleId);
      state.currentCycleId = cycleId;
      state.cycleStartedAt = now;
    }

    const plan = await replacePendingDailyPlan(cycleId);
    state.lastPlannedDefaultDailyLimit = Math.max(1, Number(settings?.outreach?.defaultDailyLimit || 3));
    await state.save();
    const queued = await SendJob.countDocuments({
      cycleId,
      scheduleType: { $ne: 'master' },
      status: 'pending',
    });
    return {
      ...plan,
      cycleId,
      queued,
      dailyLimit: Math.max(1, Number(settings?.outreach?.defaultDailyLimit || 3)),
    };
  } finally {
    await releaseLock(state);
  }
}

// Triggered by a manual outreach start. Rebuilds the daily plan so the remaining
// hours are used: existing pending jobs are released, fresh slots are spread
// from now until the end of the local day, and unchatted ("new") leads are
// queued into them. Returns a report the dashboard can surface immediately.
// The "should we bother?" decision lives in ./manualStartReschedule.js.
export async function rescheduleOnOutreachStart({ now = new Date() } = {}) {
  const minutesLeft = Math.floor((endOfLocalDay(now).getTime() - now.getTime()) / 60_000);
  const healthyAccounts = await Account.countDocuments({
    status: 'active',
    session: { $ne: null },
    outreachOnHold: { $ne: true },
    'proxy.bound': true,
    'proxy.proxyKey': { $ne: null },
  });

  const decision = manualStartReschedulePlan({ minutesLeft, healthyAccounts });
  if (!decision.rescheduled) return decision;

  let plan = await rebuildDailyPlan();
  // A tick may be holding the plan lock; give it a moment and try once more so a
  // manual start never silently skips the reschedule.
  if (plan.skipped === 'scheduler-busy') {
    await sleep(1_500);
    plan = await rebuildDailyPlan();
  }
  return {
    ...decision,
    rescheduled: !plan.skipped,
    skipped: plan.skipped || null,
    queued: plan.queued ?? 0,
    created: plan.created ?? 0,
    target: plan.target ?? 0,
  };
}

export async function rescheduleUnattended({ now = new Date() } = {}) {
  // Only jobs that already missed their slot (came due while unattended) are
  // re-spread. Jobs still scheduled in the near future are left alone so a
  // freshly built plan is not reshuffled on the boot tick.
  const pending = await SendJob.find({
    status: 'pending',
    scheduleType: { $ne: 'master' },
    scheduledAt: { $lte: now },
  })
    .sort({ scheduledAt: 1 })
    .lean();
  if (!pending.length) return { rescheduled: 0 };

  const dayEnd = endOfLocalDay(now);
  const from = Math.max(now.getTime(), now.getTime() + BOOT_GRACE_MS);
  const until = dayEnd.getTime();

  if (until - from < 60_000) {
    await SendJob.updateMany({ _id: { $in: pending.map((job) => job._id) } }, { $set: { status: 'skipped', lastError: 'no-window-today' } });
    await releaseLeads(pending);
    return { rescheduled: 0, skipped: pending.length };
  }

  const times = spreadSchedule(pending.length, from, until);
  for (let index = 0; index < pending.length; index += 1) {
    await SendJob.updateOne({ _id: pending[index]._id }, { $set: { scheduledAt: times[index], status: 'pending' } });
    await Lead.updateOne({ _id: pending[index].leadId }, { $set: { scheduledAt: times[index] } });
  }
  return { rescheduled: pending.length };
}

async function dispatchDue({ outreachEnabled, masterSchedulerEnabled }) {
  const scheduleTypes = [];
  if (outreachEnabled) scheduleTypes.push({ scheduleType: { $ne: 'master' } });
  if (masterSchedulerEnabled) scheduleTypes.push({ scheduleType: 'master' });
  if (!scheduleTypes.length) return { dispatched: 0, sent: 0, failed: 0 };

  const now = new Date();
  const due = await SendJob.find({
    status: 'pending',
    scheduledAt: { $lte: now },
    $or: scheduleTypes,
  }).sort({ scheduledAt: 1 }).limit(50);
  if (!due.length) return { dispatched: 0, sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;
  for (const job of due) {
    const currentJob = await SendJob.findOne({ _id: job._id, status: 'pending' }, { scheduledAt: 1 }).lean();
    if (!currentJob || currentJob.scheduledAt > new Date()) continue;

    const currentModes = await SchedulerState.findOne(
      { key: 'outreach' },
      { outreachEnabled: 1, masterSchedulerEnabled: 1 }
    ).lean();
    const stillEnabled = job.scheduleType === 'master'
      ? currentModes?.masterSchedulerEnabled
      : currentModes?.outreachEnabled;
    if (!stillEnabled) continue;

    const account = await Account.findById(job.accountId);
    const lead = await Lead.findById(job.leadId);
    if (!account || !lead) {
      job.status = 'skipped';
      job.lastError = 'missing-account-or-lead';
      await job.save();
      continue;
    }
    if (!canDispatchScheduledLead(lead)) {
      job.status = 'skipped';
      job.lastError = 'lead-no-longer-scheduled';
      await job.save();
      continue;
    }
    if (account.outreachOnHold) continue;
    if (job.scheduleType === 'master' && now.getTime() - job.scheduledAt.getTime() > 5 * 60_000) {
      job.status = 'skipped';
      job.lastError = 'master-schedule-expired';
      await job.save();
      await Lead.updateOne(
        { _id: lead._id, status: 'scheduled', assignedAccountId: String(account._id) },
        { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
      ).catch(() => {});
      continue;
    }
    if (
      account.status !== 'active'
      || !account.proxy?.bound
      || !account.proxy?.proxyKey
    ) {
      job.status = 'skipped';
      job.lastError = 'account-inactive-or-unbound';
      await job.save();
      await Lead.updateOne(
        { _id: lead._id, status: 'scheduled', assignedAccountId: String(account._id) },
        { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
      ).catch(() => {});
      continue;
    }
    if (!outreachHandler) {
      job.status = 'skipped';
      job.lastError = 'outreach-handler-not-registered';
      await job.save();
      continue;
    }
    let deliveryRecorded = false;
    try {
      const result = await outreachHandler({ job, account, lead });
      if (result?.skipped) {
        job.status = 'skipped';
        job.attempts += 1;
        job.lastError = result.reason || 'skipped';
        await job.save();
        await Lead.updateOne(
          { _id: lead._id, status: 'scheduled', assignedAccountId: String(account._id) },
          { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
        ).catch(() => {});

        if (result.quarantine) {
          // Spam-restricted (PEER_FLOOD): stop this account immediately so it
          // does not drag its proxy neighbours down, and free the lead so a
          // healthy account can pick it up on the next cycle.
          await Account.updateOne(
            { _id: account._id },
            {
              $set: {
                status: 'limited',
                'health.status': 'bad',
                'health.reason': result.reason,
                'health.checkedAt': new Date(),
                'outreach.risky': true,
              },
            }
          ).catch(() => {});
          await Lead.updateOne(
            { _id: lead._id, status: 'scheduled' },
            { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
          ).catch(() => {});
          console.warn(`[QUARANTINE] account ${account._id} (${account.number}) -> ${result.reason}`);
        }
        continue;
      }
      job.status = 'sent';
      const sentAt = new Date();
      job.sentAt = sentAt;
      job.attempts += 1;
      await job.save();
      deliveryRecorded = true;

      lead.status = 'sent';
      lead.scheduleType = job.scheduleType === 'master' ? 'master' : 'automatic';
      // First DM only — never overwrite sentAt on a later job for the same lead.
      if (!lead.sentAt) lead.sentAt = sentAt;
      lead.delivered = true;
      if (!lead.sequenceStep || lead.sequenceStep < 1) lead.sequenceStep = 1;
      lead.sentByAccountId = String(account._id);
      if (result?.text) lead.lastMessageText = result.text;
      if (result?.messageId != null) lead.lastOutboundMessageId = result.messageId;
      await lead.save().catch((error) => {
        console.error(`[SCHEDULER] sent job ${job._id}, but lead tracking failed:`, error.message);
      });

      await Account.updateOne(
        { _id: account._id },
        buildSentCounterUpdate(account, sentAt)
      ).catch((error) => {
        console.error(`[SCHEDULER] sent job ${job._id}, but account counters failed:`, error.message);
      });
      sent += 1;
    } catch (error) {
      if (deliveryRecorded) {
        console.error(`[SCHEDULER] sent job ${job._id}, but post-send tracking failed:`, error.message);
        sent += 1;
        continue;
      }
      job.status = 'failed';
      job.attempts += 1;
      job.lastError = error.message;
      await job.save();
      failed += 1;
    }
  }
  return { dispatched: due.length, sent, failed };
}

// Send follow-ups to leads that have not replied within the cadence window.
// Follow-up 1: 3 days after message 1 (sentAt).
// Follow-up 2: 4 days after follow-up 1 (followup1SentAt).
// After follow-up 2 is sent, the lead is marked `no_response` (no more outreach).
async function processFollowUps() {
  const now = new Date();
  const followup1Cutoff = new Date(now.getTime() - FOLLOWUP_DELAYS.afterMessage1Ms);
  const followup2Cutoff = new Date(now.getTime() - FOLLOWUP_DELAYS.afterFollowUp1Ms);

  const eligible = await Lead.find({
    status: 'sent',
    suppressFollowUps: { $ne: true },
    assignedAccountId: { $ne: null },
    $or: [
      { sequenceStep: 1, sentAt: { $lt: followup1Cutoff } },
      { sequenceStep: 2, followup1SentAt: { $lt: followup2Cutoff } },
    ],
  }).lean();

  if (!eligible.length) return { checked: 0, sent: 0 };

  // Group by account so we reuse one connection per account.
  const byAccount = new Map();
  for (const lead of eligible) {
    if (!byAccount.has(lead.assignedAccountId)) byAccount.set(lead.assignedAccountId, []);
    byAccount.get(lead.assignedAccountId).push(lead);
  }

  let sent = 0;
  for (const [accountId, leads] of byAccount) {
    const account = await Account.findById(accountId).lean();
    if (!account?.session || account.status !== 'active' || account.outreachOnHold || !account.proxy?.bound) {
      console.warn(`[FOLLOWUP] account ${accountId} unavailable; skipping ${leads.length} lead(s)`);
      continue;
    }

    const proxyConfig = account.proxy?.bound
      ? {
          host: account.proxy.host,
          port: account.proxy.port,
          username: account.proxy.username,
          password: account.proxy.password,
          socksType: 5,
        }
      : null;

    const client = createClient(account.session, String(account._id), proxyConfig);
    try {
      await client.connect();
      for (const lead of leads) {
        const step = lead.sequenceStep === 1 ? 1 : 2;
        try {
          const result = await sendFollowUp(client, lead, step);
          if (result?.skipped) {
            console.warn(`[FOLLOWUP] lead ${lead._id} skipped: ${result.reason}`);
            continue;
          }
          const nowTs = new Date();
          const update = {
            $set: {
              sequenceStep: step === 1 ? 2 : 3,
              lastOutboundMessageId: result.messageId,
              lastMessageText: result.text,
              ...(step === 1
                ? { followup1SentAt: nowTs }
                : { followup2SentAt: nowTs, ignoredAt: nowTs, status: 'no_response' }),
            },
          };
          await Lead.updateOne(
            {
              _id: lead._id,
              status: 'sent',
              sequenceStep: lead.sequenceStep,
              replyReceivedAt: null,
            },
            update
          );
          sent += 1;
          await sleep(500);
        } catch (error) {
          if (isLeadUnreachableError(error)) {
            // Blocked us (or the peer is gone) after the first DM: the cadence
            // cannot complete, so close the lead as ignored with no reply.
            const nowTs = new Date();
            await Lead.updateOne(
              { _id: lead._id, replyReceivedAt: null },
              { $set: { ignoredAt: nowTs, status: 'no_response' } }
            ).catch(() => {});
            console.warn(`[FOLLOWUP] lead ${lead._id} unreachable; closed as ignored`);
          } else {
            console.error(`[FOLLOWUP] lead ${lead._id} step ${step} failed:`, error.message);
          }
        }
      }
    } catch (error) {
      console.error(`[FOLLOWUP] account ${accountId} connect failed:`, error.message);
    } finally {
      await client.disconnect().catch(() => {});
    }
  }

  if (sent) console.log(`[FOLLOWUP] sent ${sent} follow-up(s)`);
  return { checked: eligible.length, sent };
}

export async function runSchedulerTick({ boot = false } = {}) {
  const state = await acquireLock();
  if (!state) return { skipped: 'locked' };

  try {
    const modes = {
      outreachEnabled: Boolean(state.outreachEnabled),
      masterSchedulerEnabled: Boolean(state.masterSchedulerEnabled),
      outreachAutoPaused: Boolean(state.outreachAutoPaused),
    };
    if (!modes.outreachEnabled && !modes.masterSchedulerEnabled && !modes.outreachAutoPaused) {
      return { skipped: 'both-schedulers-stopped', ...modes };
    }

    const settings = await getSettings();
    const now = new Date();
    let cycleId = state.currentCycleId;
    await expireMasterSchedules(now);

    // Accounts whose temporary restriction release date has passed: confirm the
    // lift with a single /start and rewind them to active as soon as it's due.
    await runDueRestrictionChecks({ now }).catch((error) => console.error('[HEALTH] release-date check failed:', error.message));

    // Auto pause/resume: outreach pauses itself when no account can send and
    // resumes on its own once one recovers (a manual stop is left untouched).
    if (modes.outreachEnabled || modes.outreachAutoPaused) {
      const [totalAccounts, activeAccounts] = await Promise.all([
        Account.countDocuments({ session: { $ne: null } }),
        Account.countDocuments({ status: 'active', session: { $ne: null } }),
      ]);
      const hasUsable = totalAccounts === 0 || activeAccounts > 0;
      if (modes.outreachEnabled && !hasUsable) {
        await autoPauseOutreach('all-accounts-restricted');
        modes.outreachEnabled = false;
        modes.outreachAutoPaused = true;
      } else if (!modes.outreachEnabled && modes.outreachAutoPaused && hasUsable) {
        await autoResumeOutreach();
        modes.outreachEnabled = true;
        modes.outreachAutoPaused = false;
      }
    }

    if (!modes.outreachEnabled && !modes.masterSchedulerEnabled) {
      return { skipped: modes.outreachAutoPaused ? 'auto-paused' : 'both-schedulers-stopped', ...modes };
    }

    if (modes.outreachEnabled) {
      const cycleHours = Math.max(1, Number(settings?.scheduler?.cycleHours || 24));
      const defaultDailyLimit = Math.max(1, Number(settings?.outreach?.defaultDailyLimit || 3));
      cycleId = cycleIdFor(now, cycleHours);
      if (state.currentCycleId !== cycleId) {
        await rolloverExpiredJobs(cycleId);
        state.currentCycleId = cycleId;
        state.cycleStartedAt = now;
        if (boot) state.lastBootAt = now;
        await state.save();
        await buildDailyPlan(cycleId);
        state.lastPlannedDefaultDailyLimit = defaultDailyLimit;
        await state.save();
      } else {
        let stateChanged = false;
        if (state.lastPlannedDefaultDailyLimit !== defaultDailyLimit) {
          await replacePendingDailyPlan(cycleId);
          state.lastPlannedDefaultDailyLimit = defaultDailyLimit;
          stateChanged = true;
        }
        if (boot) {
          state.lastBootAt = now;
          stateChanged = true;
        }
        if (stateChanged) await state.save();
      }
    }

    if (boot && modes.masterSchedulerEnabled) await rescheduleOverdueMaster(now);
    if (boot && modes.outreachEnabled) {
      await rescheduleUnattended({ now });
    }

    const dispatch = await dispatchDue(modes);
    if (modes.masterSchedulerEnabled && await disableIdleMasterScheduler()) {
      modes.masterSchedulerEnabled = false;
      console.log('[MASTER SCHEDULER] completed: no queued messages remain');
    }
    if (modes.outreachEnabled) {
      await processFollowUps().catch((error) => console.error('[FOLLOWUP] pass failed:', error.message));
      settings.scheduler.lastTickAt = now;
      settings.scheduler.lastCycleAt = state.cycleStartedAt;
      await settings.save().catch(() => {});
    }

    return { cycleId, ...modes, ...dispatch };
  } finally {
    await releaseLock(state);
  }
}

export function startScheduler() {
  if (tickTimer) return;
  running = true;
  runSchedulerTick({ boot: true }).catch((error) => console.error('[SCHEDULER] boot tick failed:', error.message));
  tickTimer = setInterval(() => {
    runSchedulerTick().catch((error) => console.error('[SCHEDULER] tick failed:', error.message));
  }, TICK_MS);
  tickTimer.unref?.();

  // Reply worker: reconciles each account's chatrooms for new incoming messages.
  startReplyWorker();

  // Run account health checks via @spambot once a day.
  healthTimer = setInterval(() => {
    runHealthChecks().catch((error) => console.error('[HEALTH] check failed:', error.message));
  }, 24 * 60 * 60 * 1000);
  healthTimer.unref?.();

  // Probe the proxy pool for dead/expired proxies on a schedule. Bad ones are
  // de-allocated and their accounts re-homed automatically.
  const sweepProxies = () => {
    checkProxyHealth()
      .then((result) => {
        if (result?.deallocated) {
          console.log(`[PROXY] health sweep — checked=${result.checked} dead=${result.deallocated} reassigned=${result.reassigned}`);
        }
      })
      .catch((error) => console.error('[PROXY] health sweep failed:', error.message));
  };
  proxyHealthTimer = setInterval(sweepProxies, config.proxySeller.checkIntervalMs);
  proxyHealthTimer.unref?.();
  // First sweep shortly after startup so a pool that broke overnight is pruned
  // before outreach kicks in.
  setTimeout(sweepProxies, 90 * 1000).unref?.();

  // Run an initial health check shortly after startup.
  setTimeout(() => {
    runHealthChecks().catch((error) => console.error('[HEALTH] initial check failed:', error.message));
  }, 60 * 1000);

  console.log('[SCHEDULER] started');
}

export function stopScheduler() {
  if (tickTimer) clearInterval(tickTimer);
  if (healthTimer) clearInterval(healthTimer);
  if (proxyHealthTimer) clearInterval(proxyHealthTimer);
  stopReplyWorker();
  tickTimer = null;
  healthTimer = null;
  proxyHealthTimer = null;
  running = false;
  console.log('[SCHEDULER] stopped');
}
