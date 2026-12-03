import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { parseSpreadsheetRows } from '../crops/spreadsheetFile';
import { writeTabularFile } from '../export/tabularFile';
import { DEFAULT_TABULAR_FORMAT, TABULAR_FORMATS, readExportFormat, saveExportFormat } from '../export/tabularFormats';
import { sheetFromRecords, type TabularSheet } from '../export/tabularSheet';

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
