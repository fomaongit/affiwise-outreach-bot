import { Account, Lead, SchedulerState, SendJob } from '../models/db.js';
import { getSettings } from './accountService.js';
import { assignVariant } from './outreachTemplates.js';
import { findReusableUnengagedLead, resolveTelegramTarget } from './telegramTargetService.js';
import {
  isFutureSameDaySchedule,
  prepareSameDayScheduleSlot,
} from '../scheduler/sameDaySchedule.js';

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function pageOptions(page, limit, defaultLimit = 7, maxLimit = 100) {
  return {
    page: Math.max(1, Number(page) || 1),
    limit: Math.min(maxLimit, Math.max(1, Number(limit) || defaultLimit)),
  };
}

function normalizedPhone(value) {
  return String(value || '').replace(/\D/g, '');
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function listHoldAccounts({ page, limit } = {}) {
  const paging = pageOptions(page, limit);
  const [items, total] = await Promise.all([
    Account.find({}, { number: 1, username: 1, status: 1, outreachOnHold: 1 })
      .sort({ number: 1 })
      .skip((paging.page - 1) * paging.limit)
      .limit(paging.limit)
      .lean(),
    Account.countDocuments({}),
  ]);
  return {
    items: items.map((account) => ({
      id: String(account._id),
      number: account.number,
      username: account.username,
      status: account.status,
      onHold: Boolean(account.outreachOnHold),
    })),
    total,
    ...paging,
    pages: Math.max(1, Math.ceil(total / paging.limit)),
  };
}

export async function setAccountsOnHold(accountIds, onHold) {
  const ids = [...new Set(accountIds.map(String))];
  if (!ids.length) return { updated: 0, numbers: [] };

  const accounts = await Account.find({ _id: { $in: ids } }, { number: 1 }).lean();
  if (!accounts.length) return { updated: 0, numbers: [] };

  if (!onHold) {
    const now = new Date();
    const overdue = await SendJob.find(
      { accountId: { $in: ids }, status: 'pending', scheduledAt: { $lte: now } },
      { _id: 1, accountId: 1, leadId: 1, scheduleType: 1 }
    ).sort({ scheduledAt: 1 }).lean();
    const nextByAccount = new Map();
    for (const job of overdue) {
      const nextTime = new Date(now.getTime() + 60_000 * (1 + (nextByAccount.get(job.accountId) || 0)));
      nextByAccount.set(job.accountId, (nextByAccount.get(job.accountId) || 0) + 1);
      await SendJob.updateOne({ _id: job._id, status: 'pending' }, { $set: { scheduledAt: nextTime } });
      await Lead.updateOne(
        { _id: job.leadId, status: 'scheduled', assignedAccountId: job.accountId },
        { $set: { scheduledAt: nextTime } }
      );
    }
    for (const [accountId] of nextByAccount) {
      const pendingMaster = await SendJob.find(
        { accountId, scheduleType: 'master', status: 'pending' },
        { scheduledAt: 1 }
      ).lean();
      if (pendingMaster.length) {
        await Account.updateOne(
          { _id: accountId, 'masterSchedule.enabled': true },
          {
            $set: {
              'masterSchedule.expiresAt': new Date(
                Math.max(...pendingMaster.map((job) => job.scheduledAt.getTime())) + 5 * 60_000
              ),
            },
          }
        );
      }
    }
  }

  await Account.updateMany(
    { _id: { $in: accounts.map((account) => account._id) } },
    { $set: { outreachOnHold: onHold } }
  );

  return { updated: accounts.length, numbers: accounts.map((account) => account.number) };
}

export async function setAccountOnHold({ accountId, number, onHold = true } = {}) {
  let account = accountId ? await Account.findById(accountId, { number: 1 }).lean() : null;
  if (!account && number) {
    const search = normalizedPhone(number);
    if (search) {
      const matches = await Account.find({}, { number: 1 }).lean();
      account = matches.find((item) => normalizedPhone(item.number) === search) || null;
    }
  }
  if (!account) throw httpError(404, 'No account matches that phone number or account ID.');

  const result = await setAccountsOnHold([String(account._id)], Boolean(onHold));
  return { ...result, onHold: Boolean(onHold) };
}

export async function randomlyHoldAccounts(quantity) {
  const count = Math.max(0, Math.min(500, Math.floor(Number(quantity) || 0)));
  if (!count) throw httpError(400, 'Enter a quantity greater than zero.');

  const candidates = await Account.aggregate([
    {
      $match: {
        status: 'active',
        session: { $ne: null },
        'proxy.bound': true,
        'proxy.proxyKey': { $ne: null },
        outreachOnHold: { $ne: true },
      },
    },
    { $sample: { size: count } },
    { $project: { _id: 1 } },
  ]);
  const result = await setAccountsOnHold(candidates.map((account) => String(account._id)), true);
  return { ...result, requested: count };
}

export async function listMasterSchedulerAccounts({ page, limit } = {}) {
  const paging = pageOptions(page, limit);
  const settings = await getSettings();
  const configuredLimit = Math.max(1, Number(settings?.outreach?.leadsPerAccountPerDay || 3));
  const filter = {
    status: 'active',
    session: { $ne: null },
    'proxy.bound': true,
    'proxy.proxyKey': { $ne: null },
    outreachOnHold: { $ne: true },
  };
  const [items, total] = await Promise.all([
    Account.find(filter, { number: 1, username: 1, masterSchedule: 1, 'outreach.dailyLimit': 1 })
      .sort({ number: 1 })
      .skip((paging.page - 1) * paging.limit)
      .limit(paging.limit)
      .lean(),
    Account.countDocuments(filter),
  ]);
  const leadIds = items.flatMap((account) => (account.masterSchedule?.slots || []).map((slot) => slot.leadId));
  const leads = leadIds.length
    ? await Lead.find({ _id: { $in: leadIds } }, { identifier: 1, handle: 1, channelName: 1 }).lean()
    : [];
  const accountIds = items.map((account) => String(account._id));
  const [latestJobs, pendingJobs] = accountIds.length
    ? await Promise.all([
        SendJob.aggregate([
          {
            $match: {
              accountId: { $in: accountIds },
              scheduleType: 'master',
              status: { $ne: 'pending' },
            },
          },
          { $sort: { updatedAt: -1 } },
          { $group: { _id: '$accountId', job: { $first: '$$ROOT' } } },
        ]),
        SendJob.find(
          { accountId: { $in: accountIds }, scheduleType: 'master', status: 'pending' },
          { accountId: 1, scheduledAt: 1 }
        ).sort({ scheduledAt: 1 }).lean(),
      ])
    : [[], []];
  const leadById = new Map(leads.map((lead) => [String(lead._id), lead]));
  const latestJobByAccount = new Map(latestJobs.map(({ _id, job }) => [_id, job]));
  const pendingByAccount = new Map();
  for (const job of pendingJobs) {
    const current = pendingByAccount.get(job.accountId) || { count: 0, nextScheduledAt: job.scheduledAt };
    current.count += 1;
    pendingByAccount.set(job.accountId, current);
  }
  return {
    items: items.map((account) => ({
      id: String(account._id),
      number: account.number,
      username: account.username,
      dailyLimit: Math.min(
        Math.max(1, Number(account.outreach?.dailyLimit || settings?.outreach?.defaultDailyLimit || 3)),
        configuredLimit
      ),
      masterSchedule: {
        enabled: Boolean(account.masterSchedule?.enabled),
        slots: (account.masterSchedule?.slots || []).map((slot) => {
          const lead = leadById.get(slot.leadId);
          return {
            ...slot,
            target: slot.target || lead?.identifier || lead?.handle || '',
            label: lead?.channelName || lead?.handle || slot.target || lead?.identifier || '',
          };
        }),
      },
      activity: {
        pendingCount: pendingByAccount.get(String(account._id))?.count || 0,
        nextScheduledAt: pendingByAccount.get(String(account._id))?.nextScheduledAt || null,
        latest: (() => {
          const job = latestJobByAccount.get(String(account._id));
          if (!job) return null;
          return {
            status: job.status,
            scheduledAt: job.scheduledAt,
            sentAt: job.sentAt,
            lastError: job.lastError,
          };
        })(),
      },
    })),
    total,
    ...paging,
    pages: Math.max(1, Math.ceil(total / paging.limit)),
  };
}

export async function listUnengagedLeads({ page, limit, search = '' } = {}) {
  const paging = pageOptions(page, limit, 100, 200);
  const filter = { status: 'new' };
  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    const pattern = new RegExp(escapeRegex(cleanSearch.replace(/^@/, '')), 'i');
    filter.$or = [{ handle: pattern }, { channelName: pattern }, { identifier: pattern }];
  }
  const [items, total] = await Promise.all([
    Lead.find(filter, { handle: 1, identifier: 1, channelName: 1, language: 1 })
      .sort({ createdAt: -1 })
      .skip((paging.page - 1) * paging.limit)
      .limit(paging.limit)
      .lean(),
    Lead.countDocuments(filter),
  ]);
  return {
    items: items.map((lead) => ({
      id: String(lead._id),
      handle: lead.handle || lead.identifier || '',
      target: lead.identifier || lead.handle || '',
      channelName: lead.channelName || lead.handle || lead.identifier || '',
      language: lead.language || 'English',
      type: lead.type || 'username',
    })),
    total,
    ...paging,
    pages: Math.max(1, Math.ceil(total / paging.limit)),
  };
}

function validTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export async function saveMasterSchedule(accountId, slots) {
  if (!Array.isArray(slots)) throw httpError(400, 'Schedule messages must be provided as a list.');
  const account = await Account.findById(accountId);
  if (!account) throw httpError(404, 'Account not found.');
  if (
    account.status !== 'active'
    || !account.session
    || !account.proxy?.bound
    || !account.proxy?.proxyKey
    || account.outreachOnHold
  ) {
    throw httpError(409, 'This account needs an active session and its assigned proxy before it can be scheduled.');
  }

  const accountKey = String(account._id);
  if (!slots.length) {
    const pending = await SendJob.find(
      { accountId: accountKey, scheduleType: 'master', status: 'pending' },
      { _id: 1, leadId: 1 }
    ).lean();
    if (pending.length) {
      await SendJob.updateMany(
        { _id: { $in: pending.map((job) => job._id) }, status: 'pending' },
        { $set: { status: 'skipped', lastError: 'master-schedule-cleared' } }
      );
      await Lead.updateMany(
        { _id: { $in: pending.map((job) => job.leadId) }, status: 'scheduled', assignedAccountId: accountKey },
        { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
      );
    }
    account.masterSchedule = { enabled: false, expiresAt: null, slots: [] };
    await account.save();
    return { scheduled: 0, replaced: pending.length, enabled: false, slots: [] };
  }

  const settings = await getSettings();
  const accountLimit = Math.max(1, Number(account.outreach?.dailyLimit || settings?.outreach?.defaultDailyLimit || 3));
  const configuredLimit = Math.max(1, Number(settings?.outreach?.leadsPerAccountPerDay || 3));
  const limit = Math.min(accountLimit, configuredLimit);
  if (slots.length > limit) throw httpError(400, `This account can schedule at most ${limit} message(s) per day.`);

  const now = new Date();
  const prepared = slots.map((slot) => {
    const scheduleTime = prepareSameDayScheduleSlot(slot);
    const { time, scheduledAt, timezoneOffsetMinutes } = scheduleTime;
    if (!validTime(time)) throw httpError(400, 'Choose a valid send time for every message.');
    if (!isFutureSameDaySchedule({ time, scheduledAt, timezoneOffsetMinutes, now })) {
      throw httpError(400, 'Choose a send time later today. Master schedules cannot roll into tomorrow.');
    }
    if (!slot?.leadId && !String(slot?.target || '').trim()) {
      throw httpError(400, 'Choose a saved lead or enter a Telegram target for every message.');
    }
    return {
      ...scheduleTime,
      leadId: String(slot?.leadId || ''),
      rawTarget: String(slot?.target || '').trim(),
    };
  });
  if (new Set(prepared.map((slot) => slot.time)).size !== prepared.length) {
    throw httpError(400, 'Choose a different send time for each message.');
  }

  const oldPending = await SendJob.find({ accountId: accountKey, status: 'pending' }, { leadId: 1 }).lean();
  const replaceableLeadIds = oldPending.map((job) => job.leadId);
  const resolvedSlots = [];
  const seenLeads = new Set();
  const seenPeers = new Set();

  for (const slot of prepared) {
    let lead = null;
    let targetValue = slot.rawTarget;
    if (slot.leadId) {
      lead = await Lead.findById(slot.leadId).lean();
      if (!lead) throw httpError(404, 'A selected lead no longer exists. Refresh the list and choose again.');
      const isReplaceable = lead.status === 'scheduled'
        && lead.assignedAccountId === accountKey
        && replaceableLeadIds.includes(String(lead._id));
      if (lead.status !== 'new' && !isReplaceable) {
        throw httpError(409, 'A selected lead is no longer awaiting engagement. Refresh and choose another.');
      }
      targetValue = lead.type === 'username'
        ? lead.handle || lead.identifier || lead.channelId
        : lead.identifier || lead.handle || lead.channelId;
    }

    let resolved;
    try {
      resolved = await resolveTelegramTarget(accountKey, targetValue);
    } catch (error) {
      throw httpError(error.statusCode || 400, error.message);
    }

    if (!lead) {
      lead = await findReusableUnengagedLead(resolved);
      if (!lead) {
        const replaceableMatch = replaceableLeadIds.length
          ? await Lead.findOne({
              _id: { $in: replaceableLeadIds },
              status: 'scheduled',
              assignedAccountId: accountKey,
              $or: [{ identifier: resolved.identifier }, ...(resolved.handle ? [{ handle: resolved.handle }] : [])],
            }).lean()
          : null;
        lead = replaceableMatch;
      }
    }

    const peerKey = `${resolved.telegramPeerType}:${resolved.telegramUserId}`;
    if (seenPeers.has(peerKey)) throw httpError(400, 'Use a different target for each message in this batch.');
    seenPeers.add(peerKey);
    if (lead) {
      const leadId = String(lead._id);
      if (seenLeads.has(leadId)) throw httpError(400, 'Choose a different target for each message.');
      seenLeads.add(leadId);
    }
    resolvedSlots.push({ ...slot, lead, resolved });
  }

  const checkedAt = new Date();
  if (resolvedSlots.some((slot) => !isFutureSameDaySchedule({
    time: slot.time,
    scheduledAt: slot.scheduledAt,
    timezoneOffsetMinutes: slot.timezoneOffsetMinutes,
    now: checkedAt,
  }))) {
    throw httpError(400, 'A selected time passed while Telegram was checking targets. Choose a later time today.');
  }

  const leadIdsBeforeReplace = resolvedSlots.filter((slot) => slot.lead).map((slot) => String(slot.lead._id));
  const available = leadIdsBeforeReplace.length
    ? await Lead.find({
        _id: { $in: leadIdsBeforeReplace },
        $or: [
          { status: 'new' },
          { status: 'scheduled', assignedAccountId: accountKey, _id: { $in: replaceableLeadIds } },
        ],
      }, { _id: 1 }).lean()
    : [];
  if (available.length !== leadIdsBeforeReplace.length) {
    throw httpError(409, 'A selected lead is no longer available. Refresh and try again.');
  }

  for (const slot of resolvedSlots) {
    if (!slot.lead) {
      slot.lead = await Lead.create({
        identifier: slot.resolved.identifier,
        type: slot.resolved.type,
        handle: null,
        channelName: slot.resolved.channelName,
        language: 'English',
        variant: assignVariant(),
        telegramPeerType: slot.resolved.telegramPeerType,
        telegramUserId: slot.resolved.telegramUserId,
        telegramAccessHash: slot.resolved.telegramAccessHash,
        manualScheduleOnly: true,
        suppressFollowUps: true,
      });
    } else {
      await Lead.updateOne(
        { _id: slot.lead._id },
        {
          $set: {
            telegramPeerType: slot.resolved.telegramPeerType,
            telegramUserId: slot.resolved.telegramUserId,
            telegramAccessHash: slot.resolved.telegramAccessHash,
            suppressFollowUps: true,
            ...(slot.lead.variant ? {} : { variant: assignVariant() }),
            ...(slot.lead.language ? {} : { language: 'English' }),
          },
        }
      );
    }
    slot.leadId = String(slot.lead._id);
  }

  account.masterSchedule = {
    enabled: true,
    expiresAt: new Date(Math.max(...resolvedSlots.map((slot) => slot.scheduledAt.getTime())) + 5 * 60_000),
    slots: resolvedSlots.map((slot) => ({
      time: slot.time,
      leadId: slot.leadId,
      target: slot.resolved.identifier,
    })),
  };
  await account.save();

  if (oldPending.length) {
    await SendJob.updateMany(
      { accountId: accountKey, status: 'pending' },
      { $set: { status: 'skipped', lastError: 'replaced-by-master-schedule' } }
    );
    await Lead.updateMany(
      { _id: { $in: replaceableLeadIds }, status: 'scheduled', assignedAccountId: accountKey },
      { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
    );
  }

  const reservations = await Lead.bulkWrite(resolvedSlots.map((slot) => ({
    updateOne: {
      filter: { _id: slot.leadId, status: 'new' },
      update: {
        $set: {
          status: 'scheduled',
          assignedAccountId: accountKey,
          scheduledAt: slot.scheduledAt,
        },
      },
    },
  })));
  if (reservations.modifiedCount !== resolvedSlots.length) {
    await Lead.updateMany(
      {
        _id: { $in: resolvedSlots.map((slot) => slot.leadId) },
        status: 'scheduled',
        assignedAccountId: accountKey,
      },
      { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
    );
    account.masterSchedule = { enabled: false, expiresAt: null, slots: [] };
    await account.save();
    throw httpError(409, 'A selected target was scheduled at the same time elsewhere. Refresh and try again.');
  }

  const currentState = await SchedulerState.findOne({ key: 'outreach' }, { currentCycleId: 1 }).lean();
  const cycleHours = Math.max(1, Number(settings?.scheduler?.cycleHours || 24));
  const cycleId = currentState?.currentCycleId || String(Math.floor(Date.now() / (cycleHours * 60 * 60 * 1000)));
  try {
    await SendJob.insertMany(resolvedSlots.map((slot) => ({
      cycleId,
      accountId: accountKey,
      leadId: slot.leadId,
      scheduledAt: slot.scheduledAt,
      scheduleType: 'master',
      status: 'pending',
    })));
  } catch (error) {
    await SendJob.updateMany(
      {
        accountId: accountKey,
        leadId: { $in: resolvedSlots.map((slot) => slot.leadId) },
        scheduleType: 'master',
        status: 'pending',
      },
      { $set: { status: 'skipped', lastError: 'master-schedule-creation-failed' } }
    ).catch(() => {});
    await Lead.updateMany(
      { _id: { $in: resolvedSlots.map((slot) => slot.leadId) }, status: 'scheduled', assignedAccountId: accountKey },
      { $set: { status: 'new', assignedAccountId: null, scheduledAt: null, suppressFollowUps: false } }
    ).catch(() => {});
    account.masterSchedule = { enabled: false, expiresAt: null, slots: [] };
    await account.save().catch(() => {});
    throw error;
  }

  return {
    scheduled: resolvedSlots.length,
    replaced: oldPending.length,
    enabled: true,
    slots: resolvedSlots.map((slot) => ({
      time: slot.time,
      target: slot.resolved.identifier,
      leadId: slot.leadId,
      scheduledAt: slot.scheduledAt,
    })),
  };
}
