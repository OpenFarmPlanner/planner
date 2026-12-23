import i18n from 'i18next';

import { parseCompanionCell } from './companions';
import { normalizeImportCropEntry } from './importUtils';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { loadLanguages } from '../i18n/config';
import {
  buildEnumImportMaps,
  buildHeaderToKeyMap,
  normalizeEnumValueForLookup,
  normalizeHeaderForLookup,
  CROP_COLUMNS,
  type SpreadsheetColumnDef,
} from './spreadsheetColumns';
import { isFormulaCell, parseSpreadsheetTables, type SpreadsheetCell, type SpreadsheetTable } from './spreadsheetFile';
import { isProjectExport } from '../export/foreignImportFile';
import { SafeUnzipError } from '../utils/safeUnzip';
import { CROP_REF_KEY, WORKBOOK_COLUMN_KEYS, headerStableKey } from './cropExchangeColumns';
import {
  attachExchangeOffers, attachGrowingMethods, classifyExchangeTables, cultureIndex, formatExchangeIssue, headerFormulaIssue, isWorkbookOnlyKey,
  navigationHeadings, plantHealthReadColumns, type ExchangeIssue, type ExchangeTables,
} from './cropExchangeImport';
import { PLANT_HEALTH_NAMES_KEY, PLANT_HEALTH_STATE_KEY } from './plantHealthExchange';
import { applyPlantHealthCells, type PlantHealthCultureCells } from './plantHealthExchangeImport';

/** The portable file's explicit seed-demand selection, read by the backend import. */
const SELECTED_SUPPLIER_KEY = 'selected_supplier_name';

export type SpreadsheetParseResult = {
  entries: Record<string, unknown>[];
  /** The sheet row number (header = 1) of each entry, for messages about a cell. */
  rowNumbers: number[];
  skippedRows: number;
  warnings: string[];
  /** Broken links between the tables of a portable export; nothing is imported. */
  blockingErrors?: string[];
  /** A whole-project export, which no crop import reads. */
  projectExport?: boolean;
};

const HARVEST_DURATION_KEY = 'harvest_duration_days';
/** Read by the backend import only (`HARVEST_DURATION_TEXT_KEY` in crop_import/spreadsheet.py). */
const HARVEST_DURATION_TEXT_KEY = 'harvest_duration_days_text';

const readFileAsArrayBuffer = (file: File): Promise<ArrayBuffer> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('File could not be read'));
    reader.readAsArrayBuffer(file);
  });

const parseRawValue = (
  value: unknown,
  type: SpreadsheetColumnDef['type'],
  enumImport?: Record<string, string>,
): unknown => {
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return undefined;

  if (type === 'timingWindows' || type === 'range' || type === 'jsonList') {
    // Kept as written: the backend import parses it and reports what it cannot.
    const text = String(value).trim();
    return text || undefined;
  }

  if (type === 'list') {
    const items = String(value)
      .split(/[,;\n\r]/)
      .map((item) => parseRawValue(item, 'string', enumImport))
      .filter((item): item is string => typeof item === 'string');
    return items.length > 0 ? items : undefined;
  }

  if (type === 'number') {
    const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
    return Number.isFinite(n) ? n : undefined;
  }

  if (type === 'boolean') {
    const s = String(value).trim().toLowerCase();
    if (s === 'ja' || s === 'oui' || s === 'sim' || s === 'sí' || s === 'sì' || s === 'si' || s === 'yes' || s === '1' || s === 'true') return true;
    if (s === 'nein' || s === 'nee' || s === 'non' || s === 'não' || s === 'nao' || s === 'no' || s === '0' || s === 'false') return false;
    return undefined;
  }

  const s = String(value).trim();
  if (!s) return undefined;

  if (enumImport) {
    const mapped = enumImport[normalizeEnumValueForLookup(s)];
    return mapped ?? s;
  }

  return s;
};

type CropT = (key: string, options?: Record<string, unknown>) => string;

