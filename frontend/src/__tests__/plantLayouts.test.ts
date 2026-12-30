import { describe, expect, it } from 'vitest';
import cases from '../../../tests/fixtures/plant_layouts.json';
import { plantsInRows } from '../planting-plans/explicitRows';
import { generateRows, layoutIntersectsRect, spreadRowSpacing, layoutPartsOverlap, layoutRowPattern, layoutRowSegments, partsBoundingBox,
  plantLayoutPieces, rectanglesArea, rowFootprint, translatePlantLayout, visibleLayoutPlantGrid, type RowDirection } from '../planting-plans/plantLayouts';

describe('generated crop rows (shared fixture)', () => {
  it.each(cases.generateRows)('fits $width_m × $length_m m $direction like the backend', (item) => {
    const rows = generateRows({
      widthM: Number(item.width_m), lengthM: Number(item.length_m), direction: item.direction as RowDirection,
      inRowSpacingM: Number(item.in_row_spacing_m), rowSpacingM: Number(item.row_spacing_m),
      marginM: item.margin_m === null ? null : Number(item.margin_m),
      marginWidthM: item.margin_width_m === undefined ? undefined : Number(item.margin_width_m),
      plantDiameterM: item.plant_diameter_m === undefined ? undefined : Number(item.plant_diameter_m),
      plantLimit: item.plant_limit,
    });
    expect([rows.rowCount, rows.plantsPerRow]).toEqual([item.row_count, item.plants_per_row]);
    expect(rows.rowLengthM).toBeCloseTo(Number(item.row_length_m), 9);
    expect(rows.plantCount).toBe(item.plants);
    if (item.plants > 0) {
      const capacity = plantsInRows(rows.rowCount, rows.rowLengthM, Number(item.in_row_spacing_m))!;
      expect(Math.min(capacity, item.plant_limit ?? capacity)).toBe(item.plants);
    }
  });
});

describe('spreading a fixed row count across the rectangle (#2662)', () => {
  const metres = (value: string | null | undefined) => (value == null ? undefined : Number(value));

  it.each(cases.spreadRowSpacing)('spreads $row_count rows over $width_m × $length_m m $direction (margin $margin_m)', item => {
    const rowCount = item.row_count;
    const spacing = spreadRowSpacing({
      widthM: Number(item.width_m), lengthM: Number(item.length_m), direction: item.direction as RowDirection, rowCount,
      inRowSpacingM: Number(item.in_row_spacing_m), rowSpacingM: Number(item.row_spacing_m),
      marginM: metres(item.margin_m), plantDiameterM: metres(item.plant_diameter_m),
    });
    expect(spacing).toBe(item.spacing_m === null ? null : Number(item.spacing_m));
    if (spacing === null) return;
    const rowsAt = (rowSpacingM: number) => generateRows({
      widthM: Number(item.width_m), lengthM: Number(item.length_m), direction: item.direction as RowDirection,
      inRowSpacingM: Number(item.in_row_spacing_m), rowSpacingM, marginM: item.margin_m === null ? null : Number(item.margin_m),
      plantDiameterM: metres(item.plant_diameter_m),
    }).rowCount;
    expect(rowsAt(spacing)).toBeGreaterThanOrEqual(rowCount);
    if (rowCount > 1) expect(rowsAt(spacing + 0.001)).toBeLessThan(rowCount);
  });

  it('reproduces the owner examples with the planned plants', () => {
    const plants = (widthM: number, rowCount: number) => {
      const rowSpacingM = spreadRowSpacing({ widthM, lengthM: 3.41, direction: 'along_length', rowCount, inRowSpacingM: 0.1 })!;
      const rows = generateRows({ widthM, lengthM: 3.41, direction: 'along_length', inRowSpacingM: 0.1, rowSpacingM,
        plantLimit: rowCount * 34 });
      return [rowSpacingM, rows.rowCount, rows.plantCount];
    };
    expect(plants(1.93, 3)).toEqual([0.643, 3, 102]);
    expect(plants(1.9, 3)).toEqual([0.633, 3, 102]);
    expect(plants(2.3, 3)).toEqual([0.766, 3, 102]);
    expect(plants(1.93, 8)).toEqual([0.241, 8, 272]);
  });

  it('centres the spread rows evenly between the edges', () => {
    const layout = { x_m: 0, y_m: 0, width_m: 1.93, length_m: 3.41, plant_limit: 102 };
    const pattern = layoutRowPattern(layout, { in_row_m: 0.1, row_m: 0.643 })!;
    expect(pattern.rows).toMatchObject({ count: 3, spacing: 0.643 });
    expect(pattern.rows.first).toBeCloseTo(0.322, 3);
    expect(1.93 - (pattern.rows.first + 2 * 0.643)).toBeCloseTo(0.322, 3);
  });

  it('rejects counts that are not whole numbers from one', () => {
    const input = { widthM: 2, lengthM: 3, direction: 'along_length' as const };
    expect([0, -1, 2.5].map(rowCount => spreadRowSpacing({ ...input, rowCount }))).toEqual([null, null, null]);
    expect(spreadRowSpacing({ ...input, rowCount: 1 })).toBeNull();
  });
});

