import type { Crop, CropInheritableField, CropTimingWindow, TimingWindowKind } from '../api/types';
import {
  TIMING_WINDOW_GROUPS,
  TIMING_WINDOW_KINDS,
  sortTimingWindows,
  toTimingWindowPayload,
  windowsOfGroup,
} from './timingWindows';
import type { Measurements } from '../utils/measurements';
import { readsTheSame } from './cropMeasurements';

export type CropValueSource = 'ownValue' | null;

export const isEmptyCropValue = (value: unknown): boolean => (
  value === null
  || value === undefined
  || value === ''
  || (Array.isArray(value) && value.length === 0)
);

export const areCropValuesEqual = (left: unknown, right: unknown): boolean => {
  if (isEmptyCropValue(left) && isEmptyCropValue(right)) {
    return true;
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return Math.abs(left - right) < Number.EPSILON;
  }
  if (Array.isArray(left) || Array.isArray(right) || (typeof left === 'object' && left !== null) || (typeof right === 'object' && right !== null)) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return left === right;
};

/**
 * Determines whether `field` holds a variety-specific value that overrides the
 * parent species crop's value. Shared between the detail view and the edit
 * form so both use the same override/inherited concept.
 */
/**
 * Crop fields that a new variety can usefully start out with, copied from
 * its general crop, when the user opens "Add variety". Deliberately excludes
 * identity/free-text fields (name, variety, notes) and per-variety data that
 * should never default to the crop's own (color, supplier/seed packaging).
 * Mirrors `CROP_INHERITABLE_FIELDS` in backend/farm/services/crop_inheritance.py.
 *
 * Timing windows are inherited as well, but per kind and as a list, so they
 * are not a scalar field of this list: see
 * `VARIETY_INHERITABLE_TIMING_WINDOW_KINDS` below, which follows the same
 * prefill/strip principle separately.
 */
export const VARIETY_INHERITABLE_FIELDS: (keyof Crop)[] = [
  'botanical_name',
  'crop_family',
  'nutrient_demand',
  'rotation_break_years',
  'cultivation_type',
  'cultivation_types',
  'growth_duration_pre_cultivation_days',
  'growth_duration_direct_sowing_days',
  'harvest_duration_days',
  'annual_harvest_window',
  'first_harvest_delay_years',
  'propagation_duration_days',
  'germination_temperature_optimal_min_c',
  'germination_temperature_optimal_max_c',
  'germination_temperature_min_c',
  'germination_days_min',
  'germination_days_max',
  'germination_temperature_requirement',
  'germination_light_requirement',
  'stratification_days_min',
  'stratification_days_max',
  'stratification_temperature_min_c',
  'stratification_temperature_max_c',
  'germination_types',
  'germination_pretreatment',
  'pests_diseases',
  'plant_health',
  'light_requirement',
  'water_requirement',
  'life_cycle',
  'planning_type',
  'standing_time_years',
  'winter_hardiness',
  'harvest_method',
  'expected_yield',
  'default_harvest_unit',
  'average_harvest_piece_weight_g',
  'average_harvest_bunch_weight_g',
  'distance_within_row_cm',
  'row_spacing_cm',
  'sowing_depth_cm',
  'sowing_depth_max_cm',
  'sowing_calculation_safety_percent',
  'sowing_calculation_safety_percent_direct',
  'sowing_calculation_safety_percent_pre_cultivation',
  'thousand_kernel_weight_g',
  'seeding_requirement',
  'seeding_requirement_type',
  'seed_rate_direct_value',
  'seed_rate_direct_unit',
  'seed_rate_pre_cultivation_value',
  'seed_rate_pre_cultivation_unit',
  'tags',
];

const SELF_INHERITING_FIELDS: ReadonlySet<keyof Crop> = new Set([
  'plant_health',
  'light_requirement',
  'planning_type',
]);

/**
 * Builds the prefill values for a new variety's form: every inheritable
 * field the crop actually has a value for. Left out of the result entirely
 * (rather than copied as empty) when the crop itself has no value, so the
 * form doesn't overwrite the form's own empty defaults with more emptiness.
 */
export function buildVarietyInheritanceBaseline(cropCrop: Crop): Partial<Crop> {
  const baseline: Partial<Crop> = {};
  for (const field of VARIETY_INHERITABLE_FIELDS) {
    // The selection control renders inheritance from raw empty/null itself.
    if (SELF_INHERITING_FIELDS.has(field)) continue;
    const value = cropCrop[field];
    if (!isEmptyCropValue(value)) {
      (baseline as Record<string, unknown>)[field] = value;
    }
  }
  return baseline;
}

