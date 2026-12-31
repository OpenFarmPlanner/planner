import { describe, expect, it } from 'vitest';

import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import {
  capacityArea,
  centimetersToMeters,
  editedMeasurement,
  exceedsArea,
  footGridArea,
  formatMeasurement,
  formatMeasurementForInput,
  isFootArea,
  isSameMeasurement,
  measurementUnitKey,
  metersToCentimeters,
  metersToRoundedCentimeters,
  parseMeasurement,
  toDisplayLimit,
  toDisplayMeasurement,
  toMetricMeasurement,
  type MeasurementKind,
} from '../utils/measurementConversion';
import { formatLocalizedNumber, formatLocalizedNumberForInput, resolveLocaleFromLanguage } from '../utils/numberLocalization';

describe('measurementConversion', () => {
  it('rounds metre values at the centimetre form boundary', () => {
    expect(metersToRoundedCentimeters(0)).toBe(0);
    expect(metersToRoundedCentimeters(0.124)).toBe(12);
    expect(metersToRoundedCentimeters(0.125)).toBe(13);
  });

  it('keeps fractional centimetres without floating-point noise', () => {
    expect(metersToCentimeters(0.015)).toBe(1.5);
    expect(metersToCentimeters(0.035)).toBe(3.5);
    expect(metersToCentimeters(null)).toBeUndefined();
  });

  it('keeps absent metre values out of form drafts', () => {
    expect(metersToRoundedCentimeters(null)).toBeUndefined();
    expect(metersToRoundedCentimeters(undefined)).toBeUndefined();
  });

  it('converts centimetres to SI storage values and normalizes absence', () => {
    expect(centimetersToMeters(12.5)).toBe(0.125);
    expect(centimetersToMeters(0)).toBe(0);
    expect(centimetersToMeters(null)).toBeNull();
    expect(centimetersToMeters(undefined)).toBeNull();
  });
});

const LANGUAGES = SUPPORTED_LANGUAGES.map(({ code }) => code);

const hundredths = (last: number) => Array.from({ length: last }, (_, index) => (index + 1) / 100);
const eighths = (last: number) => Array.from({ length: last * 8 }, (_, index) => (index + 1) / 8);

const TYPICAL_US_VALUES: Record<MeasurementKind, number[]> = {
  length: [...hundredths(2000), 2.5, 50, 100, 300.25, 1234.56],
  smallLength: [...hundredths(2000), ...eighths(48), 60, 72.5],
  area: [...hundredths(2000), 5, 250, 43560, 123456.78],
  weight: [...hundredths(2000), 1, 25.5, 2000, 12345.67],
  smallWeight: [...hundredths(2000), ...eighths(16), 0.5, 32],
  smallHarvestWeight: [...hundredths(2000), ...eighths(16), 0.5, 32],
  yieldPerArea: [...hundredths(500), 0.5, 1.25],
  seedWeightPerArea: [...hundredths(500), ...eighths(8), 1],
  seedWeightPerRow: [...hundredths(500), ...eighths(8), 1],
  countPerArea: [...hundredths(500), 25, 120],
  countPerRow: [...hundredths(500), 30, 120.5],
  temperature: [-20, 32, 41, 65, 70, 95, 212],
};
const KINDS = Object.keys(TYPICAL_US_VALUES) as MeasurementKind[];

