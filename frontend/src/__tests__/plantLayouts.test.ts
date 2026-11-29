import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/plant_layouts.json';
import { plantsInRows } from '../planting-plans/explicitRows';
import { generateRows, type RowDirection } from '../planting-plans/plantLayouts';

describe('generated crop rows (shared fixture)', () => {
  it.each(cases.generateRows)('fits $width_m × $length_m m $direction like the backend', (item) => {
    const rows = generateRows({
      widthM: Number(item.width_m), lengthM: Number(item.length_m), direction: item.direction as RowDirection,
      inRowSpacingM: Number(item.in_row_spacing_m), rowSpacingM: Number(item.row_spacing_m),
      marginM: item.margin_m === null ? null : Number(item.margin_m),
    });
    expect([rows.rowCount, rows.plantsPerRow]).toEqual([item.row_count, item.plants_per_row]);
    expect(rows.rowLengthM).toBeCloseTo(Number(item.row_length_m), 9);
    // The stored numeric rows count the same plants as #961.
    if (item.plants > 0) {
      expect(plantsInRows(rows.rowCount, rows.rowLengthM, Number(item.in_row_spacing_m))).toBe(item.plants);
    }
  });
});
