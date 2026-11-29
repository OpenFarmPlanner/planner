import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/explicit_rows.json';
import { hasExplicitRows, plantsInRows, toPositiveNumber } from '../planting-plans/explicitRows';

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
