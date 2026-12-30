import { describe, expect, it } from 'vitest';
import type { HierarchyRow } from '../components/hierarchy/utils/types';
import {
  calculateAreaValue,
  formatBedAreaOverflowValues,
  formatDimensionDisplayValue,
  getDimensionRowState,
  isDimensionCellIncomplete,
} from '../components/hierarchy/utils/dimensionCellState';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { testMeasurements } from './helpers/measurements';

const row = (overrides: Partial<HierarchyRow>): HierarchyRow =>
  (({
    id: 1,
    level: 0,
    type: 'bed',
    ...overrides
  }) as HierarchyRow);

describe('calculateAreaValue', () => {
  it('gives a location its gross area only from both dimensions', () => {
    expect(calculateAreaValue(row({ type: 'location', area_sqm: 5 }))).toBeUndefined();
    expect(calculateAreaValue(row({ type: 'location', length_m: 40 }))).toBeUndefined();
    expect(calculateAreaValue(row({ type: 'location', length_m: 42.5, width_m: 18.4 }))).toBe(782);
  });

  it('multiplies length and width, rounded to one decimal', () => {
    expect(calculateAreaValue(row({ length_m: 2.5, width_m: 1.33 }))).toBe(3.3);
  });

  it('falls back to the stored area when a dimension is missing', () => {
    expect(calculateAreaValue(row({ length_m: 2, area_sqm: 9 }))).toBe(9);
  });
});

describe('getDimensionRowState', () => {
  it('returns null for location rows', () => {
    expect(getDimensionRowState(row({ type: 'location' }))).toBeNull();
  });

  it('reports which dimensions are present, parsing string values', () => {
    expect(getDimensionRowState(row({ length_m: 2, width_m: null, area_sqm: '3,5' }))).toEqual({
      hasLength: true,
      hasWidth: false,
      hasAreaValue: true,
    });
  });
});

describe('isDimensionCellIncomplete', () => {
  const state = (over: Partial<ReturnType<typeof getDimensionRowState>>) => ({
    hasLength: false,
    hasWidth: false,
    hasAreaValue: false,
    ...over,
  });

  it('flags an empty length cell', () => {
    expect(isDimensionCellIncomplete('length', state({ hasLength: false }))).toBe(true);
    expect(isDimensionCellIncomplete('length', state({ hasLength: true }))).toBe(false);
  });

  it('treats the area cell as complete when a stored area exists', () => {
    expect(isDimensionCellIncomplete('area', state({ hasAreaValue: true }))).toBe(false);
  });

  it('treats the area cell as complete when both length and width exist', () => {
    expect(isDimensionCellIncomplete('area', state({ hasLength: true, hasWidth: true }))).toBe(false);
  });

  it('flags the area cell when neither an area nor a full length/width pair exists', () => {
    expect(isDimensionCellIncomplete('area', state({ hasLength: true }))).toBe(true);
  });
});

// Every supported UI language; only English keeps the decimal point (#1132).
describe.each([
  { language: 'de', width: '0,75', area: '21,6', overflow: '100,00' },
  { language: 'en', width: '0.75', area: '21.6', overflow: '100.00' },
  { language: 'fr', width: '0,75', area: '21,6', overflow: '100,00' },
  { language: 'es', width: '0,75', area: '21,6', overflow: '100,00' },
  { language: 'it', width: '0,75', area: '21,6', overflow: '100,00' },
  { language: 'pt', width: '0,75', area: '21,6', overflow: '100,00' },
  { language: 'nl', width: '0,75', area: '21,6', overflow: '100,00' },
] as const)('dimension display in $language', ({ language, width, area, overflow }) => {
  const locale = resolveLocaleFromLanguage(language);

  it('formats dimensions and areas in the language of the UI', () => {
    expect(formatDimensionDisplayValue(0.75, locale)).toBe(width);
    expect(formatDimensionDisplayValue(21.6, locale)).toBe(area);
    expect(formatDimensionDisplayValue(12, locale)).toBe('12');
  });

  it('formats the bed-area overflow message values with two fraction digits', () => {
    expect(formatBedAreaOverflowValues(100, 100, testMeasurements('metric', locale)))
      .toEqual({ sum: overflow, max: overflow, unit: 'm²' });
  });
});

describe('dimensions in a project with US customary units', () => {
  it('keeps the exact area of sides measured in feet, which a metric project rounds', () => {
    const bed = { type: 'bed' as const, length_m: 30.48, width_m: 0.762 };
    expect(calculateAreaValue(bed, 'us_customary')).toBe(23.22576);
    expect(calculateAreaValue(bed)).toBe(23.2);
  });

  it('names the overflow in square feet', () => {
    expect(formatBedAreaOverflowValues(23.22576, 9.290304, testMeasurements('us_customary', 'en-US')))
      .toEqual({ sum: '250', max: '100', unit: 'ft²' });
  });
});

describe('formatDimensionDisplayValue', () => {
  it('leaves a missing value empty', () => {
    expect(formatDimensionDisplayValue(null, 'de-DE')).toBe('');
    expect(formatDimensionDisplayValue(undefined, 'de-DE')).toBe('');
    expect(formatDimensionDisplayValue('', 'de-DE')).toBe('');
  });

  it('formats a numeric string as a number', () => {
    expect(formatDimensionDisplayValue('21.6', 'it-IT')).toBe('21,6');
  });
});
