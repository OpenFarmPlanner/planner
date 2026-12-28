import type { Bed, Field, Location } from '../api/types';

export interface RectSize {
  width: number;
  height: number;
}

export interface Position {
  x: number;
  y: number;
}

export interface Rect extends Position, RectSize {}

export type GraphicalRotation = 0 | 90 | 180 | 270;
export const DEFAULT_GRAPHICAL_ROTATION: GraphicalRotation = 90;
export const FIELD_WORLD_PX_PER_METER = 18;

/** The stored length axis runs vertically before the schematic rotation. */
export function isGraphicalLengthHorizontal(rotation: GraphicalRotation): boolean {
  return Boolean(rotation % 180);
}

export function turnRotation(rotation: GraphicalRotation, direction: -1 | 1): GraphicalRotation {
  return ((rotation + direction * 90 + 360) % 360) as GraphicalRotation;
}

/** Rotate display geometry while keeping persisted layout coordinates unchanged. */
export function rotateRect<T extends Rect>(rect: T, parent: RectSize, rotation: GraphicalRotation): T {
  switch (rotation) {
    case 90:
      return { ...rect, x: parent.height - rect.y - rect.height, y: rect.x, width: rect.height, height: rect.width };
    case 180:
      return { ...rect, x: parent.width - rect.x - rect.width, y: parent.height - rect.y - rect.height };
    case 270:
      return { ...rect, x: rect.y, y: parent.width - rect.x - rect.width, width: rect.height, height: rect.width };
    default:
      return { ...rect };
  }
}

/** Rotate a rectangle relative to its parent, then project it into another coordinate space. */
export function rotateRectBetweenSizes<T extends Rect>(
  rect: T,
  source: RectSize,
  target: RectSize,
  rotation: GraphicalRotation,
): T {
  const normalized = rotateRect({
    ...rect,
    x: rect.x / source.width,
    y: rect.y / source.height,
    width: rect.width / source.width,
    height: rect.height / source.height,
  }, { width: 1, height: 1 }, rotation);
  return {
    ...normalized,
    x: normalized.x * target.width,
    y: normalized.y * target.height,
    width: normalized.width * target.width,
    height: normalized.height * target.height,
  };
}

/** Project a rectangle from its parent's metric frame into the rendered parent. */
export function projectRectInParent(rect: Rect, size: RectSize, parent: Rect, rotation: GraphicalRotation): Rect {
  const mapped = rotateRectBetweenSizes(rect, size, parent, rotation);
  return { ...mapped, x: mapped.x + parent.x, y: mapped.y + parent.y };
}

/**
 * Default gap (in world pixels) to keep between graphical objects when
 * searching for a collision-free placement position.
 */
export const DEFAULT_PLACEMENT_SPACING = 20;

interface AreaToRectOptions {
  baseWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  scaleFactor?: number;
}

const DEFAULT_OPTIONS: Required<AreaToRectOptions> = {
  baseWidth: 120,
  minWidth: 90,
  maxWidth: 180,
  minHeight: 36,
  scaleFactor: 2.2,
};
const DIMENSIONAL_RECT_MIN_SIDE = 72;

function enforceMinimumSide(size: RectSize, minSide: number): RectSize {
  const currentMinSide = Math.min(size.width, size.height);
  if (currentMinSide >= minSide) {
    return size;
  }

  const scaleFactor = minSide / Math.max(currentMinSide, 1);
  return {
    width: Math.round(size.width * scaleFactor),
    height: Math.round(size.height * scaleFactor),
  };
}

export function areaToRectSize(areaSqm: number | undefined, options: AreaToRectOptions = {}): RectSize {
  const config = { ...DEFAULT_OPTIONS, ...options };
  const safeArea = Math.max(0.1, areaSqm ?? 1);
  const width = Math.max(config.minWidth, Math.min(config.maxWidth, config.baseWidth + Math.sqrt(safeArea) * 5));
  const height = Math.max(config.minHeight, (safeArea * config.scaleFactor) / width);
  return {
    width: Math.round(width),
    height: Math.round(height),
  };
}


