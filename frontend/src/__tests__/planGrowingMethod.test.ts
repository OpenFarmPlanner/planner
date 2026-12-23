import { describe, expect, it } from 'vitest';
import type { Crop, EffectiveCropGrowingMethod } from '../api/types';
import {
  compatibleGrowingMethods,
  cultivationTypeForMethod,
  keptGrowingMethodId,
  planCropDuration,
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
  id: 7, name: 'Onion', variety: 'Stuttgarter', growth_duration_days: 110, harvest_duration_days: 10,
  plants_per_m2: 20,
  effective_values: { growth_duration_days: 110, harvest_duration_days: 10, row_spacing_cm: 25, distance_within_row_cm: 2 },
  effective_growing_methods: [{ ...pickling, inherited: true }, { ...transplant, inherited: true }],
};

describe('planGrowingMethod (#2912)', () => {
  it('resolves a value plan method first, then the Sorte, then the general crop', () => {
    expect(planCropDuration(sorte, 2, 'growth_duration_days')).toBe(80);
    expect(planCropDuration(sorte, '2', 'harvest_duration_days')).toBe(10);
    expect(planCropDuration(sorte, null, 'growth_duration_days')).toBe(110);
    expect(planCropDuration({ ...sorte, effective_values: { growth_duration_days: 95 } }, null, 'growth_duration_days')).toBe(95);
  });

  it('ignores a method the crop does not offer', () => {
    expect(planGrowingMethod(sorte, 99)).toBeNull();
    expect(planCropDuration(sorte, 99, 'growth_duration_days')).toBe(110);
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
    expect(compatibleGrowingMethods(sorte, 'purchased_transplant').map((item) => item.id)).toEqual([3]);
  });

  it('takes the method cultivation type unless the current one already fits', () => {
    expect(cultivationTypeForMethod(pickling, 'pre_cultivation')).toBe('direct_sowing');
    expect(cultivationTypeForMethod(pickling, '')).toBe('direct_sowing');
    expect(cultivationTypeForMethod(transplant, 'purchased_transplant')).toBe('purchased_transplant');
    expect(cultivationTypeForMethod(null, 'pre_cultivation')).toBe('pre_cultivation');
  });
});
