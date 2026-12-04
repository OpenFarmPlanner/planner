import { isTabularFormula, type TabularFormula } from './workbookFormula';

/** Dates represent a civil date at UTC midnight. Keep IDs with leading zeros as text. */
export type TabularCell = string | number | boolean | Date | null;
/** A cell of a written sheet: a value, or a generated formula (ODS and XLSX; CSV writes its value). */
export type TabularSheetCell = TabularCell | TabularFormula;

/** A dropdown for the data rows of one column: the values of another sheet's column, or fixed choices. */
export interface TabularValidation {
  column: number;
  source: { sheet: string; column: number; firstRow: number; lastRow: number } | { values: readonly string[] };
  /** Input hint shown on the selected cell, at most 255 characters. */
  prompt?: string;
}

/**
 * Workbook presentation; CSV ignores it. Validations only warn, so a value
 * outside the list (a newly added key) can still be entered.
 */
export interface TabularLayout {
  /** Bold, frozen first row. */
  header?: boolean;
  /** Technical columns, grouped and collapsed so they can be shown again. */
  hiddenColumns?: readonly number[];
  validations?: readonly TabularValidation[];
  /** A technical sheet (a manifest), hidden but not protected; never the first sheet. */
  hidden?: boolean;
}

export interface TabularSheet {
  name: string;
  /** Includes the header. Each source is consumed once, in caller-defined order. */
  rows: Iterable<readonly TabularSheetCell[]>;
  layout?: TabularLayout;
}

export interface TabularColumn<Key extends string> {
  key: Key;
  header: string;
  /** Use id for both an entity's key and a foreign key in another dataset. */
  type: 'string' | 'number' | 'boolean' | 'date' | 'id' | 'formula';
}

function fieldValue<Key extends string>(
  record: Partial<Record<Key, TabularSheetCell>>, column: TabularColumn<Key>,
): TabularSheetCell {
  const value = Object.hasOwn(record, column.key) ? record[column.key] : null;
  if (value == null) return null;
  if (isTabularFormula(value)) {
    if (column.type === 'formula') return value;
  } else if (column.type === 'id') {
    if (typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) return String(value);
  } else if (column.type === (value instanceof Date ? 'date' : typeof value)) {
    return value;
  }
  throw new Error(`Invalid tabular field type for ${column.key}.`);
}

export function sheetFromRecords<Key extends string>(
  name: string,
  columns: readonly TabularColumn<Key>[],
  records: Iterable<Partial<Record<Key, TabularSheetCell>>>,
  layout?: TabularLayout,
): TabularSheet {
  function* rows() {
    yield columns.map(column => column.header);
    for (const record of records) yield columns.map(column => fieldValue(record, column));
  }
  return { name, rows: rows(), layout };
}

/** Numbers repeated headings of one sheet ("Notes (2)"), ignoring case, so every heading maps to one column. */
export function distinctHeadings(headings: readonly string[]): string[] {
  const used = new Set<string>();
  const counts = new Map<string, number>();
  return headings.map(heading => {
    let count = counts.get(heading.toLowerCase()) ?? 0;
    let candidate: string;
    do {
      count += 1;
      candidate = count > 1 ? `${heading} (${count})` : heading;
    } while (used.has(candidate.toLowerCase()));
    counts.set(heading.toLowerCase(), count);
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function xmlText(value: string): string {
  // XML 1.0 allows tab, CR and LF, but no other C0 controls or lone surrogates.
  return value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD');
}

export function tabularSheetNames(sheetTitles: readonly string[]): string[] {
  const used = new Set<string>(['history']); // Reserved by Excel.
  return sheetTitles.map((name, index) => {
    const stem = xmlText(name).replace(/[\\/:?*[\]\t\n\r]/g, '_').trim().replace(/^'+|'+$/g, '') || `Sheet ${index + 1}`;
    let suffix = '';
    for (let attempt = 1; ; attempt++) {
      const prefix = stem.slice(0, 31 - suffix.length).replace(/[\uD800-\uDBFF]$/u, '').replace(/'+$/g, '');
      const candidate = prefix + suffix;
      if (!used.has(candidate.toLowerCase())) {
        used.add(candidate.toLowerCase());
        return candidate;
      }
      suffix = ` (${attempt + 1})`;
    }
  });
}