describe('US customary measurements', () => {
  it.each(KINDS)('shows a typed %s exactly as typed after it was stored', (kind) => {
    const changed = TYPICAL_US_VALUES[kind].filter((typed) => (
      toDisplayMeasurement(toMetricMeasurement(typed, kind, 'us_customary'), kind, 'us_customary') !== typed
    ));
    expect(changed).toEqual([]);
  });

  it('converts to the exact metric value', () => {
    const metric = (value: number, kind: MeasurementKind) => toMetricMeasurement(value, kind, 'us_customary');
    expect(metric(2.5, 'length')).toBe(0.762);
    expect(metric(2.5, 'smallLength')).toBe(6.35);
    expect(metric(0.125, 'smallLength')).toBe(0.3175);
    expect(metric(250, 'area')).toBe(23.22576);
    expect(metric(1, 'weight')).toBe(0.45359237);
    expect(metric(0.5, 'smallWeight')).toBe(14.175);
    expect(metric(1, 'smallHarvestWeight')).toBe(28.349523125);
    expect(metric(1, 'seedWeightPerArea')).toBeCloseTo(3.051517, 6);
    expect(metric(1, 'seedWeightPerRow')).toBeCloseTo(0.930102, 6);
    expect(metric(1, 'yieldPerArea')).toBe(4.882);
    expect(metric(50, 'temperature')).toBe(10);
  });

  it('rounds metric values to a sensible number of decimals', () => {
    const shown = (value: number, kind: MeasurementKind) => toDisplayMeasurement(value, kind, 'us_customary');
    expect(shown(30, 'length')).toBe(98.43);
    expect(shown(25, 'smallLength')).toBe(9.84);
    expect(shown(0.3175, 'smallLength')).toBe(0.125);
    expect(shown(24, 'area')).toBe(258.33);
    expect(shown(18, 'temperature')).toBe(64);
  });

  it('formats and parses in the number format of the language', () => {
    expect(formatMeasurement(1000, 'area', 'us_customary', 'de-DE')).toBe('10.763,91');
    expect(formatMeasurementForInput(1000, 'area', 'us_customary', 'de-DE')).toBe('10763,91');
    expect(formatMeasurement(6.35, 'smallLength', 'us_customary', 'en-US')).toBe('2.5');
    expect(parseMeasurement('2,5', 'smallLength', 'us_customary', 'de-DE')).toBe(6.35);
    expect(parseMeasurement('2.5', 'smallLength', 'us_customary', 'en-US')).toBe(6.35);
    expect(parseMeasurement('', 'smallLength', 'us_customary', 'en-US')).toBeNull();
    expect(parseMeasurement('wide', 'smallLength', 'us_customary', 'en-US')).toBeNull();
  });

  it.each(LANGUAGES)('reads back its own input text in %s', (language) => {
    const locale = resolveLocaleFromLanguage(language);
    for (const kind of KINDS) {
      for (const typed of TYPICAL_US_VALUES[kind].slice(-5)) {
        const stored = toMetricMeasurement(typed, kind, 'us_customary');
        const text = formatMeasurementForInput(stored, kind, 'us_customary', locale);
        expect(parseMeasurement(text, kind, 'us_customary', locale)).toBe(stored);
      }
    }
  });

  it('names limits that are valid when they are entered', () => {
    const metricLimits: Array<[number, MeasurementKind]> = [
      [0.01, 'area'], [0.1, 'area'], [1, 'smallLength'], [0.1, 'length'], [100, 'smallLength'],
      [0.001, 'weight'], [23.22576, 'area'], [60, 'temperature'], [-5, 'temperature'],
    ];
    for (const [limit, kind] of metricLimits) {
      const min = toDisplayLimit(limit, 'min', kind, 'us_customary');
      const max = toDisplayLimit(limit, 'max', kind, 'us_customary');
      expect(toMetricMeasurement(min, kind, 'us_customary')).toBeGreaterThanOrEqual(limit);
      expect(toMetricMeasurement(max, kind, 'us_customary')).toBeLessThanOrEqual(limit);
    }
    expect(toDisplayLimit(0.01, 'min', 'area', 'us_customary')).toBe(0.11);
    expect(toDisplayLimit(100, 'max', 'smallLength', 'us_customary')).toBe(39.37);
  });

  it('does not report a rounding difference as a change', () => {
    expect(isSameMeasurement(25, 24.9936, 'smallLength', 'us_customary')).toBe(true);
    expect(isSameMeasurement(25, 25.4, 'smallLength', 'us_customary')).toBe(false);
    expect(isSameMeasurement(null, undefined, 'area', 'us_customary')).toBe(true);
    expect(isSameMeasurement(null, 0, 'area', 'us_customary')).toBe(false);
  });
});

describe('values of an edit', () => {
  it('keeps the stored value as long as it reads the same', () => {
    expect(editedMeasurement(9.84, 25, 'smallLength', 'us_customary')).toBe(25);
    expect(editedMeasurement(9.85, 25, 'smallLength', 'us_customary')).toBe(25.019);
    expect(editedMeasurement(9.84, null, 'smallLength', 'us_customary')).toBe(24.9936);
    expect(editedMeasurement(25.0001, 25, 'smallLength', 'metric')).toBe(25.0001);
  });
});

