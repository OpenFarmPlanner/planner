import { describe, it, expect } from 'vitest';
import {
  CROP_DECIMAL_FIELD_LIMITS,
  getDecimalLimitViolation,
  NON_NEGATIVE_FIELD_ERROR_KEYS,
  validateCrop,
} from '../crops/validation';
import {
  formatPackageAmountIssue,
  formatPackagePriceIssue,
  getAllSupplierEntryIssues,
  getDuplicateSupplierEntryIndexes,
  getSupplierEntryIssues,
  hasSupplierEntryIssue,
} from '../crops/supplierOfferEntries';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import deCrops from '../i18n/locales/de/crops.json';
import enCrops from '../i18n/locales/en/crops.json';
import frCrops from '../i18n/locales/fr/crops.json';
import esCrops from '../i18n/locales/es/crops.json';
import itCrops from '../i18n/locales/it/crops.json';
import ptCrops from '../i18n/locales/pt/crops.json';
import nlCrops from '../i18n/locales/nl/crops.json';

const t = (key: string) => key;
const seedRateUnitConstraints = {
  g_per_m2: { value_type: 'number' as const, step: 0.001, minimum: 0.001 },
  g_per_lfm: { value_type: 'number' as const, step: 0.001, minimum: 0.001 },
  seeds_per_m2: { value_type: 'number' as const, step: 0.001, minimum: 0.001 },
  seeds_per_lfm: { value_type: 'number' as const, step: 0.001, minimum: 0.001 },
  seeds_per_plant: { value_type: 'integer' as const, step: 1, minimum: 1 },
};

