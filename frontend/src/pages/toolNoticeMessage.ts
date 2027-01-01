import type { TFunction } from 'i18next';
import type { Measurements } from '../utils/measurements';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { generationLimits, plantClearanceMessage } from './graphicalMeasurementTexts';
import type { ToolNotice } from './useIndividualPlants';

/** Why a drawn row or area was not added, shown wherever the planting tool is in use. */
export function toolNoticeMessage(t: TFunction, notice: ToolNotice, measurements: Measurements): string {
  const locale = getActiveFormattingLocale();
  const number = (value: number) => formatLocalizedNumber(value, locale, { maximumFractionDigits: 0 });
  if (notice.problem === 'locationSizeMissing') return t('fields:individualPlants.locationSizeMissing');
  if (notice.clearance) return plantClearanceMessage(t, notice.clearance, measurements);
  const values = {
    max: number(notice.max), cap: number(notice.cap), free: number(notice.free),
    ...generationLimits(measurements),
    bound: notice.bound, other: notice.other,
  };
  return t(`fields:individualPlants.generation.${notice.problem}`, values);
}
