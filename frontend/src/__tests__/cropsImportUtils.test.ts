import i18n from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { formatHistoryChangeValue } from '../pages/cropsHistoryUtils';
import {
  analyzeCropImportJson,
  partitionImportEntries,
  formatImportRowRanges,
  formatImportDiffChange,
  formatImportFailure,
  importErrorCodeKey,
} from '../pages/cropsImportUtils';
import {
  buildCompanionPreviewErrors, buildSupplierNamesPreviewErrors, buildTimingWindowPreviewWarnings,
  type ImportPreviewResult,
} from '../pages/cropsPageUtils';
import {
  buildImportPreviewMessages, groupImportPreview, hasActionableImportRows, isImportPreviewCurrent,
} from '../pages/cropImportPreview';
import { testMeasurements } from './helpers/measurements';

const t = (key: string): string => key;

it('localizes legacy companion limits separately from note validation', () => {
  const translate = i18n.getFixedT('de', 'crops');
  const row = {
    index: 0, status: 'create' as const, import_data: { name: 'Mint' },
    error: 'Import limit', error_code: 'legacy_companion_import_limit',
  };
  expect(buildCompanionPreviewErrors([row], () => 7, translate)).toEqual([
    translate('companions.import.legacyLimitRow', { row: 7 }),
  ]);
  expect(formatImportFailure(row, translate)).toBe(translate('companions.import.legacyLimit'));
  expect(buildCompanionPreviewErrors([
    { ...row, error_code: 'companion_notes_invalid' },
  ], () => 7, translate)).toEqual([translate('companions.import.invalidRow', { row: 7 })]);
});

it.each([
  ['invalid_supplier_offers', 'import.errors.supplierOffersInvalid'],
  ['supplier_offer_currency_conflict', 'import.errors.supplierOfferCurrencyConflict'],
  ['selected_supplier_without_offer', 'import.errors.selectedSupplierWithoutOffer'],
  ['invalid_supplier_names', 'import.errors.supplierNamesInvalid'],
])('localizes the supplier import error %s in the preview and the result', (code, key) => {
  const translate = i18n.getFixedT('de', 'crops');
  const row = { index: 0, status: 'create' as const, import_data: { name: 'Karotte' }, error: 'raw', error_code: code };
  expect(buildSupplierNamesPreviewErrors([row], () => 4, translate)).toEqual([
    `${translate('import.invalidEntry')} 4. ${translate(key)}`,
  ]);
  expect(formatImportFailure(row, translate)).toBe(translate(key));
});

it('localizes a row that names one growing method twice (#2912)', () => {
  const translate = i18n.getFixedT('de', 'crops');
  const row = {
    index: 0, status: 'update_candidate' as const, import_data: { name: 'Zwiebel' },
    error: 'raw', error_code: 'growing_method_name_duplicate',
  };
  expect(formatImportFailure(row, translate)).toBe(translate('growingMethods.errors.nameDuplicate'));
  expect(importErrorCodeKey('growing_method_name_duplicate')).toBe('growingMethods.errors.nameDuplicate');
});

it('makes a plant-health import diff reviewable and distinguishes a clear from inheritance', () => {
  const translate = i18n.getFixedT('de', 'crops');
  const identity = '00000000-0000-0000-0000-000000000001';
  expect(formatImportDiffChange({ field: 'plant_health', current: null, new: { entries: [
    { name: 'Private, with; delimiters' }, { name: 'Official snapshot', catalogue_identity: identity },
  ] } }, translate, 'de')).toBe(`Schädlinge und Krankheiten: ${translate('plantHealth.unspecified')} → Private, with; delimiters · Privater Name; Official snapshot · Katalogeintrag (${identity})`);
  expect(formatImportDiffChange({ field: 'plant_health', current: { entries: [] }, new: null }, translate, 'de'))
    .toBe(`Schädlinge und Krankheiten: ${translate('plantHealth.emptySelection')} → ${translate('plantHealth.unspecified')}`);
});

