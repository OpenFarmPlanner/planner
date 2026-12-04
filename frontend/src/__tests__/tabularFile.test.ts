import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseSpreadsheetRows } from '../crops/spreadsheetFile';
import { writeTabularFile } from '../export/tabularFile';
import { DEFAULT_TABULAR_FORMAT, TABULAR_FORMATS, readExportFormat, saveExportFormat } from '../export/tabularFormats';
import { sheetFromRecords, type TabularSheet } from '../export/tabularSheet';
import { call, cell, column, concat, internalLinkPrefix, num, text as literal } from '../export/workbookFormula';

const text = '  Basilic, "紫蘇";  Ä\tB\nC';
const date = new Date('2026-03-04T00:00:00Z');
const crops = () => sheetFromRecords('Récolte/Field', [
  { key: 'id', header: 'ID', type: 'id' }, { key: 'name', header: 'Nom', type: 'string' }, { key: 'weight', header: 'kg', type: 'number' },
  { key: 'date', header: 'Date', type: 'date' }, { key: 'note', header: 'Note', type: 'string' }, { key: 'empty', header: 'Vide', type: 'string' },
  { key: 'flag', header: 'Actif', type: 'boolean' }, { key: 'label', header: 'Libellé', type: 'string' },
], [{ label: '', name: text, id: '0003', weight: -1.25, date, note: '=1+2', flag: false }]);
const beds = () => sheetFromRecords('Récolte:Field', [
  { key: 'crop_id', header: 'Culture ID', type: 'id' }, { key: 'name', header: 'Culture', type: 'string' },
], [{ crop_id: '0003', name: text }]);

function files(format: 'xlsx' | 'ods', sheets: TabularSheet[]) {
  return unzipSync(writeTabularFile(sheets, format) as Uint8Array);
}

