import type { PlantLayout, PlantingPlan } from '../api/types';
import {
  layoutIntersectsRect, layoutRect, layoutRowPattern, rowFootprint, type LayoutRect,
} from '../planting-plans/plantLayouts';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import { preferHeldSnap, SNAP_THRESHOLD, type GuideLine, type Point } from './graphicalFieldsGeometry';
import { projectRectInParent, type GraphicalRotation } from './graphicalLayoutUtils';

type Axis = 'x' | 'y';
type Edge = 'near' | 'far';
export type CropLayoutSnapGesture = { kind: 'move' }
  | { kind: 'resize'; x?: Edge; y?: Edge }
  | { kind: 'endpoint'; end: 0 | 1 };

export interface SnapLayout {
  id: number;
  layout: PlantLayout;
  spacing?: PlantingPlan['layout_spacing'];
  reference?: boolean;
}

export interface CropLayoutSnapScene {
  bounds: LayoutRect;
  excluded: readonly LayoutRect[];
  neighbors: readonly SnapLayout[];
  stems: readonly { key: string; point: Point }[];
  screenPixelsPerMetre: Point;
}

interface Pitch {
  first: number;
  last: number;
  step: number;
}

interface Candidate {
  target: string;
  rect: LayoutRect;
  distancePx: number;
  guide: GuideLine;
}

const axes = ['x', 'y'] as const;
const extent = { x: 'width', y: 'height' } as const;
const other = { x: 'y', y: 'x' } as const;
const EPSILON = 1e-7;
const angleOf = (layout: PlantLayout) => layout.angle_deg === undefined ? undefined : Number(layout.angle_deg);

export function cropLayoutSnapFrame(size: { width: number; height: number }, surface: LayoutRect,
  rotation: GraphicalRotation, zoom: number) {
  const turned = Boolean(rotation % 180);
  return {
    screenPixelsPerMetre: {
      x: (turned ? surface.height : surface.width) / size.width * zoom,
      y: (turned ? surface.width : surface.height) / size.height * zoom,
    },
    projectGuides: (guides: GuideLine[]): GuideLine[] => guides.map(guide => {
      const vertical = guide.orientation === 'vertical';
      const point = (along: number) => projectRectInParent({ width: 0, height: 0,
        x: vertical ? guide.value : along, y: vertical ? along : guide.value }, size, surface, rotation);
      const start = point(guide.start);
      const end = point(guide.end);
      const worldVertical = vertical !== turned;
      const lo = worldVertical ? Math.min(start.y, end.y) : Math.min(start.x, end.x);
      const hi = worldVertical ? Math.max(start.y, end.y) : Math.max(start.x, end.x);
      return { ...guide, orientation: worldVertical ? 'vertical' : 'horizontal',
        value: worldVertical ? start.x : start.y, start: lo, end: hi };
    }),
  };
}

function resizeRow(rect: LayoutRect, angle: number, end: 0 | 1, length: number, grid: MetreGrid): LayoutRect {
  const height = Math.max(0.01, grid.trim(length));
  const next = { ...rect, height };
  const before = rowFootprint(rect, angle).project(rect.x + rect.width / 2, rect.y + (end === 0 ? rect.height : 0));
  const after = rowFootprint(next, angle).project(next.x + next.width / 2, next.y + (end === 0 ? height : 0));
  return { ...next, x: grid.trim(rect.x + before.x - after.x), y: grid.trim(rect.y + before.y - after.y) };
}

export function resizeCropRow(
  rect: LayoutRect, angle: number, end: 0 | 1, delta: Point, grid: MetreGrid = METRIC_GRID,
): LayoutRect {
  const radians = angle * Math.PI / 180;
  const along = delta.x * Math.sin(radians) + delta.y * Math.cos(radians);
  return resizeRow(rect, angle, end, grid.round(rect.height + (end ? along : -along)), grid);
}

function withRect(layout: PlantLayout, rect: LayoutRect): PlantLayout {
  return { ...layout, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height };
}

/** Project a compact row pitch to a parent axis without enumerating plant points. */
function patternPitches(layout: PlantLayout, spacing: SnapLayout['spacing']): Partial<Record<Axis, Pitch>> {
  if (layout.kind !== 'rows' || !spacing) return {};
  const pattern = layoutRowPattern(layout, spacing);
  const angle = angleOf(layout) ?? 0;
  if (!pattern || angle % 90 !== 0) return {};
  const { rect, alongLength, rows, plants } = pattern;
  const { project } = rowFootprint(rect, angle);
  const first = project(alongLength ? rows.first : plants.first, alongLength ? plants.first : rows.first);
  const rowEnd = rows.first + (rows.count - 1) * rows.spacing;
  const plantEnd = plants.first + (plants.count - 1) * plants.spacing;
  const last = project(alongLength ? rowEnd : plantEnd, alongLength ? plantEnd : rowEnd);
  const liesAlongX = alongLength === Boolean(angle % 180);
  const pitch = (axis: Axis) => ({
    first: Math.min(first[axis], last[axis]), last: Math.max(first[axis], last[axis]),
    step: (axis === 'x') === liesAlongX ? plants.spacing : rows.spacing,
  });
  return { x: pitch('x'), y: pitch('y') };
}

