import { strToU8, zipSync, type Zippable } from 'fflate';
import { TABULAR_MIME, TabularSizeError, type TabularFormat } from './tabularFormats';
import {
  xmlText, tabularSheetNames, type TabularCell, type TabularLayout, type TabularSheet, type TabularSheetCell,
  type TabularValidation,
} from './tabularSheet';
import { columnLetter, isTabularFormula, renderFormula, type TabularFormula } from './workbookFormula';
import { getActiveFormattingLocale } from '../utils/numberLocalization';

const XML = '<?xml version="1.0" encoding="UTF-8"?>';
const OOXML = 'http://schemas.openxmlformats.org';
const SPREADSHEET = `${OOXML}/spreadsheetml/2006/main`;
const OFFICE_REL = `${OOXML}/officeDocument/2006/relationships`;
const PACKAGE_REL = `${OOXML}/package/2006/relationships`;
const ODF = 'urn:oasis:names:tc:opendocument:xmlns';
const MAX_SERIALIZED_CHARS = 32 * 1024 * 1024;
/** Empty rows below an ODS table that still carry its dropdowns, for added records. */
const ODS_VALIDATED_EXTRA_ROWS = 1000;

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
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

const plainValue = (value: TabularSheetCell): TabularCell => (isTabularFormula(value) ? value.value : value);

export interface TabularWriteOptions {
  /** BCP 47 locale of the workbook date display; defaults to the UI's formatting locale. */
  locale?: string;
}

type DatePart = { type: 'day' | 'month' | 'year' } | { type: 'literal'; value: string };

/** The numeric date order and separators of a locale, e.g. 20.05.2023 for de-DE. */
function localeDateParts(locale: string): DatePart[] {
  const format = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' });
  const parts = format.formatToParts(new Date(Date.UTC(2023, 4, 20))).flatMap((part): DatePart[] => {
    if (part.type === 'day' || part.type === 'month' || part.type === 'year') return [{ type: part.type }];
    return part.type === 'literal' ? [{ type: 'literal', value: part.value }] : [];
  });
  const fields = parts.filter(part => part.type !== 'literal');
  return fields.length === 3 ? parts : [{ type: 'year' }, { type: 'literal', value: '-' }, { type: 'month' }, { type: 'literal', value: '-' }, { type: 'day' }];
}

function formatDateParts(parts: DatePart[], iso: string): string {
  const values = { year: iso.slice(0, 4), month: iso.slice(5, 7), day: iso.slice(8, 10) };
  return parts.map(part => (part.type === 'literal' ? part.value : values[part.type])).join('');
}

/** Excel number format; every literal is escaped so no locale replaces it. */
function xlsxDateFormat(parts: DatePart[]): string {
  const codes = { day: 'dd', month: 'mm', year: 'yyyy' };
  return parts.map(part => (part.type === 'literal' ? [...part.value].map(char => `\\${char}`).join('') : codes[part.type])).join('');
}

/** ODF date-only data style: no time, so a calendar date never shows 00:00:00. */
function odsDateStyle(parts: DatePart[], locale: string): string {
  const { language, region: country } = new Intl.Locale(locale);
  const region = country ? ` number:country="${xml(country)}"` : '';
  const body = parts.map(part => (part.type === 'literal'
    ? `<number:text>${xml(part.value)}</number:text>`
    : `<number:${part.type} number:style="long"/>`)).join('');
  return `<number:date-style style:name="${ODS_STYLE.dateData}" number:language="${xml(language)}"${region}>${body}</number:date-style>`;
}

