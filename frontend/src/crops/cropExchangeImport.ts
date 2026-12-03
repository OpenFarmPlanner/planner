import { isFormulaCell, type SpreadsheetCell, type SpreadsheetTable } from './spreadsheetFile';
import {
  CROP_EXCHANGE_FORMAT, CROP_REF_KEY, INFO_COLUMNS, OFFER_COLUMNS, OFFER_REF_KEY, PACKAGE_COLUMNS, PLANT_HEALTH_COLUMNS,
  PLANT_HEALTH_NAME_KEY, headerStableKey, referenceKey, type ExchangeColumn,
} from './cropExchangeColumns';
import { PLANT_HEALTH_STATE_LABELS } from './spreadsheetColumns';
import { WORKBOOK_COLUMN_KEYS } from './cropWorkbook';
import { CROP_EXPORT_SCHEMA_VERSION } from './exportUtils';
import { normalizeEnumValueForLookup, normalizeHeaderForLookup } from './spreadsheetColumns';
import type { PortableOffer, PortablePackage } from './supplierOffers';

/**
 * Reads the offers and package sizes of a portable crop export (#2000) and
 * attaches them to the parsed culture rows. Rows are linked only by their
 * export-local keys; any missing, duplicate or unknown key blocks the whole
 * file instead of guessing a link.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

export type ExchangeIssueCode =
  | 'missing_key' | 'duplicate_key' | 'unknown_key' | 'invalid_value' | 'duplicate_supplier'
  | 'missing_column' | 'missing_table' | 'unsupported_version' | 'formula_cell'
  | 'plant_health_edited' | 'plant_health_ambiguous' | 'plant_health_unlisted';

export interface ExchangeIssue {
  code: ExchangeIssueCode;
  table: string;
  row?: number;
  key?: string;
  /** The header key of the offending column. */
  field?: string;
  value?: string;
  /** Another table the message names. */
  sheet?: string;
}

export interface KeyedTable {
  name: string;
  /** Stable column key per column index. */
  keys: (string | null)[];
  /** Data rows with their sheet row numbers (header = 1) and the indexes of formula cells. */
  rows: { cells: SpreadsheetCell[]; rowNumber: number; formulaColumns: number[] }[];
}

export interface ExchangeTables {
  cultures: SpreadsheetTable;
  offers?: KeyedTable;
  packages?: KeyedTable;
  plantHealth?: KeyedTable;
  issues: ExchangeIssue[];
}

const labelLookup = (columns: ExchangeColumn[], translators: T[]): Map<string, string> => {
  const lookup = new Map<string, string>();
  for (const t of translators) {
    for (const column of columns) lookup.set(normalizeHeaderForLookup(t(column.headerKey)), column.key);
  }
  return lookup;
};

export const keyedTable = (table: SpreadsheetTable, columns: ExchangeColumn[], translators: T[]): KeyedTable => {
  const [header = [], ...rows] = table.rows;
  const labels = labelLookup(columns, translators);
  return {
    name: table.name,
    keys: header.map(cell => headerStableKey(cell)
      ?? (typeof cell === 'string' ? labels.get(normalizeHeaderForLookup(cell)) ?? null : null)),
    rows: rows.map((cells, index) => ({
      cells, rowNumber: index + 2,
      formulaColumns: cells.flatMap((_cell, col) => (isFormulaCell(table, index + 1, col) ? [col] : [])),
    })).filter(({ cells }) => cells.some(cell => cell !== null && String(cell).trim() !== '')),
  };
};

/**
 * A formula in a column the import reads would import its cached result,
 * which the application calculated and may be stale; only literal values
 * count. Readable lookup and link columns are not read and may hold formulas.
 */
