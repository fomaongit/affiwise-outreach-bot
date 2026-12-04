import { Lead, SendJob } from '../models/db.js';

export function utcDayRange(now = new Date()) {
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

function regularOutreachFilter(filter) {
  return { ...filter, scheduleType: { $ne: 'master' } };
}

export function excludeHistoricalMasterLeads(filter, masterLeadIds = []) {
  return masterLeadIds.length
    ? { ...filter, _id: { $nin: masterLeadIds } }
    : filter;
}

// First DM only. The dispatcher sets sentAt / sequenceStep=1 on the initial
// outreach send. Follow-ups write followup1SentAt / followup2SentAt and handover
// and stop thank-yous never touch sentAt, so sentAt stays a first-DM marker.
export function firstDmSentFilter() {
  return regularOutreachFilter({ sentAt: { $ne: null } });
}

export function sentTodayFilter(now = new Date()) {
  const { start, end } = utcDayRange(now);
  return regularOutreachFilter({ sentAt: { $gte: start, $lt: end } });
}

// Any inbound reply from the lead. replyReceivedAt is set once when the reply
// worker sees an incoming message after our outbound watermark, never when we
// send follow-ups or handovers.
export function repliesSoFarFilter() {
  return regularOutreachFilter({ replyReceivedAt: { $ne: null } });
}

export function repliesTodayFilter(now = new Date()) {
  const { start, end } = utcDayRange(now);
  return regularOutreachFilter({ replyReceivedAt: { $gte: start, $lt: end } });
}

// Positive = Claude explicitly classified the reply as positive. positiveReply is
// kept alongside replyClass so a handover that failed after classification still
// counts as positive.
function positiveReplyClause() {
  return { $or: [{ replyClass: 'positive' }, { positiveReply: true }] };
}

export function positiveRepliesSoFarFilter() {
  return regularOutreachFilter({ replyReceivedAt: { $ne: null }, ...positiveReplyClause() });
}

export function positiveRepliesTodayFilter(now = new Date()) {
  const { start, end } = utcDayRange(now);
  return regularOutreachFilter({ replyReceivedAt: { $gte: start, $lt: end }, ...positiveReplyClause() });
}

// Negative = every reply that is not explicitly positive (stop, greeting,
// auto-reply, off-topic, or an unclassified reply). Replies = positive + negative.
export function negativeRepliesSoFarFilter() {
  return regularOutreachFilter({
    replyReceivedAt: { $ne: null },
    replyClass: { $ne: 'positive' },
    positiveReply: { $ne: true },
  });
}

export function negativeRepliesTodayFilter(now = new Date()) {
  const { start, end } = utcDayRange(now);
  return regularOutreachFilter({
    replyReceivedAt: { $gte: start, $lt: end },
    replyClass: { $ne: 'positive' },
    positiveReply: { $ne: true },
  });
}

// Ignored = the lead never replied AND the cadence is over, either because the
// final follow-up went out or because a follow-up could not be delivered (the
// lead blocked us). Cumulative, never day-scoped.
export function ignoredSoFarFilter() {
  return regularOutreachFilter({
    replyReceivedAt: null,
    $or: [
      { ignoredAt: { $ne: null } },
      { ignoredAt: null, status: 'no_response', followup2SentAt: { $ne: null } },
    ],
  });
}

export async function getHomeOutreachMetrics(now = new Date()) {
  const masterLeadIds = await SendJob.distinct('leadId', { scheduleType: 'master', status: 'sent' });
  const countRegularOutreach = (filter) => Lead.countDocuments(
    excludeHistoricalMasterLeads(filter, masterLeadIds)
  );
  const [
    sentSoFar,
    sentToday,
    repliesSoFar,
    repliesToday,
    positiveRepliesSoFar,
    positiveRepliesToday,
    negativeRepliesSoFar,
    negativeRepliesToday,
    ignoredSoFar,
  ] = await Promise.all([
    countRegularOutreach(firstDmSentFilter()),
    countRegularOutreach(sentTodayFilter(now)),
    countRegularOutreach(repliesSoFarFilter()),
    countRegularOutreach(repliesTodayFilter(now)),
    countRegularOutreach(positiveRepliesSoFarFilter()),
    countRegularOutreach(positiveRepliesTodayFilter(now)),
    countRegularOutreach(negativeRepliesSoFarFilter()),
    countRegularOutreach(negativeRepliesTodayFilter(now)),
    countRegularOutreach(ignoredSoFarFilter()),
  ]);
  return {
    sentSoFar,
    sentToday,
    repliesSoFar,
    repliesToday,
    positiveRepliesSoFar,
    positiveRepliesToday,
    negativeRepliesSoFar,
    negativeRepliesToday,
    ignoredSoFar,
  };
}
