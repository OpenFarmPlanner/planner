/**
 * How the crop import matches the readable crop, variety and supplier cells
 * of a portable workbook (#2135). Mirrors the backend's `normalize_text` and
 * `normalize_supplier_name` (farm/utils/normalization.py): surrounding and
 * repeated whitespace and case do not count, accents and punctuation do, and
 * supplier names also ignore a trailing legal form ("GmbH", "KG", …).
 * `tests/fixtures/crop_exchange_identity.json` pins both implementations.
 */

/** Python's `str.casefold()` as far as it differs from lower case in practice. */
const caseFold = (text: string): string => text.toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');

export const normalizeIdentityText = (value: unknown): string => (
  typeof value === 'string' || typeof value === 'number' ? caseFold(String(value).trim().split(/\s+/).join(' ')) : ''
);

// Longer patterns first, as in the backend.
const LEGAL_SUFFIXES = [
  /\s+co\.?\s+kg\s*$/, /\s+e\.u\.\s*$/, /\s+ltd\.?\s*$/, /\s+inc\.?\s*$/,
  /\s+gmbh\s*$/, /\s+gbr\s*$/, /\s+kg\s*$/, /\s+og\s*$/, /\s+ag\s*$/,
];

export const normalizeSupplierIdentity = (value: unknown): string => (
  LEGAL_SUFFIXES.reduce((name, suffix) => name.replace(suffix, ''), normalizeIdentityText(value)).trim()
);

/** One key per crop: name and variety, an absent variety being the general crop. */
export const cropIdentityKey = (name: unknown, variety: unknown): string => (
  `${normalizeIdentityText(name)}\u0000${normalizeIdentityText(variety)}`
);

/** "Karotte – Nantaise 2", or the name of a general crop, for messages. */
export const cropIdentityLabel = (name: unknown, variety: unknown): string => {
  const text = (value: unknown) => (value === null || value === undefined ? '' : String(value).trim());
  return text(variety) ? `${text(name)} – ${text(variety)}` : text(name);
};