describe('validateCrop', () => {
  it('allows inheritance, empty and large health selections, and rejects invalid names', () => {
    for (const plant_health of [null, { entries: [] }, { entries: Array.from({ length: 100 }, (_, index) => ({ name: `Name ${index}` })) }]) {
      expect(validateCrop({ name: 'Synthetic', plant_health }, t, 'submit', false).isValid).toBe(true);
    }
    for (const entries of [[{ name: 'x'.repeat(201) }], [{ name: ' ' }]]) {
      expect(validateCrop({ name: 'Synthetic', plant_health: { entries } }, t, 'submit', false).errors.plant_health).toBe('plantHealth.validation');
    }
  });
  it('returns required field errors for missing mandatory values', () => {
    const result = validateCrop({}, t);

    expect(result.isValid).toBe(false);
    expect(result.errors.name).toBe('form.nameRequired');
    expect(result.errors.variety).toBe('form.varietyRequired');
    expect(result.errors.supplier).toBeUndefined();
    expect(result.errors.growth_duration_days).toBeUndefined();
    expect(result.errors.harvest_duration_days).toBeUndefined();
    expect(result.errors.propagation_duration_days).toBeUndefined();
  });

  it('does not require variety for a crop-level entry when requireVariety is false', () => {
    const result = validateCrop({ name: 'Karotte' }, t, 'submit', false);

    expect(result.isValid).toBe(true);
    expect(result.errors.variety).toBeUndefined();
  });

  it('accepts unset and in-range whole rotation years, including explicit zero', () => {
    for (const rotation_break_years of [undefined, null, 0, 4, 2147483647]) {
      expect(validateCrop({ name: 'Synthetic', rotation_break_years }, t, 'submit', false).isValid).toBe(true);
    }
    for (const rotation_break_years of [-1, 4.5, 2147483648]) {
      expect(validateCrop({ name: 'Synthetic', rotation_break_years }, t, 'submit', false)
        .errors.rotation_break_years).toBe('form.rotationBreakYearsError');
    }
  });

  it('still requires name even when requireVariety is false', () => {
    const result = validateCrop({}, t, 'submit', false);

    expect(result.isValid).toBe(false);
    expect(result.errors.name).toBe('form.nameRequired');
    expect(result.errors.variety).toBeUndefined();
  });

  it('validates seed rate value/unit dependencies and positive amount', () => {
    const missingUnit = validateCrop(
      { name: 'Karotte', variety: 'Nantaise', supplier: { id: 1, name: 'Test' } as unknown, cultivation_types: ['direct_sowing'], growth_duration_days: 10, harvest_duration_days: 5, propagation_duration_days: 2, seed_rate_direct_value: 1 },
      t
    );
    expect(missingUnit.errors.seed_rate_direct_unit).toBe('form.seedRateUnitRequired');

    const nonPositive = validateCrop(
      { name: 'Karotte', variety: 'Nantaise', supplier: { id: 1, name: 'Test' } as unknown, cultivation_types: ['direct_sowing'], growth_duration_days: 10, harvest_duration_days: 5, propagation_duration_days: 2, seed_rate_direct_value: 0, seed_rate_direct_unit: 'g_per_m2' },
      t
    );
    expect(nonPositive.errors.seed_rate_direct_value).toBe('form.seedRateValueRequired');
    
  });

  it('allows clearing seed rate amount while keeping unit and safety values', () => {
    const result = validateCrop(
      {
        name: 'Karotte',
        variety: 'Nantaise',
        cultivation_types: ['direct_sowing', 'pre_cultivation'],
        seed_rate_direct_value: null,
        seed_rate_direct_unit: 'g_per_m2',
        sowing_calculation_safety_percent_direct: 10,
        seed_rate_pre_cultivation_value: null,
        seed_rate_pre_cultivation_unit: 'g_per_m2',
        sowing_calculation_safety_percent_pre_cultivation: 10,
        thousand_kernel_weight_g: 3.5,
      },
      t
    );

    expect(result.errors.seed_rate_direct_value).toBeUndefined();
    expect(result.errors.seed_rate_direct_unit).toBeUndefined();
    expect(result.errors.seed_rate_pre_cultivation_value).toBeUndefined();
    expect(result.errors.seed_rate_pre_cultivation_unit).toBeUndefined();
  });

  it('accepts small seed rate values with three decimal places', () => {
    const result = validateCrop(
      {
        name: 'Karotte',
        variety: 'Nantaise',
        cultivation_types: ['direct_sowing', 'pre_cultivation'],
        seed_rate_direct_value: 0.014,
        seed_rate_direct_unit: 'g_per_m2',
        seed_rate_pre_cultivation_value: 0.125,
        seed_rate_pre_cultivation_unit: 'g_per_m2',
      },
      t
    );

    expect(result.errors.seed_rate_direct_value).toBeUndefined();
    expect(result.errors.seed_rate_pre_cultivation_value).toBeUndefined();
  });

  it('rejects fractional seed rate values when the selected unit requires whole numbers', () => {
    const result = validateCrop(
      {
        name: 'Aubergine',
        variety: 'Nala',
        cultivation_types: ['pre_cultivation'],
        seed_rate_pre_cultivation_value: 1.1,
        seed_rate_pre_cultivation_unit: 'seeds_per_plant',
      },
      t,
      'submit',
      true,
      seedRateUnitConstraints,
    );

    expect(result.errors.seed_rate_pre_cultivation_value).toBe('form.seedRateValueWholeNumberRequired');
  });

  it('keeps empty seed rate partner fields neutral during live validation', () => {
    const emptyAmountWithUnit = validateCrop(
      {
        name: 'Karotte',
        variety: 'Nantaise',
        cultivation_types: ['direct_sowing'],
        seed_rate_direct_unit: 'g_per_m2',
      },
      t,
      'live'
    );
    expect(emptyAmountWithUnit.errors.seed_rate_direct_value).toBeUndefined();

    const amountWithoutUnit = validateCrop(
      {
        name: 'Karotte',
        variety: 'Nantaise',
        cultivation_types: ['direct_sowing'],
        seed_rate_direct_value: 3,
      },
      t,
      'live'
    );
    expect(amountWithoutUnit.errors.seed_rate_direct_unit).toBeUndefined();

    const nonPositive = validateCrop(
      {
        name: 'Karotte',
        variety: 'Nantaise',
        cultivation_types: ['direct_sowing'],
        seed_rate_direct_value: 0,
      },
      t,
      'live'
    );
    expect(nonPositive.errors.seed_rate_direct_value).toBe('form.seedRateValueRequired');
  });

  it('accepts direct sowing without propagation duration', () => {
    const result = validateCrop(
      {
        name: 'Radies',
        variety: 'Saxa',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_type: 'direct_sowing',
        growth_duration_days: 20,
        harvest_duration_days: 10,
      },
      t
    );

    expect(result.errors.propagation_duration_days).toBeUndefined();
  });

  it('does not require hidden method fields', () => {
    const result = validateCrop(
      {
        name: 'Spinat',
        variety: 'Matador',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_types: ['direct_sowing'],
        seed_rate_pre_cultivation_unit: 'g_per_m2',
      },
      t
    );

    expect(result.errors.seed_rate_pre_cultivation_value).toBeUndefined();
  });

  it('rejects negative numeric values including string inputs', () => {
    const result = validateCrop(
      {
        name: 'Tomate',
        variety: 'Harzfeuer',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_type: 'pre_cultivation',
        growth_duration_days: '-1' as never,
        growth_duration_pre_cultivation_days: '-1' as never,
        growth_duration_direct_sowing_days: -1,
        harvest_duration_days: -2,
        propagation_duration_days: '-3' as never,
        expected_yield: '-4' as never,
        distance_within_row_cm: -5,
        row_spacing_cm: '-6' as never,
        sowing_depth_cm: -7,
        sowing_calculation_safety_percent: '-8' as never,
      },
      t
    );

    expect(result.errors.growth_duration_days).toBe('form.growthDurationDaysError');
    expect(result.errors.growth_duration_pre_cultivation_days).toBe('form.growthDurationDaysError');
    expect(result.errors.growth_duration_direct_sowing_days).toBe('form.growthDurationDaysError');
    expect(result.errors.harvest_duration_days).toBe('form.harvestDurationDaysError');
    expect(result.errors.propagation_duration_days).toBe('form.propagationDurationDaysError');
    expect(result.errors.expected_yield).toBe('form.expectedYieldError');
    expect(result.errors.distance_within_row_cm).toBe('form.distanceWithinRowCmError');
    expect(result.errors.row_spacing_cm).toBe('form.rowSpacingCmError');
    expect(result.errors.sowing_depth_cm).toBe('form.sowingDepthCmError');
    expect(result.errors.sowing_calculation_safety_percent).toBe('form.sowingCalculationSafetyPercentError');
  });

  it('accepts a safety margin above 100 percent and only rejects negative ones', () => {
    const base = {
      name: 'Karotte', variety: 'Nantaise', supplier: { id: 1, name: 'Test' } as unknown,
      cultivation_type: 'direct_sowing', growth_duration_days: 15, harvest_duration_days: 8,
    };
    const accepted = validateCrop({
      ...base,
      sowing_calculation_safety_percent: 150,
      sowing_calculation_safety_percent_direct: 250,
      sowing_calculation_safety_percent_pre_cultivation: 1000,
    } as never, t);
    expect(accepted.errors.sowing_calculation_safety_percent).toBeUndefined();
    expect(accepted.errors.sowing_calculation_safety_percent_direct).toBeUndefined();
    expect(accepted.errors.sowing_calculation_safety_percent_pre_cultivation).toBeUndefined();

    const rejected = validateCrop({ ...base, sowing_calculation_safety_percent_direct: -1 } as never, t);
    expect(rejected.errors.sowing_calculation_safety_percent_direct).toBeDefined();
  });

  it('validates display color format and yield unit dependency', () => {
    const invalidColor = validateCrop(
      {
        name: 'Salat',
        variety: 'Lollo Rosso',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_type: 'pre_cultivation',
        growth_duration_days: 15,
        harvest_duration_days: 8,
        propagation_duration_days: 4,
        display_color: '#12ZZ00',
      },
      t
    );
    expect(invalidColor.errors.display_color).toBe('form.displayColorError');

    const requiresMethod = validateCrop(
      {
        name: 'Salat',
        variety: 'Lollo Rosso',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_type: 'pre_cultivation',
        growth_duration_days: 15,
        harvest_duration_days: 8,
        propagation_duration_days: 4,
        expected_yield: 2,
      },
      t
    );
    expect(requiresMethod.errors.harvest_method).toBe('form.yieldUnitRequired');

    const withMethod = validateCrop(
      {
        name: 'Salat',
        variety: 'Lollo Rosso',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_type: 'pre_cultivation',
        growth_duration_days: 15,
        harvest_duration_days: 8,
        propagation_duration_days: 4,
        expected_yield: 2,
        harvest_method: 'per_sqm',
        display_color: '#12aa00',
      },
      t
    );
    expect(withMethod.isValid).toBe(true);
    expect(withMethod.errors).toEqual({});
  });

  it('accepts string numeric values when non-negative', () => {
    const result = validateCrop(
      {
        name: 'Fenchel',
        variety: 'Fino',
        supplier: { id: 1, name: 'Test' } as unknown,
        cultivation_type: 'pre_cultivation',
        growth_duration_days: '12' as never,
        harvest_duration_days: '7' as never,
        propagation_duration_days: '3' as never,
      },
      t
    );

    expect(result.isValid).toBe(true);
    expect(result.errors).toEqual({});
  });


  it('accepts existing seed package sizes provided as strings (including comma decimals)', () => {
    const result = validateCrop(
      {
        name: 'Möhre',
        variety: 'Rodelika',
        supplier: { id: 1, name: 'Test' } as unknown,
        seed_packages: [
          { size_value: '0.2', size_unit: 'g' } as unknown,
          { size_value: '4,6', size_unit: 'g' } as unknown,
        ],
      },
      t
    );

    expect(result.errors['seed_packages.0.size_value']).toBeUndefined();
    expect(result.errors['seed_packages.1.size_value']).toBeUndefined();
  });


});