describe('ordered tabular exports', () => {
  it.each(['ods', 'xlsx'] as const)('writes numeric and literal text cells in %s, in schema order', format => {
    const bytes = writeTabularFile([crops()], format) as Uint8Array<ArrayBuffer>;
    const [headers, values] = parseSpreadsheetRows(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), format);
    expect(headers).toEqual(['ID', 'Nom', 'kg', 'Date', 'Note', 'Vide', 'Actif', 'Libellé']);
    expect(values).toEqual(['0003', text, -1.25, '2026-03-04', '=1+2', null, false, '']);
  });

  it('retains cross-sheet text IDs and types with deterministic valid names', () => {
    const xlsx = files('xlsx', [crops(), beds()]);
    expect(strFromU8(xlsx['xl/workbook.xml'])).toContain('name="Récolte_Field (2)"');
    const data = strFromU8(xlsx['xl/worksheets/sheet1.xml']);
    expect(data).not.toContain('<f>');
    expect(data).toContain('t="d"><v>2026-03-04');
    expect(strFromU8(xlsx['xl/worksheets/sheet2.xml'])).toContain('>0003</t>');
    const ods = strFromU8(files('ods', [crops(), beds()])['content.xml']);
    expect(ods).toContain('table:name="Récolte_Field (2)"');
    expect(ods.match(/>0003<\/text:p>/g)).toHaveLength(2);
    expect(ods).toContain('office:date-value="2026-03-04"');
    expect(ods).not.toContain('table:formula');
  });

  it.each([
    ['de-DE', '04.03.2026', 'dd\\.mm\\.yyyy', 'number:language="de" number:country="DE"><number:day number:style="long"/><number:text>.</number:text><number:month'],
    ['en-US', '03/04/2026', 'mm\\/dd\\/yyyy', 'number:language="en" number:country="US"><number:month number:style="long"/><number:text>/</number:text><number:day'],
    ['nl-NL', '04-03-2026', 'dd\\-mm\\-yyyy', 'number:language="nl" number:country="NL"><number:day'],
  ])('styles calendar dates date-only for %s and reads them back as ISO dates', (locale, display, xlsxFormat, odsStyle) => {
    const ods = writeTabularFile([crops()], 'ods', { locale }) as Uint8Array<ArrayBuffer>;
    const content = strFromU8(unzipSync(ods)['content.xml']);
    expect(content).toContain(odsStyle);
    expect(content).toContain('<style:style style:name="ced" style:family="table-cell" style:data-style-name="N1"/>');
    expect(content).toContain(`table:style-name="ced" office:value-type="date" office:date-value="2026-03-04"><text:p>${display}</text:p>`);
    expect(content).not.toMatch(/number:(hours|minutes|seconds)/);
    expect(parseSpreadsheetRows(ods.buffer.slice(ods.byteOffset, ods.byteOffset + ods.byteLength), 'ods')[1][3]).toBe('2026-03-04');
    const xlsx = unzipSync(writeTabularFile([crops()], 'xlsx', { locale }) as Uint8Array);
    expect(strFromU8(xlsx['xl/styles.xml'])).toContain(`<numFmt numFmtId="164" formatCode="${xlsxFormat}"/>`);
    expect(writeTabularFile([crops()], 'csv', { locale })).toContain(',2026-03-04,');
  });

  it('escapes CSV content and prefixes formula-like text cells including headers', () => {
    const csv = writeTabularFile([crops()], 'csv') as string;
    const parsed = parseSpreadsheetRows(new TextEncoder().encode(csv).buffer, 'csv');
    expect(parsed[1]).toEqual(['0003', text, '-1.25', '2026-03-04', "'=1+2", '', 'false', '']);
    const signs = [' =0', '+5', '-5', '@x', '\t=1', '\r=2', '\n=3', '＝4'];
    const output = writeTabularFile([{ name: 'Signs', rows: [signs] }], 'csv') as string;
    const [values] = parseSpreadsheetRows(new TextEncoder().encode(output).buffer, 'csv');
    expect(values).toEqual(signs.map(s => "'" + s.replace(/\r/g, '\n')));
    expect(() => writeTabularFile([crops(), beds()], 'csv')).toThrow();
  });

  it('consumes 130,000 rows once without spreading them onto the call stack', () => {
    function* records() {
      for (let id = 1; id <= 130_000; id++) yield { id };
    }
    const sheet = sheetFromRecords('Rows', [{ key: 'id', header: 'ID', type: 'number' }], records());
    const xlsx = files('xlsx', [sheet]);
    expect(strFromU8(xlsx['xl/worksheets/sheet1.xml'])).toContain('<c r="A130001"><v>130000</v></c>');
  });

  it('exports safe integer reference keys as text and rejects mismatched field types', () => {
    const linked = sheetFromRecords('Links', [{ key: 'crop', header: 'Crop ID', type: 'id' }], [{ crop: 7 }]);
    expect(strFromU8(files('xlsx', [linked])['xl/worksheets/sheet1.xml'])).toContain('>7</t>');
    const invalid = sheetFromRecords('Rows', [{ key: 'weight', header: 'kg', type: 'number' }], [{ weight: '7' }]);
    expect(() => writeTabularFile([invalid], 'csv')).toThrow(/field type/);
  });

  it('fails before publishing a truncated or oversized workbook', () => {
    const large = 'x'.repeat(32_767);
    function* rows() { for (let index = 0; index < 1100; index++) yield [large]; }
    expect(() => writeTabularFile([{ name: 'Rows', rows: rows() }], 'csv')).toThrow(/limit/);
    expect(() => writeTabularFile([{ name: 'Rows', rows: [[Infinity]] }], 'xlsx')).toThrow();
  });

  it('keeps preferences per dialog and defaults to ODS after an invalid choice', () => {
    expect(TABULAR_FORMATS).toEqual(['ods', 'xlsx', 'csv']);
    saveExportFormat('table-a', 'csv');
    saveExportFormat('table-b', 'json');
    expect(readExportFormat('table-a', TABULAR_FORMATS, DEFAULT_TABULAR_FORMAT)).toBe('csv');
    expect(readExportFormat('table-b', TABULAR_FORMATS, DEFAULT_TABULAR_FORMAT)).toBe('ods');
    expect(localStorage.getItem('table-b')).toBe('json');
  });
});

