import type {
  AreaRemovalGraphicLayout, Bed, BedLayoutEntry, Field, FieldLayoutEntry, GeometryEditMatch, Location,
} from '../api/types';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';
import {
  intersectFootprints, neighborGap, type MetricRect,
} from '../components/hierarchy/utils/growingAreaGeometry';
import { METRIC_GRID, type MetreGrid } from '../utils/metreGrid';
import type { getGraphicalBedLayout, getSchematicLocationLayout, GraphicalParcel } from './graphicalAreaGeometry';
import type { GuideLine, Point, RectViewModel } from './graphicalFieldsGeometry';
import {
  FIELD_WORLD_PX_PER_METER, isGraphicalLengthHorizontal, rotateRect, rotateRectBetweenSizes,
  type GraphicalRotation, type Rect, type RectSize,
} from './graphicalLayoutUtils';

/**
 * A parcel or bed being created in Graphic (#1635). It joins the layout model
 * as a virtual area, so it renders, snaps and gets the overlap and boundary
 * warnings of a real one before anything is saved.
 */
export const DRAFT_AREA_ID = -1;

export interface AreaDraft {
  kind: 'field' | 'bed';
  locationId: number;
  /** The location of a new parcel, the parcel of a new bed. */
  parentId: number;
  name: string;
  lengthM: number | null;
  widthM: number | null;
  /** Stored-frame position once moved; null keeps the automatic free placement. */
  position: Point | null;
}

/** The length and width of an existing area being edited in Graphic (#1636). */
export interface DimensionEdit {
  kind: 'location' | 'field' | 'bed';
  id: number;
  locationId: number;
  name: string;
  original: { lengthM: number | null; widthM: number | null; declaredArea?: string };
  expectedGeometry?: GeometryEditMatch;
  sceneRevision?: string;
  lengthM: number | null;
  widthM: number | null;
  /**
   * Where a resize with the handles moved the area: the stored-frame position
   * of a parcel or bed, the boundary origin of a site; null keeps it.
   */
  position?: Point | null;
  /** A bed's orientation in its parcel, kept with a moved position. */
  runsAcross?: boolean;
  /** Started by a deliberate command, which moves the focus to the inputs (#1776). */
  focusInputs?: boolean;
  correction?: boolean;
  automatic?: boolean;
  declaredArea?: string;
  /** Undo and redo of the unsaved measurements (#1780): one step per resize or typing burst. */
  history?: DraftHistory<DimensionSnapshot>;
}

export function allowsPartialCorrection(edit: DimensionEdit): boolean {
  return Boolean(edit.correction && edit.declaredArea === undefined
    && (edit.original.lengthM === null || edit.original.widthM === null));
}

export function dimensionEditBasis(area: Pick<Location, 'geometry' | 'updated_at' | 'length_m' | 'width_m'>) {
  const { geometry, updated_at } = area;
  return {
    original: { lengthM: area.length_m ?? null, widthM: area.width_m ?? null },
    expectedGeometry: geometry?.timeline_revision && updated_at ? {
      as_of: geometry.as_of, version_id: geometry.version_id, revision: geometry.revision,
      timeline_revision: geometry.timeline_revision, updated_at,
    } : undefined,
  };
}

/** Review a fresh baseline while keeping each side the editor deliberately changed. */
export function reviewDimensionEdit(edit: DimensionEdit, area: Location | Field | Bed): DimensionEdit {
  const basis = dimensionEditBasis(area);
  if (edit.declaredArea !== undefined && area.geometry?.measurement_basis !== 'declared_area') {
    throw new Error('The saved measurement basis changed.');
  }
  const declaredArea = edit.declaredArea === undefined ? undefined : String(area.area_sqm ?? '');
  return {
    ...revertedDimensionEdit(edit), ...basis, name: area.name, focusInputs: true,
    original: { ...basis.original, declaredArea },
    declaredArea: edit.declaredArea === edit.original.declaredArea ? declaredArea : edit.declaredArea,
    lengthM: edit.lengthM === edit.original.lengthM ? basis.original.lengthM : edit.lengthM,
    widthM: edit.widthM === edit.original.widthM ? basis.original.widthM : edit.widthM,
  };
}

