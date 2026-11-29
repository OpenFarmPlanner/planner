/**
 * Generated crop rows in a layout rectangle (#1582). The backend's
 * `farm/services/plant_layouts.py` is authoritative; this twin previews a
 * drawn layout and is pinned to it by `tests/fixtures/plant_layouts.json`.
 * Outer plant centres keep at least the margin to the edge; without a margin
 * they keep half a spacing, which is #961's numeric rule.
 */
export type RowDirection = 'along_length' | 'across_width';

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
  const rowCount = fitting(across, rowSpacingM, marginM ?? rowSpacingM / 2);
  if (!plantsPerRow || !rowCount) return { rowCount: 0, plantsPerRow: 0, rowLengthM: 0 };
  return { rowCount, plantsPerRow, rowLengthM: plantsPerRow * inRowSpacingM };
}
