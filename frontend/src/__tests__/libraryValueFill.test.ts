import { describe, expect, it } from 'vitest';
import type { Crop, PublicCrop } from '../api/types';
import {
  applyLibraryValues,
  buildLibraryValuesFromPublicCrop,
  EMPTY_LIBRARY_FILL,
  type LibraryFillMemory,
} from '../crops/libraryValueFill';
import { buildCropSavePayload } from '../pages/cropsSaveUtils';

const IDENTITY = {
  id: 15, version: 7, name: 'Rucola', variety: '', crop_species: 9,
} as PublicCrop;

const official = (name: string) => ({ name, catalogue_identity: `00000000-0000-4000-8000-0000000000${name}` });

const FULL_ENTRY = {
  ...IDENTITY,
  description: 'Library note', crop_family: 'Library family', seed_type: 'organic', nutrient_demand: 'high',
  cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
  growth_duration_direct_sowing_days: 55, harvest_duration_days: 21, annual_harvest_window: '05-06',
  first_harvest_delay_years: 1, propagation_duration_days: 14,
  germination_temperature_optimal_min_c: 15, germination_temperature_optimal_max_c: 20,
  germination_temperature_min_c: 5, germination_days_min: 4, germination_days_max: 8,
  germination_temperature_requirement: 'cold', germination_light_requirement: 'light',
  stratification_days_min: 10, stratification_days_max: 20,
  stratification_temperature_min_c: 1, stratification_temperature_max_c: 4,
  germination_types: ['light'], germination_pretreatment: 'soak',
  specific_properties: { synthetic: 'library' }, pests_diseases: 'Library pests',
  plant_health: { entries: [official('02')] }, light_requirement: ['full_sun'], water_requirement: 'high',
  life_cycle: 'annual', recommended_planning_type: 'single_cycle', standing_time_years: 2,
  winter_hardiness: 'hardy', harvest_method: 'per_plant', expected_yield: 3,
  average_harvest_piece_weight_g: 100, average_harvest_bunch_weight_g: 200,
  distance_within_row_m: 0.1, row_spacing_m: 0.2, sowing_depth_m: 0.01, sowing_depth_max_m: 0.02,
  seed_rate_value: 2, seed_rate_unit: 'g_per_m2',
  seed_rate_by_cultivation: { direct_sowing: { value: 2, unit: 'g_per_m2' } },
  seed_rate_direct_value: 2, seed_rate_direct_unit: 'g_per_m2',
  seed_rate_pre_cultivation_value: 1, seed_rate_pre_cultivation_unit: 'seeds_per_plant',
  thousand_kernel_weight_g: 2, seeding_requirement: 30, seeding_requirement_type: 'per_sqm',
  seed_packages: [{ size_value: 5, size_unit: 'g' }],
} as unknown as PublicCrop;

const OWN = {
  notes: 'Own note', crop_family: 'Brassicaceae', seed_type: 'conventional', nutrient_demand: 'low',
  cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation', 'direct_sowing'],
  growth_duration_pre_cultivation_days: 30, growth_duration_direct_sowing_days: 40, harvest_duration_days: 7, annual_harvest_window: '09-10',
  first_harvest_delay_years: 0, propagation_duration_days: 3,
  germination_temperature_optimal_min_c: 0, germination_temperature_optimal_max_c: 11,
  germination_temperature_min_c: 0, germination_days_min: 1, germination_days_max: 2,
  germination_temperature_requirement: 'warm', germination_light_requirement: 'dark',
  stratification_days_min: 0, stratification_days_max: 3,
  stratification_temperature_min_c: -2, stratification_temperature_max_c: 0,
  germination_types: ['dark'], germination_pretreatment: 'scarify',
  specific_properties: { own: false }, pests_diseases: 'Own pests',
  plant_health: { entries: [official('01'), { name: 'Own pest' }] }, light_requirement: ['shade'],
  water_requirement: 'low', life_cycle: 'biennial', planning_type: 'perennial', standing_time_years: 5,
  winter_hardiness: 'tender', harvest_method: 'per_sqm', expected_yield: 1,
  average_harvest_piece_weight_g: 10, average_harvest_bunch_weight_g: 20,
  distance_within_row_cm: 3, row_spacing_cm: 15, sowing_depth_cm: 0, sowing_depth_max_cm: 0.5,
  seed_rate_value: 9, seed_rate_unit: 'seeds_per_m2',
  seed_rate_by_cultivation: { pre_cultivation: { value: 9, unit: 'seeds_per_m2' } },
  seed_rate_direct_value: 8, seed_rate_direct_unit: 'seeds_per_m2',
  seed_rate_pre_cultivation_value: 9, seed_rate_pre_cultivation_unit: 'seeds_per_m2',
  thousand_kernel_weight_g: 1, seeding_requirement: 4, seeding_requirement_type: 'per_plant',
  seed_packages: [{ size_value: 100, size_unit: 'seeds' }],
} as unknown as Partial<Crop>;

const ENTRY_KEYS = new Set([
  'name', 'variety', 'crop_species', 'specific_property_profile',
  'source_public_crop', 'source_public_version', 'origin_type', 'is_modified_from_source',
]);

