/**
 * Generated crop rows in a layout rectangle (#1582). The backend's
 * `farm/services/plant_layouts.py` is authoritative; this twin previews a
 * drawn layout and is pinned to it by `tests/fixtures/plant_layouts.json`.
 * Outer plant centres keep at least the margin to the edge; without a margin
 * they keep half a spacing, which is #961's numeric rule.
 */
import { footGridArea } from '../utils/measurementConversion';
import { metresFromSteps, METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import { inchSideArea, isInchLength } from './plantDensity';

export type RowDirection = 'along_length' | 'across_width';

export function preferredRowDirection(lengthM: number | null, widthM: number | null): RowDirection {
  return widthM !== null && (lengthM === null || widthM > lengthM) ? 'across_width' : 'along_length';
}

export interface GeneratedRows {
  rowCount: number;
  plantsPerRow: number;
  /** Occupied length of one row: one in-row spacing per plant. */
  rowLengthM: number;
  plantCount: number;
  capacity: number;
}

const TOLERANCE = 1e-9;
const MARGIN_TOLERANCE = 1e-8;
const CENTIMETRES = 100;

const noise = (unitsPerMetre: number) => MARGIN_TOLERANCE * Math.max(1, unitsPerMetre / 1000);

function automaticMargin(exact: number, unitsPerMetre: number): number {
  if (unitsPerMetre > CENTIMETRES && isInchLength(2 * exact)) {
    // Coordinates hold micrometres; rounding half of 4 1/8 in up would cost the last row.
    return unitsPerMetre > 1000 ? Math.floor(exact * unitsPerMetre + noise(unitsPerMetre)) / unitsPerMetre : exact;
  }
  return Math.max(0, Math.ceil(exact * unitsPerMetre - noise(unitsPerMetre))) / unitsPerMetre;
}

/**
 * The clearance a regular fill keeps by default from the target's edges and from the areas it leaves
 * out (#2140), in metres per axis: half the spacing on that axis, so neighbouring areas keep the full
 * spacing, or half the plant diameter when larger, so the canopy stays inside. When `size` is too
 * narrow for that clearance on an axis but still holds the canopy, that axis gets one centred row.
 * Rounded to `unitsPerMetre`, except that half of a length in inches stays exact. Unknown values count as 0.
 */
export function defaultEdgeMargins(
  { plantSpacing, rowSpacing }: { plantSpacing: number | null; rowSpacing: number | null },
  along: 'length' | 'width', canopy: number | null | undefined, size?: { width: number; height: number } | null,
  unitsPerMetre = CENTIMETRES,
): { marginWidth: number; marginLength: number } {
  const radius = Number.isFinite(canopy) && Number(canopy) > 0 ? Number(canopy) / 2 : 0;
  const clearance = (step: number | null, extent: number | undefined) => {
    const half = step !== null && Number.isFinite(step) && step > 0 ? step / 2 : 0;
    const exact = Math.max(half, radius);
    const margin = automaticMargin(exact, unitsPerMetre);
    if (extent === undefined || !(extent > 0) || extent >= 2 * margin - MARGIN_TOLERANCE || extent < 2 * radius - MARGIN_TOLERANCE) {
      return margin;
    }
    return Math.floor(extent / 2 * unitsPerMetre + noise(unitsPerMetre)) / unitsPerMetre;
  };
  const [acrossWidth, acrossLength] = along === 'width' ? [plantSpacing, rowSpacing] : [rowSpacing, plantSpacing];
  return {
    marginWidth: clearance(acrossWidth, size?.width),
    marginLength: clearance(acrossLength, size?.height),
  };
}


function fitting(extent: number, spacing: number, margin: number): number {
  const free = extent - 2 * margin;
  if (free < -TOLERANCE) return 0;
  return Math.floor(Math.max(free, 0) / spacing + TOLERANCE) + 1;
}

export function fitRowCount(across: number, rowSpacingM: number, marginM: number | null = null): number {
  return fitting(across, rowSpacingM, marginM ?? rowSpacingM / 2);
}

export function automaticRowMargins(
  size: { width: number; height: number } | null,
  direction: RowDirection,
  spacing: { in_row_m: number; row_m: number },
  plantDiameterM?: number,
) {
  const acrossWidth = direction === 'across_width';
  return plantDiameterM === undefined ? {
    marginWidth: (acrossWidth ? spacing.in_row_m : spacing.row_m) / 2,
    marginLength: (acrossWidth ? spacing.row_m : spacing.in_row_m) / 2,
  } : defaultEdgeMargins(
    { plantSpacing: spacing.in_row_m, rowSpacing: spacing.row_m }, acrossWidth ? 'width' : 'length',
    plantDiameterM, size, 1000,
  );
}

export function rowLayoutMargins(size: { width: number; height: number } | null, direction: RowDirection,
  spacing: { in_row_m: number; row_m: number },
  { marginM, marginWidthM, marginLengthM, plantDiameterM }: {
    marginM?: number | null;
    marginWidthM?: number | null;
    marginLengthM?: number | null;
    plantDiameterM?: number;
  }) {
  const automatic = automaticRowMargins(size, direction, spacing, plantDiameterM);
  return {
    marginWidth: marginM ?? marginWidthM ?? automatic.marginWidth,
    marginLength: marginM ?? marginLengthM ?? automatic.marginLength,
  };
}

const MAX_SPREAD_STEPS = 12;

const wholeSteps = (metres: number, step: number) => Math.floor(metres / step + 1e-6);

/**
 * The row spacing that spreads `rowCount` rows evenly across a rectangle (#2662), rounded down to
 * whole `step`s (1 mm, or 0.005 in in a US project) so the rows always fit. Outer rows keep the edge margin: an explicit one exactly,
 * otherwise the automatic one (half a spacing, or the plant radius if larger). One row is centred and
 * keeps `rowSpacingM`. Null when the rows cannot be placed, or when a single row has no spacing.
 */
export function spreadRowSpacing({ widthM, lengthM, direction, rowCount, inRowSpacingM, rowSpacingM, marginM,
  marginWidthM, marginLengthM, plantDiameterM, step = METRIC_GRID.spacingStep }: {
  widthM: number;
  lengthM: number;
  direction: RowDirection;
  rowCount: number;
  inRowSpacingM?: number | null;
  rowSpacingM?: number | null;
  marginM?: number | null;
  marginWidthM?: number | null;
  marginLengthM?: number | null;
  plantDiameterM?: number;
  step?: MetreGrid['spacingStep'];
}): number | null {
  if (!Number.isInteger(rowCount) || rowCount < 1) return null;
  if (rowCount === 1) return rowSpacingM && rowSpacingM > 0 ? rowSpacingM : null;
  const alongLength = direction === 'along_length';
  const across = alongLength ? widthM : lengthM;
  const acrossMargin = (spacing: number) => {
    const margins = rowLayoutMargins({ width: widthM, height: lengthM }, direction,
      { in_row_m: inRowSpacingM || spacing, row_m: spacing },
      { marginM, marginWidthM, marginLengthM, plantDiameterM });
    return alongLength ? margins.marginWidth : margins.marginLength;
  };
  const evenly = (margin: number) => wholeSteps((across - 2 * margin) / (rowCount - 1), step);
  let steps = evenly(acrossMargin(metresFromSteps(wholeSteps(across / rowCount, step), step)));
  for (let attempt = 0; attempt < MAX_SPREAD_STEPS && steps >= 1; attempt += 1, steps -= 1) {
    const spacing = metresFromSteps(steps, step);
    if (fitRowCount(across, spacing, acrossMargin(spacing)) >= rowCount) return spacing;
  }
  return null;
}

export interface PlantingClearance { axis: 'width' | 'length'; extent: number; required: number }

export function limitingRowClearance(size: { width: number; height: number },
  margins: { marginWidth: number; marginLength: number }): PlantingClearance | undefined {
  const width: PlantingClearance = { axis: 'width', extent: size.width, required: 2 * margins.marginWidth };
  const length: PlantingClearance = { axis: 'length', extent: size.height, required: 2 * margins.marginLength };
  return [width, length].find(({ extent, required }) => required - extent > TOLERANCE);
}

export function generateRows({ widthM, lengthM, direction, inRowSpacingM, rowSpacingM, marginM = null,
  marginWidthM, marginLengthM, singleRow = false, plantDiameterM, plantLimit }: {
  widthM: number;
  lengthM: number;
  direction: RowDirection;
  inRowSpacingM: number;
  rowSpacingM: number;
  marginM?: number | null;
  marginWidthM?: number;
  marginLengthM?: number;
  singleRow?: boolean;
  plantDiameterM?: number;
  plantLimit?: number;
}): GeneratedRows {
  const alongLength = direction === 'along_length';
  const [along, across] = alongLength ? [lengthM, widthM] : [widthM, lengthM];
  const { marginWidth, marginLength } = rowLayoutMargins(
    { width: widthM, height: lengthM }, direction, { in_row_m: inRowSpacingM, row_m: rowSpacingM },
    { marginM, marginWidthM, marginLengthM, plantDiameterM },
  );
  const alongMargin = alongLength ? marginLength : marginWidth;
  const acrossMargin = alongLength ? marginWidth : marginLength;
  const fittedPlants = fitting(along, inRowSpacingM, alongMargin);
  const fittedRows = fitRowCount(across, rowSpacingM, acrossMargin);
  const capacity = (singleRow ? Math.min(fittedRows, 1) : fittedRows) * fittedPlants;
  const plantCount = Math.min(capacity, plantLimit ?? capacity);
  if (!plantCount) return { rowCount: 0, plantsPerRow: 0, rowLengthM: 0, plantCount, capacity };
  const plantsPerRow = Math.min(fittedPlants, plantCount);
  return { rowCount: Math.ceil(plantCount / plantsPerRow), plantsPerRow,
    rowLengthM: plantsPerRow * inRowSpacingM, plantCount, capacity };
}

export interface LayoutRect { x: number; y: number; width: number; height: number }
export function rowFootprint(rect: LayoutRect, angleDegrees?: number) {
  const angle = (angleDegrees ?? 0) * Math.PI / 180;
  const sine = Math.sin(angle), cosine = Math.cos(angle);
  const dx = -Math.min(0, rect.width * cosine) - Math.min(0, rect.height * sine);
  const dy = -Math.min(0, -rect.width * sine) - Math.min(0, rect.height * cosine);
  const project = (x: number, y: number) => ({
    x: rect.x + dx + (x - rect.x) * cosine + (y - rect.y) * sine,
    y: rect.y + dy - (x - rect.x) * sine + (y - rect.y) * cosine,
  });
  return {
    bounds: { ...rect, width: rect.width * Math.abs(cosine) + rect.height * Math.abs(sine),
      height: rect.width * Math.abs(sine) + rect.height * Math.abs(cosine) },
    project,
    corners: [project(rect.x, rect.y), project(rect.x + rect.width, rect.y),
      project(rect.x + rect.width, rect.y + rect.height), project(rect.x, rect.y + rect.height)],
  };
}

/** Test the exact drawn strip against an axis-aligned exclusion. Touching edges are allowed. */
export function layoutIntersectsRect(rect: LayoutRect, other: LayoutRect, angleDegrees?: number): boolean {
  const { bounds, corners } = rowFootprint(rect, angleDegrees);
  if (bounds.x >= other.x + other.width || other.x >= bounds.x + bounds.width
    || bounds.y >= other.y + other.height || other.y >= bounds.y + bounds.height) return false;
  if (angleDegrees === undefined) return true;
  const angle = angleDegrees * Math.PI / 180;
  const sine = Math.sin(angle), cosine = Math.cos(angle);
  return [[cosine, -sine], [sine, cosine]].every(([x, y]) => {
    const projection = corners.map(point => x * point.x + y * point.y);
    const centre = x * (other.x + other.width / 2) + y * (other.y + other.height / 2);
    const radius = (Math.abs(x) * other.width + Math.abs(y) * other.height) / 2;
    return Math.min(...projection) < centre + radius - TOLERANCE && Math.max(...projection) > centre - radius + TOLERANCE;
  });
}
/** Rounding slack when a layout ends exactly at the bed edge, as on the server. */
export function layoutExceedsBed(rect: LayoutRect, bed: { width: number; height: number }): boolean {
  const toleranceM = 0.005;
  return rect.x + rect.width > bed.width + toleranceM || rect.y + rect.height > bed.height + toleranceM;
}

/** The independently placed pieces of a layout (#2299): its parts, otherwise the layout itself. */
export function layoutParts<T extends { parts?: readonly P[] }, P>(layout: T): (T | P)[] {
  return layout.parts?.length ? [...layout.parts] : [layout];
}

/**
 * Each piece of a layout as a layout of its own (#2299): a part carries its own rectangle, row
 * direction and angle and shares the plan's other settings. A single layout is its only piece.
 */
export function plantLayoutPieces<T extends { parts?: readonly object[]; plant_limit?: number }>(layout: T): T[] {
  const parts = layout.parts;
  if (!parts?.length) return [layout];
  const shared = { ...layout };
  delete shared.parts;
  delete shared.plant_limit;
  return parts.map(part => ({ ...shared, ...part }) as T);
}

/** The layout moved by the given offset in metres, its parts included. */
export function translatePlantLayout<T extends PlacedPiece & { parts?: readonly PlacedPiece[] }>(
  layout: T, x: number, y: number,
): T {
  const dx = x - Number(layout.x_m);
  const dy = y - Number(layout.y_m);
  return {
    ...layout, x_m: x, y_m: y,
    ...(layout.parts && { parts: layout.parts.map(part => ({ ...part, x_m: Number(part.x_m) + dx, y_m: Number(part.y_m) + dy })) }),
  };
}

interface PlacedPiece { x_m: string | number; y_m: string | number }

/** The axis-aligned bounds of a placed piece, rotated rows included. */
export function layoutPartBounds(layout: {
  x_m: string | number; y_m: string | number; width_m: string | number; length_m: string | number;
  angle_deg?: string | number;
}): LayoutRect {
  return rowFootprint(layoutRect(layout), layout.angle_deg === undefined ? undefined : Number(layout.angle_deg)).bounds;
}

/**
 * The stored rectangle of a multi-part layout, rounded outwards like the server: nanometres, and
 * whole centimetres across when a part has an angle. Its position is the parts' own corner.
 */
export function partsBoundingBox(parts: readonly Parameters<typeof layoutPartBounds>[0][]) {
  const bounds = parts.map(layoutPartBounds);
  const left = Math.min(...bounds.map(rect => rect.x));
  const top = Math.min(...bounds.map(rect => rect.y));
  const right = Math.max(...bounds.map(rect => rect.x + rect.width));
  const bottom = Math.max(...bounds.map(rect => rect.y + rect.height));
  return {
    x_m: left, y_m: top,
    width_m: parts.some(part => part.angle_deg !== undefined)
      ? Math.ceil((right - left - TOLERANCE) * 100) / 100 : Math.ceil((right - left) * 1e9 - 1e-3) / 1e9,
    length_m: Math.ceil((bottom - top) * 1e9 - 1e-3) / 1e9,
  };
}

/** Match the backend's decimal rounding at exact halves. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  return Math.abs(value - floor - 0.5) <= 1e-8 ? floor + floor % 2 : Math.round(value);
}

const HUNDREDTH_SQUARE_FOOT_M2 = 0.0009290304;
// A strip side has nine decimals, so its area misses the allocated one by less than this.
const STRIP_AREA_NOISE_M2 = 1e-7;

const isWholeCentimetres = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) <= 1e-7;

function exactRectangleArea(width: number, length: number): number | null {
  const exact = footGridArea(length, width);
  if (exact !== null) return exact;
  if (isWholeCentimetres(width) && isWholeCentimetres(length)) return null;
  const area = width * length;
  if (Math.abs(area - Math.round(area * 100) / 100) <= STRIP_AREA_NOISE_M2) return null;
  const inches = inchSideArea(length, width);
  if (inches !== null) return inches;
  const entered = Number((Math.round(area / HUNDREDTH_SQUARE_FOOT_M2) * HUNDREDTH_SQUARE_FOOT_M2).toFixed(10));
  return Math.abs(area - entered) <= STRIP_AREA_NOISE_M2 ? entered : null;
}

/**
 * The area of one crop layout in m²: exact when all its rectangles are measured in feet or inches,
 * otherwise rounded to 0.01 m². Twin of `rectangles_area` in `farm/measurements.py`.
 */
export function rectanglesArea(sides: readonly (readonly [widthM: number, lengthM: number])[]): number {
  let exactSum = 0;
  let sum = 0;
  let allExact = true;
  for (const [width, length] of sides) {
    const exact = exactRectangleArea(width, length);
    if (exact === null) allExact = false;
    else exactSum += exact;
    sum += width * length;
  }
  return allExact ? Number(exactSum.toFixed(10)) : roundHalfEven(sum * 100) / 100;
}

/** The most layouts one plan can consist of; the server enforces the same limit (#2299). */
export const MAX_LAYOUT_PARTS = 50;

/** Whether any two pieces overlap; touching edges are allowed. */
export function layoutPartsOverlap(parts: readonly Parameters<typeof layoutPartBounds>[0][]): boolean {
  return parts.some((part, index) => parts.slice(index + 1).some(other => layoutsOverlap(part, other)));
}

function layoutsOverlap(a: Parameters<typeof layoutPartBounds>[0], b: Parameters<typeof layoutPartBounds>[0]): boolean {
  const angle = (layout: typeof a) => layout.angle_deg === undefined ? undefined : Number(layout.angle_deg);
  if (angle(b) === undefined) return layoutIntersectsRect(layoutRect(a), layoutRect(b), angle(a));
  if (angle(a) === undefined) return layoutIntersectsRect(layoutRect(b), layoutRect(a), angle(b));
  // Two rotated rows: separate along each of the four edge normals.
  const corners = (layout: typeof a) => rowFootprint(layoutRect(layout), angle(layout)).corners;
  const [first, second] = [corners(a), corners(b)];
  const axes = [first, second].flatMap(points => [0, 1].map(index => {
    const next = points[index + 1];
    return { x: next.y - points[index].y, y: points[index].x - next.x };
  }));
  return axes.every(axis => {
    const project = (points: typeof first) => points.map(point => axis.x * point.x + axis.y * point.y);
    const [p, q] = [project(first), project(second)];
    return Math.min(...p) < Math.max(...q) - TOLERANCE && Math.min(...q) < Math.max(...p) - TOLERANCE;
  });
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
  plantCount: number;
}

/** Whole rows and plant centres share one centred fit in the bed frame. */
export function layoutRowPattern(layout: {
  x_m: string | number; y_m: string | number; width_m: string | number; length_m: string | number;
  direction?: RowDirection; margin_m?: string | number | null;
  margin_width_m?: string | number; margin_length_m?: string | number; angle_deg?: string | number;
  plant_diameter_m?: string | number; plant_limit?: number;
}, spacing: { in_row_m: number; row_m: number }): LayoutRowPattern | null {
  const rect = layoutRect(layout);
  const direction = layout.direction ?? 'along_length';
  const margin = layout.margin_m == null ? null : Number(layout.margin_m);
  if (!Object.values(rect).every(Number.isFinite)
    || ![rect.width, rect.height, spacing.in_row_m, spacing.row_m].every(
      value => Number.isFinite(value) && value > 0,
    ) || (margin !== null && (!Number.isFinite(margin) || margin < 0))) return null;

  const { rowCount, plantsPerRow, plantCount } = generateRows({
    widthM: rect.width, lengthM: rect.height, direction,
    inRowSpacingM: spacing.in_row_m, rowSpacingM: spacing.row_m, marginM: margin,
    marginWidthM: layout.margin_width_m === undefined ? undefined : Number(layout.margin_width_m),
    marginLengthM: layout.margin_length_m === undefined ? undefined : Number(layout.margin_length_m),
    singleRow: layout.angle_deg !== undefined,
    plantDiameterM: layout.plant_diameter_m === undefined ? undefined : Number(layout.plant_diameter_m),
    plantLimit: layout.plant_limit,
  });
  if (!rowCount) return null;
  const alongLength = direction === 'along_length';
  const [along, across] = alongLength ? [rect.height, rect.width] : [rect.width, rect.height];
  const [alongOrigin, acrossOrigin] = alongLength ? [rect.y, rect.x] : [rect.x, rect.y];
  return {
    rect, alongLength, plantCount,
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

export function lastLayoutRowPlantCount(pattern: LayoutRowPattern): number {
  return pattern.plantCount - (pattern.rows.count - 1) * pattern.plants.count;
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
  const { rect, alongLength, plants, rows: allRows } = pattern;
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
    const lastRow = Math.abs(offset - (allRows.first + (allRows.count - 1) * allRows.spacing)) <= TOLERANCE;
    const rowEnd = lastRow
      ? Math.min(end, plants.first + (lastLayoutRowPlantCount(pattern) - 0.5) * plants.spacing)
      : end;
    return alongLength
      ? { x1: offset, y1: start, x2: offset, y2: rowEnd }
      : { x1: start, y1: offset, x2: rowEnd, y2: offset };
  });
}
