import { useState } from 'react';
import type { GraphicalRotation, RectSize } from './graphicalLayoutUtils';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';

/** One area of a move selection: its stored position and size, in stored layout units. */
export interface MoveSelectionItem {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Growing areas moved together in Edit graphic (#1779): beds of one parcel or
 * parcels of one location. Arrow keys move the draft by a common delta; nothing
 * is stored until Save writes every position in one request, and Cancel or
 * Escape restores them.
 */
export interface MoveSelection {
  locationId: number;
  kind: 'bed' | 'field';
  /** The parcel of the beds, or the location of the parcels. */
  parentId: number;
  /** The stored area the positions must stay inside: a parcel's inner frame, or a location's workspace or boundary. */
  bounds: { x?: number; y?: number; width: number; height: number };
  /** How the parent's stored frame is turned on the canvas; arrow keys follow what is drawn. */
  rotation: GraphicalRotation;
  /** Beds are drawn in a different parent frame from the one used for saved offsets. */
  viewSize?: RectSize;
  items: MoveSelectionItem[];
  /** The common draft delta, in stored layout units. */
  dx: number;
  dy: number;
  /** Positions set by align or distribute (#1781), per area, before the common delta. */
  arranged?: Readonly<Record<number, { x: number; y: number }>>;
  /** Undo and redo (#1780): one step per arrow key, whole drag or arrangement. */
  history: DraftHistory<MoveDraftState>;
}

/** What undo and redo restore of a move draft. */
export interface MoveDraftState {
  dx: number;
  dy: number;
  arranged?: MoveSelection['arranged'];
}

/** The areas at their arranged positions, before the common delta. */
export const effectiveItems = (selection: Pick<MoveSelection, 'items' | 'arranged'>): MoveSelectionItem[] => (
  selection.items.map(item => (selection.arranged?.[item.id] ? { ...item, ...selection.arranged[item.id] } : item)));

const draftState = (selection: MoveSelection): MoveDraftState => (
  { dx: selection.dx, dy: selection.dy, arranged: selection.arranged });

/** Whether the draft moves any area from where it is stored. */
export const draftMoved = (selection: MoveSelection): boolean => Boolean(selection.dx || selection.dy
  || Object.entries(selection.arranged ?? {}).some(([id, spot]) => {
    const item = selection.items.find(current => current.id === Number(id));
    return item && (item.x !== spot.x || item.y !== spot.y);
  }));

/** Whether the draft fits its parent with these areas, arrangement and delta. */
const draftFits = (selection: MoveSelection, state: MoveDraftState, items = selection.items) => moveFits(
  { bounds: selection.bounds, items: effectiveItems({ items, arranged: state.arranged }) }, state.dx, state.dy);

/** What a move selection is about: the location, kind, parent, bounds and rotation. */
export type MoveTarget = Omit<MoveSelection, 'items' | 'dx' | 'dy' | 'history' | 'arranged'>;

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
export function moveDeltaToStored({ bounds, rotation, viewSize }: MoveTarget, dx: number, dy: number) {
  if (!viewSize) return storedDelta(dx, dy, rotation);
  const local = storedDelta(dx / viewSize.width, dy / viewSize.height, rotation);
  return { dx: local.dx * bounds.width, dy: local.dy * bounds.height };
}

export function moveDeltaToView({ bounds, rotation, viewSize }: MoveTarget, dx: number, dy: number) {
  const inverse = ((360 - rotation) % 360) as GraphicalRotation;
  if (!viewSize) return storedDelta(dx, dy, inverse);
  const view = storedDelta(dx / bounds.width, dy / bounds.height, inverse);
  return { dx: view.dx * viewSize.width, dy: view.dy * viewSize.height };
}

/** Whether every area stays inside its parent after moving by the delta. */
export function moveFits(selection: Pick<MoveSelection, 'bounds' | 'items'>, dx: number, dy: number): boolean {
  const tolerance = 1e-6;
  const { x = 0, y = 0, width, height } = selection.bounds;
  return selection.items.every(item => item.x + dx >= x - tolerance && item.y + dy >= y - tolerance
    && item.x + dx + item.width <= x + width + tolerance
    && item.y + dy + item.height <= y + height + tolerance);
}

/** The delta closest to the wanted one that keeps every area inside its parent, per axis. */
export function clampDelta(selection: Pick<MoveSelection, 'bounds' | 'items'>, dx: number, dy: number) {
  const { x = 0, y = 0, width, height } = selection.bounds;
  const minX = Math.max(...selection.items.map(item => x - item.x));
  const maxX = Math.min(...selection.items.map(item => x + width - item.x - item.width));
  const minY = Math.max(...selection.items.map(item => y - item.y));
  const maxY = Math.min(...selection.items.map(item => y + height - item.y - item.height));
  return { dx: Math.min(maxX, Math.max(minX, dx)), dy: Math.min(maxY, Math.max(minY, dy)) };
}

export function useGraphicalMoveSelection() {
  const [selection, setSelection] = useState<MoveSelection | null>(null);

  /**
   * Adds an area or removes it again. An area of another kind or parent would make
   * the batch ambiguous, so it is not added and false is returned.
   */
  const toggle = (
    target: MoveTarget, item: MoveSelectionItem,
  ): boolean => {
    if (selection && (selection.locationId !== target.locationId || selection.kind !== target.kind
      || selection.parentId !== target.parentId)) return false;
    if (!selection) {
      setSelection({ ...target, items: [item], dx: 0, dy: 0, history: emptyDraftHistory() });
      return true;
    }
    const present = selection.items.some(current => current.id === item.id);
    const items = present ? selection.items.filter(current => current.id !== item.id) : [...selection.items, item];
    // A bed added after the draft moved must also fit inside its parent at the current delta.
    if (!present && !draftFits(selection, draftState(selection), items)) return false;
    if (!present) {
      setSelection({ ...selection, items });
      return true;
    }
    const withoutItem = (state: MoveDraftState): MoveDraftState => {
      if (!state.arranged || !Object.hasOwn(state.arranged, item.id)) return state;
      const arranged = { ...state.arranged };
      delete arranged[item.id];
      return { ...state, arranged };
    };
    const current = withoutItem(draftState(selection));
    const remainingSteps = (snapshots: readonly MoveDraftState[]): MoveDraftState[] => {
      const steps: MoveDraftState[] = [];
      let neighbor = current;
      // The end of each stack is the next step from the current state.
      for (let index = snapshots.length - 1; index >= 0; index--) {
        const step = withoutItem(snapshots[index]);
        const same = step.dx === neighbor.dx && step.dy === neighbor.dy && items.every(area => {
          const left = step.arranged?.[area.id] ?? area;
          const right = neighbor.arranged?.[area.id] ?? area;
          return left.x === right.x && left.y === right.y;
        });
        if (same) continue;
        steps.push(step);
        neighbor = step;
      }
      return steps.reverse();
    };
    setSelection(items.length ? {
      ...selection,
      ...current,
      items,
      history: { past: remainingSteps(selection.history.past), future: remainingSteps(selection.history.future) },
    } : null);
    return true;
  };

  /**
   * Selects several areas at once, as a selection box does. Added to a selection of the same kind
   * and parent, they must fit at its current delta; otherwise they replace an unmoved selection.
   * A moved draft is never replaced, and false is returned.
   */
  const select = (
    target: MoveTarget, items: MoveSelectionItem[], additive = true,
  ): boolean => {
    if (!items.length) return false;
    const compatible = selection && selection.locationId === target.locationId && selection.kind === target.kind
      && selection.parentId === target.parentId;
    if (compatible && (additive || draftMoved(selection))) {
      const added = items.filter(item => !selection.items.some(current => current.id === item.id));
      const merged = [...selection.items, ...added];
      if (!draftFits(selection, draftState(selection), merged)) return false;
      setSelection({ ...selection, items: merged });
      return true;
    }
    if (selection && draftMoved(selection)) return false;
    setSelection({ ...target, items, dx: 0, dy: 0, history: emptyDraftHistory() });
    return true;
  };

  /** Moves the draft by a stored delta; a step that would leave the parent is refused as a whole. */
  const nudge = (dx: number, dy: number): boolean => {
    if (!selection) return false;
    const next = { ...draftState(selection), dx: selection.dx + dx, dy: selection.dy + dy };
    if (!draftFits(selection, next)) return false;
    setSelection({ ...selection, ...next, history: recordDraftStep(selection.history, draftState(selection)) });
    return true;
  };

  /**
   * Moves single areas by stored offsets, as align and distribute do (#1781): one step, refused as a
   * whole when an area would leave the parent.
   */
  const arrange = (moves: ReadonlyMap<number, { dx: number; dy: number }>): boolean => {
    if (!selection) return false;
    const arranged = { ...selection.arranged };
    for (const item of effectiveItems(selection)) {
      const move = moves.get(item.id);
      if (move) arranged[item.id] = { x: item.x + move.dx, y: item.y + move.dy };
    }
    const next = { ...draftState(selection), arranged };
    if (!draftFits(selection, next)) return false;
    // An arrangement that changes nothing (already aligned) adds no undo step.
    const unchanged = effectiveItems(selection).every(item => {
      const spot = arranged[item.id];
      return !spot || (spot.x === item.x && spot.y === item.y);
    });
    if (unchanged) return true;
    setSelection({ ...selection, arranged, history: recordDraftStep(selection.history, draftState(selection)) });
    return true;
  };

  /** Places the draft at a stored delta, held inside the parent, as a drag does. */
  const moveTo = (dx: number, dy: number) => {
    if (!selection) return null;
    const delta = clampDelta({ bounds: selection.bounds, items: effectiveItems(selection) }, dx, dy);
    setSelection({ ...selection, ...delta });
    return delta;
  };

  /** Ends a drag that started at `start`: the whole drag is one step, a drag that did not move none. */
  const finishDrag = (start: { dx: number; dy: number }) => setSelection(current => (
    current && (current.dx !== start.dx || current.dy !== start.dy)
      ? { ...current, history: recordDraftStep(current.history, { ...start, arranged: current.arranged }) } : current));

  /** Undoes or redoes one step of the delta, if the areas still fit there. */
  const step = (direction: 'undo' | 'redo'): boolean => {
    if (!selection) return false;
    const current = draftState(selection);
    const result = direction === 'undo' ? undoDraftStep(selection.history, current) : redoDraftStep(selection.history, current);
    if (!result || !draftFits(selection, result.value)) return false;
    setSelection({ ...selection, dx: result.value.dx, dy: result.value.dy, arranged: result.value.arranged, history: result.history });
    return true;
  };

  const clear = () => setSelection(null);
  const moved = Boolean(selection && draftMoved(selection));

  const canUndo = Boolean(selection?.history.past.length);
  const canRedo = Boolean(selection?.history.future.length);

  return {
    selection, moved, toggle, select, nudge, arrange, moveTo, finishDrag, clear,
    undo: () => step('undo'), redo: () => step('redo'), canUndo, canRedo,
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
