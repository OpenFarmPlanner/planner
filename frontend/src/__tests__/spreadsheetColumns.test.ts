import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import {
  CROP_COLUMNS,
  CULTIVATION_TYPE_EXPORT,
  CULTIVATION_TYPE_IMPORT,
  NUTRIENT_DEMAND_EXPORT,
  NUTRIENT_DEMAND_IMPORT,
  SEED_RATE_UNIT_EXPORT,
  SEED_RATE_UNIT_IMPORT,
  YIELD_UNIT_EXPORT,
  YIELD_UNIT_IMPORT,
  buildHeaderToKeyMap,
  normalizeHeaderForLookup,
  getLocalizedCropColumns,
} from '../crops/spreadsheetColumns';
import { GROWING_METHOD_COLUMNS } from '../crops/cropExchangeColumns';
import { keyedTable } from '../crops/cropExchangeImport';

const ENUM_PAIRS: Array<[string, Record<string, string>, Record<string, string>]> = [
  ['nutrient demand', NUTRIENT_DEMAND_EXPORT, NUTRIENT_DEMAND_IMPORT],
  ['cultivation type', CULTIVATION_TYPE_EXPORT, CULTIVATION_TYPE_IMPORT],
  ['yield unit', YIELD_UNIT_EXPORT, YIELD_UNIT_IMPORT],
  ['seed rate unit', SEED_RATE_UNIT_EXPORT, SEED_RATE_UNIT_IMPORT],
];

describe('spreadsheet enum round trip', () => {
  // The property that matters: exporting a crop and importing the file back
  // must return the value unchanged. Adding a value to one map and forgetting
  // the other is the way that silently breaks.
  it.each(ENUM_PAIRS)('%s survives export then import', (_label, exportMap, importMap) => {
    for (const [internalValue, exported] of Object.entries(exportMap)) {
      expect(importMap[normalizeHeaderForLookup(exported)]).toBe(internalValue);
    }
  });

  it.each(ENUM_PAIRS)('%s accepts its own internal values verbatim', (_label, exportMap, importMap) => {
    // A file produced by an older export, or hand-edited with raw values.
    for (const internalValue of Object.keys(exportMap)) {
      expect(importMap[normalizeHeaderForLookup(internalValue)]).toBe(internalValue);
    }
  });

  it.each([
    ['Niedrig', 'low'],
    ['Mittel', 'medium'],
    ['Hoch', 'high'],
  ])('still imports the old nutrient demand label %s as %s', (label, value) => {
    expect(NUTRIENT_DEMAND_IMPORT[normalizeHeaderForLookup(label)]).toBe(value);
  });

  it.each(ENUM_PAIRS)('%s import keys are all normalised already', (_label, _exportMap, importMap) => {
    // A key that does not survive normalisation can never be matched, since
    // lookups always normalise first.
    for (const key of Object.keys(importMap)) {
      expect(normalizeHeaderForLookup(key)).toBe(key);
    }
  });

  it.each(ENUM_PAIRS)('%s import values are all reachable internal values', (_label, exportMap, importMap) => {
    const internalValues = new Set(Object.keys(exportMap));
    for (const mapped of Object.values(importMap)) {
      expect(internalValues).toContain(mapped);
    }
  });
});

describe('normalizeHeaderForLookup', () => {
  it('trims, lowercases and collapses runs of whitespace', () => {
    expect(normalizeHeaderForLookup('  Direct   Sowing \t')).toBe('direct sowing');
  });

  it('is idempotent', () => {
    const once = normalizeHeaderForLookup(' Seeds / Plant ');
    expect(normalizeHeaderForLookup(once)).toBe(once);
  });
});

