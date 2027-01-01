import i18n from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import type { Crop, CropTimingWindow } from '../api/types';
import { emptyTimingWindow, formatTimingWindows } from '../crops/timingWindows';
import { buildCropImportTemplateSheets } from '../crops/importTemplate';
import { EXPORTED_CROP_COLUMNS } from '../crops/spreadsheetColumns';
import { buildSpreadsheetFile, parseSpreadsheetTables } from '../crops/spreadsheetFile';
import { parseSpreadsheetFile } from '../crops/spreadsheetImport';
import { strToU8, zipSync } from 'fflate';
import { buildCropExchangeSheets, buildSheetData } from '../crops/spreadsheetExport';
import { buildAllCropsExport } from '../crops/exportUtils';
import { EXCHANGE_TABLE_COLUMNS, exchangeSheetNames, NAVIGATION_HEADER_KEYS } from '../crops/cropExchangeColumns';
import type { PortableOffer } from '../crops/supplierOffers';
import { writeCsvArchive, writeTabularFile } from '../export/tabularFile';
import type { TabularSheet, TabularSheetCell } from '../export/tabularSheet';
import { isTabularFormula, text as formulaText } from '../export/workbookFormula';
import { formatPlantHealthNames, parsePlantHealthNames } from '../crops/plantHealthExchange';
import legacyExport from './fixtures/legacyCropExchangeV2.json';

// Uses the real translations (unlike spreadsheetImport.test.ts, which mocks
// i18next) because the bug class is "the export writes a localized label the
// import does not know".

const csvFile = (csv: string): File => new File([csv], 'kulturen_export.csv', { type: 'text/csv' });

const TEMPLATE_SPECIES = [{ name: 'Kartoffel', specific_property_profile: 'solanum_tuberosum' }];

const ENUM_CROPS = [
  {
    name: 'Tomate',
    life_cycle: 'annual',
    planning_type: 'single_cycle',
    germination_temperature_requirement: 'cold_stratification',
    germination_light_requirement: 'light',
    seed_type: 'open_pollinated',
    nutrient_demand: 'high',
    cultivation_types: ['pre_cultivation', 'direct_sowing'],
    harvest_method: 'per_plant',
    seed_rate_pre_cultivation_value: 1.2,
    seed_rate_pre_cultivation_unit: 'seeds_per_plant',
  },
  {
    name: 'Karotte',
    life_cycle: 'biennial',
    germination_temperature_requirement: 'frost_treatment',
    germination_light_requirement: 'dark',
    seed_type: 'f1_hybrid',
    nutrient_demand: 'medium',
    cultivation_types: ['direct_sowing'],
    harvest_method: 'per_sqm',
    seed_rate_direct_value: 0.7,
    seed_rate_direct_unit: 'g_per_m2',
  },
  {
    name: 'Erbse',
    germination_temperature_requirement: 'none',
    germination_light_requirement: 'none',
    nutrient_demand: 'low',
    seed_rate_direct_value: 30,
    seed_rate_direct_unit: 'seeds_per_lfm',
  },
  { name: 'Phacelia', seed_rate_direct_value: 2, seed_rate_direct_unit: 'g_per_lfm' },
  { name: 'Spinat', seed_rate_direct_value: 300, seed_rate_direct_unit: 'seeds_per_m2' },
  { name: 'Rhabarber', life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 6 },
] as unknown as Crop[];

const ENUM_KEYS = [
  'life_cycle',
  'planning_type',
  'germination_temperature_requirement',
  'germination_light_requirement',
  'seed_type',
  'nutrient_demand',
  'cultivation_types',
  'harvest_method',
  'seed_rate_direct_unit',
  'seed_rate_pre_cultivation_unit',
] as const;

const pickEnums = (entry: Record<string, unknown>) =>
  Object.fromEntries(ENUM_KEYS.filter((key) => key in entry).map((key) => [key, entry[key]]));