interface CultureParseResult extends SpreadsheetParseResult {
  /** The export-local key of each entry, in a portable export (#2000). */
  refs: (string | null)[];
  /** Sheet row numbers whose key cell is a formula instead of a literal key. */
  formulaRefRows: number[];
  /** The readable pest and disease cells of each entry (#2065), resolved after the related tables. */
  plantHealth: (PlantHealthCultureCells | null)[];
  /** Formulas in read culture columns of a portable export; those cells would import a cached result. */
  formulaIssues: ExchangeIssue[];
}

const PLANT_HEALTH_CELL_KEYS: ReadonlySet<string> = new Set([PLANT_HEALTH_NAMES_KEY, PLANT_HEALTH_STATE_KEY]);

/**
 * The column key of each culture header of a portable export: the manifest's
 * mapping first, then the bracketed keys of #2000–#2092 files, then the key
 * and navigation labels of every language; null leaves it to the label lookup.
 */
const portableCultureKeys = (headerRow: readonly (string | null)[], exchange: ExchangeTables, translators: CropT[]) => {
  const refLabels = new Set(translators.map(t => normalizeHeaderForLookup(t('export.columns.cropKey'))));
  const navigation = navigationHeadings(translators);
  return headerRow.map((h): string | null => {
    if (!h) return null;
    const heading = normalizeHeaderForLookup(String(h));
    if (exchange.cultureHeadings.has(heading)) return exchange.cultureHeadings.get(heading)!;
    const stable = headerStableKey(h);
    if (stable === CROP_REF_KEY || isWorkbookOnlyKey(stable)) return stable;
    if (refLabels.has(heading)) return CROP_REF_KEY;
    return navigation.has(heading) ? WORKBOOK_COLUMN_KEYS.offerLinks : null;
  });
};

/**
 * The culture rows of a flat sheet or of the cultures table. In a portable
 * export (`exchange`), an empty Supplier cell clears the seed-demand
 * selection. An empty cell in the editable template leaves it alone.
 */
