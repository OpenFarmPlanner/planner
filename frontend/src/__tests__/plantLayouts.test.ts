import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/plant_layouts.json';
import { plantsInRows } from '../planting-plans/explicitRows';
import { generateRows, layoutRowSegments, type RowDirection } from '../planting-plans/plantLayouts';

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

describe('row segments of a layout', () => {
  it('centres whole rows at their spacing along the bed length', () => {
    const segments = layoutRowSegments({ x_m: '0.10', y_m: '1.00', width_m: '1.00', length_m: '1.00', direction: 'along_length' },
      { in_row_m: 0.3, row_m: 0.25 });
    // floor(1 / 0.25) = 4 rows; floor(1 / 0.3) = 3 plants occupying 0.9 m.
    expect(segments).toHaveLength(4);
    expect(segments[0].x1).toBeCloseTo(0.1 + 0.125, 9);
    expect(segments[3].x1).toBeCloseTo(0.1 + 0.875, 9);
    expect(segments[0].y1).toBeCloseTo(1.05, 9);
    expect(segments[0].y2).toBeCloseTo(1.95, 9);
  });

  it('runs across the width when asked and draws nothing that does not fit', () => {
    const across = layoutRowSegments({ x_m: 0, y_m: 0, width_m: 1.2, length_m: 0.5, direction: 'across_width' },
      { in_row_m: 0.4, row_m: 0.25 });
    expect(across.map(row => row.y1)).toEqual([0.125, 0.375]);
    expect(across[0].x2 - across[0].x1).toBeCloseTo(1.2, 9);
    expect(layoutRowSegments({ x_m: 0, y_m: 0, width_m: 0.1, length_m: 0.1, margin_m: 0.2 },
      { in_row_m: 0.3, row_m: 0.3 })).toEqual([]);
  });

  it('only enumerates rows intersecting the visible part of a large layout', () => {
    const layout = { x_m: 1, y_m: 2, width_m: 10, length_m: 20 };
    const spacing = { in_row_m: 0.1, row_m: 0.2 };
    const visible = { x: 2.3, y: 3, width: 0.4, height: 5 };
    const whole = layoutRowSegments(layout, spacing);
    expect(layoutRowSegments(layout, spacing, visible)).toEqual(whole.slice(6, 9));
    expect(layoutRowSegments(layout, spacing, { ...visible, y: 23 })).toEqual([]);
  });
});