/** The parts of a size draft that undo and redo restore. */
export type DimensionSnapshot = Pick<DimensionEdit, 'lengthM' | 'widthM' | 'position' | 'runsAcross' | 'declaredArea'>;

export const dimensionSnapshot = ({ lengthM, widthM, position, runsAcross, declaredArea }: DimensionEdit): DimensionSnapshot => ({
  lengthM, widthM, position: position ?? null, runsAcross, declaredArea,
});

const sameSnapshot = (a: DimensionSnapshot, b: DimensionSnapshot) => a.lengthM === b.lengthM && a.widthM === b.widthM
  && (a.position?.x ?? null) === (b.position?.x ?? null) && (a.position?.y ?? null) === (b.position?.y ?? null)
  && a.runsAcross === b.runsAcross && a.declaredArea === b.declaredArea;

/** Records `before` as one step, unless the edit is unchanged since then. */
export function recordDimensionStep(edit: DimensionEdit, before: DimensionSnapshot): DimensionEdit {
  if (sameSnapshot(before, dimensionSnapshot(edit))) return edit;
  return { ...edit, history: recordDraftStep(edit.history ?? emptyDraftHistory(), before) };
}

/** The edit one step back or forward, or null when there is no such step. */
export function stepDimensionEdit(edit: DimensionEdit, direction: 'undo' | 'redo'): DimensionEdit | null {
  const history = edit.history ?? emptyDraftHistory<DimensionSnapshot>();
  const result = direction === 'undo'
    ? undoDraftStep(history, dimensionSnapshot(edit)) : redoDraftStep(history, dimensionSnapshot(edit));
  return result && { ...edit, ...result.value, history: result.history };
}

/** The edit with its unsaved measurements, position and history dropped. */
export const revertedDimensionEdit = (edit: DimensionEdit): DimensionEdit => ({
  ...edit, ...edit.original, position: null, history: undefined,
});

/** Whether the edit changes anything yet. */
export const dimensionEditChanged = (edit: DimensionEdit): boolean => Boolean(edit.position)
  || edit.lengthM !== edit.original.lengthM || edit.widthM !== edit.original.widthM
  || edit.declaredArea !== edit.original.declaredArea;

/** The areas of one kind with the edited area's measurements previewed. */
export function withEditedDimensions<T extends { id?: number; length_m?: number | null; width_m?: number | null }>(
  areas: T[], kind: DimensionEdit['kind'], edit: DimensionEdit | null,
): T[] {
  const lengthM = edit?.lengthM ?? 0;
  const widthM = edit?.widthM ?? 0;
  if (edit?.kind !== kind || lengthM <= 0 || widthM <= 0) return areas;
  return areas.map(area => (area.id === edit.id ? {
    ...area, length_m: lengthM, width_m: widthM, ...('area_sqm' in area ? { area_sqm: lengthM * widthM } : {}),
  } : area));
}

const measured = (draft: AreaDraft): draft is AreaDraft & { lengthM: number; widthM: number } =>
  (draft.lengthM ?? 0) > 0 && (draft.widthM ?? 0) > 0;

export function withFieldDraft(
  fields: Field[], layouts: Record<number, FieldLayoutEntry>, draft: AreaDraft | null,
  automaticPosition?: Point | null,
): [Field[], Record<number, FieldLayoutEntry>] {
  if (draft?.kind !== 'field' || !measured(draft)) return [fields, layouts];
  const position = draft.position ?? automaticPosition;
  if (position === null) return [fields, layouts];
  const field = {
    id: DRAFT_AREA_ID, name: draft.name, location: draft.parentId,
    length_m: draft.lengthM, width_m: draft.widthM, area_sqm: draft.lengthM * draft.widthM,
  } as Field;
  return [[...fields, field], position ? {
    ...layouts, [DRAFT_AREA_ID]: { field: DRAFT_AREA_ID, location: draft.locationId, ...position },
  } : layouts];
}

