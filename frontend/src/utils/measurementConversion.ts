import {
  formatLocalizedNumber,
  formatLocalizedNumberForInput,
  parseLocalizedNumber,
} from './numberLocalization';

export const metersToRoundedCentimeters = (
  value: number | null | undefined,
): number | undefined => (
  typeof value === 'number' ? Math.round(value * 100) : undefined
);

// Keeps fractional centimeters (e.g. a 1.5 cm sowing depth) and only drops
// floating-point noise such as 3.5000000000000004.
export const metersToCentimeters = (
  value: number | null | undefined,
): number | undefined => (
  typeof value === 'number' ? Math.round(value * 1_000_000) / 10_000 : undefined
);

export const centimetersToMeters = (
  value: number | null | undefined,
): number | null => (
  typeof value === 'number' ? value / 100 : null
);

/** The unit system of a project (docs/units.md). Stored values are always metric. */
export type UnitSystem = 'metric' | 'us_customary';

/**
 * What a number measures. Each kind has one metric unit, in which every value
 * is passed to and returned by these helpers, and one US customary unit.
 */
export type MeasurementKind =
  | 'length'
  | 'smallLength'
  | 'area'
  | 'weight'
  | 'smallWeight'
  | 'smallHarvestWeight'
  | 'yieldPerArea'
  | 'seedWeightPerArea'
  | 'seedWeightPerRow'
  | 'countPerArea'
  | 'countPerRow'
  | 'temperature';

interface UsUnit {
  /** Metric units in one US unit. */
  factor: number;
  offset?: number;
  /** Shown decimals; `eighths` additionally keeps 1/8, 3/8, 5/8 and 7/8 at three. */
  decimals: number;
  eighths?: boolean;
  /** Shows a third decimal below 0.1, where seed packets would read 0. */
  tenths?: boolean;
  /** Decimals of the metric value that is stored. */
  metricDecimals: number;
}

const METERS_PER_FOOT = 0.3048;
const SQUARE_METERS_PER_SQUARE_FOOT = 0.09290304;
const KILOGRAMS_PER_POUND = 0.45359237;
const GRAMS_PER_OUNCE = 28.349523125;

const US_UNITS: Record<MeasurementKind, UsUnit> = {
  length: { factor: METERS_PER_FOOT, decimals: 2, metricDecimals: 6 },
  smallLength: { factor: 2.54, decimals: 2, eighths: true, metricDecimals: 4 },
  area: { factor: SQUARE_METERS_PER_SQUARE_FOOT, decimals: 2, metricDecimals: 10 },
  weight: { factor: KILOGRAMS_PER_POUND, decimals: 2, metricDecimals: 12 },
  smallWeight: { factor: GRAMS_PER_OUNCE, decimals: 2, eighths: true, tenths: true, metricDecimals: 3 },
  // Recorded harvests are stored finer than weights per piece, so that shares of 1 oz add up.
  smallHarvestWeight: { factor: GRAMS_PER_OUNCE, decimals: 2, eighths: true, metricDecimals: 12 },
  yieldPerArea: {
    factor: KILOGRAMS_PER_POUND / SQUARE_METERS_PER_SQUARE_FOOT, decimals: 2, metricDecimals: 3,
  },
  seedWeightPerArea: {
    factor: GRAMS_PER_OUNCE / (100 * SQUARE_METERS_PER_SQUARE_FOOT),
    decimals: 2, eighths: true, tenths: true, metricDecimals: 6,
  },
  seedWeightPerRow: {
    factor: GRAMS_PER_OUNCE / (100 * METERS_PER_FOOT),
    decimals: 2, eighths: true, tenths: true, metricDecimals: 6,
  },
  countPerArea: { factor: 1 / SQUARE_METERS_PER_SQUARE_FOOT, decimals: 2, metricDecimals: 6 },
  countPerRow: { factor: 1 / METERS_PER_FOOT, decimals: 2, metricDecimals: 6 },
  temperature: { factor: 5 / 9, offset: 32, decimals: 0, metricDecimals: 4 },
};

