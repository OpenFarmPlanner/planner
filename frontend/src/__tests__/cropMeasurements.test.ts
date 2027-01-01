import { describe, expect, it } from 'vitest';

import type { BulkLibraryFieldGroup, Crop, CropBulkLibraryUpdatePreview, PublicCrop } from '../api/types';
import { splitBulkLibraryRounding } from '../crops/bulkLibraryRounding';
import {
  keepStoredMeasurements, matchesYieldBounds, readsTheSame, splitRoundingDifferences, storedExpectedYield,
  valuesBeforeRevisions, withSwitchedUnit,
} from '../crops/cropMeasurements';
import { buildDraftFromPublicCrop, buildInitialFormData } from '../crops/cropFormDraft';
import { hasEffectiveCropFormChanges } from '../crops/cropFormChangeDetection';
import { planLibraryLink } from '../crops/libraryLink';
import { buildPublicCropEditChanges, publicCropToCropFormData } from '../crops/publicCropFormAdapter';
import { getVarietyOwnValueSource } from '../crops/varietyValueSource';
import { testMeasurements } from './helpers/measurements';

const metric = testMeasurements();
const us = testMeasurements('us_customary', 'en-US');

describe('readsTheSame', () => {
  it('sees values with the same US number as equal, and stored values as they are in a metric project', () => {
    // 25 cm and 24.9936 cm are both 9.84 in.
    expect(readsTheSame('row_spacing_cm', 25, 24.9936, us)).toBe(true);
    expect(readsTheSame('row_spacing_m', 0.25, 0.249936, us)).toBe(true);
    expect(readsTheSame('row_spacing_cm', 25, 25.4, us)).toBe(false);
    expect(readsTheSame('row_spacing_cm', 25, 24.9936, metric)).toBe(false);
  });

  it('compares a yield in the unit of its harvest method only', () => {
    const area = { harvest_method: 'per_sqm' };
    expect(readsTheSame('expected_yield', 3.5, 3.515, us, area)).toBe(true);
    expect(readsTheSame('expected_yield', 3.5, 3.515, us, area, { harvest_method: 'per_plant' })).toBe(false);
    // Without the method both readings must agree: 3.5 and 3.515 kg differ in lb.
    expect(readsTheSame('expected_yield', 3.5, 3.515, us)).toBe(false);
  });

  it('compares seed rates per cultivation type with their units', () => {
    const rate = (value: number, unit = 'g_per_m2') => ({ direct_sowing: { value, unit } });
    expect(readsTheSame('seed_rate_by_cultivation', rate(1), rate(1.001), us)).toBe(true);
    expect(readsTheSame('seed_rate_by_cultivation', rate(1), rate(1.5), us)).toBe(false);
    expect(readsTheSame('seed_rate_by_cultivation', rate(1), rate(1, 'g_per_lfm'), us)).toBe(false);
  });

  it('never applies to a value without a measurement', () => {
    expect(readsTheSame('growth_duration_days', 60, 60.001, us)).toBe(false);
    expect(readsTheSame('thousand_kernel_weight_g', 2.5, 2.501, us)).toBe(false);
  });
});

