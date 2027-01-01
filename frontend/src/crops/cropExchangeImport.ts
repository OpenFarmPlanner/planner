import { columnLetter } from '../export/workbookFormula';
import { isFormulaCell, type SpreadsheetCell, type SpreadsheetTable } from './spreadsheetFile';
import {
  CROP_EXCHANGE_FORMAT, CROP_REF_KEY, CROP_SPREADSHEET_SCHEMA_VERSION, EXCHANGE_TABLE_COLUMNS, GROWING_METHOD_COLUMNS,
  GROWING_METHOD_NAME_KEY, MANIFEST_SECTIONS,
  NAVIGATION_HEADER_KEYS, OFFER_COLUMNS, OFFER_REF_KEY, PACKAGE_COLUMNS, PLANT_HEALTH_COLUMNS, PLANT_HEALTH_NAME_KEY,
  WORKBOOK_COLUMN_KEYS, WORKBOOK_ONLY_KEYS, headerStableKey, referenceKey, type ExchangeColumn, type ExchangeTableKey,
  type ManifestSection,
} from './cropExchangeColumns';
import { PLANT_HEALTH_STATE_LABELS } from './spreadsheetColumns';
import { CROP_EXPORT_SCHEMA_VERSION } from './exportUtils';
import { normalizeEnumValueForLookup, normalizeHeaderForLookup } from './spreadsheetColumns';
import { cropIdentityKey, cropIdentityLabel, normalizeSupplierIdentity } from './exchangeIdentity';
import type { PortableOffer, PortablePackage } from './supplierOffers';
import { cropFileLabel, FORMER_CROP_FILE_HEADINGS } from './cropFileLabels';

/**
 * Reads the supplier data and package sizes of a portable crop export and
 * attaches them to the parsed culture rows.
 *
 * Current files (#2135) link related rows by their readable crop, variety and
 * supplier. A hidden export-local key keeps a row with its record only while
 * the row still names what it named at export (the manifest records that), so
 * renamed crops and suppliers keep their rows and an edited relationship is
 * never overridden by a stale key. Files of #2000–#2092 have bracketed header
 * keys and link by keys only. Anything missing, unknown, ambiguous or
 * duplicated blocks the whole file with one message per row; nothing is guessed.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

export type ExchangeIssueCode =
  | 'missing_key' | 'duplicate_key' | 'unknown_key' | 'invalid_value' | 'duplicate_supplier'
  | 'missing_column' | 'missing_table' | 'unsupported_version' | 'formula_cell'
  | 'plant_health_edited' | 'plant_health_ambiguous' | 'plant_health_unlisted'
  | 'missing_value' | 'crop_not_found' | 'crop_ambiguous' | 'supplier_data_not_found'
  | 'duplicate_package' | 'currency_mismatch' | 'duplicate_growing_method';

export interface ExchangeIssue {
  code: ExchangeIssueCode;
  table: string;
  row?: number;
  key?: string;
  /** The header key of the offending column. */
  field?: string;
  /** The label key of that column where its field key alone is ambiguous, as on the cultures sheet. */
  fieldLabelKey?: string;
  /** The column's own heading, or its letter, where it feeds no field the message could name. */
  heading?: string;
  value?: string;
  /** Another table the message names. */
  sheet?: string;
  /** Other rows the message names. */
  rows?: number[];
  supplier?: string;
  /** The value another row already set. */
  expected?: string;
}

export interface KeyedTable {
  name: string;
  /** Stable column key per column index. */
  keys: (string | null)[];
  /** Data rows with their sheet row numbers (header = 1) and the indexes of formula cells. */
  rows: { cells: SpreadsheetCell[]; rowNumber: number; formulaColumns: number[] }[];
  /** Formulas in the header row, each blocking whether or not its cached text maps to a field. */
  headerIssues: ExchangeIssue[];
}

/** What an export-local key named when the file was exported. */
export interface ExportedRecord { crop: string; variety: string; supplier: string }

export interface ExchangeTables {
  /** `legacy`: bracketed header keys (#2000–#2092), linked by keys only. */
  layout: 'legacy' | 'current';
  /** Editable template without export-local keys or catalogue references. */
  template?: boolean;
  cultures: SpreadsheetTable;
  /** The manifest's culture headings (normalized) → field key; they win over label lookups. */
  cultureHeadings: ReadonlyMap<string, string>;
  offers?: KeyedTable;
  packages?: KeyedTable;
  plantHealth?: KeyedTable;
  growingMethods?: KeyedTable;
  records: ReadonlyMap<string, ExportedRecord>;
  issues: ExchangeIssue[];
}

/** Columns a #2000–#2092 file only showed for reading, often as lookup formulas. */
const LEGACY_CONTEXT_KEYS: Record<string, readonly string[]> = {
  supplier_offers: ['crop_name', 'variety'],
  package_sizes: ['crop_name', 'variety', 'supplier_name', 'package_currency'],
  plant_health: ['crop_name', 'variety'],
};
/** Context headers before #2135 that the current schema labels differently. */
const LEGACY_HEADER_KEYS: Record<string, string> = { crop_name: 'form.name', supplier_name: 'form.supplier', package_currency: 'form.offerCurrency' };