describe('crop spreadsheet export → import round trip', () => {
  const originalLanguage = i18n.language;
  afterEach(async () => {
    await i18n.changeLanguage(originalLanguage);
  });

  const languagePairs = SUPPORTED_LANGUAGES.flatMap(({ code: exportLanguage }) =>
    SUPPORTED_LANGUAGES.map(({ code: importLanguage }) => [exportLanguage, importLanguage] as const));

  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['csv', 'xlsx', 'ods'] as const)
    .map(format => [code, format] as const)))('reads a harvest window alongside numeric days in %s %s', async (language, format) => {
    const exportT = i18n.getFixedT(language, 'crops');
    const windows = [
      { ...emptyTimingWindow('harvest', 'decade'), start_month: 7, start_decade: 'early', end_month: 9, end_decade: 'late' },
      { ...emptyTimingWindow('harvest', 'iso_week'), start_week: 50, end_week: 2 },
    ] as CropTimingWindow[];
    const sheet = buildSheetData([{ name: 'Synthetic annual', harvest_duration_days: 14, timing_windows: windows }], exportT);
    const data = buildSpreadsheetFile(sheet, format);
    await i18n.changeLanguage(language === 'de' ? 'pt' : 'de');

    const result = await parseSpreadsheetFile(new File([data as BlobPart], `crops.${format}`));

    expect(result.warnings).toEqual([]);
    expect(result.entries[0]).toMatchObject({
      harvest_duration_days: 14, harvest_windows: formatTimingWindows(windows, exportT),
    });
  });

  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['csv', 'xlsx', 'ods'] as const)
    .map(format => [code, format] as const)))('reads supplier associations exported in %s from %s', async (language, format) => {
    const exportT = i18n.getFixedT(language, 'crops');
    const preferred = 'Saatgut, Nord; "Bio"';
    const other = '=Sementes, Coração';
    const sheet = buildSheetData([
      { name: 'Carrot', variety: 'Early', supplier: { id: 1, name: other }, selected_seed_demand_supplier: 2,
        supplier_data: [{ supplier_id: 2, supplier_name: preferred }, { supplier_id: 1, supplier_name: other }] },
      { name: 'Carrot', variety: 'Late', supplier_data: [{ supplier_name: other }] },
      // The retired legacy supplier is not exported as the selection (#1999).
      { name: 'Legacy', supplier: { id: 2, name: preferred } },
    ], exportT);
    const supplierColumn = EXPORTED_CROP_COLUMNS.findIndex(column => column.key === 'supplier_names');
    expect(sheet[0][supplierColumn]).toBe(exportT('export.columns.supplierNames'));
    expect(sheet[1][supplierColumn]).toBe(JSON.stringify([preferred, other]));
    const file = buildSpreadsheetFile(sheet, format);
    await i18n.changeLanguage(language === 'de' ? 'pt' : 'de');
    const result = await parseSpreadsheetFile(new File([file as BlobPart], `crops.${format}`));

    expect(result.warnings).toEqual([]);
    expect(result.entries[0]).toMatchObject({
      name: 'Carrot', variety: 'Early', supplier_name: preferred, supplier_names: JSON.stringify([preferred, other]),
    });
    expect(result.entries[1]).toMatchObject({ name: 'Carrot', variety: 'Late', supplier_names: JSON.stringify([other]) });
    expect(result.entries[1]).not.toHaveProperty('supplier_name');
    expect(result.entries[2]).toMatchObject({ name: 'Legacy' });
    expect(result.entries[2]).not.toHaveProperty('supplier_name');
    expect(result.entries[2]).not.toHaveProperty('supplier_names');
  });

  it.each(languagePairs)('reads back every enum exported in %s while the UI is in %s', async (exportLanguage, importLanguage) => {
    const sheet = buildSheetData(ENUM_CROPS, i18n.getFixedT(exportLanguage, 'crops'));
    const csv = buildSpreadsheetFile(sheet, 'csv') as string;
    await i18n.changeLanguage(importLanguage);

    const result = await parseSpreadsheetFile(csvFile(csv));

    expect(result.warnings).toEqual([]);
    expect(result.entries.map(pickEnums)).toEqual(
      ENUM_CROPS.map((crop) => pickEnums(crop as unknown as Record<string, unknown>)),
    );
  });

  it.each(languagePairs)('exports windows canonically in %s and reads them back while the UI is in %s', async (exportLanguage, importLanguage) => {
    const exportT = i18n.getFixedT(exportLanguage, 'crops');
    const windows = [
      { ...emptyTimingWindow('pre_cultivation', 'decade'), start_month: 2, start_decade: 'mid', end_month: 3, end_decade: 'late' },
      { ...emptyTimingWindow('direct_sowing', 'decade'), start_month: 3, start_decade: 'early', end_month: 5, end_decade: 'late' },
      { ...emptyTimingWindow('direct_sowing', 'iso_week'), start_week: 30, end_week: 30 },
      { ...emptyTimingWindow('direct_sowing', 'decade', 'polytunnel'), start_month: 2, start_decade: 'early', end_month: 2, end_decade: 'late' },
      { ...emptyTimingWindow('planting', 'iso_week'), start_week: 44, end_week: 8 },
    ] as CropTimingWindow[];
    const csv = buildSpreadsheetFile(buildSheetData([{ name: 'Kohl', timing_windows: windows } as Crop], exportT), 'csv') as string;
    await i18n.changeLanguage(importLanguage);

    const result = await parseSpreadsheetFile(csvFile(csv));

    expect(result.warnings).toEqual([]);
    expect(result.entries[0]).toMatchObject({
      pre_cultivation_windows: formatTimingWindows(windows.slice(0, 1), exportT),
      direct_sowing_windows: formatTimingWindows(windows.slice(1, 4), exportT),
      planting_windows: formatTimingWindows(windows.slice(4), exportT),
    });
  });

  describe('multi-value cells', () => {
    const multiValueCrop = {
      id: 1,
      name: 'Kohl',
      cultivation_types: ['direct_sowing', 'pre_cultivation'],
      tags: ['Kräuter', 'Blumen'],
      timing_windows: [
        { ...emptyTimingWindow('direct_sowing', 'decade'), start_month: 3, start_decade: 'mid', end_month: 4, end_decade: 'mid' },
        { ...emptyTimingWindow('direct_sowing', 'iso_week'), start_week: 20, end_week: 24 },
        { ...emptyTimingWindow('direct_sowing', 'decade', 'greenhouse'), start_month: 2, start_decade: 'early', end_month: 2, end_decade: 'late' },
      ],
    } as unknown as Crop;
    const companions = {
      good: [
        { name: 'Tomate', reason: 'other' as const, note: 'Schutz vor Schädlingen' },
        { name: 'Gurke', reason: 'other' as const, note: 'Quelle 2025, S. 3' },
        { name: 'Basilikum', reason: 'other' as const, note: '' },
      ],
      bad: [
        { name: 'Kartoffel', reason: 'other' as const, note: '' },
        { name: 'Fenchel', reason: 'other' as const, note: '' },
      ],
    };
    const column = (key: string) => EXPORTED_CROP_COLUMNS.findIndex((col) => col.key === key);

    it('separates the values of every multi-value cell with "; "', () => {
      const [, row] = buildSheetData([multiValueCrop], i18n.getFixedT('de', 'crops'), new Map([[1, companions]]), 'de');

      expect(row[column('cultivation_types')]).toBe('Direktsaat; Pflanzung');
      expect(row[column('tags')]).toBe('Kräuter; Blumen');
      expect(row[column('direct_sowing_windows')]).toBe('Mitte März bis Mitte April; KW 20 bis 24; Gewächshaus: Februar');
      expect(row[column('good_companions')]).toBe('Tomate | Schutz vor Schädlingen; Gurke | Quelle 2025, S. 3; Basilikum');
      expect(row[column('bad_companions')]).toBe('Kartoffel; Fenchel');
    });

    it.each(['csv', 'xlsx', 'ods'] as const)('reads the canonical export back unchanged from %s', async (format) => {
      await i18n.changeLanguage('de');
      const t = i18n.getFixedT('de', 'crops');
      const data = buildSpreadsheetFile(buildSheetData([multiValueCrop], t, new Map([[1, companions]]), 'de'), format);

      const result = await parseSpreadsheetFile(new File([data as BlobPart], `kulturen.${format}`));

      expect(result.warnings).toEqual([]);
      expect(result.entries[0]).toMatchObject({
        cultivation_types: ['direct_sowing', 'pre_cultivation'],
        tags: ['Kräuter', 'Blumen'],
        direct_sowing_windows: 'Mitte März bis Mitte April; KW 20 bis 24; Gewächshaus: Februar',
        good_companions: companions.good,
        bad_companions: companions.bad,
      });
    });

    it.each(['csv', 'xlsx', 'ods'] as const)('reads canonical and legacy cultivation-type separators from %s', async (format) => {
      await i18n.changeLanguage('de');
      const rows = [['Name', 'Anbauart'], ['Kohl', 'Direktsaat; Pflanzung'], ['Rübe', 'Direktsaat, Pflanzung'], ['Mais', 'Direktsaat\nPflanzung']];
      const data = buildSpreadsheetFile(rows, format);

      const result = await parseSpreadsheetFile(new File([data as BlobPart], `kulturen.${format}`));

      expect(result.warnings).toEqual([]);
      expect(result.entries.map((entry) => entry.cultivation_types)).toEqual(
        Array.from({ length: 3 }, () => ['direct_sowing', 'pre_cultivation']),
      );
    });
  });

  it("reads a user's own Latin-name column (\"Lateinische Bezeichnung\")", async () => {
    await i18n.changeLanguage('de');
    const csv = 'Name;Sorte;Lateinische Bezeichnung\nMangold;Glatter Silber;Beta vulgaris var. flavescens';

    const result = await parseSpreadsheetFile(csvFile(csv));

    expect(result.warnings).toEqual([]);
    expect(result.entries[0]).toMatchObject({ name: 'Mangold', botanical_name: 'Beta vulgaris var. flavescens' });
  });

  it('reads a "Tags" column with several tags in one cell', async () => {
    await i18n.changeLanguage('de');
    const csv = 'Name;Sorte;Tags\nKamille;Bodegold;"Kräuter, Blumen"\nRoggen;;"• Getreide\nGründünger"';

    const result = await parseSpreadsheetFile(csvFile(csv));

    expect(result.warnings).toEqual([]);
    expect(result.entries[0]).toMatchObject({ name: 'Kamille', tags: ['Kräuter', 'Blumen'] });
    // The list marker is dropped by the backend's normalization, not here.
    expect(result.entries[1]).toMatchObject({ name: 'Roggen', tags: ['• Getreide', 'Gründünger'] });
  });

  it('still reads the former "Gruppe" column as tags (deprecated alias)', async () => {
    await i18n.changeLanguage('de');

    const result = await parseSpreadsheetFile(csvFile('Name;Gruppe\nKamille;Kräuter'));

    expect(result.warnings).toEqual([]);
    expect(result.entries[0]).toMatchObject({ name: 'Kamille', tags: ['Kräuter'] });
  });

  it('imports a German export reported by a user (enum labels with spaced slashes)', async () => {
    await i18n.changeLanguage('de');
    const csv = [
      'Name,Sorte,Nährstoffbedarf,Anbauart,Ertragseinheit,Direktsaat Menge,Direktsaat Einheit,Pflanzung Menge,Pflanzung Einheit',
      'Brokkoli,,Starkzehrer,Pflanzung,Pro m²,,,,',
      'Karotte,,Mittelzehrer,Direktsaat,Pro m²,0.7,g / m²,,',
      'Phacelia,,Schwachzehrer,Direktsaat,,1.2,g / m²,,',
      'Gurke,,Starkzehrer,Pflanzung,Pro Pflanze,2,Korn / Pflanze,1.2,Korn / Pflanze',
    ].join('\n');

    const result = await parseSpreadsheetFile(csvFile(csv));

    expect(result.entries.map(pickEnums)).toEqual([
      { nutrient_demand: 'high', cultivation_types: ['pre_cultivation'], harvest_method: 'per_sqm' },
      { nutrient_demand: 'medium', cultivation_types: ['direct_sowing'], harvest_method: 'per_sqm', seed_rate_direct_unit: 'g_per_m2' },
      { nutrient_demand: 'low', cultivation_types: ['direct_sowing'], seed_rate_direct_unit: 'g_per_m2' },
      {
        nutrient_demand: 'high',
        cultivation_types: ['pre_cultivation'],
        harvest_method: 'per_plant',
        seed_rate_direct_unit: 'seeds_per_plant',
        seed_rate_pre_cultivation_unit: 'seeds_per_plant',
      },
    ]);
  });

  // A crop with a value in every exported column. A column added to
  // EXPORTED_CROP_COLUMNS without a value here fails the coverage check below, so a new
  // column cannot silently skip the round trip.
  const FULL_CROP = {
    id: 1,
    name: 'Tomate',
    variety: 'Roma',
    supplier: { id: 7, name: 'Bingenheimer Saatgut' },
    selected_seed_demand_supplier: 7,
    supplier_data: [{ supplier_name: 'Bingenheimer Saatgut' }, { supplier_name: 'Graines, semences' }],
    seed_supplier: 'Bingenheimer Saatgut',
    botanical_name: 'Solanum lycopersicum var. cerasiforme',
    eppo_code: 'SOLLC',
    tags: ['Gemüse', 'Mehrjährig'],
    crop_family: 'Solanaceae',
    nutrient_demand: 'high',
    cultivation_type: 'pre_cultivation',
    cultivation_types: ['pre_cultivation', 'direct_sowing'],
    growth_duration_pre_cultivation_days: 72,
    growth_duration_direct_sowing_days: 86,
    harvest_duration_days: 50,
    propagation_duration_days: 45,
    germination_temperature_optimal_min_c: 18,
    germination_temperature_optimal_max_c: 25,
    germination_temperature_min_c: 5,
    germination_days_min: 7,
    germination_days_max: 14,
    specific_property_profile: 'solanum_tuberosum',
    specific_properties: { cooking_type: 'waxy', maturity_group: 'early' },
    germination_temperature_requirement: 'cold_stratification',
    germination_light_requirement: 'light',
    stratification_days_min: 14,
    stratification_days_max: 28,
    stratification_temperature_min_c: -5.5,
    stratification_temperature_max_c: 5,
    germination_types: ['cold', 'frost', 'light', 'dark'],
    germination_pretreatment: 'Chill four weeks.',
    light_requirement: 'partial_shade',
    water_requirement: 'high',
    life_cycle: 'perennial',
    planning_type: 'perennial',
    standing_time_years: 4,
    annual_harvest_window: '12-15/02-29',
    first_harvest_delay_years: 0,
    winter_hardiness: 'with_protection',
    pests_diseases: 'Carrot fly; cover with netting.',
    plant_health: { entries: [{ name: 'Synthetic explicit entry' }] },
    seed_type: 'f1_hybrid',
    harvest_method: 'per_plant',
    expected_yield: 4.2,
    default_harvest_unit: 'bunch',
    average_harvest_piece_weight_g: 110.5,
    average_harvest_bunch_weight_g: 200.75,
    distance_within_row_cm: 45,
    row_spacing_cm: 70,
    sowing_depth_cm: 0.5,
    sowing_depth_max_cm: 1,
    thousand_kernel_weight_g: 3.2,
    sowing_calculation_safety_percent: 15,
    seed_rate_direct_value: 0.25,
    seed_rate_direct_unit: 'g_per_m2',
    sowing_calculation_safety_percent_direct: 10,
    seed_rate_pre_cultivation_value: 2,
    seed_rate_pre_cultivation_unit: 'seeds_per_plant',
    sowing_calculation_safety_percent_pre_cultivation: 20,
    display_color: '#d64192',
    notes: 'Stäben, ausgeizen; "Freiland", spät',
    timing_windows: [
      { ...emptyTimingWindow('pre_cultivation', 'decade'), start_month: 2, start_decade: 'mid', end_month: 3, end_decade: 'late' },
      { ...emptyTimingWindow('direct_sowing', 'decade'), start_month: 4, start_decade: 'early', end_month: 4, end_decade: 'late' },
      { ...emptyTimingWindow('planting', 'iso_week'), start_week: 19, end_week: 21 },
      { ...emptyTimingWindow('planting', 'iso_week'), start_week: 50, end_week: 2 },
      { ...emptyTimingWindow('harvest', 'decade'), start_month: 7, start_decade: 'early', end_month: 9, end_decade: 'late' },
    ],
  } as unknown as Crop;

  // The window columns hold the canonical text in the export's language.
  const windowCells = (t: ReturnType<typeof i18n.getFixedT>): Record<string, string> => Object.fromEntries(
    (['pre_cultivation', 'direct_sowing', 'planting', 'harvest'] as const).map((kind) => [
      `${kind}_windows`,
      formatTimingWindows((FULL_CROP.timing_windows ?? []).filter((window) => window.kind === kind), t),
    ]),
  );

  // The sheet holds neighbour names only; reason and note stay in the project
  // (the import is additive) and travel in the JSON export.
  const COMPANIONS = {
    good: [
      { name: 'Basilikum', reason: 'pest_control', note: '' },
      { name: 'Tagetes', reason: 'other', note: 'lockt Schnecken ab' },
    ],
    bad: [
      { name: 'Kartoffel', reason: 'shared_pests_diseases', note: 'Kraut- und Braunfäule' },
      { name: 'Aubergine', reason: 'shared_pests_diseases', note: '' },
    ],
  } as const;
  const COMPANIONS_BY_CROP = new Map([[1, {
    good: [...COMPANIONS.good],
    bad: [...COMPANIONS.bad],
  }]]);
  const cellItems = (items: readonly { name: string; note: string }[]) => items.map(({ name, note }) => ({ name, reason: 'other', note }));

  const EXPECTED_IMPORT: Record<string, unknown> = {
    ...(FULL_CROP as unknown as Record<string, unknown>),
    light_requirement: ['partial_shade'],
    // The readable cells become one import value (#2065).
    plant_health_names: FULL_CROP.plant_health,
    plant_health_state: FULL_CROP.plant_health,
    ...windowCells(i18n.getFixedT('de', 'crops')),
    supplier_name: 'Bingenheimer Saatgut',
    supplier_names: '["Bingenheimer Saatgut","Graines, semences"]',
    'specific_properties.cooking_type': 'waxy',
    'specific_properties.maturity_group': 'early',
    germination_temperature_optimal: '18–25',
    germination_days: '7–14',
    sowing_depth: '0.5–1',
    germination_cold: true, germination_frost: true, germination_light: true, germination_dark: true,
    good_companions: cellItems(COMPANIONS.good),
    bad_companions: cellItems(COMPANIONS.bad),
  };

  const ROUND_TRIP_COLUMNS = EXPORTED_CROP_COLUMNS.filter((column) => !column.exportOnly);

  it('has a test value for every exported column', () => {
    const missing = ROUND_TRIP_COLUMNS.map((column) => column.key).filter((key) => EXPECTED_IMPORT[key] === undefined);
    expect(missing).toEqual([]);
  });
  // The entry key each column imports to.
  const importKey = (key: string) => (key.startsWith('plant_health_') ? 'plant_health' : key);

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('reads back every column unchanged (%s)', async (language) => {
    await i18n.changeLanguage(language);
    const sheet = buildSheetData([FULL_CROP], i18n.getFixedT(language, 'crops'), COMPANIONS_BY_CROP);
    const eppoIndex = EXPORTED_CROP_COLUMNS.findIndex((column) => column.key === 'eppo_code');
    expect(sheet[1][eppoIndex]).toBe('SOLLC');
    const csv = buildSpreadsheetFile(sheet, 'csv') as string;

    const result = await parseSpreadsheetFile(csvFile(csv));

    expect(result.warnings).toEqual([]);
    const [entry] = result.entries;
    expect(entry).not.toHaveProperty('eppo_code');
    const roundTripped = Object.fromEntries(ROUND_TRIP_COLUMNS.map(({ key }) => [key, entry?.[importKey(key)]]));
    const expectedImport = { ...EXPECTED_IMPORT, ...windowCells(i18n.getFixedT(language, 'crops')) };
    const expected = Object.fromEntries(ROUND_TRIP_COLUMNS.map(({ key }) => [key, expectedImport[key]]));
    expect(roundTripped).toEqual(expected);
  });

  it('uses the database display name for the typed sample and refuses a missing profile', () => {
    const t = i18n.getFixedT('fr', 'crops');
    const [culture] = buildCropImportTemplateSheets(t, [{ ...TEMPLATE_SPECIES[0], display_name: 'Database potato label' }]);
    const rows = Array.from(culture.rows);
    expect(rows[3][0]).toBe('Database potato label');
    expect(() => buildCropImportTemplateSheets(t, [])).toThrow('The template crop species is unavailable.');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))('fills the editable template columns and keeps ODS/XLSX identical (%s)', (language) => {
    const t = i18n.getFixedT(language, 'crops');
    const sheets = buildCropImportTemplateSheets(t, TEMPLATE_SPECIES).map(sheet => ({ ...sheet, rows: Array.from(sheet.rows) }));
    const { cultures, offers, packages, plantHealth, guide, info } = exchangeSheetNames(t);
    expect(sheets.map(sheet => sheet.name)).toEqual([cultures, offers, packages, plantHealth, guide, info]);
    expect(sheets.at(-1)?.layout?.hidden).toBe(true);
    const expectedTabularColumns = [
      ROUND_TRIP_COLUMNS.filter(column => column.key !== 'supplier_names'),
      // Growing methods get a sheet only in exports of crops that have them (#2912).
      ...Object.entries(EXCHANGE_TABLE_COLUMNS).filter(([key]) => key !== 'growing_methods')
        .map(([, columns]) => columns.filter(column => !column.hidden)),
    ];
    const navigation = Object.values(NAVIGATION_HEADER_KEYS).map(key => t(key));
    for (const [index, columns] of expectedTabularColumns.entries()) {
      const { rows, layout } = sheets[index];
      expect(rows[0]).toHaveLength(columns.length);
      expect(rows[0].some(cell => navigation.includes(String(cell)))).toBe(false);
      expect(layout?.hiddenColumns).toBeUndefined();
      for (const [col, column] of columns.entries()) {
        expect(rows.slice(1).some(row => row[col] != null && row[col] !== ''), column.key).toBe(true);
      }
    }
    const expected = sheets.map(({ rows }) => rows.map(row => rows[0].map((_, index) => row[index] === '' ? null : row[index] ?? null)));
    const read = (format: 'ods' | 'xlsx') => {
      const data = writeTabularFile(sheets, format) as Uint8Array<ArrayBuffer>;
      const tables = parseSpreadsheetTables(data.buffer, format);
      expect(tables.every(table => !table.formulas?.size)).toBe(true);
      return tables.map(({ rows }) => rows.map(row => rows[0].map((_, index) => row[index] === '' ? null : row[index] ?? null)));
    };
    expect(read('ods')).toEqual(expected);
    expect(read('xlsx')).toEqual(expected);
  });

  it('reports the removed header instead of accepting a timing-window cell', async () => {
    const result = await parseSpreadsheetFile(csvFile('Name,AUSSAAT   FREILAND\nTemplate crop,März bis Mai\n'));
    expect(result.entries).toEqual([{ name: 'Template crop' }]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('AUSSAAT   FREILAND');
  });

  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['ods', 'xlsx'] as const).map(format => [code, format] as const)))('imports its own %s template without warnings (%s)', async (language, format) => {
    await i18n.changeLanguage(language);
    const t = i18n.getFixedT(language, 'crops');
    const sheets = buildCropImportTemplateSheets(t, TEMPLATE_SPECIES);
    const data = writeTabularFile(sheets, format);
    const result = await parseSpreadsheetFile(new File([data as BlobPart], `template.${format}`));

    expect(result.warnings).toEqual([]);
    expect(result.skippedRows).toBe(0);
    expect(result.entries).toHaveLength(4);
    expect(result.entries[0]).toMatchObject({
      nutrient_demand: 'high', cultivation_types: ['pre_cultivation'], seed_rate_pre_cultivation_unit: 'seeds_per_plant',
    });
    expect(result.entries[1]).toMatchObject({
      variety: 'Nantes 2', selected_supplier_name: t('import.template.supplierName'),
      cultivation_types: ['direct_sowing'], seed_rate_direct_unit: 'g_per_m2', supplier_offers: [
        { supplier_name: t('import.template.supplierName'), packages: [{ size_value: 100, size_unit: 'seeds', price: '4.5' }] },
        { supplier_name: t('import.template.secondSupplierName'), packages: [{ size_value: 5, size_unit: 'g', price: '6' }] },
      ],
    });
    expect(result.entries[0]?.good_companions).toHaveLength(2);
    expect(result.entries[0]?.bad_companions).toHaveLength(2);
    expect(result.entries[2]).toMatchObject({ germination_temperature_requirement: 'cold_stratification', stratification_days_min: 28, stratification_temperature_max_c: 5 });
    expect(result.entries[3]).toMatchObject({
      life_cycle: 'perennial', planning_type: 'perennial', standing_time_years: 6,
      annual_harvest_window: '04-15/06-24', first_harvest_delay_years: 1,
    });
    for (const entry of result.entries) expect(entry.notes).toContain(i18n.t('crops:import.template.sampleNote'));
    expect(result.entries[0].plant_health).toEqual({ entries: [{ name: i18n.t('crops:plantHealth.templateEntry') }] });
    expect(result.entries[1].plant_health).toEqual(result.entries[0].plant_health);
    expect(result.entries.slice(2).map(entry => entry.plant_health)).toEqual([undefined, undefined]);
  });

  const germanTemplate = () => buildCropImportTemplateSheets(i18n.getFixedT('de', 'crops'), TEMPLATE_SPECIES)
    .map(sheet => ({ ...sheet, rows: Array.from(sheet.rows, row => [...row]) }));
  const readTemplate = (sheets: TabularSheet[], format: 'ods' | 'xlsx') => parseSpreadsheetFile(
    new File([writeTabularFile(sheets, format) as BlobPart], `template.${format}`),
  );

  it.each(['ods', 'xlsx'] as const)('matches edited template references in %s without row positions or keys', async format => {
    const sheets = germanTemplate();
    const t = i18n.getFixedT('de', 'crops');
    const names = new Map([
      [t('import.template.directSownName'), 'Wintermöhre'],
      [t('import.template.varietyName'), 'Hofauswahl'],
      [t('import.template.supplierName'), 'Samen aus der Region'],
      [t('import.template.secondSupplierName'), 'Saatgut B'],
    ]);
    for (const sheet of sheets.slice(0, 4)) {
      sheet.rows = sheet.rows.map(row => row.map(cell => typeof cell === 'string' ? names.get(cell) ?? cell : cell));
    }
    const [header, ...packages] = sheets[2].rows;
    sheets[2].rows = [header, ...packages.reverse(), [' wintermöhre ', 'HOFAUSWAHL', 'Samen aus der Region', 200, t('form.packageUnitSeeds'), 7, 'EUR']];
    const result = await readTemplate(sheets, format);
    expect(result.blockingErrors).toBeUndefined();
    expect(result.warnings).toEqual([]);
    expect(result.entries.find(entry => entry.name === 'Wintermöhre')).toMatchObject({
      variety: 'Hofauswahl', selected_supplier_name: 'Samen aus der Region',
      supplier_offers: [
        { supplier_name: 'Samen aus der Region', packages: [
          { size_value: 100, size_unit: 'seeds', price: '4.5' }, { size_value: 200, size_unit: 'seeds', price: '7' },
        ] },
        { supplier_name: 'Saatgut B', packages: [{ size_value: 5, size_unit: 'g', price: '6' }] },
      ],
      plant_health: { entries: [{ name: t('plantHealth.templateEntry') }] },
    });
  });

  it.each(['omitted', 'empty', 'packages-only'] as const)('leaves the selection unset when optional sheets are %s', async state => {
    const [cultures, offers, packages, plantHealth, guide, info] = germanTemplate();
    const t = i18n.getFixedT('de', 'crops');
    const selection = cultures.rows[0].indexOf(t('history.fieldLabels.selectedSeedDemandSupplier'));
    expect(selection).toBeGreaterThan(-1);
    cultures.rows[2][selection] = null;
    for (const sheet of [offers, packages, plantHealth]) sheet.rows = sheet.rows.slice(0, 1);
    // Keep an empty packages sheet when the offers sheet has been removed.
    const optional = state === 'empty' ? [offers, packages, plantHealth] : state === 'packages-only' ? [packages] : [];
    const result = await readTemplate([cultures, ...optional, guide, info], 'xlsx');

    expect(result.blockingErrors).toBeUndefined();
    expect(result.entries).toHaveLength(4);
    expect(result.entries.every(entry => !Object.hasOwn(entry, 'selected_supplier_name'))).toBe(true);
    expect(result.entries[0].plant_health).toEqual({ entries: [{ name: t('plantHealth.templateEntry') }] });
    if (state === 'empty') expect(result.entries.every(entry => Array.isArray(entry.supplier_offers) && !entry.supplier_offers.length)).toBe(true);
    else expect(result.entries.every(entry => !Object.hasOwn(entry, 'supplier_offers'))).toBe(true);
  });

  it.each(['ods', 'xlsx'] as const)('accepts a minimal single-sheet %s file without metadata', async format => {
    const t = i18n.getFixedT('de', 'crops');
    const result = await readTemplate([{ name: 'Kulturen', rows: [[t('form.name'), t('form.variety')], ['Salat', 'Grüner Stern']] }], format);
    expect(result.entries).toEqual([{ name: 'Salat', variety: 'Grüner Stern' }]);
    expect(result.warnings).toEqual([]);
  });

  it('reports an ambiguous readable culture and a package row without its supplier sheet', async () => {
    const [cultures, offers, packages, plantHealth, guide, info] = germanTemplate();
    const missing = await readTemplate([cultures, packages, guide, info], 'ods');
    expect(missing.entries).toEqual([]);
    const t = i18n.getFixedT('de', 'crops');
    expect(missing.blockingErrors).toContain(t('import.exchange.missingTable', { table: t('export.tables.supplierOffers') }));

    cultures.rows.push([...cultures.rows[2]]);
    const ambiguous = await readTemplate([cultures, offers, packages, plantHealth, guide, info], 'ods');
    expect(ambiguous.entries).toEqual([]);
    expect(ambiguous.blockingErrors?.some(message => message.includes(t('export.tables.supplierOffers'))
      && message.includes(t('import.template.varietyName')) && message.includes('Zeile 2'))).toBe(true);
  });
});

