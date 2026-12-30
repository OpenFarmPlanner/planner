import type { TFunction } from 'i18next';

import {
  editedMeasurement,
  formatMeasurement,
  formatMeasurementForInput,
  measurementUnitKey,
  toDisplayMeasurement,
  type MeasurementKind,
  type UnitSystem,
} from './measurementConversion';
import { parseLocalizedNumber } from './numberLocalization';

/**
 * The measurement helpers of `measurementConversion` for one unit system and
 * language, to hand to column builders and other plain helpers. All values are
 * metric; `metricOptions` are the number options used in a metric project.
 */
export interface Measurements {
  system: UnitSystem;
  locale: string;
  /** The unit symbol, for the `{{unit}}` placeholder of a text. */
  unit: (kind: MeasurementKind) => string;
  /** The shown number, without its unit. */
  number: (value: number, kind: MeasurementKind, metricOptions?: Intl.NumberFormatOptions) => string;
  /** The shown number and its unit symbol. */
  text: (value: number, kind: MeasurementKind, metricOptions?: Intl.NumberFormatOptions) => string;
  /** The text of an input field. */
  input: (value: number, kind: MeasurementKind, metricOptions?: Intl.NumberFormatOptions) => string;
  /** Like `toMetric` for a typed text; null when it is empty or not a number. */
  parse: (rawInput: string, kind: MeasurementKind, stored?: number | null) => number | null;
  toDisplay: (value: number, kind: MeasurementKind) => number;
  /** The metric value of an entered number; the stored one while both read the same. */
  toMetric: (value: number, kind: MeasurementKind, stored?: number | null) => number;
}

/** The metric symbol, for headings of files and screens that always hold metric values. */
export function metricUnit(kind: MeasurementKind, t: (key: string) => string): string {
  return t(measurementUnitKey(kind, 'metric'));
}

export function createMeasurements(system: UnitSystem, locale: string, t: TFunction): Measurements {
  const unit: Measurements['unit'] = (kind) => t(measurementUnitKey(kind, system));
  const number: Measurements['number'] = (value, kind, metricOptions) => (
    formatMeasurement(value, kind, system, locale, metricOptions)
  );
  return {
    system,
    locale,
    unit,
    number,
    text: (value, kind, metricOptions) => `${number(value, kind, metricOptions)} ${unit(kind)}`,
    input: (value, kind, metricOptions) => formatMeasurementForInput(value, kind, system, locale, metricOptions),
    parse: (rawInput, kind, stored) => {
      const entered = parseLocalizedNumber(rawInput, locale);
      return entered === null ? null : editedMeasurement(entered, stored, kind, system);
    },
    toDisplay: (value, kind) => toDisplayMeasurement(value, kind, system),
    toMetric: (value, kind, stored) => editedMeasurement(value, stored, kind, system),
  };
}