// Hides the rounding of the stored metric value, but no digit that is shown.
const EIGHTH_TOLERANCE = 0.0001;

function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

function displayDecimals(value: number, unit: UsUnit): number {
  if (unit.tenths && Math.abs(value) < 0.1) return 3;
  const nearestEighth = Math.round(value * 8) / 8;
  return unit.eighths && Math.abs(value - nearestEighth) < EIGHTH_TOLERANCE ? 3 : unit.decimals;
}

function toUsUnit(value: number, unit: UsUnit): number {
  return value / unit.factor + (unit.offset ?? 0);
}

function fromUsUnit(value: number, unit: UsUnit): number {
  return roundTo((value - (unit.offset ?? 0)) * unit.factor, unit.metricDecimals);
}

/** The number a user sees for a metric value; the value itself in a metric project. */
export function toDisplayMeasurement(
  metricValue: number,
  kind: MeasurementKind,
  system: UnitSystem,
): number {
  if (system === 'metric') return metricValue;
  const unit = US_UNITS[kind];
  const value = toUsUnit(metricValue, unit);
  return roundTo(value, displayDecimals(value, unit));
}

/** The metric value to store for a number the user entered. */
export function toMetricMeasurement(
  displayValue: number,
  kind: MeasurementKind,
  system: UnitSystem,
): number {
  return system === 'metric' ? displayValue : fromUsUnit(displayValue, US_UNITS[kind]);
}

/**
 * A metric value as localized text without its unit. `metricOptions` are the
 * number options the screen uses in a metric project; a US value has its own.
 */
export function formatMeasurement(
  metricValue: number,
  kind: MeasurementKind,
  system: UnitSystem,
  locale: string,
  metricOptions?: Intl.NumberFormatOptions,
): string {
  return formatLocalizedNumber(
    toDisplayMeasurement(metricValue, kind, system),
    locale,
    system === 'metric' ? metricOptions : undefined,
  );
}

/** Like `formatMeasurement`, for the text of an input field (no grouping). */
export function formatMeasurementForInput(
  metricValue: number,
  kind: MeasurementKind,
  system: UnitSystem,
  locale: string,
  metricOptions?: Intl.NumberFormatOptions,
): string {
  return formatLocalizedNumberForInput(
    toDisplayMeasurement(metricValue, kind, system),
    locale,
    system === 'metric' ? metricOptions : undefined,
  );
}

/** The metric value of a typed text, or null when it is empty or not a number. */
export function parseMeasurement(
  rawInput: string,
  kind: MeasurementKind,
  system: UnitSystem,
  locale: string,
): number | null {
  const parsed = parseLocalizedNumber(rawInput, locale);
  return parsed === null ? null : toMetricMeasurement(parsed, kind, system);
}

/**
 * A metric validation limit as the number to name in a message or input
 * attribute, rounded inward so that entering the named number is valid.
 */
export function toDisplayLimit(
  metricLimit: number,
  bound: 'min' | 'max',
  kind: MeasurementKind,
  system: UnitSystem,
): number {
  if (system === 'metric') return metricLimit;
  const unit = US_UNITS[kind];
  const value = toUsUnit(metricLimit, unit);
  const step = 10 ** -unit.decimals;
  const nearest = roundTo(value, unit.decimals);
  const nearestMetric = fromUsUnit(nearest, unit);
  if (bound === 'min') {
    return nearestMetric < metricLimit ? roundTo(nearest + step, unit.decimals) : nearest;
  }
  return nearestMetric > metricLimit ? roundTo(nearest - step, unit.decimals) : nearest;
}

/**
 * Whether two metric values read the same to the user. A difference that only
 * comes from rounding a converted value is not a change; keep the stored value.
 */