export function getFieldRectSize(
  field: Pick<Field, 'area_sqm' | 'length_m' | 'width_m'>,
  pxPerMeter: number,
  options: AreaToRectOptions = {}
): RectSize {
  if (typeof field.length_m === 'number' && typeof field.width_m === 'number') {
    const dimensionalSize = {
      width: Math.max(1, field.width_m * pxPerMeter),
      height: Math.max(1, field.length_m * pxPerMeter),
    };
    return enforceMinimumSide(dimensionalSize, DIMENSIONAL_RECT_MIN_SIDE);
  }

  return areaToRectSize(Number(field.area_sqm ?? 1), options);
}

/** The location's outer boundary at the layout origin, or null unless both
 * optional dimensions are set (#1190). Width runs horizontally and length
 * vertically, like a field's rect. */
export function getLocationBoundaryRect(
  location: Pick<Location, 'length_m' | 'width_m'>,
  pxPerMeter: number,
  origin: Position,
): Rect | null {
  const { length_m: length, width_m: width } = location;
  if (typeof length !== 'number' || typeof width !== 'number'
      || !Number.isFinite(length) || !Number.isFinite(width) || length <= 0 || width <= 0) {
    return null;
  }
  return {
    x: origin.x,
    y: origin.y,
    width: width * pxPerMeter,
    height: length * pxPerMeter,
  };
}

/** True when `rect` extends past any side of `boundary`. */
export function isRectOutsideBoundary(rect: Rect, boundary: Rect): boolean {
  return (
    rect.x < boundary.x ||
    rect.y < boundary.y ||
    rect.x + rect.width > boundary.x + boundary.width ||
    rect.y + rect.height > boundary.y + boundary.height
  );
}

/**
 * The position nearest to `position` that keeps a rect of `size` inside
 * `boundary`. On an axis where the rect is larger than the boundary it can
 * only slide as far as it still covers the boundary on that axis.
 */
export function clampInsideBoundary(position: Position, size: RectSize, boundary: Rect): Position {
  const clampAxis = (value: number, start: number, length: number, extent: number): number => {
    const farStart = start + length - extent;
    return Math.min(Math.max(value, Math.min(start, farStart)), Math.max(start, farStart));
  };
  return {
    x: clampAxis(position.x, boundary.x, boundary.width, size.width),
    y: clampAxis(position.y, boundary.y, boundary.height, size.height),
  };
}

export function getBedRectSize(bed: Pick<Bed, 'area_sqm' | 'length_m' | 'width_m'>, pxPerMeter: number): RectSize {
  if (
    typeof bed.length_m === 'number' &&
    bed.length_m > 0 &&
    typeof bed.width_m === 'number' &&
    bed.width_m > 0
  ) {
    return {
      width: bed.width_m * pxPerMeter,
      height: bed.length_m * pxPerMeter,
    };
  }

  return areaToRectSize(Number(bed.area_sqm ?? 1));
}


export function getBedRectSizeWithinField(
  bed: Pick<Bed, 'area_sqm' | 'length_m' | 'width_m'>,
  field: Pick<Field, 'length_m' | 'width_m'>,
  fieldInnerSize: RectSize,
): RectSize {
  const bedLengthM = typeof bed.length_m === 'number' && bed.length_m > 0 ? bed.length_m : null;
  const bedWidthM = typeof bed.width_m === 'number' && bed.width_m > 0 ? bed.width_m : null;
  const fieldLengthM = typeof field.length_m === 'number' && field.length_m > 0 ? field.length_m : null;
  const fieldWidthM = typeof field.width_m === 'number' && field.width_m > 0 ? field.width_m : null;

  if (bedLengthM !== null && bedWidthM !== null && fieldLengthM !== null && fieldWidthM !== null) {
    const pxPerMeterX = fieldInnerSize.width / fieldWidthM;
    const pxPerMeterY = fieldInnerSize.height / fieldLengthM;

    return {
      width: bedWidthM * pxPerMeterX,
      height: bedLengthM * pxPerMeterY,
    };
  }

  return getBedRectSize(bed, getBedScaleFromField(field, fieldInnerSize));
}

export function getBedScaleFromField(
  field: Pick<Field, 'length_m' | 'width_m'>,
  fieldInnerSize: RectSize,
): number {
  const lengthM = typeof field.length_m === 'number' && field.length_m > 0 ? field.length_m : null;
  const widthM = typeof field.width_m === 'number' && field.width_m > 0 ? field.width_m : null;

  if (lengthM !== null && widthM !== null) {
    return Math.max(
      4,
      Math.min(
        fieldInnerSize.width / widthM,
        fieldInnerSize.height / lengthM,
      ),
    );
  }

  return Math.max(10, Math.min(36, fieldInnerSize.width / 40));
}

