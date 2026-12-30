import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/explicit_rows.json';
import {
  compatibleRowSettings, hasExplicitRows, plantsInRows, roundAreaSqm, rowsAreaSqm, suggestNumericRows, toPositiveNumber,
} from '../planting-plans/explicitRows';

describe('explicit rows (shared fixture)', () => {
  it.each(cases.plantsInRows)('counts $row_count × $row_length_m m at $in_row_spacing_m m like the backend', (item) => {
    expect(plantsInRows(item.row_count, Number(item.row_length_m), Number(item.in_row_spacing_m))).toBe(item.plants);
    expect(item.row_count * Number(item.row_length_m)).toBeCloseTo(Number(item.row_metres), 9);
  });

  it('reads the plan representation from the server, never from the view', () => {
    expect(hasExplicitRows({ plant_count_method: 'rows' })).toBe(true);
    expect(hasExplicitRows({ plant_count_method: 'area' })).toBe(false);
    expect(hasExplicitRows({})).toBe(false);
  });

  it('accepts only positive finite numbers', () => {
    expect(toPositiveNumber('0.300')).toBe(0.3);
    expect(toPositiveNumber(0)).toBeNull();
    expect(toPositiveNumber('')).toBeNull();
    expect(toPositiveNumber(null)).toBeNull();
  });
});

describe('reusing explicit row settings', () => {
  const target = { length: 25, width: 0.75, area: 18.75, direction: 'along_length' as const,
    cropRowSpacing: 0.3, cropPlantSpacing: 0.08 };
  const source = { id: 8, planting_date: '2026-03-04', direction: null, row_count: 2,
    row_length_m: '24.96', row_spacing_m: null, in_row_spacing_m: null };

  it('resolves inherited spacing and keeps explicit source overrides editable', () => {
    expect(compatibleRowSettings(source, target)).toMatchObject({ spacing: 0.08, pitch: 0.3,
      count: 2, direction: 'along_length', ownRowSpacing: null });
    expect(compatibleRowSettings({ ...source, row_spacing_m: '0.25', in_row_spacing_m: '0.1' }, target))
      .toMatchObject({ ownRowSpacing: 0.25, ownPlantSpacing: 0.1 });
  });

  it('rejects rows beyond the footprint, area, direction, or available plant spacing', () => {
    expect(compatibleRowSettings({ ...source, row_count: 3 }, target)).toBeNull();
    expect(compatibleRowSettings({ ...source, row_length_m: '26' }, target)).toBeNull();
    expect(compatibleRowSettings({ ...source, direction: 'across_width' }, target)).toBeNull();
    expect(compatibleRowSettings(source, { ...target, area: 7 })).toBeNull();
    expect(compatibleRowSettings(source, { ...target, cropPlantSpacing: null })).toBeNull();
  });
});

describe('suggesting rows for an allocation', () => {
  const bed = (direction: 'along_length' | 'across_width', area: number | null, spacing: number | null,
    length: number | null = 30, width: number | null = 0.9) => suggestNumericRows(length, width, direction, area, spacing);

  it('uses the bed metres of a partial allocation as row length along the bed', () => {
    expect(bed('along_length', 1.8, 0.15)).toEqual({ length: 2, count: 6 });
    expect(bed('along_length', 1.8, 0.02)).toEqual({ length: 2, count: 45 });
  });

  it('keeps the bed width as row length across the bed and fills the bed metres', () => {
    expect(bed('across_width', 1.8, 0.15)).toEqual({ length: 0.9, count: 13 });
  });

  it('keeps the whole bed for a full allocation, even an oversized one', () => {
    expect(bed('along_length', 27, 0.15)).toEqual({ length: 30, count: 6 });
    expect(bed('along_length', 40, 0.15)).toEqual({ length: 30, count: 6 });
    expect(bed('across_width', 27, 0.15)).toEqual({ length: 0.9, count: 200 });
  });

  it('falls back to the measured side without a count when width, area or spacing is unknown', () => {
    expect(bed('along_length', 1.8, 0.15, 30, null)).toEqual({ length: 30, count: null });
    expect(bed('along_length', null, 0.15)).toEqual({ length: 30, count: null });
    expect(bed('along_length', 1.8, null)).toEqual({ length: 2, count: null });
    expect(bed('across_width', 1.8, 0.15, 30, null)).toEqual({ length: null, count: null });
  });
});