describe('CROP_COLUMNS', () => {
  it('has no duplicate keys', () => {
    const keys = CROP_COLUMNS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('gives every column a header key', () => {
    for (const column of CROP_COLUMNS) {
      expect(column.headerKey).toBeTruthy();
    }
  });

  it('has no alias that collides with a different column', () => {
    const seen = new Map<string, string>();
    for (const column of CROP_COLUMNS) {
      for (const alias of [column.headerKey, ...column.aliases]) {
        const normalized = normalizeHeaderForLookup(alias);
        const owner = seen.get(normalized);
        expect(owner === undefined || owner === column.key).toBe(true);
        seen.set(normalized, column.key);
      }
    }
  });
});

describe('buildHeaderToKeyMap', () => {
  it('maps every column header key to its column', () => {
    const map = buildHeaderToKeyMap();

    for (const column of CROP_COLUMNS) {
      expect(map.get(normalizeHeaderForLookup(column.headerKey))).toBe(column.key);
    }
  });

  it('maps every alias to its column', () => {
    const map = buildHeaderToKeyMap();

    for (const column of CROP_COLUMNS) {
      for (const alias of column.aliases) {
        expect(map.get(normalizeHeaderForLookup(alias))).toBe(column.key);
      }
    }
  });

  it('matches a header however it was cased or spaced in the file', () => {
    const map = buildHeaderToKeyMap();
    const [first] = CROP_COLUMNS;

    expect(map.get(normalizeHeaderForLookup(`  ${first.headerKey.toUpperCase()}  `)))
      .toBe(first.key);
  });

  it('adds the translated headers on top of the untranslated ones', () => {
    const translated = buildHeaderToKeyMap(((key: string) => `DE ${key}`) as never);
    const [first] = CROP_COLUMNS;

    expect(translated.get(normalizeHeaderForLookup(`DE ${first.headerKey}`))).toBe(first.key);
    // The raw keys still resolve, so a file exported before a translation
    // change keeps importing.
    expect(translated.get(normalizeHeaderForLookup(first.headerKey))).toBe(first.key);
  });
});

describe('seed-catalogue column names', () => {
  it.each([
    ['Vorkultur', 'pre_cultivation_windows'],
    ['Anzuchtzeitraum', 'pre_cultivation_windows'],
    ['Start indoors', 'pre_cultivation_windows'],
    ['Semis sous abri', 'pre_cultivation_windows'],
    ['Semillero', 'pre_cultivation_windows'],
    ['Direktsaatzeitraum', 'direct_sowing_windows'],
    ['Sow outdoors', 'direct_sowing_windows'],
    ['Semis en pleine terre', 'direct_sowing_windows'],
    ['Siembra al aire libre', 'direct_sowing_windows'],
    ['Auspflanzung', 'planting_windows'],
    ['Pflanzung Freiland', 'planting_windows'],
    ['Pflanzzeitraum', 'planting_windows'],
    ['Plant out', 'planting_windows'],
    ['Repiquage', 'planting_windows'],
    ['Trasplante', 'planting_windows'],
    ['Erntezeitraum', 'harvest_duration_days'],
  ])('reads "%s" as %s', (header, key) => {
    expect(buildHeaderToKeyMap().get(normalizeHeaderForLookup(header))).toBe(key);
  });

  it('reads the new harvest window column separately from the legacy duration alias', () => {
    const map = buildHeaderToKeyMap(i18n.getFixedT('de', 'crops'));
    expect(map.get(normalizeHeaderForLookup('Erntefenster'))).toBe('harvest_windows');
    expect(map.get(normalizeHeaderForLookup('Erntezeitraum'))).toBe('harvest_duration_days');
  });
});


describe('localized canonical spreadsheet headers', () => {
  beforeAll(async () => { await loadLanguages(); });

  const LANGUAGES = SUPPORTED_LANGUAGES.map(({ code }) => code);
  const allTranslators = () => LANGUAGES.map(language => i18n.getFixedT(language, 'crops'));

  it.each(LANGUAGES)('maps every localized header without collisions and shares form labels (%s)', language => {
    const t = i18n.getFixedT(language, 'crops');
    const columns = getLocalizedCropColumns(t);
    const headers = columns.map(column => normalizeHeaderForLookup(column.header));
    expect(new Set(headers).size).toBe(columns.length);
    const map = buildHeaderToKeyMap(t);
    for (const column of columns) expect(map.get(normalizeHeaderForLookup(column.header))).toBe(column.key);
    const header = (key: string) => columns.find(column => column.key === key)?.header;
    expect(header('expected_yield')).toBe(t('form.expectedYield'));
    expect(header('propagation_duration_days')).toBe(t('germination.fields.propagation_duration_days'));
    expect(header('sowing_calculation_safety_percent')).toBe(t('form.sowingCalculationSafetyPercentLabel'));
    // Italian, Portuguese and Dutch word their per-method headers on their own.
    for (const [suffix, method] of ['de', 'en', 'fr', 'es'].includes(language)
      ? [['direct', 'DirectSowing'], ['pre_cultivation', 'PreCultivation']] : []) {
      const context = t(`form.cultivationType${method}`);
      expect(header(`seed_rate_${suffix}_value`)).toBe(`${context}: ${t('form.seedAmountLabel')}`);
      expect(header(`seed_rate_${suffix}_unit`)).toBe(`${context}: ${t('form.seedUnitLabel')}`);
      expect(header(`sowing_calculation_safety_percent_${suffix}`)).toBe(`${context}: ${t('form.sowingCalculationSafetyPercentLabel')}`);
    }
    for (const kind of ['pre_cultivation', 'direct_sowing', 'planting', 'harvest']) {
      expect(header(`${kind}_windows`)).toBe(t(`timingWindows.kinds.${kind}`));
    }
  });

  it('rejects the removed Aussaat Freiland header in every UI language', () => {
    const map = buildHeaderToKeyMap(...allTranslators());
    expect(map.has(normalizeHeaderForLookup('  AUSSAAT   FREILAND  '))).toBe(false);
    expect(map.get(normalizeHeaderForLookup('Direktsaatzeitraum'))).toBe('direct_sowing_windows');
    expect(map.get(normalizeHeaderForLookup('Direktsaatfenster'))).toBe('direct_sowing_windows');
    expect(map.get(normalizeHeaderForLookup('Direct sowing window'))).toBe('direct_sowing_windows');
  });

  it('writes the standalone window names and unambiguous duration labels (#2133)', () => {
    const header = (language: string, key: string) => getLocalizedCropColumns(i18n.getFixedT(language, 'crops'))
      .find(column => column.key === key)?.header;
    expect(['pre_cultivation_windows', 'direct_sowing_windows', 'planting_windows', 'harvest_windows']
      .map(key => header('de', key))).toEqual(['Anzuchtfenster', 'Direktsaatfenster', 'Pflanzfenster', 'Erntefenster']);
    expect(['pre_cultivation_windows', 'direct_sowing_windows', 'planting_windows', 'harvest_windows']
      .map(key => header('en', key))).toEqual(['Propagation window', 'Direct sowing window', 'Transplanting window', 'Harvest window']);
    expect(['propagation_duration_days', 'growth_duration_pre_cultivation_days', 'growth_duration_direct_sowing_days', 'harvest_duration_days']
      .map(key => header('de', key))).toEqual([
      'Anzuchtdauer (Tage)', 'Pflanzung: Wachstumsdauer (Tage)', 'Direktsaat: Wachstumsdauer (Tage)', 'Erntedauer (Tage)',
    ]);
    for (const language of LANGUAGES) {
      const t = i18n.getFixedT(language, 'crops');
      // A window header is never a duration header, and the cultivation-method labels stay distinct.
      const windowHeaders = ['pre_cultivation', 'direct_sowing', 'planting', 'harvest'].map(kind => header(language, `${kind}_windows`));
      expect(windowHeaders).not.toContain(header(language, 'harvest_duration_days'));
      expect(windowHeaders).not.toContain(t('form.cultivationTypeDirectSowing'));
      expect(windowHeaders).not.toContain(t('form.cultivationTypePreCultivation'));
    }
  });

  it.each([
    ['Anzuchtzeitraum', 'pre_cultivation_windows'],
    ['Direktsaatzeitraum', 'direct_sowing_windows'],
    ['Pflanzzeitraum', 'planting_windows'],
    ['Fenêtre de récolte', 'harvest_windows'],
    ['Finestra di raccolta', 'harvest_windows'],
    ['Wachstumszeit (Tage)', 'growth_duration_days'],
    ['Wachstumsdauer (Tage)', 'growth_duration_days'],
    ['Growth duration (days)', 'growth_duration_days'],
    ['Erntezeit (Tage)', 'harvest_duration_days'],
    ['Erntezeitraum', 'harvest_duration_days'],
  ])('still reads the prior header "%s" as %s', (header, key) => {
    expect(buildHeaderToKeyMap(...allTranslators()).get(normalizeHeaderForLookup(header))).toBe(key);
  });

  it('gives every localized header and alias of every language exactly one column', () => {
    const owners = new Map<string, Set<string>>();
    const claim = (label: string, key: string) => {
      const normalized = normalizeHeaderForLookup(label);
      owners.set(normalized, (owners.get(normalized) ?? new Set()).add(key));
    };
    for (const t of allTranslators()) {
      for (const column of getLocalizedCropColumns(t)) claim(column.header, column.key);
    }
    for (const column of CROP_COLUMNS) {
      for (const alias of column.aliases) claim(alias, column.key);
    }
    const collisions = [...owners].filter(([, keys]) => keys.size > 1).map(([label, keys]) => `${label}: ${[...keys].join(', ')}`);
    expect(collisions).toEqual([]);
  });
});

describe('former crop file headings (#3363)', () => {
  it('stay readable in the sheets of the current exchange format', () => {
    const table = keyedTable(
      { name: 'crops', rows: [['Abstand in der Reihe (cm)', 'Distance within row (cm)']] },
      GROWING_METHOD_COLUMNS.filter((column) => column.key === 'distance_within_row_cm'),
      [(key: string) => key],
    );

    expect(table.keys).toEqual(['distance_within_row_cm', 'distance_within_row_cm']);
  });
});