function csvCell(value: TabularCell, text: string): string {
  // CSV has no string type. Quote syntax alone does not force literal text.
  if (typeof value === 'string' && needsCsvFormulaGuard(text)) {
    text = `'${text}`;
  }
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** XLSX `cellXfs` indexes and ODS cell style names of the written styles. */
const XLSX_STYLE = { date: 1, header: 2, link: 3 } as const;
const ODS_STYLE = { header: 'ceh', link: 'cel', date: 'ced', dateData: 'N1', hiddenTable: 'tah' } as const;

interface CellContext { row: number; col: number; header: boolean; validation?: string; dateText?: string }

function xlsxFormulaCell(value: TabularFormula, text: string, ref: string, row: number): string {
  const style = value.link ? ` s="${XLSX_STYLE.link}"` : '';
  const formula = `<f>${xml(renderFormula(value.formula, row, 'xlsx'))}</f>`;
  if (typeof value.value === 'number') return `<c ${ref}${style}>${formula}<v>${text}</v></c>`;
  return `<c ${ref}${style} t="str">${formula}<v>${xml(xmlText(text))}</v></c>`;
}

function xlsxCell(value: TabularSheetCell, text: string, { row, col, header }: CellContext): string {
  if (value === null) return '';
  const ref = `r="${columnLetter(col)}${row}"`;
  if (isTabularFormula(value)) return xlsxFormulaCell(value, text, ref, row);
  if (typeof value === 'number') return `<c ${ref}><v>${text}</v></c>`;
  if (value instanceof Date) return `<c ${ref} s="${XLSX_STYLE.date}" t="d"><v>${text}</v></c>`;
  if (typeof value === 'boolean') return `<c ${ref} t="b"><v>${value ? 1 : 0}</v></c>`;
  const style = header ? ` s="${XLSX_STYLE.header}"` : '';
  return `<c ${ref}${style} t="inlineStr"><is><t xml:space="preserve">${xml(xmlText(text)).replace(/\r/g, '&#13;')}</t></is></c>`;
}

function odsCell(value: TabularSheetCell, text: string, { row, header, validation, dateText }: CellContext): string {
  const validationAttr = validation ? ` table:content-validation-name="${validation}"` : '';
  if (value === null) return `<table:table-cell${validationAttr}/>`;
  const plain = plainValue(value);
  let attrs = 'office:value-type="string"';
  let style: string | null = header && typeof plain === 'string' ? ODS_STYLE.header : null;
  if (typeof plain === 'number') attrs = `office:value-type="float" office:value="${text}"`;
  if (typeof plain === 'boolean') attrs = `office:value-type="boolean" office:boolean-value="${text}"`;
  if (plain instanceof Date) {
    attrs = `office:value-type="date" office:date-value="${text}"`;
    style = ODS_STYLE.date;
  }
  if (isTabularFormula(value)) {
    attrs = `table:formula="${xml(renderFormula(value.formula, row, 'ods'))}" ${attrs}`;
    style = value.link ? ODS_STYLE.link : style === ODS_STYLE.date ? style : null;
  }
  if (style) attrs = `table:style-name="${style}" ${attrs}`;
  const paragraphs = xml(xmlText(plain instanceof Date && dateText ? dateText : text)).split(/\r\n?|\n/).map(line => {
    const content = line.replace(/^ +| +$| {2,}/g, spaces => `<text:s text:c="${spaces.length}"/>`)
      .replace(/\t/g, '<text:tab/>');
    return `<text:p>${content}</text:p>`;
  }).join('');
  return `<table:table-cell ${attrs}${validationAttr}>${paragraphs}</table:table-cell>`;
}

interface WrittenSheet {
  name: string;
  data: string;
  widths: number[];
  layout: TabularLayout;
  /** Validations with their ODS names, in `layout.validations` order. */
  validationNames: string[];
  hasFormula: boolean;
}

const quotedSheet = (sheet: string): string => `'${sheet.replace(/'/g, "''")}'`;

const firstVisibleColumn = (layout: TabularLayout): number => {
  let col = 0;
  while (layout.hiddenColumns?.includes(col)) col++;
  return col;
};

/** Literal choices for an XLSX list, which separates them by commas and allows 255 characters. */
const xlsxListValues = (values: readonly string[]): string | null => {
  const joined = values.join(',');
  return values.some(value => /[",]/.test(value)) || joined.length > 255 ? null : `"${joined}"`;
};

function xlsxValidations(validations: readonly TabularValidation[]): string {
  const items = validations.flatMap(({ column, source, prompt }) => {
    let formula: string | null;
    if ('values' in source) formula = xlsxListValues(source.values);
    else {
      const letter = columnLetter(source.column);
      formula = `${quotedSheet(source.sheet)}!$${letter}$${source.firstRow}:$${letter}$${source.lastRow}`;
    }
    if (!formula) return [];
    const letter = columnLetter(column);
    const message = prompt ? ` showInputMessage="1" prompt="${xml(xmlText(prompt.slice(0, 255)))}"` : '';
    return [`<dataValidation type="list" errorStyle="warning" allowBlank="1" showErrorMessage="1"${message} sqref="${letter}2:${letter}1048576"><formula1>${xml(formula)}</formula1></dataValidation>`];
  });
  return items.length ? `<dataValidations count="${items.length}">${items.join('')}</dataValidations>` : '';
}

function xlsxWorksheet({ data, widths, layout }: WrittenSheet, index: number): string {
  const hidden = new Set(layout.hiddenColumns ?? []);
  const cols = widths.map((w, i) => {
    const outline = hidden.has(i) ? ' hidden="1" outlineLevel="1"' : '';
    const collapsed = !hidden.has(i) && hidden.has(i - 1) ? ' collapsed="1"' : '';
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${outline}${collapsed}/>`;
  }).join('');
  const active = `${columnLetter(firstVisibleColumn(layout))}${layout.header ? 2 : 1}`;
  const pane = layout.header
    ? `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="${active}" sqref="${active}"/>`
    : `<selection activeCell="${active}" sqref="${active}"/>`;
  const views = `<sheetViews><sheetView workbookViewId="0"${index === 0 ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews>`;
  const format = hidden.size ? '<sheetFormatPr defaultRowHeight="15" outlineLevelCol="1"/>' : '';
  return `${XML}<worksheet xmlns="${SPREADSHEET}">${views}${format}${cols && `<cols>${cols}</cols>`}<sheetData>${data}</sheetData>${xlsxValidations(layout.validations ?? [])}</worksheet>`;
}

function xlsxFile(sheets: WrittenSheet[], dateParts: DatePart[]): Uint8Array {
  const files: Zippable = {};
  // An explicit date style keeps Calc from displaying ISO date cells as serial numbers.
  files['xl/styles.xml'] = strToU8(`${XML}<styleSheet xmlns="${SPREADSHEET}"><numFmts count="1"><numFmt numFmtId="164" formatCode="${xml(xlsxDateFormat(dateParts))}"/></numFmts><fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  const types = ['<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'];
  const relations = [`<Relationship Id="styles" Type="${OFFICE_REL}/styles" Target="styles.xml"/>`];
  const entries: string[] = [];
  sheets.forEach((sheet, index) => {
    const id = index + 1;
    const path = `worksheets/sheet${id}.xml`;
    files[`xl/${path}`] = strToU8(xlsxWorksheet(sheet, index));
    types.push(`<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);
    relations.push(`<Relationship Id="rId${id}" Type="${OFFICE_REL}/worksheet" Target="${path}"/>`);
    const state = sheet.layout.hidden && index > 0 ? ' state="hidden"' : '';
    entries.push(`<sheet name="${xml(sheet.name)}" sheetId="${id}"${state} r:id="rId${id}"/>`);
  });
  // Generated formulas carry their export-time results; applications recalculate them on opening.
  const calc = sheets.some(sheet => sheet.hasFormula) ? '<calcPr fullCalcOnLoad="1"/>' : '';
  files['[Content_Types].xml'] = strToU8(`${XML}<Types xmlns="${OOXML}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${types.join('')}</Types>`);
  files['_rels/.rels'] = strToU8(`${XML}<Relationships xmlns="${PACKAGE_REL}"><Relationship Id="rId1" Type="${OFFICE_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  files['xl/workbook.xml'] = strToU8(`${XML}<workbook xmlns="${SPREADSHEET}" xmlns:r="${OFFICE_REL}"><sheets>${entries.join('')}</sheets>${calc}</workbook>`);
  files['xl/_rels/workbook.xml.rels'] = strToU8(`${XML}<Relationships xmlns="${PACKAGE_REL}">${relations.join('')}</Relationships>`);
  return zipSync(files);
}

function odsValidations(sheets: WrittenSheet[]): string {
  const items = sheets.flatMap(({ name, layout, validationNames }) => (layout.validations ?? []).map((validation, index) => {
    const { source, prompt } = validation;
    const list = 'values' in source
      ? source.values.map(value => `"${value.replace(/"/g, '""')}"`).join(';')
      : `[$${quotedSheet(source.sheet)}.$${columnLetter(source.column)}$${source.firstRow}:.$${columnLetter(source.column)}$${source.lastRow}]`;
    const help = prompt ? `<table:help-message table:display="true"><text:p>${xml(xmlText(prompt))}</text:p></table:help-message>` : '';
    return `<table:content-validation table:name="${validationNames[index]}" table:condition="${xml(`of:cell-content-is-in-list(${list})`)}" table:allow-empty-cell="true" table:display-list="unsorted" table:base-cell-address="${xml(`${quotedSheet(name)}.${columnLetter(validation.column)}2`)}">${help}<table:error-message table:display="true" table:message-type="warning"/></table:content-validation>`;
  }));
  return items.length ? `<table:content-validations>${items.join('')}</table:content-validations>` : '';
}

function odsColumns(widths: number[], layout: TabularLayout, styles: Map<number, string>): string {
  const hidden = new Set(layout.hiddenColumns ?? []);
  let markup = '';
  widths.forEach((width, index) => {
    styles.set(width, `<style:style style:name="w${width}" style:family="table-column"><style:table-column-properties style:column-width="${(width * 0.2).toFixed(2)}cm"/></style:style>`);
    const column = `<table:table-column table:style-name="w${width}"${hidden.has(index) ? ' table:visibility="collapse"' : ''}/>`;
    const opens = hidden.has(index) && !hidden.has(index - 1);
    const closes = hidden.has(index) && !hidden.has(index + 1);
    markup += `${opens ? '<table:table-column-group table:display="false">' : ''}${column}${closes ? '</table:table-column-group>' : ''}`;
  });
  return markup;
}

/** Empty rows below the data whose cells keep the sheet's dropdowns. */
function odsValidatedRows({ layout, validationNames }: WrittenSheet): string {
  const validations = layout.validations ?? [];
  if (!validations.length) return '';
  const last = Math.max(...validations.map(validation => validation.column));
  const cells = Array.from({ length: last + 1 }, (_, col) => {
    const index = validations.findIndex(validation => validation.column === col);
    return index === -1 ? '<table:table-cell/>' : `<table:table-cell table:content-validation-name="${validationNames[index]}"/>`;
  }).join('');
  return `<table:table-row table:number-rows-repeated="${ODS_VALIDATED_EXTRA_ROWS}">${cells}</table:table-row>`;
}

const configItem = (name: string, type: 'int' | 'short' | 'string', value: string | number): string => (
  `<config:config-item config:name="${name}" config:type="${type}">${value}</config:config-item>`
);

/** View settings: the frozen header row and the cursor in the first visible data cell. */
function odsSettings(sheets: WrittenSheet[]): string {
  const tables = sheets.map(({ name, layout }) => {
    const frozen = layout.header ? 1 : 0;
    return `<config:config-item-map-entry config:name="${xml(name)}">${[
      configItem('CursorPositionX', 'int', firstVisibleColumn(layout)), configItem('CursorPositionY', 'int', frozen),
      configItem('HorizontalSplitMode', 'short', 0), configItem('VerticalSplitMode', 'short', frozen ? 2 : 0),
      configItem('HorizontalSplitPosition', 'int', 0), configItem('VerticalSplitPosition', 'int', frozen),
      configItem('ActiveSplitRange', 'short', frozen ? 2 : 0), configItem('PositionLeft', 'int', 0),
      configItem('PositionRight', 'int', 0), configItem('PositionTop', 'int', 0), configItem('PositionBottom', 'int', frozen),
    ].join('')}</config:config-item-map-entry>`;
  }).join('');
  const view = `<config:config-item-map-entry>${configItem('ViewId', 'string', 'view1')}<config:config-item-map-named config:name="Tables">${tables}</config:config-item-map-named>${configItem('ActiveTable', 'string', xml(sheets[0]?.name ?? ''))}</config:config-item-map-entry>`;
  return `${XML}<office:document-settings xmlns:office="${ODF}:office:1.0" xmlns:config="${ODF}:config:1.0" xmlns:ooo="http://openoffice.org/2004/office" office:version="1.2"><office:settings><config:config-item-set config:name="ooo:view-settings"><config:config-item-map-indexed config:name="Views">${view}</config:config-item-map-indexed></config:config-item-set></office:settings></office:document-settings>`;
}

function odsFile(sheets: WrittenSheet[], dateParts: DatePart[], locale: string): Uint8Array {
  const styles = new Map<number, string>();
  const tables = sheets.map((sheet, index) => {
    const hidden = sheet.layout.hidden && index > 0 ? ` table:style-name="${ODS_STYLE.hiddenTable}"` : '';
    return `<table:table table:name="${xml(sheet.name)}"${hidden}>${odsColumns(sheet.widths, sheet.layout, styles)}${sheet.data}${odsValidatedRows(sheet)}</table:table>`;
  }).join('');
  const namespaces = ['office', 'style', 'table', 'text'].map(ns => `xmlns:${ns}="${ODF}:${ns}:1.0"`).join(' ');
  const dateStyles = `${odsDateStyle(dateParts, locale)}<style:style style:name="${ODS_STYLE.date}" style:family="table-cell" style:data-style-name="${ODS_STYLE.dateData}"/>`;
  const tableStyles = sheets.some((sheet, index) => sheet.layout.hidden && index > 0)
    ? `<style:style style:name="${ODS_STYLE.hiddenTable}" style:family="table"><style:table-properties table:display="false"/></style:style>` : '';
  const cellStyles = `<style:style style:name="${ODS_STYLE.header}" style:family="table-cell"><style:text-properties fo:font-weight="bold"/></style:style><style:style style:name="${ODS_STYLE.link}" style:family="table-cell"><style:text-properties fo:color="#0563c1" style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"/></style:style>`;
  // COUNTIF and MATCH criteria follow Excel's wildcard semantics, so both applications count alike.
  const calculation = '<table:calculation-settings table:use-wildcards="true" table:use-regular-expressions="false"/>';
  return zipSync({
    mimetype: [strToU8(TABULAR_MIME.ods), { level: 0 }],
    'META-INF/manifest.xml': strToU8(`${XML}<manifest:manifest xmlns:manifest="${ODF}:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${TABULAR_MIME.ods}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="settings.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    'content.xml': strToU8(`${XML}<office:document-content ${namespaces} xmlns:fo="${ODF}:xsl-fo-compatible:1.0" xmlns:number="${ODF}:datastyle:1.0" xmlns:of="${ODF}:of:1.2" office:version="1.2"><office:automatic-styles>${[...styles.values()].join('')}${dateStyles}${cellStyles}${tableStyles}</office:automatic-styles><office:body><office:spreadsheet>${calculation}${odsValidations(sheets)}${tables}</office:spreadsheet></office:body></office:document-content>`),
    'settings.xml': strToU8(odsSettings(sheets)),
  });
}

function serializeSheets(sheets: readonly TabularSheet[], format: TabularFormat, dateParts: DatePart[] = []): WrittenSheet[] {
  const names = tabularSheetNames(sheets.map(sheet => sheet.name));
  let size = 0;
  return sheets.map(({ rows, layout = {} }, index) => {
    const widths: number[] = [];
    const output: string[] = [];
    const validationNames = (layout.validations ?? []).map((_validation, i) => `val${index + 1}_${i + 1}`);
    const validationByColumn = new Map((layout.validations ?? []).map((validation, i) => [validation.column, validationNames[i]]));
    let rowNumber = 0;
    let hasFormula = false;
    for (const row of rows) {
      rowNumber++;
      if (rowNumber > 1_048_576 || row.length > 16_384) throw new TabularSizeError('Spreadsheet dimensions exceeded.');
      size += 64 + row.length; // Include row markup and delimiters, including empty cells.
      if (size > MAX_SERIALIZED_CHARS) throw new TabularSizeError('Spreadsheet exceeds the browser export limit.');
      const header = rowNumber === 1 && Boolean(layout.header);
      const cells = row.map((value, col) => {
        const plain = plainValue(value);
        const text = displayText(plain);
        let cell: string;
        if (format === 'csv') cell = csvCell(plain, text);
        else {
          const dateText = plain instanceof Date ? formatDateParts(dateParts, text) : undefined;
          const longest = (dateText ?? text).split('\n').reduce((n, line) => Math.max(n, line.length), 0);
          widths[col] = Math.max(widths[col] ?? 6, Math.min(50, longest + 2));
          hasFormula ||= isTabularFormula(value);
          const context: CellContext = {
            row: rowNumber, col, header, validation: rowNumber > 1 ? validationByColumn.get(col) : undefined, dateText,
          };
          cell = format === 'ods' ? odsCell(value, text, context) : xlsxCell(value, text, context);
        }
        size += cell.length;
        if (size > MAX_SERIALIZED_CHARS) throw new TabularSizeError('Spreadsheet exceeds the browser export limit.');
        return cell;
      });
      if (format === 'csv') output.push(cells.join(','));
      else if (format === 'ods') output.push(`<table:table-row>${cells.join('')}</table:table-row>`);
      else output.push(`<row r="${rowNumber}">${cells.join('')}</row>`);
    }
    return {
      name: names[index], data: output.join(format === 'csv' ? '\r\n' : ''), widths, layout, validationNames, hasFormula,
    };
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

export function writeTabularFile(
  sheets: readonly TabularSheet[], format: TabularFormat, { locale = getActiveFormattingLocale() }: TabularWriteOptions = {},
): Uint8Array | string {
  if (!sheets.length || (format === 'csv' && sheets.length !== 1)) throw new Error('Invalid sheet count.');
  const dateParts = localeDateParts(locale);
  const written = serializeSheets(sheets, format, dateParts);
  if (format === 'csv') return written[0].data;
  return format === 'ods' ? odsFile(written, dateParts, locale) : xlsxFile(written, dateParts);
}

export function downloadTabularFile(
  sheets: readonly TabularSheet[], format: TabularFormat | 'zip', filename: string, options?: TabularWriteOptions,
): void {
  const data = format === 'zip' ? writeCsvArchive(sheets) : writeTabularFile(sheets, format, options);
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
