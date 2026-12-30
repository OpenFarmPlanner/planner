import type { TFunction } from 'i18next';
import type { HarvestQuantity, HarvestUnit, PlanExpectedHarvest } from '../api/types';
import type { MeasurementKind } from '../utils/measurementConversion';
import { createMeasurements, type Measurements } from '../utils/measurements';
import { formatLocalizedNumber } from '../utils/numberLocalization';

export const HARVEST_UNITS: readonly HarvestUnit[] = ['kg', 'g', 'piece', 'bunch'];

/** The smallest number shown for a US weight or yield. */
const SMALLEST_US_NUMBER = 0.01;

/** How a recorded unit is converted; null for pieces and bunches (docs/units.md). */
export function harvestUnitKind(unit: HarvestUnit): MeasurementKind | null {
  if (unit === 'kg') return 'weight';
  return unit === 'g' ? 'smallHarvestWeight' : null;
}

/** The name of a recorded unit. Metric without `measurements`, as in files. */
export function harvestUnitLabel(
  unit: HarvestUnit, t: TFunction, measurements = createMeasurements('metric', '', t),
): string {
  const kind = harvestUnitKind(unit);
  if (!kind) return t(`harvests:units.${unit}`);
  const symbol = { unit: measurements.unit(kind) };
  if (measurements.system === 'metric') return t(`harvests:units.${unit}`, symbol);
  return unit === 'kg' ? t('harvests:units.lb', symbol) : t('harvests:units.oz', symbol);
}

/** A number in US units that never shows a positive amount as 0. */
export function formatUsNumber(value: number, kind: MeasurementKind, measurements: Measurements): string {
  return value > 0 && measurements.toDisplay(value, kind) === 0
    ? `< ${formatLocalizedNumber(SMALLEST_US_NUMBER, measurements.locale)}` : measurements.number(value, kind);
}

/** The number of a yield in kg/m²; in the units of the project with `measurements`. */
export function formatYieldPerAreaValue(
  value: number | string, locale: string, belowResolution = false, measurements?: Measurements,
): string {
  const rate = Number(value);
  const smallestDisplayedRate = 0.01;
  const digits = { maximumFractionDigits: 2 };
  const isUs = measurements && measurements.system !== 'metric';
  if (belowResolution || (!isUs && rate > 0 && rate < smallestDisplayedRate / 2)) {
    return `< ${formatLocalizedNumber(smallestDisplayedRate, locale, digits)}`;
  }
  return isUs ? formatUsNumber(rate, 'yieldPerArea', measurements) : formatLocalizedNumber(rate, locale, digits);
}

/** A yield in kg/m² with its unit, in the units of the project. */
export function formatYieldPerArea(value: number | string, measurements: Measurements): string {
  return `${formatYieldPerAreaValue(value, measurements.locale, false, measurements)} ${measurements.unit('yieldPerArea')}`;
}

/** `measurements` gives the project's units; without them a weight is metric (docs/units.md, part 4). */
export function formatHarvestQuantity(
  quantity: number | string, unit: HarvestUnit, locale: string, t: TFunction, measurements?: Measurements,
): string {
  const value = Number(quantity);
  const kind = harvestUnitKind(unit);
  const digits = { maximumFractionDigits: 6 };
  if (kind && measurements && measurements.system !== 'metric') {
    return `${formatUsNumber(value, kind, measurements)}\u00a0${measurements.unit(kind)}`;
  }
  const mass = unit === 'kg' ? 'kilogram' : unit === 'g' ? 'gram' : undefined;
  if (mass) {
    return formatLocalizedNumber(value, locale, { ...digits, style: 'unit', unit: mass, unitDisplay: 'short' });
  }
  return t(`quantities.${unit}`, { count: value, value: formatLocalizedNumber(value, locale, digits) });
}

export function formatHarvestTotals(
  quantities: HarvestQuantity[], locale: string, t: TFunction, measurements?: Measurements,
): string {
  return quantities.map(({ quantity, unit }) => formatHarvestQuantity(quantity, unit, locale, t, measurements)).join(' + ');
}

export function formatExpectedHarvest(
  expected: PlanExpectedHarvest | null | undefined, locale: string, tHarvest: TFunction, measurements?: Measurements,
): string | null {
  if (!expected || expected.quantity === null || expected.unit === null || expected.blockers.length > 0) {
    return null;
  }
  return formatHarvestQuantity(expected.quantity, expected.unit, locale, tHarvest, measurements);
}

export function formatExpectedHarvestBlockers(
  expected: PlanExpectedHarvest | null | undefined, tYieldOverview: TFunction,
): string | null {
  if (!expected || expected.blockers.length === 0) {
    return null;
  }
  return expected.blockers.map(blocker => tYieldOverview(`diagnostics.blockers.${blocker}`)).join(' · ');
}

export function getExpectedHarvestSortValue(
  expected: PlanExpectedHarvest | null | undefined,
): number | null {
  if (!expected || expected.kilograms === null || expected.blockers.length > 0) {
    return null;
  }
  const value = Number(expected.kilograms);
  return Number.isFinite(value) ? value : null;
}