export function withBedDraft(
  beds: Bed[], layouts: Record<number, BedLayoutEntry>, draft: AreaDraft | null,
  automaticPosition?: Point | null,
): [Bed[], Record<number, BedLayoutEntry>] {
  if (draft?.kind !== 'bed' || !measured(draft)) return [beds, layouts];
  const position = draft.position ?? automaticPosition;
  if (position === null) return [beds, layouts];
  const bed = {
    id: DRAFT_AREA_ID, name: draft.name, field: draft.parentId,
    length_m: draft.lengthM, width_m: draft.widthM, area_sqm: draft.lengthM * draft.widthM,
  } as Bed;
  return [[...beds, bed], position ? {
    ...layouts, [DRAFT_AREA_ID]: { bed: DRAFT_AREA_ID, location: draft.locationId, ...position },
  } : layouts];
}

const inverse = (rotation: GraphicalRotation) => ((360 - rotation) % 360) as GraphicalRotation;

const PLACEMENT_EPSILON = 1e-7;

export interface MetricObstacle {
  rect: MetricRect;
  /** Sibling areas prefer the configured path spacing; direct crop layouts only block overlap. */
  isSibling?: boolean;
}

const overlapsMetric = (a: MetricRect, b: MetricRect): boolean => {
  const intersection = intersectFootprints(a, b);
  return Boolean(intersection && intersection.width > PLACEMENT_EPSILON && intersection.height > PLACEMENT_EPSILON);
};

function uniqueAscending(values: readonly number[], max: number): number[] {
  const sorted = values
    .filter(value => Number.isFinite(value) && value >= -PLACEMENT_EPSILON && value <= max + PLACEMENT_EPSILON)
    .map(value => Math.min(Math.max(0, value), max))
    .sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of sorted) {
    if (!result.length || value - result[result.length - 1] > PLACEMENT_EPSILON) result.push(value);
  }
  return result;
}

function searchFreeInView(
  parent: RectSize,
  size: RectSize,
  obstacles: readonly MetricObstacle[],
  spacingM: number,
): Point | null {
  const maxX = parent.width - size.width;
  const maxY = parent.height - size.height;
  if (maxX < -PLACEMENT_EPSILON || maxY < -PLACEMENT_EPSILON) return null;
  const limitX = Math.max(0, maxX);
  const limitY = Math.max(0, maxY);
  const yCandidates = [0];
  const xCandidates = [0];
  for (const { rect, isSibling = true } of obstacles) {
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    xCandidates.push(right);
    yCandidates.push(bottom);
    if (spacingM > 0 && isSibling) {
      xCandidates.push(right + spacingM);
      yCandidates.push(bottom + spacingM);
    }
  }
  const ys = uniqueAscending(yCandidates, limitY);
  const xs = uniqueAscending(xCandidates, limitX);
  for (const y of ys) {
    for (const x of xs) {
      const candidate: MetricRect = { x, y, width: size.width, height: size.height };
      let blocked = false;
      for (const { rect, isSibling = true } of obstacles) {
        if (overlapsMetric(candidate, rect)) {
          blocked = true;
          break;
        }
        if (spacingM > 0 && isSibling) {
          const gap = neighborGap(candidate, rect);
          if (gap !== null && gap + PLACEMENT_EPSILON < spacingM) {
            blocked = true;
            break;
          }
        }
      }
      if (!blocked) return { x, y };
    }
  }
  return null;
}

/**
 * Finds the first legal non-overlapping position inside a measured parent
 * (stored metric frame: width along x, length along y). Searches in visual
 * top-to-bottom, left-to-right order for the current rotation, preferring the
 * configured path spacing before falling back to any non-overlapping in-bounds
 * fit. Returns null when the entered dimensions do not legally fit.
 */
