import type { MeasurementKind } from '../utils/measurementConversion';
import type { Measurements } from '../utils/measurements';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';

/** Areas and counts in the season copy previews; a dash for a value that cannot be computed. */
export function formatSeasonCopyNumber(value: number | null): string {
  return value === null
    ? '–' : formatLocalizedNumber(value, getActiveFormattingLocale(), { maximumFractionDigits: 3 });
}

/** A metric value of those previews in project units; its unit is part of the text around it. */
export function formatSeasonCopyMeasurement(
  value: number | null, kind: MeasurementKind, { system, number }: Measurements,
): string {
  return value === null || system === 'metric'
    ? formatSeasonCopyNumber(value) : number(value, kind);
}
