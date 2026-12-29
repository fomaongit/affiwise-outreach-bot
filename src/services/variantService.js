import { Variant, Lead } from '../models/db.js';
import {
  DEFAULT_VARIANTS,
  deriveRequiredFields,
  normalizeVariant,
  setVariantRegistry,
} from './outreachTemplates.js';

const KEY_RE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

// Normalize a user-supplied variant key for storage/lookup. Unlike
// normalizeVariant (which requires the key to already exist), this only
// validates the shape so a brand-new key can be created.
export function sanitizeVariantKey(value) {
  const key = String(value || '').trim().toUpperCase().replace(/[–—]/g, '-');
  if (!key) return null;
  return KEY_RE.test(key) ? key : null;
}

function shape(doc) {
  return {
    key: doc.key,
    label: doc.label || '',
    text: doc.text || '',
    requiredFields: Array.isArray(doc.requiredFields) ? doc.requiredFields : [],
    order: doc.order || 0,
  };
}

// Load the database variants into the in-memory registry used by the
// synchronous import/send paths. Falls back to the seeded defaults when the
// collection is empty so sends never break.
export async function refreshVariantRegistry() {
  const docs = await Variant.find({}).sort({ order: 1, key: 1 }).lean();
  setVariantRegistry(docs.length ? docs.map(shape) : DEFAULT_VARIANTS);
  return docs.length;
}

// Seed the defaults on first boot only; afterwards the database is the source
// of truth and the operator's edits are preserved.
export async function seedVariants() {
  const count = await Variant.estimatedDocumentCount();
  if (!count) {
    await Variant.insertMany(
      DEFAULT_VARIANTS.map((def, index) => ({
        key: def.key,
        label: def.label,
        text: def.text,
        requiredFields: deriveRequiredFields(def.text),
        order: index,
      })),
      { ordered: true }
    );
  }
  await refreshVariantRegistry();
}

export async function listVariants() {
  const docs = await Variant.find({}).sort({ order: 1, key: 1 }).lean();
  return docs.map(shape);
}

export async function createVariant({ key, label, text } = {}) {
  const cleanKey = sanitizeVariantKey(key);
  if (!cleanKey) {
    throw httpError(400, 'Enter a variant letter or key using letters, numbers or dashes (max 16 characters).');
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) throw httpError(400, 'The message text cannot be empty.');

  if (await Variant.findOne({ key: cleanKey }).lean()) {
    throw httpError(409, `Variant ${cleanKey} already exists.`);
  }
  const last = await Variant.findOne({}).sort({ order: -1 }).lean();
  const order = last ? (last.order || 0) + 1 : 0;
  const doc = await Variant.create({
    key: cleanKey,
    label: String(label || '').trim(),
    text: cleanText,
    requiredFields: deriveRequiredFields(cleanText),
    order,
  });
  await refreshVariantRegistry();
  return shape(doc.toObject());
}

export async function updateVariant(originalKey, { key, label, text } = {}) {
  const current = normalizeVariant(originalKey);
  if (!current) throw httpError(404, 'That variant no longer exists.');
  const existing = await Variant.findOne({ key: current });
  if (!existing) throw httpError(404, 'That variant no longer exists.');

  const cleanText = String(text ?? existing.text ?? '').trim();
  if (!cleanText) throw httpError(400, 'The message text cannot be empty.');

  let nextKey = current;
  if (key != null) {
    const sanitized = sanitizeVariantKey(key);
    if (!sanitized) {
      throw httpError(400, 'Enter a variant letter or key using letters, numbers or dashes (max 16 characters).');
    }
    nextKey = sanitized;
  }

  let renamedLeads = 0;
  if (nextKey !== current) {
    const clash = await Variant.findOne({ key: nextKey }).lean();
    if (clash) throw httpError(409, `Variant ${nextKey} already exists.`);
    const renamed = await Lead.updateMany({ variant: current }, { $set: { variant: nextKey } });
    renamedLeads = renamed.modifiedCount || 0;
  }

  existing.key = nextKey;
  if (label != null) existing.label = String(label).trim();
  existing.text = cleanText;
  existing.requiredFields = deriveRequiredFields(cleanText);
  await existing.save();

  await refreshVariantRegistry();
  return { variant: shape(existing.toObject()), renamedLeads };
}

export async function deleteVariant(key) {
  const current = normalizeVariant(key);
  if (!current) throw httpError(404, 'That variant no longer exists.');
  const removed = await Variant.deleteOne({ key: current });
  if (!removed.deletedCount) throw httpError(404, 'That variant no longer exists.');
  // Leads that referenced it fall back to automatic assignment.
  const cleared = await Lead.updateMany({ variant: current }, { $set: { variant: null } });
  await refreshVariantRegistry();
  return { deleted: current, clearedLeads: cleared.modifiedCount || 0 };
}