describe('workbook formulas and layout (#2001)', () => {
  const linkSheet = (): TabularSheet => ({
    name: "Offers 'A'",
    rows: [
      ['Key', 'Label', 'Link'],
      ['O1', '=HYPERLINK("https://example.invalid","x")', {
        formula: call('HYPERLINK', concat(literal(internalLinkPrefix("Offers 'A'", 1)), call('MATCH', cell(0), column("Offers 'A'", 0), num(0))), literal('Go "there"')),
        value: 'Go "there"', link: true,
      }],
    ],
    layout: {
      header: true, hiddenColumns: [0],
      validations: [
        { column: 1, source: { sheet: 'Crops', column: 1, firstRow: 2, lastRow: 4 }, prompt: 'Choose' },
        { column: 2, source: { values: ['g', 'seeds'] } },
      ],
    },
  });

  it('writes generated XLSX formulas with Excel references and keeps user text literal', () => {
    const sheet = strFromU8(files('xlsx', [linkSheet()])['xl/worksheets/sheet1.xml']).replace(/&quot;/g, '"').replace(/&apos;/g, "'");
    expect(sheet).toContain('s="3" t="str"><f>HYPERLINK(("#\'Offers \'\'A\'\'\'!B"&amp;MATCH(A2,\'Offers \'\'A\'\'\'!$A$1:$A$1048576,0)),"Go ""there""")</f><v>Go "there"</v>');
    expect(sheet.match(/<f>/g)).toHaveLength(1);
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK("https://example.invalid","x")</t>');
    expect(sheet).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(sheet).toContain('<col min="1" max="1" width="6" customWidth="1" hidden="1" outlineLevel="1"/><col min="2" max="2"');
    expect(sheet).toContain('errorStyle="warning"');
    expect(sheet).toContain('<formula1>\'Crops\'!$B$2:$B$4</formula1>');
    expect(sheet).toContain('<formula1>"g,seeds"</formula1>');
  });

  it('writes generated ODS formulas in OpenFormula with dropdowns, frozen header and collapsed key columns', () => {
    const ods = files('ods', [linkSheet()]);
    const content = strFromU8(ods['content.xml']);
    expect(content).toContain('table:formula="of:=HYPERLINK((&quot;#&apos;Offers &apos;&apos;A&apos;&apos;&apos;!B&quot;&amp;MATCH([.A2];[$&apos;Offers &apos;&apos;A&apos;&apos;&apos;.$A$1:.$A$1048576];0));&quot;Go &quot;&quot;there&quot;&quot;&quot;)"');
    expect(content.match(/table:formula=/g)).toHaveLength(1);
    expect(content).toContain('<table:table-column-group table:display="false"><table:table-column table:style-name="w6" table:visibility="collapse"/></table:table-column-group>');
    expect(content).toContain('of:cell-content-is-in-list([$&apos;Crops&apos;.$B$2:.$B$4])');
    expect(content).toContain('table:message-type="warning"');
    expect(strFromU8(ods['settings.xml'])).toContain('<config:config-item config:name="VerticalSplitMode" config:type="short">2</config:config-item>');
  });

  it('hides a technical sheet in both workbook formats and still reads it back', async () => {
    const { parseSpreadsheetTables } = await import('../crops/spreadsheetFile');
    const sheets: TabularSheet[] = [
      { name: 'Crops', rows: [['Name'], ['Karotte']] },
      { name: 'Manifest', rows: [['Property', 'Value'], ['format', 'x']], layout: { header: true, hidden: true } },
    ];
    expect(strFromU8(files('xlsx', sheets)['xl/workbook.xml'])).toMatch(/<sheet name="Crops" sheetId="1" r:id="rId1"\/><sheet name="Manifest" sheetId="2" state="hidden" r:id="rId2"\/>/);
    const content = strFromU8(files('ods', sheets)['content.xml']);
    expect(content).toContain('<style:style style:name="tah" style:family="table"><style:table-properties table:display="false"/></style:style>');
    expect(content).toContain('<table:table table:name="Manifest" table:style-name="tah">');
    expect(content).not.toContain('<table:table table:name="Crops" table:style-name="tah">');
    for (const format of ['xlsx', 'ods'] as const) {
      const bytes = writeTabularFile(sheets, format) as Uint8Array<ArrayBuffer>;
      const tables = parseSpreadsheetTables(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), format);
      expect(tables.map(table => table.rows)).toEqual([[['Name'], ['Karotte']], [['Property', 'Value'], ['format', 'x']]]);
    }
  });

  it('writes the value of a generated formula to CSV', () => {
    expect(writeTabularFile([{ name: 'Offers', rows: [['Link'], [{ formula: literal('x'), value: '=label' }]] }], 'csv'))
      .toBe("Link\r\n'=label");
  });

  it('reads back cached values and marks formula cells', async () => {
    const { parseSpreadsheetTables } = await import('../crops/spreadsheetFile');
    for (const format of ['xlsx', 'ods'] as const) {
      const bytes = writeTabularFile([linkSheet()], format) as Uint8Array<ArrayBuffer>;
      const [table] = parseSpreadsheetTables(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), format);
      expect(table.rows).toEqual([['Key', 'Label', 'Link'], ['O1', '=HYPERLINK("https://example.invalid","x")', 'Go "there"']]);
      expect([...table.formulas ?? []]).toEqual(['1:2']);
    }
  });
});

describe('distinctHeadings', () => {
  it('keeps numbered headings unique when a heading already looks numbered', async () => {
    const { distinctHeadings } = await import('../export/tabularSheet');
    const result = distinctHeadings(['Notes', 'notes', 'Notes (2)']);
    expect(new Set(result.map(h => h.toLowerCase())).size).toBe(3);
    expect(result[0]).toBe('Notes');
  });
});