function nearestPitch(pitch: Pitch, position: number): number {
  return Math.min(pitch.last, Math.max(pitch.first,
    pitch.first + Math.round((position - pitch.first) / pitch.step) * pitch.step));
}

function boundsFit(rect: LayoutRect, bounds: LayoutRect): boolean {
  return rect.x >= bounds.x - EPSILON && rect.y >= bounds.y - EPSILON
    && rect.x + rect.width <= bounds.x + bounds.width + EPSILON
    && rect.y + rect.height <= bounds.y + bounds.height + EPSILON;
}

function fitsTarget(rect: LayoutRect, angle: number | undefined, scene: CropLayoutSnapScene): boolean {
  const bounds = rowFootprint(rect, angle).bounds;
  return boundsFit(bounds, scene.bounds) && !scene.excluded.some(child => layoutIntersectsRect(rect, child, angle));
}

function neighborGeometry(layout: PlantLayout) {
  const rect = layoutRect(layout);
  const angle = angleOf(layout);
  return { rect, angle, bounds: rowFootprint(rect, angle).bounds };
}

function overlapsPeer(rect: LayoutRect, angle: number | undefined, neighbor: ReturnType<typeof neighborGeometry>) {
  return layoutIntersectsRect(rect, neighbor.bounds, angle)
    && layoutIntersectsRect(neighbor.rect, rowFootprint(rect, angle).bounds, neighbor.angle);
}

export function cropLayoutSnapFits(rect: LayoutRect, angle: number | undefined, scene: CropLayoutSnapScene): boolean {
  return fitsTarget(rect, angle, scene)
    && !scene.neighbors.some(neighbor => overlapsPeer(rect, angle, neighborGeometry(neighbor.layout)));
}

