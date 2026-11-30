import { useState } from 'react';
import type { GraphicalRotation } from './graphicalLayoutUtils';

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
  items: MoveSelectionItem[];
  /** The common draft delta, in stored layout units. */
  dx: number;
  dy: number;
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
    target: Omit<MoveSelection, 'items' | 'dx' | 'dy'>, item: MoveSelectionItem,
  ): boolean => {
    if (selection && (selection.locationId !== target.locationId || selection.kind !== target.kind
      || selection.parentId !== target.parentId)) return false;
    if (!selection) {
      setSelection({ ...target, items: [item], dx: 0, dy: 0 });
      return true;
    }
    const present = selection.items.some(current => current.id === item.id);
    const items = present ? selection.items.filter(current => current.id !== item.id) : [...selection.items, item];
    // A bed added after the draft moved must also fit inside its parent at the current delta.
    if (!present && !moveFits({ bounds: selection.bounds, items }, selection.dx, selection.dy)) return false;
    setSelection(items.length ? { ...selection, items } : null);
    return true;
  };

  /** Moves the draft by a stored delta; a step that would leave the parent is refused as a whole. */
  const nudge = (dx: number, dy: number): boolean => {
    if (!selection || !moveFits(selection, selection.dx + dx, selection.dy + dy)) return false;
    setSelection({ ...selection, dx: selection.dx + dx, dy: selection.dy + dy });
    return true;
  };

  /** Places the draft at a stored delta, held inside the parent, as a drag does. */
  const moveTo = (dx: number, dy: number) => {
    if (!selection) return null;
    const delta = clampDelta(selection, dx, dy);
    setSelection({ ...selection, ...delta });
    return delta;
  };

  const clear = () => setSelection(null);
  const moved = Boolean(selection && (selection.dx || selection.dy));

  return { selection, moved, toggle, nudge, moveTo, clear };
}
