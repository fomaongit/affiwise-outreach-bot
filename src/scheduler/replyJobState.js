export function replyJobCancellation(leadId) {
  return {
    filter: { leadId: String(leadId), status: 'pending' },
    update: { $set: { status: 'skipped', lastError: 'lead-replied' } },
  };
}

export function canDispatchScheduledLead(lead) {
  return lead?.status === 'scheduled';
}