describe('areas measured in feet', () => {
  it('multiplies sides in whole 0.01 ft exactly and leaves metric sides to the caller', () => {
    expect(footGridArea(30.48, 0.762)).toBe(23.22576);
    expect(footGridArea(0.3048, 0.3048)).toBe(0.09290304);
    expect(footGridArea(30, 0.75)).toBeNull();
    expect(footGridArea(30.48, 0.75)).toBeNull();
  });

  it('recognizes whole 0.01 ft² but no usual metric area', () => {
    for (const squareFeet of [0.01, 1, 50, 250, 43560, 123456.78]) {
      expect(isFootArea(toMetricMeasurement(squareFeet, 'area', 'us_customary'))).toBe(true);
    }
    const metric = Array.from({ length: 5000 }, (_, index) => (index + 1) / 10);
    expect(metric.filter(isFootArea)).toEqual([]);
  });

  it('ignores floating-point noise when comparing summed areas', () => {
    const plan = toMetricMeasurement(50, 'area', 'us_customary');
    expect(exceedsArea(plan + plan + plan + plan + plan, 23.22576)).toBe(false);
    expect(exceedsArea(23.2258, 23.22576)).toBe(true);
    expect(exceedsArea(10.01, 10)).toBe(true);
  });
});

describe('capacityArea (#3405)', () => {
  it('matches backend farm/measurements.py capacity_area for metric, foot and edge cases', () => {
    const squareFoot = 0.09290304;
    const cases: Array<[number | string | null | undefined, number | null | undefined, number | null | undefined, number | null]> = [
      [1.4, 1.2, 1.2, 1.44],
      [0.9, 1.25, 0.75, 0.94],
      [13.7, 18.3, 0.75, 13.73],
      [14.0, 18.7, 0.75, 14.03],
      [14.3, 19.1, 0.75, 14.33],
      [1.4, 2.9, 0.5, 1.45],
      [2.9, 1.2, 2.4, 2.9],
      [13.9, 18.5, 0.75, 13.9],
      [12.0, 1.2, 10.0, 12.0],
      [10.0, null, null, 10.0],
      [250 * squareFoot, 30.48, 0.762, 250 * squareFoot],
      // Contradictory sides do not override an unrelated stored area.
      [5.0, 10.0, 1.0, 5.0],
      [null, 1.2, 1.2, null],
      // Exact decimal edge cases: string inputs, 0.05 tolerance boundary, half-up binary float halves.
      ['1.4', 1.2, 1.2, 1.44],
      ['13.7', 18.3, 0.75, 13.73],
      [1.4, 2.92, 0.5, 1.4],
      [0.5, 1.05, 0.5, 0.53],
      [14.5, 3.81, 3.81, 14.5161],
    ];
    for (const [stored, length, width, expected] of cases) {
      expect(capacityArea(stored, length, width)).toBe(expected);
    }
  });
});

describe('metric measurements', () => {
  const values = [0, 0.005, 0.125, 1.5, 12.345678, 1000, 98765.4321];
  const options = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

  it.each(KINDS)('leaves %s values, texts and limits untouched', (kind) => {
    for (const value of values) {
      expect(toDisplayMeasurement(value, kind, 'metric')).toBe(value);
      expect(toMetricMeasurement(value, kind, 'metric')).toBe(value);
      expect(toDisplayLimit(value, 'min', kind, 'metric')).toBe(value);
      expect(toDisplayLimit(value, 'max', kind, 'metric')).toBe(value);
      for (const language of LANGUAGES) {
        const locale = resolveLocaleFromLanguage(language);
        expect(formatMeasurement(value, kind, 'metric', locale)).toBe(formatLocalizedNumber(value, locale));
        expect(formatMeasurement(value, kind, 'metric', locale, options))
          .toBe(formatLocalizedNumber(value, locale, options));
        expect(formatMeasurementForInput(value, kind, 'metric', locale))
          .toBe(formatLocalizedNumberForInput(value, locale));
        expect(parseMeasurement(formatMeasurementForInput(value, kind, 'metric', locale), kind, 'metric', locale))
          .toBe(value);
      }
    }
  });

  it('compares exactly', () => {
    expect(isSameMeasurement(25, 25.0001, 'smallLength', 'metric')).toBe(false);
    expect(isSameMeasurement(25, 25, 'smallLength', 'metric')).toBe(true);
  });
});

describe('unit symbols', () => {
  it.each(LANGUAGES)('exist for every kind and system in %s', async (language) => {
    const common = (await import(`../i18n/locales/${language}/common.json`)) as { default: { units: Record<string, string> } };
    for (const system of ['metric', 'us_customary'] as const) {
      const symbols = KINDS.map((kind) => common.default.units[measurementUnitKey(kind, system).replace('common:units.', '')]);
      expect(symbols.every(Boolean)).toBe(true);
      // Harvests in g or oz share their symbol with the other small weights.
      expect(new Set(symbols).size).toBe(KINDS.length - 1);
    }
  });
});