export function findFreeMetricPlacement(
  parent: RectSize,
  size: RectSize,
  obstacles: readonly MetricObstacle[],
  preferredSpacingM: number,
  rotation: GraphicalRotation = 0,
): Point | null {
  if (
    !Number.isFinite(parent.width) || !Number.isFinite(parent.height) || parent.width <= 0 || parent.height <= 0
    || !Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0
    || size.width > parent.width + PLACEMENT_EPSILON || size.height > parent.height + PLACEMENT_EPSILON
  ) {
    return null;
  }
  const viewParent = isGraphicalLengthHorizontal(rotation)
    ? { width: parent.height, height: parent.width } : { width: parent.width, height: parent.height };
  const viewSize = isGraphicalLengthHorizontal(rotation)
    ? { width: size.height, height: size.width } : { width: size.width, height: size.height };
  const viewObstacles = obstacles.map(({ rect, isSibling }) => ({
    rect: rotateRect(rect, parent, rotation),
    isSibling,
  }));
  const found = (preferredSpacingM > 0 ? searchFreeInView(viewParent, viewSize, viewObstacles, preferredSpacingM) : null)
    ?? searchFreeInView(viewParent, viewSize, viewObstacles, 0);
  if (!found) return null;
  const stored = rotateRect({ ...found, ...viewSize }, viewParent, inverse(rotation));
  return {
    x: Math.min(Math.max(0, stored.x), Math.max(0, parent.width - size.width)),
    y: Math.min(Math.max(0, stored.y), Math.max(0, parent.height - size.height)),
  };
}

export interface DrawnAreaSnapping {
  enabled: boolean;
  thresholdPx: number;
  zoom: number;
  neighbors: readonly RectViewModel[];
  spacing?: { centimeters: number; pixelsPerMeter: Point };
}

interface DrawEdgeSnap {
  value: number;
  distance: number;
  guide: GuideLine;
}

function snapDrawnEdge(
  axis: 'x' | 'y',
  moving: number,
  anchor: number,
  otherStart: number,
  otherEnd: number,
  limitStart: number,
  limitEnd: number,
  snapping: DrawnAreaSnapping,
): DrawEdgeSnap | null {
  const threshold = snapping.thresholdPx / (snapping.zoom || 1);
  const extent = axis === 'x' ? 'width' : 'height';
  const otherAxis = axis === 'x' ? 'y' : 'x';
  const otherExtent = axis === 'x' ? 'height' : 'width';
  const movingFar = moving >= anchor;
  const spacingPx = snapping.spacing ? (snapping.spacing.centimeters / 100) * snapping.spacing.pixelsPerMeter[axis] : 0;
  let best: DrawEdgeSnap | null = null;
  const consider = (value: number, guide: GuideLine) => {
    if (value < limitStart - PLACEMENT_EPSILON || value > limitEnd + PLACEMENT_EPSILON) return;
    const clamped = Math.min(limitEnd, Math.max(limitStart, value));
    const distance = Math.abs(clamped - moving);
    if (distance > threshold) return;
    if (!best || distance < best.distance - PLACEMENT_EPSILON) {
      best = { value: clamped, distance, guide };
    }
  };
  for (const neighbor of snapping.neighbors) {
    if (neighbor.id === DRAFT_AREA_ID) continue;
    const nearEdge = neighbor[axis];
    const farEdge = nearEdge + neighbor[extent];
    const nOtherStart = neighbor[otherAxis];
    const nOtherEnd = nOtherStart + neighbor[otherExtent];
    const spanStart = Math.min(otherStart, nOtherStart);
    const spanEnd = Math.max(otherEnd, nOtherEnd);
    const alignOrientation = axis === 'x' ? 'vertical' : 'horizontal';
    consider(nearEdge, {
      target: `draw:${axis}:${neighbor.id}:near`, orientation: alignOrientation, value: nearEdge, start: spanStart, end: spanEnd,
    });
    consider(farEdge, {
      target: `draw:${axis}:${neighbor.id}:far`, orientation: alignOrientation, value: farEdge, start: spanStart, end: spanEnd,
    });
    const overlapStart = Math.max(otherStart, nOtherStart);
    const overlapEnd = Math.min(otherEnd, nOtherEnd);
    if (snapping.spacing && neighbor.supportsMetricSpacing && spacingPx > 0 && overlapEnd > overlapStart) {
      const gapOrientation = axis === 'x' ? 'horizontal' : 'vertical';
      const mid = (overlapStart + overlapEnd) / 2;
      if (movingFar) {
        const targetPos = nearEdge - spacingPx;
        consider(targetPos, {
          target: `draw:${axis}:${neighbor.id}:before`, orientation: gapOrientation, value: mid,
          start: targetPos, end: nearEdge, gapCm: snapping.spacing.centimeters,
        });
      } else {
        const targetPos = farEdge + spacingPx;
        consider(targetPos, {
          target: `draw:${axis}:${neighbor.id}:after`, orientation: gapOrientation, value: mid,
          start: farEdge, end: targetPos, gapCm: snapping.spacing.centimeters,
        });
      }
    }
  }
  return best;
}