const labelLookup = (columns: readonly ExchangeColumn[], translators: T[], legacy = false): Map<string, string> => {
  const lookup = new Map<string, string>();
  for (const t of translators) {
    for (const column of columns) {
      lookup.set(normalizeHeaderForLookup(cropFileLabel(t, column.headerKey)), column.key);
      for (const heading of FORMER_CROP_FILE_HEADINGS[column.headerKey] ?? []) {
        lookup.set(normalizeHeaderForLookup(heading), column.key);
      }
      if (legacy && LEGACY_HEADER_KEYS[column.key]) lookup.set(normalizeHeaderForLookup(t(LEGACY_HEADER_KEYS[column.key])), column.key);
    }
    for (const [key, headerKey] of Object.entries(NAVIGATION_HEADER_KEYS)) {
      if (!lookup.has(normalizeHeaderForLookup(t(headerKey)))) lookup.set(normalizeHeaderForLookup(t(headerKey)), key);
    }
  }
  return lookup;
};

const formulaColumnsOf = (table: SpreadsheetTable, row: number, width: number): number[] => (
  Array.from({ length: width }, (_cell, col) => col).filter(col => isFormulaCell(table, row, col))
);

const toKeyedTable = (table: SpreadsheetTable, keyOf: (header: SpreadsheetCell) => string | null): KeyedTable => {
  const [header = [], ...rows] = table.rows;
  return {
    name: table.name,
    keys: header.map(keyOf),
    headerIssues: formulaColumnsOf(table, 0, header.length).map(col => headerFormulaIssue(table, col, keyOf(header[col]))),
    rows: rows.map((cells, index) => ({
      cells, rowNumber: index + 2,
      formulaColumns: cells.flatMap((_cell, col) => (isFormulaCell(table, index + 1, col) ? [col] : [])),
    })).filter(({ cells }) => cells.some(cell => cell !== null && String(cell).trim() !== '')),
  };
};

/** A #2000–#2092 table: bracketed keys first, then localized labels. */
export const keyedTable = (table: SpreadsheetTable, columns: readonly ExchangeColumn[], translators: T[]): KeyedTable => {
  const labels = labelLookup(columns, translators, true);
  return toKeyedTable(table, cell => headerStableKey(cell)
    ?? (typeof cell === 'string' ? labels.get(normalizeHeaderForLookup(cell)) ?? null : null));
};

/**
 * A formula in a column the import reads would import its cached result,
 * which the application calculated and may be stale; only literal values
 * count. Every heading is checked, since its text decides whether and where a
 * column is read. Navigation links (and the context columns of older files)
 * may hold formulas below their headings.
 */
export const formulaIssues = (table: KeyedTable, read: ReadonlySet<string>): ExchangeIssue[] => [
  ...table.headerIssues,
  ...table.rows.flatMap(({ rowNumber, formulaColumns }) => formulaColumns
    .filter(col => read.has(table.keys[col] ?? ''))
    .map(col => ({ code: 'formula_cell' as const, table: table.name, row: rowNumber, field: table.keys[col] ?? '' }))),
];

const readColumns = (columns: readonly ExchangeColumn[], layout: ExchangeTables['layout'], table: string): Set<string> => (
  new Set(columns.map(column => column.key).filter(key => layout === 'current' || !LEGACY_CONTEXT_KEYS[table]?.includes(key)))
);

const headerKeys = (table: SpreadsheetTable): Set<string> => new Set(
  (table.rows[0] ?? []).map(headerStableKey).filter((key): key is string => key !== null),
);

const isLegacyTable = (table: SpreadsheetTable): boolean => {
  const keys = headerKeys(table);
  return [CROP_REF_KEY, OFFER_REF_KEY, PLANT_HEALTH_NAME_KEY].some(key => keys.has(key)) || (keys.has('key') && keys.has('value'));
};

/** The tables of a #2000–#2092 export, by their bracketed header keys. */
function classifyLegacyTables(tables: SpreadsheetTable[], translators: T[]): ExchangeTables {
  let offers: SpreadsheetTable | undefined;
  let packages: SpreadsheetTable | undefined;
  let info: SpreadsheetTable | undefined;
  let plantHealth: SpreadsheetTable | undefined;
  const others: SpreadsheetTable[] = [];
  for (const table of tables) {
    const keys = headerKeys(table);
    if (keys.has(OFFER_REF_KEY) && keys.has(CROP_REF_KEY)) offers ??= table;
    else if (keys.has(PLANT_HEALTH_NAME_KEY) && keys.has(CROP_REF_KEY)) plantHealth ??= table;
    else if (keys.has(OFFER_REF_KEY) && keys.has('size_value')) packages ??= table;
    else if (keys.has('key') && keys.has('value')) info ??= table;
    else if (!keys.has(WORKBOOK_COLUMN_KEYS.guide)) others.push(table);
  }
  const issues: ExchangeIssue[] = [];
  if (info) {
    // The columns are found by their header keys, so a reordered info sheet still reads.
    const table = info;
    const header = (table.rows[0] ?? []).map(headerStableKey);
    const [keyColumn, valueColumn] = [header.indexOf('key'), header.indexOf('value')];
    const labelKeys = new Map([[keyColumn, 'export.columns.infoKey'], [valueColumn, 'export.columns.infoValue']]);
    const formulas = [
      ...formulaColumnsOf(table, 0, header.length).map(col => headerFormulaIssue(table, col, header[col], labelKeys.get(col))),
      ...table.rows.slice(1).flatMap((_row, index) => [...labelKeys].filter(([col]) => isFormulaCell(table, index + 1, col))
        .map(([col, fieldLabelKey]): ExchangeIssue => ({
          code: 'formula_cell', table: table.name, row: index + 2, field: header[col] ?? '', fieldLabelKey,
        }))),
    ];
    const values = new Map(table.rows.slice(1).map(row => [String(row[keyColumn] ?? ''), row[valueColumn]]));
    const version = Number(values.get('schema_version'));
    issues.push(...formulas);
    if (!formulas.length && (values.get('format') !== CROP_EXCHANGE_FORMAT || !(version <= CROP_EXPORT_SCHEMA_VERSION))) {
      issues.push({ code: 'unsupported_version', table: info.name });
    }
  }
  if (packages && !offers) issues.push({ code: 'missing_table', table: 'supplier_offers' });
  return {
    layout: 'legacy',
    cultures: others.find(table => table.rows.length > 0) ?? { name: '', rows: [] },
    cultureHeadings: new Map(),
    offers: offers && keyedTable(offers, OFFER_COLUMNS, translators),
    packages: packages && keyedTable(packages, PACKAGE_COLUMNS, translators),
    plantHealth: plantHealth && keyedTable(plantHealth, PLANT_HEALTH_COLUMNS, translators),
    records: new Map(),
    issues,
  };
}