export function clampInsideParent(position: Position, childSize: RectSize, parentSize: RectSize): Position {
  const maxX = Math.max(0, parentSize.width - childSize.width);
  const maxY = Math.max(0, parentSize.height - childSize.height);
  return {
    x: Math.min(Math.max(0, position.x), maxX),
    y: Math.min(Math.max(0, position.y), maxY),
  };
}

/**
 * Returns true when two rectangles intersect, treating `spacing` as an extra
 * margin that must stay clear around each rectangle. With `spacing === 0` this
 * is a plain axis-aligned bounding box intersection test.
 */
export function rectsOverlap(a: Rect, b: Rect, spacing = 0): boolean {
  return (
    a.x < b.x + b.width + spacing &&
    a.x + a.width + spacing > b.x &&
    a.y < b.y + b.height + spacing &&
    a.y + a.height + spacing > b.y
  );
}

export interface FreePlacementOptions {
  /** Minimum gap to keep between the placed rectangle and every occupied one. */
  spacing?: number;
  /** Distance between candidate positions in the expanding grid search. */
  step?: number;
  /** Maximum number of rings to probe before giving up. */
  maxRadius?: number;
  /** Optional parent bounds; candidates are clamped to stay inside. */
  bounds?: RectSize;
}

/**
 * Finds the nearest collision-free position for a rectangle of `size`, starting
 * from `preferred` and probing outwards in an expanding square-ring (grid)
 * pattern. This keeps the preferred position when it is already free and is
 * generic enough to be reused for any graphical object, not just beds.
 *
 * Returns `null` when no free position is found within `maxRadius` rings, so
 * callers can fall back to their previous behavior.
 */
export function findFreePlacementPosition(
  preferred: Position,
  size: RectSize,
  occupied: Rect[],
  options: FreePlacementOptions = {},
): Position | null {
  const spacing = options.spacing ?? DEFAULT_PLACEMENT_SPACING;
  const step =
    options.step ??
    Math.max(1, Math.round(Math.min(size.width, size.height) / 2 + spacing));
  const maxRadius = options.maxRadius ?? 32;
  const { bounds } = options;

  const place = (pos: Position): Position =>
    bounds ? clampInsideParent(pos, size, bounds) : pos;

  const collides = (pos: Position): boolean => {
    const candidate: Rect = {
      x: pos.x,
      y: pos.y,
      width: size.width,
      height: size.height,
    };
    return occupied.some((rect) => rectsOverlap(candidate, rect, spacing));
  };

  const base = place(preferred);
  if (!collides(base)) {
    return base;
  }

  for (let radius = 1; radius <= maxRadius; radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) {
          continue;
        }
        const candidate = place({
          x: preferred.x + dx * step,
          y: preferred.y + dy * step,
        });
        if (!collides(candidate)) {
          return candidate;
        }
      }
    }
  }

  return null;
}

const PACK_EPSILON = 1e-9;

function uniqueSortedCoords(values: number[]): number[] {
  values.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const value of values) {
    if (unique.length === 0 || value - unique[unique.length - 1] > PACK_EPSILON) {
      unique.push(value);
    }
  }
  return unique;
}