const SEED_RATE_VALUE_UNIT_PAIRS: readonly (readonly [keyof Crop, keyof Crop])[] = [
  ['seed_rate_direct_value', 'seed_rate_direct_unit'],
  ['seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit'],
];

const SEED_RATE_PAIR_FIELDS = new Set<keyof Crop>(SEED_RATE_VALUE_UNIT_PAIRS.flat());

/**
 * Given a saved variety draft and the crop baseline it was prefilled from,
 * returns a copy with any field that still matches the crop's value cleared
 * back out — so a variety the user didn't actually change from its prefilled
 * defaults keeps inheriting from the crop (including future crop edits)
 * instead of silently freezing a duplicate copy of today's crop values.
 *
 * Seed-rate value and unit form one pair per cultivation method: keeping a
 * variety's own value also keeps the accompanying unit, even when that unit
 * equals the parent Kultur's unit.
 */
export function stripValuesMatchingBaseline<TDraft extends Partial<Crop>>(
  draft: TDraft,
  baseline: Partial<Crop>,
  emptyValueFor: (field: keyof Crop) => unknown,
): TDraft {
  const stripped: Record<string, unknown> = { ...draft };
  for (const field of VARIETY_INHERITABLE_FIELDS) {
    // An explicit selection stays an override even when it equals the parent.
    if (SELF_INHERITING_FIELDS.has(field)) continue;
    if (SEED_RATE_PAIR_FIELDS.has(field)) continue;
    if (!(field in baseline)) {
      continue;
    }
    if (areCropValuesEqual(stripped[field], baseline[field])) {
      stripped[field] = emptyValueFor(field);
    }
  }
  for (const [valueField, unitField] of SEED_RATE_VALUE_UNIT_PAIRS) {
    const valueMatches = areCropValuesEqual(stripped[valueField], baseline[valueField]);
    const unitMatches = areCropValuesEqual(stripped[unitField], baseline[unitField]);
    if (!isEmptyCropValue(stripped[valueField])) {
      if (valueMatches && unitMatches) {
        if (valueField in baseline) stripped[valueField] = emptyValueFor(valueField);
        if (unitField in baseline) stripped[unitField] = emptyValueFor(unitField);
      }
    } else if (unitField in baseline && unitMatches) {
      stripped[unitField] = emptyValueFor(unitField);
    }
  }
  return stripped as TDraft;
}

/**
 * The values the backend resolved from a Sorte's general Kultur, keyed by form
 * field. The edit dialog merges these into the form so a field the Sorte does
 * not override shows the Kultur's value instead of an empty input; it is also
 * the baseline `stripValuesMatchingBaseline` clears again on save, so merely
 * displaying an inherited value never turns it into an override.
 *
 * Empty when there is nothing to inherit from — a general Kultur, or a
 * Sorte without a general crop.
 */
export function buildInheritedValueBaseline(
  crop: Crop | null | undefined,
): Partial<Crop> {
  if (!crop?.general_crop) {
    return {};
  }
  const effectiveValues = crop.effective_values;
  if (!effectiveValues) {
    return {};
  }
  const baseline: Partial<Crop> = {};
  for (const field of crop.inherited_fields ?? []) {
    if (SELF_INHERITING_FIELDS.has(field)) continue;
    const value = effectiveValues[field];
    if (!isEmptyCropValue(value)) {
      (baseline as Record<string, unknown>)[field] = value;
    }
  }
  return baseline;
}

export const SPECIES_INVARIANT_FIELDS = [
  'crop_family',
  'nutrient_demand',
  'rotation_break_years',
] as const;

export type SpeciesInvariantField = (typeof SPECIES_INVARIANT_FIELDS)[number];

/**
 * Finds the project's general ("no variety") crop for `cropSpeciesId`,
 * mirroring `find_general_crop` on the backend.
 */
export function findGeneralCropForSpecies(
  cropSpeciesId: number | null | undefined,
  crops: readonly Partial<Crop>[] | undefined,
  excludeId?: number,
): Partial<Crop> | null {
  if (cropSpeciesId == null || !crops?.length) {
    return null;
  }
  return crops.find((candidate) => (
    candidate.crop_species === cropSpeciesId
    && !(candidate.variety || '').trim()
    && (excludeId == null || candidate.id !== excludeId)
  )) ?? null;
}

/**
 * Keeps a linked variety's read-only species-invariant fields aligned with the
 * project's general crop:
 * - whenever the project's general crop already holds a value, that value wins
 *   over both the variety's previous value and any library entry value;
 * - when the general crop has no value for a field, an existing own value on an
 *   unlinked (or same-species) variety is preserved so saving moves it onto the
 *   general crop as before; otherwise the incoming draft value fills the gap.
 */