const text = (cell: SpreadsheetCell | undefined): string => (cell === null || cell === undefined ? '' : String(cell).trim());

const isManifest = (table: SpreadsheetTable): boolean => table.rows.some(
  row => text(row[0]) === 'format' && text(row[1]) === CROP_EXCHANGE_FORMAT,
);

interface Manifest {
  properties: Map<string, string>;
  /** Table key → normalized heading → field key. */
  headings: Map<string, Map<string, string>>;
  /** Table key → sheet name. */
  sheets: Map<string, string>;
  records: Map<string, ExportedRecord>;
  /** Formulas in any of its cells; a manifest with any is never used. */
  formulaIssues: ExchangeIssue[];
}

/** The manifest's sections, recognised by their heading rows in any supported language. */
function readManifest(table: SpreadsheetTable, translators: T[]): Manifest {
  const sectionRows = new Map<string, ManifestSection>();
  for (const t of translators) {
    for (const [section, keys] of Object.entries(MANIFEST_SECTIONS) as [ManifestSection, readonly string[]][]) {
      sectionRows.set(keys.map(key => normalizeHeaderForLookup(t(key))).join('\u0000'), section);
    }
  }
  const manifest: Manifest = {
    properties: new Map(), headings: new Map(), sheets: new Map(), records: new Map(), formulaIssues: [],
  };
  let section: ManifestSection = 'properties';
  for (const [index, row] of table.rows.entries()) {
    const cells = row.map(text);
    while (cells.length && !cells.at(-1)) cells.pop();
    const heading = sectionRows.get(cells.map(normalizeHeaderForLookup).join('\u0000'));
    section = heading ?? section;
    // A stale cached heading would shift the sections, so every cell counts, named by its column's label or letter.
    const labelKeys: readonly string[] = MANIFEST_SECTIONS[section];
    manifest.formulaIssues.push(...formulaColumnsOf(table, index, row.length).map((col): ExchangeIssue => (labelKeys[col]
      ? { code: 'formula_cell', table: table.name, row: index + 1, field: labelKeys[col], fieldLabelKey: labelKeys[col] }
      : { code: 'formula_cell', table: table.name, row: index + 1, heading: columnLetter(col) })));
    if (heading) continue;
    if (section === 'properties') manifest.properties.set(cells[0] ?? '', cells[1] ?? '');
    else if (section === 'columns') {
      const [tableKey = '', sheet = '', , columnHeading = '', field = ''] = cells;
      const headings = manifest.headings.get(tableKey) ?? new Map<string, string>();
      headings.set(normalizeHeaderForLookup(columnHeading), field);
      manifest.headings.set(tableKey, headings);
      manifest.sheets.set(tableKey, sheet);
    } else if (section === 'records' && cells[0]) {
      manifest.records.set(cells[0], { crop: cells[1] ?? '', variety: cells[2] ?? '', supplier: cells[3] ?? '' });
    }
  }
  return manifest;
}

type RelatedTableKey = Exclude<ExchangeTableKey, 'cultures'>;

/** A related table of a current file: its columns by the manifest's headings, then by labels of every language. */
function currentKeyedTable(table: SpreadsheetTable, kind: RelatedTableKey, manifest: Manifest | undefined, translators: T[]): KeyedTable {
  const labels = labelLookup(EXCHANGE_TABLE_COLUMNS[kind], translators);
  const exact = manifest?.headings.get(kind);
  return toKeyedTable(table, cell => {
    const heading = normalizeHeaderForLookup(text(cell));
    return exact?.get(heading) ?? labels.get(heading) ?? null;
  });
}

/** Which related table a sheet is, by its name in the manifest, else by the columns it has. */
function relatedKind(table: SpreadsheetTable, manifest: Manifest | undefined, translators: T[]): RelatedTableKey | 'guide' | null {
  for (const [key, sheet] of manifest?.sheets ?? []) {
    if (sheet === table.name && (key === 'guide' || key in EXCHANGE_TABLE_COLUMNS)) return key as RelatedTableKey | 'guide';
  }
  const header = new Set((table.rows[0] ?? []).map(cell => normalizeHeaderForLookup(text(cell))));
  if (translators.some(t => header.has(normalizeHeaderForLookup(t('export.tables.guide')))) && header.size === 1) return 'guide';
  const has = (kind: RelatedTableKey, ...keys: string[]) => {
    const mapped = new Set(currentKeyedTable({ name: table.name, rows: table.rows.slice(0, 1) }, kind, manifest, translators).keys);
    return keys.every(key => mapped.has(key));
  };
  if (has('package_sizes', 'size_value', 'size_unit', 'supplier_name')) return 'package_sizes';
  if (has('plant_health', PLANT_HEALTH_NAME_KEY, 'crop_name')) return 'plant_health';
  if (has('growing_methods', GROWING_METHOD_NAME_KEY, 'crop_name')) return 'growing_methods';
  if (has('supplier_offers', 'crop_name', 'supplier_name')) return 'supplier_offers';
  return null;
}

