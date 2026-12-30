import type { MeasurementKind } from '../utils/measurementConversion';
import type { Measurements } from '../utils/measurements';
import { formatLocalizedNumberForInput, parseLocalizedNumber } from '../utils/numberLocalization';

/**
 * Amounts of the harvest dialog. Every value is in the stored unit: kg, g, m²,
 * or a count, whose kind is null. The text of a field is in project units.
 */
export type AmountKind = MeasurementKind | null;
type StoredAmount = string | number | null | undefined;

const METRIC_DECIMALS = 3;
// The server stores this many decimals and compares sums exactly.
const STORED_DECIMALS = 12;

const roundTo = (value: number, decimals: number): number => Number(value.toFixed(decimals));

/** The number a user reads for an amount. */
function shownAmount(value: number, kind: AmountKind, measurements: Measurements): number {
  return kind && measurements.system !== 'metric'
    ? measurements.toDisplay(value, kind) : roundTo(value, METRIC_DECIMALS);
}

export function amountText(value: StoredAmount, kind: AmountKind, measurements: Measurements): string {
  if (value == null) return '';
  return kind ? measurements.input(Number(value), kind) : formatLocalizedNumberForInput(Number(value), measurements.locale);
}

export interface EnteredAmount {
  /** Null when the field is empty or not a number. */
  value: number | null;
  /** Positive, not above the maximum, and not finer than the numbers that are shown. */
  valid: boolean;
}

/**
 * The amount of a field. A text that reads like a known amount (the stored one, the
 * plan's area) means that amount, which can be finer than its text.
 */
export function readAmount(
  text: string, max: number, kind: AmountKind, measurements: Measurements, known: readonly StoredAmount[] = [],
): EnteredAmount {
  const entered = parseLocalizedNumber(text, measurements.locale);
  if (entered === null) return { value: null, valid: false };
  const inRange = (value: number) => value > 0 && value <= max;
  for (const stored of known) {
    if (stored == null) continue;
    const value = Number(stored);
    if (text === amountText(value, kind, measurements)
      || (kind && measurements.toMetric(entered, kind, value) === value)) return { value, valid: inRange(value) };
  }
  const value = kind ? measurements.toMetric(entered, kind) : entered;
  return { value, valid: inRange(value) && shownAmount(value, kind, measurements) === entered };
}

/** Amounts as whole 10⁻¹², so that sums are as exact as on the server. */
function toUnits(value: number): bigint {
  const limited = Math.max(-1e20, Math.min(1e20, value));
  const plain = String(limited);
  const text = plain.includes('e') || (plain.split('.')[1] ?? '').length > STORED_DECIMALS
    ? limited.toFixed(STORED_DECIMALS) : plain;
  const [whole, decimals = ''] = text.split('.');
  return BigInt(whole + decimals.padEnd(STORED_DECIMALS, '0'));
}

function fromUnits(units: bigint): string {
  const digits = String(units < 0n ? -units : units).padStart(STORED_DECIMALS + 1, '0');
  const decimals = digits.slice(-STORED_DECIMALS).replace(/0+$/, '');
  return `${units < 0n ? '-' : ''}${digits.slice(0, -STORED_DECIMALS)}${decimals && `.${decimals}`}`;
}

const sum = (units: readonly bigint[]): bigint => units.reduce((total, value) => total + value, 0n);

export interface AllocationAmount {
  value: number;
  /** False for a stored amount the user did not change. */
  edited: boolean;
}

export interface AllocationFit {
  /** The amounts to save, as decimal strings. */
  amounts: string[];
  assigned: number;
  remaining: number;
  overAllocated: boolean;
}

/**
 * Compares assigned amounts with the harvest as the user reads them. Shown numbers
 * are rounded: 3.31 lb of a harvest stored as 1.5 kg are 0.001 kg too much. Such a
 * difference is put on an entered amount, so that the shares fill the harvest exactly.
 */
export function fitAllocations(
  total: number, rows: readonly AllocationAmount[], kind: AmountKind, measurements: Measurements,
): AllocationFit {
  const shown = (value: number) => shownAmount(value, kind, measurements);
  const totalUnits = toUnits(total);
  const units = rows.map(row => toUnits(row.value));
  const result = (amounts: bigint[], overAllocated = false): AllocationFit => {
    const assigned = sum(amounts);
    return {
      amounts: amounts.map(fromUnits), assigned: Number(fromUnits(assigned)),
      remaining: Number(fromUnits(totalUnits - assigned)), overAllocated,
    };
  };

  const gap = totalUnits - sum(units);
  if (gap === 0n) return result(units);
  const shownGap = roundTo(shown(total) - rows.reduce((amount, row) => amount + shown(row.value), 0), METRIC_DECIMALS);
  const onlyRounding = gap > 0n ? shownGap === 0 : shownGap >= 0 || shown(Number(fromUnits(-gap))) === 0;
  if (!onlyRounding) return result(units, gap < 0n);

  const takesGap = units.map((amount, index) => (
    rows[index].edited && amount > 0n && amount + gap > 0n
    && shown(Number(fromUnits(amount + gap))) === shown(rows[index].value)
  )).lastIndexOf(true);
  if (takesGap >= 0) return result(units.map((amount, index) => (index === takesGap ? amount + gap : amount)));
  if (gap > 0n) return result(units);

  // No single amount can take it: save what every field shows, and the rest off the largest.
  const adjusted = rows.map((row, index) => {
    const number = shown(row.value);
    return shownGap < 0 || number === 0 ? units[index] : toUnits(kind ? measurements.toMetric(number, kind) : number);
  });
  const rest = totalUnits - sum(adjusted);
  if (rest < 0n) {
    const largest = adjusted.reduce((best, amount, index) => (amount > adjusted[best] ? index : best), 0);
    adjusted[largest] += rest;
  }
  return result(adjusted);
}