export function isSameMeasurement(
  first: number | null | undefined,
  second: number | null | undefined,
  kind: MeasurementKind,
  system: UnitSystem,
): boolean {
  if (first == null || second == null) return first == null && second == null;
  return toDisplayMeasurement(first, kind, system) === toDisplayMeasurement(second, kind, system);
}

/**
 * The metric value to store after an edit: the stored one as long as the
 * entered number still reads the same, otherwise the converted entry.
 */
export function editedMeasurement(
  displayValue: number,
  storedValue: number | null | undefined,
  kind: MeasurementKind,
  system: UnitSystem,
): number {
  const metricValue = toMetricMeasurement(displayValue, kind, system);
  return storedValue != null && isSameMeasurement(metricValue, storedValue, kind, system)
    ? storedValue : metricValue;
}

const HUNDREDTH_FOOT_M = 0.003048;
const NANOMETERS = 1e9;

const isOnFootGrid = (sideM: number): boolean => (
  Number.isFinite(sideM)
  && Math.abs(sideM) < 9e6
  && Math.round(sideM * NANOMETERS) % Math.round(HUNDREDTH_FOOT_M * NANOMETERS) === 0
);

/**
 * The exact area in m² of two sides measured in feet (whole 0.01 ft), else null.
 * Decided by the sides alone; twin of `foot_grid_area` in `farm/measurements.py`.
 */
export function footGridArea(lengthM: number, widthM: number): number | null {
  if (!isOnFootGrid(lengthM) || !isOnFootGrid(widthM)) return null;
  const steps = Math.round(lengthM / HUNDREDTH_FOOT_M) * Math.round(widthM / HUNDREDTH_FOOT_M);
  return roundTo(steps * HUNDREDTH_FOOT_M ** 2, US_UNITS.area.metricDecimals);
}

interface ExactDecimal {
  /** Signed integer representing `value * 10^-scale`. */
  value: bigint;
  scale: number;
}