it.each(SUPPORTED_LANGUAGES)('uses the crop detail labels in import diffs and history in $code', ({ code }) => {
  const translate = i18n.getFixedT(code, 'crops');
  const empty = translate('history.emptyValue');
  for (const [field, raw, labelKey, valueKey] of [
    ['water_requirement', 'high', 'siteHealth.fields.water_requirement', 'siteHealth.values.water_requirement.high'],
    ['life_cycle', 'annual', 'siteHealth.fields.life_cycle', 'siteHealth.values.life_cycle.annual'],
    ['life_cycle', 'biennial', 'siteHealth.fields.life_cycle', 'siteHealth.values.life_cycle.biennial'],
    ['winter_hardiness', 'not_hardy', 'siteHealth.fields.winter_hardiness', 'siteHealth.values.winter_hardiness.not_hardy'],
    ['default_harvest_unit', 'piece', 'form.defaultHarvestUnit', 'form.harvestUnits.piece'],
  ]) {
    const label = translate(valueKey);
    expect(formatHistoryChangeValue(raw, field, translate, testMeasurements())).toBe(label);
    expect(formatHistoryChangeValue(null, field, translate, testMeasurements())).toBe(empty);
    expect(formatImportDiffChange({ field, current: '', new: raw }, translate, code))
      .toBe(`${translate(labelKey)}: ${empty} → ${label}`);
  }
});

it('shows image operations and the names of changed crop references without database IDs', () => {
  const translate = i18n.getFixedT('de', 'crops');
  const line = (field: string, current: unknown, next: unknown) =>
    formatImportDiffChange({ field, current, new: next }, translate, 'de');
  expect(line('image_file_id', false, true)).toBe('Bild hinzufügen');
  expect(line('image_file_id', true, true)).toBe('Bild ersetzen');
  expect(line('image_file_id', true, false)).toBe('Bild entfernen');
  expect(line('supplier_id', 'Hof A', 'Hof B')).toBe('Lieferant: Hof A → Hof B');
  expect(line('crop_species', 'Möhre', 'Pastinake')).toBe('Kulturart: Möhre → Pastinake');
});

it('retains original JSON positions through non-record and invalid-name filtering', () => {
  const result = analyzeCropImportJson('[null, {"name":"A"}, [], {}, {"name":"B"}]', t);
  expect(result).toMatchObject({ status: 'ready', rowNumbers: [2, 5],
    invalidEntries: ['import.invalidEntry 1', 'import.invalidEntry 3', 'import.invalidEntry 4'] });
});

it('formats confirmed source rows as compact ordered ranges', () => {
  expect(formatImportRowRanges([7, 2, 4, 3, 7, 10], 'en')).toBe('2–4, 7, 10');
  expect(formatImportRowRanges([], 'fr')).toBe('');
});

describe('partitionImportEntries', () => {
  it('keeps entries that carry a name', () => {
    const { validEntries, invalidEntries } = partitionImportEntries(
      [{ name: 'Tomate' }, { name: 'Karotte' }], t,
    );

    expect(validEntries).toHaveLength(2);
    expect(invalidEntries).toEqual([]);
  });

  it('rejects an entry whose name is missing, blank or not a string', () => {
    const { validEntries, invalidEntries } = partitionImportEntries(
      [{ name: 'Tomate' }, {}, { name: '   ' }, { name: 42 }, { name: null }], t,
    );

    expect(validEntries).toEqual([{ name: 'Tomate' }]);
    expect(invalidEntries).toHaveLength(4);
  });

  it('numbers the rejected entries by their position in the file, from 1', () => {
    const { invalidEntries } = partitionImportEntries([{ name: 'Tomate' }, {}, {}], t);

    // Position, not index — the user is looking at a file, not an array.
    expect(invalidEntries).toEqual(['import.invalidEntry 2', 'import.invalidEntry 3']);
  });

  it('keeps the original order of the valid entries', () => {
    const { validEntries } = partitionImportEntries(
      [{ name: 'Zucchini' }, {}, { name: 'Aubergine' }], t,
    );

    expect(validEntries.map((entry) => entry.name)).toEqual(['Zucchini', 'Aubergine']);
  });

  it('returns two empty lists for an empty input', () => {
    expect(partitionImportEntries([], t)).toEqual({ validEntries: [], invalidEntries: [], rowNumbers: [], invalidRowNumbers: [] });
  });
});