describe('occupied area from explicit rows (#3177)', () => {
  it('calculates rows × length × row spacing rounded to 0.01 m²', () => {
    expect(rowsAreaSqm(2, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2 })).toBe(12);
    expect(rowsAreaSqm(2, 2.015, 0.2)).toBe(0.81);
    expect(rowsAreaSqm(3, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2 })).toBe(18);
    expect(roundAreaSqm('12.345')).toBe(12.35);
    expect(roundAreaSqm(0)).toBeNull();
  });

  it('treats the across side as full when the leftover strip is narrower than one row spacing', () => {
    // 7 × 0.25 = 1.75 m in a 1.88 m wide bed leaves 0.13 m < 0.25 m -> full width.
    expect(rowsAreaSqm(7, 10, 0.25, { bedLengthM: 10, bedWidthM: 1.88, direction: 'along_length' })).toBe(18.8);
    expect(rowsAreaSqm(7, 8.51, 0.25, { bedLengthM: 10, bedWidthM: 1.88, direction: 'along_length' })).toBe(16);
    // 6 × 0.25 = 1.50 m leaves 0.38 m >= 0.25 m -> not full width.
    expect(rowsAreaSqm(6, 10, 0.25, { bedLengthM: 10, bedWidthM: 1.88, direction: 'along_length' })).toBe(15);
    // Across the width: 33 × 0.3 = 9.9 m in a 10 m long bed leaves 0.1 m < 0.3 m -> full length.
    expect(rowsAreaSqm(33, 1.2, 0.3, { bedLengthM: 10, bedWidthM: 1.2, direction: 'across_width' })).toBe(12);
    expect(rowsAreaSqm(33, 1.2, 0.3, { bedLengthM: 10, bedWidthM: 1.2 })).toBe(12);
    // 13 × 0.15 = 1.95 m across a 30 m bed is a partial bed, not full length.
    expect(rowsAreaSqm(13, 0.9, 0.15, { bedLengthM: 30, bedWidthM: 0.9, direction: 'across_width' })).toBe(1.76);
  });

  it('infers across_width for short saved rows matching the bed width', () => {
    // 7 × 0.25 = 1.75 m along a 10 m bed leaves 8.25 m, not a full 1.88 m side.
    expect(rowsAreaSqm(7, 1.88, 0.25, { bedLengthM: 10, bedWidthM: 1.88 })).toBe(3.29);
    expect(rowsAreaSqm(4, 1.2, 0.3, { bedLengthM: 10, bedWidthM: 1.2 })).toBe(1.44);
  });

  it('keeps rows measured in inches and feet exact (#3231)', () => {
    // 3 rows of 100 ft at 10 in fill a bed of 100 x 2.5 ft.
    const bedSides = { bedLengthM: 30.48, bedWidthM: 0.762, bedAreaSqm: 23.22576 };
    expect(rowsAreaSqm(3, 30.48, 0.254, bedSides)).toBe(23.22576);
    expect(rowsAreaSqm(2, 6.096, 0.254)).toBe(3.096768);
    expect(roundAreaSqm(23.22576)).toBe(23.22576);
    expect(suggestNumericRows(30.48, 0.762, 'along_length', 4.645152, 0.254)).toEqual({ length: 6.096, count: 3 });
  });

  it('never exceeds the measured bed area and returns null without positive inputs', () => {
    expect(rowsAreaSqm(5, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2 })).toBe(24);
    expect(rowsAreaSqm(4, 20, 0.3, { bedLengthM: 20, bedWidthM: 1.2, bedAreaSqm: 22.5 })).toBe(22.5);
    expect(rowsAreaSqm(4, 20, 0.3, { bedAreaSqm: 1.875 })).toBe(1.875);
    expect(rowsAreaSqm(2, 20, null)).toBeNull();
    expect(rowsAreaSqm(null, 20, 0.3)).toBeNull();
    expect(rowsAreaSqm(2, null, 0.3)).toBeNull();
  });
});