/**
 * The tables of a #2135 export. A file counts as one when it has the manifest,
 * or several tables of which one has an export-local key column; a single
 * sheet without them is a flat culture table.
 */
function classifyCurrentTables(tables: SpreadsheetTable[], translators: T[]): ExchangeTables | null {
  const manifestTable = tables.find(isManifest);
  const read = manifestTable ? readManifest(manifestTable, translators) : undefined;
  // Cached formula results may map columns to the wrong fields: such a manifest blocks the file and is not used.
  const manifest = read && !read.formulaIssues.length ? read : undefined;
  const related: Partial<Record<RelatedTableKey, KeyedTable>> = {};
  const others: SpreadsheetTable[] = [];
  for (const table of tables) {
    if (table === manifestTable) continue;
    const kind = relatedKind(table, manifest, translators);
    if (kind === 'guide') continue;
    if (kind && !related[kind]) related[kind] = currentKeyedTable(table, kind, manifest, translators);
    else others.push(table);
  }
  const keyLabels = new Set(translators.flatMap(t => ['export.columns.cropKey', 'export.columns.offerKey']
    .map(key => normalizeHeaderForLookup(t(key)))));
  const hasKeyColumn = tables.some(table => (table.rows[0] ?? []).some(cell => keyLabels.has(normalizeHeaderForLookup(text(cell)))));
  if (!manifestTable && !(tables.length > 1 && hasKeyColumn && Object.keys(related).length)) return null;
  const issues: ExchangeIssue[] = [...read?.formulaIssues ?? []];
  if (manifest) {
    const version = Number(manifest.properties.get('schema_version'));
    if (!(version <= CROP_SPREADSHEET_SCHEMA_VERSION)) issues.push({ code: 'unsupported_version', table: manifestTable!.name });
  }
  const template = manifest?.properties.get('workbook_kind') === 'import_template';
  if (related.package_sizes && !related.supplier_offers && (!template || related.package_sizes.rows.length)) {
    issues.push({ code: 'missing_table', table: 'supplier_offers' });
  }
  const cultureSheet = manifest?.sheets.get('cultures');
  return {
    layout: 'current',
    template,
    cultures: others.find(table => table.name === cultureSheet) ?? others.find(table => table.rows.length > 0) ?? { name: '', rows: [] },
    cultureHeadings: manifest?.headings.get('cultures') ?? new Map(),
    offers: related.supplier_offers,
    packages: related.package_sizes,
    plantHealth: related.plant_health,
    growingMethods: related.growing_methods,
    records: manifest?.records ?? new Map(),
    issues,
  };
}

/**
 * Splits the tables of a workbook or archive into cultures, supplier data,
 * package sizes and pest and disease entries, or returns null for a flat culture sheet.
 */
export function classifyExchangeTables(tables: SpreadsheetTable[], translators: T[]): ExchangeTables | null {
  return tables.some(isLegacyTable) ? classifyLegacyTables(tables, translators) : classifyCurrentTables(tables, translators);
}

export const cellOf = (table: KeyedTable, cells: SpreadsheetCell[], key: string): SpreadsheetCell => {
  const index = table.keys.indexOf(key);
  return index === -1 ? null : cells[index] ?? null;
};

export const textOf = (value: SpreadsheetCell): string => (
  value === null || value === undefined ? '' : String(value).trim()
);

interface CellReader {
  table: KeyedTable;
  issues: ExchangeIssue[];
  enumMaps: Map<string, Map<string, string>>;
}

function readNumber(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number, key: string): number | null | undefined {
  const value = cellOf(reader.table, cells, key);
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const raw = textOf(value);
  if (!raw) return null;
  const number = /^-?\d+(?:[.,]\d+)?$/.test(raw) ? Number(raw.replace(',', '.')) : NaN;
  if (Number.isFinite(number)) return number;
  reader.issues.push({ code: 'invalid_value', table: reader.table.name, row: rowNumber, field: key, value: raw });
  return undefined;
}

function readEnum(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number, key: string, fallback?: string): string | undefined {
  const raw = textOf(cellOf(reader.table, cells, key));
  if (!raw && fallback) return fallback;
  const code = reader.enumMaps.get(key)?.get(normalizeEnumValueForLookup(raw));
  if (code) return code;
  reader.issues.push({ code: 'invalid_value', table: reader.table.name, row: rowNumber, field: key, value: raw });
  return undefined;
}

const decimal = (value: number | null | undefined): string | null => (
  value === null || value === undefined ? null : String(value)
);

const enumMaps = (columns: readonly ExchangeColumn[], translators: T[]): Map<string, Map<string, string>> => new Map(
  columns.filter(column => column.options).map(column => {
    const map = new Map<string, string>();
    for (const [code, labelKey] of Object.entries(column.options ?? {})) {
      map.set(normalizeEnumValueForLookup(code), code);
      for (const t of translators) map.set(normalizeEnumValueForLookup(t(labelKey)), code);
    }
    return [column.key, map];
  }),
);

/** The culture a related row belongs to. */
export interface CultureIndex {
  /** The entry index of the row's culture, or null after reporting why there is none. */
  resolve(table: KeyedTable, cells: SpreadsheetCell[], rowNumber: number, issues: ExchangeIssue[]): number | null;
  /** The entry index of a culture by its readable name and variety, or null after reporting. */
  find(name: string, variety: string, table: KeyedTable, rowNumber: number, issues: ExchangeIssue[]): number | null;
}

