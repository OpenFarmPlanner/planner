/**
 * Generated crop rows in a layout rectangle (#1582). The backend's
 * `farm/services/plant_layouts.py` is authoritative; this twin previews a
 * drawn layout and is pinned to it by `tests/fixtures/plant_layouts.json`.
 * Outer plant centres keep at least the margin to the edge; without a margin
 * they keep half a spacing, which is #961's numeric rule.
 */
export type RowDirection = 'along_length' | 'across_width';

export function preferredRowDirection(lengthM: number | null, widthM: number | null): RowDirection {
  return widthM !== null && (lengthM === null || widthM > lengthM) ? 'across_width' : 'along_length';
}

export interface GeneratedRows {
  rowCount: number;
  plantsPerRow: number;
  /** Occupied length of one row: one in-row spacing per plant. */
  rowLengthM: number;
}

const TOLERANCE = 1e-9;

function fitting(extent: number, spacing: number, margin: number): number {
  const free = extent - 2 * margin;
  if (free < -TOLERANCE) return 0;
  return Math.floor(Math.max(free, 0) / spacing + TOLERANCE) + 1;
}

export function fitRowCount(across: number, rowSpacingM: number, marginM: number | null = null): number {
  return fitting(across, rowSpacingM, marginM ?? rowSpacingM / 2);
}

export function generateRows({ widthM, lengthM, direction, inRowSpacingM, rowSpacingM, marginM = null }: {
  widthM: number;
  lengthM: number;
  direction: RowDirection;
  inRowSpacingM: number;
  rowSpacingM: number;
  marginM?: number | null;
}): GeneratedRows {
  const [along, across] = direction === 'along_length' ? [lengthM, widthM] : [widthM, lengthM];
  const plantsPerRow = fitting(along, inRowSpacingM, marginM ?? inRowSpacingM / 2);
  const rowCount = fitRowCount(across, rowSpacingM, marginM);
  if (!plantsPerRow || !rowCount) return { rowCount: 0, plantsPerRow: 0, rowLengthM: 0 };
  return { rowCount, plantsPerRow, rowLengthM: plantsPerRow * inRowSpacingM };
}

export interface LayoutRect { x: number; y: number; width: number; height: number }
/** Rounding slack when a layout ends exactly at the bed edge, as on the server. */
export function layoutExceedsBed(rect: LayoutRect, bed: { width: number; height: number }): boolean {
  const toleranceM = 0.005;
  return rect.x + rect.width > bed.width + toleranceM || rect.y + rect.height > bed.height + toleranceM;
}

export interface RowSegment { x1: number; y1: number; x2: number; y2: number }

const metres = (value: string | number | null | undefined): number => Number(value ?? 0);

/** The layout rectangle in the bed frame (x across the width, y along the length). */
export function layoutRect(layout: {
  x_m: string | number; y_m: string | number; width_m: string | number; length_m: string | number;
}): LayoutRect {
  return { x: metres(layout.x_m), y: metres(layout.y_m), width: metres(layout.width_m), height: metres(layout.length_m) };
}

interface PatternAxis {
  first: number;
  spacing: number;
  count: number;
}

export interface LayoutRowPattern {
  rect: LayoutRect;
  alongLength: boolean;
  rows: PatternAxis;
  plants: PatternAxis;
}

/** Whole rows and plant centres share one centred fit in the bed frame. */
export function layoutRowPattern(layout: {
  x_m: string | number; y_m: string | number; width_m: string | number; length_m: string | number;
  direction?: RowDirection; margin_m?: string | number | null;
}, spacing: { in_row_m: number; row_m: number }): LayoutRowPattern | null {
  const rect = layoutRect(layout);
  const direction = layout.direction ?? 'along_length';
  const margin = layout.margin_m == null ? null : Number(layout.margin_m);
  if (!Object.values(rect).every(Number.isFinite)
    || ![rect.width, rect.height, spacing.in_row_m, spacing.row_m].every(
      value => Number.isFinite(value) && value > 0,
    ) || (margin !== null && (!Number.isFinite(margin) || margin < 0))) return null;

  const { rowCount, plantsPerRow } = generateRows({
    widthM: rect.width, lengthM: rect.height, direction,
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m, marginM: margin,
  });
  if (!rowCount) return null;
  const alongLength = direction === 'along_length';
  const [along, across] = alongLength ? [rect.height, rect.width] : [rect.width, rect.height];
  const [alongOrigin, acrossOrigin] = alongLength ? [rect.y, rect.x] : [rect.x, rect.y];
  return {
    rect, alongLength,
    rows: {
      first: acrossOrigin + (across - (rowCount - 1) * spacing.row_m) / 2,
      spacing: spacing.row_m, count: rowCount,
    },
    plants: {
      first: alongOrigin + (along - (plantsPerRow - 1) * spacing.in_row_m) / 2,
      spacing: spacing.in_row_m, count: plantsPerRow,
    },
  };
}

function visibleAxis(axis: PatternAxis, start: number, extent: number): PatternAxis {
  const first = Math.max(0, Math.ceil((start - axis.first) / axis.spacing - TOLERANCE));
  const last = Math.min(axis.count - 1, Math.floor((start + extent - axis.first) / axis.spacing + TOLERANCE));
  return { ...axis, first: axis.first + first * axis.spacing, count: Math.max(0, last - first + 1) };
}

/** Return a compact pitch and index range without materializing the plant points. */
export function visibleLayoutPlantGrid(pattern: LayoutRowPattern, visible?: LayoutRect) {
  const { alongLength, rows, plants } = pattern;
  if (!visible) return { rows, plants };
  return alongLength
    ? { rows: visibleAxis(rows, visible.x, visible.width), plants: visibleAxis(plants, visible.y, visible.height) }
    : { rows: visibleAxis(rows, visible.y, visible.height), plants: visibleAxis(plants, visible.x, visible.width) };
}

/** The intermediate detail lines span the occupied length within the footprint. */
export function layoutRowSegments(pattern: LayoutRowPattern, visible?: LayoutRect): RowSegment[] {
  const { rect, alongLength, plants } = pattern;
  const origin = alongLength ? rect.y : rect.x;
  const extent = alongLength ? rect.height : rect.width;
  const start = Math.max(origin, plants.first - plants.spacing / 2);
  const end = Math.min(origin + extent, plants.first + (plants.count - 0.5) * plants.spacing);
  if (visible) {
    const [viewStart, viewLength] = alongLength ? [visible.y, visible.height] : [visible.x, visible.width];
    if (viewStart > end || viewStart + viewLength < start) return [];
  }
  const { rows } = visibleLayoutPlantGrid(pattern, visible);
  return Array.from({ length: rows.count }, (_, index) => {
    const offset = rows.first + index * rows.spacing;
    return alongLength
      ? { x1: offset, y1: start, x2: offset, y2: end }
      : { x1: start, y1: offset, x2: end, y2: offset };
  });
}
