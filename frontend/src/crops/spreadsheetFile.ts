import { restoreCsvFormulaText, writeTabularFile } from '../export/tabularFile';
import { SPREADSHEET_ZIP_LIMITS, safeUnzip } from '../utils/safeUnzip';
import type { SpreadsheetCell, SpreadsheetFormat, SpreadsheetRows } from './spreadsheetTypes';

export type { SpreadsheetCell, SpreadsheetRows } from './spreadsheetTypes';

/** One worksheet of a workbook, or one CSV file of an archive. */
export interface SpreadsheetTable {
  name: string;
  rows: SpreadsheetRows;
  /** Cells holding a formula, as `row:column` indexes into `rows`; their values are cached results. */
  formulas?: ReadonlySet<string>;
}

export const isFormulaCell = (table: SpreadsheetTable, row: number, col: number): boolean => (
  table.formulas?.has(`${row}:${col}`) ?? false
);

/** An archive of the crop export's CSV files holds a few root-level CSV files only. */
const CSV_ARCHIVE_LIMITS = {
  ...SPREADSHEET_ZIP_LIMITS,
  maxEntries: 16,
  allowEntry: (name: string) => !name.includes('/') && /\.csv$/i.test(name),
};

const textDecoder = new TextDecoder();

function decodeUtf8(bytes: Uint8Array): string {
  return textDecoder.decode(bytes);
}

function parseXml(xml: string): Document {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (document.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Invalid spreadsheet XML.');
  }
  return document;
}

function getAttr(element: Element, name: string, namespace?: string): string | null {
  return namespace ? element.getAttributeNS(namespace, name) : element.getAttribute(name);
}

function getElements(element: Document | Element, localName: string): Element[] {
  return Array.from(element.getElementsByTagNameNS('*', localName));
}

function columnNameToIndex(columnName: string): number {
  return columnName
    .toUpperCase()
    .split('')
    .reduce((result, char) => result * 26 + char.charCodeAt(0) - 64, 0) - 1;
}

function cellRefToColumnIndex(cellRef: string | null): number | null {
  if (!cellRef) {
    return null;
  }
  const match = /^([A-Za-z]+)/.exec(cellRef);
  return match ? columnNameToIndex(match[1]) : null;
}

function normalizeZipPath(basePath: string, targetPath: string): string {
  if (targetPath.startsWith('/')) {
    return targetPath.slice(1);
  }
  const parts = `${basePath}/${targetPath}`.split('/');
  const normalized: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      normalized.pop();
      continue;
    }
    normalized.push(part);
  }
  return normalized.join('/');
}

// One pass over the whole text, not line by line: a quoted cell may contain
// line breaks (multi-line notes, one neighbour per line).
function parseCsvRecords(text: string, delimiter: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let value = '';
  let quoted = false;

  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        value += '"';
        index++;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (char === delimiter && !quoted) {
      record.push(value);
      value = '';
      continue;
    }
    if (char === '\n' && !quoted) {
      record.push(value);
      records.push(record);
      record = [];
      value = '';
      continue;
    }
    value += char;
  }

  record.push(value);
  records.push(record);
  return records;
}

function parseCsv(text: string, delimiter?: ',' | ';'): SpreadsheetRows {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const firstLine = normalized.split('\n', 1)[0] ?? '';
  const detected = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  return parseCsvRecords(normalized, delimiter ?? detected)
    .filter((record) => record.some((cell) => cell.trim().length > 0));
}

function parseSharedStrings(files: Record<string, Uint8Array>): string[] {
  const sharedStringsFile = files['xl/sharedStrings.xml'];
  if (!sharedStringsFile) {
    return [];
  }
  const document = parseXml(decodeUtf8(sharedStringsFile));
  return getElements(document, 'si').map((item) => (
    getElements(item, 't').map((textNode) => textNode.textContent ?? '').join('')
  ));
}

