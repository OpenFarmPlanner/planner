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
export interface RowSegment { x1: number; y1: number; x2: number; y2: number }

const metres = (value: string | number | null | undefined): number => Number(value ?? 0);

/** The layout rectangle in the bed frame (x across the width, y along the length). */
export function layoutRect(layout: {
  x_m: string | number; y_m: string | number; width_m: string | number; length_m: string | number;
}): LayoutRect {
  return { x: metres(layout.x_m), y: metres(layout.y_m), width: metres(layout.width_m), height: metres(layout.length_m) };
}

/**
 * The generated rows of a layout as segments in the bed frame: row centre
 * lines at the row spacing, each as long as its plants occupy, both centred
 * in the rectangle like the backend's whole-plant fit.
 */
export function layoutRowSegments(layout: {
  x_m: string | number; y_m: string | number; width_m: string | number; length_m: string | number;
  direction?: RowDirection; margin_m?: string | number | null;
}, spacing: { in_row_m: number; row_m: number }, visible?: LayoutRect): RowSegment[] {
  const rect = layoutRect(layout);
  const direction = layout.direction ?? 'along_length';
  const rows = generateRows({
    widthM: rect.width, lengthM: rect.height, direction,
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m,
    marginM: layout.margin_m === null || layout.margin_m === undefined ? null : Number(layout.margin_m),
  });
  if (!rows.rowCount) return [];
  const alongLength = direction === 'along_length';
  const [along, across] = alongLength ? [rect.height, rect.width] : [rect.width, rect.height];
  const firstRow = (across - (rows.rowCount - 1) * spacing.row_m) / 2;
  const start = (along - rows.rowLengthM) / 2;
  if (visible) {
    const rowStart = (alongLength ? rect.y : rect.x) + start;
    const [viewStart, viewLength] = alongLength ? [visible.y, visible.height] : [visible.x, visible.width];
    if (viewStart > rowStart + rows.rowLengthM || viewStart + viewLength < rowStart) return [];
  }
  const acrossOrigin = alongLength ? rect.x : rect.y;
  const visibleStart = visible ? (alongLength ? visible.x : visible.y) - acrossOrigin : 0;
  const visibleEnd = visible ? visibleStart + (alongLength ? visible.width : visible.height) : across;
  const firstIndex = Math.max(0, Math.ceil((visibleStart - firstRow) / spacing.row_m - TOLERANCE));
  const lastIndex = Math.min(rows.rowCount - 1, Math.floor((visibleEnd - firstRow) / spacing.row_m + TOLERANCE));
  return Array.from({ length: Math.max(0, lastIndex - firstIndex + 1) }, (_, index) => {
    const offset = firstRow + (firstIndex + index) * spacing.row_m;
    return alongLength
      ? { x1: rect.x + offset, y1: rect.y + start, x2: rect.x + offset, y2: rect.y + start + rows.rowLengthM }
      : { x1: rect.x + start, y1: rect.y + offset, x2: rect.x + start + rows.rowLengthM, y2: rect.y + offset };
  });
}