describe('row segments of a layout', () => {
  it('draws a partial last row when the layout reaches its plant limit', () => {
    const layout = { x_m: 0, y_m: 0, width_m: 12, length_m: 10, plant_diameter_m: 1, plant_limit: 13 };
    const pattern = layoutRowPattern(layout, { in_row_m: 2, row_m: 2 })!;
    expect(pattern.plantCount).toBe(13);
    expect(layoutRowSegments(pattern).map(row => row.y2 - row.y1)).toEqual([10, 10, 6]);
  });

  it('fits a single diagonal row with separate margins and tests its actual footprint', () => {
    const layout = { x_m: 0, y_m: 0, width_m: 0.6, length_m: 3, angle_deg: 45,
      margin_width_m: 0, margin_length_m: 0.3 };
    const pattern = layoutRowPattern(layout, { in_row_m: 0.25, row_m: 0.25 })!;
    expect(pattern.rows.count).toBe(1);
    expect(pattern.plants.count).toBe(10);
    const { bounds, project } = rowFootprint(pattern.rect, layout.angle_deg);
    expect(bounds.height).toBeCloseTo(3.6 * Math.SQRT1_2);
    const first = project(pattern.rows.first, pattern.plants.first);
    expect(layoutIntersectsRect(pattern.rect, { x: first.x, y: first.y, width: 0.05, height: 0.05 }, 45)).toBe(true);
    expect(layoutIntersectsRect(pattern.rect, { x: 2, y: 0.05, width: 0.1, height: 0.1 }, 45)).toBe(false);
  });

  it('centres whole rows at their spacing along the bed length', () => {
    const pattern = layoutRowPattern({ x_m: '0.10', y_m: '1.00', width_m: '1.00', length_m: '1.00', direction: 'along_length' },
      { in_row_m: 0.3, row_m: 0.25 })!;
    const segments = layoutRowSegments(pattern);
    // floor(1 / 0.25) = 4 rows; floor(1 / 0.3) = 3 plants occupying 0.9 m.
    expect(segments).toHaveLength(4);
    expect(segments[0].x1).toBeCloseTo(0.1 + 0.125, 9);
    expect(segments[3].x1).toBeCloseTo(0.1 + 0.875, 9);
    expect(segments[0].y1).toBeCloseTo(1.05, 9);
    expect(segments[0].y2).toBeCloseTo(1.95, 9);
  });

  it('runs across the width when asked and draws nothing that does not fit', () => {
    const pattern = layoutRowPattern({ x_m: 0, y_m: 0, width_m: 1.2, length_m: 0.5, direction: 'across_width' },
      { in_row_m: 0.4, row_m: 0.25 })!;
    const across = layoutRowSegments(pattern);
    expect(across.map(row => row.y1)).toEqual([0.125, 0.375]);
    expect(across[0].x2 - across[0].x1).toBeCloseTo(1.2, 9);
    expect(layoutRowPattern({ x_m: 0, y_m: 0, width_m: 0.1, length_m: 0.1, margin_m: 0.2 },
      { in_row_m: 0.3, row_m: 0.3 })).toBeNull();
  });

  it('only enumerates rows intersecting the visible part of a large layout', () => {
    const layout = { x_m: 1, y_m: 2, width_m: 10, length_m: 20 };
    const spacing = { in_row_m: 0.1, row_m: 0.2 };
    const visible = { x: 2.3, y: 3, width: 0.4, height: 5 };
    const pattern = layoutRowPattern(layout, spacing)!;
    const whole = layoutRowSegments(pattern);
    expect(layoutRowSegments(pattern, visible)).toEqual(whole.slice(6, 9));
    expect(layoutRowSegments(pattern, { ...visible, y: 23 })).toEqual([]);
  });
});

