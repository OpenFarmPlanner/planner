import type { SeedDemand } from '../api/types';
import type { Measurements } from '../utils/measurements';
import { formatLocalizedNumber } from '../utils/numberLocalization';
import type { SeedDemandTranslator } from './seedDemandDiagnostics';

const REQUIRED_AMOUNT_OPTIONS: Intl.NumberFormatOptions = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
const OUNCES_PER_POUND = 16;

/** Needed grams or seeds; a project with US customary units reads a pound and more in lb. */
export function formatRequiredSeedAmount(
  value: number,
  unit: 'g' | 'seeds',
  t: SeedDemandTranslator,
  measurements: Measurements,
): string {
  if (unit === 'seeds') {
    return `${formatLocalizedNumber(value, measurements.locale, REQUIRED_AMOUNT_OPTIONS)} ${t('seedDemand.unitSeeds')}`;
  }
  const inPounds = measurements.system !== 'metric' && measurements.toDisplay(value, 'smallWeight') >= OUNCES_PER_POUND;
  return inPounds
    ? measurements.text(value / 1000, 'weight')
    : measurements.text(value, 'smallWeight', REQUIRED_AMOUNT_OPTIONS);
}

/** The suggested packages in the unit they are entered in: seeds, or g and oz. */
export const formatPackageSelection = (
  row: SeedDemand,
  t: SeedDemandTranslator,
  measurements: Measurements,
): string => (
  (row.package_suggestion?.selection ?? [])
    .map((item) => {
      const size = item.size_unit === 'seeds'
        ? `${formatLocalizedNumber(item.size_value, measurements.locale)} ${t('seedDemand.unitSeeds')}`
        : measurements.text(item.size_value, 'smallWeight');
      return `${size}${item.count > 1 ? ` × ${item.count}` : ''}`;
    })
    .join(' + ')
);

/** Visible total, or null when the row shows its blockers instead; never a zero for missing. */
export const formatSeedDemandAmount = (
  row: SeedDemand,
  t: SeedDemandTranslator,
  measurements: Measurements,
): string | null => (
  row.required_amount_value === null || row.required_amount_unit === null
    ? null
    : formatRequiredSeedAmount(row.required_amount_value, row.required_amount_unit, t, measurements)
);
