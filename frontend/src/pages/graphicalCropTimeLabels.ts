import type { TFunction } from 'i18next';
import { formatCalendarDate } from '../utils/dateFormat';
import type { BedCultivationPlan, CropReference } from './graphicalCultivation';

const monthFormatters = new Map<string, Intl.DateTimeFormat>();

export function formatCropTimelineMonths(dates: readonly string[], locale: string): string[] {
  let formatter = monthFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' });
    monthFormatters.set(locale, formatter);
  }
  return [...new Set(dates.map(date => formatter.format(new Date(date))))];
}

export function formatCropInterval(start: string, end: string, t: TFunction, compact = false): string {
  const first = formatCalendarDate(start, { compact });
  return start === end ? first : t('graphical.display.range', {
    start: first, end: formatCalendarDate(end, { compact }),
  });
}

export function formatCropReference(reference: CropReference, t: TFunction, compact = false): string {
  if (reference.kind === 'season') return t('graphical.display.entireSeason');
  if (reference.kind === 'range') return formatCropInterval(reference.start, reference.end, t, compact);
  return formatCalendarDate(reference.date, { compact });
}

export function formatCropOccupation(plan: BedCultivationPlan, t: TFunction): string | null {
  if (plan.start && plan.end) return formatCropInterval(plan.start, plan.end, t);
  if (plan.start) return t('graphical.display.occupationFrom', { date: formatCalendarDate(plan.start) });
  if (plan.end) return t('graphical.display.occupationUntil', { date: formatCalendarDate(plan.end) });
  return null;
}
