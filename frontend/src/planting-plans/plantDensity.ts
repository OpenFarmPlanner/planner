import type { Crop } from '../api/types';
import { type PlanGrowingMethodValue, planCropSpacing, planPlantsPerSqm } from './planGrowingMethod';

/**
 * Converts between area and plant count with the server's arithmetic, so a preview shows
 * what saving stores (#3227). The server calculates in Python's default decimal context
 * (28 significant digits, half to even), which binary floats miss in exact half cases:
 * one plant at 40 plants/m² is 0.02 m², not 0.03.
 */
export interface PlantDensity {
  /** Area in m² for a plant count, as `PLANTS` input is stored. */
  areaFor(plants: number): number;
  /** Whole plants on an area; a stored count stays while the area is its footprint. */
  plantsFor(area: number, storedCount?: number | null): number;
}

/** `coefficient * 10 ** exponent`; never negative. */
interface Decimal { coefficient: bigint; exponent: number }

const PRECISION = 28;

const toDecimal = (value: number): Decimal => {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
};

const toNumber = ({ coefficient, exponent }: Decimal): number => Number(`${coefficient}e${exponent}`);

/** Drops the last `places` digits. `more`: the true value lies above `coefficient`. */
function dropDigits(coefficient: bigint, places: number, halfUp = false, more = false): bigint {
  const divisor = BigInt(`1${'0'.repeat(places)}`);
  const kept = coefficient / divisor;
  const twiceRest = (coefficient % divisor) * 2n;
  const roundsUp = twiceRest > divisor || (twiceRest === divisor && (halfUp || more || kept % 2n === 1n));
  return roundsUp ? kept + 1n : kept;
}

const toPrecision = ({ coefficient, exponent }: Decimal, more = false): Decimal => {
  const excess = String(coefficient).length - PRECISION;
  return excess > 0
    ? { coefficient: dropDigits(coefficient, excess, false, more), exponent: exponent + excess }
    : { coefficient, exponent };
};

const multiply = (left: Decimal, right: Decimal): Decimal => toPrecision({
  coefficient: left.coefficient * right.coefficient, exponent: left.exponent + right.exponent,
});

function divide(left: Decimal, right: Decimal): Decimal {
  // At least one digit more than kept, so the remainder only decides ties.
  const shift = Math.max(0, String(right.coefficient).length - String(left.coefficient).length + PRECISION + 1);
  const scaled = left.coefficient * BigInt(`1${'0'.repeat(shift)}`);
  return toPrecision(
    { coefficient: scaled / right.coefficient, exponent: left.exponent - right.exponent - shift },
    scaled % right.coefficient !== 0n,
  );
}

const round = (value: Decimal, decimals: number, halfUp = false): number => {
  const places = -decimals - value.exponent;
  return toNumber(places > 0
    ? { coefficient: dropDigits(value.coefficient, places, halfUp), exponent: -decimals }
    : value);
};

/**
 * A spacing in cm as the server multiplies it: stored in m, then times 100 in binary floating
 * point (7 cm is 7.000000000000001 there). The served cm can be off by the last binary digit,
 * so the entered value is read back from it first.
 */
const serverSpacingCm = (cm: number): number => (Number(cm.toFixed(6)) / 100) * 100;

// Twin of `inch_spacing_area` in farm/measurements.py: 0.005 in is 0.0127 cm.
const NANOMETRES_PER_CM = 1e7;
const INCH_STEP_NM = 127_000;
const MAX_SPACING_CM = 100_000;

/** The whole 0.005 in steps of a spacing measured in inches, else null. */
function inchSteps(spacingCm: number): bigint | null {
  const nanometres = Math.round(spacingCm * NANOMETRES_PER_CM);
  return spacingCm <= MAX_SPACING_CM && nanometres % INCH_STEP_NM === 0
    ? BigInt(nanometres / INCH_STEP_NM) : null;
}

/** Exact area of plants with both spacings in inches, rounded down to the stored ten decimals. */
function inchSpacingArea(plants: number, rowSteps: bigint, plantSteps: bigint): number {
  const { coefficient, exponent } = toDecimal(plants);
  // One step squared is 16129e-12 m².
  const area = { coefficient: coefficient * rowSteps * plantSteps * 16_129n, exponent: exponent - 12 };
  const excess = -10 - area.exponent;
  return toNumber({ coefficient: area.coefficient / BigInt(`1${'0'.repeat(excess)}`), exponent: -10 });
}

/** Whether a length in m is a whole number of 0.005 in steps, as every 1/8 in and 0.01 ft is. */
export const isInchLength = (lengthM: number): boolean => inchSteps(lengthM * 100) !== null;

/** The exact area in m² of two sides measured in inches, rounded down to ten decimals, else null. */
export function inchSideArea(lengthM: number, widthM: number): number | null {
  const lengthSteps = inchSteps(lengthM * 100);
  const widthSteps = inchSteps(widthM * 100);
  return lengthSteps !== null && widthSteps !== null ? inchSpacingArea(1, lengthSteps, widthSteps) : null;
}

/** The density of the spacing the plan uses (`planPlantsPerSqm`); null without spacing. */
export function planPlantDensity(crop: Crop | null | undefined, method: PlanGrowingMethodValue): PlantDensity | null {
  const perSqm = planPlantsPerSqm(crop, method);
  if (!perSqm) return null;
  const rowCm = planCropSpacing(crop, method, 'row_spacing_cm');
  const plantCm = planCropSpacing(crop, method, 'distance_within_row_cm');
  // The served density has two decimals; its spacing, where known, gives the server's exact one.
  const fromSpacing = rowCm && plantCm && Math.round(1_000_000 / (rowCm * plantCm)) === Math.round(perSqm * 100);
  const density = fromSpacing
    ? divide(toDecimal(10_000), multiply(toDecimal(serverSpacingCm(rowCm)), toDecimal(serverSpacingCm(plantCm))))
    : toDecimal(perSqm);
  const rowSteps = fromSpacing ? inchSteps(rowCm) : null;
  const plantSteps = fromSpacing ? inchSteps(plantCm) : null;
  const areaFor = (plants: number): number => {
    // An empty number cell holds NaN, which has no decimal: nothing follows from it.
    if (!Number.isFinite(plants)) return Number.NaN;
    return rowSteps !== null && plantSteps !== null
      ? inchSpacingArea(plants, rowSteps, plantSteps) : round(divide(toDecimal(plants), density), 2);
  };
  return {
    areaFor,
    plantsFor: (area, storedCount) => {
      if (!Number.isFinite(area)) return Number.NaN;
      return storedCount && storedCount > 0 && areaFor(storedCount) === area
        ? storedCount : round(multiply(toDecimal(area), density), 0, true);
    },
  };
}
