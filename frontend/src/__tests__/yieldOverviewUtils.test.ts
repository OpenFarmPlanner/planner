import { describe, expect, it } from 'vitest';
import {
  formatCompactYield,
  formatForecastTableYield,
  formatIsoWeek,
  formatSegmentYield,
  formatYieldAxisTick,
  getYieldAxisLabelStep,
  mergeCropYields,
  shownYield,
  yieldAxis,
  type YieldCalendarCrop,
} from '../pages/yieldOverviewUtils';
import { formatDateToAPI } from '../utils/isoDate';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { testMeasurements } from './helpers/measurements';

describe('formatCompactYield', () => {
  it('keeps one fraction digit for small values', () => {
    expect(formatCompactYield(4.25, 'en-US')).toBe('4.3');
  });

  it('drops fraction digits for values of ten or more', () => {
    expect(formatCompactYield(12.7, 'en-US')).toBe('13');
  });

  it('never formats a small positive forecast as zero', () => {
    expect(formatCompactYield(0, 'de-DE')).toBe('0');
    expect(formatCompactYield(0.04, 'de-DE')).toBe('0,04');
    expect(formatCompactYield(0.012, 'de-DE')).toBe('0,012');
    expect(formatCompactYield(0.004, 'de-DE')).toBe('0,004');
    expect(formatCompactYield(0.001, 'en-US')).toBe('0.001');
    expect(formatCompactYield(0.0002, 'de-DE')).toBe('< 0,001');
    expect(formatCompactYield(0.0002, 'en-US')).toBe('< 0.001');

    expect(formatSegmentYield(0.012, 'de-DE')).toBe('0,012');
    expect(formatSegmentYield(0.004, 'de-DE')).toBe('0,004');
    expect(formatSegmentYield(0.0002, 'de-DE')).toBe('< 0,001');

    expect(formatYieldAxisTick(0.004, 'de-DE')).toBe('0,004');
    expect(formatYieldAxisTick(0.0002, 'en-US')).toBe('< 0.001');

    expect(formatForecastTableYield(0.004, 'de-DE')).toBe('0,004');
    expect(formatForecastTableYield(0.0002, 'de-DE')).toBe('< 0,001');
    expect(formatForecastTableYield(0, 'de-DE')).toBe('0');
  });
});

// Every supported UI language; only English keeps the decimal point (#1132).
const YIELD_LABELS_BY_LANGUAGE = [
  { language: 'de', compact: '8,4', tick: '20,4', segment: '0,75' },
  { language: 'en', compact: '8.4', tick: '20.4', segment: '0.75' },
  { language: 'fr', compact: '8,4', tick: '20,4', segment: '0,75' },
  { language: 'es', compact: '8,4', tick: '20,4', segment: '0,75' },
  { language: 'it', compact: '8,4', tick: '20,4', segment: '0,75' },
  { language: 'pt', compact: '8,4', tick: '20,4', segment: '0,75' },
  { language: 'nl', compact: '8,4', tick: '20,4', segment: '0,75' },
] as const;

describe.each(YIELD_LABELS_BY_LANGUAGE)('yield labels in $language', ({ language, compact, tick, segment }) => {
  const locale = resolveLocaleFromLanguage(language);

  it('formats the legend total with the language decimal separator', () => {
    expect(formatCompactYield(8.4, locale)).toBe(compact);
  });

  it('formats an axis tick with one fraction digit', () => {
    expect(formatYieldAxisTick(20.4, locale)).toBe(tick);
    expect(formatYieldAxisTick(0, locale)).toBe(language === 'en' ? '0.0' : '0,0');
  });

  it('formats an exact segment yield with two fraction digits', () => {
    expect(formatSegmentYield(0.75, locale)).toBe(segment);
    expect(formatSegmentYield(4, locale)).toBe(language === 'en' ? '4.00' : '4,00');
  });
});

describe('yields in US units', () => {
  const us = testMeasurements('us_customary', 'en-US');
  const pounds = (value: number) => us.toMetric(value, 'weight');

  it('formats pounds and never a small forecast as zero', () => {
    expect(formatCompactYield(pounds(4.25), 'en-US', us)).toBe('4.3');
    expect(formatCompactYield(pounds(12.7), 'en-US', us)).toBe('13');
    expect(formatCompactYield(pounds(0.04), 'en-US', us)).toBe('0.04');
    expect(formatCompactYield(0.001, 'en-US', us)).toBe('< 0.01');
    expect(formatSegmentYield(pounds(0.75), 'en-US', us)).toBe('0.75');
    expect(formatForecastTableYield(0.001, 'en-US', us)).toBe('< 0.01');
    expect(formatForecastTableYield(0, 'en-US', us)).toBe('0');
  });

  it.each([
    [10, ['0', '2.5', '5', '7.5', '10']], [17, ['0', '5', '10', '15', '20']], [0.37, ['0', '0.1', '0.2', '0.3', '0.4']],
    [4321, ['0', '1,500', '3,000', '4,500', '6,000']],
  ])('ends the axis for %s lb at a round number', (peak, ticks) => {
    const axis = yieldAxis(pounds(peak), us);
    expect(axis.ticks).toEqual(ticks);
    expect(axis.top).toBeGreaterThanOrEqual(pounds(peak) - 1e-9);
    expect(shownYield(axis.top, us)).toBe(Number(ticks[4].replace(',', '')));
  });

  it('keeps the metric axis at the tallest column', () => {
    expect(yieldAxis(6, testMeasurements())).toEqual({ top: 6, ticks: ['0,0', '1,5', '3,0', '4,5', '6,0'] });
    expect(yieldAxis(0, testMeasurements())).toEqual({ top: 0, ticks: ['0,0'] });
    expect(yieldAxis(0, us)).toEqual({ top: 0, ticks: ['0'] });
  });
});

describe('formatDateToAPI', () => {
  it('formats a date as YYYY-MM-DD with zero padding', () => {
    expect(formatDateToAPI(new Date(2024, 0, 5))).toBe('2024-01-05');
  });
});

describe('formatIsoWeek', () => {
  it('returns the ISO week for a mid-year date', () => {
    // 2024-01-04 falls in ISO week 1.
    expect(formatIsoWeek(new Date(Date.UTC(2024, 0, 4)))).toBe('2024-W01');
  });

  it('assigns the last days of the year to the first ISO week when applicable', () => {
    // 2019-12-30 belongs to ISO week 1 of 2020.
    expect(formatIsoWeek(new Date(Date.UTC(2019, 11, 30)))).toBe('2020-W01');
  });
});

describe('mergeCropYields', () => {
  it('sums yields for entries sharing a crop id', () => {
    const crops = [
      { crop_id: 1, yield: 2 },
      { crop_id: 2, yield: 5 },
      { crop_id: 1, yield: 3 },
    ] as unknown as YieldCalendarCrop[];

    const merged = mergeCropYields(crops);

    expect(merged).toHaveLength(2);
    expect(merged.find((entry) => entry.crop_id === 1)?.yield).toBe(5);
    expect(merged.find((entry) => entry.crop_id === 2)?.yield).toBe(5);
  });
});

describe('getYieldAxisLabelStep', () => {
  it('returns 1 when there is enough room per column', () => {
    expect(getYieldAxisLabelStep(1000, 10, 'week')).toBe(1);
  });

  it('increases the step when columns get too narrow', () => {
    expect(getYieldAxisLabelStep(100, 20, 'week')).toBeGreaterThan(1);
  });
});