export const formulaIssues = (table: KeyedTable, columns: ExchangeColumn[]): ExchangeIssue[] => {
  const read = new Set(columns.filter(column => !column.context).map(column => column.key));
  return table.rows.flatMap(({ rowNumber, formulaColumns }) => formulaColumns
    .filter(col => read.has(table.keys[col] ?? ''))
    .map(col => ({ code: 'formula_cell' as const, table: table.name, row: rowNumber, field: table.keys[col] ?? '' })));
};

const headerKeys = (table: SpreadsheetTable): Set<string> => new Set(
  (table.rows[0] ?? []).map(headerStableKey).filter((key): key is string => key !== null),
);

/**
 * Splits the tables of a workbook or archive into cultures, offers, package
 * sizes and info, or returns null for a flat (pre-#2000) culture sheet.
 */
export function classifyExchangeTables(tables: SpreadsheetTable[], translators: T[]): ExchangeTables | null {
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
  if (!offers && !packages && !info && !plantHealth) return null;
  const issues: ExchangeIssue[] = [];
  const cultures = others.find(table => table.rows.length > 0) ?? { name: '', rows: [] };
  if (info) {
    const infoTable = keyedTable(info, INFO_COLUMNS, translators);
    const keyIndex = infoTable.keys.indexOf('key');
    const valueIndex = infoTable.keys.indexOf('value');
    const values = new Map(infoTable.rows.map(({ cells }) => [String(cells[keyIndex] ?? ''), cells[valueIndex]]));
    const version = Number(values.get('schema_version'));
    if (values.get('format') !== CROP_EXCHANGE_FORMAT || !(version <= CROP_EXPORT_SCHEMA_VERSION)) {
      issues.push({ code: 'unsupported_version', table: info.name });
    }
  }
  if (packages && !offers) issues.push({ code: 'missing_table', table: 'supplier_offers' });
  return {
    cultures,
    offers: offers && keyedTable(offers, OFFER_COLUMNS, translators),
    packages: packages && keyedTable(packages, PACKAGE_COLUMNS, translators),
    plantHealth: plantHealth && keyedTable(plantHealth, PLANT_HEALTH_COLUMNS, translators),
    issues,
  };
}

interface CellReader {
  table: KeyedTable;
  issues: ExchangeIssue[];
  enumMaps: Map<string, Map<string, string>>;
}

export const cellOf = (table: KeyedTable, cells: SpreadsheetCell[], key: string): SpreadsheetCell => {
  const index = table.keys.indexOf(key);
  return index === -1 ? null : cells[index] ?? null;
};

export const textOf = (value: SpreadsheetCell): string => (
  value === null || value === undefined ? '' : String(value).trim()
);

function readNumber(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number, key: string): number | null | undefined {
  const value = cellOf(reader.table, cells, key);
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const text = textOf(value);
  if (!text) return null;
  const number = /^-?\d+(?:[.,]\d+)?$/.test(text) ? Number(text.replace(',', '.')) : NaN;
  if (Number.isFinite(number)) return number;
  reader.issues.push({ code: 'invalid_value', table: reader.table.name, row: rowNumber, field: key, value: text });
  return undefined;
}

function readEnum(reader: CellReader, cells: SpreadsheetCell[], rowNumber: number, key: string, fallback?: string): string | undefined {
  const text = textOf(cellOf(reader.table, cells, key));
  if (!text && fallback) return fallback;
  const code = reader.enumMaps.get(key)?.get(normalizeEnumValueForLookup(text));
  if (code) return code;
  reader.issues.push({ code: 'invalid_value', table: reader.table.name, row: rowNumber, field: key, value: text });
  return undefined;
}

const decimal = (value: number | null | undefined): string | null => (
  value === null || value === undefined ? null : String(value)
);

const enumMaps = (columns: ExchangeColumn[], translators: T[]): Map<string, Map<string, string>> => new Map(
  columns.filter(column => column.options).map(column => {
    const map = new Map<string, string>();
    for (const [code, labelKey] of Object.entries(column.options ?? {})) {
      map.set(normalizeEnumValueForLookup(code), code);
      for (const t of translators) map.set(normalizeEnumValueForLookup(t(labelKey)), code);
    }
    return [column.key, map];
  }),
);