describe('seasonal timing-window and duration columns (#2133)', () => {
  const originalLanguage = i18n.language;
  afterEach(async () => {
    await i18n.changeLanguage(originalLanguage);
  });

  const FORMATS = ['csv', 'xlsx', 'ods'] as const;
  const decadeWindow = (kind: CropTimingWindow['kind'], start: number, startDecade: 'early' | 'mid' | 'late', end: number, endDecade: 'early' | 'mid' | 'late') =>
    ({ ...emptyTimingWindow(kind, 'decade'), start_month: start, start_decade: startDecade, end_month: end, end_decade: endDecade }) as CropTimingWindow;
  const weekWindow = (kind: CropTimingWindow['kind'], start: number, end: number) =>
    ({ ...emptyTimingWindow(kind, 'iso_week'), start_week: start, end_week: end }) as CropTimingWindow;
  // All four kinds, mixed units, several windows per kind and windows across New Year.
  const CROP_WINDOWS = [
    decadeWindow('pre_cultivation', 2, 'mid', 3, 'late'),
    decadeWindow('direct_sowing', 3, 'early', 5, 'late'),
    weekWindow('direct_sowing', 30, 30),
    weekWindow('planting', 44, 8),
    decadeWindow('planting', 7, 'mid', 7, 'mid'),
    decadeWindow('harvest', 11, 'early', 2, 'late'),
    weekWindow('harvest', 50, 2),
  ];
  const KINDS = ['pre_cultivation', 'direct_sowing', 'planting', 'harvest'] as const;
  const WINDOW_KEYS = KINDS.map(kind => `${kind}_windows`);
  const DURATION_KEYS = ['growth_duration_pre_cultivation_days', 'growth_duration_direct_sowing_days', 'harvest_duration_days', 'propagation_duration_days'];
  const CROPS = [
    { name: 'Kohl', growth_duration_pre_cultivation_days: 70, growth_duration_direct_sowing_days: 84, harvest_duration_days: 21, propagation_duration_days: 35, timing_windows: CROP_WINDOWS },
    // A Sorte without own windows or durations: blank cells, so it keeps inheriting every kind.
    { name: 'Kohl', variety: 'Früh', timing_windows: [] },
    // A Sorte that overrides one kind and one duration only.
    { name: 'Kohl', variety: 'Spät', harvest_duration_days: 30, timing_windows: [weekWindow('planting', 20, 22)] },
  ] as unknown as Crop[];
  const pick = (entry: Record<string, unknown> | undefined, keys: string[]) =>
    Object.fromEntries(keys.filter(key => entry && key in entry).map(key => [key, entry?.[key]]));

  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => FORMATS.map(format => [code, format] as const)))(
    'writes the standalone headers and reads every window and duration back in %s %s', async (language, format) => {
      const exportT = i18n.getFixedT(language, 'crops');
      const sheet = buildSheetData(CROPS, exportT);
      const header = (key: string) => sheet[0][EXPORTED_CROP_COLUMNS.findIndex(column => column.key === key)];
      expect(KINDS.map(kind => header(`${kind}_windows`))).toEqual(KINDS.map(kind => exportT(`timingWindows.kinds.${kind}`)));
      expect(header('harvest_duration_days')).toBe(exportT('form.harvestDurationDays'));
      const data = buildSpreadsheetFile(sheet, format);
      await i18n.changeLanguage(language === 'de' ? 'nl' : 'de');

      const result = await parseSpreadsheetFile(new File([data as BlobPart], `crops.${format}`));

      expect(result.warnings).toEqual([]);
      const cells = (windows: CropTimingWindow[]) => Object.fromEntries(KINDS
        .map(kind => [`${kind}_windows`, formatTimingWindows(windows.filter(window => window.kind === kind), exportT)])
        .filter(([, text]) => text));
      expect(pick(result.entries[0], [...WINDOW_KEYS, ...DURATION_KEYS])).toEqual({
        ...cells(CROP_WINDOWS), growth_duration_pre_cultivation_days: 70, growth_duration_direct_sowing_days: 84, harvest_duration_days: 21, propagation_duration_days: 35,
      });
      expect(result.entries[1]).toMatchObject({ name: 'Kohl', variety: 'Früh' });
      expect(pick(result.entries[1], [...WINDOW_KEYS, ...DURATION_KEYS])).toEqual({});
      expect(pick(result.entries[2], [...WINDOW_KEYS, ...DURATION_KEYS])).toEqual({
        planting_windows: formatTimingWindows([weekWindow('planting', 20, 22)], exportT), harvest_duration_days: 30,
      });
    },
  );

  const PRIOR_HEADERS = ['Name', 'Sorte', 'Wachstumszeit (Tage)', 'Erntezeit (Tage)', 'Anzuchtdauer (Tage)',
    'Anzuchtzeitraum', 'Direktsaatzeitraum', 'Pflanzzeitraum', 'Fenêtre de récolte'];
  const PRIOR_ROW = ['Kohl', 'Spät', 70, 21, 35, 'Mitte Februar bis Ende März', 'KW 10 bis 14; Mai', 'KW 44 bis 8', 'novembre à février'];

  it.each(FORMATS)('reads a file with the headers before #2133 like a current export (%s)', async (format) => {
    await i18n.changeLanguage('de');
    const data = buildSpreadsheetFile([PRIOR_HEADERS, PRIOR_ROW], format);

    const result = await parseSpreadsheetFile(new File([data as BlobPart], `crops.${format}`));

    expect(result.warnings).toEqual([]);
    expect(result.entries).toEqual([{
      name: 'Kohl', variety: 'Spät', growth_duration_days: 70, harvest_duration_days: 21, propagation_duration_days: 35,
      pre_cultivation_windows: 'Mitte Februar bis Ende März', direct_sowing_windows: 'KW 10 bis 14; Mai',
      planting_windows: 'KW 44 bis 8', harvest_windows: 'novembre à février',
    }]);
  });

  it.each(FORMATS)('keeps the historical Erntezeitraum column: numbers are days, text a possible harvest window (%s)', async (format) => {
    await i18n.changeLanguage('de');
    const data = buildSpreadsheetFile([
      ['Name', 'Erntezeitraum', 'Erntefenster'],
      ['Bohne', 21, null],
      ['Lauch', '14', null],
      ['Kürbis', 'Juli bis September', null],
      ['Salat', 'Juli', 'August'],
    ], format);

    const result = await parseSpreadsheetFile(new File([data as BlobPart], `crops.${format}`));

    expect(result.warnings).toEqual([]);
    expect(result.entries).toEqual([
      { name: 'Bohne', harvest_duration_days: 21 },
      { name: 'Lauch', harvest_duration_days: 14 },
      { name: 'Kürbis', harvest_duration_days_text: 'Juli bis September' },
      // Both reach the backend, where the dedicated window column takes precedence.
      { name: 'Salat', harvest_duration_days_text: 'Juli', harvest_windows: 'August' },
    ]);
  });
});

