import { strFromU8, unzipSync } from 'fflate';
import { loadLanguages } from '../i18n/config';
import {
  buildSheetData,
  buildSpreadsheetFilename,
  exportCropsToSpreadsheet,
} from '../crops/spreadsheetExport';
import i18n from '../i18n';
import { getLocalizedCropColumns } from '../crops/spreadsheetColumns';
import type { Crop } from '../api/types';

/** The translator the export is handed: returns the key, so a German label in
 * an assertion would stand out as a hardcoded string rather than an i18n key. */
const t = (key: string): string => key;

const crop = (overrides: Partial<Crop> = {}): Crop => ({
  id: 1,
  name: 'Tomate',
  variety: 'Roma',
  ...overrides,
} as Crop);

const columnIndex = (key: string): number =>
  getLocalizedCropColumns(t).filter((column) => !column.importOnly).findIndex((column) => column.key === key);

/** Captures the CSV archive the download path builds and returns its culture table. */
async function exportedCsv(crops: Crop[]): Promise<string> {
  const blobs: Blob[] = [];
  const createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return 'blob:mock';
  });
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });

  exportCropsToSpreadsheet(crops, 'csv', 'kulturen.zip', t);

  expect(blobs).toHaveLength(1);
  const files = unzipSync(new Uint8Array(await blobs[0].arrayBuffer()));
  expect(Object.keys(files)).toEqual([
    'title.csv', 'export.tables.supplierOffers.csv', 'export.tables.packageSizes.csv', 'export.tables.plantHealth.csv',
    'export.tables.info.csv',
  ]);
  return strFromU8(files['title.csv']);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('exportCropsToSpreadsheet', () => {
  it('writes the localized headers as the first row', async () => {
    const text = await exportedCsv([crop()]);

    const headers = getLocalizedCropColumns(t).map((column) => column.header);
    expect(text.split('\n')[0]).toContain(headers[0]);
  });

  it.each(Object.entries({
    de: 'Kulturen', en: 'Crops', fr: 'Cultures', es: 'Cultivos', it: 'Colture', pt: 'Culturas', nl: 'Gewassen',
  }))('uses the %s UI language for sheet names and headers', async (language, title) => {
    await loadLanguages([language]);
    const translate = i18n.getFixedT(language, 'crops');
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:mock');
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    exportCropsToSpreadsheet([crop()], 'xlsx', 'crops.xlsx', translate);
    const files = unzipSync(new Uint8Array(await createObjectURL.mock.calls[0][0].arrayBuffer()));
    expect(strFromU8(files['xl/workbook.xml'])).toContain(`name="${title}"`);
    expect(strFromU8(files['xl/worksheets/sheet1.xml'])).toContain(`>${translate('form.name')}</t>`);
  });

  it('writes one row per crop, in the order given', async () => {
    const text = await exportedCsv([crop({ name: 'Tomate' }), crop({ id: 2, name: 'Karotte' })]);

    const lines = text.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('Tomate');
    expect(lines[2]).toContain('Karotte');
    expect(lines[1].indexOf('Tomate')).toBeGreaterThanOrEqual(0);
  });

  it('still writes the header row for an empty crop list', async () => {
    const text = await exportedCsv([]);

    expect(text.trim().split('\n')).toHaveLength(1);
  });

  it('maps enum values through the column export table instead of leaking the raw value', async () => {
    const column = getLocalizedCropColumns(t).find((entry) => entry.enumExport);
    const [rawValue, exported] = Object.entries(column!.enumExport!)[0];

    const text = await exportedCsv([crop({ [column!.key]: rawValue } as Partial<Crop>)]);

    expect(text).toContain(exported);
  });

  it('passes an unmapped enum value through unchanged rather than dropping it', async () => {
    const column = getLocalizedCropColumns(t).find((entry) => entry.enumExport);

    const text = await exportedCsv([crop({ [column!.key]: 'etwas_unbekanntes' } as Partial<Crop>)]);

    expect(text).toContain('etwas_unbekanntes');
  });

  it('exports the declared column kinds, including germination ranges and flags', () => {
    const types = new Set(getLocalizedCropColumns(t).map((column) => column.type));
    expect(types).toEqual(new Set([
      'string', 'number', 'list', 'jsonList', 'companions', 'timingWindows', 'range', 'boolean', 'plantHealth',
      'plantHealthNames', 'plantHealthState',
    ]));
    const rows = buildSheetData([crop({
      germination_temperature_optimal_min_c: 18,
      germination_temperature_optimal_max_c: 25,
      germination_days_min: 7,
      germination_days_max: 14,
      germination_types: ['cold', 'light'],
    })], t);
    const row = rows[1];
    expect(row[columnIndex('germination_temperature_optimal')]).toBe('18–25');
    expect(row[columnIndex('germination_days')]).toBe('7–14');
    expect(row[columnIndex('germination_cold')]).toBe('detail.boolean.yes');
    expect(row[columnIndex('germination_light')]).toBe('detail.boolean.yes');
    expect(row[columnIndex('germination_frost')]).toBeNull();
  });

  it('exports one sowing depth as a number and a range as from–to', () => {
    const rows = buildSheetData([
      crop({ sowing_depth_cm: 2, sowing_depth_max_cm: 2 }),
      crop({ sowing_depth_cm: 0.5, sowing_depth_max_cm: 1 }),
      crop({}),
    ], t);
    expect(rows.slice(1).map((row) => row[columnIndex('sowing_depth')])).toEqual([2, '0.5–1', null]);
  });

  it('leaves a missing value empty instead of writing null or undefined', async () => {
    const text = await exportedCsv([crop({ variety: undefined })]);

    expect(text).not.toContain('null');
    expect(text).not.toContain('undefined');
  });

  it('keeps numbers as numbers so the spreadsheet can compute with them', async () => {
    const text = await exportedCsv([crop({ growth_duration_pre_cultivation_days: 45 })]);
    const [header, row] = text.trim().split('\n');
    const index = header.split(',').indexOf(getLocalizedCropColumns(t)[columnIndex('growth_duration_pre_cultivation_days')].header);

    expect(index).toBeGreaterThanOrEqual(0);
    expect(row.split(',')[index]).toBe('45');
  });

  it('names the download and revokes the object URL it created', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    exportCropsToSpreadsheet([crop()], 'csv', 'meine_kulturen.zip', t);

    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock');
    // The anchor is a temporary carrier; leaving it behind would accumulate
    // one dead node per export.
    expect(document.querySelectorAll('a')).toHaveLength(0);
  });

  it('labels the blob with the mime type of the chosen format', () => {
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn((blob: Blob) => { blobs.push(blob); return 'blob:mock'; }),
      revokeObjectURL: vi.fn(),
    });

    exportCropsToSpreadsheet([crop()], 'csv', 'a.zip', t);
    exportCropsToSpreadsheet([crop()], 'xlsx', 'a.xlsx', t);
    exportCropsToSpreadsheet([crop()], 'ods', 'a.ods', t);

    expect(blobs.map((blob) => blob.type)).toEqual([
      'application/zip',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.oasis.opendocument.spreadsheet',
    ]);
  });
});

