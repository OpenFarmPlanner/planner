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

/** Siblings sharing a coordinate frame within a Graphic selection. */
export interface MoveSelectionGroup<Kind extends MoveKind = AreaMoveKind> {
  locationId: number;
  kind: Kind;
  /** The location of parcels, the parcel of beds, or the bed of crop layouts. */
  parentId: number;
  parentType?: 'bed' | 'field' | 'location';
  /** The stored area the positions must stay inside: a parcel's inner frame, or a location's workspace or boundary. */
  bounds: { x?: number; y?: number; width: number; height: number };
  /** How the parent's stored frame is turned on the canvas; arrow keys follow what is drawn. */
  rotation: GraphicalRotation;
  /** Beds are drawn in a different parent frame from the one used for saved offsets. */
  viewSize?: RectSize;
  items: MoveSelectionItem[];
}

export interface MoveSelection<Kind extends MoveKind = AreaMoveKind> extends MoveSelectionGroup<Kind> {
  /** Other selected parents and kinds. The first group supplies the gesture frame. */
  peers?: MoveSelectionGroup<Kind>[];
  group: boolean;
  /** The common draft delta, in stored layout units. */
  dx: number;
  dy: number;
}

const moved = ({ dx, dy }: Pick<MoveSelection, 'dx' | 'dy'>): boolean => Boolean(dx || dy);

/** What a move selection is about: the location, kind, parent, bounds and rotation. */
export type MoveTarget<Kind extends MoveKind = AreaMoveKind> = Omit<MoveSelectionGroup<Kind>, 'items'>;

export function selectionGroups<Kind extends MoveKind>(selection: MoveSelection<Kind> | null): MoveSelectionGroup<Kind>[] {
  if (!selection) return [];
  const { locationId, kind, parentId, parentType, bounds, rotation, viewSize, items, peers } = selection;
  return [{ locationId, kind, parentId, parentType, bounds, rotation, viewSize, items }, ...(peers ?? [])];
}

const sameGroup = (a: MoveTarget<MoveKind>, b: MoveTarget<MoveKind>) =>
  a.locationId === b.locationId && a.kind === b.kind && a.parentId === b.parentId && a.parentType === b.parentType;

export function groupMoveTargets<Kind extends MoveKind>(
  entries: readonly { target: MoveTarget<Kind>; item: MoveSelectionItem }[],
): MoveSelectionGroup<Kind>[] {
  const grouped = new Map<string, MoveSelectionGroup<Kind>>();
  for (const { target, item } of entries) {
    const key = `${target.locationId}:${target.kind}:${target.parentType ?? ''}:${target.parentId}`;
    const group = grouped.get(key);
    if (group) group.items.push(item);
    else grouped.set(key, { ...target, items: [item] });
  }
  return [...grouped.values()];
}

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

  const replaceGroups = (groups: readonly MoveSelectionGroup<Kind>[]) => {
    const [first, ...peers] = groups;
    setSelection(first ? { ...first, peers, group: true, dx: 0, dy: 0 } : null);
  };

  /** Add or remove one object. Movement constraints apply only during a gesture. */
  const toggle = (
    target: MoveTarget<Kind>, item: MoveSelectionItem,
  ): boolean => {
    if (selection && (selection.locationId !== target.locationId || moved(selection))) return false;
    const groups = selectionGroups(selection);
    const index = groups.findIndex(group => sameGroup(group, target));
    if (index < 0) groups.push({ ...target, items: [item] });
    else {
      const current = groups[index].items;
      const items = current.some(member => member.id === item.id)
        ? current.filter(member => member.id !== item.id) : [...current, item];
      if (items.length) groups[index] = { ...target, items };
      else groups.splice(index, 1);
    }
    replaceGroups(groups);
    return true;
  };

  const selectGroups = (incoming: readonly MoveSelectionGroup<Kind>[], additive = true): boolean => {
    if (selection && moved(selection)) return false;
    const groups = additive && selection?.locationId === incoming[0]?.locationId
      ? selectionGroups(selection) : [];
    for (const group of incoming) {
      const index = groups.findIndex(current => sameGroup(current, group));
      if (index < 0) groups.push(group);
      else groups[index] = {
        ...group,
        items: [...new Map([...groups[index].items, ...group.items].map(item => [item.id, item])).values()],
      };
    }
    replaceGroups(groups);
    return true;
  };

  return {
    selection, moved: Boolean(selection && moved(selection)), toggle, selectGroups,
    select: (target: MoveTarget<Kind>, items: MoveSelectionItem[], additive = true) => (
      items.length > 0 && selectGroups([{ ...target, items }], additive)
    ),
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

/** Select every fully contained footprint. Normalize ancestors at action time. */
export function pickBoxedAreas(box: BoxableArea['rect'], areas: readonly BoxableArea[]): BoxableArea[] {
  const tolerance = 1e-6;
  return areas.filter(({ rect }) => rect.x >= box.x - tolerance && rect.y >= box.y - tolerance
    && rect.x + rect.width <= box.x + box.width + tolerance && rect.y + rect.height <= box.y + box.height + tolerance);
}
