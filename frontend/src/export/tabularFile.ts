import { strToU8, zipSync, type Zippable } from 'fflate';
import { TABULAR_MIME, TabularSizeError, type TabularFormat } from './tabularFormats';
import { xmlText, tabularSheetNames, type TabularCell, type TabularSheet } from './tabularSheet';

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const OOXML = 'http://schemas.openxmlformats.org';
const SPREADSHEET = `${OOXML}/spreadsheetml/2006/main`;
const OFFICE_REL = `${OOXML}/officeDocument/2006/relationships`;
const PACKAGE_REL = `${OOXML}/package/2006/relationships`;
const ODF = 'urn:oasis:names:tc:opendocument:xmlns';
const MAX_SERIALIZED_CHARS = 32 * 1024 * 1024;

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

function displayText(value: TabularCell): string {
  if (value === null) return '';
  if (value instanceof Date) {
    const iso = value.toISOString();
    if (!/^\d{4}-\d\d-\d\dT00:00:00\.000Z$/.test(iso)) throw new Error('Expected a UTC calendar date.');
    return iso.slice(0, 10);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Invalid spreadsheet number.');
  if (typeof value === 'string' && value.length > 32_767) throw new TabularSizeError('Spreadsheet cell is too long.');
  return String(value);
}

const needsCsvFormulaGuard = (text: string): boolean => (
  /^[\t\r\n]/.test(text) || /^[\s\p{Cc}]*[=+@＝＋＠－-]/u.test(text)
);

/** Reverses the guard apostrophe `csvCell` puts before formula-like text. */
export function restoreCsvFormulaText(text: string): string {
  return text.startsWith("'") && needsCsvFormulaGuard(text.slice(1)) ? text.slice(1) : text;
}

function csvCell(value: TabularCell, text: string): string {
  // CSV has no string type. Quote syntax alone does not force literal text.
  if (typeof value === 'string' && needsCsvFormulaGuard(text)) {
    text = `'${text}`;
  }
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function xlsxCell(value: TabularCell, text: string, row: number, col: number): string {
  if (value === null) return '';
  const ref = `r="${columnName(col)}${row}"`;
  if (typeof value === 'number') return `<c ${ref}><v>${text}</v></c>`;
  if (value instanceof Date) return `<c ${ref} s="1" t="d"><v>${text}</v></c>`;
  if (typeof value === 'boolean') return `<c ${ref} t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c ${ref} t="inlineStr"><is><t xml:space="preserve">${xml(xmlText(text)).replace(/\r/g, '&#13;')}</t></is></c>`;
}

function odsCell(value: TabularCell, text: string): string {
  if (value === null) return '<table:table-cell/>';
  let attrs = 'office:value-type="string"';
  if (typeof value === 'number') attrs = `office:value-type="float" office:value="${text}"`;
  if (typeof value === 'boolean') attrs = `office:value-type="boolean" office:boolean-value="${text}"`;
  if (value instanceof Date) attrs = `office:value-type="date" office:date-value="${text}"`;
  const paragraphs = xml(xmlText(text)).split(/\r\n?|\n/).map(line => {
    const content = line.replace(/^ +| +$| {2,}/g, spaces => `<text:s text:c="${spaces.length}"/>`)
      .replace(/\t/g, '<text:tab/>');
    return `<text:p>${content}</text:p>`;
  }).join('');
  return `<table:table-cell ${attrs}>${paragraphs}</table:table-cell>`;
}

interface WrittenSheet { name: string; data: string; widths: number[] }

function xlsxFile(sheets: WrittenSheet[]): Uint8Array {
  const files: Zippable = {};
  // An explicit date style keeps Calc from displaying ISO date cells as serial numbers.
  files['xl/styles.xml'] = strToU8(`${XML}<styleSheet xmlns="${SPREADSHEET}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  const types = ['<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'];
  const relations = [`<Relationship Id="styles" Type="${OFFICE_REL}/styles" Target="styles.xml"/>`];
  const entries: string[] = [];
  sheets.forEach(({ name, data, widths }, index) => {
    const id = index + 1;
    const path = `worksheets/sheet${id}.xml`;
    const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    files[`xl/${path}`] = strToU8(`${XML}<worksheet xmlns="${SPREADSHEET}">${cols && `<cols>${cols}</cols>`}<sheetData>${data}</sheetData></worksheet>`);
    types.push(`<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    relations.push(`<Relationship Id="rId${id}" Type="${OFFICE_REL}/worksheet" Target="${path}"/>`);
    entries.push(`<sheet name="${xml(name)}" sheetId="${id}" r:id="rId${id}"/>`);
  });
  files['[Content_Types].xml'] = strToU8(`${XML}<Types xmlns="${OOXML}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${types.join('')}</Types>`);
  files['_rels/.rels'] = strToU8(`${XML}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  files['xl/workbook.xml'] = strToU8(`${XML}<workbook xmlns="${SPREADSHEET}" xmlns:r="${OFFICE_REL}"><sheets>${entries.join('')}</sheets></workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`${XML}<Relationships xmlns="${PACKAGE_REL}">${relations.join('')}</Relationships>`);
  return zipSync(files);
}

function odsFile(sheets: WrittenSheet[]): Uint8Array {
  const styles = new Map<number, string>();
  const tables = sheets.map(({ name, data, widths }) => {
    const cols = widths.map(width => {
      styles.set(width, `<style:style style:name="w${width}" style:family="table-column"><style:table-column-properties style:column-width="${(width * 0.2).toFixed(2)}cm"/></style:style>`);
      return `<table:table-column table:style-name="w${width}"/>`;
    }).join('');
    return `<table:table table:name="${xml(name)}">${cols}${data}</table:table>`;
  }).join('');
  const namespaces = ['office', 'style', 'table', 'text'].map(ns => `xmlns:${ns}="${ODF}:${ns}:1.0"`).join(' ');
  return zipSync({
    mimetype: [strToU8(TABULAR_MIME.ods), { level: 0 }],
    'META-INF/manifest.xml': strToU8(`${XML}<manifest:manifest xmlns:manifest="${ODF}:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${TABULAR_MIME.ods}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    'content.xml': strToU8(`${XML}<office:document-content ${namespaces} office:version="1.2"><office:automatic-styles>${[...styles.values()].join('')}</office:automatic-styles><office:body><office:spreadsheet>${tables}</office:spreadsheet></office:body></office:document-content>`),
  });
}

function serializeSheets(sheets: readonly TabularSheet[], format: TabularFormat): WrittenSheet[] {
  const names = tabularSheetNames(sheets.map(sheet => sheet.name));
  let size = 0;
  return sheets.map(({ rows }, index) => {
    const widths: number[] = [];
    const output: string[] = [];
    let rowNumber = 0;
    for (const row of rows) {
      rowNumber++;
      if (rowNumber > 1_048_576 || row.length > 16_384) throw new TabularSizeError('Spreadsheet dimensions exceeded.');
      size += 64 + row.length; // Include row markup and delimiters, including empty cells.
      if (size > MAX_SERIALIZED_CHARS) throw new TabularSizeError('Spreadsheet exceeds the browser export limit.');
      const cells = row.map((value, col) => {
        const text = displayText(value);
        let cell: string;
        if (format === 'csv') cell = csvCell(value, text);
        else {
          const longest = text.split('\n').reduce((n, line) => Math.max(n, line.length), 0);
          widths[col] = Math.max(widths[col] ?? 6, Math.min(50, longest + 2));
          cell = format === 'ods' ? odsCell(value, text) : xlsxCell(value, text, rowNumber, col);
        }
        size += cell.length;
        if (size > MAX_SERIALIZED_CHARS) throw new TabularSizeError('Spreadsheet exceeds the browser export limit.');
        return cell;
      });
      if (format === 'csv') output.push(cells.join(','));
      else if (format === 'ods') output.push(`<table:table-row>${cells.join('')}</table:table-row>`);
      else output.push(`<row r="${rowNumber}">${cells.join('')}</row>`);
    }
    return { name: names[index], data: output.join(format === 'csv' ? '\r\n' : ''), widths };
  });
}

/** One UTF-8 CSV per localized sheet, with the same whole-file budget as a workbook. */
export function writeCsvArchive(sheets: readonly TabularSheet[]): Uint8Array {
  if (!sheets.length) throw new Error('Invalid sheet count.');
  const entries = serializeSheets(sheets, 'csv').map(({ name, data }) => [
    `${name}.csv`, strToU8(data),
  ]);
  return zipSync(Object.fromEntries(entries));
}

export function writeTabularFile(sheets: readonly TabularSheet[], format: TabularFormat): Uint8Array | string {
  if (!sheets.length || (format === 'csv' && sheets.length !== 1)) throw new Error('Invalid sheet count.');
  const written = serializeSheets(sheets, format);
  if (format === 'csv') return written[0].data;
  return format === 'ods' ? odsFile(written) : xlsxFile(written);
}

export function downloadTabularFile(sheets: readonly TabularSheet[], format: TabularFormat | 'zip', filename: string): void {
  const data = format === 'zip' ? writeCsvArchive(sheets) : writeTabularFile(sheets, format);
  const mime = format === 'zip' ? 'application/zip' : TABULAR_MIME[format];
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    URL.revokeObjectURL(url);
  }
}