interface CultureInput {
  entries: readonly Record<string, unknown>[];
  refs: readonly (string | null)[];
  rowNumbers: readonly number[];
  table: string;
}

/** A key that several rows carry belongs to the one row still naming what the key named at export, if any. */
function uniqueKeys<R>(rows: readonly R[], keyOf: (row: R) => string | null, isUnchanged: (row: R, key: string) => boolean): Map<string, R> {
  const byKey = new Map<string, R[]>();
  for (const row of rows) {
    const key = keyOf(row);
    if (key) byKey.set(key, [...byKey.get(key) ?? [], row]);
  }
  const unique = new Map<string, R>();
  for (const [key, candidates] of byKey) {
    const owners = candidates.length === 1 ? candidates : candidates.filter(row => isUnchanged(row, key));
    if (owners.length === 1) unique.set(key, owners[0]);
  }
  return unique;
}

/** #2000–#2092: a related row names its culture by key only. */
function legacyCultureIndex({ refs, rowNumbers, table }: CultureInput, issues: ExchangeIssue[]): CultureIndex {
  const byKey = new Map<string, number>();
  refs.forEach((ref, index) => {
    if (!ref) return;
    if (byKey.has(ref)) issues.push({ code: 'duplicate_key', table, row: rowNumbers[index], key: ref });
    else byKey.set(ref, index);
  });
  const resolve: CultureIndex['resolve'] = (related, cells, rowNumber, rowIssues) => {
    const ref = referenceKey(textOf(cellOf(related, cells, CROP_REF_KEY)), key => byKey.has(key));
    if (!ref) rowIssues.push({ code: 'missing_key', table: related.name, row: rowNumber });
    else if (!byKey.has(ref)) rowIssues.push({ code: 'unknown_key', table: related.name, row: rowNumber, key: ref });
    return byKey.get(ref) ?? null;
  };
  return { resolve, find: () => null };
}

/** #2135: a related row names its culture by crop and variety; see the module comment for hidden keys. */
function currentCultureIndex(
  { entries, refs, rowNumbers, table }: CultureInput, records: ReadonlyMap<string, ExportedRecord>,
): CultureIndex {
  const identities = entries.map(entry => cropIdentityKey(entry.name, entry.variety));
  const exportedIdentity = (key: string) => {
    const record = records.get(key);
    return record ? cropIdentityKey(record.crop, record.variety) : null;
  };
  const indexes = entries.map((_entry, index) => index);
  const byKey = uniqueKeys(indexes, index => refs[index], (index, key) => identities[index] === exportedIdentity(key));
  const byIdentity = new Map<string, number[]>();
  identities.forEach((identity, index) => byIdentity.set(identity, [...byIdentity.get(identity) ?? [], index]));

  const find: CultureIndex['find'] = (name, variety, related, rowNumber, issues) => {
    const candidates = byIdentity.get(cropIdentityKey(name, variety)) ?? [];
    if (candidates.length === 1) return candidates[0];
    const base = { table: related.name, row: rowNumber, value: cropIdentityLabel(name, variety), sheet: table };
    if (candidates.length) issues.push({ ...base, code: 'crop_ambiguous', rows: candidates.map(index => rowNumbers[index]) });
    else issues.push({ ...base, code: 'crop_not_found' });
    return null;
  };
  const resolve: CultureIndex['resolve'] = (related, cells, rowNumber, issues) => {
    const name = textOf(cellOf(related, cells, 'crop_name'));
    const variety = textOf(cellOf(related, cells, 'variety'));
    if (!name) {
      issues.push({ code: 'missing_value', table: related.name, row: rowNumber, field: 'crop_name' });
      return null;
    }
    const key = textOf(cellOf(related, cells, CROP_REF_KEY));
    const owner = key ? byKey.get(key) : undefined;
    if (owner !== undefined && exportedIdentity(key) === cropIdentityKey(name, variety)) return owner;
    return find(name, variety, related, rowNumber, issues);
  };
  return { resolve, find };
}

export function cultureIndex(tables: ExchangeTables, input: CultureInput, issues: ExchangeIssue[]): CultureIndex {
  return tables.layout === 'legacy' ? legacyCultureIndex(input, issues) : currentCultureIndex(input, tables.records);
}

interface OfferRow {
  cropIndex: number;
  offer: PortableOffer;
  key: string | null;
  rowNumber: number;
  /** The row's readable crop and supplier, as `cropIdentityKey` + supplier identity. */
  identity: string;
}

const offerIdentity = (name: unknown, variety: unknown, supplier: unknown): string => (
  `${cropIdentityKey(name, variety)}\u0000${normalizeSupplierIdentity(supplier)}`
);

function readOfferValues(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number, supplierName: string): PortableOffer {
  const { table } = reader;
  return {
    supplier_name: supplierName,
    supplier_homepage_url: textOf(cellOf(table, cells, 'supplier_homepage_url')),
    supplier_product_name: textOf(cellOf(table, cells, 'supplier_product_name')),
    supplier_product_url: textOf(cellOf(table, cells, 'supplier_product_url')),
    supplier_url: textOf(cellOf(table, cells, 'supplier_url')),
    source_url: textOf(cellOf(table, cells, 'source_url')),
    seed_status: readEnum(reader, cells, rowNumber, 'seed_status', 'unknown') as PortableOffer['seed_status'],
    seed_exemption_status: readEnum(reader, cells, rowNumber, 'seed_exemption_status', 'unknown') as PortableOffer['seed_exemption_status'],
    germination_rate: readNumber(reader, cells, rowNumber, 'germination_rate') ?? null,
    package_currency: textOf(cellOf(table, cells, 'package_currency')).toUpperCase(),
    notes: textOf(cellOf(table, cells, 'notes')),
    packages: [],
  };
}