describe('sowing depth range', () => {
  it('rejects a lower bound above the upper bound and accepts one depth', () => {
    const base = { name: 'Möhre', cultivation_type: 'direct_sowing' as const };
    expect(validateCrop({ ...base, sowing_depth_cm: 3, sowing_depth_max_cm: 2 }, t).errors.sowing_depth_max_cm)
      .toBe('form.sowingDepthRangeError');
    expect(validateCrop({ ...base, sowing_depth_cm: 2, sowing_depth_max_cm: 2 }, t).errors.sowing_depth_max_cm)
      .toBeUndefined();
    expect(validateCrop({ ...base, sowing_depth_cm: 2, sowing_depth_max_cm: null }, t).errors.sowing_depth_max_cm)
      .toBeUndefined();
  });
});

describe('negative value messages against the real locale files', () => {
  const bundles: Record<string, { form: Record<string, string> }> = {
    de: deCrops, en: enCrops, fr: frCrops, es: esCrops, it: itCrops, pt: ptCrops, nl: nlCrops,
  };
  const realT = (lang: string) => ((key: string) => bundles[lang].form[key.replace(/^form\./, '')] ?? `MISSING:${key}`) as never;

  it('resolves every field to its own existing message in all languages', () => {
    const draft: Record<string, number> = {};
    for (const field of Object.keys(NON_NEGATIVE_FIELD_ERROR_KEYS)) draft[field] = -1;
    for (const lang of Object.keys(bundles)) {
      const { errors } = validateCrop({ name: 'X', ...draft } as never, realT(lang), 'submit', false);
      for (const [field, key] of Object.entries(NON_NEGATIVE_FIELD_ERROR_KEYS)) {
        expect(errors[field], `${lang} ${field}`).toBe(bundles[lang].form[key.replace('form.', '')]);
        expect(errors[field]).toBeTruthy();
        expect(errors[field]).not.toBe(bundles[lang].form.growthDurationDaysError);
      }
    }
  });

  it('shows the German safety margin message for direct sowing and transplanting', () => {
    const { errors } = validateCrop({
      name: 'X',
      sowing_calculation_safety_percent_direct: -1,
      sowing_calculation_safety_percent_pre_cultivation: -1,
    } as never, realT('de'), 'submit', false);
    expect(errors.sowing_calculation_safety_percent_direct).toBe('Sicherheitszuschlag darf nicht negativ sein');
    expect(errors.sowing_calculation_safety_percent_pre_cultivation).toBe('Sicherheitszuschlag darf nicht negativ sein');
  });

  it('keeps 0 and 150 percent valid and the thousand-kernel weight message', () => {
    const ok = validateCrop({
      name: 'X', sowing_calculation_safety_percent_direct: 0,
      sowing_calculation_safety_percent_pre_cultivation: 150,
    } as never, realT('de'), 'submit', false);
    expect(ok.isValid).toBe(true);
    expect(validateCrop({ name: 'X', thousand_kernel_weight_g: -1 } as never, realT('de'), 'submit', false)
      .errors.thousand_kernel_weight_g).toBe(deCrops.form.thousandKernelWeightError);
  });
});