describe('analyzeCropImportJson', () => {
  it('reports a ready import for a well-formed array', () => {
    const result = analyzeCropImportJson('[{"name": "Tomate"}]', t);

    expect(result.status).toBe('ready');
    expect(result.originalCount).toBe(1);
    expect(result.invalidEntries).toEqual([]);
  });

  it('accepts both export envelopes as well as a bare array', () => {
    const many = analyzeCropImportJson('{"type": "crops", "crops": [{"name": "Tomate"}]}', t);
    const single = analyzeCropImportJson('{"type": "crop", "crop": {"name": "Tomate"}}', t);

    expect(many.status).toBe('ready');
    expect(many.originalCount).toBe(1);
    expect(single.status).toBe('ready');
    expect(single.originalCount).toBe(1);
  });

  it('reports a parse error for JSON that is valid but not a crop export', () => {
    // Worth pinning as-is: `extractImportItems` throws for an unrecognised
    // shape, so this lands in the catch and reports `parse` — the dedicated
    // `notArray` key is reached only by an envelope that parsed to zero items.
    const result = analyzeCropImportJson('{"foo": "bar"}', t);

    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.errorKey).toBe('import.errors.parse');
  });

  it('reports a ready import that also lists the entries it had to skip', () => {
    const result = analyzeCropImportJson('[{"name": "Tomate"}, {}]', t);

    expect(result.status).toBe('ready');
    expect(result.originalCount).toBe(2);
    expect(result.invalidEntries).toHaveLength(1);
    if (result.status === 'ready') {
      expect(result.validEntries).toHaveLength(1);
    }
  });

  it('retains explicit values and a selection clear in JSON, and rejects a populated nameless entry', () => {
    const entry = { name: 'Tomate', row_spacing_cm: 0, germination_cold: false, selected_supplier_name: null };
    const result = analyzeCropImportJson(JSON.stringify({ type: 'crops', crops: [entry, { row_spacing_cm: 0 }] }), t);

    expect(result).toEqual({
      status: 'ready', originalCount: 2, validEntries: [entry], rowNumbers: [1], invalidEntries: ['import.invalidEntry 2'],
    });
  });

  it('distinguishes "nothing to import" from "nothing usable"', () => {
    // The two produce different messages, because the fix is different: one
    // is the wrong file, the other is a file missing crop names.
    const empty = analyzeCropImportJson('[]', t);
    const unusable = analyzeCropImportJson('[{}, {}]', t);

    expect(empty.status).toBe('error');
    expect(unusable.status).toBe('error');
    if (empty.status === 'error') expect(empty.errorKey).toBe('import.errors.notArray');
    if (unusable.status === 'error') expect(unusable.errorKey).toBe('import.errors.noValidEntries');
  });

  it('still lists the rejected entries when none of them were usable', () => {
    const result = analyzeCropImportJson('[{}, {}]', t);

    expect(result.invalidEntries).toHaveLength(2);
    expect(result.originalCount).toBe(2);
  });

  it('reports a parse error for text that is not JSON at all', () => {
    const result = analyzeCropImportJson('das ist kein json', t);

    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.errorKey).toBe('import.errors.parse');
    expect(result.originalCount).toBe(0);
    expect(result.invalidEntries).toEqual([]);
  });

  it('recovers from a trailing comma, which hand-edited exports often carry', () => {
    const result = analyzeCropImportJson('[{"name": "Tomate"},]', t);

    expect(result.status).toBe('ready');
    expect(result.originalCount).toBe(1);
  });

  it('reports a parse error rather than throwing for an empty file', () => {
    const result = analyzeCropImportJson('', t);

    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.errorKey).toBe('import.errors.parse');
  });

  it('counts every item in the file, not only the ones it could use', () => {
    const result = analyzeCropImportJson('[{"name": "A"}, {}, {"name": "B"}, {}]', t);

    expect(result.originalCount).toBe(4);
    if (result.status === 'ready') expect(result.validEntries).toHaveLength(2);
  });
});