const parseCultureRows = (
  table: SpreadsheetTable, translators: CropT[], exchange: ExchangeTables | null,
): CultureParseResult => {
  const { rows } = table;
  const portable = Boolean(exchange);
  const headerRow = rows[0] as (string | null)[];
  const headerToKey = buildHeaderToKeyMap(...translators);
  const enumImportMaps = buildEnumImportMaps(...translators);
  const portableKeys = exchange ? portableCultureKeys(headerRow, exchange, translators) : headerRow.map(() => null);
  const refColumn = portableKeys.indexOf(CROP_REF_KEY);
  // Navigation links of an ODS/XLSX export (#2001) are generated, never data.
  const workbookOnly = portableKeys.map(isWorkbookOnlyKey);
  const columnMap: (string | null)[] = headerRow.map((h, index) => {
    if (!h || index === refColumn || workbookOnly[index]) return null;
    return portableKeys[index] ?? headerToKey.get(normalizeHeaderForLookup(String(h))) ?? null;
  });

  const keyToColDef = new Map(CROP_COLUMNS.map((col) => [col.key, col]));

  const warnings: string[] = [];
  const unrecognized = headerRow.filter((h, i) => h && !columnMap[i] && i !== refColumn && !workbookOnly[i]);
  if (unrecognized.length > 0) {
    warnings.push(i18n.t('crops:import.unrecognizedColumns', { columns: unrecognized.filter(Boolean).join(', ') }));
  }

  const dataRows = rows.slice(1);
  const numberCellWarnings: string[] = [];
  let skippedRows = 0;
  const entries: Record<string, unknown>[] = [];
  const rowNumbers: number[] = [];
  const refs: (string | null)[] = [];
  const formulaRefRows: number[] = [];
  const plantHealth: (PlantHealthCultureCells | null)[] = [];
  const formulaIssues: ExchangeIssue[] = [];
  const hasPlantHealth = columnMap.some((key) => key !== null && PLANT_HEALTH_CELL_KEYS.has(key));
  const formulaIssue = (rowNumber: number, key: string, colDef?: SpreadsheetColumnDef): ExchangeIssue => ({
    code: 'formula_cell', table: table.name, row: rowNumber, field: key,
    fieldLabelKey: colDef && (colDef.portableHeaderKey ?? colDef.headerKey),
  });
  // A heading decides whether and which field a column feeds, so a portable export takes literal headings only.
  if (portable) {
    headerRow.forEach((_heading, i) => {
      if (!isFormulaCell(table, 0, i)) return;
      const key = i === refColumn ? CROP_REF_KEY : columnMap[i];
      const colDef = key ? keyToColDef.get(key) : undefined;
      formulaIssues.push(headerFormulaIssue(table, i, key, colDef && (colDef.portableHeaderKey ?? colDef.headerKey)));
    });
  }

  for (const [dataIndex, row] of dataRows.entries()) {
    // Office apps may materialize formatting and validation ranges as empty rows.
    // Check the source cells before applying defaults, keeping zero, false and formulas.
    if (!row.some((cell, index) => (cell !== null && String(cell).trim() !== '')
      || isFormulaCell(table, dataIndex + 1, index))) continue;
    const entry: Record<string, unknown> = {};
    const healthCells: PlantHealthCultureCells = { names: null, state: null, formulaFields: [] };

    for (let i = 0; i < columnMap.length; i++) {
      const key = columnMap[i];
      if (!key) continue;
      const colDef = keyToColDef.get(key);
      if (!colDef || colDef.exportOnly) continue;
      const raw = i < row.length ? row[i] : null;
      // Rows are linked by these values, so a portable export takes literals only; flat sheets keep their behaviour.
      if (portable && !PLANT_HEALTH_CELL_KEYS.has(key) && isFormulaCell(table, dataIndex + 1, i)) {
        formulaIssues.push(formulaIssue(dataIndex + 2, key, colDef));
      }
      if (PLANT_HEALTH_CELL_KEYS.has(key)) {
        if (isFormulaCell(table, dataIndex + 1, i)) healthCells.formulaFields.push(key);
        if (key === PLANT_HEALTH_NAMES_KEY) healthCells.names = raw === undefined ? null : raw as SpreadsheetCell;
        else healthCells.state = (parseRawValue(raw, 'string', enumImportMaps.get(key)) as string | undefined) ?? null;
        continue;
      }
      if (colDef.type === 'companions') {
        const items = parseCompanionCell(raw);
        if (items.length > 0) entry[key] = items;
        continue;
      }
      const parsed = parseRawValue(raw, colDef.type, enumImportMaps.get(key));
      if (parsed !== undefined) {
        entry[key] = parsed;
      } else if (key === HARVEST_DURATION_KEY && typeof raw === 'string' && raw.trim()) {
        // Text in the harvest-duration column ("Juli bis September") is no number;
        // the backend can import it as a general harvest window.
        entry[HARVEST_DURATION_TEXT_KEY] = raw.trim();
      } else if (colDef.type === 'number' && typeof raw === 'string' && raw.trim()) {
        numberCellWarnings.push(i18n.t('crops:import.numberCellIgnored', {
          row: dataIndex + 2, column: String(headerRow[i]).trim(), value: raw.trim(),
        }));
      }
    }

    if (!entry['name']) {
      skippedRows++;
      continue;
    }

    if (portable) {
      if (typeof entry.supplier_name === 'string') entry[SELECTED_SUPPLIER_KEY] = entry.supplier_name;
      else if (!exchange?.template) entry[SELECTED_SUPPLIER_KEY] = null;
      delete entry.supplier_name;
    }
    entries.push(normalizeImportCropEntry(entry));
    plantHealth.push(hasPlantHealth ? healthCells : null);
    rowNumbers.push(dataIndex + 2);
    const ref = refColumn === -1 ? '' : String(row[refColumn] ?? '').trim();
    refs.push(ref || null);
    if (refColumn !== -1 && isFormulaCell(table, dataIndex + 1, refColumn)) formulaRefRows.push(dataIndex + 2);
  }

  return {
    entries, rowNumbers, skippedRows, warnings: [...warnings, ...numberCellWarnings], refs, formulaRefRows, plantHealth, formulaIssues,
  };
};

