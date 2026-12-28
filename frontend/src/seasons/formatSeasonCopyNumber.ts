import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';

/** Areas and counts in the season copy previews; a dash for a value that cannot be computed. */
export function formatSeasonCopyNumber(value: number | null): string {
  return value === null
    ? '–' : formatLocalizedNumber(value, getActiveFormattingLocale(), { maximumFractionDigits: 3 });
}