function tryCompactAutoLayout(
  items: ReadonlyArray<{ id: number; size: RectSize }>,
  parentSize: RectSize,
  occupiedRects: readonly Rect[],
  padding: number,
  edgeMargin: number,
): Map<number, Position> | null {
  const output = new Map<number, Position>();
  const placed: Rect[] = [...occupiedRects];
  const overlapSpacing = padding > 0 ? padding - PACK_EPSILON : -PACK_EPSILON;

  for (const { id, size } of items) {
    const maxX = parentSize.width - size.width - edgeMargin;
    const maxY = parentSize.height - size.height - edgeMargin;
    if (maxX < edgeMargin - PACK_EPSILON || maxY < edgeMargin - PACK_EPSILON) return null;
    const xCandidates = uniqueSortedCoords([
      edgeMargin,
      ...placed.map(rect => rect.x + rect.width + padding),
    ]).filter(x => x >= -PACK_EPSILON && x <= maxX + PACK_EPSILON);
    const yCandidates = uniqueSortedCoords([
      edgeMargin,
      ...placed.map(rect => rect.y + rect.height + padding),
    ]).filter(y => y >= -PACK_EPSILON && y <= maxY + PACK_EPSILON);

    let chosen: Position | null = null;
    for (const rawY of yCandidates) {
      const y = Math.min(Math.max(0, rawY), Math.max(0, maxY));
      for (const rawX of xCandidates) {
        const x = Math.min(Math.max(0, rawX), maxX);
        const candidate: Rect = { x, y, width: size.width, height: size.height };
        if (!placed.some(rect => rectsOverlap(candidate, rect, overlapSpacing))) {
          chosen = { x, y };
          break;
        }
      }
      if (chosen) break;
    }

    if (!chosen) return null;
    output.set(id, chosen);
    placed.push({ ...chosen, width: size.width, height: size.height });
  }

  return output;
}

function compactAutoLayoutFallback(
  ids: readonly number[],
  childSizes: Map<number, RectSize>,
  parentSize: RectSize,
  occupiedRects: readonly Rect[],
  spacing: number,
): Map<number, Position> | null {
  const items = ids.flatMap(id => {
    const size = childSizes.get(id);
    return size ? [{ id, size }] : [];
  });
  if (items.length === 0) return null;
  if (
    parentSize.width < 0 || parentSize.height < 0
    || !Number.isFinite(parentSize.width) || !Number.isFinite(parentSize.height)
  ) {
    return null;
  }
  if (items.some(({ size }) => (
    !Number.isFinite(size.width) || !Number.isFinite(size.height)
    || size.width < 0 || size.height < 0
    || size.width > parentSize.width + PACK_EPSILON
    || size.height > parentSize.height + PACK_EPSILON
  ))) {
    return null;
  }
  if (occupiedRects.length === 0) {
    const totalArea = items.reduce((sum, { size }) => sum + size.width * size.height, 0);
    if (totalArea > parentSize.width * parentSize.height + PACK_EPSILON) return null;
  }

  const baseSpacing = Math.max(0, Number.isFinite(spacing) ? spacing : 0);
  const strategies: Array<{ padding: number; edgeMargin: number }> = [];
  if (baseSpacing > 0) {
    const ratios = [1, 0.75, 0.5, 0.25];
    for (const ratio of ratios) {
      const padding = baseSpacing * ratio;
      strategies.push({ padding, edgeMargin: padding });
    }
    for (const ratio of ratios) {
      strategies.push({ padding: baseSpacing * ratio, edgeMargin: 0 });
    }
  }
  strategies.push({ padding: 0, edgeMargin: 0 });

  const byLargestFirst = [...items].sort((a, b) =>
    b.size.height - a.size.height || b.size.width - a.size.width || a.id - b.id,
  );
  const orders = items.every((item, index) => item.id === byLargestFirst[index].id)
    ? [items]
    : [items, byLargestFirst];

  for (const { padding, edgeMargin } of strategies) {
    for (const order of orders) {
      const packed = tryCompactAutoLayout(order, parentSize, occupiedRects, padding, edgeMargin);
      if (packed) return packed;
    }
  }

  return null;
}

export function initialAutoLayout(
  ids: number[],
  childSizes: Map<number, RectSize>,
  parentSize: RectSize,
  gap = 12,
  occupiedRects: Rect[] = [],
  spacing: number = gap,
): Map<number, Position> {
  const output = new Map<number, Position>();
  const placed: Rect[] = [...occupiedRects];
  let cursorX = gap;
  let cursorY = gap;
  let rowHeight = 0;
  let hasOverlap = false;

  for (const id of ids) {
    const size = childSizes.get(id);
    if (!size) continue;

    if (cursorX + size.width > parentSize.width - gap) {
      cursorX = gap;
      cursorY += rowHeight + gap;
      rowHeight = 0;
    }

    const preferred = clampInsideParent({ x: cursorX, y: cursorY }, size, parentSize);
    const free = findFreePlacementPosition(preferred, size, placed, {
      spacing,
      bounds: parentSize,
    });
    const position = free ?? preferred;
    const rect: Rect = {
      x: position.x,
      y: position.y,
      width: size.width,
      height: size.height,
    };
    if (!free && placed.some(existing => rectsOverlap(rect, existing, -PACK_EPSILON))) {
      hasOverlap = true;
    }

    output.set(id, position);
    placed.push(rect);

    cursorX += size.width + gap;
    rowHeight = Math.max(rowHeight, size.height);
  }

  if (hasOverlap) {
    // When the legacy fixed-pixel gap causes unplaced items to stack, pack
    // them into free space with the largest spacing that avoids overlap (#2478).
    return compactAutoLayoutFallback(ids, childSizes, parentSize, occupiedRects, spacing) ?? output;
  }

  return output;
}