describe('buildTimingWindowPreviewWarnings', () => {
  const tCrops = i18n.getFixedT('de', 'crops') as unknown as (key: string, options?: Record<string, unknown>) => string;

  it('names row, column and reason for every dropped cell', () => {
    const lines = buildTimingWindowPreviewWarnings([
      {
        index: 0,
        status: 'create',
        import_data: { name: 'Salat' },
        timing_window_issues: [
          { field: 'planting_windows', value: 'Frühjahr', code: 'timing_window_not_recognized' },
          { field: 'harvest_windows', value: 'Juli/September', code: 'timing_window_ambiguous_slash' },
          { field: 'direct_sowing_windows', value: 'KW 53', code: 'timing_window_invalid_week' },
          { field: 'germination_days', value: 'fk', code: 'range_not_recognized' },
        ],
      },
    ], (index) => index + 2, tCrops);
    expect(lines).toEqual([
      'Zeile 2, Pflanzfenster: „Frühjahr“ ist keine Zeitangabe. Möglich sind zum Beispiel „Anfang März bis Ende April“, „KW 10 bis 14“ oder „03a-04c“. Mehrere Zeiträume mit „;“ trennen, zum Beispiel „März; Oktober“. Der Wert wird nicht übernommen.',
      'Zeile 2, Erntefenster: „Juli/September“ ist mehrdeutig. Für einen Zeitraum „März bis April“ schreiben, für zwei Zeiträume „März; April“. Der Wert wird nicht übernommen.',
      'Zeile 2, Direktsaatfenster, „KW 53“: Kalenderwochen von 1 bis 52 angeben. Der Wert wird nicht übernommen.',
      'Zeile 2, Keimdauer (Tage), „fk“: Bitte eine Zahl oder einen Bereich wie „18–25“ angeben. Der Wert wird nicht übernommen.',
    ]);
  });

  it('names the growing method of a rejected method window cell (#2912)', () => {
    const [line] = buildTimingWindowPreviewWarnings([{
      index: 0, status: 'update_candidate', import_data: { name: 'Zwiebel' },
      timing_window_issues: [{
        field: 'growing_methods.1.direct_sowing_windows', method: 'Saatzwiebel', value: 'KW 53', code: 'timing_window_invalid_week',
      }],
    }], (index) => index + 2, tCrops);
    expect(line).toBe(`Zeile 2, ${tCrops('import.growingMethodColumn', { method: 'Saatzwiebel', column: 'Direktsaatfenster' })}, „KW 53“: Kalenderwochen von 1 bis 52 angeben. Der Wert wird nicht übernommen.`);
    expect(line).toContain('Saatzwiebel');
  });
});

