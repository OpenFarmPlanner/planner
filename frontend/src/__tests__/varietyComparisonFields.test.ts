import { describe, it, expect } from 'vitest';
import { comparisonFieldLabelKey, getComparisonCellValue, getVaryingComparisonFields } from '../crops/varietyComparisonFields';
import type { Crop } from '../api/types';
import { testMeasurements } from './helpers/measurements';

const t = (key: string): string => key;
const cropCrop: Crop = { id: 99, name: 'Carrot', variety: '' };

describe('getVaryingComparisonFields', () => {
  it('returns no columns for fewer than two varieties', () => {
    const single: Crop = { id: 1, name: 'Carrot', variety: 'Nantes', row_spacing_cm: 30 };
    expect(getVaryingComparisonFields([single], cropCrop, testMeasurements())).toEqual([]);
    expect(getVaryingComparisonFields([], cropCrop, testMeasurements())).toEqual([]);
  });

  it('excludes a field when every variety agrees, including when all are empty', () => {
    const nantes: Crop = { id: 1, name: 'Carrot', variety: 'Nantes', row_spacing_cm: 30 };
    const bolero: Crop = { id: 2, name: 'Carrot', variety: 'Bolero', row_spacing_cm: 30 };
    const rodelika: Crop = { id: 3, name: 'Carrot', variety: 'Rodelika' };

    const fieldIds = getVaryingComparisonFields([nantes, bolero], cropCrop, testMeasurements()).map((field) => field.id);
    expect(fieldIds).not.toContain('rowSpacing');
    expect(getVaryingComparisonFields([nantes, rodelika], cropCrop, testMeasurements()).map((field) => field.id)).not.toContain('growthDurationDays');
  });

  describe('growth durations (#3500)', () => {
    const growthColumns = (varieties: Crop[], species: Crop) => getVaryingComparisonFields(varieties, species, testMeasurements())
      .filter((field) => field.labelKey.includes('growthDuration'))
      .map((field) => [
        comparisonFieldLabelKey(field, varieties, species),
        ...varieties.map((variety) => getComparisonCellValue(variety, species, field, t, testMeasurements())),
      ]);
    const nantes = { id: 1, name: 'Carrot', variety: 'Nantes', growth_duration_pre_cultivation_days: 52, growth_duration_direct_sowing_days: 66 } as Crop;
    const bolero = { id: 2, name: 'Carrot', variety: 'Bolero', growth_duration_pre_cultivation_days: 60, growth_duration_direct_sowing_days: null } as Crop;

    it('compares each cultivation type on its own, with the inherited value', () => {
      const species: Crop = { ...cropCrop, cultivation_types: ['pre_cultivation', 'direct_sowing'], growth_duration_direct_sowing_days: 70 };
      expect(growthColumns([nantes, bolero], species)).toEqual([
        ['form.growthDurationPreCultivationDays', '52 detail.units.days', '60 detail.units.days'],
        ['form.growthDurationDirectSowingDays', '66 detail.units.days', '70 detail.units.days'],
      ]);
    });

    it('names no cultivation type and no unused duration when only one type occurs', () => {
      const species: Crop = { ...cropCrop, cultivation_types: ['pre_cultivation'], growth_duration_direct_sowing_days: 70 };
      expect(growthColumns([nantes, bolero], species)).toEqual([
        ['form.growthDurationDays', '52 detail.units.days', '60 detail.units.days'],
      ]);
    });

    it('compares the one growth duration of library entries', () => {
      const species: Crop = { ...cropCrop, cultivation_types: ['pre_cultivation', 'direct_sowing'], growth_duration_days: 80 };
      const entry = { id: 3, name: 'Carrot', variety: 'Nantes', growth_duration_days: 60 } as Crop;
      expect(growthColumns([entry, { id: 4, name: 'Carrot', variety: 'Bolero' }], species)).toEqual([
        ['form.growthDurationDays', '60 detail.units.days', '80 detail.units.days'],
      ]);
    });
  });

  it('excludes a field when varieties disagree on their own value but resolve to the same inherited crop value', () => {
    const cropWithSpacing: Crop = { ...cropCrop, row_spacing_cm: 30 };
    // Costata has an explicit own value equal to the crop's; the other
    // variety has no own value and therefore inherits the same crop value —
    // effectively identical, so the column should not appear.
    const costata: Crop = { id: 1, name: 'Zucchini', variety: 'Costata Romanesco', row_spacing_cm: 30 };
    const test: Crop = { id: 2, name: 'Zucchini', variety: 'test' };

    const fieldIds = getVaryingComparisonFields([costata, test], cropWithSpacing, testMeasurements()).map((field) => field.id);
    expect(fieldIds).not.toContain('rowSpacing');
  });

  it('includes a field when at least two varieties disagree, even if others are empty', () => {
    const nantes: Crop = { id: 1, name: 'Carrot', variety: 'Nantes', row_spacing_cm: 30 };
    const bolero: Crop = { id: 2, name: 'Carrot', variety: 'Bolero', row_spacing_cm: 40 };
    const rodelika: Crop = { id: 3, name: 'Carrot', variety: 'Rodelika' };

    const fieldIds = getVaryingComparisonFields([nantes, bolero, rodelika], cropCrop, testMeasurements()).map((field) => field.id);
    expect(fieldIds).toContain('rowSpacing');
  });

  it('includes a field when one variety has an explicit value equal to the crop, but the other overrides it', () => {
    const cropWithSpacing: Crop = { ...cropCrop, row_spacing_cm: 30 };
    const costata: Crop = { id: 1, name: 'Zucchini', variety: 'Costata Romanesco', row_spacing_cm: 30 };
    const test: Crop = { id: 2, name: 'Zucchini', variety: 'test', row_spacing_cm: 40 };

    const fieldIds = getVaryingComparisonFields([costata, test], cropWithSpacing, testMeasurements()).map((field) => field.id);
    expect(fieldIds).toContain('rowSpacing');
  });

  it('diffs array-valued fields (cultivation types) structurally', () => {
    const nantes: Crop = { id: 1, name: 'Carrot', variety: 'Nantes', cultivation_types: ['pre_cultivation'] };
    const bolero: Crop = { id: 2, name: 'Carrot', variety: 'Bolero', cultivation_types: ['direct_sowing'] };

    expect(getVaryingComparisonFields([nantes, bolero], cropCrop, testMeasurements()).map((field) => field.id)).toContain('cultivationType');
  });

});