const SPREADSHEET_EXTENSIONS = ['xlsx', 'ods', 'csv', 'zip'] as const;
type SpreadsheetExtension = typeof SPREADSHEET_EXTENSIONS[number];

const archiveError = (error: unknown): string => {
  if (!(error instanceof SafeUnzipError)) return i18n.t('crops:import.errors.parse');
  if (error.code === 'too_large') return i18n.t('crops:import.errors.archiveTooLarge');
  if (error.code === 'invalid') return i18n.t('crops:import.errors.archiveInvalid');
  return i18n.t('crops:import.errors.archiveEntry', { name: error.entry ?? '' });
};

const emptyResult = (warning: string): SpreadsheetParseResult => (
  { entries: [], rowNumbers: [], skippedRows: 0, warnings: [warning] }
);

export const parseSpreadsheetFile = async (file: File): Promise<SpreadsheetParseResult> => {
  const buffer = await readFileAsArrayBuffer(file);
  const extension = file.name.split('.').pop()?.toLowerCase() as SpreadsheetExtension | undefined;
  if (!extension || !SPREADSHEET_EXTENSIONS.includes(extension)) {
    return emptyResult(i18n.t('crops:import.errors.unsupportedFormat'));
  }
  let tables: SpreadsheetTable[];
  try {
    tables = parseSpreadsheetTables(buffer, extension);
  } catch (error) {
    return emptyResult(archiveError(error));
  }

  if (isProjectExport(tables)) return { entries: [], rowNumbers: [], skippedRows: 0, warnings: [], projectExport: true };

  // Headers and values may come in any UI language, and only the active
  // language is loaded up front (i18n/config.ts).
  await loadLanguages();
  // The current language goes last so its labels win any cross-language clash.
  const currentLanguage = i18n.resolvedLanguage ?? i18n.language;
  const translators = [
    ...SUPPORTED_LANGUAGES.map(({ code }) => code).filter((code) => code !== currentLanguage),
    currentLanguage,
  ].map((code) => i18n.getFixedT(code, 'crops'));

  const exchange = classifyExchangeTables(tables, translators);
  if (!exchange && extension === 'zip' && tables.length !== 1) {
    return emptyResult(i18n.t('crops:import.errors.archiveNotExport'));
  }
  const cultures = exchange ? exchange.cultures : tables[0] ?? { name: '', rows: [] };
  if (cultures.rows.length < 1) {
    return emptyResult(i18n.t('crops:import.errors.noSpreadsheetTable'));
  }
  const { refs, formulaRefRows, plantHealth, formulaIssues, ...parsed } = parseCultureRows(cultures, translators, exchange);
  const issues = [...exchange?.issues ?? [], ...formulaIssues];
  const cultureIndexOf = exchange && cultureIndex(exchange, {
    entries: parsed.entries, refs, rowNumbers: parsed.rowNumbers, table: cultures.name,
  }, issues);
  if (exchange && cultureIndexOf) {
    issues.push(...attachExchangeOffers(exchange, parsed.entries, cultureIndexOf, { refs, formulaRefRows }, translators));
    issues.push(...attachGrowingMethods(exchange, parsed.entries, cultureIndexOf, translators));
  }
  const health = applyPlantHealthCells({
    entries: parsed.entries, cells: plantHealth, rowNumbers: parsed.rowNumbers, cultureTable: cultures.name,
    table: exchange?.plantHealth, cultures: cultureIndexOf ?? undefined,
    readColumns: exchange ? plantHealthReadColumns(exchange.layout) : undefined,
    requireTable: Boolean(exchange && !exchange.template),
  });
  issues.push(...health.issues);
  const t = i18n.getFixedT(currentLanguage, 'crops');
  const result = { ...parsed, warnings: [...parsed.warnings, ...health.warnings.map(issue => formatExchangeIssue(issue, t))] };
  if (!issues.length) return result;
  return { ...result, entries: [], rowNumbers: [], blockingErrors: issues.map(issue => formatExchangeIssue(issue, t)) };
};
