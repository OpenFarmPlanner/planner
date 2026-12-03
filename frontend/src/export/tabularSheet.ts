/** Dates represent a civil date at UTC midnight. Keep IDs with leading zeros as text. */
export type TabularCell = string | number | boolean | Date | null;
export interface TabularSheet {
  name: string;
  /** Includes the header. Each source is consumed once, in caller-defined order. */
  rows: Iterable<readonly TabularCell[]>;
}

export interface TabularColumn<Key extends string> {
  key: Key;
  header: string;
  /** Use id for both an entity's key and a foreign key in another dataset. */
  type: 'string' | 'number' | 'boolean' | 'date' | 'id';
}

function fieldValue<Key extends string>(record: Partial<Record<Key, TabularCell>>, column: TabularColumn<Key>): TabularCell {
  const value = Object.hasOwn(record, column.key) ? record[column.key] : null;
  if (value == null) return null;
  if (column.type === 'id') {
    if (typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) return String(value);
  } else if (column.type === (value instanceof Date ? 'date' : typeof value)) {
    return value;
  }
  throw new Error(`Invalid tabular field type for ${column.key}.`);
}

export function sheetFromRecords<Key extends string>(
  name: string,
  columns: readonly TabularColumn<Key>[],
  records: Iterable<Partial<Record<Key, TabularCell>>>,
): TabularSheet {
  function* rows() {
    yield columns.map(column => column.header);
    for (const record of records) yield columns.map(column => fieldValue(record, column));
  }
  return { name, rows: rows() };
}