describe('spacings in the form draft', () => {
  const entry = { id: 1, name: 'Lettuce', version: 2, distance_within_row_m: 0.0635, row_spacing_m: 0.254 } as PublicCrop;

  it('keep 2.5 in, and stay whole centimetres in a metric project', () => {
    expect(buildDraftFromPublicCrop(entry, 'us_customary').distance_within_row_cm).toBe(6.35);
    expect(buildDraftFromPublicCrop(entry, 'metric').distance_within_row_cm).toBe(6);
    expect(publicCropToCropFormData(entry, 'us_customary').distance_within_row_cm).toBe(6.35);
    expect(publicCropToCropFormData(entry, 'metric').distance_within_row_cm).toBe(6);
    const crop = { id: 1, name: 'Lettuce', distance_within_row_cm: 6.35, row_spacing_cm: 25.4 } as Crop;
    expect(buildInitialFormData(crop, undefined, 'us_customary')).toMatchObject({ distance_within_row_cm: 6.35, row_spacing_cm: 25.4 });
    expect(buildInitialFormData(crop, undefined, 'metric')).toMatchObject({ distance_within_row_cm: 6, row_spacing_cm: 25 });
  });

  it.each([['us_customary', us], ['metric', metric]] as const)('an unedited library entry proposes no spacing (%s)', (system, units) => {
    const form = publicCropToCropFormData(entry, system);
    const draft = buildInitialFormData(form, undefined, system) as Crop;
    const changes = buildPublicCropEditChanges(form, draft, 2, units);
    expect(changes).not.toHaveProperty('distance_within_row_m');
    expect(changes).not.toHaveProperty('row_spacing_m');
  });

  it('a library edit in inches is proposed in metres, a re-typed number is not', () => {
    const form = publicCropToCropFormData(entry, 'us_customary');
    const changes = (value: number) => buildPublicCropEditChanges(form, { ...form, row_spacing_cm: value }, 2, us);
    expect(changes(30.48).row_spacing_m).toBeCloseTo(0.3048, 10);
    expect(changes(25.401)).not.toHaveProperty('row_spacing_m');
  });
});

describe('unchanged values', () => {
  it('a value that reads the same is no change of the form', () => {
    const stored = { name: 'Carrot', row_spacing_cm: 25, expected_yield: 3.5, harvest_method: 'per_sqm' } as Partial<Crop>;
    const typed = { ...stored, row_spacing_cm: 24.9936, expected_yield: 3.515 };
    expect(keepStoredMeasurements(typed, stored, us)).toEqual(stored);
    expect(hasEffectiveCropFormChanges(stored, typed, us)).toBe(false);
    expect(hasEffectiveCropFormChanges(stored, { ...stored, row_spacing_cm: 25.4 }, us)).toBe(true);
    expect(hasEffectiveCropFormChanges(stored, typed, metric)).toBe(true);
  });

  it('a value that reads like the library value links without a conflict and takes the exact one', () => {
    const plan = (value: number, units = us) => planLibraryLink({ row_spacing_cm: value }, { row_spacing_cm: 25 }, units);
    expect(plan(24.9936)).toMatchObject({ fills: { row_spacing_cm: 25 }, conflicts: [] });
    expect(plan(30.48).conflicts).toHaveLength(1);
    expect(plan(24.9936, metric).conflicts).toHaveLength(1);
  });

  it('a variety value that reads like that of its crop is not marked as its own', () => {
    const variety = { name: 'Carrot', variety: 'Nantes', row_spacing_cm: 24.9936 } as Crop;
    const parent = { name: 'Carrot', row_spacing_cm: 25 } as Crop;
    expect(getVarietyOwnValueSource(variety, parent, 'row_spacing_cm', us)).toBeNull();
    expect(getVarietyOwnValueSource(variety, parent, 'row_spacing_cm', metric)).toBe('ownValue');
  });

  it('library comparisons hide rounding, and keep every difference in a metric project', () => {
    const changes = [
      { field: 'row_spacing_m', local_value: 0.249936, public_value: 0.25 },
      { field: 'harvest_method', local_value: 'per_plant', public_value: 'per_sqm' },
      { field: 'expected_yield', local_value: 3.5, public_value: 3.5001 },
      { field: 'growth_duration_days', local_value: 60, public_value: 61 },
    ];
    const split = splitRoundingDifferences(changes, us);
    expect(split.rounding.map(({ field }) => field)).toEqual(['row_spacing_m']);
    expect(split.visible).toHaveLength(3);
    expect(splitRoundingDifferences(changes, metric)).toEqual({ visible: changes, rounding: [] });
  });
});

