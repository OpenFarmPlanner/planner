import type { TFunction } from 'i18next';
import type { PublishInlineFieldUpdates } from '../api/types';
import { parseMonthDay } from '../utils/monthDay';
import { splitAnnualHarvestWindow } from './annualHarvestWindow';

export type PublishInlineFieldKey = keyof PublishInlineFieldUpdates;
export type PublishInlineFieldDrafts = Partial<Record<PublishInlineFieldKey, string>>;

/** Required fields the publish dialog can fill in place; each has its own disabled-action tooltip. */
export const INLINE_REQUIRED_FIELD_KEYS: ReadonlySet<string> = new Set<PublishInlineFieldKey>([
  'growth_duration_days',
  'annual_harvest_window',
]);

const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

const parseWholeNumber = (raw: string | undefined): number | null => {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return null;
  if (!NON_NEGATIVE_INT_PATTERN.test(trimmed)) return Number.NaN;
  return Number.parseInt(trimmed, 10);
};

export interface ParsedPublishInlineFields {
  updates: PublishInlineFieldUpdates;
  errors: Record<string, string>;
  hasErrors: boolean;
}

export function parsePublishInlineFields(
  drafts: PublishInlineFieldDrafts,
  t: TFunction,
): ParsedPublishInlineFields {
  const updates: PublishInlineFieldUpdates = {};
  const errors: Record<string, string> = {};

  const growth = parseWholeNumber(drafts.growth_duration_days);
  if (growth !== null) {
    if (Number.isNaN(growth) || growth < 0) {
      errors.growth_duration_days = t('form.growthDurationDaysError');
    } else {
      updates.growth_duration_days = growth;
    }
  }

  const harvest = parseWholeNumber(drafts.harvest_duration_days);
  if (harvest !== null) {
    if (Number.isNaN(harvest) || harvest < 0) {
      errors.harvest_duration_days = t('form.harvestDurationDaysError');
    } else {
      updates.harvest_duration_days = harvest;
    }
  }

  const standingTime = parseWholeNumber(drafts.standing_time_years);
  if (standingTime !== null) {
    if (Number.isNaN(standingTime) || standingTime < 1) {
      errors.standing_time_years = t('siteHealth.standingTimeRequired');
    } else {
      updates.standing_time_years = standingTime;
    }
  }

  const rawWindow = drafts.annual_harvest_window ?? '';
  if (rawWindow) {
    const [start, end] = splitAnnualHarvestWindow(rawWindow);
    const validStart = Boolean(parseMonthDay(start));
    const validEnd = Boolean(parseMonthDay(end));
    if (start && !validStart) errors['annual_harvest_window.start'] = t('annualHarvest.invalidDate');
    if (end && !validEnd) errors['annual_harvest_window.end'] = t('annualHarvest.invalidDate');
    if (validStart && !end) errors['annual_harvest_window.end'] = t('annualHarvest.missingEnd');
    if (validEnd && !start) errors['annual_harvest_window.start'] = t('annualHarvest.missingStart');
    if (!start && !end) errors['annual_harvest_window.start'] = t('annualHarvest.invalidDate');
    if (validStart && validEnd) {
      updates.annual_harvest_window = `${start}/${end}`;
    }
  }

  return { updates, errors, hasErrors: Object.keys(errors).length > 0 };
}