const clampAxis = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Resolves a live drawn rectangle between `start` and `current` inside `limit`,
 * supporting drag in any direction, optional edge/path snapping, and metric
 * quantization (`grid.drawStep` freehand, `grid.round` when snapped). Returns null below one
 * drawing step.
 */
export function resolveDrawnAreaRect(
  start: Point,
  current: Point,
  limit: Rect,
  rotation: GraphicalRotation,
  snapping?: DrawnAreaSnapping,
  grid: MetreGrid = METRIC_GRID,
): { rect: Rect; lengthM: number; widthM: number; guides: GuideLine[] } | null {
  const limitRight = limit.x + limit.width;
  const limitBottom = limit.y + limit.height;
  const sx = clampAxis(start.x, limit.x, limitRight);
  const sy = clampAxis(start.y, limit.y, limitBottom);
  const cx = clampAxis(current.x, limit.x, limitRight);
  const cy = clampAxis(current.y, limit.y, limitBottom);
  const rawMinX = Math.min(sx, cx);
  const rawMaxX = Math.max(sx, cx);
  const rawMinY = Math.min(sy, cy);
  const rawMaxY = Math.max(sy, cy);
  const snapX = snapping?.enabled
    ? snapDrawnEdge('x', cx, sx, rawMinY, rawMaxY, limit.x, limitRight, snapping) : null;
  const snapY = snapping?.enabled
    ? snapDrawnEdge('y', cy, sy, rawMinX, rawMaxX, limit.y, limitBottom, snapping) : null;
  const endX = snapX ? snapX.value : cx;
  const endY = snapY ? snapY.value : cy;
  const goingRight = endX >= sx;
  const goingDown = endY >= sy;
  const maxWidth = goingRight ? limitRight - sx : sx - limit.x;
  const maxHeight = goingDown ? limitBottom - sy : sy - limit.y;
  const quantize = (px: number, maxPx: number, snap: DrawEdgeSnap | null) => {
    const scale = 1 / (snap ? grid.snappedStep : grid.drawStep);
    const rawM = px / FIELD_WORLD_PX_PER_METER;
    const metres = (steps: number) => grid.trim(steps / scale);
    const maxM = metres(Math.floor((maxPx / FIELD_WORLD_PX_PER_METER + PLACEMENT_EPSILON) * scale));
    const rounded = snap?.guide.gapCm !== undefined
      ? metres(Math.floor((rawM + PLACEMENT_EPSILON) * scale))
      : metres(Math.round(rawM * scale));
    const meters = Math.min(maxM, rounded);
    return { meters, px: meters * FIELD_WORLD_PX_PER_METER };
  };
  const widthQ = quantize(Math.abs(endX - sx), maxWidth, snapX);
  const heightQ = quantize(Math.abs(endY - sy), maxHeight, snapY);
  if (widthQ.meters < grid.drawStep || heightQ.meters < grid.drawStep) return null;
  const rect: Rect = {
    x: goingRight ? sx : sx - widthQ.px,
    y: goingDown ? sy : sy - heightQ.px,
    width: widthQ.px,
    height: heightQ.px,
  };
  const guides: GuideLine[] = [];
  if (snapX) guides.push(snapX.guide);
  if (snapY) guides.push(snapY.guide);
  const horizontal = isGraphicalLengthHorizontal(rotation);
  return {
    rect,
    lengthM: horizontal ? widthQ.meters : heightQ.meters,
    widthM: horizontal ? heightQ.meters : widthQ.meters,
    guides,
  };
}