describe('seedSafetyMargin (cultivation-type-dependent field)', () => {
  // Regression: Costata Romanesco has its own pre-cultivation-specific
  // safety value equal to the crop's; "test" has no own safety value at all
  // and inherits the crop's pre-cultivation value too — both are effectively
  // 20%, so the column must not appear, and neither cell may fall back to
  // the (irrelevant, still-empty/zero) general safety field.
  const cropWithPreCultivationSafety: Crop = {
    ...cropCrop,
    cultivation_types: ['pre_cultivation'],
    sowing_calculation_safety_percent_pre_cultivation: 20,
  };
  const costata: Crop = {
    id: 1,
    name: 'Zucchini',
    variety: 'Costata Romanesco',
    cultivation_types: ['pre_cultivation'],
    sowing_calculation_safety_percent_pre_cultivation: 20,
  };
  const testVariety: Crop = { id: 2, name: 'Zucchini', variety: 'test' };

  it('does not show a column when both varieties resolve to the same cultivation-type-specific value', () => {
    const fieldIds = getVaryingComparisonFields([costata, testVariety], cropWithPreCultivationSafety, testMeasurements()).map((field) => field.id);
    expect(fieldIds).not.toContain('seedSafetyMargin');
  });

  it('renders the cultivation-type-specific value for a variety with its own override', () => {
    const varyingCrop: Crop = { ...cropWithPreCultivationSafety, sowing_calculation_safety_percent_pre_cultivation: 15 };
    const [field] = getVaryingComparisonFields([costata, testVariety], varyingCrop, testMeasurements());
    expect(getComparisonCellValue(costata, varyingCrop, field, t, testMeasurements('metric', 'de-DE'))).toBe('20 detail.units.percent');
  });

  it('falls back to the crop\'s cultivation-type-specific value, not the unrelated general field, for a variety with no own value', () => {
    const varyingCrop: Crop = { ...cropWithPreCultivationSafety, sowing_calculation_safety_percent_pre_cultivation: 15 };
    const [field] = getVaryingComparisonFields([costata, testVariety], varyingCrop, testMeasurements());
    expect(getComparisonCellValue(testVariety, varyingCrop, field, t, testMeasurements('metric', 'de-DE'))).toBe('15 detail.units.percent');
  });

  it('uses the direct-sowing-specific value when that is the effective cultivation type', () => {
    const directCrop: Crop = {
      ...cropCrop,
      cultivation_types: ['direct_sowing'],
      sowing_calculation_safety_percent_direct: 12,
    };
    const direct: Crop = { id: 3, name: 'Karotte', variety: 'Nantaise', cultivation_types: ['direct_sowing'], sowing_calculation_safety_percent_direct: 8 };
    const inheriting: Crop = { id: 4, name: 'Karotte', variety: 'Rodelika' };

    const [field] = getVaryingComparisonFields([direct, inheriting], directCrop, testMeasurements());
    expect(getComparisonCellValue(direct, directCrop, field, t, testMeasurements('metric', 'de-DE'))).toBe('8 detail.units.percent');
    expect(getComparisonCellValue(inheriting, directCrop, field, t, testMeasurements('metric', 'de-DE'))).toBe('12 detail.units.percent');
  });
});

