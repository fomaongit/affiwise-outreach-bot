import { Lead } from '../models/db.js';
import { normalizeLeadRow } from './leadImport.js';

export async function importLeadRows(rows) {
  const mapped = rows.map(normalizeLeadRow);
  const skipped = mapped.filter((lead) => !lead).length;
  const sourceRows = mapped.filter(Boolean);
  if (!sourceRows.length) return { inserted: 0, duplicates: 0, skipped, variantUnrecognized: 0, total: rows.length };

  const uniqueRows = [];
  const seenHandles = new Set();
  const seenChannelIds = new Set();
  let duplicates = 0;
  for (const lead of sourceRows) {
    const handleKey = lead.handle ? lead.handle.toLowerCase() : null;
    const channelKey = lead.channelId ? String(lead.channelId) : null;
    if ((handleKey && seenHandles.has(handleKey)) || (channelKey && seenChannelIds.has(channelKey))) {
      duplicates += 1;
      continue;
    }
    if (handleKey) seenHandles.add(handleKey);
    if (channelKey) seenChannelIds.add(channelKey);
    uniqueRows.push(lead);
  }

  const handles = uniqueRows.map((lead) => lead.handle).filter(Boolean);
  const channelIds = uniqueRows.map((lead) => lead.channelId).filter(Boolean);
  const identityFilters = [
    handles.length ? { handle: { $in: handles } } : null,
    channelIds.length ? { channelId: { $in: channelIds } } : null,
  ].filter(Boolean);
  const existing = identityFilters.length
    ? await Lead.find({ $or: identityFilters }, { handle: 1, channelId: 1 })
      .collation({ locale: 'en', strength: 2 })
      .lean()
    : [];
  const existingHandles = new Set(existing.map((lead) => String(lead.handle || '').toLowerCase()).filter(Boolean));
  const existingChannelIds = new Set(existing.map((lead) => String(lead.channelId || '')).filter(Boolean));
  const pending = uniqueRows.filter((lead) => (
    !(lead.handle && existingHandles.has(lead.handle.toLowerCase()))
    && !(lead.channelId && existingChannelIds.has(String(lead.channelId)))
  ));
  duplicates += uniqueRows.length - pending.length;
  const variantUnrecognized = pending.filter((lead) => lead._variantUnrecognized).length;
  for (const lead of pending) delete lead._variantUnrecognized;

  let inserted = 0;
  for (let offset = 0; offset < pending.length; offset += 500) {
    const batch = pending.slice(offset, offset + 500);
    const operations = batch.map((lead) => ({
      updateOne: {
        filter: {
          $or: [
            lead.handle ? { handle: lead.handle } : null,
            lead.channelId ? { channelId: lead.channelId } : null,
          ].filter(Boolean),
        },
        update: { $setOnInsert: lead },
        upsert: true,
      },
    }));
    const result = await Lead.bulkWrite(operations, { ordered: false });
    inserted += result.upsertedCount || 0;
    duplicates += result.matchedCount || 0;
  }

  return {
    inserted,
    duplicates,
    skipped,
    variantUnrecognized,
    total: rows.length,
  };
}