function readOffers(
  table: KeyedTable, cropRefs: ReadonlyMap<string, number>, translators: T[], issues: ExchangeIssue[],
): Map<string, { cropIndex: number; offer: PortableOffer }> {
  const reader: CellReader = { table, issues, enumMaps: enumMaps(OFFER_COLUMNS, translators) };
  const offers = new Map<string, { cropIndex: number; offer: PortableOffer }>();
  const suppliersByCrop = new Map<number, Set<string>>();
  for (const { cells, rowNumber } of table.rows) {
    const ref = textOf(cellOf(table, cells, OFFER_REF_KEY));
    const cropRef = referenceKey(textOf(cellOf(table, cells, CROP_REF_KEY)), key => cropRefs.has(key));
    const supplierName = textOf(cellOf(table, cells, 'supplier_name'));
    const before = issues.length;
    if (!ref || !cropRef) issues.push({ code: 'missing_key', table: table.name, row: rowNumber });
    else if (offers.has(ref)) issues.push({ code: 'duplicate_key', table: table.name, row: rowNumber, key: ref });
    else if (!cropRefs.has(cropRef)) issues.push({ code: 'unknown_key', table: table.name, row: rowNumber, key: cropRef });
    if (!supplierName) issues.push({ code: 'invalid_value', table: table.name, row: rowNumber, field: 'supplier_name', value: '' });
    const offer: PortableOffer = {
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
      legacy_price: decimal(readNumber(reader, cells, rowNumber, 'legacy_price')),
      notes: textOf(cellOf(table, cells, 'notes')),
      packages: [],
    };
    if (issues.length !== before) continue;
    const cropIndex = cropRefs.get(cropRef)!;
    const suppliers = suppliersByCrop.get(cropIndex) ?? new Set<string>();
    const normalized = supplierName.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ');
    if (suppliers.has(normalized)) {
      issues.push({ code: 'duplicate_supplier', table: table.name, row: rowNumber, value: supplierName });
      continue;
    }
    suppliers.add(normalized);
    suppliersByCrop.set(cropIndex, suppliers);
    offers.set(ref, { cropIndex, offer });
  }
  return offers;
}

function readPackages(
  table: KeyedTable, offers: ReadonlyMap<string, { offer: PortableOffer }>, translators: T[], issues: ExchangeIssue[],
): void {
  const reader: CellReader = { table, issues, enumMaps: enumMaps(PACKAGE_COLUMNS, translators) };
  for (const { cells, rowNumber } of table.rows) {
    const ref = referenceKey(textOf(cellOf(table, cells, OFFER_REF_KEY)), key => offers.has(key));
    const before = issues.length;
    const target = offers.get(ref);
    if (!ref) issues.push({ code: 'missing_key', table: table.name, row: rowNumber });
    else if (!target) issues.push({ code: 'unknown_key', table: table.name, row: rowNumber, key: ref });
    const size = readNumber(reader, cells, rowNumber, 'size_value');
    if (size === null || (size !== undefined && size <= 0)) {
      issues.push({ code: 'invalid_value', table: table.name, row: rowNumber, field: 'size_value', value: textOf(cellOf(table, cells, 'size_value')) });
    }
    const unit = readEnum(reader, cells, rowNumber, 'size_unit') as PortablePackage['size_unit'] | undefined;
    const price = decimal(readNumber(reader, cells, rowNumber, 'price'));
    if (issues.length === before && target && size && unit) {
      target.offer.packages.push({ size_value: size, size_unit: unit, price });
    }
  }
}

/**
 * Adds `supplier_offers` to every culture entry, by the culture's key. Entries
 * and `refs` run in parallel; a culture without a key gets no offers.
 */
