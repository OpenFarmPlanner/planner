import {
  centimetersToMeters,
  isSameMeasurement,
  metersToCentimeters,
  toDisplayLimit,
  type MeasurementKind,
} from './measurementConversion';
import type { Measurements } from './measurements';
import { parseLocalizedNumber } from './numberLocalization';

/**
 * How Graphic shows metres (docs/units.md): `extent` for sizes, positions and plant diameters in m or
 * ft, `spacing` for plant and row distances and edge margins in m or in. All values are metres.
 */
export type MetreRole = 'extent' | 'spacing';

export interface MetreDisplay {
  unit: string;
  number: (metres: number, metricOptions?: Intl.NumberFormatOptions) => string;
  text: (metres: number, metricOptions?: Intl.NumberFormatOptions) => string;
  input: (metres: number, metricOptions?: Intl.NumberFormatOptions) => string;
  toDisplay: (metres: number) => number;
  /** The smallest or largest number to name for a metric limit. */
  limit: (metres: number, bound: 'min' | 'max') => number;
  /**
   * Metres of an entered number, or null when it has more decimals than are kept. The first of `known`
   * that reads the same is used instead, so a shown value or bed side stays exact.
   */
  fromDisplay: (entered: number, metricDecimals: number, known?: readonly (number | null | undefined)[]) => number | null;
  /** `fromDisplay` for a typed text. */
  parse: (raw: string, metricDecimals: number, known?: readonly (number | null | undefined)[]) => number | null;
}

/** Decimals of stored metres, which hold every 1/8 in. */
const METRE_DECIMALS = 6;

export function metreDisplay(measurements: Measurements, role: MetreRole): MetreDisplay {
  const { system, locale } = measurements;
  const metric = system === 'metric';
  const kind: MeasurementKind = metric || role === 'extent' ? 'length' : 'smallLength';
  const inches = kind === 'smallLength';
  const toKind = (metres: number) => (inches ? metersToCentimeters(metres)! : metres);
  const toMetres = (value: number) => (inches ? Number(centimetersToMeters(value)!.toFixed(METRE_DECIMALS)) : value);
  const fromDisplay: MetreDisplay['fromDisplay'] = (entered, metricDecimals, known = []) => {
    if (metric) return known.includes(entered) || Number(entered.toFixed(metricDecimals)) === entered ? entered : null;
    const value = measurements.toMetric(entered, kind);
    if (measurements.toDisplay(value, kind) !== entered) return null;
    return known.find(item => item != null && isSameMeasurement(toKind(item), value, kind, system)) ?? toMetres(value);
  };
  return {
    unit: measurements.unit(kind),
    number: (metres, options) => measurements.number(toKind(metres), kind, options),
    text: (metres, options) => measurements.text(toKind(metres), kind, options),
    input: (metres, options) => measurements.input(toKind(metres), kind, options),
    toDisplay: metres => measurements.toDisplay(toKind(metres), kind),
    limit: (metres, bound) => toDisplayLimit(toKind(metres), bound, kind, system),
    fromDisplay,
    parse: (raw, metricDecimals, known) => {
      const entered = parseLocalizedNumber(raw, locale);
      return entered === null ? null : fromDisplay(entered, metricDecimals, known);
    },
  };
}