function parseFiniteNumber(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toExactDecimal(value: number): ExactDecimal {
  const text = String(value).toLowerCase();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(text);
  if (!match) return { value: 0n, scale: 0 };
  const [, sign, whole, frac = '', expText] = match;
  const exp = expText ? Number(expText) : 0;
  let digits = BigInt(`${sign === '-' ? '-' : ''}${whole}${frac}`);
  let scale = frac.length - exp;
  if (scale < 0) {
    digits *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { value: digits, scale };
}

/** Round a non-negative exact decimal half-up to whole 0.01 m² (centi-m²). */
function roundHalfUpToCentiSqm({ value, scale }: ExactDecimal): bigint {
  if (scale <= 2) return value * 10n ** BigInt(2 - scale);
  const divisor = 10n ** BigInt(scale - 2);
  return (value + divisor / 2n) / divisor;
}

// Stored metric bed/parcel areas round to 0.1 m², at most 0.05 m² from length × width.
const AREA_ROUNDING_TOLERANCE_CENTI = 5n;

/**
 * Capacity limit of a growing area in m² when comparing against plan areas.
 * Twin of `capacity_area` in `farm/measurements.py`.
 *
 * Beds and parcels store metric areas at 0.1 m², while plans store 0.01 m².
 * When both sides are recorded and consistent with `areaSqm`, plans that
 * fill the sides (rounded half-up to 0.01 m², matching layouts and explicit
 * rows) still fit. Sides measured in feet stay exact with no extra rounding.
 */
export function capacityArea(
  areaSqm: number | string | null | undefined,
  lengthM?: number | string | null,
  widthM?: number | string | null,
): number | null {
  const area = parseFiniteNumber(areaSqm);
  if (area === null) return null;
  const length = parseFiniteNumber(lengthM);
  const width = parseFiniteNumber(widthM);
  if (length === null || width === null || !(length > 0) || !(width > 0)) {
    return area;
  }
  const exact = footGridArea(length, width);
  let limitNum: number;
  let limitDec: ExactDecimal;
  if (exact !== null) {
    limitNum = exact;
    limitDec = toExactDecimal(exact);
  } else {
    const lengthDec = toExactDecimal(length);
    const widthDec = toExactDecimal(width);
    const centiSqm = roundHalfUpToCentiSqm({
      value: lengthDec.value * widthDec.value,
      scale: lengthDec.scale + widthDec.scale,
    });
    limitNum = Number(centiSqm) / 100;
    limitDec = { value: centiSqm, scale: 2 };
  }
  const areaDec = toExactDecimal(area);
  const commonScale = Math.max(limitDec.scale, areaDec.scale, 2);
  const limitScaled = limitDec.value * 10n ** BigInt(commonScale - limitDec.scale);
  const areaScaled = areaDec.value * 10n ** BigInt(commonScale - areaDec.scale);
  const toleranceScaled = AREA_ROUNDING_TOLERANCE_CENTI * 10n ** BigInt(commonScale - 2);
  const diff = limitScaled >= areaScaled ? limitScaled - areaScaled : areaScaled - limitScaled;
  if (diff > toleranceScaled) return area;
  return limitScaled > areaScaled ? limitNum : area;
}

/**
 * Whether an area in m² was measured in feet: a whole number of (0.01 ft)²,
 * which holds every 0.01 ft². Twin of `is_area_notation` in `farm/measurements.py`.
 */
export function isFootArea(areaSqm: number): boolean {
  const step = HUNDREDTH_FOOT_M ** 2;
  const decimals = US_UNITS.area.metricDecimals;
  return roundTo(Math.round(areaSqm / step) * step, decimals) === roundTo(areaSqm, decimals);
}

/** The largest area in whole (0.01 ft)² within `areaSqm`; at most 0.0001 ft² less. */
export function floorToFootArea(areaSqm: number): number {
  const step = HUNDREDTH_FOOT_M ** 2;
  return roundTo(Math.floor(areaSqm / step + 1e-6) * step, US_UNITS.area.metricDecimals);
}

// Sums of exact areas in floating point; far below anything that is shown.
const AREA_SUM_NOISE_SQM = 1e-6;

/** Whether summed areas are larger than a limit, ignoring floating-point noise. */
export function exceedsArea(sumSqm: number, limitSqm: number): boolean {
  return sumSqm - limitSqm > AREA_SUM_NOISE_SQM;
}

const UNIT_KEYS = {
  metric: {
    length: 'common:units.meters',
    smallLength: 'common:units.centimeters',
    area: 'common:units.squareMeters',
    weight: 'common:units.kilograms',
    smallWeight: 'common:units.grams',
    smallHarvestWeight: 'common:units.grams',
    yieldPerArea: 'common:units.kilogramsPerSquareMeter',
    seedWeightPerArea: 'common:units.gramsPerSquareMeter',
    seedWeightPerRow: 'common:units.gramsPerMeter',
    countPerArea: 'common:units.perSquareMeter',
    countPerRow: 'common:units.perMeter',
    temperature: 'common:units.celsius',
  },
  us_customary: {
    length: 'common:units.feet',
    smallLength: 'common:units.inches',
    area: 'common:units.squareFeet',
    weight: 'common:units.pounds',
    smallWeight: 'common:units.ounces',
    smallHarvestWeight: 'common:units.ounces',
    yieldPerArea: 'common:units.poundsPerSquareFoot',
    seedWeightPerArea: 'common:units.ouncesPer100SquareFeet',
    seedWeightPerRow: 'common:units.ouncesPer100Feet',
    countPerArea: 'common:units.perSquareFoot',
    countPerRow: 'common:units.perFoot',
    temperature: 'common:units.fahrenheit',
  },
} as const satisfies Record<UnitSystem, Record<MeasurementKind, string>>;

/** The translation key of a kind's unit symbol. */
export function measurementUnitKey(
  kind: MeasurementKind,
  system: UnitSystem,
): (typeof UNIT_KEYS)[UnitSystem][MeasurementKind] {
  return UNIT_KEYS[system][kind];
}
