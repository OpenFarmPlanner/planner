/**
 * How the crop import matches the readable crop, variety and supplier cells
 * of a portable workbook (#2135). Mirrors the backend's `normalize_text` and
 * `normalize_supplier_name` (farm/utils/normalization.py): surrounding and
 * repeated whitespace and case do not count, accents and punctuation do, and
 * supplier names also ignore a trailing legal form ("GmbH", "KG", …).
 * `tests/fixtures/crop_exchange_identity.json` pins both implementations.
 */

const DOTLESS_I = 0x131;
const isCherokee = (codePoint: number): boolean => (codePoint >= 0x13a0 && codePoint <= 0x13fd)
  || (codePoint >= 0xab70 && codePoint <= 0xabbf);

/**
 * One code point folded like Python's full case folding: upper then lower
 * case ("ſ" → "s", "ﬀ" → "ff", "ẞ" → "ss"), except that folding keeps the
 * dotless "ı" and maps Cherokee to its capital letters.
 */
const foldCodePoint = (char: string): string => {
  const codePoint = char.codePointAt(0)!;
  if (codePoint === DOTLESS_I) return char;
  if (isCherokee(codePoint)) return char.toUpperCase();
  return char.toUpperCase().toLowerCase().replace(/ß/g, 'ss');
};

/**
 * Python's `str.casefold()`, apart from characters newer than the backend's
 * Unicode table. Folding each code point on its own keeps JavaScript's
 * final-sigma rule out ("ΟΔΟΣ" → "οδοσ").
 */
const caseFold = (text: string): string => Array.from(text, foldCodePoint).join('');

/**
 * Python's whitespace (`str.isspace()`, used by `split()`, `strip()` and the
 * backend's `\s`). Unlike JavaScript's `\s` it has U+001C–U+001F and U+0085
 * but not U+FEFF.
 */
const SPACE = '[\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const SPACES = new RegExp(`${SPACE}+`);
const OUTER_SPACES = new RegExp(`^${SPACE}+|${SPACE}+$`, 'g');

/** Python's `' '.join(text.split())`. */
const collapseSpaces = (text: string): string => text.split(SPACES).filter(Boolean).join(' ');

export const normalizeIdentityText = (value: unknown): string => (
  typeof value === 'string' || typeof value === 'number' ? caseFold(collapseSpaces(String(value))) : ''
);

/**
 * The backend's legal suffixes, longer patterns first. Its case-insensitive
 * match also lets "i" match the dotless "ı" that folding keeps.
 */
const LEGAL_SUFFIXES = [
  '\\s+co\\.?\\s+kg\\s*$', '\\s+e\\.u\\.\\s*$', '\\s+ltd\\.?\\s*$', '\\s+[iı]nc\\.?\\s*$',
  '\\s+gmbh\\s*$', '\\s+gbr\\s*$', '\\s+kg\\s*$', '\\s+og\\s*$', '\\s+ag\\s*$',
].map(pattern => new RegExp(pattern.replaceAll('\\s', SPACE)));

export const normalizeSupplierIdentity = (value: unknown): string => (
  LEGAL_SUFFIXES.reduce((name, suffix) => name.replace(suffix, ''), normalizeIdentityText(value)).replace(OUTER_SPACES, '')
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