describe('planned plant centres', () => {
  const layout = { x_m: 2, y_m: 3, width_m: 0.75, length_m: 20 };
  const spacing = { in_row_m: 0.04, row_m: 0.25 };

  it('fits exactly 1,500 centres with default half-spacing margins', () => {
    const pattern = layoutRowPattern(layout, spacing)!;
    const { rows, plants } = visibleLayoutPlantGrid(pattern);
    expect(rows).toEqual({ first: 2.125, count: 3, spacing: 0.25 });
    expect(plants.count).toBe(500);
    expect(plants.first).toBeCloseTo(3.02, 12);
    expect(plants.first + (plants.count - 1) * plants.spacing).toBeCloseTo(22.98, 12);
    expect(rows.count * plants.count).toBe(1500);
  });

  it('keeps the same plant indices while panning and excludes offscreen rows and plants', () => {
    const pattern = layoutRowPattern(layout, spacing)!;
    const visible = { x: 2.2, y: 5.01, width: 0.19, height: 0.12 };
    const grid = visibleLayoutPlantGrid(pattern, visible);
    expect(grid.rows).toEqual({ first: 2.375, count: 1, spacing: 0.25 });
    expect(grid.plants.count).toBe(3);
    expect(grid.plants.first).toBeCloseTo(5.02, 12);
    const panned = visibleLayoutPlantGrid(pattern, { ...visible, y: 5.05 });
    expect(panned.plants.count).toBe(3);
    expect(panned.plants.first).toBeCloseTo(grid.plants.first + grid.plants.spacing, 12);
    expect(visibleLayoutPlantGrid(pattern, { ...visible, y: 25 }).plants.count).toBe(0);
  });

  it('moves the pattern with its footprint without changing its pitch or counts', () => {
    const original = layoutRowPattern(layout, spacing)!;
    const moved = layoutRowPattern({ ...layout, x_m: 2.2, y_m: 4.5 }, spacing)!;
    expect(moved.rows).toEqual({ ...original.rows, first: 2.325 });
    expect(moved.plants).toEqual({ ...original.plants, first: 4.52 });
  });

  it('includes exact edge-fitting centres for zero margin along the width', () => {
    const pattern = layoutRowPattern({
      x_m: 1, y_m: 2, width_m: 0.9, length_m: 0.5, direction: 'across_width', margin_m: 0,
    }, { in_row_m: 0.3, row_m: 0.25 })!;
    expect(pattern.alongLength).toBe(false);
    expect(pattern.rows).toEqual({ first: 2, count: 3, spacing: 0.25 });
    expect(pattern.plants).toEqual({ first: 1, count: 4, spacing: 0.3 });
    expect(layoutRowSegments(pattern)[0]).toEqual({ x1: 1, x2: 1.9, y1: 2, y2: 2 });
    const grid = visibleLayoutPlantGrid(pattern, { x: 1.9, y: 2.5, width: 0, height: 0 });
    expect(grid.rows.count).toBe(1);
    expect(grid.plants.count).toBe(1);
  });

  it('centres non-divisible extents and skips invalid or no-fit drafts', () => {
    const pattern = layoutRowPattern({ ...layout, length_m: 0.68, margin_m: 0.11 },
      { in_row_m: 0.2, row_m: 0.25 })!;
    expect(pattern.rows).toEqual({ first: 2.125, count: 3, spacing: 0.25 });
    expect(pattern.plants.count).toBe(3);
    expect(pattern.plants.first).toBeCloseTo(3.14, 12);
    expect(layoutRowPattern({ ...layout, width_m: 0 }, spacing)).toBeNull();
    expect(layoutRowPattern({ ...layout, margin_m: 0.4 }, spacing)).toBeNull();
    expect(layoutRowPattern(layout, { ...spacing, in_row_m: 0 })).toBeNull();
  });

  it('bounds viewport work for a large dense layout', () => {
    const pattern = layoutRowPattern({ x_m: 0, y_m: 0, width_m: 100, length_m: 500 },
      { in_row_m: 0.01, row_m: 0.01 })!;
    expect(pattern.rows.count * pattern.plants.count).toBe(500_000_000);
    const { rows, plants } = visibleLayoutPlantGrid(pattern, { x: 1, y: 480, width: 0.7, height: 1.1 });
    expect(rows.count * plants.count).toBe(7700);
  });
});

