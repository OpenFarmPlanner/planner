import type { Crop, SeedRateByCultivation } from '../api/types';
import { isSameMeasurement, toMetricMeasurement, type MeasurementKind } from '../utils/measurementConversion';
import type { Measurements } from '../utils/measurements';

/**
 * What each crop value measures (docs/units.md). The API names the spacings
 * twice: `*_cm` on crops, `*_m` on library entries and in the history. The
 * thousand kernel weight stays in grams and is therefore not listed.
 */
type Values = Readonly<Record<string, unknown>>;

const FIELD_KINDS: Readonly<Record<string, MeasurementKind>> = {
  distance_within_row_cm: 'smallLength',
  row_spacing_cm: 'smallLength',
  sowing_depth_cm: 'smallLength',
  sowing_depth_max_cm: 'smallLength',
  distance_within_row_m: 'smallLength',
  row_spacing_m: 'smallLength',
  sowing_depth_m: 'smallLength',
  sowing_depth_max_m: 'smallLength',
  estimated_canopy_diameter_m: 'length',
  germination_temperature_optimal_min_c: 'temperature',
  germination_temperature_optimal_max_c: 'temperature',
  germination_temperature_min_c: 'temperature',
  stratification_temperature_min_c: 'temperature',
  stratification_temperature_max_c: 'temperature',
  average_harvest_piece_weight_g: 'smallWeight',
  average_harvest_bunch_weight_g: 'smallWeight',
};

const SEED_RATE_KINDS: Readonly<Record<string, MeasurementKind>> = {
  g_per_m2: 'seedWeightPerArea',
  g_per_lfm: 'seedWeightPerRow',
  seeds_per_m2: 'countPerArea',
  seeds_per_lfm: 'countPerRow',
};

/** Values that only mean something with a unit stored in another field. */
const SEED_RATE_UNIT_FIELDS: Readonly<Record<string, string>> = {
  seed_rate_value: 'seed_rate_unit',
  seed_rate_direct_value: 'seed_rate_direct_unit',
  seed_rate_pre_cultivation_value: 'seed_rate_pre_cultivation_unit',
};

const SPACING_METER_FIELDS = new Set([
  'distance_within_row_m', 'row_spacing_m', 'sowing_depth_m', 'sowing_depth_max_m',
]);

/** Whether a spacing or depth is stored in metres, but shown in centimetres. */
export const isSpacingInMeters = (field: string): boolean => SPACING_METER_FIELDS.has(field);

/** The measurement of a seed rate; null for seeds per plant and an unknown unit. */
export const seedRateKind = (unit: unknown): MeasurementKind | null => (
  typeof unit === 'string' ? SEED_RATE_KINDS[unit] ?? null : null
);

/** The measurement of a yield: per area, or a plain weight per plant. */
export const expectedYieldKind = (harvestMethod: unknown): MeasurementKind => (
  harvestMethod === 'per_sqm' ? 'yieldPerArea' : 'weight'
);

/** The measurement of a crop field; `values` hold the fields its unit depends on. */
export function cropFieldKind(field: string, values?: Values): MeasurementKind | null {
  if (field === 'expected_yield') {
    return values?.harvest_method ? expectedYieldKind(values.harvest_method) : null;
  }
  if (field === 'seeding_requirement') {
    return values?.seeding_requirement_type === 'per_sqm' ? 'countPerArea' : null;
  }
  const unitField = SEED_RATE_UNIT_FIELDS[field];
  if (unitField) return seedRateKind(values?.[unitField]);
  return FIELD_KINDS[field] ?? null;
}

/** Every measurement a field may be: more than one while the field with its unit is not known. */
function possibleKinds(field: string, values?: Values): readonly MeasurementKind[] {
  const kind = cropFieldKind(field, values);
  if (kind) return [kind];
  if (field === 'expected_yield') return ['weight', 'yieldPerArea'];
  const unitField = SEED_RATE_UNIT_FIELDS[field];
  return unitField && !values?.[unitField] ? Object.values(SEED_RATE_KINDS) : [];
}

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A field's number in the metric unit of its kind (spacings in centimetres). */
export function cropFieldNumber(field: string, value: unknown): number | null {
  const number = toFiniteNumber(value);
  return number !== null && isSpacingInMeters(field) ? number * 100 : number;
}

function sameSeedRates(first: unknown, second: unknown, measurements: Measurements): boolean {
  if (!first || !second || typeof first !== 'object' || typeof second !== 'object') return false;
  const left = first as NonNullable<SeedRateByCultivation>;
  const right = second as NonNullable<SeedRateByCultivation>;
  const methods = Object.keys(left) as (keyof typeof left)[];
  return methods.length === Object.keys(right).length && methods.every((method) => {
    const [one, other] = [left[method], right[method]];
    if (!one || !other || one.unit !== other.unit) return false;
    if (one.value === other.value) return true;
    const kind = seedRateKind(one.unit);
    return kind !== null && one.value != null && other.value != null
      && isSameMeasurement(one.value, other.value, kind, measurements.system);
  });
}