function resolveWorksheets(files: Record<string, Uint8Array>): { name: string; path: string }[] {
  const fallback = [{ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' }];
  const workbookFile = files['xl/workbook.xml'];
  const relsFile = files['xl/_rels/workbook.xml.rels'];
  if (!workbookFile || !relsFile) {
    return fallback;
  }

  const workbook = parseXml(decodeUtf8(workbookFile));
  const rels = parseXml(decodeUtf8(relsFile));
  const relationships = getElements(rels, 'Relationship');
  const sheets = getElements(workbook, 'sheet').flatMap((sheet) => {
    const relationId = sheet.getAttribute('r:id') ?? sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const target = relationships.find((entry) => entry.getAttribute('Id') === relationId)?.getAttribute('Target');
    // External or unresolved targets are never followed.
    return target && !/^[a-z]+:/i.test(target)
      ? [{ name: sheet.getAttribute('name') ?? '', path: normalizeZipPath('xl', target) }] : [];
  });
  return sheets.length ? sheets : fallback;
}

function parseXlsxCell(cell: Element, sharedStrings: string[]): SpreadsheetCell {
  const type = cell.getAttribute('t');
  if (type === 'inlineStr') {
    return getElements(cell, 't').map((textNode) => textNode.textContent ?? '').join('');
  }

  const rawValue = getElements(cell, 'v')[0]?.textContent ?? '';
  if (rawValue === '') {
    return null;
  }
  if (type === 's') {
    return sharedStrings[Number(rawValue)] ?? '';
  }
  if (type === 'b') {
    return rawValue === '1';
  }
  const numericValue = Number(rawValue);
  return Number.isFinite(numericValue) ? numericValue : rawValue;
}

function parseXlsxSheet(worksheetFile: Uint8Array, sharedStrings: string[]): Omit<SpreadsheetTable, 'name'> {
  const worksheet = parseXml(decodeUtf8(worksheetFile));
  const formulas = new Set<string>();
  const rows = getElements(worksheet, 'row').map((rowElement, rowIndex) => {
    const row: SpreadsheetCell[] = [];
    let fallbackColumnIndex = 0;
    for (const cell of getElements(rowElement, 'c')) {
      const columnIndex = cellRefToColumnIndex(cell.getAttribute('r')) ?? fallbackColumnIndex;
      while (row.length < columnIndex) {
        row.push(null);
      }
      row[columnIndex] = parseXlsxCell(cell, sharedStrings);
      if (getElements(cell, 'f').length) formulas.add(`${rowIndex}:${columnIndex}`);
      fallbackColumnIndex = columnIndex + 1;
    }
    return row;
  });
  return { rows, formulas };
}

function parseXlsxTables(buffer: ArrayBuffer): SpreadsheetTable[] {
  const files = safeUnzip(new Uint8Array(buffer), SPREADSHEET_ZIP_LIMITS);
  const sharedStrings = parseSharedStrings(files);
  return resolveWorksheets(files).flatMap(({ name, path }) => (
    files[path] ? [{ name, ...parseXlsxSheet(files[path], sharedStrings) }] : []
  ));
}

const ODF_TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';

function getRepeatedCount(element: Element, localName: string): number {
  const value = getAttr(element, localName, 'urn:oasis:names:tc:opendocument:xmlns:table:1.0')
    ?? element.getAttribute(`table:${localName}`);
  const count = value ? Number.parseInt(value, 10) : 1;
  return Number.isFinite(count) && count > 0 ? Math.min(count, 10_000) : 1;
}

function parseOdsCell(cell: Element): SpreadsheetCell {
  const valueType = getAttr(cell, 'value-type', 'urn:oasis:names:tc:opendocument:xmlns:office:1.0')
    ?? cell.getAttribute('office:value-type');
  if (valueType === 'float' || valueType === 'currency' || valueType === 'percentage') {
    const raw = getAttr(cell, 'value', 'urn:oasis:names:tc:opendocument:xmlns:office:1.0') ?? cell.getAttribute('office:value');
    const numericValue = raw === null ? NaN : Number(raw);
    return Number.isFinite(numericValue) ? numericValue : null;
  }
  if (valueType === 'boolean') {
    const raw = getAttr(cell, 'boolean-value', 'urn:oasis:names:tc:opendocument:xmlns:office:1.0') ?? cell.getAttribute('office:boolean-value');
    return raw === 'true';
  }
  if (valueType === 'date') {
    // The paragraph is the localized display (20.05.2023); the value is ISO.
    const raw = getAttr(cell, 'date-value', 'urn:oasis:names:tc:opendocument:xmlns:office:1.0') ?? cell.getAttribute('office:date-value');
    if (raw) return raw.replace(/T00:00:00(?:\.0+)?$/, '');
  }
  const paragraphs = getElements(cell, 'p');
  let remainingSpaces = 32_767;
  for (const space of getElements(cell, 's')) {
    const count = Number(space.getAttribute('text:c') || 1);
    const length = Number.isSafeInteger(count) ? Math.min(remainingSpaces, Math.max(0, count)) : Math.min(1, remainingSpaces);
    space.replaceWith(' '.repeat(length));
    remainingSpaces -= length;
  }
  for (const tab of getElements(cell, 'tab')) tab.replaceWith('\t');
  for (const lineBreak of getElements(cell, 'line-break')) lineBreak.replaceWith('\n');
  return paragraphs.length ? paragraphs.map(p => p.textContent ?? '').join('\n') : null;
}

function parseOdsTable(table: Element): Omit<SpreadsheetTable, 'name'> {
  const parsed: { cells: SpreadsheetCell[]; formulaColumns: number[] }[] = [];
  for (const rowElement of getElements(table, 'table-row')) {
    const row: SpreadsheetCell[] = [];
    const formulaColumns: number[] = [];
    for (const cell of getElements(rowElement, 'table-cell')) {
      const repeatedCells = getRepeatedCount(cell, 'number-columns-repeated');
      const value = parseOdsCell(cell);
      const formula = Boolean(getAttr(cell, 'formula', ODF_TABLE) ?? cell.getAttribute('table:formula'));
      for (let index = 0; index < repeatedCells; index++) {
        if (formula) formulaColumns.push(row.length);
        row.push(value);
      }
    }
    const repeatedRows = getRepeatedCount(rowElement, 'number-rows-repeated');
    for (let index = 0; index < repeatedRows; index++) {
      parsed.push({ cells: [...row], formulaColumns });
    }
  }
  const kept = parsed.filter(({ cells }) => cells.some((cell) => cell !== null && cell !== ''));
  const formulas = new Set(kept.flatMap(({ formulaColumns }, rowIndex) => formulaColumns.map(col => `${rowIndex}:${col}`)));
  return { rows: kept.map(({ cells }) => cells), formulas };
}

function parseOdsTables(buffer: ArrayBuffer): SpreadsheetTable[] {
  const files = safeUnzip(new Uint8Array(buffer), SPREADSHEET_ZIP_LIMITS);
  const contentFile = files['content.xml'];
  if (!contentFile) {
    return [];
  }

  const document = parseXml(decodeUtf8(contentFile));
  return getElements(document, 'table').map((table) => ({
    name: getAttr(table, 'name', 'urn:oasis:names:tc:opendocument:xmlns:table:1.0')
      ?? table.getAttribute('table:name') ?? '',
    ...parseOdsTable(table),
  }));
}

/** The CSV files of an exported archive, read in place without extraction. */
function parseCsvArchive(buffer: ArrayBuffer): SpreadsheetTable[] {
  const files = safeUnzip(new Uint8Array(buffer), CSV_ARCHIVE_LIMITS);
  return Object.entries(files).map(([name, bytes]) => ({
    name: name.replace(/\.csv$/i, ''),
    rows: parseCsv(decodeUtf8(bytes), ',').map((row) => row.map((cell) => (
      typeof cell === 'string' ? restoreCsvFormulaText(cell) : cell
    ))),
  }));
}

/** Every table of the file: all worksheets of a workbook, every CSV of an archive. */
export function parseSpreadsheetTables(buffer: ArrayBuffer, format: SpreadsheetFormat | 'zip'): SpreadsheetTable[] {
  if (format === 'zip') return parseCsvArchive(buffer);
  if (format === 'csv') return [{ name: '', rows: parseCsv(decodeUtf8(new Uint8Array(buffer))) }];
  return format === 'ods' ? parseOdsTables(buffer) : parseXlsxTables(buffer);
}

/** The first worksheet (or the CSV file), as the flat crop import reads it. */
export function parseSpreadsheetRows(buffer: ArrayBuffer, format: SpreadsheetFormat): SpreadsheetRows {
  return parseSpreadsheetTables(buffer, format)[0]?.rows ?? [];
}

export function buildSpreadsheetFile(rows: SpreadsheetRows, format: SpreadsheetFormat): Uint8Array | string {
  return writeTabularFile([{ name: 'Kulturen', rows }], format);
}
