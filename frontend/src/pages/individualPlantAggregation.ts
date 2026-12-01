import type { Position, Rect as CanvasRect } from './graphicalLayoutUtils';

/** What the aggregation reads from a drawn stem. */
interface AggregatedStem {
  planId: number | null;
  selected: boolean;
}

/** Fewer stems of a plan are always drawn one by one. */
export const AGGREGATE_MIN_STEMS = 12;
export const AGGREGATE_MIN_TASK_STEMS = 2;
/** Mean screen distance between a plan's stems below which they are drawn as one count. */
const AGGREGATE_MAX_SPACING_PX = 6;

export interface StemAggregate<T extends AggregatedStem = AggregatedStem> {
  planId: number;
  count: number;
  centre: Position;
  bounds: CanvasRect;
  stem: T;
}

export function isInViewport(point: Position, viewport?: CanvasRect): boolean {
  return !viewport || (point.x >= viewport.x && point.x <= viewport.x + viewport.width
    && point.y >= viewport.y && point.y <= viewport.y + viewport.height);
}

/**
 * Dense genuine plants of one plan at low zoom (#1582): one marker with their count
 * instead of a pile of overlapping points. Only a display; nothing is stored, and a
 * plan being edited, dragged, saved or with a selected stem is always drawn in full.
 */
export function aggregateDenseStems<T extends AggregatedStem>(stems: readonly T[], toCanvas: (stem: T) => Position | null,
  zoom: number, keepPlan: (planId: number) => boolean, options: {
    minimum?: number;
    maximumSpacing?: number;
    preserveSelection?: boolean;
    viewport?: CanvasRect;
  } = {}): Map<number, StemAggregate<T>> {
  const byPlan = new Map<number, { stem: T; point: Position }[]>();
  for (const stem of stems) {
    if (stem.planId === null) continue;
    const point = toCanvas(stem);
    if (!point) continue;
    const items = byPlan.get(stem.planId) ?? [];
    items.push({ stem, point });
    byPlan.set(stem.planId, items);
  }
  const result = new Map<number, StemAggregate<T>>();
  const { minimum = AGGREGATE_MIN_STEMS, maximumSpacing = AGGREGATE_MAX_SPACING_PX, preserveSelection = true, viewport } = options;
  for (const [planId, items] of byPlan) {
    if (items.length < minimum || keepPlan(planId) || preserveSelection && items.some(item => item.stem.selected)) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const { point } of items) {
      minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
    }
    const bounds = { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    // A single row has no area, so its length per plant bounds the spacing from below.
    const spacing = Math.max(Math.sqrt(bounds.width * bounds.height / items.length),
      Math.max(bounds.width, bounds.height) / items.length) * zoom;
    if (spacing >= maximumSpacing) continue;
    const centre = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
    // Keep a marker accessible through a real visible stem if the plan centre is offscreen.
    const visibleAnchor = isInViewport(centre, viewport) ? undefined
      : items.find(({ point }) => isInViewport(point, viewport));
    result.set(planId, {
      planId, count: items.length, bounds, stem: visibleAnchor?.stem ?? items[0].stem,
      centre: visibleAnchor?.point ?? centre,
    });
  }
  return result;
}

/**
 * Where a count marker zooms to: the plants' bounds, given some extent across when
 * they stand in one straight row, whose zero-size bounds would not be a zoom target.
 */
export function aggregateZoomTarget(rect: CanvasRect): CanvasRect {
  const minExtent = Math.max(1, Math.max(rect.width, rect.height) / 4);
  const width = Math.max(rect.width, minExtent);
  const height = Math.max(rect.height, minExtent);
  return { x: rect.x - (width - rect.width) / 2, y: rect.y - (height - rect.height) / 2, width, height };
}
