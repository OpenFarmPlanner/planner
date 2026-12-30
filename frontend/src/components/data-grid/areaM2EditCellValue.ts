import { formatMeasurementForInput, type MeasurementKind, type UnitSystem } from '../../utils/measurementConversion';

/**
 * Computes the initial string shown in the area (m²) edit cell input.
 *
 * A non-numeric raw string (e.g. an in-progress "3x4" area expression) is kept
 * verbatim; numeric values are locale-formatted without grouping; otherwise a
 * numeric fallback is used, and finally an empty string. Numbers are metric and
 * shown in the units of `system`.
 */
export function getInitialInputValue(
  value: unknown,
  fallbackValue: number | null | undefined,
  locale: string,
  kind: MeasurementKind = 'area',
  system: UnitSystem = 'metric',
): string {
  const format = (metricValue: number) => (
    formatMeasurementForInput(metricValue, kind, system, locale, { maximumFractionDigits: 2 })
  );
  if (typeof value === 'string' && value.trim() !== '' && Number.isNaN(Number(value))) {
    return value;
  }
  const normalizedValue =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : null;
  if (typeof normalizedValue === 'number' && !Number.isNaN(normalizedValue)) {
    return format(normalizedValue);
  }
  if (typeof fallbackValue === 'number' && !Number.isNaN(fallbackValue)) {
    return format(fallbackValue);
  }
  return '';
}