describe('layouts drawn as several pieces (#2299)', () => {
  const row = { x_m: 0.2, y_m: 0, width_m: 0.25, length_m: 2, angle_deg: 0 };
  const area = { x_m: 1.5, y_m: 0.5, width_m: 1, length_m: 1 };

  it('stores the bounding box of rows and areas like the server, rounded outwards', () => {
    expect(partsBoundingBox([row, area])).toEqual({ x_m: 0.2, y_m: 0, width_m: 2.3, length_m: 2 });
    expect(partsBoundingBox([{ ...row, angle_deg: 90 }, area])).toMatchObject({ width_m: 2.3, length_m: 1.5 });
  });

  it('tells overlapping pieces from touching ones, rotated rows included', () => {
    expect(layoutPartsOverlap([row, area])).toBe(false);
    expect(layoutPartsOverlap([row, { ...area, x_m: 0.45 }])).toBe(false);
    expect(layoutPartsOverlap([row, { ...area, x_m: 0.4 }])).toBe(true);
    const diagonal = { x_m: 1, y_m: 1, width_m: 0.25, length_m: 2, angle_deg: 45 };
    expect(layoutPartsOverlap([diagonal, { ...diagonal, x_m: 1.6 }])).toBe(false);
    expect(layoutPartsOverlap([diagonal, { ...diagonal, x_m: 1.1 }])).toBe(true);
  });

  it('shows each piece with the shared settings and moves all of them together', () => {
    const layout = { kind: 'rows' as const, procedural: true, plant_limit: 30, x_m: 0.2, y_m: 0, width_m: 2.3, length_m: 2,
      plant_diameter_m: 0.1, parts: [row, area] };
    expect(plantLayoutPieces(layout)).toEqual([
      { kind: 'rows', procedural: true, plant_diameter_m: 0.1, ...row },
      { kind: 'rows', procedural: true, plant_diameter_m: 0.1, ...area, angle_deg: undefined },
    ].map(({ angle_deg, ...piece }) => angle_deg === undefined ? piece : { ...piece, angle_deg }));
    expect(translatePlantLayout(layout, 0.7, 1).parts).toEqual([
      { ...row, x_m: 0.7, y_m: 1 }, { ...area, x_m: 2, y_m: 1.5 }]);
    expect(plantLayoutPieces({ x_m: 0, y_m: 0 })).toEqual([{ x_m: 0, y_m: 0 }]);
  });
});

describe('area and rectangle of a layout (shared fixture)', () => {
  it.each(cases.rectanglesArea)('allocates $area_sqm m² for $sides', ({ sides, area_sqm }) => {
    expect(rectanglesArea(sides.map(([width, length]) => [Number(width), Number(length)] as const))).toBe(Number(area_sqm));
  });

  it.each(cases.partsBoundingBox)('keeps the bounding box of parts in feet exact', ({ parts, box }) => {
    const [x_m, y_m, width_m, length_m] = box.map(Number);
    expect(partsBoundingBox(parts.map(part => {
      const [x, y, width, length] = part.map(Number);
      return { x_m: x, y_m: y, width_m: width, length_m: length };
    }))).toEqual({ x_m, y_m, width_m, length_m });
  });

  it('spreads rows in steps of 0.005 in in a project with US units', () => {
    const input = { widthM: 0.762, lengthM: 3.048, direction: 'along_length' as const, inRowSpacingM: 0.1016 };
    expect(spreadRowSpacing({ ...input, rowCount: 3, step: 0.000127 })).toBe(0.254);
    expect(spreadRowSpacing({ ...input, rowCount: 4, step: 0.000127 })).toBeCloseTo(0.1905, 6);
    expect(spreadRowSpacing({ ...input, rowCount: 4 })).toBe(0.19);
  });
});
