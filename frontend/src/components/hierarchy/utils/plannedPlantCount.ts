import type { TFunction } from 'i18next';
import { formatLocalizedNumber } from '../../../utils/numberLocalization';
import type { PlannedPlantCount } from './types';

export function formatPlannedPlantQuantity(count: PlannedPlantCount, locale: string): string {
  if (count.quantity === null) return '';
  return `${count.estimated ? '≈ ' : ''}${formatLocalizedNumber(count.quantity, locale)}`;
}

export function describePlannedPlantCount(count: PlannedPlantCount, t: TFunction, locale: string): string {
  const formatted = formatPlannedPlantQuantity(count, locale);
  if (count.quantity === null) return t('hierarchy:plantCounts.unknown');
  return count.hasUnknown
    ? t('hierarchy:plantCounts.partial', { formatted })
    : t('hierarchy:plantCounts.label', { formatted });
}