describe('splitBulkLibraryRounding', () => {
  const group = (name: string, classification: string, local: number, library: number) => ({
    group: name, fields: [name], classification,
    changes: [{ field: name, local_value: local, public_value: library }],
  }) as unknown as BulkLibraryFieldGroup;
  const preview = {
    preview_token: 'token',
    summary: { eligible_count: 1, safe_update_count: 1, safe_fill_count: 0, protected_pin_count: 0, conflict_count: 1, crops_with_conflicts_count: 1 },
    items: [{
      crop_id: 7, status: 'eligible', safe_update_count: 1, safe_fill_count: 0, protected_pin_count: 0, conflict_count: 1,
      groups: [group('row_spacing_m', 'conflict', 0.249936, 0.25), group('distance_within_row_m', 'safe_update', 0.1, 0.2)],
    }],
  } as unknown as CropBulkLibraryUpdatePreview;

  it('hides and does not count groups that read the same', () => {
    const { shown, hidden } = splitBulkLibraryRounding(preview, us);
    expect(shown.items[0].groups.map((item) => item.group)).toEqual(['distance_within_row_m']);
    expect(shown.summary).toMatchObject({ safe_update_count: 1, conflict_count: 0, crops_with_conflicts_count: 0 });
    expect(hidden[7].map((item) => item.group)).toEqual(['row_spacing_m']);
    expect(splitBulkLibraryRounding(preview, metric)).toEqual({ shown: preview, hidden: {} });
  });
});

describe('unit switches and stored yields', () => {
  it('keep the number on screen', () => {
    const switched = withSwitchedUnit(0.45359237, 'weight', 'yieldPerArea', us);
    expect(us.input(switched, 'yieldPerArea')).toBe('1');
    expect(withSwitchedUnit(35.437, 'smallWeight', null, us)).toBe(1.25);
    expect(withSwitchedUnit(3.5, 'weight', 'yieldPerArea', metric)).toBe(3.5);
  });

  it('store a yield with the decimals of the API and read it back', () => {
    for (const pounds of [0.01, 0.25, 1.5, 12.34]) {
      expect(us.toDisplay(storedExpectedYield(us.toMetric(pounds, 'weight'), us), 'weight')).toBe(pounds);
      expect(us.toDisplay(storedExpectedYield(us.toMetric(pounds, 'yieldPerArea'), us), 'yieldPerArea')).toBe(pounds);
    }
    expect(storedExpectedYield(1.23456, metric)).toBe(1.23456);
  });
});

describe('matchesYieldBounds', () => {
  it('compares the shown numbers', () => {
    // 1 lb/ft² is stored as 4.882 kg/m².
    const bounds = { yieldMin: '4.882', yieldMax: '' };
    expect(matchesYieldBounds(4.88, 'per_sqm', bounds, us)).toBe(true);
    expect(matchesYieldBounds(4.88, 'per_sqm', bounds, metric)).toBe(false);
    expect(matchesYieldBounds(null, 'per_sqm', bounds, us)).toBe(false);
    expect(matchesYieldBounds(null, '', { yieldMin: '', yieldMax: '' }, us)).toBe(true);
  });

  it('compares a yield sent as a decimal string', () => {
    const bounds = { yieldMin: '3', yieldMax: '5' };
    expect(matchesYieldBounds('4.000', 'per_sqm', bounds, metric)).toBe(true);
    expect(matchesYieldBounds('6.000', 'per_sqm', bounds, metric)).toBe(false);
  });

  it.each(['per_plant', '', undefined])('matches no bound without a yield per area (%s)', (harvestMethod) => {
    expect(matchesYieldBounds(4, harvestMethod, { yieldMin: '3', yieldMax: '' }, metric)).toBe(false);
    expect(matchesYieldBounds(4, harvestMethod, { yieldMin: '', yieldMax: '5' }, metric)).toBe(false);
    expect(matchesYieldBounds(4, harvestMethod, { yieldMin: '', yieldMax: '' }, metric)).toBe(true);
  });
});

describe('valuesBeforeRevisions', () => {
  it('undoes the newest revision first', () => {
    const values = valuesBeforeRevisions({ harvest_method: 'per_sqm', name: 'A' }, [
      [{ field: 'harvest_method', old_value: 'per_plant', new_value: 'per_sqm' }],
      [{ field: 'harvest_method', old_value: '', new_value: 'per_plant' }],
    ]);
    expect(values).toEqual({ harvest_method: '', name: 'A' });
  });
});