function readOffers(
  tables: ExchangeTables, table: KeyedTable, cultures: CultureIndex, translators: T[], issues: ExchangeIssue[],
): OfferRow[] {
  const reader: CellReader = { table, issues, enumMaps: enumMaps(OFFER_COLUMNS, translators) };
  const legacy = tables.layout === 'legacy';
  const offers: OfferRow[] = [];
  const legacyKeys = new Set<string>();
  const bySupplier = new Map<string, number>();
  for (const { cells, rowNumber } of table.rows) {
    const key = textOf(cellOf(table, cells, OFFER_REF_KEY)) || null;
    const supplierName = textOf(cellOf(table, cells, 'supplier_name'));
    const before = issues.length;
    if (legacy && !key) issues.push({ code: 'missing_key', table: table.name, row: rowNumber });
    else if (legacy && legacyKeys.has(key!)) issues.push({ code: 'duplicate_key', table: table.name, row: rowNumber, key: key! });
    const cropIndex = legacy && issues.length !== before ? null : cultures.resolve(table, cells, rowNumber, issues);
    if (!supplierName) {
      issues.push(legacy
        ? { code: 'invalid_value', table: table.name, row: rowNumber, field: 'supplier_name', value: '' }
        : { code: 'missing_value', table: table.name, row: rowNumber, field: 'supplier_name' });
    }
    const offer = readOfferValues(reader, cells, rowNumber, supplierName);
    if (issues.length !== before || cropIndex === null) continue;
    if (key) legacyKeys.add(key);
    const crop = `${cropIndex}\u0000${normalizeSupplierIdentity(supplierName)}`;
    if (bySupplier.has(crop)) {
      issues.push({ code: 'duplicate_supplier', table: table.name, row: rowNumber, value: supplierName, rows: [bySupplier.get(crop)!] });
      continue;
    }
    bySupplier.set(crop, rowNumber);
    offers.push({
      cropIndex, offer, key, rowNumber,
      identity: offerIdentity(cellOf(table, cells, 'crop_name'), cellOf(table, cells, 'variety'), supplierName),
    });
  }
  return offers;
}

/** #2000–#2092: a package row names its offer by key only. */
function readLegacyPackages(table: KeyedTable, offers: readonly OfferRow[], translators: T[], issues: ExchangeIssue[]): void {
  const reader: CellReader = { table, issues, enumMaps: enumMaps(PACKAGE_COLUMNS, translators) };
  const byKey = new Map(offers.flatMap(row => (row.key ? [[row.key, row] as const] : [])));
  for (const { cells, rowNumber } of table.rows) {
    const ref = referenceKey(textOf(cellOf(table, cells, OFFER_REF_KEY)), key => byKey.has(key));
    const before = issues.length;
    const target = byKey.get(ref);
    if (!ref) issues.push({ code: 'missing_key', table: table.name, row: rowNumber });
    else if (!target) issues.push({ code: 'unknown_key', table: table.name, row: rowNumber, key: ref });
    const size = readPackageSize(reader, cells, rowNumber);
    const unit = readEnum(reader, cells, rowNumber, 'size_unit') as PortablePackage['size_unit'] | undefined;
    const price = decimal(readNumber(reader, cells, rowNumber, 'price'));
    if (issues.length === before && target && size && unit) {
      target.offer.packages.push({ size_value: size, size_unit: unit, price });
    }
  }
}

function readPackageSize(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number): number | null | undefined {
  const size = readNumber(reader, cells, rowNumber, 'size_value');
  if (size === null || (size !== undefined && size <= 0)) {
    reader.issues.push({
      code: 'invalid_value', table: reader.table.name, row: rowNumber, field: 'size_value',
      value: textOf(cellOf(reader.table, cells, 'size_value')),
    });
  }
  return size;
}

/**
 * #2135: a package row names its supplier data by crop, variety and supplier;
 * a hidden key keeps it with its record while those still read as exported.
 * Its currency must match the record's, which it supplies when the record has none.
 */