describe('buildSpreadsheetFilename', () => {
  const de = i18n.getFixedT('de') as unknown as (key: string) => string;
  const today = new Date().toISOString().slice(0, 10);

  it('names an all-crops export by date', () => {
    expect(buildSpreadsheetFilename('csv', 'all', de, 'Sonnenacker')).toBe(`Sonnenacker_Kulturen_${today}.zip`);
  });

  it('uses the chosen format as the extension', () => {
    expect(buildSpreadsheetFilename('xlsx', 'all', de, 'Sonnenacker')).toBe(`Sonnenacker_Kulturen_${today}.xlsx`);
    expect(buildSpreadsheetFilename('ods', 'all', de, 'Sonnenacker')).toBe(`Sonnenacker_Kulturen_${today}.ods`);
  });

  it('includes the crop, supplier and variety in a single-crop export', () => {
    const single = crop({ supplier: { id: 1, name: 'Bingenheimer' }, selected_seed_demand_supplier: 1, variety: 'Roma' } as Partial<Crop>);

    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker', single)).toBe(
      `Sonnenacker_Kultur_tomate_bingenheimer_roma_${today}.zip`,
    );
  });

  it('slugifies umlauts and punctuation out of the filename', () => {
    const single = crop({
      supplier: { id: 1, name: 'Müller & Söhne GmbH' }, selected_seed_demand_supplier: 1, variety: 'Grüner Zwerg',
    } as Partial<Crop>);

    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker', single)).toBe(
      `Sonnenacker_Kultur_tomate_muller_sohne_gmbh_gruner_zwerg_${today}.zip`,
    );
  });

  it('falls back to the free-text supplier when no supplier record is linked', () => {
    const single = crop({ seed_supplier: 'Sativa', variety: 'Roma' } as Partial<Crop>);

    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker', single)).toBe(
      `Sonnenacker_Kultur_tomate_sativa_roma_${today}.zip`,
    );
  });

  it('prefers the selected supplier over the free-text one', () => {
    const single = crop({
      supplier: { id: 1, name: 'Bingenheimer' }, selected_seed_demand_supplier: 1,
      seed_supplier: 'Sativa', variety: 'Roma',
    } as Partial<Crop>);

    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker', single)).toContain('bingenheimer');
  });

  it('never names the file after the retired legacy supplier (#1999)', () => {
    const single = crop({ supplier: { id: 1, name: 'Bingenheimer' }, variety: 'Roma' } as Partial<Crop>);

    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker', single)).toBe(
      `Sonnenacker_Kultur_tomate_unbekannt_roma_${today}.zip`,
    );
  });

  it('uses a placeholder rather than an empty segment when a part is missing', () => {
    const single = crop({ variety: undefined } as Partial<Crop>);

    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker', single)).toBe(
      `Sonnenacker_Kultur_tomate_unbekannt_unbekannt_${today}.zip`,
    );
  });

  it('falls back to the all-crops name when single scope has no crop', () => {
    expect(buildSpreadsheetFilename('csv', 'single', de, 'Sonnenacker')).toBe(`Sonnenacker_Kulturen_${today}.zip`);
  });
});