export interface DefaultFieldRect extends RectSize {
  field: { id?: number };
  defaultX: number;
  defaultY: number;
}

export interface PlacedFieldRect extends Rect {
  id: number;
}

/** Gap kept between a field without a saved position and the placed fields. */
export const FIELD_PLACEMENT_SPACING = 24;

/** Compact schematic rows for fields without a saved arrangement. */
export function arrangeFieldRects(
  sizes: RectSize[],
  aspectRatio: number,
  gap = FIELD_PLACEMENT_SPACING,
): { positions: Position[]; width: number; height: number } {
  if (sizes.length === 0) return { positions: [], width: 0, height: 0 };
  const aspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const maxWidth = Math.max(...sizes.map(size => size.width));
  const totalWidth = sizes.reduce((sum, size) => sum + size.width, 0) + gap * (sizes.length - 1);
  const idealWidth = Math.sqrt(sizes.reduce((sum, size) => sum + (size.width + gap) * (size.height + gap), 0) * aspect);
  const pack = (rowWidth: number) => {
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    let width = 0;
    const positions = sizes.map(size => {
      if (x > 0 && x + size.width > rowWidth) {
        x = 0;
        y += rowHeight + gap;
        rowHeight = 0;
      }
      const position = { x, y };
      width = Math.max(width, x + size.width);
      x += size.width + gap;
      rowHeight = Math.max(rowHeight, size.height);
      return position;
    });
    return { positions, width, height: y + rowHeight };
  };
  const candidates = [maxWidth, totalWidth, ...[0.6, 0.8, 1, 1.2, 1.6, 2].map(factor => Math.max(maxWidth, idealWidth * factor))];
  return candidates.map(pack).sort((a, b) =>
    Math.max(a.width / aspect, a.height) - Math.max(b.width / aspect, b.height)
    || a.width * a.height - b.width * b.height,
  )[0];
}

/**
 * Positions a location's fields: saved positions win; a field without one
 * (e.g. just added in the list view) is placed next to the fields that already
 * have a position, at the nearest free spot right of them. Only when no field
 * has a saved position does every field keep its default compact position.
 *
 * Placing a new field at its default instead would put it in the middle of the
 * large workspace, far from saved positions near the origin, and fitting the
 * view to both would zoom out until fields and beds are no longer visible
 * (#903).
 */
export function placeFieldRects(
  rects: DefaultFieldRect[],
  savedPositions: Record<number, Position | undefined>,
  bounds: RectSize,
): PlacedFieldRect[] {
  const toRect = (rect: DefaultFieldRect, position: Position): PlacedFieldRect => ({
    id: rect.field.id!,
    ...clampInsideParent(position, rect, bounds),
    width: rect.width,
    height: rect.height,
  });
  const placed = rects
    .filter((rect) => savedPositions[rect.field.id!])
    .map((rect) => toRect(rect, savedPositions[rect.field.id!]!));
  const placedById = new Map(placed.map((rect) => [rect.id, rect]));
  const occupied: Rect[] = [...placed];

  return rects.map((rect) => {
    const saved = placedById.get(rect.field.id!);
    if (saved) return saved;
    if (placed.length === 0) return toRect(rect, { x: rect.defaultX, y: rect.defaultY });
    const preferred = {
      x: Math.max(...placed.map((item) => item.x + item.width)) + FIELD_PLACEMENT_SPACING,
      y: Math.min(...placed.map((item) => item.y)),
    };
    const position = findFreePlacementPosition(preferred, rect, occupied, {
      spacing: FIELD_PLACEMENT_SPACING,
      bounds,
    }) ?? preferred;
    const next = toRect(rect, position);
    occupied.push(next);
    return next;
  });
}