export function syncSpeciesInvariantFieldsForLinkedVariety(
  prev: Partial<Crop>,
  next: Partial<Crop>,
  generalCrop: Partial<Crop> | null,
): Partial<Crop> {
  const result: Partial<Crop> = { ...next };
  const record = result as Record<string, unknown>;
  for (const field of SPECIES_INVARIANT_FIELDS) {
    const generalValue = generalCrop?.[field];
    if (!isEmptyCropValue(generalValue)) {
      record[field] = generalValue;
    } else if (
      !isEmptyCropValue(prev[field])
      && (prev.crop_species == null || prev.crop_species === next.crop_species || isEmptyCropValue(next[field]))
    ) {
      record[field] = prev[field];
    }
  }
  return result;
}

/**
 * Adds any populated species-invariant values of the linked general crop to
 * the save baseline so `stripValuesMatchingBaseline` clears them instead of
 * sending them back as variety overrides.
 */
export function withGeneralCropSpeciesInvariantBaseline(
  baseline: Partial<Crop> | undefined,
  generalCrop: Partial<Crop> | null | undefined,
): Partial<Crop> | undefined {
  if (!generalCrop) {
    return baseline;
  }
  let next: Partial<Crop> | undefined = baseline;
  for (const field of SPECIES_INVARIANT_FIELDS) {
    const value = generalCrop[field];
    if (!isEmptyCropValue(value)) {
      if (next === baseline) {
        next = { ...(baseline ?? {}) };
      }
      (next as Record<string, unknown>)[field] = value;
    }
  }
  return next;
}

/**
 * The value a crop effectively plans with: its own, or — for a Sorte that
 * leaves the field unset — the one the backend resolved from its general
 * Kultur. Falls back to the raw field for crops with nothing to inherit
 * from (a general Kultur, a free-text Sorte, or a stale client-side object
 * that predates the inheritance payload).
 */
export function getEffectiveCropValue<TField extends CropInheritableField>(
  crop: Partial<Crop> | null | undefined,
  field: TField,
): Crop[TField] {
  const effectiveValues = crop?.effective_values;
  if (effectiveValues && Object.prototype.hasOwnProperty.call(effectiveValues, field)) {
    return effectiveValues[field] as Crop[TField];
  }
  return crop?.[field] as Crop[TField];
}

export function getVarietyOwnValueSource(
  crop: Partial<Crop> | null | undefined,
  speciesCrop: Partial<Crop> | null | undefined,
  field: keyof Crop,
  measurements: Measurements,
): CropValueSource {
  if (!crop?.variety || !speciesCrop) {
    return null;
  }
  const ownValue = crop[field];
  if (isEmptyCropValue(ownValue)) {
    return null;
  }
  if (SELF_INHERITING_FIELDS.has(field)) return 'ownValue';
  const cropValue = speciesCrop[field];
  return areCropValuesEqual(ownValue, cropValue)
    || readsTheSame(field, ownValue, cropValue, measurements, crop as Record<string, unknown>, speciesCrop as Record<string, unknown>)
    ? null : 'ownValue';
}

const SPACING_FIELDS = ['row_spacing_cm', 'distance_within_row_cm'] as const;

/**
 * The crop whose edit view fixes missing plant spacing for `crop`. A Sorte
 * that leaves spacing empty inherits it live from its general Kultur, so the
 * value belongs there; only a Sorte that stores an unusable spacing of its own
 * (which overrides the Kultur) has to be fixed on the Sorte itself.
 */
export function resolveSpacingEditCropId(
  crop: Pick<Crop, 'id' | 'general_crop' | typeof SPACING_FIELDS[number]>,
): number | undefined {
  if (!crop.general_crop) {
    return crop.id;
  }
  const hasInvalidOwnSpacing = SPACING_FIELDS.some((field) => {
    const value = crop[field];
    return !isEmptyCropValue(value) && !(typeof value === 'number' && value > 0);
  });
  return hasInvalidOwnSpacing ? crop.id : crop.general_crop;
}

/**
 * Timing-window kinds a Sorte inherits from its general Kultur, each on its
 * own and per growing environment: per kind and environment (or general), a
 * Sorte without own windows uses the Kultur's, live. The same
 * prefill-and-strip principle as `VARIETY_INHERITABLE_FIELDS`, kept separate
 * because a group holds a list of windows, not one value. Mirrors
 * `INHERITABLE_TIMING_WINDOW_KINDS` in backend/farm/services/crop_inheritance.py.
 */
export const VARIETY_INHERITABLE_TIMING_WINDOW_KINDS: readonly TimingWindowKind[] = TIMING_WINDOW_KINDS;

