import { invalidSpecificPropertyKeys } from './specificProperties';
import { GERMINATION_NUMBER_FIELDS } from './germination';
/**
 * Validation logic for CropForm.
 *
 * Exports a pure function for validating a draft crop object.
 */
import type { Crop, SeedRateUnitConstraints } from '../api/types';
import type { TFunction } from 'i18next';
import { seedRateValueViolatesConstraint } from './seedRateConstraints';
import { isTimingWindowComplete } from './timingWindows';
import { splitAnnualHarvestWindow } from './annualHarvestWindow';
import { parseMonthDay } from '../utils/monthDay';

export interface ValidationResult {
  isValid: boolean;
  errors: Record<string, string>;
}

export type CropValidationMode = 'live' | 'submit';

export function isValidRotationBreakYears(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 2147483647;
}

const toNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().replace(',', '.');
    if (!normalized) {
      return null;
    }
    const parsed = Number(normalized);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

export interface DecimalFieldLimit {
  maxDigits: number;
  maxDecimalPlaces: number;
}

/**
 * Shared decimal storage limits matching the backend `Crop` / `PublicCrop`
 * `DecimalField` definitions (`backend/farm/models/crops.py`).
 */
export const CROP_DECIMAL_FIELD_LIMITS = {
  expected_yield: { maxDigits: 11, maxDecimalPlaces: 3 },
  thousand_kernel_weight_g: { maxDigits: 6, maxDecimalPlaces: 2 },
} as const satisfies Record<string, DecimalFieldLimit>;

/**
 * Keep typed fractional digits intact on blur so over-precision drafts are
 * explained inline rather than silently rounded by `Intl.NumberFormat`'s default.
 */
export const CROP_DECIMAL_INPUT_FORMAT_OPTIONS: Intl.NumberFormatOptions = {
  maximumFractionDigits: 20,
};

export type DecimalLimitViolation = 'max_whole_digits' | 'max_decimal_places';

function parseDecimalDigitCounts(value: unknown): { wholeDigits: number; decimalPlaces: number } | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return null;
    }
    raw = String(Math.abs(value));
  } else if (typeof value === 'string') {
    const normalized = value.trim().replace(',', '.').replace(/^[+-]/, '');
    if (!normalized || !/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(normalized)) {
      return null;
    }
    raw = normalized;
  } else {
    return null;
  }

  let intPart: string;
  let fracPart: string;
  const expMatch = /^([^eE]+)[eE]([+-]?\d+)$/.exec(raw);
  if (expMatch) {
    const [coeffInt, coeffFrac = ''] = expMatch[1].split('.');
    const digits = coeffInt + coeffFrac;
    const decimalIndex = coeffInt.length + Number(expMatch[2]);
    if (decimalIndex <= 0) {
      intPart = '0';
      fracPart = '0'.repeat(-decimalIndex) + digits;
    } else if (decimalIndex >= digits.length) {
      intPart = digits + '0'.repeat(decimalIndex - digits.length);
      fracPart = '';
    } else {
      intPart = digits.slice(0, decimalIndex);
      fracPart = digits.slice(decimalIndex);
    }
  } else {
    [intPart, fracPart = ''] = raw.split('.');
  }

  return {
    wholeDigits: intPart.replace(/^0+/, '').length,
    decimalPlaces: fracPart.replace(/0+$/, '').length,
  };
}

export function getDecimalLimitViolation(
  value: unknown,
  limit: DecimalFieldLimit,
): DecimalLimitViolation | null {
  const counts = parseDecimalDigitCounts(value);
  if (!counts) {
    return null;
  }
  const maxWholeDigits = limit.maxDigits - limit.maxDecimalPlaces;
  if (counts.wholeDigits > maxWholeDigits) {
    return 'max_whole_digits';
  }
  if (counts.decimalPlaces > limit.maxDecimalPlaces) {
    return 'max_decimal_places';
  }
  return null;
}

export function validateDecimalFieldLimit(
  value: unknown,
  limit: DecimalFieldLimit,
  t: TFunction,
): string | undefined {
  const violation = getDecimalLimitViolation(value, limit);
  if (violation === 'max_whole_digits') {
    return t('common:validation.numberTooLarge');
  }
  if (violation === 'max_decimal_places') {
    return t('common:validation.maxDecimalPlaces', { limit: limit.maxDecimalPlaces });
  }
  return undefined;
}

export const NON_NEGATIVE_FIELD_ERROR_KEYS = {
  expected_yield: 'form.expectedYieldError',
  distance_within_row_cm: 'form.distanceWithinRowCmError',
  row_spacing_cm: 'form.rowSpacingCmError',
  sowing_depth_cm: 'form.sowingDepthCmError',
  sowing_depth_max_cm: 'form.sowingDepthCmError',
  sowing_calculation_safety_percent: 'form.sowingCalculationSafetyPercentError',
  sowing_calculation_safety_percent_direct: 'form.sowingCalculationSafetyPercentError',
  sowing_calculation_safety_percent_pre_cultivation: 'form.sowingCalculationSafetyPercentError',
  package_size_g: 'form.packageSizeError',
} as const;

