import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/explicit_rows.json';
import { compatibleRowSettings, hasExplicitRows, plantsInRows, suggestNumericRows, toPositiveNumber } from '../planting-plans/explicitRows';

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