describe('germination spreadsheet round trip', () => {
  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => ['csv', 'xlsx', 'ods'].map(format => [code, format] as const)))(
    'reads readable health names as private names beside separate notes in a flat %s %s sheet', async (language, format) => {
      const crop = { name: 'Synthetic structured-health crop', plant_health: { entries: [
        { name: 'Name; with, delimiters and "quotes"' }, { name: 'Ünïcödé 🌱' },
      ] }, pests_diseases: 'Early sowing protects against carrot fly. Repels aphids.' } as Crop;
      const data = buildSpreadsheetFile(buildSheetData([crop], i18n.getFixedT(language, 'crops')), format as 'csv' | 'xlsx' | 'ods');
      const file = new File([data as BlobPart], `synthetic-health.${format}`);
      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.warnings).toEqual([]);
      expect(parsed.entries[0].plant_health).toEqual(crop.plant_health);
      expect(parsed.entries[0].pests_diseases).toBe(crop.pests_diseases);
    },
  );

  it('keeps a legacy free-text health header as notes with no inferred selections', async () => {
    const parsed = await parseSpreadsheetFile(csvFile('Name;Schädlinge und Krankheiten\nSynthetic;"Early sowing protects against carrot fly; repels aphids"'));
    expect(parsed.entries[0]).toEqual({ name: 'Synthetic', pests_diseases: 'Early sowing protects against carrot fly; repels aphids' });
  });

  it('accepts a historical one-choice light column', async () => {
    const parsed = await parseSpreadsheetFile(csvFile('Name;Lichtbedarf\nSynthetic;Halbschattig'));
    expect(parsed.entries[0]).toMatchObject({ light_requirement: ['partial_shade'] });
  });

  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['csv', 'xlsx', 'ods'] as const).map(format => [code, format] as const)))(
    'preserves site, life cycle and plant health in %s %s', async (language, format) => {
    const original = i18n.language;
    try {
      const crop = { name: 'Site crop', light_requirement: ['partial_shade', 'shade'], water_requirement: 'low',
        life_cycle: 'biennial', planning_type: 'perennial', winter_hardiness: 'not_hardy', pests_diseases: 'Slugs' } as Crop;
      const data = buildSpreadsheetFile(buildSheetData([crop], i18n.getFixedT(language, 'crops')), format);
      await i18n.changeLanguage('en');
      const parsed = await parseSpreadsheetFile(new File([data as BlobPart], `site.${format}`));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.entries[0]).toMatchObject({
        light_requirement: ['partial_shade', 'shade'], water_requirement: 'low', life_cycle: 'biennial',
        planning_type: 'perennial', winter_hardiness: 'not_hardy', pests_diseases: 'Slugs',
      });
    } finally {
      await i18n.changeLanguage(original);
    }
  });

  it.each(['de', 'en', 'fr', 'es'])('preserves numeric fields, types and pre-treatment in %s', async (language) => {
    const original = i18n.language;
    try {
      const crop = { name: 'Germination crop', germination_temperature_optimal_min_c: 18,
        germination_temperature_optimal_max_c: 25, germination_temperature_min_c: 5,
        germination_days_min: 7, germination_days_max: 14, germination_types: ['cold', 'light'],
        germination_pretreatment: 'Chill four weeks.' } as Crop;
      const csv = buildSpreadsheetFile(buildSheetData([crop], i18n.getFixedT(language, 'crops')), 'csv') as string;
      await i18n.changeLanguage('en');
      const parsed = await parseSpreadsheetFile(csvFile(csv));
      expect(parsed.warnings).toEqual([]);
      expect(parsed.entries[0]).toMatchObject(crop);
      expect(parsed.entries[0]).toMatchObject({ germination_days: '7–14', germination_temperature_optimal: '18–25', germination_cold: true, germination_light: true });
    } finally {
      await i18n.changeLanguage(original);
    }
  });

  it('recognizes catalogue range and individual requirement aliases', async () => {
    const parsed = await parseSpreadsheetFile(csvFile('Name;Keim-temperatur (°C);Keim-dauer (Tage);Mindestkeimtemperatur;Kaltkeimer;Lichtkeimer\nTest;18-25;7;5;ja;ja'));
    expect(parsed.warnings).toEqual([]);
    expect(parsed.entries[0]).toMatchObject({ germination_temperature_optimal: '18-25', germination_days: '7', germination_temperature_min_c: 5, germination_cold: true, germination_light: true });
  });
});