/**
 * Whether two different stored values of a crop field read the same in a
 * project with US customary units, which makes them no change. Always false in
 * a metric project: there the stored values are compared as they are.
 */
export function readsTheSame(
  field: string,
  first: unknown,
  second: unknown,
  measurements: Measurements,
  firstValues?: Values,
  secondValues: Values | undefined = firstValues,
): boolean {
  if (measurements.system === 'metric') return false;
  if (field === 'seed_rate_by_cultivation') return sameSeedRates(first, second, measurements);
  const kinds = possibleKinds(field, firstValues);
  if (kinds.join() !== possibleKinds(field, secondValues).join()) return false;
  const left = cropFieldNumber(field, first);
  const right = cropFieldNumber(field, second);
  return left !== null && right !== null && kinds.length > 0
    && kinds.every((kind) => isSameMeasurement(left, right, kind, measurements.system));
}

/**
 * `draft` with the stored value of `reference` for every measurement that still
 * reads the same, so that converting a value back and forth never changes it.
 */
export function keepStoredMeasurements<T extends Partial<Crop>>(
  draft: T,
  reference: Partial<Crop> | undefined,
  measurements: Measurements,
): T {
  if (measurements.system === 'metric' || !reference) return draft;
  const kept = Object.entries(reference).filter(([field, value]) => {
    const current = draft[field as keyof Crop];
    return current !== value && readsTheSame(field, current, value, measurements, draft as Values, reference as Values);
  });
  return kept.length > 0 ? { ...draft, ...Object.fromEntries(kept) } : draft;
}

/**
 * The metric value of a number whose unit was switched: the number on screen
 * stays, as it does in a metric project. Null stands for "no unit".
 */
export function withSwitchedUnit(
  value: number,
  from: MeasurementKind | null,
  to: MeasurementKind | null,
  measurements: Measurements,
): number {
  if (measurements.system === 'metric' || from === to) return value;
  const shown = from ? measurements.toDisplay(value, from) : value;
  return to ? toMetricMeasurement(shown, to, measurements.system) : shown;
}

const YIELD_DECIMALS = 3;

/** An expected yield with the decimals the API stores; metric entries are checked instead of rounded. */
export const storedExpectedYield = (value: number, measurements: Measurements): number => (
  measurements.system === 'metric' ? value : Number(value.toFixed(YIELD_DECIMALS))
);

/** One changed field of a revision, as history and library versions list it. */
export interface RevisionChange {
  field: string;
  old_value?: unknown;
  new_value?: unknown;
}

/** `values` as they were before `revisions`, which are listed newest first. */
export function valuesBeforeRevisions(
  values: Values,
  revisions: ReadonlyArray<readonly RevisionChange[]>,
): Values {
  return revisions.reduce<Values>((result, changes) => ({
    ...result, ...Object.fromEntries(changes.map((change) => [change.field, change.old_value])),
  }), values);
}

/** One field that differs between a project crop and its library entry. */
interface ComparedChange {
  field: string;
  local_value: unknown;
  public_value: unknown;
}

/** Both sides of a comparison as values by field, on top of values both share. */
export function comparisonSides(
  changes: readonly ComparedChange[],
  shared?: Values,
): { local: Values; library: Values } {
  return {
    local: { ...shared, ...Object.fromEntries(changes.map((change) => [change.field, change.local_value])) },
    library: { ...shared, ...Object.fromEntries(changes.map((change) => [change.field, change.public_value])) },
  };
}

/**
 * Splits library differences into those a user can see and the fields that
 * only differ by the rounding of converted values.
 */
export function splitRoundingDifferences<T extends ComparedChange>(
  changes: T[],
  measurements: Measurements,
): { visible: T[]; rounding: T[] } {
  if (measurements.system === 'metric') return { visible: changes, rounding: [] };
  const { local, library } = comparisonSides(changes);
  const isRounding = (change: T) => readsTheSame(
    change.field, change.local_value, change.public_value, measurements, local, library,
  );
  return { visible: changes.filter((change) => !isRounding(change)), rounding: changes.filter(isRounding) };
}

/** Yield bounds of a filter in kg/m², in every unit system; empty means no bound. */
export interface YieldBounds {
  yieldMin: string;
  yieldMax: string;
}

/**
 * Whether a yield lies within the bounds, judged by the numbers on screen.
 * The bounds are per area, so a yield per plant or without a unit never matches one.
 */
export function matchesYieldBounds(
  value: unknown,
  harvestMethod: unknown,
  { yieldMin, yieldMax }: YieldBounds,
  measurements: Measurements,
): boolean {
  if (!yieldMin && !yieldMax) return true;
  // The API sends decimals as strings.
  const stored = toFiniteNumber(value);
  if (harvestMethod !== 'per_sqm' || stored === null) return false;
  const shown = (number: number) => measurements.toDisplay(number, 'yieldPerArea');
  return (!yieldMin || shown(stored) >= shown(Number(yieldMin)))
    && (!yieldMax || shown(stored) <= shown(Number(yieldMax)));
}