/** Alignments are selected in screen pixels and expressed in the parent's metric frame. */
export function snapCropLayout(raw: LayoutRect, subject: SnapLayout, gesture: CropLayoutSnapGesture,
  scene: CropLayoutSnapScene, held: readonly string[] = [], accepts: (rect: LayoutRect) => boolean = () => true,
  grid: MetreGrid = METRIC_GRID,
): { rect: LayoutRect; guides: GuideLine[] } {
  const angle = angleOf(subject.layout);
  const neighbors = scene.neighbors.filter(neighbor => neighbor.id !== subject.id).map(neighbor => ({
    ...neighbor, ...neighborGeometry(neighbor.layout),
  }));
  const visible = neighbors.filter(neighbor => neighbor.reference !== false).map(neighbor => ({
    ...neighbor, pitches: patternPitches(neighbor.layout, neighbor.spacing),
  }));
  const references = [
    { key: 'boundary', bounds: scene.bounds },
    ...visible.map(neighbor => ({ key: `layout:${neighbor.id}`, bounds: neighbor.bounds })),
  ];
  const valid = (rect: LayoutRect) => fitsTarget(rect, angle, scene)
    && !neighbors.some(neighbor => overlapsPeer(rect, angle, neighbor)) && accepts(rect);
  const eligible = (rect: LayoutRect, axis: Axis, checkWholeLayout = true): Candidate[] => {
    const footprint = rowFootprint(rect, angle);
    const spans = footprint.bounds;
    const axisLength = extent[axis];
    const across = other[axis];
    const acrossLength = extent[across];
    const scale = scene.screenPixelsPerMetre[axis];
    const active = gesture.kind === 'resize' ? gesture[axis] : undefined;
    if (gesture.kind === 'resize' && !active) return [];
    const endpoint = gesture.kind === 'endpoint' && footprint.project(rect.x + rect.width / 2,
      rect.y + gesture.end * rect.height);
    const candidates: Candidate[] = [];
    const add = (from: number, to: number, key: string, span: LayoutRect, gap?: number) => {
      const shift = to - from;
      let next: LayoutRect;
      let distancePx = Math.abs(shift) * scale;
      if (distancePx > SNAP_THRESHOLD + EPSILON) return;
      if (gesture.kind === 'endpoint') {
        const theta = (angle ?? 0) * Math.PI / 180;
        const component = axis === 'x' ? Math.sin(theta) : Math.cos(theta);
        if (Math.abs(component) <= EPSILON) return;
        const length = shift / component;
        distancePx = Math.abs(length) * Math.hypot(
          Math.sin(theta) * scene.screenPixelsPerMetre.x, Math.cos(theta) * scene.screenPixelsPerMetre.y,
        );
        if (distancePx > SNAP_THRESHOLD + EPSILON || rect.height + (gesture.end ? length : -length) < 0.01) return;
        next = resizeRow(rect, angle ?? 0, gesture.end, rect.height + (gesture.end ? length : -length), grid);
      } else if (active) {
        const size = grid.trim(rect[axisLength] + (active === 'far' ? shift : -shift));
        if (size < 0.01) return;
        next = { ...rect, [axisLength]: size, [axis]: active === 'near' ? grid.trim(rect[axis] + shift) : rect[axis] };
      } else {
        next = { ...rect, [axis]: grid.trim(rect[axis] + shift) };
      }
      if (checkWholeLayout && !valid(next)) return;
      const target = `${axis}:${key}`;
      const start = Math.min(spans[across], span[across]);
      const end = Math.max(spans[across] + spans[acrossLength], span[across] + span[acrossLength]);
      const guide: GuideLine = gap === undefined
        ? { target, orientation: axis === 'x' ? 'vertical' : 'horizontal', value: to, start, end }
        : { target, orientation: axis === 'x' ? 'horizontal' : 'vertical', value: span[across],
          start: Math.min(to, to - gap), end: Math.max(to, to - gap), gapCm: Math.abs(gap) * 100 };
      candidates.push({ target, rect: next, distancePx, guide });
    };
    const edges = active === 'near' ? [spans[axis]] : active === 'far' ? [spans[axis] + spans[axisLength]]
      : [spans[axis], spans[axis] + spans[axisLength]];
    for (const { key, bounds } of references) {
      const anchors = endpoint ? [endpoint[axis]] : edges;
      for (const [source, from] of anchors.entries()) {
        add(from, bounds[axis], `${key}:near:${source}`, bounds);
        add(from, bounds[axis] + bounds[axisLength], `${key}:far:${source}`, bounds);
      }
    }
    if (gesture.kind === 'move') {
      const pitch = patternPitches(withRect(subject.layout, rect), subject.spacing)[axis];
      if (pitch) {
        for (const { id, pitches, bounds } of visible) {
          const peer = pitches[axis];
          if (!peer) continue;
          for (const [index, from] of [pitch.first, pitch.last].entries()) {
            add(from, nearestPitch(peer, from), `row:${id}:${index}`, bounds);
            const gap = index === 0 ? pitch.step : -pitch.step;
            const value = index === 0 ? peer.last : peer.first;
            const overlap = Math.min(spans[across] + spans[acrossLength], bounds[across] + bounds[acrossLength])
              - Math.max(spans[across], bounds[across]);
            if (overlap > 0) add(from, value + gap, `pitch:${id}:${index}`, {
              ...bounds, [across]: Math.max(spans[across], bounds[across]) + overlap / 2,
            }, gap);
          }
        }
        for (const { key, point } of scene.stems) {
          if (point[across] < spans[across] || point[across] > spans[across] + spans[acrossLength]) continue;
          const edge = point[axis] < (pitch.first + pitch.last) / 2;
          const gap = edge ? pitch.step : -pitch.step;
          add(edge ? pitch.first : pitch.last, point[axis] + gap, `stem:${key}`, { ...point, width: 0, height: 0 }, gap);
        }
      }
    }
    return candidates.sort((a, b) => a.distancePx - b.distancePx || a.target.localeCompare(b.target));
  };
  const pick = (candidates: Candidate[]) => preferHeldSnap(candidates, held, candidate => candidate.distancePx);
  if (gesture.kind === 'endpoint') {
    const chosen = pick(axes.flatMap(axis => eligible(raw, axis)).sort((a, b) => a.distancePx - b.distancePx));
    return chosen ? { rect: chosen.rect, guides: [chosen.guide] } : { rect: raw, guides: [] };
  }
  let x = pick(eligible(raw, 'x'));
  let y = pick(eligible(x?.rect ?? raw, 'y'));
  if (!x && !y && !valid(raw)) {
    // At a corner, neither axis alone can remove both out-of-bounds edges.
    const cornerX = pick(eligible(raw, 'x', false));
    const cornerY = cornerX && pick(eligible(cornerX.rect, 'y'));
    if (cornerY) {
      x = cornerX;
      y = cornerY;
    }
  }
  return { rect: y?.rect ?? x?.rect ?? raw, guides: [x, y].flatMap(candidate => candidate ? [candidate.guide] : []) };
}
