import { describe, expect, it } from 'vitest';
import i18n, { loadLanguages } from '../i18n/config';
import { writeTabularFile } from '../export/tabularFile';
import {
  buildGrowingAreaExportJson,
  buildGrowingAreaExportSheet,
  buildGrowingAreaTemplateFile,
  GROWING_AREA_EXPORT_FORMATS,
  parseGrowingAreaImportContent,
  type GrowingAreaExportRowData,
} from '../components/hierarchy/growingAreaExchange';
import { getBatchSummary, getHistoryEntryTarget } from '../pages/cropsHistoryUtils';

async function getTranslator(lang: string) {
  await loadLanguages([lang]);
  return i18n.getFixedT(lang, ['hierarchy', 'locations', 'plantingPlans', 'crops', 'common']);
}

function buildRichExportRows(): GrowingAreaExportRowData[] {
  const loc1 = {
    id: 11,
    name: 'Nordhof · Süd',
    length_m: 120.5,
    width_m: 80.25,
    area_sqm: 9670.13,
    light_condition: 'sunny' as const,
    soil_moisture: 'normal' as const,
    irrigation: null,
    soil_type: 'loam' as const,
    exposure: 'south' as const,
    address: 'Gartenweg 7\n80331 München',
    description: 'Hauptfläche mit Hecke',
    latitude: 48.137,
    longitude: 11.576,
    soil_description: 'Tiefgründig, humos',
    wind_exposure: 'Westwind',
    water_supply: 'Brunnen',
    notes: '- Erste Zeile; mit, Komma & "Zitat"\n=Zweite Zeile',
    boundary_x: 15,
    boundary_y: 25,
  };
  const loc2 = {
    id: 12,
    name: 'Außenfläche Ost',
    length_m: null,
    width_m: null,
    area_sqm: null,
    light_condition: null,
    soil_moisture: null,
    irrigation: 'unavailable' as const,
    soil_type: null,
    exposure: null,
    address: '',
    description: '',
    soil_description: '',
    wind_exposure: '',
    water_supply: '',
    notes: '',
    boundary_x: null,
    boundary_y: null,
  };
  const fieldA = {
    id: 21,
    location: 11,
    name: 'Schlag A',
    length_m: 40.5,
    width_m: 15.2,
    area_sqm: 615.6,
    cultivation_environment: 'polytunnel' as const,
    light_condition: null,
    soil_moisture: null,
    irrigation: 'available' as const,
    soil_type: null,
    soil_description: 'Humusreich',
    wind_exposure: '',
    water_supply: 'Tropfschlauch',
    notes: 'Folientunnel Ost',
  };
  const fieldB = {
    id: 22,
    location: 11,
    name: 'Schlag B',
    length_m: null,
    width_m: null,
    area_sqm: 120.5,
    cultivation_environment: 'open_field' as const,
    light_condition: null,
    soil_moisture: null,
    irrigation: null,
    soil_type: 'sand' as const,
    soil_description: '',
    wind_exposure: '',
    water_supply: '',
    notes: '',
  };
  const bedA1 = {
    id: 31,
    field: 21,
    name: 'Beet 1',
    length_m: 12.5,
    width_m: 1.2,
    area_sqm: 15.0,
    light_condition: null,
    soil_moisture: 'moist' as const,
    irrigation: null,
    soil_type: null,
    soil_description: '',
    wind_exposure: '',
    water_supply: '',
    notes: 'Notiz A1\nZeile 2',
  };
  const bedB1 = {
    id: 32,
    field: 22,
    name: 'Beet 1',
    length_m: null,
    width_m: null,
    area_sqm: undefined,
    light_condition: 'partial_shade' as const,
    soil_moisture: null,
    irrigation: 'unavailable' as const,
    soil_type: null,
    soil_description: '',
    wind_exposure: '',
    water_supply: '',
    notes: '',
  };

  return [
    {
      kind: 'location',
      location: loc1,
      locationName: loc1.name,
      areaSqm: loc1.area_sqm,
      lengthM: loc1.length_m,
      widthM: loc1.width_m,
      notes: loc1.notes,
      locationBoundary: { x: 15, y: 25 },
    },
    {
      kind: 'field',
      location: loc1,
      field: fieldA,
      locationName: loc1.name,
      fieldName: fieldA.name,
      areaSqm: fieldA.area_sqm,
      lengthM: fieldA.length_m,
      widthM: fieldA.width_m,
      parcelRotationGroup: 'Rotation 1 · 1/2',
      notes: fieldA.notes,
      fieldLayout: { field: 21, location: 11, x: 30, y: 45 },
    },
    {
      kind: 'bed',
      location: loc1,
      field: fieldA,
      bed: bedA1,
      locationName: loc1.name,
      fieldName: fieldA.name,
      bedName: bedA1.name,
      areaSqm: bedA1.area_sqm,
      lengthM: bedA1.length_m,
      widthM: bedA1.width_m,
      notes: bedA1.notes,
      bedLayout: { bed: 31, location: 11, x: 12.5, y: 24, runs_across_parcel: true },
    },
    {
      // Derived read-only planting-plan row: exported with effective light, ignored on area import.
      kind: 'plantingPlan',
      location: loc1,
      field: fieldA,
      bed: bedA1,
      locationName: loc1.name,
      fieldName: fieldA.name,
      bedName: bedA1.name,
      cropName: 'Tomate (Harzfeuer)',
      areaSqm: 7.5,
      plannedPlantCount: 24,
      effectiveConditions: {
        light_condition: { value: 'sunny', source: 'location', source_id: 11, source_name: loc1.name },
        soil_moisture: { value: 'moist', source: 'bed', source_id: 31, source_name: bedA1.name },
        irrigation: { value: 'available', source: 'field', source_id: 21, source_name: fieldA.name },
        soil_type: { value: 'loam', source: 'location', source_id: 11, source_name: loc1.name },
      },
    },
    {
      kind: 'field',
      location: loc1,
      field: fieldB,
      locationName: loc1.name,
      fieldName: fieldB.name,
      areaSqm: fieldB.area_sqm,
      lengthM: fieldB.length_m,
      widthM: fieldB.width_m,
      notes: fieldB.notes,
    },
    {
      kind: 'bed',
      location: loc1,
      field: fieldB,
      bed: bedB1,
      locationName: loc1.name,
      fieldName: fieldB.name,
      bedName: bedB1.name,
      areaSqm: null,
      lengthM: null,
      widthM: null,
      notes: '',
    },
    {
      kind: 'location',
      location: loc2,
      locationName: loc2.name,
      areaSqm: null,
      lengthM: null,
      widthM: null,
      notes: '',
      locationBoundary: null,
    },
  ];
}