function readCurrentPackages(
  table: KeyedTable, offers: readonly OfferRow[], cultures: CultureIndex, records: ReadonlyMap<string, ExportedRecord>,
  offerTable: string, translators: T[], issues: ExchangeIssue[],
): void {
  const reader: CellReader = { table, issues, enumMaps: enumMaps(PACKAGE_COLUMNS, translators) };
  const byKey = uniqueKeys(offers, row => row.key, (row, key) => {
    const record = records.get(key);
    return Boolean(record) && row.identity === offerIdentity(record!.crop, record!.variety, record!.supplier);
  });
  const byCropSupplier = new Map(offers.map(row => [`${row.cropIndex}\u0000${normalizeSupplierIdentity(row.offer.supplier_name)}`, row]));
  const seen = new Map<OfferRow, Map<string, number>>();
  for (const { cells, rowNumber } of table.rows) {
    const before = issues.length;
    const name = textOf(cellOf(table, cells, 'crop_name'));
    const variety = textOf(cellOf(table, cells, 'variety'));
    const supplier = textOf(cellOf(table, cells, 'supplier_name'));
    if (!name) issues.push({ code: 'missing_value', table: table.name, row: rowNumber, field: 'crop_name' });
    if (!supplier) issues.push({ code: 'missing_value', table: table.name, row: rowNumber, field: 'supplier_name' });
    const size = readPackageSize(reader, cells, rowNumber);
    const unit = readEnum(reader, cells, rowNumber, 'size_unit') as PortablePackage['size_unit'] | undefined;
    const price = decimal(readNumber(reader, cells, rowNumber, 'price'));
    if (issues.length !== before || !size || !unit) continue;
    const key = textOf(cellOf(table, cells, OFFER_REF_KEY));
    const record = key ? records.get(key) : undefined;
    let target = record && offerIdentity(name, variety, supplier) === offerIdentity(record.crop, record.variety, record.supplier)
      ? byKey.get(key) : undefined;
    if (!target) {
      const cropIndex = cultures.find(name, variety, table, rowNumber, issues);
      if (cropIndex === null) continue;
      target = byCropSupplier.get(`${cropIndex}\u0000${normalizeSupplierIdentity(supplier)}`);
      if (!target) {
        issues.push({
          code: 'supplier_data_not_found', table: table.name, row: rowNumber, value: cropIdentityLabel(name, variety),
          supplier, sheet: offerTable,
        });
        continue;
      }
    }
    const sizes = seen.get(target) ?? new Map<string, number>();
    const sizeKey = `${unit}\u0000${size}`;
    if (sizes.has(sizeKey)) {
      issues.push({
        code: 'duplicate_package', table: table.name, row: rowNumber, rows: [sizes.get(sizeKey)!],
        value: `${textOf(cellOf(table, cells, 'size_value'))} ${textOf(cellOf(table, cells, 'size_unit'))}`,
      });
      continue;
    }
    sizes.set(sizeKey, rowNumber);
    seen.set(target, sizes);
    const currency = textOf(cellOf(table, cells, 'package_currency')).toUpperCase();
    if (currency && target.offer.package_currency && currency !== target.offer.package_currency) {
      issues.push({
        code: 'currency_mismatch', table: table.name, row: rowNumber, value: currency, expected: target.offer.package_currency,
      });
      continue;
    }
    if (currency) target.offer.package_currency = currency;
    target.offer.packages.push({ size_value: size, size_unit: unit, price });
  }
}

/**
 * Adds `supplier_offers` to every culture entry. Entries, `refs` and
 * `cultureRowNumbers` run in parallel.
 */
export function attachExchangeOffers(
  tables: ExchangeTables,
  entries: Record<string, unknown>[],
  cultures: CultureIndex,
  input: { refs: readonly (string | null)[]; formulaRefRows: readonly number[] },
  translators: T[],
): ExchangeIssue[] {
  const issues: ExchangeIssue[] = [];
  for (const row of input.formulaRefRows) {
    issues.push({ code: 'formula_cell', table: tables.cultures.name, row, field: CROP_REF_KEY });
  }
  if (!tables.offers) return issues;
  if (tables.layout === 'legacy' && tables.offers.rows.length && !input.refs.some(Boolean)) {
    issues.push({ code: 'missing_column', table: tables.cultures.name, field: CROP_REF_KEY });
    return issues;
  }
  issues.push(...formulaIssues(tables.offers, readColumns(OFFER_COLUMNS, tables.layout, 'supplier_offers')));
  if (tables.packages) issues.push(...formulaIssues(tables.packages, readColumns(PACKAGE_COLUMNS, tables.layout, 'package_sizes')));
  const offers = readOffers(tables, tables.offers, cultures, translators, issues);
  if (tables.packages && tables.layout === 'legacy') readLegacyPackages(tables.packages, offers, translators, issues);
  else if (tables.packages) {
    readCurrentPackages(tables.packages, offers, cultures, tables.records, tables.offers.name, translators, issues);
  }
  entries.forEach(entry => { entry.supplier_offers = []; });
  for (const { cropIndex, offer } of offers) {
    (entries[cropIndex].supplier_offers as PortableOffer[]).push(offer);
  }
  return issues;
}

const METHOD_NUMBER_KEYS = [
  'growth_duration_days', 'harvest_duration_days', 'propagation_duration_days', 'row_spacing_cm', 'distance_within_row_cm',
] as const;
const METHOD_WINDOW_KEYS = GROWING_METHOD_COLUMNS.map(column => column.key).filter(key => key.endsWith('_windows'));

/** One method row as an import item: empty cells are left out, so they keep the method's value. */
function readGrowingMethod(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number, name: string): Record<string, unknown> {
  const { table } = reader;
  const item: Record<string, unknown> = { name };
  if (textOf(cellOf(table, cells, 'cultivation_type'))) {
    item.cultivation_type = readEnum(reader, cells, rowNumber, 'cultivation_type');
  }
  for (const key of METHOD_NUMBER_KEYS) {
    const value = readNumber(reader, cells, rowNumber, key);
    if (value !== null && value !== undefined) item[key] = value;
  }
  // The server parses window text like the culture sheet's window cells.
  for (const key of METHOD_WINDOW_KEYS) {
    const value = textOf(cellOf(table, cells, key));
    if (value) item[key] = value;
  }
  return item;
}

/**
 * Adds `growing_methods` to the cultures that have method rows (#2912). A
 * culture without rows keeps its methods, and the server adds and updates
 * methods by name: the file never removes one.
 */