describe('shared crop decimal limits (#2804, #2568, #2837)', () => {
  it('detects max_whole_digits and max_decimal_places including scientific notation and edge values', () => {
    expect(getDecimalLimitViolation(null, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(undefined, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(0, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(1.23, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(1.234, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation('1,234', CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(0.012, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation('0,004', CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(99999999.999, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBeNull();
    expect(getDecimalLimitViolation(1.2345, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBe('max_decimal_places');
    expect(getDecimalLimitViolation('1,2345', CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBe('max_decimal_places');
    expect(getDecimalLimitViolation(1e-7, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBe('max_decimal_places');
    expect(getDecimalLimitViolation(123456789, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBe('max_whole_digits');
    expect(getDecimalLimitViolation(1e21, CROP_DECIMAL_FIELD_LIMITS.expected_yield)).toBe('max_whole_digits');

    expect(getDecimalLimitViolation(4.2, CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBeNull();
    expect(getDecimalLimitViolation(4.23, CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBeNull();
    expect(getDecimalLimitViolation('4.50', CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBeNull();
    expect(getDecimalLimitViolation(9999.99, CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBeNull();
    expect(getDecimalLimitViolation(4.234, CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBe('max_decimal_places');
    expect(getDecimalLimitViolation('4,234', CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBe('max_decimal_places');
    expect(getDecimalLimitViolation('4.234', CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBe('max_decimal_places');
    expect(getDecimalLimitViolation(10000, CROP_DECIMAL_FIELD_LIMITS.thousand_kernel_weight_g)).toBe('max_whole_digits');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'localizes expected_yield and thousand_kernel_weight_g limit errors in %s',
    async (language) => {
      await loadLanguages([language]);
      const fixedT = i18n.getFixedT(language, ['crops', 'common']);
      const maxYieldDecimals = fixedT('common:validation.maxDecimalPlaces', { limit: 3 });
      const maxWeightDecimals = fixedT('common:validation.maxDecimalPlaces', { limit: 2 });
      const tooLarge = fixedT('common:validation.numberTooLarge');

      expect(maxYieldDecimals).toContain('3');
      expect(maxYieldDecimals).not.toContain('{{');
      expect(maxWeightDecimals).toContain('2');
      expect(maxWeightDecimals).not.toContain('{{');
      expect(tooLarge).not.toBe('validation.numberTooLarge');

      for (const mode of ['live', 'submit'] as const) {
        const yieldDecimals = validateCrop(
          { name: 'Rote Bete', variety: 'Robuschka', harvest_method: 'per_sqm', expected_yield: 1.2345 },
          fixedT,
          mode,
        );
        expect(yieldDecimals.isValid).toBe(false);
        expect(yieldDecimals.errors.expected_yield).toBe(maxYieldDecimals);

        const yieldTooLarge = validateCrop(
          { name: 'Rote Bete', variety: 'Robuschka', harvest_method: 'per_sqm', expected_yield: 123456789 },
          fixedT,
          mode,
        );
        expect(yieldTooLarge.isValid).toBe(false);
        expect(yieldTooLarge.errors.expected_yield).toBe(tooLarge);

        const weightDecimals = validateCrop(
          { name: 'Rote Bete', variety: 'Robuschka', thousand_kernel_weight_g: 4.234 },
          fixedT,
          mode,
        );
        expect(weightDecimals.isValid).toBe(false);
        expect(weightDecimals.errors.thousand_kernel_weight_g).toBe(maxWeightDecimals);

        const weightTooLarge = validateCrop(
          { name: 'Rote Bete', variety: 'Robuschka', thousand_kernel_weight_g: 10000 },
          fixedT,
          mode,
        );
        expect(weightTooLarge.isValid).toBe(false);
        expect(weightTooLarge.errors.thousand_kernel_weight_g).toBe(tooLarge);
      }

      // Valid values (three decimals on expected_yield, two on TKW, zero yield, cleared) pass without decimal-limit errors.
      for (const draft of [
        { name: 'Rote Bete', harvest_method: 'per_sqm' as const, expected_yield: 1.234, thousand_kernel_weight_g: 4.23 },
        { name: 'Thymian', harvest_method: 'per_plant' as const, expected_yield: 0.012, thousand_kernel_weight_g: 0.25 },
        { name: 'Oregano', harvest_method: 'per_plant' as const, expected_yield: 0.004, thousand_kernel_weight_g: 4.2 },
        { name: 'Rote Bete', harvest_method: 'per_sqm' as const, expected_yield: 0, thousand_kernel_weight_g: 4.2 },
        { name: 'Rote Bete', expected_yield: undefined, thousand_kernel_weight_g: undefined },
      ]) {
        const result = validateCrop(draft, fixedT, 'submit', false);
        expect(result.isValid).toBe(true);
        expect(result.errors.expected_yield).toBeUndefined();
        expect(result.errors.thousand_kernel_weight_g).toBeUndefined();
      }
    },
  );
});

describe('supplier offer entry validation (#2805)', () => {
  const baseOffer = {
    supplier_id: 1,
    package_currency: 'EUR',
    packaging_sizes: [
      { size_value: 10, size_unit: 'g' as const, price: 3.5 },
      { size_value: 50, size_unit: 'g' as const, price: null },
    ],
  };

  it('validates germination_rate bounds (0..100)', () => {
    for (const rate of [null, undefined, 0, 50, 85.5, 100]) {
      const issues = getSupplierEntryIssues({ ...baseOffer, germination_rate: rate });
      expect(issues.germinationRateInvalid).toBe(false);
      expect(hasSupplierEntryIssue(issues, 'live')).toBe(false);
      expect(hasSupplierEntryIssue(issues, 'submit')).toBe(false);
    }

    for (const rate of [-0.1, -5, 100.1, 120, Number.NaN, Number.POSITIVE_INFINITY]) {
      const issues = getSupplierEntryIssues({ ...baseOffer, germination_rate: rate });
      expect(issues.germinationRateInvalid).toBe(true);
      expect(hasSupplierEntryIssue(issues, 'live')).toBe(true);
      expect(hasSupplierEntryIssue(issues, 'submit')).toBe(true);
    }
  });

  it('rejects empty, zero, negative, and duplicate priced package amounts while allowing valid decimals', () => {
    const validDecimal = getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [
        { size_value: 2.25, size_unit: 'g', price: 1.999 },
        { size_value: 100, size_unit: 'seeds', price: 0 },
        { size_value: 50, size_unit: 'g', price: null },
      ],
    });
    expect(hasSupplierEntryIssue(validDecimal, 'submit')).toBe(false);

    const clearedPriced = getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [{ size_value: null, size_unit: 'g', price: 3.5 }],
    });
    expect(clearedPriced.packages[0].amount).toBe('required');
    expect(hasSupplierEntryIssue(clearedPriced, 'live')).toBe(false);
    expect(hasSupplierEntryIssue(clearedPriced, 'submit')).toBe(true);

    const clearedUnpriced = getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [{ size_value: null, size_unit: 'g', price: null }],
    });
    expect(clearedUnpriced.packages[0].amount).toBe('required');
    expect(hasSupplierEntryIssue(clearedUnpriced, 'submit')).toBe(true);

    for (const badSize of [0, -1, -0.5]) {
      const issues = getSupplierEntryIssues({
        ...baseOffer,
        packaging_sizes: [{ size_value: badSize, size_unit: 'g', price: null }],
      });
      expect(issues.packages[0].amount).toBe('positive');
      expect(hasSupplierEntryIssue(issues, 'live')).toBe(true);
    }

    const duplicatePriced = getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [
        { size_value: 10, size_unit: 'g', price: 3.5 },
        { size_value: 10, size_unit: 'g', price: null },
      ],
    });
    expect(duplicatePriced.packages[0].amount).toBe('duplicate');
    expect(duplicatePriced.packages[1].amount).toBe('duplicate');
    expect(hasSupplierEntryIssue(duplicatePriced, 'live')).toBe(true);

    // Same amount with a different unit is distinct and valid.
    const differentUnits = getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [
        { size_value: 10, size_unit: 'g', price: 3.5 },
        { size_value: 10, size_unit: 'seeds', price: 2 },
      ],
    });
    expect(hasSupplierEntryIssue(differentUnits, 'submit')).toBe(false);
  });

  it('enforces backend package price bounds and four-decimal precision', () => {
    for (const price of [null, undefined, 0, '0.0000', 1.999, 1.9999, '3.5000', 99999999.9999]) {
      const issues = getSupplierEntryIssues({
        ...baseOffer,
        packaging_sizes: [{ size_value: 10, size_unit: 'g', price }],
      });
      expect(issues.packages[0].price, String(price)).toBeUndefined();
    }

    expect(getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [{ size_value: 10, size_unit: 'g', price: -0.01 }],
    }).packages[0].price).toBe('negative');

    expect(getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [{ size_value: 10, size_unit: 'g', price: 123456789012 }],
    }).packages[0].price).toBe('max_whole_digits');

    expect(getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [{ size_value: 10, size_unit: 'g', price: 100000000 }],
    }).packages[0].price).toBe('max_whole_digits');

    expect(getSupplierEntryIssues({
      ...baseOffer,
      packaging_sizes: [{ size_value: 10, size_unit: 'g', price: 1.99995 }],
    }).packages[0].price).toBe('max_decimal_places');
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'formats all supplier-offer validation messages in %s without missing keys',
    async (language) => {
      await loadLanguages([language]);
      const fixedT = i18n.getFixedT(language, ['crops', 'common']);

      const requiredMsg = formatPackageAmountIssue('required', fixedT);
      const positiveMsg = formatPackageAmountIssue('positive', fixedT);
      const duplicateMsg = formatPackageAmountIssue('duplicate', fixedT);
      const negativePriceMsg = formatPackagePriceIssue('negative', fixedT);
      const tooLargePriceMsg = formatPackagePriceIssue('max_whole_digits', fixedT);
      const maxDecimalPriceMsg = formatPackagePriceIssue('max_decimal_places', fixedT);
      const invalidPriceMsg = formatPackagePriceIssue('invalid', fixedT);

      for (const msg of [
        requiredMsg,
        positiveMsg,
        duplicateMsg,
        negativePriceMsg,
        tooLargePriceMsg,
        maxDecimalPriceMsg,
        invalidPriceMsg,
      ]) {
        expect(msg).toBeTruthy();
        expect(msg).not.toMatch(/^(?:form\.|common:|validation\.)/);
        expect(msg).not.toContain('{{');
      }
      expect(negativePriceMsg).toContain('0');
      expect(maxDecimalPriceMsg).toContain('4');
    },
  );

  it('detects duplicate suppliers across rows by id or normalized name in submit mode only', () => {
    const duplicateIds = getAllSupplierEntryIssues([
      { supplier_id: 1, packaging_sizes: [] },
      { supplier_id: 2, packaging_sizes: [] },
      { supplier: { id: 1, name: 'Reinsaat' }, packaging_sizes: [] },
    ]);
    expect(duplicateIds.map((entry) => entry.duplicateSupplier)).toEqual([false, false, true]);
    expect(hasSupplierEntryIssue(duplicateIds[2], 'live')).toBe(false);
    expect(hasSupplierEntryIssue(duplicateIds[2], 'submit')).toBe(true);

    const duplicateNames = getDuplicateSupplierEntryIndexes([
      { supplier_name_input: 'Reinsaat', packaging_sizes: [] },
      { supplier_name_input: '  reinsaat  ', packaging_sizes: [] },
      { packaging_sizes: [] },
      { packaging_sizes: [] },
    ]);
    expect([...duplicateNames]).toEqual([1]);

    const againstExisting = getAllSupplierEntryIssues(
      [
        { supplier_id: 2, packaging_sizes: [] },
        { supplier_id: 3, packaging_sizes: [] },
        { supplier_name_input: '  bingenheimer  ', packaging_sizes: [] },
      ],
      [
        { id: 10, supplier: { id: 2, name: 'Samenhof A' }, packaging_sizes: [] },
        { id: 11, supplier_name_input: 'Bingenheimer', packaging_sizes: [] },
      ],
    );
    expect(againstExisting.map((entry) => entry.duplicateSupplier)).toEqual([true, false, true]);
  });

  it.each(SUPPORTED_LANGUAGES.map(({ code }) => code))(
    'has a non-empty errors.supplierDataDuplicate message in %s',
    async (language) => {
      await loadLanguages([language]);
      const fixedT = i18n.getFixedT(language, ['crops', 'common']);
      const msg = fixedT('errors.supplierDataDuplicate');
      expect(msg).toBeTruthy();
      expect(msg).not.toBe('errors.supplierDataDuplicate');
    },
  );
});