export function attachExchangeOffers(
  tables: ExchangeTables,
  entries: Record<string, unknown>[],
  refs: readonly (string | null)[],
  cultureRowNumbers: readonly number[],
  translators: T[],
  /** Culture rows whose key cell holds a formula. */
  formulaRefRows: readonly number[] = [],
): ExchangeIssue[] {
  const issues = [...tables.issues];
  for (const row of formulaRefRows) {
    issues.push({ code: 'formula_cell', table: tables.cultures.name, row, field: CROP_REF_KEY });
  }
  const cropRefs = new Map<string, number>();
  refs.forEach((ref, index) => {
    if (!ref) return;
    if (cropRefs.has(ref)) {
      issues.push({ code: 'duplicate_key', table: tables.cultures.name, row: cultureRowNumbers[index], key: ref });
    } else cropRefs.set(ref, index);
  });
  if (!tables.offers) return issues;
  if (tables.offers.rows.length && !refs.some(Boolean)) {
    issues.push({ code: 'missing_column', table: tables.cultures.name, field: CROP_REF_KEY });
    return issues;
  }
  issues.push(...formulaIssues(tables.offers, OFFER_COLUMNS));
  if (tables.packages) issues.push(...formulaIssues(tables.packages, PACKAGE_COLUMNS));
  const offers = readOffers(tables.offers, cropRefs, translators, issues);
  if (tables.packages) readPackages(tables.packages, offers, translators, issues);
  entries.forEach(entry => { entry.supplier_offers = []; });
  for (const { cropIndex, offer } of offers.values()) {
    (entries[cropIndex].supplier_offers as PortableOffer[]).push(offer);
  }
  return issues;
}

const FIELD_LABEL_KEYS = new Map(
  [
    ...OFFER_COLUMNS, ...PACKAGE_COLUMNS, ...PLANT_HEALTH_COLUMNS, { key: CROP_REF_KEY, headerKey: 'export.columns.cropKey' },
    { key: 'plant_health_names', headerKey: 'plantHealth.spreadsheet.names' },
    { key: 'plant_health_state', headerKey: 'plantHealth.spreadsheet.state' },
  ].map(column => [column.key, column.headerKey]),
);

export const formatExchangeIssue = (issue: ExchangeIssue, t: T): string => {
  const tableKeys: Record<string, string> = {
    supplier_offers: 'export.tables.supplierOffers', plant_health: 'export.tables.plantHealth',
  };
  const table = issue.table in tableKeys ? t(tableKeys[issue.table]) : issue.table;
  const field = issue.field ? t(FIELD_LABEL_KEYS.get(issue.field) ?? issue.field) : '';
  // The edited-entries message names the source, which the issue holds as a state code.
  const value = issue.code === 'plant_health_edited' && issue.value && issue.value in PLANT_HEALTH_STATE_LABELS
    ? t(PLANT_HEALTH_STATE_LABELS[issue.value as keyof typeof PLANT_HEALTH_STATE_LABELS]) : issue.value;
  const values = {
    table, row: issue.row, key: issue.key, field, value, sheet: issue.sheet,
    own: t(PLANT_HEALTH_STATE_LABELS.own),
  };
  const keys: Record<ExchangeIssueCode, string> = {
    missing_key: 'import.exchange.missingKey', duplicate_key: 'import.exchange.duplicateKey',
    unknown_key: 'import.exchange.unknownKey', invalid_value: 'import.exchange.invalidValue',
    duplicate_supplier: 'import.exchange.duplicateSupplier', missing_column: 'import.exchange.missingColumn',
    missing_table: 'import.exchange.missingTable', unsupported_version: 'import.errors.unsupportedVersion',
    formula_cell: 'import.exchange.formulaCell', plant_health_edited: 'import.exchange.plantHealthEdited',
    plant_health_ambiguous: 'import.exchange.plantHealthAmbiguous', plant_health_unlisted: 'import.exchange.plantHealthUnlisted',
  };
  return t(keys[issue.code], values);
};