const INHERITABLE_GROUPS = TIMING_WINDOW_GROUPS
  .filter((group) => VARIETY_INHERITABLE_TIMING_WINDOW_KINDS.includes(group.kind));

/**
 * The windows a Sorte inherits from its Kultur (kinds and environments it has
 * none of itself), as the backend resolved them. Empty for a Kultur or a free-text Sorte.
 */
export function buildInheritedTimingWindows(crop: Crop | null | undefined): CropTimingWindow[] {
  if (!crop?.general_crop) {
    return [];
  }
  return (crop.effective_timing_windows ?? [])
    .filter((window) => window.inherited && VARIETY_INHERITABLE_TIMING_WINDOW_KINDS.includes(window.kind))
    .map(toTimingWindowPayload);
}

/**
 * What the edit form shows: the crop's own windows plus, for a Sorte, the
 * inherited ones of every kind and environment it has none of itself, so the
 * form displays what the Sorte effectively plans with (like `buildInheritedValueBaseline`).
 */
export function buildDisplayedTimingWindows(crop: Crop | null | undefined): CropTimingWindow[] {
  const own = (crop?.timing_windows ?? []).map(toTimingWindowPayload);
  return sortTimingWindows([...own, ...buildInheritedTimingWindows(crop)]);
}

/** The Kultur's windows a new Sorte's form starts with ("Add variety"). */
export function buildVarietyTimingWindowBaseline(cropCrop: Crop): CropTimingWindow[] {
  return buildDisplayedTimingWindows(cropCrop)
    .filter((window) => VARIETY_INHERITABLE_TIMING_WINDOW_KINDS.includes(window.kind));
}

/**
 * Clears every kind and environment whose windows still equal the baseline it
 * was prefilled from, so the Sorte keeps inheriting that group instead of
 * freezing a copy (the window counterpart of `stripValuesMatchingBaseline`).
 */
export function stripTimingWindowsMatchingBaseline(
  windows: readonly CropTimingWindow[],
  baseline: readonly CropTimingWindow[],
): CropTimingWindow[] {
  const strippedGroups = INHERITABLE_GROUPS.filter((group) => {
    const baselineOfGroup = windowsOfGroup(baseline, group).map(toTimingWindowPayload);
    return baselineOfGroup.length > 0
      && areCropValuesEqual(windowsOfGroup(windows, group).map(toTimingWindowPayload), baselineOfGroup);
  });
  return windows
    .filter((window) => !strippedGroups.some((group) => windowsOfGroup([window], group).length > 0))
    .map(toTimingWindowPayload);
}

/**
 * `'ownValue'` when, for one environment (or general) of `kind`, a Sorte's
 * windows differ from its Kultur's — the window counterpart of
 * `getVarietyOwnValueSource`, for the same highlight.
 */
export function getVarietyOwnTimingWindowSource(
  windows: readonly CropTimingWindow[] | undefined,
  isVariety: boolean,
  speciesCrop: Partial<Crop> | null | undefined,
  kind: TimingWindowKind,
): CropValueSource {
  if (!isVariety || !speciesCrop) {
    return null;
  }
  const cropWindows = buildDisplayedTimingWindows(speciesCrop as Crop);
  const differs = TIMING_WINDOW_GROUPS.some((group) => {
    if (group.kind !== kind) {
      return false;
    }
    const ownOfGroup = windowsOfGroup(windows, group).map(toTimingWindowPayload);
    return ownOfGroup.length > 0 && !areCropValuesEqual(ownOfGroup, windowsOfGroup(cropWindows, group));
  });
  return differs ? 'ownValue' : null;
}

/**
 * The cultivation types a Sorte without own ones takes from its general crop,
 * or null when there is nothing to inherit.
 */
export function getInheritableCultivation(
  generalCrop: Pick<Crop, 'cultivation_types' | 'cultivation_type'> | null | undefined,
): Required<Pick<Crop, 'cultivation_types' | 'cultivation_type'>> | null {
  const types = generalCrop?.cultivation_types?.length
    ? generalCrop.cultivation_types
    : (generalCrop?.cultivation_type ? [generalCrop.cultivation_type] : []);
  if (types.length === 0) return null;
  return { cultivation_types: types, cultivation_type: generalCrop?.cultivation_type || types[0] };
}

/** Whether saving the draft would store the cultivation types on the Sorte itself. */
export function storesOwnCultivation(draft: Partial<Crop>, baseline: Partial<Crop> | undefined): boolean {
  return !(
    baseline?.cultivation_types
    && areCropValuesEqual(draft.cultivation_types, baseline.cultivation_types)
    && areCropValuesEqual(draft.cultivation_type, baseline.cultivation_type)
  );
}