const hasValue = (value: unknown): boolean => (
  value !== null && value !== undefined && value !== ''
);

const hasUnit = (value: unknown): boolean => (
  value !== null && value !== undefined && value !== ''
);

const validateSeedRateFields = (
  draft: Partial<Crop>,
  errors: Record<string, string>,
  t: TFunction,
  mode: CropValidationMode,
  valueField: 'seed_rate_direct_value' | 'seed_rate_pre_cultivation_value',
  unitField: 'seed_rate_direct_unit' | 'seed_rate_pre_cultivation_unit',
  seedRateUnitConstraints?: Partial<SeedRateUnitConstraints> | null,
): void => {
  const value = draft[valueField];
  const unit = draft[unitField];
  const valueIsPresent = hasValue(value);
  const unitIsPresent = hasUnit(unit);

  if (!valueIsPresent) {
    return;
  }

  if (valueIsPresent && Number(value) <= 0) {
    errors[valueField] = t('form.seedRateValueRequired');
  }
  if (seedRateValueViolatesConstraint(value, unit, seedRateUnitConstraints)) {
    errors[valueField] = t('form.seedRateValueWholeNumberRequired');
  }

  if (mode !== 'submit') {
    return;
  }

  if (valueIsPresent && !unitIsPresent) {
    errors[unitField] = t('form.seedRateUnitRequired');
  }
};

/**
 * Validates a draft crop object for the form.
 *
 * @param draft - Partial crop object (form state)
 * @param t - Translation function
 * @returns ValidationResult with errors keyed by field
 */