const pickEntry = (
  form: Partial<Crop>,
  entry: PublicCrop,
  memory: LibraryFillMemory = EMPTY_LIBRARY_FILL,
) => applyLibraryValues(form, buildLibraryValuesFromPublicCrop(entry, 'metric'), memory);

describe('applying a crop library entry to the crop form', () => {
  it('has an own and a library value for every copied field', () => {
    const copied = Object.keys(buildLibraryValuesFromPublicCrop(FULL_ENTRY, 'metric')).filter((key) => !ENTRY_KEYS.has(key));
    expect(Object.keys(OWN).sort()).toEqual(copied.sort());
  });

  it.each([
    ['missing', IDENTITY],
    ['empty', {
      ...IDENTITY, description: '', notes: '  ', crop_family: null, seed_type: '', nutrient_demand: '',
      cultivation_type: '', cultivation_types: [], germination_types: [], specific_properties: { synthetic: '' },
      plant_health: { entries: [] }, light_requirement: [], harvest_method: '', seed_rate_by_cultivation: {},
      seed_rate_unit: null, seed_packages: [], distance_within_row_m: null, sowing_depth_m: null,
    } as unknown as PublicCrop],
  ])('keeps every own value when the entry values are %s', (_label, entry) => {
    const { filled } = pickEntry(OWN, entry);

    expect(filled).toMatchObject({ ...OWN, crop_species: 9, source_public_crop: 15 });
  });

  it('copies every value the entry has', () => {
    const { filled } = pickEntry(OWN, FULL_ENTRY);
    const library = buildLibraryValuesFromPublicCrop(FULL_ENTRY, 'metric');

    expect(filled).toMatchObject({
      ...library,
      // The entry is direct-sown, so its duration leaves the one for transplanting alone (#3500).
      growth_duration_pre_cultivation_days: 30, growth_duration_direct_sowing_days: 55,
      plant_health: { entries: [{ name: 'Own pest' }, official('02')] },
      specific_properties: { own: false, synthetic: 'library' },
      // The entry's methods are direct sowing only; its rates replace per method.
      seed_rate_by_cultivation: {
        direct_sowing: { value: 2, unit: 'g_per_m2' },
        pre_cultivation: { value: 1, unit: 'seeds_per_plant' },
      },
    });
  });

  it('treats 0 and false in the entry as values', () => {
    const { filled } = pickEntry(OWN, {
      ...IDENTITY, germination_temperature_min_c: 0, growth_duration_pre_cultivation_days: 0, sowing_depth_m: 0,
      specific_properties: { own: false },
    } as unknown as PublicCrop);

    expect(filled).toMatchObject({
      germination_temperature_min_c: 0, growth_duration_pre_cultivation_days: 0, sowing_depth_cm: 0,
      specific_properties: { own: false },
    });
  });

  it('takes values that belong together from one side only', () => {
    const { filled } = pickEntry(OWN, {
      ...IDENTITY, seed_rate_direct_value: 4, seed_rate_direct_unit: 'g_per_m2',
      harvest_method: 'per_plant', seeding_requirement_type: 'per_sqm',
    } as unknown as PublicCrop);

    expect(filled).toMatchObject({
      seed_rate_direct_value: 4, seed_rate_direct_unit: 'g_per_m2',
      // No yield or requirement in the entry, so their unit stays the crop's.
      harvest_method: 'per_sqm', expected_yield: 1,
      seeding_requirement: 4, seeding_requirement_type: 'per_plant',
    });
  });

  it('keeps the other method\'s own seed rate when the entry has only a direct one', () => {
    const { filled } = pickEntry(OWN, {
      ...IDENTITY, seed_rate_direct_value: 4, seed_rate_direct_unit: 'g_per_m2',
      seed_rate_by_cultivation: { direct_sowing: { value: 4, unit: 'g_per_m2' } },
    } as unknown as PublicCrop);

    expect(filled).toMatchObject({
      seed_rate_direct_value: 4, seed_rate_pre_cultivation_value: 9,
      seed_rate_pre_cultivation_unit: 'seeds_per_m2', seed_rate_value: 9,
      seed_rate_by_cultivation: {
        direct_sowing: { value: 4, unit: 'g_per_m2' },
        pre_cultivation: { value: 9, unit: 'seeds_per_m2' },
      },
    });
  });

  it.each([
    ['per-method map', { seed_rate_by_cultivation: { pre_cultivation: { value: 9, unit: 'seeds_per_m2' } } }],
    ['legacy rate', { seed_rate_value: 9, seed_rate_unit: 'seeds_per_m2' }],
  ])('shows the other method\'s rate held only in the %s, so that saving keeps it', (_label, own) => {
    const form = { cultivation_types: ['pre_cultivation', 'direct_sowing'], ...own } as Partial<Crop>;
    const { filled } = pickEntry(form, {
      ...IDENTITY, seed_rate_direct_value: 4, seed_rate_direct_unit: 'g_per_m2',
    } as unknown as PublicCrop);

    expect(buildCropSavePayload({ ...filled, name: 'Rucola' }).seed_rate_by_cultivation).toEqual({
      direct_sowing: { value: 4, unit: 'g_per_m2' },
      pre_cultivation: { value: 9, unit: 'seeds_per_m2' },
    });
  });

  it.each([
    ['germination_days_min', 'germination_days_max'],
    ['germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'],
    ['stratification_days_min', 'stratification_days_max'],
    ['stratification_temperature_min_c', 'stratification_temperature_max_c'],
    ['sowing_depth_cm', 'sowing_depth_max_cm'],
  ] as const)('fills %s and %s separately', (min, max) => {
    const form = { [min]: 1, [max]: 3 };
    const entryField = (field: string) => (field.startsWith('sowing') ? field.replace('_cm', '_m') : field);
    const entryValue = (field: string, value: number) => (field.startsWith('sowing') ? value / 100 : value);

    expect(pickEntry(form, { ...IDENTITY, [entryField(min)]: entryValue(min, 2) }).filled)
      .toMatchObject({ [min]: 2, [max]: 3 });
    expect(pickEntry(form, { ...IDENTITY, [entryField(max)]: entryValue(max, 4) }).filled)
      .toMatchObject({ [min]: 1, [max]: 4 });
  });

  it('replaces the own flat rate by an entry rate that is stored only per method', () => {
    const { filled } = pickEntry(OWN, {
      ...IDENTITY, seed_rate_by_cultivation: { direct_sowing: { value: 4, unit: 'g_per_m2' } },
    } as unknown as PublicCrop);

    expect(filled).toMatchObject({ seed_rate_direct_value: 4, seed_rate_direct_unit: 'g_per_m2' });
    expect(buildCropSavePayload({ ...filled, name: 'Rucola' }).seed_rate_by_cultivation).toEqual({
      direct_sowing: { value: 4, unit: 'g_per_m2' },
      pre_cultivation: { value: 9, unit: 'seeds_per_m2' },
    });
  });

  const directOnly = {
    ...IDENTITY, cultivation_types: ['pre_cultivation', 'direct_sowing'],
    seed_rate_pre_cultivation_value: 4, seed_rate_pre_cultivation_unit: 'seeds_per_plant',
  } as unknown as PublicCrop;

  it('does not copy the legacy rate to a method only the entry adds', () => {
    const { filled } = pickEntry(
      { cultivation_types: ['pre_cultivation'], seed_rate_value: 9, seed_rate_unit: 'seeds_per_m2' },
      directOnly,
    );

    expect(filled.seed_rate_direct_value).toBeUndefined();
  });

  it('copies the legacy rate of a crop without cultivation types to every method', () => {
    const { filled } = pickEntry(
      { cultivation_types: [], cultivation_type: '', seed_rate_value: 9, seed_rate_unit: 'seeds_per_m2' },
      directOnly,
    );

    expect(filled).toMatchObject({ seed_rate_direct_value: 9, seed_rate_direct_unit: 'seeds_per_m2' });
  });

  it('gives a crop without own values the entry values', () => {
    const { filled } = pickEntry({ name: '', crop_family: null, notes: '' }, FULL_ENTRY);

    expect(filled).toMatchObject({ crop_family: 'Library family', notes: 'Library note', row_spacing_cm: 20 });
  });

  it('takes back the previous pick before applying the next one', () => {
    const form: Partial<Crop> = { crop_family: null, growth_duration_direct_sowing_days: 30, specific_properties: {} };
    const first = pickEntry(form, FULL_ENTRY);
    const second = pickEntry(first.filled, { ...IDENTITY, id: 16 }, first.memory);

    expect(second.filled).toMatchObject({ crop_family: null, growth_duration_direct_sowing_days: 30, specific_properties: {} });
    expect(second.filled.row_spacing_cm).toBeUndefined();
  });

  it('takes back the seed rates of the previous pick', () => {
    const own: Partial<Crop> = {
      cultivation_types: ['pre_cultivation', 'direct_sowing'],
      seed_rate_by_cultivation: { pre_cultivation: { value: 9, unit: 'seeds_per_m2' } },
    };
    const first = pickEntry(own, {
      ...IDENTITY,
      seed_rate_by_cultivation: { direct_sowing: { value: 4, unit: 'g_per_m2' } },
    } as unknown as PublicCrop);
    const second = pickEntry(first.filled, IDENTITY, first.memory);

    expect(second.filled.seed_rate_by_cultivation).toEqual(own.seed_rate_by_cultivation);
    expect(second.filled.seed_rate_direct_value).toBeUndefined();
    expect(second.filled.seed_rate_pre_cultivation_value).toBeUndefined();
  });

  it('keeps what the user changed after a pick', () => {
    const first = pickEntry({ germination_days_min: 1 }, FULL_ENTRY);
    const second = pickEntry(
      { ...first.filled, growth_duration_direct_sowing_days: 44, germination_days_max: 9 },
      IDENTITY,
      first.memory,
    );

    expect(second.filled).toMatchObject({
      growth_duration_direct_sowing_days: 44, germination_days_min: 1, germination_days_max: 9,
    });
  });
});
