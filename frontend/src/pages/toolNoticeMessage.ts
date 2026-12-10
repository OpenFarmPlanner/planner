import type { TFunction } from 'i18next';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import type { ToolNotice } from './useIndividualPlants';

/** Why a drawn row or area was not added, shown wherever the planting tool is in use. */
export function toolNoticeMessage(t: TFunction, notice: ToolNotice): string {
  const locale = getActiveFormattingLocale();
  const number = (value: number, maxPlaces = 2) => formatLocalizedNumber(value, locale, { maximumFractionDigits: maxPlaces });
  return notice.clearance ? t(`fields:individualPlants.diagnostics.noFit.${notice.clearance.axis}`, {
    extent: number(notice.clearance.extent, 3), required: number(notice.clearance.required, 3),
  }) : t(`fields:individualPlants.generation.${notice.problem}`, {
    max: number(notice.max, 0), cap: number(notice.cap, 0), free: number(notice.free, 0),
    bound: notice.bound, other: notice.other,
  });
}
