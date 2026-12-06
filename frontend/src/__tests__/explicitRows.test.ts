import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/explicit_rows.json';
import { compatibleRowSettings, hasExplicitRows, plantsInRows, toPositiveNumber } from '../planting-plans/explicitRows';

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