export function attachGrowingMethods(
  tables: ExchangeTables, entries: Record<string, unknown>[], cultures: CultureIndex, translators: T[],
): ExchangeIssue[] {
  const table = tables.growingMethods;
  if (!table) return [];
  const issues = formulaIssues(table, readColumns(GROWING_METHOD_COLUMNS, tables.layout, 'growing_methods'));
  const reader: CellReader = { table, issues, enumMaps: enumMaps(GROWING_METHOD_COLUMNS, translators) };
  const seen = new Map<string, number>();
  const methods = new Map<number, Record<string, unknown>[]>();
  for (const { cells, rowNumber } of table.rows) {
    const before = issues.length;
    const cropIndex = cultures.resolve(table, cells, rowNumber, issues);
    const name = textOf(cellOf(table, cells, GROWING_METHOD_NAME_KEY));
    if (!name) issues.push({ code: 'missing_value', table: table.name, row: rowNumber, field: GROWING_METHOD_NAME_KEY });
    const item = readGrowingMethod(reader, cells, rowNumber, name);
    if (issues.length !== before || cropIndex === null) continue;
    const identity = `${cropIndex}\u0000${name.replace(/\s+/g, ' ').toLocaleLowerCase()}`;
    if (seen.has(identity)) {
      issues.push({ code: 'duplicate_growing_method', table: table.name, row: rowNumber, value: name, rows: [seen.get(identity)!] });
      continue;
    }
    seen.set(identity, rowNumber);
    methods.set(cropIndex, [...methods.get(cropIndex) ?? [], item]);
  }
  for (const [cropIndex, items] of methods) entries[cropIndex].growing_methods = items;
  return issues;
}

/** The columns a pest and disease table's formula check covers. */
export const plantHealthReadColumns = (layout: ExchangeTables['layout']): Set<string> => (
  readColumns(PLANT_HEALTH_COLUMNS, layout, 'plant_health')
);

/** Culture headers of the navigation columns in every language, which the culture import skips. */
export const navigationHeadings = (translators: T[]): Set<string> => new Set(
  translators.flatMap(t => Object.values(NAVIGATION_HEADER_KEYS).map(key => normalizeHeaderForLookup(t(key)))),
);

export const isWorkbookOnlyKey = (key: string | null | undefined): boolean => Boolean(key && WORKBOOK_ONLY_KEYS.has(key));

const FIELD_LABEL_KEYS = new Map(
  [
    ...OFFER_COLUMNS, ...PACKAGE_COLUMNS, ...PLANT_HEALTH_COLUMNS, ...GROWING_METHOD_COLUMNS,
    { key: 'plant_health_names', headerKey: 'plantHealth.spreadsheet.names' },
    { key: 'plant_health_state', headerKey: 'plantHealth.spreadsheet.state' },
  ].map(column => [column.key, column.headerKey]),
);

/**
 * A formula in a heading of a portable table. Its cached text decides whether
 * and where the column is read, so it blocks the file even where it maps to
 * nothing; such a column is named by that text, or by its letter.
 */
export const headerFormulaIssue = (
  table: SpreadsheetTable, col: number, field?: string | null, fieldLabelKey?: string,
): ExchangeIssue => (field && (fieldLabelKey || FIELD_LABEL_KEYS.has(field))
  ? { code: 'formula_cell', table: table.name, row: 1, field, ...(fieldLabelKey && { fieldLabelKey }) }
  : { code: 'formula_cell', table: table.name, row: 1, heading: text(table.rows[0]?.[col]) || columnLetter(col) });

export const formatExchangeIssue = (issue: ExchangeIssue, t: T): string => {
  const tableKeys: Record<string, string> = {
    supplier_offers: 'export.tables.supplierOffers', plant_health: 'export.tables.plantHealth',
    growing_methods: 'export.tables.growingMethods',
  };
  const table = issue.table in tableKeys ? t(tableKeys[issue.table]) : issue.table;
  const fieldLabelKey = issue.field ? (issue.fieldLabelKey ?? FIELD_LABEL_KEYS.get(issue.field)) : undefined;
  const field = issue.heading ?? (fieldLabelKey ? cropFileLabel(t, fieldLabelKey) : (issue.field ?? ''));
  // The edited-entries message names the source, which the issue holds as a state code.
  const value = issue.code === 'plant_health_edited' && issue.value && issue.value in PLANT_HEALTH_STATE_LABELS
    ? t(PLANT_HEALTH_STATE_LABELS[issue.value as keyof typeof PLANT_HEALTH_STATE_LABELS]) : issue.value;
  const values = {
    table, row: issue.row, key: issue.key, field, value, sheet: issue.sheet, supplier: issue.supplier,
    expected: issue.expected, rows: issue.rows?.join(', '), own: t(PLANT_HEALTH_STATE_LABELS.own),
  };
  const keys: Record<ExchangeIssueCode, string> = {
    missing_key: 'import.exchange.missingKey', duplicate_key: 'import.exchange.duplicateKey',
    unknown_key: 'import.exchange.unknownKey', invalid_value: 'import.exchange.invalidValue',
    duplicate_supplier: 'import.exchange.duplicateSupplier', missing_column: 'import.exchange.missingColumn',
    missing_table: 'import.exchange.missingTable', unsupported_version: 'import.errors.unsupportedVersion',
    formula_cell: 'import.exchange.formulaCell', plant_health_edited: 'import.exchange.plantHealthEdited',
    plant_health_ambiguous: 'import.exchange.plantHealthAmbiguous', plant_health_unlisted: 'import.exchange.plantHealthUnlisted',
    missing_value: 'import.exchange.missingValue', crop_not_found: 'import.exchange.cropNotFound',
    crop_ambiguous: 'import.exchange.cropAmbiguous', supplier_data_not_found: 'import.exchange.supplierDataNotFound',
    duplicate_package: 'import.exchange.duplicatePackage', currency_mismatch: 'import.exchange.currencyMismatch',
    duplicate_growing_method: 'import.exchange.duplicateGrowingMethod',
  };
  return t(keys[issue.code], values);
};