describe('portable crop export with supplier offers (#2000)', () => {
  const originalLanguage = i18n.language;
  afterEach(async () => {
    await i18n.changeLanguage(originalLanguage);
  });

  const NORTH = 'Saatgut, Nord; "Bio"';
  const SOUTH = '=Sementes, Coração';
  const OFFER_CROPS = [
    { id: 1, name: 'Karotte', variety: 'Nantaise 2', selected_seed_demand_supplier: 2, supplier_data: [
      { supplier: { id: 2, name: NORTH, homepage_url: 'https://nord.example' },
        supplier_product_name: 'Nantaise 2 – Bio', supplier_product_url: 'https://nord.example/p?x=1&y=2',
        source_url: 'https://nord.example/katalog', seed_status: 'organic', seed_exemption_status: 'not_required',
        germination_rate: 92, package_currency: 'EUR', price: '4.00', notes: 'Zeile 1; "zitiert", ok\nZeile 2',
        packaging_sizes: [
          { size_value: 100, size_unit: 'seeds', price: '4.0000' },
          { size_value: 10, size_unit: 'g', price: '0.0000' },
          { size_value: 50, size_unit: 'g', price: null },
        ] },
      { supplier: { id: 1, name: SOUTH, homepage_url: 'https://example.invalid' },
        seed_status: 'conventional', seed_exemption_status: 'approved', package_currency: 'CHF',
        packaging_sizes: [
          { size_value: 0.5, size_unit: 'g', price: '3.5000' },
          { size_value: 1000, size_unit: 'seeds', price: '12.9000' },
        ] },
    ] },
    { id: 2, name: 'Karotte', variety: 'Rote Riesen', selected_seed_demand_supplier: null, supplier_data: [
      { supplier: { id: 1, name: SOUTH }, package_currency: 'CHF', packaging_sizes: [] },
    ] },
    { id: 3, name: 'Phacelia' },
  ] as unknown as Crop[];

  /** Decimal strings differ in their trailing zeros between formats; the backend normalizes them. */
  const comparable = (offers: unknown) => (offers as PortableOffer[]).map(offer => ({
    ...offer,
    packages: offer.packages.map(size => ({ ...size, price: size.price === null ? null : Number(size.price) })),
  }));

  const writeFile = (sheets: TabularSheet[], format: 'csv' | 'xlsx' | 'ods'): File => {
    const data = format === 'csv' ? writeCsvArchive(sheets) : writeTabularFile(sheets, format);
    return new File([data as BlobPart], `kulturen.${format === 'csv' ? 'zip' : format}`);
  };

  const materialize = (sheets: TabularSheet[]): { name: string; rows: TabularSheetCell[][] }[] => (
    sheets.map(sheet => ({ name: sheet.name, rows: Array.from(sheet.rows, row => [...row]) }))
  );

  /** The column of a field in a sheet, by the manifest (the last table). */
  const manifestColumn = (tables: { rows: TabularSheetCell[][] }[], sheet: string, key: string): number => {
    const row = tables.at(-1)!.rows.find(cells => typeof cells[2] === 'number' && cells[1] === sheet && cells[4] === key);
    if (!row) throw new Error(`No column ${key} in ${sheet}`);
    return Number(row[2]) - 1;
  };

  /** A message with any value in its placeholders. */
  const messagePattern = (message: string, values: Record<string, string> = {}) => new RegExp(`^${i18n.t(`crops:${message}`, {
    table: '\0', row: '\0', key: '\0', field: '\0', value: '\0', sheet: '\0', rows: '\0', supplier: '\0', expected: '\0', ...values,
  }).split('\0').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);

  const expected = buildAllCropsExport(OFFER_CROPS).crops;

  it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['csv', 'xlsx', 'ods'] as const)
    .map(format => [code, format] as const)))('reads every offer and the selection exported in %s as %s', async (language, format) => {
    const exportT = i18n.getFixedT(language, 'crops');
    const file = writeFile(buildCropExchangeSheets(OFFER_CROPS, exportT), format);
    await i18n.changeLanguage(language === 'de' ? 'pt' : 'de');

    const result = await parseSpreadsheetFile(file);

    expect(result.warnings).toEqual([]);
    expect(result.blockingErrors).toBeUndefined();
    expect(result.entries.map(entry => [entry.name, entry.variety ?? null, entry.selected_supplier_name])).toEqual([
      ['Karotte', 'Nantaise 2', NORTH], ['Karotte', 'Rote Riesen', null], ['Phacelia', null, null],
    ]);
    result.entries.forEach((entry, index) => {
      expect(entry).not.toHaveProperty('supplier_names');
      expect(comparable(entry.supplier_offers)).toEqual(comparable(expected[index].supplier_offers));
    });
    expect(comparable(result.entries[0].supplier_offers)[0]).toMatchObject({
      supplier_homepage_url: 'https://nord.example', supplier_product_url: 'https://nord.example/p?x=1&y=2',
      notes: 'Zeile 1; "zitiert", ok\nZeile 2',
      packages: [
        { size_value: 100, size_unit: 'seeds', price: 4 },
        { size_value: 10, size_unit: 'g', price: 0 },
        { size_value: 50, size_unit: 'g', price: null },
      ],
    });
  });

  it('exports one crop with only its own offers', async () => {
    const t = i18n.getFixedT('en', 'crops');
    const result = await parseSpreadsheetFile(writeFile(buildCropExchangeSheets([OFFER_CROPS[1]], t), 'csv'));

    expect(result.entries).toHaveLength(1);
    expect(comparable(result.entries[0].supplier_offers)).toEqual(comparable(expected[1].supplier_offers));
  });

  it('exports no offer-level legacy price in JSON or any sheet', () => {
    expect(JSON.stringify(buildAllCropsExport(OFFER_CROPS))).not.toContain('legacy_price');
    for (const language of ['de', 'en']) {
      const sheets = buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT(language, 'crops'));
      const cells = sheets.flatMap(sheet => Array.from(sheet.rows, row => [...row])).flat();
      expect(cells.filter(cell => typeof cell === 'string' && /legacy_price|Preis ohne Packungsgröße|Price without package size/.test(cell)))
        .toEqual([]);
    }
  });

  it.each(['csv', 'xlsx'] as const)('ignores a legacy price column of a former export in %s', async format => {
    const tables = materialize(buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT('de', 'crops')));
    const offers = tables[1];
    offers.rows.forEach((row, index) => row.push(index === 0 ? 'Preis ohne Packungsgröße' : 7));

    const result = await parseSpreadsheetFile(writeFile(tables, format));

    expect(result.blockingErrors).toBeUndefined();
    expect(result.warnings).toEqual([]);
    result.entries.forEach((entry, index) => {
      expect(JSON.stringify(entry)).not.toContain('legacy_price');
      expect(comparable(entry.supplier_offers)).toEqual(comparable(expected[index].supplier_offers));
    });
  });

  const CULTURES = 0;
  const OFFERS = 1;
  const PACKAGES = 2;
  type Tables = { name: string; rows: TabularSheetCell[][] }[];
  /** Sets a cell by its field key, found through the manifest like the import does. */
  const setCell = (tables: Tables, table: number, row: number, key: string, value: TabularSheetCell) => {
    tables[table].rows[row][manifestColumn(tables, tables[table].name, key)] = value;
  };

  it.each(['xlsx', 'ods', 'csv'] as const)('ignores workbook padding in %s and keeps populated rows', async format => {
    const exportT = i18n.getFixedT('de', 'crops');
    const tables = materialize(buildCropExchangeSheets(OFFER_CROPS, exportT));
    const crops = tables[CULTURES].rows;
    const rowSpacing = manifestColumn(tables, tables[CULTURES].name, 'row_spacing_cm');
    setCell(tables, CULTURES, 1, 'row_spacing_cm', ' \t ');
    setCell(tables, CULTURES, 2, 'row_spacing_cm', 0);
    crops.push(...Array.from({ length: 1_000 }, () => [null, ' \t ']));
    tables[OFFERS].rows.push([null, ' \t ']);
    tables[PACKAGES].rows.push([null, ' \t ']);

    const clean = await parseSpreadsheetFile(writeFile(tables, format));
    expect(clean.skippedRows).toBe(0);
    expect(clean.warnings).toEqual([]);
    expect(clean.blockingErrors).toBeUndefined();
    expect(clean.entries.map(entry => entry.name)).toEqual(OFFER_CROPS.map(crop => crop.name));
    expect(clean.entries[0]).not.toHaveProperty('row_spacing_cm');
    expect(clean.entries[1]).toHaveProperty('row_spacing_cm', 0);
    expect(comparable(clean.entries[0].supplier_offers)).toEqual(comparable(expected[0].supplier_offers));

    const nameless = Array<TabularSheetCell>(rowSpacing + 1).fill(null);
    nameless[rowSpacing] = 0;
    crops.push(nameless);
    const invalid = await parseSpreadsheetFile(writeFile(tables, format));
    expect(invalid.skippedRows).toBe(1);
    expect(invalid.entries).toEqual(clean.entries);
  });
  it.each<[string, (tables: Tables) => void, string]>([
    ['supplier data of a crop that is not listed', tables => setCell(tables, OFFERS, 1, 'crop_name', 'Kale'),
      'import.exchange.cropNotFound'],
    ['supplier data of a crop listed twice', tables => {
      tables[CULTURES].rows.push([null, ...tables[CULTURES].rows[2].slice(1)]);
      setCell(tables, OFFERS, 3, 'crop_ref', null);
    }, 'import.exchange.cropAmbiguous'],
    ['supplier data without a supplier', tables => setCell(tables, OFFERS, 3, 'supplier_name', null), 'import.exchange.missingValue'],
    ['a package of supplier data that does not exist', tables => setCell(tables, PACKAGES, 1, 'supplier_name', 'Nobody'),
      'import.exchange.supplierDataNotFound'],
    ['a package without a crop', tables => setCell(tables, PACKAGES, 1, 'crop_name', null), 'import.exchange.missingValue'],
    ['a package size listed twice', tables => { tables[PACKAGES].rows.push([...tables[PACKAGES].rows[1]]); },
      'import.exchange.duplicatePackage'],
    ['a package in another currency', tables => setCell(tables, PACKAGES, 1, 'package_currency', 'USD'),
      'import.exchange.currencyMismatch'],
    ['an unknown seed status', tables => setCell(tables, OFFERS, 1, 'seed_status', 'Fantasie'), 'import.exchange.invalidValue'],
    ['a second row of one supplier for one crop', tables => {
      tables[OFFERS].rows.push([...tables[OFFERS].rows[1]]);
      setCell(tables, OFFERS, tables[OFFERS].rows.length - 1, 'supplier_name', `${NORTH.toUpperCase()}  GmbH`);
    }, 'import.exchange.duplicateSupplier'],
    ['a file of a newer version', tables => {
      tables.at(-1)!.rows.find(row => row[0] === 'schema_version')![1] = '4';
    }, 'import.errors.unsupportedVersion'],
  ])('blocks the whole file on %s', async (_case, edit, message) => {
    await i18n.changeLanguage('en');
    const tables = materialize(buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT('en', 'crops')));
    edit(tables);

    const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

    expect(result.entries).toEqual([]);
    expect(result.blockingErrors?.some(error => messagePattern(message).test(error)), result.blockingErrors?.join('\n')).toBe(true);
  });

  it('names the row, the field and the other row in its messages', async () => {
    await i18n.changeLanguage('en');
    const tables = materialize(buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT('en', 'crops')));
    tables[PACKAGES].rows.push([...tables[PACKAGES].rows[2]]);
    setCell(tables, PACKAGES, 1, 'crop_name', 'Karrotte');

    const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

    expect(result.blockingErrors).toEqual([
      'Package sizes, row 2: “Karrotte – Nantaise 2” is not in “Crops”. Check the crop and variety.',
      'Package sizes, row 7: The package size 10 g of this supplier data is already in row 3.',
    ]);
  });

  it.each<[string, Record<string, Uint8Array>, string]>([
    ['a nested entry', { 'tables/Crops.csv': strToU8('Name\nKarotte') }, 'import.errors.archiveEntry'],
    ['a traversal entry', { '../Crops.csv': strToU8('Name\nKarotte') }, 'import.errors.archiveEntry'],
    ['an entry that is no CSV', { 'Crops.csv': strToU8('Name\nKarotte'), 'run.sh': strToU8('echo') }, 'import.errors.archiveEntry'],
    ['two unrelated tables', { 'a.csv': strToU8('Name\nKarotte'), 'b.csv': strToU8('Name\nMöhre') }, 'import.errors.archiveNotExport'],
  ])('rejects an archive with %s', async (_case, entries, message) => {
    await i18n.changeLanguage('en');
    const result = await parseSpreadsheetFile(new File([zipSync(entries) as BlobPart], 'kulturen.zip'));

    expect(result.entries).toEqual([]);
    expect(result.warnings[0]).toBe(i18n.t(`crops:${message}`, { name: Object.keys(entries).at(-1) }));
  });

  it('rejects a damaged archive', async () => {
    const result = await parseSpreadsheetFile(new File([strToU8('PK not really')], 'kulturen.zip'));
    expect(result.warnings).toEqual([i18n.t('crops:import.errors.archiveInvalid')]);
  });

  describe('navigable workbooks (#2001)', () => {
    const workbook = (crops: Crop[], language = 'en') => materialize(
      buildCropExchangeSheets(crops, i18n.getFixedT(language, 'crops'), undefined, 'de', new Date(), true),
    );
    const column = (tables: { name: string; rows: TabularSheetCell[][] }[], table: number, key: string) => (
      manifestColumn(tables, tables[table].name, key)
    );
    const valueOf = (cell: TabularSheetCell) => (isTabularFormula(cell) ? cell.value : cell);
    const offersOf = (entry: Record<string, unknown>) => (entry.supplier_offers as PortableOffer[])
      .map(offer => [offer.supplier_name, offer.packages.map(size => [size.size_value, size.size_unit, size.price === null ? null : Number(size.price)])]);

    it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['xlsx', 'ods'] as const)
      .map(format => [code, format] as const)))('reads every offer back from a %s %s workbook', async (language, format) => {
      const sheets = buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT(language, 'crops'), undefined, 'de', new Date(), true);
      const file = writeFile(sheets, format);
      await i18n.changeLanguage(language === 'de' ? 'pt' : 'de');

      const result = await parseSpreadsheetFile(file);

      expect(result.warnings).toEqual([]);
      expect(result.blockingErrors).toBeUndefined();
      expect(result.entries.map(entry => entry.selected_supplier_name)).toEqual([NORTH, null, null]);
      result.entries.forEach((entry, index) => {
        expect(comparable(entry.supplier_offers)).toEqual(comparable(expected[index].supplier_offers));
      });
    });

    it('adds links, fixed-value dropdowns and hidden keys only to the workbook', () => {
      const sheets = buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT('en', 'crops'), undefined, 'de', new Date(), true);
      const tables = materialize(sheets);
      const [cultures, offers, packages, , guide, info] = tables;
      expect(cultures.rows[0].slice(0, 4)).toEqual(['Crop key', 'Name', 'Variety', 'Supplier data']);
      expect(cultures.rows[1].slice(0, 4).map(valueOf)).toEqual(['C1', 'Karotte', 'Nantaise 2', 'Suppliers (2) →']);
      expect(cultures.rows[3].slice(0, 4).map(valueOf)).toEqual(['C3', 'Phacelia', '', 'No suppliers']);
      expect(offers.rows[3][column(tables, 1, 'crop_ref')]).toBe('C2');
      expect(offers.rows[3].slice(column(tables, 1, 'crop_name'), column(tables, 1, 'crop_name') + 2)).toEqual(['Karotte', 'Rote Riesen']);
      expect(valueOf(offers.rows[1][column(tables, 1, 'culture_link')])).toBe('← Crop');
      expect(valueOf(offers.rows[1][column(tables, 1, 'package_links')])).toBe('Package sizes (3) →');
      expect(valueOf(offers.rows[3][column(tables, 1, 'package_links')])).toBe('No package sizes');
      expect(packages.rows[4][column(tables, 2, 'supplier_name')]).toBe(SOUTH);
      expect(packages.rows[4][column(tables, 2, 'offer_ref')]).toBe('O2');
      expect(valueOf(packages.rows[4][column(tables, 2, 'offer_link')])).toBe('← Supplier data');
      // Only fixed values get a dropdown; nothing asks for a key or a combined label.
      expect(sheets[1].layout?.validations?.map(validation => validation.column)).toEqual([
        column(tables, 1, 'seed_status'), column(tables, 1, 'seed_exemption_status'),
      ]);
      expect(sheets[2].layout?.validations?.map(validation => validation.column)).toEqual([column(tables, 2, 'size_unit')]);
      expect(sheets.flatMap(sheet => sheet.layout?.validations ?? []).some(validation => validation.prompt || 'sheet' in validation.source))
        .toBe(false);
      expect(sheets[1].layout?.hiddenColumns).toEqual([column(tables, 1, 'offer_ref'), column(tables, 1, 'crop_ref')]);
      expect(sheets[2].layout?.hiddenColumns).toEqual([column(tables, 2, 'offer_ref')]);
      expect(guide.rows).toHaveLength(12);
      expect(sheets.at(-1)!.layout).toEqual({ header: true, hidden: true });
      expect(info.rows[1]).toEqual(['format', 'openfarmplanner.crops']);
      // CSV keeps the same tables without workbook-only columns.
      const csv = materialize(buildCropExchangeSheets(OFFER_CROPS, i18n.getFixedT('en', 'crops')));
      expect(csv.map(table => table.name)).toEqual(['Crops', 'Supplier data', 'Package sizes', 'Pests and diseases', 'File info']);
      expect(csv[1].rows[0]).not.toContain('Go to crop');
      expect(csv[1].rows[1][manifestColumn(csv, csv[1].name, 'crop_ref')]).toBe('C1');
      expect(csv.flatMap(table => table.rows.flat()).some(isTabularFormula)).toBe(false);
    });

    it.each(['xlsx', 'ods'] as const)('keeps references through sorted rows, identical variety names and an added package in %s', async (format) => {
      await i18n.changeLanguage('en');
      const crops = [
        ...OFFER_CROPS,
        { id: 4, name: 'Pastinake', variety: 'Nantaise 2', supplier_data: [
          { supplier: { id: 2, name: NORTH }, package_currency: 'EUR', packaging_sizes: [{ size_value: 5, size_unit: 'g', price: '2.0000' }] },
        ] },
      ] as unknown as Crop[];
      const tables = workbook(crops);
      const [cultures, offers, packages, ...rest] = tables;
      const reversed = (rows: TabularSheetCell[][]) => [rows[0], ...rows.slice(1).reverse()];
      // Packages typed by their readable crop, variety and supplier, without keys.
      const added = (crop: string, variety: string, supplier: string, size: number, price: number): TabularSheetCell[] => {
        const row: TabularSheetCell[] = packages.rows[0].map(() => null);
        row[column(tables, 2, 'crop_name')] = crop;
        row[column(tables, 2, 'variety')] = variety;
        row[column(tables, 2, 'supplier_name')] = supplier;
        row[column(tables, 2, 'size_value')] = size;
        row[column(tables, 2, 'size_unit')] = 'g';
        row[column(tables, 2, 'price')] = price;
        return row;
      };
      const file = writeFile([
        { name: cultures.name, rows: reversed(cultures.rows) },
        { name: offers.name, rows: reversed(offers.rows) },
        { name: packages.name, rows: [
          ...reversed(packages.rows), added('karotte', 'ROTE  riesen', SOUTH, 25, 1.2), added('Pastinake', 'Nantaise 2', NORTH, 50, 9),
        ] },
        ...rest,
      ], format);

      const result = await parseSpreadsheetFile(file);

      expect(result.warnings).toEqual([]);
      expect(result.blockingErrors).toBeUndefined();
      expect(result.entries.map(entry => [entry.name, entry.variety ?? null])).toEqual([
        ['Pastinake', 'Nantaise 2'], ['Phacelia', null], ['Karotte', 'Rote Riesen'], ['Karotte', 'Nantaise 2'],
      ]);
      expect(offersOf(result.entries[0])).toEqual([[NORTH, [[5, 'g', 2], [50, 'g', 9]]]]);
      expect(offersOf(result.entries[2])).toEqual([[SOUTH, [[25, 'g', 1.2]]]]);
      expect(offersOf(result.entries[3])).toEqual([
        [SOUTH, [[1000, 'seeds', 12.9], [0.5, 'g', 3.5]]],
        [NORTH, [[50, 'g', null], [10, 'g', 0], [100, 'seeds', 4]]],
      ]);
    });

    it.each<[string, (tables: { name: string; rows: TabularSheetCell[][] }[]) => void]>([
      ['a crop of supplier data', tables => { tables[1].rows[1][column(tables, 1, 'crop_name')] = { formula: formulaText('Karotte'), value: 'Karotte' }; }],
      ['a package price', tables => { tables[2].rows[1][column(tables, 2, 'price')] = { formula: formulaText('9'), value: 9 }; }],
      ['a culture key', tables => { tables[0].rows[1][0] = { formula: formulaText('C1'), value: 'C1' }; }],
      ['a culture name', tables => { tables[0].rows[1][column(tables, 0, 'name')] = { formula: formulaText('Karotte'), value: 'Karotte' }; }],
      ['a culture variety', tables => { tables[0].rows[3][column(tables, 0, 'variety')] = { formula: formulaText(''), value: '' }; }],
      ['the seed demand supplier', tables => { tables[0].rows[1][column(tables, 0, 'supplier_name')] = { formula: formulaText(NORTH), value: NORTH }; }],
      ['another culture value', tables => { tables[0].rows[2][column(tables, 0, 'botanical_name')] = { formula: formulaText('Daucus'), value: 'Daucus' }; }],
    ])('blocks a formula in %s instead of importing its cached result', async (_case, edit) => {
      await i18n.changeLanguage('en');
      for (const format of ['xlsx', 'ods'] as const) {
        const tables = workbook(OFFER_CROPS);
        edit(tables);

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual([expect.stringMatching(/contains a formula/)]);
      }
    });

    it('names the culture sheet, row and column of a formula', async () => {
      await i18n.changeLanguage('en');
      const tables = workbook(OFFER_CROPS);
      tables[0].rows[1][column(tables, 0, 'name')] = { formula: formulaText('Karotte'), value: 'Karotte' };
      tables[0].rows[1][column(tables, 0, 'supplier_name')] = { formula: formulaText(NORTH), value: NORTH };

      const result = await parseSpreadsheetFile(writeFile(tables, 'ods'));

      expect(result.blockingErrors).toEqual([
        `${tables[0].name}, row 2: “Name” contains a formula. Enter the value itself.`,
        `${tables[0].name}, row 2: “Seed demand supplier” contains a formula. Enter the value itself.`,
      ]);
    });
  });

  describe('readable supplier data sheets (#2135)', () => {
    type Tables = { name: string; rows: TabularSheetCell[][] }[];
    const BRACKETED = /\[[a-z_]+\]\s*$/;
    const exchangeTables = (crops: Crop[], language: string, workbook: boolean): Tables => materialize(
      buildCropExchangeSheets(crops, i18n.getFixedT(language, 'crops'), undefined, 'de', new Date(), workbook),
    );
    const offersOf = (entry: Record<string, unknown>) => (entry.supplier_offers as PortableOffer[])
      .map(offer => [offer.supplier_name, offer.package_currency, offer.packages
        .map(size => [size.size_value, size.size_unit, size.price === null ? null : Number(size.price)])]);
    /** A new row of a table with values by field key. */
    const addRow = (tables: Tables, table: number, values: Record<string, TabularSheetCell>) => {
      const row: TabularSheetCell[] = tables[table].rows[0].map(() => null);
      for (const [key, value] of Object.entries(values)) row[manifestColumn(tables, tables[table].name, key)] = value;
      tables[table].rows.push(row);
    };
    const setCell = (tables: Tables, table: number, row: number, key: string, value: TabularSheetCell) => {
      tables[table].rows[row][manifestColumn(tables, tables[table].name, key)] = value;
    };
    const WITH_PARSNIP = [
      ...OFFER_CROPS, { id: 4, name: 'Pastinake', variety: 'Nantaise 2', supplier_data: [] },
    ] as unknown as Crop[];

    it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => ([false, true] as const).map(workbook => [code, workbook] as const)))(
      'writes localized headings without keys and maps every column in the manifest (%s, workbook: %s)', (language, workbook) => {
        const t = i18n.getFixedT(language, 'crops');
        const tables = exchangeTables(OFFER_CROPS, language, workbook);
        const manifest = tables.at(-1)!;
        expect(manifest.name).toBe(t('export.tables.info'));
        expect(tables.slice(1, 4).map(table => table.name)).toEqual([
          t('export.tables.supplierOffers'), t('export.tables.packageSizes'), t('export.tables.plantHealth'),
        ]);
        const columnRows = manifest.rows.filter(row => typeof row[2] === 'number');
        for (const table of tables.slice(0, -1)) {
          const headings = table.rows[0].map(String);
          expect(headings.filter(heading => BRACKETED.test(heading))).toEqual([]);
          expect(new Set(headings.map(heading => heading.toLowerCase())).size).toBe(headings.length);
          expect(columnRows.filter(row => row[1] === table.name).map(row => [Number(row[2]) - 1, row[3]]))
            .toEqual(headings.map((heading, index) => [index, heading]));
        }
        const keyOf = (table: number, heading: string) => columnRows.find(row => row[1] === tables[table].name && row[3] === heading)?.[4];
        expect(keyOf(0, t('history.fieldLabels.selectedSeedDemandSupplier'))).toBe('supplier_name');
        expect(keyOf(1, t('export.columns.supplier'))).toBe('supplier_name');
        expect(keyOf(2, t('export.columns.currency'))).toBe('package_currency');
        expect(manifest.rows).toContainEqual(['supplier_offers', 'seed_status', 'organic', t('form.seedStatusOptions.organic')]);
        expect(manifest.rows).toContainEqual(['C1', 'Karotte', 'Nantaise 2', null]);
        expect(manifest.rows).toContainEqual(['O2', 'Karotte', 'Nantaise 2', SOUTH]);
        expect(manifest.rows).toContainEqual(['schema_version', '3']);
      },
    );

    it.each(['csv', 'xlsx', 'ods'] as const)('adds supplier data and packages typed by crop, variety and supplier in %s', async (format) => {
      await i18n.changeLanguage('de');
      const tables = exchangeTables(OFFER_CROPS, 'de', format !== 'csv');
      // A 250-seed package for an existing record and a new supplier with one package, without any keys.
      addRow(tables, PACKAGES, {
        crop_name: 'karotte', variety: ' Nantaise  2', supplier_name: 'SAATGUT, NORD; "BIO" GmbH', size_value: 250, size_unit: 'Korn',
        price: '7,5', package_currency: 'eur',
      });
      addRow(tables, OFFERS, { crop_name: 'Phacelia', supplier_name: 'Neu Saatgut', seed_status: 'Bio' });
      addRow(tables, PACKAGES, { crop_name: 'Phacelia', supplier_name: 'neu saatgut', size_value: 100, size_unit: 'g', price: 3, package_currency: 'EUR' });
      tables[CULTURES].rows[3][manifestColumn(tables, tables[CULTURES].name, 'supplier_name')] = 'Neu Saatgut';
      setCell(tables, PACKAGES, 2, 'price', 0.5);

      const result = await parseSpreadsheetFile(writeFile(tables, format));

      expect(result.blockingErrors).toBeUndefined();
      expect(result.warnings).toEqual([]);
      expect(offersOf(result.entries[0])[0]).toEqual([NORTH, 'EUR', [[100, 'seeds', 4], [10, 'g', 0.5], [50, 'g', null], [250, 'seeds', 7.5]]]);
      expect(offersOf(result.entries[2])).toEqual([['Neu Saatgut', 'EUR', [[100, 'g', 3]]]]);
      expect((result.entries[2].supplier_offers as PortableOffer[])[0].seed_status).toBe('organic');
      expect(result.entries[2].selected_supplier_name).toBe('Neu Saatgut');
    });

    it('keeps renamed crops and suppliers with their rows', async () => {
      await i18n.changeLanguage('en');
      const tables = exchangeTables(OFFER_CROPS, 'en', false);
      setCell(tables, CULTURES, 1, 'name', 'Möhre');
      setCell(tables, OFFERS, 2, 'supplier_name', 'Sementes Coração Lda');

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      expect(result.entries[0].name).toBe('Möhre');
      expect(offersOf(result.entries[0])).toEqual([
        [NORTH, 'EUR', [[100, 'seeds', 4], [10, 'g', 0], [50, 'g', null]]],
        ['Sementes Coração Lda', 'CHF', [[0.5, 'g', 3.5], [1000, 'seeds', 12.9]]],
      ]);
    });

    it.each(['csv', 'xlsx'] as const)('follows an edited crop or supplier instead of the hidden key in %s', async (format) => {
      await i18n.changeLanguage('en');
      const tables = exchangeTables(WITH_PARSNIP, 'en', format !== 'csv');
      // The South record moves from the carrot to the parsnip of the same variety; its packages follow the record.
      setCell(tables, OFFERS, 2, 'crop_name', 'Pastinake');
      // One North package of the carrot moves to the South record of "Rote Riesen".
      setCell(tables, PACKAGES, 3, 'variety', 'Rote Riesen');
      setCell(tables, PACKAGES, 3, 'supplier_name', SOUTH);
      setCell(tables, PACKAGES, 3, 'package_currency', 'CHF');

      const result = await parseSpreadsheetFile(writeFile(tables, format));

      expect(result.blockingErrors).toBeUndefined();
      expect(offersOf(result.entries[0])).toEqual([[NORTH, 'EUR', [[100, 'seeds', 4], [10, 'g', 0]]]]);
      expect(offersOf(result.entries[1])).toEqual([[SOUTH, 'CHF', [[50, 'g', null]]]]);
      expect(offersOf(result.entries[3])).toEqual([[SOUTH, 'CHF', [[0.5, 'g', 3.5], [1000, 'seeds', 12.9]]]]);
    });

    it('keeps a copied row apart from the record it was copied from', async () => {
      await i18n.changeLanguage('en');
      const tables = exchangeTables(OFFER_CROPS, 'en', false);
      tables[OFFERS].rows.push([...tables[OFFERS].rows[1]]);
      setCell(tables, OFFERS, 4, 'supplier_name', 'Copied Seeds');
      tables[PACKAGES].rows.push([...tables[PACKAGES].rows[1]]);
      setCell(tables, PACKAGES, tables[PACKAGES].rows.length - 1, 'supplier_name', 'Copied Seeds');

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      expect(offersOf(result.entries[0])).toEqual([
        [NORTH, 'EUR', [[100, 'seeds', 4], [10, 'g', 0], [50, 'g', null]]],
        [SOUTH, 'CHF', [[0.5, 'g', 3.5], [1000, 'seeds', 12.9]]],
        ['Copied Seeds', 'EUR', [[100, 'seeds', 4]]],
      ]);
    });

    it('never confuses identical variety names of different crops', async () => {
      await i18n.changeLanguage('en');
      const tables = exchangeTables(WITH_PARSNIP, 'en', false);
      addRow(tables, OFFERS, { crop_name: 'Pastinake', variety: 'Nantaise 2', supplier_name: NORTH });
      addRow(tables, PACKAGES, { crop_name: 'Pastinake', variety: 'Nantaise 2', supplier_name: NORTH, size_value: 5, size_unit: 'g' });
      addRow(tables, PACKAGES, { crop_name: 'Karotte', variety: 'Nantaise 2', supplier_name: NORTH, size_value: 5, size_unit: 'g' });

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      expect(offersOf(result.entries[3])).toEqual([[NORTH, '', [[5, 'g', null]]]]);
      expect(offersOf(result.entries[0])[0][2]).toEqual([[100, 'seeds', 4], [10, 'g', 0], [50, 'g', null], [5, 'g', null]]);
    });

    it('folds supplier names like the backend, so "Mass Seeds" is the supplier data of "Maſs Seeds"', async () => {
      await i18n.changeLanguage('en');
      const tables = exchangeTables(WITH_PARSNIP, 'en', false);
      addRow(tables, OFFERS, { crop_name: 'Pastinake', variety: 'Nantaise 2', supplier_name: 'Maſs Seeds' });
      addRow(tables, PACKAGES, { crop_name: 'Pastinake', variety: 'Nantaise 2', supplier_name: 'Mass Seeds', size_value: 5, size_unit: 'g' });
      addRow(tables, PACKAGES, { crop_name: 'Pastinake', variety: 'Nantaise 2', supplier_name: 'MASS SEEDS GmbH', size_value: 10, size_unit: 'g' });

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      expect(offersOf(result.entries[3])).toEqual([['Maſs Seeds', '', [[5, 'g', null], [10, 'g', null]]]]);

      addRow(tables, OFFERS, { crop_name: 'Pastinake', variety: 'Nantaise 2', supplier_name: 'Mass Seeds' });
      const duplicate = await parseSpreadsheetFile(writeFile(tables, 'csv'));
      expect(duplicate.blockingErrors).toEqual([expect.stringMatching(/already has supplier data from Mass Seeds/)]);
    });

    describe('formulas in cells the import reads and in the manifest', () => {
      const formulaMessage = (sheet: string, row: number, field: string) => (
        `${sheet}, row ${row}: “${field}” contains a formula. Enter the value itself.`
      );
      const asFormula = (value: string): TabularSheetCell => ({ formula: formulaText(value), value });
      const manifestRow = (tables: Tables, matches: (row: TabularSheetCell[]) => boolean) => {
        const index = tables.at(-1)!.rows.findIndex(matches);
        expect(index).toBeGreaterThan(0);
        return index;
      };

      it.each(['xlsx', 'ods'] as const)('blocks a formula in a manifest column map or property cell in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = exchangeTables(OFFER_CROPS, 'en', true);
        const manifest = tables.at(-1)!;
        const field = manifestRow(tables, row => row[1] === tables[OFFERS].name && row[4] === 'supplier_name');
        const version = manifestRow(tables, row => row[0] === 'schema_version');
        manifest.rows[field][4] = asFormula('supplier_name');
        manifest.rows[version][1] = asFormula('3');

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual([
          formulaMessage(manifest.name, version + 1, 'Value'),
          formulaMessage(manifest.name, field + 1, 'Field'),
        ]);
      });

      it.each(['xlsx', 'ods'] as const)('blocks formulas in a manifest section heading whose cached text changed in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = exchangeTables(OFFER_CROPS, 'en', true);
        const manifest = tables.at(-1)!;
        const heading = manifestRow(tables, row => typeof row[2] === 'number') - 1;
        for (const col of [2, 3, 4]) manifest.rows[heading][col] = asFormula(`Old ${col}`);

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual(['C', 'D', 'E'].map(letter => formulaMessage(manifest.name, heading + 1, letter)));
      });

      it.each(['xlsx', 'ods'] as const)('blocks a formula in the coded-values section of the manifest in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = exchangeTables(OFFER_CROPS, 'en', true);
        const manifest = tables.at(-1)!;
        const values = manifestRow(tables, row => row.length === 4 && row[0] === i18n.t('crops:export.manifest.table'));
        manifest.rows[values][3] = asFormula(String(manifest.rows[values][3]));
        manifest.rows[values + 1][2] = asFormula(String(manifest.rows[values + 1][2]));

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual([
          formulaMessage(manifest.name, values + 1, i18n.t('crops:export.manifest.label')),
          formulaMessage(manifest.name, values + 2, i18n.t('crops:export.manifest.code')),
        ]);
      });

      it.each(['xlsx', 'ods'] as const)('blocks a formula in a read heading in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = exchangeTables(OFFER_CROPS, 'en', true);
        const cultures = tables[CULTURES];
        const nameColumn = manifestColumn(tables, cultures.name, 'name');
        cultures.rows[0][nameColumn] = asFormula(String(cultures.rows[0][nameColumn]));
        const priceColumn = manifestColumn(tables, tables[PACKAGES].name, 'price');
        tables[PACKAGES].rows[0][priceColumn] = asFormula(String(tables[PACKAGES].rows[0][priceColumn]));

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.blockingErrors).toEqual([
          formulaMessage(cultures.name, 1, 'Name'),
          formulaMessage(tables[PACKAGES].name, 1, i18n.t('crops:form.offerPackagePrice')),
        ]);
      });

      it.each(['xlsx', 'ods'] as const)('blocks a formula in a heading that maps to no column in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = exchangeTables(OFFER_CROPS, 'en', true);
        const cultures = tables[CULTURES];
        cultures.rows[0][manifestColumn(tables, cultures.name, 'row_spacing_cm')] = asFormula('Old spacing');
        tables[PACKAGES].rows[0][manifestColumn(tables, tables[PACKAGES].name, 'price')] = asFormula('Old price');

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual([
          formulaMessage(cultures.name, 1, 'Old spacing'),
          formulaMessage(tables[PACKAGES].name, 1, 'Old price'),
        ]);
      });

      it.each(['xlsx', 'ods'] as const)('blocks a formula in the file info of an older export in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = materialize((legacyExport as unknown as { workbook: TabularSheet[] }).workbook);
        const info = tables.at(-1)!;
        const version = info.rows.findIndex(row => row[0] === 'schema_version');
        info.rows[version][1] = asFormula('2');

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.blockingErrors).toEqual([formulaMessage(info.name, version + 1, 'Value')]);
      });

      it.each(['xlsx', 'ods'] as const)('blocks a formula in any heading of an older file info, named by its letter when blank, in %s', async (format) => {
        await i18n.changeLanguage('en');
        const tables = materialize((legacyExport as unknown as { workbook: TabularSheet[] }).workbook);
        const info = tables.at(-1)!;
        info.rows[0][2] = asFormula('');

        const result = await parseSpreadsheetFile(writeFile(tables, format));

        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual([formulaMessage(info.name, 1, 'C')]);
      });
    });

    it.each(['de', 'fr'])('reads related rows by their localized labels when the manifest is gone (%s)', async (language) => {
      const tables = exchangeTables(OFFER_CROPS, language, false).slice(0, -1);
      await i18n.changeLanguage(language === 'de' ? 'en' : 'de');

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      expect(result.warnings).toEqual([]);
      result.entries.forEach((entry, index) => {
        expect(comparable(entry.supplier_offers)).toEqual(comparable(expected[index].supplier_offers));
      });
    });

    describe('files exported before #2135', () => {
      const LEGACY = legacyExport as unknown as { csv: TabularSheet[]; workbook: TabularSheet[] };
      const MOEHRENFLIEGE = '00000000-0000-4000-8000-000000000001';

      it.each([['csv', LEGACY.csv], ['xlsx', LEGACY.workbook], ['ods', LEGACY.workbook]] as const)(
        'still reads a bracketed-key export as %s', async (format, sheets) => {
          await i18n.changeLanguage('en');
          const result = await parseSpreadsheetFile(writeFile(materialize(sheets), format));

          expect(result.blockingErrors).toBeUndefined();
          expect(result.warnings).toEqual([]);
          expect(result.entries.map(entry => [entry.name, entry.variety ?? null, entry.selected_supplier_name])).toEqual([
            ['Karotte', 'Nantaise 2', NORTH], ['Pastinake', 'Nantaise 2', null], ['Phacelia', null, null],
          ]);
          expect(offersOf(result.entries[0])).toEqual([
            [NORTH, 'EUR', [[100, 'seeds', 4], [10, 'g', 0]]], ['Sementes, Coração', 'CHF', [[0.5, 'g', 3.5]]],
          ]);
          expect(offersOf(result.entries[1])).toEqual([[NORTH, 'EUR', [[5, 'g', 2.5]]]]);
          expect(result.entries[0].plant_health).toEqual({ entries: [{ name: 'Möhrenfliege', catalogue_identity: MOEHRENFLIEGE }] });
        },
      );

      it('reads a reordered file info sheet by its header keys', async () => {
        await i18n.changeLanguage('en');
        const tables = materialize(LEGACY.csv);
        const info = tables.at(-1)!;
        info.rows = info.rows.map(([key, value]) => [value, key]);

        const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

        expect(result.blockingErrors).toBeUndefined();
        expect(result.entries).toHaveLength(3);

        info.rows = info.rows.map(row => (row[1] === 'schema_version' ? ['9', 'schema_version'] : row));
        const newer = await parseSpreadsheetFile(writeFile(tables, 'csv'));
        expect(newer.blockingErrors).toEqual([expect.stringMatching(messagePattern('import.errors.unsupportedVersion'))]);
      });

      it('links a bracketed-key export by keys only, as it always did', async () => {
        await i18n.changeLanguage('en');
        const tables = materialize(LEGACY.csv);
        // Readable context columns were never read: a wrong crop name there changes nothing ...
        tables[OFFERS].rows[3][2] = 'Karotte';
        // ... and an unknown key still blocks the file.
        tables[PACKAGES].rows[1][0] = 'O9';

        const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

        expect(result.blockingErrors).toEqual([expect.stringMatching(messagePattern('import.exchange.unknownKey'))]);
      });
    });
  });

  describe('readable pest and disease entries (#2065)', () => {
    const APHIDS = '00000000-0000-4000-8000-000000000001';
    const MILDEW_A = '00000000-0000-4000-8000-000000000002';
    const MILDEW_B = '00000000-0000-4000-8000-000000000003';
    const DELIMITED = 'Name; with, delimiters and "quotes"';
    const UNICODE = 'Kohlhernie – Plasmodiophora brassicae 🌱';
    const PROSE = 'Early sowing protects against carrot fly; repels aphids.';
    const GENERAL = [{ name: 'Blattläuse', catalogue_identity: APHIDS }, { name: 'Mehltau' }, { name: DELIMITED }, { name: UNICODE }];
    const OWN = [{ name: 'Mehltau', catalogue_identity: MILDEW_A }, { name: 'Mehltau', catalogue_identity: MILDEW_B }, { name: 'Blattläuse' }];
    const HEALTH_CROPS = [
      { id: 1, name: 'Kohl', plant_health: { entries: GENERAL }, pests_diseases: PROSE },
      { id: 2, name: 'Kohl', variety: 'Erbe', general_crop: 1, plant_health: null, effective_values: { plant_health: { entries: GENERAL } } },
      { id: 3, name: 'Kohl', variety: 'Eigen', general_crop: 1, plant_health: { entries: OWN } },
      { id: 4, name: 'Kohl', variety: 'Leer', general_crop: 1, plant_health: { entries: [] }, effective_values: { plant_health: { entries: [] } } },
      { id: 5, name: 'Phacelia', plant_health: null },
    ] as unknown as Crop[];
    const EXPECTED = [{ entries: GENERAL }, null, { entries: OWN }, { entries: [] }, null];

    const tablesOf = (format: 'csv' | 'xlsx' | 'ods', language = 'en') => materialize(
      buildCropExchangeSheets(HEALTH_CROPS, i18n.getFixedT(language, 'crops'), undefined, 'de', new Date(), format !== 'csv'),
    );
    const t = (key: string) => i18n.getFixedT('en', 'crops')(key);
    const plain = (cell: TabularSheetCell) => (isTabularFormula(cell) ? cell.value : cell);
    const headerIndex = (table: { rows: TabularSheetCell[][] }, header: string) => table.rows[0].findIndex(cell => cell === header);
    const cultureRow = (table: { rows: TabularSheetCell[][] }, ref: string) => table.rows.find(row => row[0] === ref)!;
    const healthTable = (tables: { name: string; rows: TabularSheetCell[][] }[]) => tables.find(table => table.name === t('export.tables.plantHealth'))!;
    const setCulture = (tables: { rows: TabularSheetCell[][] }[], ref: string, header: string, value: TabularSheetCell) => {
      cultureRow(tables[0], ref)[headerIndex(tables[0], header)] = value;
    };
    const NAMES = 'Pest and disease entries';
    const SOURCE = 'Source of pest and disease entries';
    const reversed = (rows: TabularSheetCell[][]) => [rows[0], ...rows.slice(1).reverse()];

    it.each(SUPPORTED_LANGUAGES.flatMap(({ code }) => (['csv', 'xlsx', 'ods'] as const)
      .map(format => [code, format] as const)))('keeps own, inherited and empty selections with their identities (%s %s)', async (language, format) => {
      const file = writeFile(buildCropExchangeSheets(
        HEALTH_CROPS, i18n.getFixedT(language, 'crops'), undefined, 'de', new Date(), format !== 'csv',
      ), format);
      await i18n.changeLanguage(language === 'de' ? 'nl' : 'de');

      const result = await parseSpreadsheetFile(file);

      expect(result.blockingErrors).toBeUndefined();
      expect(result.warnings).toEqual([]);
      expect(result.entries.map(entry => entry.plant_health)).toEqual(EXPECTED);
      expect(result.entries[0].pests_diseases).toBe(PROSE);
      for (const entry of result.entries) {
        expect(entry).not.toHaveProperty('plant_health_names');
        expect(entry).not.toHaveProperty('plant_health_state');
      }
    });

    it('writes readable names, blank cells and the source instead of JSON', () => {
      const tables = tablesOf('csv');
      const [cultures] = tables;
      expect(cultures.rows[0]).toContain(NAMES);
      expect(cultures.rows[0].some(cell => String(cell).includes('(JSON)'))).toBe(false);
      const cells = (ref: string) => [NAMES, SOURCE].map(header => cultureRow(cultures, ref)[headerIndex(cultures, header)]);
      const generalNames = `Blattläuse; Mehltau; ${JSON.stringify(DELIMITED)}; ${UNICODE}`;
      expect(cells('C1')).toEqual([generalNames, 'Own selection']);
      expect(cells('C2')).toEqual([generalNames, 'Inherited from crop']);
      expect(cells('C3')).toEqual(['Mehltau; Mehltau; Blattläuse', 'Own selection']);
      expect(cells('C4')).toEqual([null, 'Explicitly no entries']);
      expect(cells('C5')).toEqual([null, 'Not specified']);
      const cultureText = cultures.rows.flat().filter(cell => cell !== null).map(String);
      expect(cultureText.filter(text => text === 'null' || text === '[]' || /0000-4000/.test(text))).toEqual([]);
      const health = healthTable(tables);
      expect(health.rows.slice(1).map(row => [row[0], row[3], row[4]])).toEqual([
        ...GENERAL.map(entry => ['C1', entry.name, entry.catalogue_identity ?? null]),
        ...GENERAL.map(entry => ['C2', entry.name, entry.catalogue_identity ?? null]),
        ...OWN.map(entry => ['C3', entry.name, entry.catalogue_identity ?? null]),
      ]);
      expect(tables.at(-1)!.rows).toContainEqual(['table.plant_health', t('export.tables.plantHealth')]);
    });

    it('links to the entries and offers the sources as a dropdown in a workbook', () => {
      const sheets = buildCropExchangeSheets(HEALTH_CROPS, i18n.getFixedT('en', 'crops'), undefined, 'de', new Date(), true);
      const tables = materialize(sheets);
      const [cultures] = tables;
      const links = headerIndex(cultures, 'Go to catalogue references');
      expect(links).toBe(manifestColumn(tables, cultures.name, 'plant_health_links'));
      expect(links).toBe(headerIndex(cultures, SOURCE) + 1);
      expect(cultures.rows.slice(1).map(row => plain(row[links]))).toEqual([
        'Entries (4) →', 'Entries (4) →', 'Entries (3) →', 'No entries', 'No entries',
      ]);
      expect(sheets[0].layout?.validations).toEqual([{
        column: headerIndex(cultures, SOURCE),
        source: { values: ['Own selection', 'Inherited from crop', 'Explicitly no entries', 'Not specified'] },
      }]);
      const health = healthTable(tables);
      const healthSheet = sheets.find(sheet => sheet.name === health.name)!;
      const column = (key: string) => manifestColumn(tables, health.name, key);
      expect(healthSheet.layout?.hiddenColumns).toEqual([column('crop_ref'), column('catalogue_identity')]);
      expect(health.rows[1][column('crop_ref')]).toBe('C1');
      expect(health.rows[1][column('crop_name')]).toBe('Kohl');
      expect(health.rows[5][column('variety')]).toBe('Erbe');
      expect(plain(health.rows[5][column('culture_link')])).toBe('← Crop');
    });

    it.each(['csv', 'xlsx', 'ods'] as const)('applies edited names and sources after sorting in %s', async (format) => {
      await i18n.changeLanguage('en');
      const tables = tablesOf(format);
      setCulture(tables, 'C1', NAMES, `Blattläuse; ${JSON.stringify(DELIMITED)}; ${UNICODE}; Rost`);
      setCulture(tables, 'C2', SOURCE, 'Own selection');
      setCulture(tables, 'C4', SOURCE, 'Inherited from crop');
      setCulture(tables, 'C5', NAMES, 'Rost; "A; B"');
      setCulture(tables, 'C5', SOURCE, null);
      const health = healthTable(tables);
      const sorted = tables.map(table => (table === tables[0] || table === health ? { ...table, rows: reversed(table.rows) } : table));

      const result = await parseSpreadsheetFile(writeFile(sorted, format));

      expect(result.blockingErrors).toBeUndefined();
      expect(result.entries.map(entry => entry.variety ?? entry.name)).toEqual(['Phacelia', 'Leer', 'Eigen', 'Erbe', 'Kohl']);
      expect(result.entries.map(entry => entry.plant_health)).toEqual([
        { entries: [{ name: 'Rost' }, { name: 'A; B' }] },
        null,
        // Entries sharing a name keep their identities and follow the entries table's row order.
        { entries: [OWN[1], OWN[0], OWN[2]] },
        { entries: GENERAL },
        { entries: [GENERAL[0], GENERAL[2], GENERAL[3], { name: 'Rost' }] },
      ]);
      expect(result.warnings).toEqual([expect.stringMatching(/“Mehltau” is no longer listed for Kohl and will not be imported/)]);
    });

    it('accepts an inherited row that shows the edited entries of its crop', async () => {
      await i18n.changeLanguage('en');
      const tables = tablesOf('csv');
      setCulture(tables, 'C1', NAMES, 'Rost');
      setCulture(tables, 'C2', NAMES, 'Rost');

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      expect(result.entries.slice(0, 2).map(entry => entry.plant_health)).toEqual([{ entries: [{ name: 'Rost' }] }, null]);
    });

    it.each<[string, (tables: { name: string; rows: TabularSheetCell[][] }[]) => void, string]>([
      ['edited names of an inherited row', tables => setCulture(tables, 'C2', NAMES, 'Rost'), 'import.exchange.plantHealthEdited'],
      ['names on an explicitly empty row', tables => setCulture(tables, 'C4', NAMES, 'Rost'), 'import.exchange.plantHealthEdited'],
      ['one of two catalogue entries with the same name removed', tables => setCulture(tables, 'C3', NAMES, 'Mehltau; Blattläuse'),
        'import.exchange.plantHealthAmbiguous'],
      ['an unknown source', tables => setCulture(tables, 'C1', SOURCE, 'Maybe'), 'import.exchange.invalidValue'],
      ['a broken quote', tables => setCulture(tables, 'C1', NAMES, '"Rost; Mehltau'), 'import.exchange.invalidValue'],
      ['an entry of an unknown crop', tables => { healthTable(tables).rows[1][1] = 'Kale'; }, 'import.exchange.cropNotFound'],
      ['an entry without a crop', tables => { healthTable(tables).rows[1][1] = null; }, 'import.exchange.missingValue'],
      ['an invalid catalogue reference', tables => { healthTable(tables).rows[1][4] = 'not-a-uuid'; }, 'import.exchange.invalidValue'],
      ['a deleted entries table', tables => { tables.splice(tables.indexOf(healthTable(tables)), 1); }, 'import.exchange.missingTable'],
    ])('blocks the whole file on %s', async (_case, edit, message) => {
      await i18n.changeLanguage('en');
      const tables = tablesOf('csv');
      edit(tables);

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.entries).toEqual([]);
      const pattern = messagePattern(message, { own: 'Own selection' });
      expect(result.blockingErrors?.some(error => pattern.test(error)), result.blockingErrors?.join('\n')).toBe(true);
    });

    it.each(['xlsx', 'ods'] as const)('blocks a formula in an entry name or a names cell in %s', async (format) => {
      await i18n.changeLanguage('en');
      for (const edit of [
        (tables: { name: string; rows: TabularSheetCell[][] }[]) => { healthTable(tables).rows[1][4] = { formula: formulaText('Rost'), value: 'Rost' }; },
        (tables: { name: string; rows: TabularSheetCell[][] }[]) => setCulture(tables, 'C1', NAMES, { formula: formulaText('Rost'), value: 'Rost' }),
      ]) {
        const tables = tablesOf(format);
        edit(tables);
        const result = await parseSpreadsheetFile(writeFile(tables, format));
        expect(result.entries).toEqual([]);
        expect(result.blockingErrors).toEqual([expect.stringMatching(/contains a formula/)]);
      }
    });

    it('leaves selections untouched when a file has no pest and disease data', async () => {
      await i18n.changeLanguage('en');
      const tables = tablesOf('csv').filter(table => table.name !== t('export.tables.plantHealth'));
      const drop = [headerIndex(tables[0], NAMES), headerIndex(tables[0], SOURCE)];
      tables[0].rows = tables[0].rows.map(row => row.filter((_cell, index) => !drop.includes(index)));

      const result = await parseSpreadsheetFile(writeFile(tables, 'csv'));

      expect(result.blockingErrors).toBeUndefined();
      for (const entry of result.entries) expect(entry).not.toHaveProperty('plant_health');
    });

    it.each(['Pest and disease entries (JSON)', 'Schädlings- und Krankheitseinträge (JSON)'])(
      'still passes the legacy JSON column "%s" to the backend unchanged', async (header) => {
        const csv = `Name;${header}\nInherit;null\nClear;[]\nKeep;\nNames;"[""A; B"", ""Rost""]"\n`;
        const result = await parseSpreadsheetFile(csvFile(csv));
        expect(result.warnings).toEqual([]);
        expect(result.entries.map(entry => entry.plant_health)).toEqual(['null', '[]', undefined, '["A; B", "Rost"]']);
      },
    );

    it.each([
      ['Rost', ['Rost']],
      ['Blattläuse; Mehltau', ['Blattläuse', 'Mehltau']],
      ['Rost\nMehltau', ['Rost', 'Mehltau']],
      ['5" Wurm; Rost', ['5" Wurm', 'Rost']],
      ['"A; B"; "C \\"D\\""; "E\\nF"', ['A; B', 'C "D"', 'E\nF']],
      [' ; ;', []],
    ])('reads the names cell %j', (cell, names) => {
      expect(parsePlantHealthNames(cell)).toEqual(names);
    });

    it.each([['"A; B" C'], ['"unterminated'], ['"bad \\x escape"']])('rejects the broken quoting %j', (cell) => {
      expect(parsePlantHealthNames(cell)).toBeNull();
    });

    it('writes names that it reads back unchanged', () => {
      const names = ['Rost', 'A; B', 'C "D"', 'E\nF', ' padded ', '"quoted"', 'Back\\slash', 'Ünïcödé 🌱', 'Komma, ok'];
      const cell = formatPlantHealthNames(names);
      expect(cell).toContain('Rost; "A; B"; ');
      expect(cell).toContain('; Komma, ok');
      expect(parsePlantHealthNames(cell)).toEqual(names);
    });
  });

  describe('growing methods (#2912)', () => {
    const window = (kind: CropTimingWindow['kind'], start: number, end: number): CropTimingWindow => ({
      ...emptyTimingWindow(kind, 'decade'), start_month: start, start_decade: 'early', end_month: end, end_decade: 'late',
    });
    const ONION = {
      id: 1, name: 'Zwiebel', cultivation_types: ['direct_sowing', 'pre_cultivation'], growing_methods: [
        { id: 11, name: 'Saatzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 140,
          harvest_duration_days: null, propagation_duration_days: null, row_spacing_cm: 25, distance_within_row_cm: 5,
          timing_windows: [window('direct_sowing', 3, 4), window('harvest', 8, 9)] },
        { id: 12, name: 'Steckzwiebel; "Jahr 2"', cultivation_type: 'pre_cultivation', growth_duration_days: null,
          harvest_duration_days: 20, propagation_duration_days: 30, row_spacing_cm: null, distance_within_row_cm: null,
          timing_windows: [] },
      ],
    } as unknown as Crop;
    const SORTE = {
      id: 2, name: 'Zwiebel', variety: 'Rote', general_crop: 1, crop_species: 7, growing_methods: [],
      effective_growing_methods: [{ ...ONION.growing_methods![0], inherited: true }],
    } as unknown as Crop;
    const PHACELIA = { id: 3, name: 'Phacelia' } as unknown as Crop;

    it.each(['csv', 'xlsx', 'ods'] as const)('writes one row per own method and reads it back in %s', async (format) => {
      await i18n.changeLanguage('de');
      const t = i18n.getFixedT('de', 'crops');
      const sheets = materialize(buildCropExchangeSheets([ONION, SORTE, PHACELIA], t, undefined, 'de', new Date(), format !== 'csv'));
      const methods = sheets.find(sheet => sheet.name === t('export.tables.growingMethods'))!;
      // Only the Kultur's own methods: the Sorte offers them and has no rows.
      expect(methods.rows).toHaveLength(3);

      const result = await parseSpreadsheetFile(writeFile(sheets, format));

      expect(result.blockingErrors).toBeUndefined();
      expect(result.entries[0].growing_methods).toEqual([
        {
          name: 'Saatzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 140,
          row_spacing_cm: 25, distance_within_row_cm: 5,
          direct_sowing_windows: formatTimingWindows([window('direct_sowing', 3, 4)], t),
          harvest_windows: formatTimingWindows([window('harvest', 8, 9)], t),
        },
        {
          name: 'Steckzwiebel; "Jahr 2"', cultivation_type: 'pre_cultivation',
          harvest_duration_days: 20, propagation_duration_days: 30,
        },
      ]);
      expect(result.entries[1]).not.toHaveProperty('growing_methods');
      expect(result.entries[2]).not.toHaveProperty('growing_methods');
    });

    it('writes no method sheet for crops without methods', () => {
      const t = i18n.getFixedT('en', 'crops');
      const names = buildCropExchangeSheets([PHACELIA], t, undefined, 'de', new Date(), true).map(sheet => sheet.name);
      expect(names).not.toContain(t('export.tables.growingMethods'));
    });

    it('reads method labels of another language and blocks a duplicate method row', async () => {
      await i18n.changeLanguage('en');
      const sheets = materialize(buildCropExchangeSheets([ONION], i18n.getFixedT('fr', 'crops'), undefined, 'de', new Date(), false));
      const index = sheets.findIndex(sheet => sheet.name === i18n.t('crops:export.tables.growingMethods', { lng: 'fr' }));
      sheets[index].rows.push([...sheets[index].rows[1]]);

      const result = await parseSpreadsheetFile(writeFile(sheets, 'csv'));

      expect(result.entries).toEqual([]);
      expect(result.blockingErrors).toEqual([expect.stringContaining('Saatzwiebel')]);
    });

    it('carries own methods without ids in the JSON export', () => {
      const [onion, sorte] = buildAllCropsExport([ONION, SORTE]).crops;
      expect(onion.growing_methods?.map(method => [method.id, method.name])).toEqual([
        [undefined, 'Saatzwiebel'], [undefined, 'Steckzwiebel; "Jahr 2"'],
      ]);
      expect(sorte).not.toHaveProperty('growing_methods');
    });
  });

  it('still reads a single flat culture table in a ZIP archive', async () => {
    const result = await parseSpreadsheetFile(new File([zipSync({ 'Crops.csv': strToU8('Name\nKarotte') }) as BlobPart], 'kulturen.zip'));
    expect(result.entries).toEqual([expect.objectContaining({ name: 'Karotte' })]);
    expect(result.entries[0]).not.toHaveProperty('supplier_offers');
  });

  it.each(['csv', 'xlsx'] as const)(
    'preserves three-decimal expected_yield (0.012) across %s export and import (#2837)',
    async (format) => {
      const t = i18n.getFixedT('de', 'crops');
      const herb = {
        id: 99,
        name: 'Thymian',
        harvest_method: 'per_plant',
        expected_yield: 0.012,
      } as unknown as Crop;
      const file = writeFile(buildCropExchangeSheets([herb], t), format);
      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.warnings).toEqual([]);
      expect(parsed.entries).toHaveLength(1);
      expect(parsed.entries[0].expected_yield).toBe(0.012);
    },
  );
});
