import { describe, expect, it } from 'vitest';
import type { PublicCrop, Crop } from '../api/types';
import { buildPublicCropEditChanges, buildPublicCropUpdatePayload, publicCropToCropFormData } from '../crops/publicCropFormAdapter';
import { testMeasurements } from './helpers/measurements';

const buildPublicCrop = (overrides: Partial<PublicCrop>): PublicCrop => ({
  id: 1,
  status: 'published',
  name: 'Möhre',
  version: 3,
  ...overrides,
});

const buildCropDraft = (overrides: Partial<Crop>): Crop => ({
  name: 'Möhre',
  ...overrides,
});

describe('publicCropToCropFormData', () => {
  it('edits the library recommendation as the form draft planning type and proposes only a change', () => {
    const initial = publicCropToCropFormData(buildPublicCrop({ life_cycle: 'biennial', recommended_planning_type: '' }), 'metric');
    expect(initial.planning_type).toBe('');
    const changes = buildPublicCropEditChanges(initial, { ...initial, planning_type: 'perennial' }, 3, testMeasurements());
    expect(changes.recommended_planning_type).toBe('perennial');
    expect(changes).not.toHaveProperty('life_cycle');
    expect(changes).not.toHaveProperty('planning_type');
  });

  it('preserves a biennial value through editing another public field', () => {
    const form = publicCropToCropFormData(buildPublicCrop({ life_cycle: 'biennial', notes: 'Original' }), 'metric');
    expect(form.life_cycle).toBe('biennial');
    const payload = buildPublicCropUpdatePayload({ ...form, notes: 'Updated' }, 3);
    expect(payload.life_cycle).toBe('biennial');
    expect(payload.notes).toBe('Updated');
  });

  it('carries the crop species into the form but never into the update payload', () => {
    const form = publicCropToCropFormData(buildPublicCrop({ crop_species: 42 }), 'metric');

    expect(form.crop_species).toBe(42);
    expect(buildPublicCropUpdatePayload(form, 1)).not.toHaveProperty('crop_species');
  });

  it('converts meter fields to centimeters and normalizes the legacy seed rate', () => {
    const form = publicCropToCropFormData(buildPublicCrop({
      distance_within_row_m: 0.3,
      row_spacing_m: 0.4,
      sowing_depth_m: 0.02,
      cultivation_type: 'direct_sowing',
      seed_rate_value: 12,
      seed_rate_unit: 'g/m²',
    }), 'metric');

    expect(form.distance_within_row_cm).toBe(30);
    expect(form.row_spacing_cm).toBe(40);
    expect(form.sowing_depth_cm).toBe(2);
    expect(form.seed_rate_unit).toBe('g_per_m2');
    expect(form.seed_rate_direct_value).toBe(12);
    expect(form.seed_rate_direct_unit).toBe('g_per_m2');
    expect(form.seed_rate_pre_cultivation_value).toBeNull();
  });

  it('prefers centimeter response aliases over converting meter fields', () => {
    const form = publicCropToCropFormData(buildPublicCrop({
      distance_within_row_m: 0.3,
      distance_within_row_cm: 31,
      row_spacing_m: 0.4,
      row_spacing_cm: 41,
      sowing_depth_m: 0.02,
      sowing_depth_cm: 3,
    }), 'metric');

    expect(form.distance_within_row_cm).toBe(31);
    expect(form.row_spacing_cm).toBe(41);
    expect(form.sowing_depth_cm).toBe(3);
  });

  it('defaults cultivation types to pre_cultivation when none are set', () => {
    const form = publicCropToCropFormData(buildPublicCrop({}), 'metric');

    expect(form.cultivation_types).toEqual(['pre_cultivation']);
    expect(form.cultivation_type).toBe('pre_cultivation');
  });

  it('prefers method-specific seed rates over the legacy fallback', () => {
    const form = publicCropToCropFormData(buildPublicCrop({
      cultivation_types: ['direct_sowing', 'pre_cultivation'],
      seed_rate_by_cultivation: {
        direct_sowing: { value: 5, unit: 'seeds_per_m2' },
        pre_cultivation: { value: 7, unit: 'seeds_per_plant' },
      },
    }), 'metric');

    expect(form.seed_rate_direct_value).toBe(5);
    expect(form.seed_rate_direct_unit).toBe('seeds_per_m2');
    expect(form.seed_rate_pre_cultivation_value).toBe(7);
    expect(form.seed_rate_pre_cultivation_unit).toBe('seeds_per_plant');
  });

  it('carries the original-language notes into the public edit form', () => {
    const form = publicCropToCropFormData(buildPublicCrop({ notes: 'Some notes' }), 'metric');

    expect(form.notes).toBe('Some notes');
  });

  it('prefers the original-language translation over the legacy notes copy', () => {
    const form = publicCropToCropFormData(buildPublicCrop({
      notes: 'Legacy notes',
      original_language_code: 'de',
      translations: {
        de: 'Original German notes',
        en: 'English notes',
      },
    }), 'metric');

    expect(form.notes).toBe('Original German notes');
  });
});