describe('preview partition (#2109)', () => {
  const tCrops = i18n.getFixedT('de', 'crops') as unknown as (key: string, options?: Record<string, unknown>) => string;
  const row = (index: number, extra: Partial<ImportPreviewResult>): ImportPreviewResult => ({
    index, status: 'create', import_data: { name: `Crop ${index}` }, ...extra,
  });
  const results: ImportPreviewResult[] = [
    row(0, {}),
    row(1, { status: 'update_candidate', matched_crop_id: 1, diff: [{ field: 'notes', current: 'a', new: 'b' }] }),
    row(2, { status: 'update_candidate', matched_crop_id: 2, diff: [],
      companions: { count: 1, unresolved: ['Blühstreifen'] } }),
    row(3, { status: 'update_candidate', matched_crop_id: 3,
      timing_window_issues: [{ field: 'planting_windows', value: 'KW 53', code: 'timing_window_invalid_week' }] }),
    row(4, { status: 'duplicate', duplicate_of_index: 0 }),
    row(5, { error: 'Invalid', error_code: 'invalid_supplier_names' }),
    row(6, { error: 'Invalid', error_code: 'invalid_color' }),
    row(7, { error: 'Invalid' }),
  ];

  it('groups new, changed, unchanged, duplicate and rejected rows', () => {
    const groups = groupImportPreview(results);
    expect(Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, rows.map(item => item.index)])))
      .toEqual({ created: [0], changed: [1], unchanged: [2, 3], duplicates: [4], rejected: [5, 6, 7] });
    expect(hasActionableImportRows(results)).toBe(true);
    expect(hasActionableImportRows([results[2], results[3], results[4], results[5]])).toBe(false);
  });

  it('keeps warnings out of the invalid entries and lists every rejected row once', () => {
    const messages = buildImportPreviewMessages(results, index => index + 2, tCrops, {
      invalidEntries: ['2 Zeilen ohne gültigen Namen wurden übersprungen.'],
      warnings: ['Nicht erkannte Spalten werden ignoriert: Farbe'],
    });
    expect(messages.warnings).toEqual([
      'Nicht erkannte Spalten werden ignoriert: Farbe',
      '1 Nachbar passt zu keiner Kultur und keiner Pflanzenfamilie und wird als Text übernommen: Blühstreifen',
      'Zeile 5, Pflanzfenster, „KW 53“: Kalenderwochen von 1 bis 52 angeben. Der Wert wird nicht übernommen.',
    ]);
    expect(messages.invalidEntries).toEqual([
      '2 Zeilen ohne gültigen Namen wurden übersprungen.',
      `Ungültiger Eintrag 7. ${tCrops('import.errors.supplierNamesInvalid')}`,
      `Ungültiger Eintrag 8. ${tCrops('form.displayColorError')}`,
      'Ungültiger Eintrag 9',
    ]);
  });

  it('calls a file current only when every valid row matches and nothing was rejected', () => {
    const unchanged = [results[2], results[3]];
    expect(isImportPreviewCurrent(groupImportPreview(unchanged), [])).toBe(true);
    expect(isImportPreviewCurrent(groupImportPreview(unchanged), ['1 Zeile ohne gültigen Namen wurde übersprungen.']))
      .toBe(false);
    for (const extra of [results[0], results[1], results[4], results[7]]) {
      expect(isImportPreviewCurrent(groupImportPreview([...unchanged, extra]), [])).toBe(false);
    }
    expect(isImportPreviewCurrent(groupImportPreview([]), [])).toBe(false);
  });

  it('warns about a neighbour stored with the other kind and never calls that row current', () => {
    const conflicting: ImportPreviewResult = {
      ...results[2], companions: { count: 1, unresolved: [], conflicts: ['Kartoffel'] },
    };
    const groups = groupImportPreview([conflicting, results[3]]);
    // The import keeps the stored kind, so the row is unchanged, but it is no match.
    expect(groups.unchanged.map(item => item.index)).toEqual([2, 3]);
    expect(isImportPreviewCurrent(groups, [])).toBe(false);
    expect(buildImportPreviewMessages([conflicting], index => index + 2, tCrops).warnings).toEqual([
      '1 Nachbar ist bereits mit der anderen Art erfasst und bleibt unverändert.',
    ]);
  });

  it('names the successor a merged or replaced crop species name is created with, without rejecting the row (#2762)', () => {
    const renamed: ImportPreviewResult = {
      index: 2, status: 'create', import_data: { name: 'Salat' },
      species_successor: { retired_species_id: 4, crop_species_id: 9, display_name: 'Gartensalat' },
    };
    const messages = buildImportPreviewMessages([renamed], index => index + 2, tCrops);
    expect(messages.warnings).toEqual([
      'Zeile 4: „Salat“ ist eine zusammengeführte oder ersetzte Kulturart. '
      + 'Die Kultur wird mit der Kulturart „Gartensalat“ angelegt.',
    ]);
    expect(messages.invalidEntries).toEqual([]);
    expect(groupImportPreview([renamed]).created).toEqual([renamed]);
  });

  it('keeps a row with additional writable fields actionable without an exact diff', () => {
    const row = { ...results[2], diff: [], has_uncompared_fields: true };
    const groups = groupImportPreview([row]);
    expect(groups.changed).toEqual([row]);
    expect(groups.unchanged).toEqual([]);
    expect(hasActionableImportRows([row])).toBe(true);
    expect(isImportPreviewCurrent(groups, [])).toBe(false);
  });

  it('describes the neighbours an update adds or re-notes', () => {
    const tDe = i18n.getFixedT('de', 'crops');
    expect(formatImportDiffChange({
      field: 'good_companions', action: 'add', neighbour: 'Basilikum', current: null, new: 'Basilikum',
    }, tDe, 'de')).toBe('Gute Nachbarn: Basilikum wird ergänzt');
    expect(formatImportDiffChange({
      field: 'bad_companions', action: 'update', neighbour: 'Kartoffel', language: 'de', current: '', new: 'Krautfäule',
    }, tDe, 'de')).toBe('Schlechte Nachbarn, Kartoffel, Notiz: Nicht gesetzt → Krautfäule');
  });

  it('names the note language an update changes when it is not the UI language', () => {
    const french = {
      field: 'bad_companions', action: 'update' as const, neighbour: 'Kartoffel', language: 'fr',
      current: 'Ancienne', new: 'Nouvelle',
    };
    expect(formatImportDiffChange(french, i18n.getFixedT('de', 'crops'), 'de'))
      .toBe('Schlechte Nachbarn, Kartoffel, Notiz (Französisch): Ancienne → Nouvelle');
    expect(formatImportDiffChange(french, i18n.getFixedT('en', 'crops'), 'en'))
      .toBe('Bad neighbors, Kartoffel, note (French): Ancienne → Nouvelle');
    expect(formatImportDiffChange(french, i18n.getFixedT('fr', 'crops'), 'fr'))
      .toBe('Mauvais voisins, Kartoffel, note : Ancienne → Nouvelle');
  });
});
