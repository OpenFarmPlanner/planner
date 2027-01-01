import { describe, expect, it } from 'vitest';
import { buildAllCropsExport, buildSingleCropExport, buildSingleCropFilename, slugifyFilenamePart, toPortableCrop } from '../crops/exportUtils';
import i18n from '../i18n';

const de = i18n.getFixedT('de') as unknown as (key: string) => string;
import type { Crop, CropTimingWindow } from '../api/types';
import { buildCompanionItemsByCrop } from '../crops/companions';
import { parseCropImportJson, UnsupportedCropExportVersionError } from '../crops/importUtils';

describe('crop export mapping', () => {
  const crop: Crop = {
    id: 42,
    name: 'Tomate',
    variety: 'Roma',
    supplier: {
      id: 7,
      name: 'Bingenheimer',
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2024-01-02T00:00:00Z',
    },
    selected_seed_demand_supplier: 7,
    growth_duration_pre_cultivation_days: 80,
    harvest_duration_days: 30,
    created_at: '2024-01-10T00:00:00Z',
    updated_at: '2024-02-10T00:00:00Z',
    notes: 'Freiland',
  };

  it.each([null, { entries: [] }, { entries: [
    { name: 'Name; with, delimiters' },
    { name: 'Official snapshot', catalogue_identity: '00000000-0000-4000-8000-000000000001' },
  ] }])('round-trips explicit health inheritance, clearing and stable identities through JSON (%j)', (plant_health) => {
    const exported = buildSingleCropExport({ ...crop, plant_health });
    const imported = parseCropImportJson(JSON.stringify(exported));
    expect(imported.entries[0].plant_health).toEqual(plant_health);
    expect(parseCropImportJson(JSON.stringify(buildSingleCropExport(crop))).entries[0]).not.toHaveProperty('plant_health');
  });

  it('removes ids and timestamps from portable crop data', () => {
    const portable = toPortableCrop(crop) as Record<string, unknown>;

    expect(portable).toMatchObject({
      name: 'Tomate',
      variety: 'Roma',
      supplierName: 'Bingenheimer',
      growth_duration_pre_cultivation_days: 80,
      harvest_duration_days: 30,
    });

    expect(portable).not.toHaveProperty('id');
    expect(portable).not.toHaveProperty('created_at');
    expect(portable).not.toHaveProperty('updated_at');
    expect(portable).not.toHaveProperty('supplier');
  });

  it('round-trips an annual harvest reference separately from harvest duration', () => {
    const window: CropTimingWindow = {
      kind: 'harvest', unit: 'iso_week', start_week: 50, end_week: 2,
      start_month: null, start_decade: null, end_month: null, end_decade: null,
    };
    const exported = buildSingleCropExport({ ...crop, timing_windows: [window] });
    expect(parseCropImportJson(JSON.stringify(exported)).entries[0]).toMatchObject({
      harvest_duration_days: 30, timing_windows: [window],
    });
  });

  it('round-trips every offer and the explicit selection instead of names only (#2000)', () => {
    const second = 'Graines, semences; „Öko“';
    const early = { ...crop, supplier_data: [
      { supplier: crop.supplier, supplier_product_name: 'Roma 100 Korn', package_currency: 'EUR',
        packaging_sizes: [{ size_value: 100, size_unit: 'seeds' as const, price: '4.0000' }] },
      { supplier: { name: second }, supplier_name: 'Old name', seed_status: 'organic' as const },
      { supplier_name: second },
    ] };
    const late = { ...crop, variety: 'Later', supplier: null, selected_seed_demand_supplier: null,
      supplier_data: [{ supplier_name: second }] };
    const exported = buildAllCropsExport([early, late]);
    expect(exported.crops.map((portable) => [
      portable.selected_supplier_name, portable.supplier_offers.map((offer) => offer.supplier_name),
    ])).toEqual([['Bingenheimer', ['Bingenheimer', second, second]], [null, [second]]]);
    expect(exported.crops[0]).not.toHaveProperty('supplier_names');
    expect(exported.crops[0].supplier_offers[0]).toMatchObject({
      supplier_product_name: 'Roma 100 Korn', package_currency: 'EUR',
      packages: [{ size_value: 100, size_unit: 'seeds', price: '4.0000' }],
    });
    const imported = parseCropImportJson(JSON.stringify(exported)).entries;
    expect(imported[0]).toMatchObject({
      selected_supplier_name: 'Bingenheimer', supplier_offers: exported.crops[0].supplier_offers,
    });
    expect(imported[1]).toMatchObject({ selected_supplier_name: null });
    expect(imported[0]).not.toHaveProperty('supplier_data');
  });

  it('still reads #1986 files with supplier names only, and refuses newer versions', () => {
    const legacy = { schemaVersion: 1, type: 'crops', crops: [
      { name: 'Tomate', supplierName: 'Bingenheimer', supplier_names: ['Bingenheimer', 'Sativa'] },
    ] };
    const [entry] = parseCropImportJson(JSON.stringify(legacy)).entries;
    expect(entry).toMatchObject({ supplier_name: 'Bingenheimer', supplier_names: ['Bingenheimer', 'Sativa'] });
    expect(entry).not.toHaveProperty('selected_supplier_name');
    expect(() => parseCropImportJson(JSON.stringify({ ...legacy, schemaVersion: 3 })))
      .toThrow(UnsupportedCropExportVersionError);
  });

  it('exports the seed-demand selection, never the retired legacy supplier (#1999)', () => {
    const offers = [
      { supplier_id: 7, supplier_name: 'Bingenheimer' },
      { supplier: { id: 9, name: 'Reinsaat' }, supplier_name: 'Old name' },
    ];
    const portable = (selection: number | null | undefined) => toPortableCrop({
      ...crop, selected_seed_demand_supplier: selection, supplier_data: offers,
    }).supplierName;

    expect(portable(9)).toBe('Reinsaat');
    expect(portable(null)).toBe('');
    expect(portable(undefined)).toBe('');
    expect(toPortableCrop({ ...crop, selected_seed_demand_supplier: null, supplier_data: [offers[0]] }).supplierName)
      .toBe('');
  });

  it.each([
    [null, 'inherit'],
    ['#227744', '#227744'],
    [undefined, '#227744'],
  ])('preserves variety color intent (%s) in the JSON round trip', (override, color) => {
    const exported = buildSingleCropExport({ ...crop, display_color: '#227744', display_color_override: override });
    const imported = parseCropImportJson(JSON.stringify(exported));
    expect(imported.entries[0].display_color).toBe(color);
  });

  it('writes all cultivation types, the primary one first', () => {
    const portable = toPortableCrop({
      ...crop, cultivation_type: 'direct_sowing', cultivation_types: ['pre_cultivation', 'direct_sowing'],
    });

    expect(portable.cultivation_types).toEqual(['direct_sowing', 'pre_cultivation']);
  });

  it('leaves out an empty cultivation type list, which the import API rejects', () => {
    const portable = toPortableCrop({ ...crop, cultivation_types: [] }) as Record<string, unknown>;

    expect(portable).not.toHaveProperty('cultivation_types');
  });

  it('buildSingleCropFilename uses crop name and variety, not supplier', () => {
    const date = new Date('2026-06-29T00:00:00Z');
    expect(buildSingleCropFilename(crop, de, 'Sonnenacker', date)).toBe('Sonnenacker_Kultur_tomate_roma_2026-06-29.json');
  });

  it('buildSingleCropFilename uses "unbekannt" for empty variety but never for the name itself', () => {
    const noVariety: Crop = { ...crop, variety: undefined };
    const date = new Date('2026-06-29T00:00:00Z');
    expect(buildSingleCropFilename(noVariety, de, 'Sonnenacker', date)).toBe('Sonnenacker_Kultur_tomate_unbekannt_2026-06-29.json');
  });

  it('slugifyFilenamePart handles german umlauts and special chars', () => {
    expect(slugifyFilenamePart('Möhre & Kohl')).toBe('mohre_kohl');
    expect(slugifyFilenamePart('')).toBe('');
    expect(slugifyFilenamePart('', 'unbekannt')).toBe('unbekannt');
    expect(slugifyFilenamePart('Anbau-Salat')).toBe('anbau_salat');
  });

  it('builds single and bulk export envelopes with schema version', () => {
    const single = buildSingleCropExport(crop, new Date('2026-01-15T00:00:00Z'));
    const all = buildAllCropsExport([crop], new Date('2026-01-15T00:00:00Z'));

    expect(single).toEqual({
      schemaVersion: 2,
      exportedAt: '2026-01-15',
      type: 'crop',
      crop: expect.objectContaining({ supplierName: 'Bingenheimer', variety: 'Roma' }),
    });

    expect(all).toEqual({
      schemaVersion: 2,
      exportedAt: '2026-01-15',
      type: 'crops',
      crops: [expect.objectContaining({ supplierName: 'Bingenheimer', variety: 'Roma' })],
    });
  });

  it('round-trips all companion note languages and explicit empty versions through JSON', () => {
    const general = { ...crop, variety: '' };
    const notes = { de: 'Quelle', en: 'Source', fr: 'Source FR', es: '' };
    const companions = buildCompanionItemsByCrop([general], [{
      crop: general.id!, companion_crop: null, companion_family: null,
      companion_text: 'Salat', kind: 'good', reason: 'other', note: 'Source FR',
      note_language_code: 'fr', notes,
    }], key => key);
    for (const exported of [
      buildSingleCropExport(general, undefined, companions),
      buildAllCropsExport([general], undefined, companions),
    ]) {
      const imported = parseCropImportJson(JSON.stringify(exported));
      expect(imported.entries[0].good_companions).toEqual([
        { name: 'Salat', reason: 'other', note: 'Source FR', notes },
      ]);
    }
  });
});