describe('getComparisonCellValue', () => {
  const [rowSpacingField] = getVaryingComparisonFields([
    { id: 1, name: 'Carrot', variety: 'Nantes', row_spacing_cm: 30 },
    { id: 2, name: 'Carrot', variety: 'Bolero', row_spacing_cm: 40 },
  ], cropCrop, testMeasurements());

  it('formats a stored expected yield with up to three decimals without trailing zeros', () => {
    const parent: Crop = { ...cropCrop, harvest_method: 'per_sqm', expected_yield: 11.369 };
    const inherited: Crop = { id: 1, name: 'Carrot', variety: 'Nantes' };
    const small: Crop = { id: 2, name: 'Carrot', variety: 'Bolero', expected_yield: 0.004 };
    const [yieldField] = getVaryingComparisonFields([inherited, small], parent, testMeasurements());
    expect(yieldField.id).toBe('expectedYield');
    expect(getComparisonCellValue(inherited, parent, yieldField, t, testMeasurements('metric', 'de-DE'))).toBe('11,369 kg/m²');
    expect(getComparisonCellValue(small, parent, yieldField, t, testMeasurements('metric', 'en-US'))).toBe('0.004 kg/m²');

    const herbParent: Crop = { ...cropCrop, harvest_method: 'per_plant', expected_yield: 0.012 };
    const herbInherited: Crop = { id: 3, name: 'Thyme', variety: 'Silver' };
    const herbSmall: Crop = { id: 4, name: 'Thyme', variety: 'German Winter', expected_yield: 0.004 };
    const [herbYieldField] = getVaryingComparisonFields([herbInherited, herbSmall], herbParent, testMeasurements());
    expect(getComparisonCellValue(herbInherited, herbParent, herbYieldField, t, testMeasurements('metric', 'de-DE'))).toBe('0,012 kg');
    expect(getComparisonCellValue(herbSmall, herbParent, herbYieldField, t, testMeasurements('metric', 'de-DE'))).toBe('0,004 kg');
  });

  it('renders an em-dash when the field is empty for that variety and the crop has no value either', () => {
    const variety: Crop = { id: 3, name: 'Carrot', variety: 'Rodelika' };
    expect(getComparisonCellValue(variety, cropCrop, rowSpacingField, t, testMeasurements('metric', 'de-DE'))).toBe('—');
  });

  it('renders the formatted value when the field is set on the variety itself', () => {
    const variety: Crop = { id: 1, name: 'Carrot', variety: 'Nantes', row_spacing_cm: 30 };
    expect(getComparisonCellValue(variety, cropCrop, rowSpacingField, t, testMeasurements('metric', 'de-DE'))).toBe('30 cm');
  });

  it('falls back to the inherited crop value when the variety has no own value', () => {
    const variety: Crop = { id: 3, name: 'Carrot', variety: 'Rodelika' };
    const cropWithSpacing: Crop = { ...cropCrop, row_spacing_cm: 25 };
    expect(getComparisonCellValue(variety, cropWithSpacing, rowSpacingField, t, testMeasurements('metric', 'de-DE'))).toBe('25 cm');
  });
});
