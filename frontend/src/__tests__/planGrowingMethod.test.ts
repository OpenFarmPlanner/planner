import { describe, expect, it } from 'vitest';
import type { Crop, EffectiveCropGrowingMethod } from '../api/types';
import {
  keptGrowingMethodId,
  parsePlanCultivationValue,
  planCropDuration,
  planGrowthDuration,
  planCultivationOptions,
  planCultivationValue,
  planGrowingMethod,
  planPlantsPerSqm,
} from '../planting-plans/planGrowingMethod';

const method = (values: Partial<EffectiveCropGrowingMethod> & Pick<EffectiveCropGrowingMethod, 'id' | 'name'>): EffectiveCropGrowingMethod => ({
  cultivation_type: 'direct_sowing', growth_duration_days: null, harvest_duration_days: null,
  propagation_duration_days: null, row_spacing_cm: null, distance_within_row_cm: null,
  timing_windows: [], inherited: false, ...values,
});

const pickling = method({ id: 2, name: 'Pickling onion', growth_duration_days: 80, row_spacing_cm: 15 });
const transplant = method({ id: 3, name: 'Transplant onion', cultivation_type: 'pre_cultivation' });

/** A Sorte with its own growth duration that offers its Kultur's methods. */
const sorte: Crop = {
  id: 7, name: 'Onion', variety: 'Stuttgarter', growth_duration_pre_cultivation_days: 110, harvest_duration_days: 10,
  plants_per_m2: 20,
  effective_values: { growth_duration_pre_cultivation_days: 110, harvest_duration_days: 10, row_spacing_cm: 25, distance_within_row_cm: 2 },
  effective_growing_methods: [{ ...pickling, inherited: true }, { ...transplant, inherited: true }],
};

describe('planGrowingMethod (#2912)', () => {
  it('resolves a value plan method first, then the Sorte, then the general crop', () => {
    expect(planGrowthDuration(sorte, 2, 'direct_sowing')).toBe(80);
    expect(planCropDuration(sorte, '2', 'harvest_duration_days')).toBe(10);
    expect(planGrowthDuration(sorte, null, 'pre_cultivation')).toBe(110);
    expect(planGrowthDuration({ ...sorte, effective_values: { growth_duration_pre_cultivation_days: 95 } }, null, 'pre_cultivation')).toBe(95);
  });

  it('ignores a method the crop does not offer', () => {
    expect(planGrowingMethod(sorte, 99)).toBeNull();
    expect(planGrowthDuration(sorte, 99, 'pre_cultivation')).toBe(110);
    expect(planGrowingMethod({ id: 8, name: 'Leek' }, 2)).toBeNull();
  });

  it('derives plants per m² from the method spacing over the crop spacing', () => {
    // 15 cm between rows from the method, 2 cm in the row from the crop.
    expect(planPlantsPerSqm(sorte, 2)).toBeCloseTo(10000 / 30);
    expect(planPlantsPerSqm(sorte, 3)).toBe(20);
    expect(planPlantsPerSqm(sorte, null)).toBe(20);
  });

  it('keeps a method only while crop and cultivation type fit it', () => {
    expect(keptGrowingMethodId(sorte, 2, 'direct_sowing')).toBe(2);
    expect(keptGrowingMethodId(sorte, 2, '')).toBe(2);
    expect(keptGrowingMethodId(sorte, 2, 'pre_cultivation')).toBeNull();
    // A transplanting method also covers bought-in young plants.
    expect(keptGrowingMethodId(sorte, 3, 'purchased_transplant')).toBe(3);
    expect(keptGrowingMethodId({ id: 9, name: 'Carrot' }, 2, 'direct_sowing')).toBeNull();
  });

  it('holds cultivation type and method in one value', () => {
    expect(planCultivationValue('direct_sowing', 2)).toBe('direct_sowing:2');
    expect(planCultivationValue('direct_sowing', null)).toBe('direct_sowing');
    expect(planCultivationValue('', 2)).toBe('');
    expect(parsePlanCultivationValue('purchased_transplant:3')).toEqual({ cultivationType: 'purchased_transplant', methodId: 3 });
    expect(parsePlanCultivationValue('direct_sowing')).toEqual({ cultivationType: 'direct_sowing', methodId: null });
    expect(parsePlanCultivationValue(undefined)).toEqual({ cultivationType: '', methodId: null });
  });

  it('offers each method with the cultivation types it can be grown as, then the types without a method', () => {
    const types = [
      { value: 'direct_sowing' as const, label: 'Direct sowing', shortLabel: 'Direct' },
      { value: 'pre_cultivation' as const, label: 'Own propagation', shortLabel: 'Own' },
      { value: 'purchased_transplant' as const, label: 'Bought plants', shortLabel: 'Bought' },
    ];
    expect(planCultivationOptions(sorte, types, types, 'no method').map(({ value, label, shortLabel }) => [value, label, shortLabel])).toEqual([
      ['direct_sowing:2', 'Direct · Pickling onion', 'Direct · Pickling onion'],
      ['pre_cultivation:3', 'Own · Transplant onion', 'Own · Transplant onion'],
      ['purchased_transplant:3', 'Bought · Transplant onion', 'Bought · Transplant onion'],
      ['direct_sowing', 'Direct · no method', 'Direct'],
      ['pre_cultivation', 'Own · no method', 'Own'],
      ['purchased_transplant', 'Bought · no method', 'Bought'],
    ]);
    // A crop without methods keeps its cultivation types as they are.
    expect(planCultivationOptions({ id: 8, name: 'Leek' }, types.slice(0, 1), types, 'no method')).toEqual(types.slice(0, 1));
  });
});