/*
 * Parcels and beds without a saved position are packed around the saved ones,
 * so a new saved area would move them. While an area is created they keep the
 * stored position shown before, and saving persists exactly that (#1635).
 */
export function unsavedFieldPositions(
  layout: ReturnType<typeof getSchematicLocationLayout>, saved: Readonly<Record<number, FieldLayoutEntry>>,
): Record<number, FieldLayoutEntry> {
  const bounds = { width: layout.contentWidth, height: layout.contentHeight };
  return Object.fromEntries(layout.fieldViewModels.filter(rect => !saved[rect.id]).map(rect => {
    const stored = rotateRect(rect, bounds, inverse(layout.rotation));
    return [rect.id, { field: rect.id, location: layout.location.id!, x: stored.x, y: stored.y }];
  }));
}

export function unsavedBedPositions(
  layout: ReturnType<typeof getGraphicalBedLayout>, rotation: GraphicalRotation, locationId: number,
  saved: Readonly<Record<number, BedLayoutEntry>>,
): Record<number, BedLayoutEntry> {
  return Object.fromEntries(layout.bedRects.filter(rect => !saved[rect.id]).map(rect => {
    const stored = rotateRectBetweenSizes(rect, layout.usableArea, layout.storedUsableArea, inverse(rotation));
    return [rect.id, { bed: rect.id, location: locationId, x: stored.x, y: stored.y }];
  }));
}

/*
 * Removing an area would repack the unsaved ones around it, so a removal from Graphic saves
 * where they are shown (#2128): every unsaved sibling in the targets' parents, the targets
 * included so Undo puts them back in place, and for parcels an unsaved boundary origin.
 */
export function removalShownPositions(
  kind: 'field' | 'bed',
  ids: readonly number[],
  location: ReturnType<typeof getSchematicLocationLayout>,
  parcels: readonly Pick<GraphicalParcel, 'layout'>[],
  saved: { fields: Readonly<Record<number, FieldLayoutEntry>>; beds: Readonly<Record<number, BedLayoutEntry>> },
): Omit<AreaRemovalGraphicLayout, 'scene_revision'> | null {
  if (kind === 'field') {
    const positions = Object.values(unsavedFieldPositions(location, saved.fields))
      .map(({ field, x, y }) => ({ id: field, x, y }));
    const boundary = location.unsavedBoundaryOrigin;
    return positions.length || boundary
      ? { inferred_positions: positions, ...(boundary && { location_boundary: boundary }) } : null;
  }
  const targets = new Set(ids);
  const positions = parcels.filter(({ layout }) => layout.bedRects.some(bed => targets.has(bed.id)))
    .flatMap(({ layout }) => Object.values(
      unsavedBedPositions(layout, location.rotation, location.location.id!, saved.beds),
    ))
    .map(({ bed, x, y }) => ({ id: bed, x, y }));
  return positions.length ? { inferred_positions: positions } : null;
}
