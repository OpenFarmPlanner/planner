import { describe, it, expect } from 'vitest';
import {
  areCropValuesEqual,
  buildDisplayedTimingWindows,
  buildInheritedTimingWindows,
  buildVarietyInheritanceBaseline,
  buildInheritedValueBaseline,
  buildVarietyTimingWindowBaseline,
  getVarietyOwnTimingWindowSource,
  stripTimingWindowsMatchingBaseline,
  getEffectiveCropValue,
  getVarietyOwnValueSource,
  isEmptyCropValue,
  resolveSpacingEditCropId,
  stripValuesMatchingBaseline,
} from '../crops/varietyValueSource';
import type { Crop, CropTimingWindow } from '../api/types';
import { testMeasurements } from './helpers/measurements';

describe('isEmptyCropValue', () => {
  it('treats null, undefined, empty string and empty arrays as empty', () => {
    expect(isEmptyCropValue(null)).toBe(true);
    expect(isEmptyCropValue(undefined)).toBe(true);
    expect(isEmptyCropValue('')).toBe(true);
    expect(isEmptyCropValue([])).toBe(true);
  });

  it('treats 0, false and non-empty values as not empty', () => {
    expect(isEmptyCropValue(0)).toBe(false);
    expect(isEmptyCropValue(false)).toBe(false);
    expect(isEmptyCropValue('a')).toBe(false);
    expect(isEmptyCropValue(['x'])).toBe(false);
  });
});