export function validateCrop(
  draft: Partial<Crop>,
  t: TFunction,
  mode: CropValidationMode = 'submit',
  requireVariety: boolean = true,
  seedRateUnitConstraints?: Partial<SeedRateUnitConstraints> | null,
): ValidationResult {
  const errors: Record<string, string> = {};

  const window = draft.annual_harvest_window ?? '';
  const [start, end] = splitAnnualHarvestWindow(window);
  const validStart = parseMonthDay(start);
  const validEnd = parseMonthDay(end);
  if (start && !validStart) errors['annual_harvest_window.start'] = t('annualHarvest.invalidDate');
  if (end && !validEnd) errors['annual_harvest_window.end'] = t('annualHarvest.invalidDate');
  if (validStart && !end) errors['annual_harvest_window.end'] = t('annualHarvest.missingEnd');
  if (validEnd && !start) errors['annual_harvest_window.start'] = t('annualHarvest.missingStart');
  if (window && !start && !end) errors['annual_harvest_window.start'] = t('annualHarvest.invalidDate');
  const rotationBreak = draft.rotation_break_years;
  if (rotationBreak != null && !isValidRotationBreakYears(rotationBreak)) {
    errors.rotation_break_years = t('form.rotationBreakYearsError');
  }
  const delay = draft.first_harvest_delay_years;
  if (delay != null && (!Number.isInteger(delay) || delay < 0 || delay > 2147483647)) {
    errors.first_harvest_delay_years = t('annualHarvest.invalidDelay');
  }

  const cultivationTypes = draft.cultivation_types ?? (draft.cultivation_type ? [draft.cultivation_type] : []);
  const hasDirect = cultivationTypes.includes('direct_sowing');
  const hasPreCultivation = cultivationTypes.includes('pre_cultivation');

  if (hasDirect) {
    validateSeedRateFields(
      draft,
      errors,
      t,
      mode,
      'seed_rate_direct_value',
      'seed_rate_direct_unit',
      seedRateUnitConstraints,
    );
  }

  if (hasPreCultivation) {
    validateSeedRateFields(
      draft,
      errors,
      t,
      mode,
      'seed_rate_pre_cultivation_value',
      'seed_rate_pre_cultivation_unit',
      seedRateUnitConstraints,
    );
  }

  // Required fields: name always; variety only when the form is for a
  // variety-level entry (a crop-level entry is intentionally variety-less).
  if (mode === 'submit') {
    if (!draft.name) {
      errors.name = t('form.nameRequired');
    }
    if (requireVariety && !draft.variety) {
      errors.variety = t('form.varietyRequired');
    }
  }
  // Optional numeric fields with explicit error keys
  if (draft.growth_duration_days !== undefined && draft.growth_duration_days !== null && (typeof draft.growth_duration_days !== 'string' || draft.growth_duration_days !== '')) {
    const numValue = toNumber(draft.growth_duration_days);
    if (numValue !== null && numValue < 0) {
      errors.growth_duration_days = t('form.growthDurationDaysError');
    }
  }
  if (draft.harvest_duration_days !== undefined && draft.harvest_duration_days !== null && (typeof draft.harvest_duration_days !== 'string' || draft.harvest_duration_days !== '')) {
    const numValue = toNumber(draft.harvest_duration_days);
    if (numValue !== null && numValue < 0) {
      errors.harvest_duration_days = t('form.harvestDurationDaysError');
    }
  }
  if (draft.propagation_duration_days !== undefined && draft.propagation_duration_days !== null && (typeof draft.propagation_duration_days !== 'string' || draft.propagation_duration_days !== '')) {
    const numValue = toNumber(draft.propagation_duration_days);
    if (numValue !== null && numValue < 0) {
      errors.propagation_duration_days = t('form.propagationDurationDaysError');
    }
  }

  for (const field of GERMINATION_NUMBER_FIELDS) {
    const value = draft[field];
    if (value != null && (!Number.isFinite(value) || value < (field.includes('days') ? 0 : -273.15) || (field.includes('days') && !Number.isInteger(value)))) {
      errors[field] = t('germination.invalidNumber');
    }
  }
  for (const [lower, upper] of [
    ['germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'],
    ['germination_days_min', 'germination_days_max'],
    ['stratification_days_min', 'stratification_days_max'],
    ['stratification_temperature_min_c', 'stratification_temperature_max_c'],
  ] as const) {
    if (draft[lower] != null && draft[upper] != null && draft[lower] > draft[upper]) errors[upper] = t('germination.invalidRange');
  }
  if (draft.sowing_depth_cm != null && draft.sowing_depth_max_cm != null && draft.sowing_depth_cm > draft.sowing_depth_max_cm) {
    errors.sowing_depth_max_cm = t('form.sowingDepthRangeError');
  }

  for (const key of invalidSpecificPropertyKeys(draft.specific_property_profile, draft.specific_properties)) {
    errors[`specific_properties.${key}`] = t('specificProperties.invalidValue');
  }
  if (draft.plant_health?.entries.some(entry => !entry.name.trim() || entry.name.length > 200)) {
    errors.plant_health = t('plantHealth.validation');
  }

  // Optional numeric fields validation
  for (const [field, messageKey] of Object.entries(NON_NEGATIVE_FIELD_ERROR_KEYS)) {
    const numValue = toNumber(draft[field as keyof Crop]);
    if (numValue !== null && numValue < 0) {
      errors[field] = t(messageKey);
    }
  }
  for (const field of ['average_harvest_piece_weight_g', 'average_harvest_bunch_weight_g'] as const) {
    const value = toNumber(draft[field]);
    if (value !== null && (value < 0.001 || value > 9999999.999 || Math.round(value * 1000) / 1000 !== value)) {
      errors[field] = t('form.harvestWeightError');
    }
  }

  if (draft.thousand_kernel_weight_g !== undefined && draft.thousand_kernel_weight_g !== null && Number(draft.thousand_kernel_weight_g) <= 0) {
    errors.thousand_kernel_weight_g = t('form.thousandKernelWeightError');
  }

  for (const [field, limit] of Object.entries(CROP_DECIMAL_FIELD_LIMITS) as Array<[
    keyof typeof CROP_DECIMAL_FIELD_LIMITS,
    DecimalFieldLimit,
  ]>) {
    if (errors[field]) continue;
    const limitError = validateDecimalFieldLimit(draft[field], limit, t);
    if (limitError) {
      errors[field] = limitError;
    }
  }

  // A started window needs both ends; it never saves half-filled.
  if (mode === 'submit') {
    (draft.timing_windows ?? []).forEach((window, index) => {
      if (!isTimingWindowComplete(window)) {
        errors[`timing_windows.${index}`] = t('timingWindows.incomplete');
      }
    });
  }

  // The API refuses to drop a cultivation type one of the crop's methods uses.
  const methodWithDroppedType = draft.cultivation_types?.length
    ? (draft.growing_methods ?? []).find((method) => !draft.cultivation_types?.includes(method.cultivation_type))
    : undefined;
  if (methodWithDroppedType) {
    errors.cultivation_types = t('growingMethods.errors.cultivationTypeInUse', { name: methodWithDroppedType.name });
  }

  // Display color validation
  if (draft.display_color && !/^#[0-9A-Fa-f]{6}$/.test(draft.display_color)) {
    errors.display_color = t('form.displayColorError');
  }
  if (draft.display_color_override && !/^#[0-9A-Fa-f]{6}$/.test(draft.display_color_override)) {
    errors.display_color_override = t('form.displayColorError');
  }

  // If expected_yield is set, the yield unit must also be selected.
  if (
    mode === 'submit' &&
    draft.expected_yield !== undefined &&
    draft.expected_yield !== null &&
    !draft.harvest_method
  ) {
    errors.harvest_method = t('form.yieldUnitRequired');
  }

  if (
    mode === 'submit' &&
    (draft.seeding_requirement === undefined || draft.seeding_requirement === null) &&
    draft.seeding_requirement_type
  ) {
    errors.seeding_requirement = t('form.seedingRequirementValueRequired');
  }
  if (
    mode === 'submit' &&
    draft.seeding_requirement !== undefined &&
    draft.seeding_requirement !== null &&
    !draft.seeding_requirement_type
  ) {
    errors.seeding_requirement_type = t('form.seedingRequirementTypeRequired');
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
  };
}
