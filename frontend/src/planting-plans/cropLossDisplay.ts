import type { TFunction } from 'i18next';
import type { CropLoss } from '../api/types';
import { createMeasurements } from '../utils/measurements';
import { formatLocalizedNumber } from '../utils/numberLocalization';

/** `measurements` gives the project's units; without them an area is metric (docs/units.md, parts 3 and 4). */
export function formatCropLossExtent(
  { extent_unit: unit, extent_value: value }: Pick<CropLoss, 'extent_unit' | 'extent_value'>,
  locale: string,
  t: TFunction,
  measurements = createMeasurements('metric', locale, t),
): string {
  if (value === null || !unit) return '';
  const amount = Number(value);
  if (unit === 'percent') {
    return formatLocalizedNumber(amount / 100, locale, { style: 'percent', maximumFractionDigits: 3 });
  }
  return unit === 'plants'
    ? t('cropLosses.extentPlants', {
      count: amount, value: formatLocalizedNumber(amount, locale, { maximumFractionDigits: 3 }),
    })
    : t('cropLosses.extentArea', {
      value: measurements.number(amount, 'area', { maximumFractionDigits: 3 }), unit: measurements.unit('area'),
    });
}