describe('growingAreaExchange', () => {
  it.each(GROWING_AREA_EXPORT_FORMATS)('generates and parses a valid %s template', async format => {
    const t = await getTranslator('de');
    const { content, filename } = buildGrowingAreaTemplateFile(t, format);
    expect(filename.endsWith(`.${format}`)).toBe(true);
    const raw = content instanceof Uint8Array ? content.slice().buffer : content;
    const parsed = await parseGrowingAreaImportContent(raw, format);

    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.areas).toHaveLength(6);
    expect(parsed.areas.filter(a => a.type === 'location')).toHaveLength(1);
    expect(parsed.areas.filter(a => a.type === 'field')).toHaveLength(2);
    expect(parsed.areas.filter(a => a.type === 'bed')).toHaveLength(3);
    // Inherited condition on field-1 stays null (not flattened from loc-1).
    const field1 = parsed.areas.find(a => a.id === 'field-1');
    expect(field1?.light_condition).toBeNull();
    // Fractional dimensions preserved.
    const bed1 = parsed.areas.find(a => a.id === 'bed-1');
    expect(bed1?.length_m).toBe(12.5);
    expect(bed1?.width_m).toBe(1.2);
    // Missing optional dimensions preserved as null.
    const bed2 = parsed.areas.find(a => a.id === 'bed-2');
    expect(bed2?.length_m).toBeNull();
    expect(bed2?.width_m).toBeNull();
  });

  it.each(GROWING_AREA_EXPORT_FORMATS)('roundtrips rich growing-area export in %s preserving own vs inherited conditions and layouts', async format => {
    const tDe = await getTranslator('de');
    const rows = buildRichExportRows();

    let payload: ArrayBuffer | string;
    if (format === 'json') {
      const doc = buildGrowingAreaExportJson(rows, { sourceProjectId: 77, season: null });
      payload = JSON.stringify(doc);
    } else {
      const sheet = buildGrowingAreaExportSheet(tDe, 'Anbauflächen', rows);
      const written = writeTabularFile([sheet], format);
      payload = written instanceof Uint8Array ? written.slice().buffer : written;
    }

    const parsed = await parseGrowingAreaImportContent(payload, format);
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.areas).toHaveLength(6);
    if (format !== 'json') {
      expect(parsed.skippedReadOnlyRows).toBe(1);
    } else {
      expect(parsed.sourceProjectId).toBe(77);
    }

    const loc1 = parsed.areas.find(a => a.type === 'location' && a.name === 'Nordhof · Süd');
    expect(loc1?.length_m).toBe(120.5);
    expect(loc1?.width_m).toBe(80.25);
    expect(loc1?.light_condition).toBe('sunny');
    expect(loc1?.exposure).toBe('south');
    expect(loc1?.address).toBe('Gartenweg 7\n80331 München');
    expect(loc1?.notes).toBe('- Erste Zeile; mit, Komma & "Zitat"\n=Zweite Zeile');
    expect(loc1?.layout).toEqual({ x: 15, y: 25 });

    const fieldA = parsed.areas.find(a => a.type === 'field' && a.name === 'Schlag A');
    expect(fieldA?.parent_id).toBe('11');
    expect(fieldA?.cultivation_environment).toBe('polytunnel');
    // Crucial: inherited light/soil_type remain null on fieldA (never flattened from loc1!).
    expect(fieldA?.light_condition).toBeNull();
    expect(fieldA?.soil_type).toBeNull();
    expect(fieldA?.irrigation).toBe('available');
    expect(fieldA?.layout).toEqual({ x: 30, y: 45 });

    const fieldB = parsed.areas.find(a => a.type === 'field' && a.name === 'Schlag B');
    expect(fieldB?.length_m).toBeNull();
    expect(fieldB?.width_m).toBeNull();
    expect(fieldB?.area_sqm).toBe(120.5);
    expect(fieldB?.layout).toBeNull();

    const bedsNamed1 = parsed.areas.filter(a => a.type === 'bed' && a.name === 'Beet 1');
    expect(bedsNamed1).toHaveLength(2);
    const bedA1 = bedsNamed1.find(b => b.field === 'Schlag A');
    const bedB1 = bedsNamed1.find(b => b.field === 'Schlag B');
    expect(bedA1?.light_condition).toBeNull();
    expect(bedA1?.soil_moisture).toBe('moist');
    expect(bedA1?.notes).toBe('Notiz A1\nZeile 2');
    expect(bedA1?.layout).toEqual({ x: 12.5, y: 24, runs_across_parcel: true });
    expect(bedB1?.length_m).toBeNull();
    expect(bedB1?.width_m).toBeNull();
    expect(bedB1?.light_condition).toBe('partial_shade');
    expect(bedB1?.irrigation).toBe('unavailable');
    expect(bedB1?.layout).toBeNull();
  });

  it('rejects non-growing-area JSON and invalid CSV/formula inputs with actionable errors', async () => {
    const cropJson = JSON.stringify({ type: 'crop', crop: { name: 'Tomate' } });
    const badJson = await parseGrowingAreaImportContent(cropJson, 'json');
    expect(badJson.parseErrors[0]?.code).toBe('unsupported_json_format');

    const badCols = await parseGrowingAreaImportContent('Foo,Bar\n1,2\n', 'csv');
    expect(badCols.parseErrors[0]?.code).toBe('missing_area_columns');

    const badNumber = await parseGrowingAreaImportContent(
      'Location,Length (m)\nNorth Farm,not-a-number\n',
      'csv',
    );
    expect(badNumber.parseErrors[0]?.code).toBe('invalid_number');
    expect(badNumber.parseErrors[0]?.row).toBe(2);
  });

  it('formats growing-area import history entries and highlight links', async () => {
    const tCrops = (await getTranslator('en')) as unknown as Parameters<typeof getBatchSummary>[1];
    const summary = getBatchSummary({
      history_id: 1,
      history_date: '2026-12-10T10:00:00Z',
      history_type: 'batch',
      summary: 'crop_import #1',
      is_batch: true,
      batch_id: 1,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'growing_area_import', created_count: 6, updated_count: 0 },
    }, tCrops);
    expect(summary).toContain('6');

    const undone = getBatchSummary({
      history_id: 2,
      history_date: '2026-12-10T10:05:00Z',
      history_type: 'batch',
      summary: 'batch_reverted #2',
      is_batch: true,
      batch_id: 2,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'crop_import', source: 'growing_area_import' },
    }, tCrops);
    expect(undone).toContain('undone');

    expect(getHistoryEntryTarget({
      history_id: 3, history_date: '2026-12-10T10:00:00Z', history_type: 'project_snapshot',
      summary: 'bed created #42', object_type: 'bed', object_id: 42,
    })).toBe('/app/fields-beds?highlight=bed:42');
  });
});
