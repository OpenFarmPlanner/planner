import { useState } from 'react';
import type { GraphicalRotation, RectSize } from './graphicalLayoutUtils';

/** The stored position and size of an item in a move selection. */
export interface MoveSelectionItem {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

type AreaMoveKind = 'bed' | 'field';
export type MoveKind = AreaMoveKind | 'layout';

/** Siblings selected for translation by one common stored delta. */
export interface MoveSelection<Kind extends MoveKind = AreaMoveKind> {
  locationId: number;
  kind: Kind;
  /** The location of parcels, the parcel of beds, or the bed of crop layouts. */
  parentId: number;
  /** The stored area the positions must stay inside: a parcel's inner frame, or a location's workspace or boundary. */
  bounds: { x?: number; y?: number; width: number; height: number };
  /** How the parent's stored frame is turned on the canvas; arrow keys follow what is drawn. */
  rotation: GraphicalRotation;
  /** Beds are drawn in a different parent frame from the one used for saved offsets. */
  viewSize?: RectSize;
  items: MoveSelectionItem[];
  group: boolean;
  /** The common draft delta, in stored layout units. */
  dx: number;
  dy: number;
}

const moved = ({ dx, dy }: Pick<MoveSelection, 'dx' | 'dy'>): boolean => Boolean(dx || dy);

/** What a move selection is about: the location, kind, parent, bounds and rotation. */
export type MoveTarget<Kind extends MoveKind = AreaMoveKind> = Omit<MoveSelection<Kind>, 'items' | 'dx' | 'dy' | 'group'>;

/** A visual nudge in the stored frame of a canvas turned by `rotation`. */
export function storedDelta(dx: number, dy: number, rotation: GraphicalRotation): { dx: number; dy: number } {
  switch (rotation) {
    case 90: return { dx: dy, dy: -dx };
    case 180: return { dx: -dx, dy: -dy };
    case 270: return { dx: -dy, dy: dx };
    default: return { dx, dy };
  }
}

/** Projects a canvas displacement through the same scaling and rotation as a single bed drop. */
export function moveDeltaToStored({ bounds, rotation, viewSize }: MoveTarget<MoveKind>, dx: number, dy: number) {
  if (!viewSize) return storedDelta(dx, dy, rotation);
  const local = storedDelta(dx / viewSize.width, dy / viewSize.height, rotation);
  return { dx: local.dx * bounds.width, dy: local.dy * bounds.height };
}

export function moveDeltaToView({ bounds, rotation, viewSize }: MoveTarget<MoveKind>, dx: number, dy: number) {
  const inverse = ((360 - rotation) % 360) as GraphicalRotation;
  if (!viewSize) return storedDelta(dx, dy, inverse);
  const view = storedDelta(dx / bounds.width, dy / bounds.height, inverse);
  return { dx: view.dx * viewSize.width, dy: view.dy * viewSize.height };
}

function deltaRange(selection: Pick<MoveSelection, 'bounds' | 'items'>, axis: 'x' | 'y') {
  const extent = axis === 'x' ? 'width' : 'height';
  const origin = selection.bounds[axis] ?? 0;
  const ranges = selection.items.map(item => {
    const near = origin - item[axis];
    const far = near + selection.bounds[extent] - item[extent];
    // Legacy oversized areas may slide while still covering the parent on this axis.
    return { min: Math.min(near, far), max: Math.max(near, far) };
  });
  return { min: Math.max(...ranges.map(range => range.min)), max: Math.min(...ranges.map(range => range.max)) };
}

/** Whether every area stays within the allowed parent interval on each axis. */
export function moveFits(selection: Pick<MoveSelection, 'bounds' | 'items'>, dx: number, dy: number): boolean {
  const tolerance = 1e-6;
  const x = deltaRange(selection, 'x');
  const y = deltaRange(selection, 'y');
  return dx >= x.min - tolerance && dx <= x.max + tolerance && dy >= y.min - tolerance && dy <= y.max + tolerance;
}

/** The nearest common delta that keeps every area in its allowed parent interval. */
export function clampDelta(selection: Pick<MoveSelection, 'bounds' | 'items'>, dx: number, dy: number) {
  const clamp = (amount: number, { min, max }: ReturnType<typeof deltaRange>) =>
    min <= max ? Math.min(max, Math.max(min, amount)) : 0;
  return { dx: clamp(dx, deltaRange(selection, 'x')), dy: clamp(dy, deltaRange(selection, 'y')) };
}

export function useGraphicalMoveSelection<Kind extends MoveKind = AreaMoveKind>() {
  const [selection, setSelection] = useState<MoveSelection<Kind> | null>(null);

  /**
   * Adds an area or removes it again. An area of another kind or parent would make
   * the batch ambiguous, so it is not added and false is returned.
   */
  const toggle = (
    target: MoveTarget<Kind>, item: MoveSelectionItem,
  ): boolean => {
    if (selection && (selection.locationId !== target.locationId || selection.kind !== target.kind
      || selection.parentId !== target.parentId)) return false;
    if (!selection) {
      setSelection({ ...target, items: [item], group: true, dx: 0, dy: 0 });
      return true;
    }
    const present = selection.items.some(current => current.id === item.id);
    const items = present ? selection.items.filter(current => current.id !== item.id) : [...selection.items, item];
    // A bed added after the draft moved must also fit inside its parent at the current delta.
    if (!present && !moveFits({ bounds: selection.bounds, items }, selection.dx, selection.dy)) return false;
    setSelection(items.length ? { ...selection, items, group: true } : null);
    return true;
  };

  /**
   * Selects several areas at once, as a selection box does. Added to a selection of the same kind
   * and parent, they must fit at its current delta; otherwise they replace an unmoved selection.
   * A moved draft is never replaced, and false is returned.
   */
  const select = (
    target: MoveTarget<Kind>, items: MoveSelectionItem[], additive = true,
  ): boolean => {
    if (!items.length) return false;
    const compatible = selection && selection.locationId === target.locationId && selection.kind === target.kind
      && selection.parentId === target.parentId;
    if (compatible && (additive || moved(selection))) {
      const added = items.filter(item => !selection.items.some(current => current.id === item.id));
      const merged = [...selection.items, ...added];
      if (!moveFits({ bounds: selection.bounds, items: merged }, selection.dx, selection.dy)) return false;
      setSelection({ ...selection, items: merged, group: true });
      return true;
    }
    if (selection && moved(selection)) return false;
    setSelection({ ...target, items, group: true, dx: 0, dy: 0 });
    return true;
  };

  return {
    selection, moved: Boolean(selection && moved(selection)), toggle, select,
    show: setSelection, clear: () => setSelection(null),
  };
}

/** A growing area that a selection box may pick, with its drawn rectangle. */
export interface BoxableArea {
  kind: MoveSelection['kind'];
  id: number;
  /** The parcel of a bed, or the location of a parcel. */
  parentId: number;
  rect: { x: number; y: number; width: number; height: number };
}

export type BoxedAreas =
  | { kind: MoveSelection['kind']; parentId: number; ids: number[] }
  | { kind: 'bed'; mixedParents: true };

/**
 * The areas a selection box picks (#1779): only fully contained footprints. Whole parcels win
 * over their beds, since moving a parcel moves its beds; beds of several parcels cannot be
 * moved as one batch and are refused instead of being split silently.
 */
export function pickBoxedAreas(box: BoxableArea['rect'], areas: readonly BoxableArea[]): BoxedAreas | null {
  const tolerance = 1e-6;
  const inside = areas.filter(({ rect }) => rect.x >= box.x - tolerance && rect.y >= box.y - tolerance
    && rect.x + rect.width <= box.x + box.width + tolerance && rect.y + rect.height <= box.y + box.height + tolerance);
  const fields = inside.filter(area => area.kind === 'field');
  const picked = fields.length ? fields : inside.filter(area => area.kind === 'bed');
  if (!picked.length) return null;
  const parents = new Set(picked.map(area => area.parentId));
  if (parents.size > 1) return picked[0].kind === 'bed' ? { kind: 'bed', mixedParents: true } : null;
  return { kind: picked[0].kind, parentId: picked[0].parentId, ids: picked.map(area => area.id) };
}