describe('buildPublicCropUpdatePayload', () => {
  it('converts centimeter fields back to meters and stamps the base version', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      distance_within_row_cm: 30,
      row_spacing_cm: 40,
      sowing_depth_cm: 2,
    }), 4);

    expect(payload.base_version).toBe(4);
    expect(payload.notes).toBe('');
    expect(payload.distance_within_row_m).toBe(0.3);
    expect(payload.row_spacing_m).toBe(0.4);
    expect(payload.sowing_depth_m).toBe(0.02);
  });

  it('falls back to pre_cultivation when the draft has no cultivation type', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({}), 1);

    expect(payload.cultivation_types).toEqual(['pre_cultivation']);
  });

  it('drops invalid cultivation types from an explicit list', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      cultivation_types: ['direct_sowing', '' as Crop['cultivation_type']].filter(Boolean) as Crop['cultivation_types'],
    }), 1);

    expect(payload.cultivation_types).toEqual(['direct_sowing']);
  });

  it('keeps the farm-specific seed safety margin out of the public payload', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      sowing_calculation_safety_percent_direct: 10,
      sowing_calculation_safety_percent_pre_cultivation: 20,
      sowing_calculation_safety_percent: 30,
    }), 1);

    expect(payload).not.toHaveProperty('sowing_calculation_safety_percent');
  });

  it('falls back to the legacy seed rate when no method-specific values are set', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      seed_rate_value: 15,
      seed_rate_unit: 'g_per_m2',
      cultivation_types: ['direct_sowing'],
    }), 1);

    expect(payload.seed_rate_value).toBe(15);
    expect(payload.seed_rate_unit).toBe('g_per_m2');
    expect(payload.seed_rate_by_cultivation).toBeNull();
  });

  it('keeps empty legacy seed rate fields null when editing a per-cultivation entry', () => {
    const form = publicCropToCropFormData(buildPublicCrop({
      cultivation_types: ['pre_cultivation'],
      seed_rate_by_cultivation: {
        pre_cultivation: { value: 1, unit: 'seeds_per_plant' },
      },
      seed_rate_value: null,
      seed_rate_unit: null,
    }), 'metric');

    const payload = buildPublicCropUpdatePayload({ ...form, harvest_duration_days: 72 }, 3);

    expect(payload.seed_rate_by_cultivation).toEqual({
      pre_cultivation: { value: 1, unit: 'seeds_per_plant' },
    });
    expect(payload.seed_rate_value).toBeNull();
    expect(payload.seed_rate_unit).toBeNull();
  });

  it('includes notes so public edits update the original-language description', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      notes: 'Updated original notes',
    }), 1);

    expect(payload.notes).toBe('Updated original notes');
  });

  it('publishes inherited values a Sorte takes from its general Kultur, not blanks', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      growth_duration_pre_cultivation_days: undefined,
      harvest_duration_days: undefined,
      inherited_fields: ['growth_duration_pre_cultivation_days', 'harvest_duration_days'],
      effective_values: { growth_duration_pre_cultivation_days: 55, harvest_duration_days: 25 },
    }), 1);

    expect(payload.growth_duration_pre_cultivation_days).toBe(55);
    expect(payload.harvest_duration_days).toBe(25);
  });

  it('keeps the Sorte\'s own value when it overrides the inherited one', () => {
    const payload = buildPublicCropUpdatePayload(buildCropDraft({
      growth_duration_pre_cultivation_days: 70,
      effective_values: { growth_duration_pre_cultivation_days: 55 },
    }), 1);

    expect(payload.growth_duration_pre_cultivation_days).toBe(70);
  });
});

it('retains official plant-health identities and prose while editing other public fields', () => {
  const plant_health = { entries: [{ name: 'Synthetic reference', catalogue_identity: '00000000-0000-4000-8000-000000000001' }] };
  const form = publicCropToCropFormData(buildPublicCrop({ plant_health, pests_diseases: 'Early sowing protects against carrot fly.' }), 'metric');
  expect(form.plant_health).toEqual(plant_health);
  expect(buildPublicCropUpdatePayload({ ...form, notes: 'Other edit' }, 3)).toMatchObject({ plant_health, pests_diseases: 'Early sowing protects against carrot fly.' });
  expect(buildPublicCropUpdatePayload({ ...form, plant_health: { entries: [] } }, 3).plant_health).toEqual({ entries: [] });
});

describe('buildPublicCropEditChanges', () => {
  it('keeps the upper sowing depth when only the lower bound changes', () => {
    const initial = buildCropDraft({ sowing_depth_cm: 2, sowing_depth_max_cm: 5, light_requirement: [] });
    expect(buildPublicCropEditChanges(initial, { ...initial, sowing_depth_cm: 3 }, 1, testMeasurements()))
      .toEqual({ sowing_depth_m: 0.03, sowing_depth_max_m: 0.05 });
  });

  it('sends an explicit clear for a previously populated field', () => {
    const initial = publicCropToCropFormData(buildPublicCrop({ botanical_name: 'Vicia faba' }), 'metric');
    expect(buildPublicCropEditChanges(initial, { ...initial, botanical_name: '', light_requirement: [] }, 1, testMeasurements()))
      .toEqual({ botanical_name: '' });
  });
});