describe('areCropValuesEqual', () => {
  it('treats different empty representations as equal', () => {
    expect(areCropValuesEqual(null, undefined)).toBe(true);
    expect(areCropValuesEqual('', [])).toBe(true);
  });

  it('compares numbers within floating point epsilon', () => {
    expect(areCropValuesEqual(1.1, 1.1)).toBe(true);
    expect(areCropValuesEqual(1, 2)).toBe(false);
  });

  it('compares arrays and objects structurally', () => {
    expect(areCropValuesEqual(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(areCropValuesEqual(['a', 'b'], ['b', 'a'])).toBe(false);
  });

  it('compares strings and other scalars by identity', () => {
    expect(areCropValuesEqual('low', 'low')).toBe(true);
    expect(areCropValuesEqual('low', 'high')).toBe(false);
  });
});

describe('getEffectiveCropValue', () => {
  it('preserves an explicit null effective value instead of exposing stale raw data', () => {
    const crop: Partial<Crop> = {
      nutrient_demand: 'high',
      effective_values: { nutrient_demand: null },
    };

    expect(getEffectiveCropValue(crop, 'nutrient_demand')).toBeNull();
  });

  it('falls back to the raw value for payloads without an effective field', () => {
    const crop: Partial<Crop> = { growth_duration_days: 42 };

    expect(getEffectiveCropValue(crop, 'growth_duration_days')).toBe(42);
  });
});

describe('getVarietyOwnValueSource', () => {
  const speciesCrop: Partial<Crop> = {
    id: 1,
    name: 'Karotte',
    variety: '',
    row_spacing_cm: 30,
    nutrient_demand: 'medium',
  };

  it('returns null when the crop has no variety', () => {
    const crop: Partial<Crop> = { name: 'Karotte', variety: '', row_spacing_cm: 40 };
    expect(getVarietyOwnValueSource(crop, speciesCrop, 'row_spacing_cm', testMeasurements())).toBeNull();
  });

  it('returns null when there is no species crop to compare against', () => {
    const crop: Partial<Crop> = { name: 'Karotte', variety: 'Nantaise', row_spacing_cm: 40 };
    expect(getVarietyOwnValueSource(crop, null, 'row_spacing_cm', testMeasurements())).toBeNull();
  });

  it('returns null when the variety value is empty (falls back to the crop value)', () => {
    const crop: Partial<Crop> = { name: 'Karotte', variety: 'Nantaise', row_spacing_cm: undefined };
    expect(getVarietyOwnValueSource(crop, speciesCrop, 'row_spacing_cm', testMeasurements())).toBeNull();
  });

  it('returns null when the variety value matches the crop value', () => {
    const crop: Partial<Crop> = { name: 'Karotte', variety: 'Nantaise', row_spacing_cm: 30 };
    expect(getVarietyOwnValueSource(crop, speciesCrop, 'row_spacing_cm', testMeasurements())).toBeNull();
  });

  it('returns "ownValue" when the variety overrides the crop value', () => {
    const crop: Partial<Crop> = { name: 'Karotte', variety: 'Nantaise', row_spacing_cm: 40 };
    expect(getVarietyOwnValueSource(crop, speciesCrop, 'row_spacing_cm', testMeasurements())).toBe('ownValue');
  });
});

describe('buildVarietyInheritanceBaseline', () => {
  it('copies only inheritable fields the crop actually has a value for', () => {
    const cropCrop: Crop = {
      id: 1,
      name: 'Karotte',
      variety: '',
      row_spacing_cm: 30,
      crop_family: 'Doldenblütler',
      notes: 'internal crop notes',
      display_color: '#ff0000',
    };

    const baseline = buildVarietyInheritanceBaseline(cropCrop);

    expect(baseline).toEqual({ row_spacing_cm: 30, crop_family: 'Doldenblütler' });
    // Identity/free-text/per-variety fields are never copied, even though set.
    expect(baseline).not.toHaveProperty('notes');
    expect(baseline).not.toHaveProperty('display_color');
    expect(baseline).not.toHaveProperty('name');
    expect(baseline).not.toHaveProperty('variety');
  });

  it('omits fields the crop itself leaves empty', () => {
    const cropCrop: Crop = { id: 1, name: 'Karotte', variety: '' };
    expect(buildVarietyInheritanceBaseline(cropCrop)).toEqual({});
  });
});

describe('stripValuesMatchingBaseline', () => {
  const emptyValueFor = (): undefined => undefined;

  it('preserves an explicit health selection even when it currently equals the parent', () => {
    const selection = { entries: [{ name: 'Parent entry' }] };
    const parent: Crop = { name: 'Synthetic', variety: '', plant_health: selection };
    const variety: Crop = { name: 'Synthetic', variety: 'Own selection', plant_health: selection };
    expect(buildVarietyInheritanceBaseline(parent).plant_health).toBeUndefined();
    expect(buildInheritedValueBaseline({ ...variety, general_crop: 1, plant_health: null,
      inherited_fields: ['plant_health'], effective_values: { plant_health: selection } }).plant_health).toBeUndefined();
    expect(stripValuesMatchingBaseline(variety, { plant_health: selection }, emptyValueFor).plant_health).toEqual(selection);
    expect(getVarietyOwnValueSource(variety, parent, 'plant_health', testMeasurements())).toBe('ownValue');
    expect(getVarietyOwnValueSource({ ...variety, plant_health: null }, parent, 'plant_health', testMeasurements())).toBeNull();
  });

  it('keeps planning_type raw for inheritance rendering and preserves explicit overrides', () => {
    const parent: Crop = { name: 'Schnittlauch', variety: '', planning_type: 'perennial' };
    const variety: Crop = { name: 'Schnittlauch', variety: 'Staro', planning_type: 'perennial' };
    expect(buildVarietyInheritanceBaseline(parent).planning_type).toBeUndefined();
    expect(buildInheritedValueBaseline({
      ...variety,
      general_crop: 1,
      planning_type: '',
      inherited_fields: ['planning_type'],
      effective_values: { planning_type: 'perennial' },
    }).planning_type).toBeUndefined();
    expect(stripValuesMatchingBaseline(variety, { planning_type: 'perennial' }, emptyValueFor).planning_type).toBe('perennial');
    expect(getVarietyOwnValueSource(variety, parent, 'planning_type', testMeasurements())).toBe('ownValue');
    expect(getVarietyOwnValueSource({ ...variety, planning_type: '' }, parent, 'planning_type', testMeasurements())).toBeNull();
  });

  it('clears a field that still matches the baseline', () => {
    const draft = { name: 'Karotte', variety: 'Nantaise', row_spacing_cm: 30 };
    const baseline = { row_spacing_cm: 30 };

    const result = stripValuesMatchingBaseline(draft, baseline, emptyValueFor);
    expect(result.row_spacing_cm).toBeUndefined();
    expect(result.name).toBe('Karotte');
  });

  it('keeps a field the user changed away from the baseline', () => {
    const draft = { name: 'Karotte', variety: 'Nantaise', row_spacing_cm: 40 };
    const baseline = { row_spacing_cm: 30 };

    const result = stripValuesMatchingBaseline(draft, baseline, emptyValueFor);
    expect(result.row_spacing_cm).toBe(40);
  });

  it('leaves fields not present in the baseline untouched', () => {
    const draft = { name: 'Karotte', variety: 'Nantaise', thousand_kernel_weight_g: 3.2 };
    const baseline = { row_spacing_cm: 30 };

    const result = stripValuesMatchingBaseline(draft, baseline, emptyValueFor);
    expect(result.thousand_kernel_weight_g).toBe(3.2);
  });

  it('keeps an inherited pre-cultivation seed-rate unit when the variety sets its own value', () => {
    const baseline = { seed_rate_pre_cultivation_unit: 'g_per_m2' as const };
    const draft = {
      name: 'Salat',
      variety: 'Lollo',
      seed_rate_pre_cultivation_value: 0.25,
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
    };

    const result = stripValuesMatchingBaseline(draft, baseline, () => null);
    expect(result.seed_rate_pre_cultivation_value).toBe(0.25);
    expect(result.seed_rate_pre_cultivation_unit).toBe('g_per_m2');
  });

  it('keeps an inherited direct-sowing seed-rate unit when the variety sets its own value', () => {
    const baseline = { seed_rate_direct_unit: 'g_per_m2' as const };
    const draft = {
      name: 'Karotte',
      variety: 'Nantaise',
      seed_rate_direct_value: 0.5,
      seed_rate_direct_unit: 'g_per_m2' as const,
    };

    const result = stripValuesMatchingBaseline(draft, baseline, () => null);
    expect(result.seed_rate_direct_value).toBe(0.5);
    expect(result.seed_rate_direct_unit).toBe('g_per_m2');
  });

  it('keeps both value and unit when only one half of an inherited seed-rate pair changes', () => {
    const baseline = {
      seed_rate_pre_cultivation_value: 0.5,
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
      seed_rate_direct_value: 2,
      seed_rate_direct_unit: 'seeds_per_plant' as const,
    };
    const draft = {
      name: 'Salat',
      variety: 'Lollo',
      seed_rate_pre_cultivation_value: 0.25,
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
      seed_rate_direct_value: 2,
      seed_rate_direct_unit: 'g_per_m2' as const,
    };

    const result = stripValuesMatchingBaseline(draft, baseline, () => null);
    expect(result.seed_rate_pre_cultivation_value).toBe(0.25);
    expect(result.seed_rate_pre_cultivation_unit).toBe('g_per_m2');
    expect(result.seed_rate_direct_value).toBe(2);
    expect(result.seed_rate_direct_unit).toBe('g_per_m2');
  });

  it('strips an unchanged inherited seed-rate pair so both fields stay inherited', () => {
    const baseline = {
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
      seed_rate_direct_value: 0.4,
      seed_rate_direct_unit: 'g_per_m2' as const,
    };
    const draft = {
      name: 'Salat',
      variety: 'Lollo',
      seed_rate_pre_cultivation_value: null,
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
      seed_rate_direct_value: 0.4,
      seed_rate_direct_unit: 'g_per_m2' as const,
    };

    const result = stripValuesMatchingBaseline(draft, baseline, () => null);
    expect(result.seed_rate_pre_cultivation_value).toBeNull();
    expect(result.seed_rate_pre_cultivation_unit).toBeNull();
    expect(result.seed_rate_direct_value).toBeNull();
    expect(result.seed_rate_direct_unit).toBeNull();
  });

  it('strips the inherited unit again when a variety clears an inherited seed-rate value', () => {
    const baseline = {
      seed_rate_pre_cultivation_value: 0.5,
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
    };
    const draft = {
      name: 'Salat',
      variety: 'Lollo',
      seed_rate_pre_cultivation_value: null,
      seed_rate_pre_cultivation_unit: 'g_per_m2' as const,
    };

    const result = stripValuesMatchingBaseline(draft, baseline, () => null);
    expect(result.seed_rate_pre_cultivation_value).toBeNull();
    expect(result.seed_rate_pre_cultivation_unit).toBeNull();
  });
});

describe('resolveSpacingEditCropId', () => {
  it('returns the crop itself when it has no general Kultur', () => {
    expect(resolveSpacingEditCropId({ id: 5, general_crop: null })).toBe(5);
  });

  it('points a Sorte that inherits spacing to its general Kultur', () => {
    expect(resolveSpacingEditCropId({ id: 7, general_crop: 3, row_spacing_cm: 30 })).toBe(3);
  });

  it('keeps a Sorte whose own spacing overrides the Kultur with an unusable value', () => {
    expect(resolveSpacingEditCropId({ id: 7, general_crop: 3, distance_within_row_cm: 0 })).toBe(7);
  });
});

describe('timing windows inherited per kind', () => {
  const window = (kind: CropTimingWindow['kind'], startWeek: number, endWeek: number): CropTimingWindow => ({
    kind,
    unit: 'iso_week',
    start_month: null,
    start_decade: null,
    end_month: null,
    end_decade: null,
    start_week: startWeek,
    end_week: endWeek,
    environment: null,
  });
  const ownDirect = window('direct_sowing', 12, 16);
  const kulturHarvest = window('planting', 28, 40);
  const sorte = {
    id: 2,
    name: 'Karotte',
    variety: 'Nantaise',
    general_crop: 1,
    timing_windows: [ownDirect],
    effective_timing_windows: [
      { ...ownDirect, inherited: false },
      { ...kulturHarvest, inherited: true },
    ],
  } as Crop;

  it('lists only the kinds a Sorte inherits', () => {
    expect(buildInheritedTimingWindows(sorte)).toEqual([kulturHarvest]);
    expect(buildInheritedTimingWindows({ ...sorte, general_crop: null })).toEqual([]);
  });

  it('shows own and inherited windows together, grouped by kind', () => {
    expect(buildDisplayedTimingWindows(sorte)).toEqual([ownDirect, kulturHarvest]);
  });

  it('strips a kind that still equals its baseline, keeps a changed one', () => {
    const changedHarvest = window('planting', 30, 40);
    expect(stripTimingWindowsMatchingBaseline([ownDirect, kulturHarvest], [kulturHarvest])).toEqual([ownDirect]);
    expect(stripTimingWindowsMatchingBaseline([ownDirect, changedHarvest], [kulturHarvest]))
      .toEqual([ownDirect, changedHarvest]);
    // A kind without a baseline is the Sorte's own and always kept.
    expect(stripTimingWindowsMatchingBaseline([ownDirect], [])).toEqual([ownDirect]);
  });

  it('prefills a new Sorte with the Kultur windows', () => {
    const kultur = { id: 1, name: 'Karotte', variety: '', timing_windows: [kulturHarvest] } as Crop;
    expect(buildVarietyTimingWindowBaseline(kultur)).toEqual([kulturHarvest]);
  });

  it('inherits and strips each growing environment of a kind on its own', () => {
    const kulturTunnel = { ...window('planting', 10, 14), environment: 'polytunnel' as const };
    const ownGreenhouse = { ...window('planting', 8, 12), environment: 'greenhouse' as const };
    const sorteWithEnvironments = {
      ...sorte,
      timing_windows: [ownGreenhouse],
      effective_timing_windows: [
        { ...kulturHarvest, inherited: true },
        { ...kulturTunnel, inherited: true },
        { ...ownGreenhouse, inherited: false },
      ],
    } as Crop;
    expect(buildDisplayedTimingWindows(sorteWithEnvironments)).toEqual([kulturHarvest, kulturTunnel, ownGreenhouse]);
    // The unchanged general and tunnel windows keep inheriting; the greenhouse window is the Sorte's own.
    expect(stripTimingWindowsMatchingBaseline(
      [kulturHarvest, kulturTunnel, ownGreenhouse], [kulturHarvest, kulturTunnel],
    )).toEqual([ownGreenhouse]);
    const changedTunnel = { ...kulturTunnel, end_week: 16 };
    expect(stripTimingWindowsMatchingBaseline(
      [kulturHarvest, changedTunnel], [kulturHarvest, kulturTunnel],
    )).toEqual([changedTunnel]);
    const kultur = { id: 1, name: 'Karotte', variety: '', timing_windows: [kulturHarvest, kulturTunnel] } as Crop;
    expect(getVarietyOwnTimingWindowSource([kulturHarvest, kulturTunnel], true, kultur, 'planting')).toBeNull();
    expect(getVarietyOwnTimingWindowSource([kulturHarvest, changedTunnel], true, kultur, 'planting')).toBe('ownValue');
  });

  it('marks a kind as own only when it differs from the Kultur', () => {
    const kultur = { id: 1, name: 'Karotte', variety: '', timing_windows: [kulturHarvest] } as Crop;
    expect(getVarietyOwnTimingWindowSource([kulturHarvest], true, kultur, 'planting')).toBeNull();
    expect(getVarietyOwnTimingWindowSource([window('planting', 30, 40)], true, kultur, 'planting')).toBe('ownValue');
    expect(getVarietyOwnTimingWindowSource([], true, kultur, 'planting')).toBeNull();
    expect(getVarietyOwnTimingWindowSource([window('planting', 30, 40)], false, kultur, 'planting')).toBeNull();
  });
});
