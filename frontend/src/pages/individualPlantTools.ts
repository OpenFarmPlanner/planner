import type { StemCoordinates } from '../api/types';
import type { Rect } from './graphicalLayoutUtils';
import type { PlantGenerationGeometry } from './graphicalPlantPlacement';
import {
  generateRegularPlants, MAX_INDIVIDUAL_POSITIONS, type RegularPlantInputs, type RegularPlantPreview,
} from './individualPlantGeneration';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';

/** The direct planting tools of the Graphic editor (#2117). */
export type PlantingTool = 'add' | 'row' | 'area';

const TOLERANCE = 1e-9;

export function clampToBounds(point: StemCoordinates, bounds: Rect): StemCoordinates {
  return {
    x_m: Math.min(bounds.x + bounds.width, Math.max(bounds.x, point.x_m)),
    y_m: Math.min(bounds.y + bounds.height, Math.max(bounds.y, point.y_m)),
  };
}

/** The part of `bounds` at least the margins away from its edges, or null when nothing is left. */
export function insetRect(bounds: Rect, marginX: number, marginY: number): Rect | null {
  const width = bounds.width - 2 * marginX;
  const height = bounds.height - 2 * marginY;
  if (width < -TOLERANCE || height < -TOLERANCE) return null;
  return { x: bounds.x + marginX, y: bounds.y + marginY, width: Math.max(0, width), height: Math.max(0, height) };
}

/**
 * Plants from `start` towards `end` every `spacing` metres, both in the target's frame. The row
 * starts at `start` and never runs past `end`; a row shorter than one spacing is a single plant.
 */
export function rowPoints(
  start: StemCoordinates, end: StemCoordinates, spacing: number | null, grid: MetreGrid = METRIC_GRID,
): StemCoordinates[] {
  if (!spacing || !(spacing > 0)) return [];
  const dx = end.x_m - start.x_m;
  const dy = end.y_m - start.y_m;
  const length = Math.hypot(dx, dy);
  const steps = Math.min(MAX_INDIVIDUAL_POSITIONS - 1, Math.floor(length / spacing + TOLERANCE));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const share = length ? (index * spacing) / length : 0;
    return { x_m: grid.trimPoint(start.x_m + dx * share), y_m: grid.trimPoint(start.y_m + dy * share) };
  });
}

/** The rectangle spanned by two corners, or null when it has no area. */
export function areaFromCorners(
  a: StemCoordinates, b: StemCoordinates, round: (value: number) => number = METRIC_GRID.trimPoint,
): Rect | null {
  // Rounded like typed values: the API rejects float noise such as 1.1400000000000001.
  const rect = {
    x: round(Math.min(a.x_m, b.x_m)), y: round(Math.min(a.y_m, b.y_m)),
    width: round(Math.abs(b.x_m - a.x_m)), height: round(Math.abs(b.y_m - a.y_m)),
  };
  return rect.width >= 0.01 && rect.height >= 0.01 ? rect : null;
}

function overlap(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

const shift = (rect: Rect, by: Rect): Rect => ({ ...rect, x: rect.x - by.x, y: rect.y - by.y });

/**
 * Fills a rectangle of the target with the most plants the spacing allows, or exactly `limit`
 * when a smaller limit is set. The grid starts at the rectangle's corner; the target's exclusions
 * (child areas a fill skips, #1669) and occupied positions stay free. A position cap is reported,
 * never silently truncated. Positions return in the target's frame.
 */
export function areaPlants(
  rect: Rect, inputs: Omit<RegularPlantInputs, 'count'> & { limit?: number | null },
  occupied: readonly StemCoordinates[], existingCount: number, geometry: PlantGenerationGeometry,
  countLimit = MAX_INDIVIDUAL_POSITIONS, grid: MetreGrid = METRIC_GRID,
): RegularPlantPreview {
  const bounds = overlap(rect, geometry.bounds);
  const local: PlantGenerationGeometry = {
    bounds: bounds ? shift(bounds, rect) : { x: 0, y: 0, width: 0, height: 0 },
    excluded: geometry.excluded.flatMap(item => {
      const blocked = overlap(item, rect);
      return blocked ? [shift(blocked, rect)] : [];
    }),
  };
  const shifted = occupied.map(point => ({ x_m: point.x_m - rect.x, y_m: point.y_m - rect.y }));
  const run = (count: RegularPlantInputs['count']) => generateRegularPlants(
    { width: rect.width, height: rect.height }, { ...inputs, count }, shifted, existingCount, local, countLimit, grid);
  let preview = run('max');
  const limit = inputs.limit && inputs.limit > 0 ? Math.floor(inputs.limit) : null;
  if (limit !== null && BigInt(limit) < preview.freeSlots && limit <= preview.maxAdditional) preview = run(limit);
  return {
    ...preview,
    positions: preview.positions.map(point => ({ x_m: grid.trimPoint(point.x_m + rect.x), y_m: grid.trimPoint(point.y_m + rect.y) })),
  };
}

export interface TargetFrame {
  toWorld: (point: StemCoordinates) => { x: number; y: number };
  toLocal: (point: { x: number; y: number }) => StemCoordinates;
}

/**
 * Maps between the target's metres and canvas coordinates. Graphic turns by quarter turns, so the
 * frame is affine and three projected points define it, also outside the target.
 */
export function createTargetFrame(
  projectToWorld: (point: StemCoordinates) => { x: number; y: number } | null,
): TargetFrame | null {
  const origin = projectToWorld({ x_m: 0, y_m: 0 });
  const xAxis = projectToWorld({ x_m: 1, y_m: 0 });
  const yAxis = projectToWorld({ x_m: 0, y_m: 1 });
  if (!origin || !xAxis || !yAxis) return null;
  const ax = { x: xAxis.x - origin.x, y: xAxis.y - origin.y };
  const ay = { x: yAxis.x - origin.x, y: yAxis.y - origin.y };
  const determinant = ax.x * ay.y - ax.y * ay.x;
  if (!determinant) return null;
  return {
    toWorld: ({ x_m, y_m }) => ({ x: origin.x + ax.x * x_m + ay.x * y_m, y: origin.y + ax.y * x_m + ay.y * y_m }),
    toLocal: ({ x, y }) => {
      const dx = x - origin.x;
      const dy = y - origin.y;
      return { x_m: (dx * ay.y - dy * ay.x) / determinant, y_m: (ax.x * dy - ax.y * dx) / determinant };
    },
  };
}

/** The canvas rectangle of a target rectangle; quarter turns keep it axis-aligned. */
export function worldRectOf(frame: TargetFrame, rect: Rect): Rect {
  const a = frame.toWorld({ x_m: rect.x, y_m: rect.y });
  const b = frame.toWorld({ x_m: rect.x + rect.width, y_m: rect.y + rect.height });
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}
