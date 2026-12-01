import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { rotateRect, rotateRectBetweenSizes, type GraphicalRotation } from '../pages/graphicalLayoutUtils';
import {
  clampDelta, moveDeltaToStored, moveDeltaToView, moveFits, pickBoxedAreas, storedDelta, useGraphicalMoveSelection,
} from '../pages/useGraphicalMoveSelection';

describe('storedDelta', () => {
  it.each([0, 90, 180, 270] as GraphicalRotation[])('moves the drawn rectangle in the pressed direction at %i°', rotation => {
    const parent = { width: 100, height: 60 };
    const stored = { x: 20, y: 10, width: 8, height: 4 };
    const drawn = rotateRect(stored, parent, rotation);
    const delta = storedDelta(3, -2, rotation);
    const moved = rotateRect({ ...stored, x: stored.x + delta.dx, y: stored.y + delta.dy }, parent, rotation);
    expect({ dx: moved.x - drawn.x, dy: moved.y - drawn.y }).toEqual({ dx: 3, dy: -2 });
  });
});

describe('bed displacement', () => {
  it.each([0, 90, 180, 270] as GraphicalRotation[])('round trips through unequal parent frames at %i°', rotation => {
    const bounds = { width: 160, height: 316 };
    const upright = { width: 180, height: 360 };
    const viewSize = rotateRect({ ...upright, x: 0, y: 0 }, upright, rotation);
    const target = { locationId: 1, kind: 'bed' as const, parentId: 2, bounds, viewSize, rotation };
    const stored = { x: 20, y: 30, width: 10, height: 40 };
    const drawn = rotateRectBetweenSizes(stored, bounds, viewSize, rotation);
    const delta = moveDeltaToStored(target, 18, -36);
    const moved = rotateRectBetweenSizes({
      ...stored, x: stored.x + delta.dx, y: stored.y + delta.dy,
    }, bounds, viewSize, rotation);
    expect(moved.x - drawn.x).toBeCloseTo(18);
    expect(moved.y - drawn.y).toBeCloseTo(-36);
    const restored = moveDeltaToView(target, delta.dx, delta.dy);
    expect(restored.dx).toBeCloseTo(18);
    expect(restored.dy).toBeCloseTo(-36);
  });
});

describe('moveFits', () => {
  const selection = {
    bounds: { width: 100, height: 50 },
    items: [{ id: 1, x: 10, y: 10, width: 20, height: 5 }, { id: 2, x: 70, y: 40, width: 20, height: 5 }],
  };

  it('keeps every area inside its parent', () => {
    expect(moveFits(selection, 10, 5)).toBe(true);
    expect(moveFits(selection, 10.01, 0)).toBe(false);
    expect(moveFits(selection, -10.01, 0)).toBe(false);
    expect(moveFits(selection, 0, 5.01)).toBe(false);
  });
});

describe('useGraphicalMoveSelection toggle', () => {
  it('refuses an added area that would leave its parent at the current delta', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    const target = { locationId: 1, kind: 'bed' as const, parentId: 2, bounds: { width: 100, height: 50 }, rotation: 0 as GraphicalRotation };
    act(() => { result.current.toggle(target, { id: 1, x: 10, y: 10, width: 20, height: 5 }); });
    act(() => { result.current.nudge(10, 0); });
    let added = true;
    act(() => { added = result.current.toggle(target, { id: 2, x: 75, y: 10, width: 20, height: 5 }); });
    expect(added).toBe(false);
    expect(result.current.selection?.items).toHaveLength(1);
  });
});

describe('clampDelta', () => {
  it('stops a drag at the parent edge per axis instead of refusing it', () => {
    const selection = {
      bounds: { width: 100, height: 50 },
      items: [{ id: 1, x: 10, y: 10, width: 20, height: 5 }, { id: 2, x: 70, y: 40, width: 20, height: 5 }],
    };
    expect(clampDelta(selection, 30, -30)).toEqual({ dx: 10, dy: -10 });
    expect(clampDelta(selection, -30, 3)).toEqual({ dx: -10, dy: 3 });
  });

  it('keeps parcels inside a location boundary that does not start at the origin', () => {
    const selection = {
      bounds: { x: 20, y: 10, width: 100, height: 50 },
      items: [{ id: 1, x: 30, y: 20, width: 20, height: 10 }],
    };
    expect(clampDelta(selection, -30, -30)).toEqual({ dx: -10, dy: -10 });
    expect(clampDelta(selection, 100, 100)).toEqual({ dx: 70, dy: 30 });
    expect(moveFits(selection, -10, -10)).toBe(true);
    expect(moveFits(selection, -10.01, 0)).toBe(false);
  });
});

describe('pickBoxedAreas', () => {
  const bed = (id: number, parentId: number, x: number, y: number) => ({
    kind: 'bed' as const, id, parentId, rect: { x, y, width: 10, height: 5 },
  });
  const parcel = (id: number, x: number, y: number) => ({
    kind: 'field' as const, id, parentId: 1, rect: { x, y, width: 50, height: 40 },
  });
  const areas = [parcel(10, 0, 0), bed(101, 10, 5, 5), bed(102, 10, 30, 5), parcel(20, 100, 0), bed(201, 20, 105, 5)];

  it('picks only fully contained beds of one parcel', () => {
    expect(pickBoxedAreas({ x: 0, y: 0, width: 41, height: 11 }, areas)).toEqual({ kind: 'bed', parentId: 10, ids: [101, 102] });
    expect(pickBoxedAreas({ x: 0, y: 0, width: 39, height: 11 }, areas)).toEqual({ kind: 'bed', parentId: 10, ids: [101] });
  });

  it('prefers whole parcels over their beds', () => {
    expect(pickBoxedAreas({ x: -1, y: -1, width: 52, height: 42 }, areas)).toEqual({ kind: 'field', parentId: 1, ids: [10] });
  });

  it('refuses beds of several parcels and picks nothing from an empty box', () => {
    expect(pickBoxedAreas({ x: 0, y: 0, width: 120, height: 11 }, areas)).toEqual({ kind: 'bed', mixedParents: true });
    expect(pickBoxedAreas({ x: 60, y: 60, width: 5, height: 5 }, areas)).toBeNull();
  });
});

describe('select', () => {
  const target = { locationId: 1, kind: 'bed' as const, parentId: 10, bounds: { width: 100, height: 50 }, rotation: 0 as const };
  const item = (id: number, x: number) => ({ id, x, y: 0, width: 10, height: 5 });

  it('adds boxed areas to a compatible selection and keeps a moved draft from being replaced', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    act(() => { result.current.select(target, [item(1, 0)]); });
    act(() => { result.current.select(target, [item(1, 0), item(2, 20)]); });
    expect(result.current.selection?.items.map(current => current.id)).toEqual([1, 2]);
    act(() => { result.current.nudge(5, 0); });
    let replaced = true;
    act(() => { replaced = result.current.select({ ...target, parentId: 11 }, [item(3, 0)]); });
    expect(replaced).toBe(false);
    expect(result.current.selection?.parentId).toBe(10);
  });
});

describe('move draft history', () => {
  const target = { locationId: 1, kind: 'bed' as const, parentId: 10, bounds: { width: 100, height: 50 }, rotation: 0 as const };
  const item = { id: 1, x: 10, y: 10, width: 10, height: 5 };

  it('undoes and redoes nudges one step at a time, and a new step clears redo', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    act(() => { result.current.select(target, [item]); });
    act(() => { result.current.nudge(2, 0); });
    act(() => { result.current.nudge(2, 0); });
    act(() => { result.current.undo(); });
    expect(result.current.selection?.dx).toBe(2);
    expect(result.current.canRedo).toBe(true);
    act(() => { result.current.redo(); });
    expect(result.current.selection?.dx).toBe(4);
    act(() => { result.current.undo(); });
    act(() => { result.current.nudge(0, 3); });
    expect(result.current.canRedo).toBe(false);
    expect(result.current.selection).toMatchObject({ dx: 2, dy: 3 });
  });

  it('records a whole drag as one step and a drag that did not move as none', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    act(() => { result.current.select(target, [item]); });
    act(() => { result.current.moveTo(5, 0); });
    act(() => { result.current.moveTo(9, 4); });
    act(() => { result.current.finishDrag({ dx: 0, dy: 0 }); });
    act(() => { result.current.finishDrag({ dx: 9, dy: 4 }); });
    expect(result.current.selection?.history.past).toEqual([{ dx: 0, dy: 0 }]);
    act(() => { result.current.undo(); });
    expect(result.current.selection).toMatchObject({ dx: 0, dy: 0 });
    expect(result.current.canUndo).toBe(false);
  });
});

describe('arranged move drafts (#1781)', () => {
  const target = { locationId: 1, kind: 'bed' as const, parentId: 10, bounds: { width: 100, height: 50 }, rotation: 0 as const };
  const items = [{ id: 1, x: 10, y: 5, width: 10, height: 5 }, { id: 2, x: 40, y: 20, width: 20, height: 5 }];

  it('moves single areas as one undoable step and refuses one that would leave the parent', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    act(() => { result.current.select(target, items); });
    act(() => { result.current.arrange(new Map([[2, { dx: -30, dy: 0 }]])); });
    expect(result.current.moved).toBe(true);
    expect(result.current.selection?.arranged?.[2]).toEqual({ x: 10, y: 20 });
    let refused = true;
    act(() => { refused = !result.current.arrange(new Map([[1, { dx: 0, dy: 60 }]])); });
    expect(refused).toBe(true);
    act(() => { result.current.undo(); });
    expect(result.current.moved).toBe(false);
    act(() => { result.current.redo(); });
    expect(result.current.selection?.arranged?.[2]).toEqual({ x: 10, y: 20 });
  });

  it('records no undo step when the arrangement changes nothing', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    act(() => { result.current.select(target, items); });
    act(() => { result.current.arrange(new Map([[1, { dx: 0, dy: 0 }], [2, { dx: 0, dy: 0 }]])); });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.moved).toBe(false);
  });

  it('keeps arrangement history for remaining areas when an area is deselected', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    const [first, second] = items;
    act(() => { result.current.select(target, items); });
    for (let step = 0; step < 3; step++) {
      act(() => { result.current.arrange(new Map([[first.id, { dx: 2, dy: 0 }], [second.id, { dx: -10, dy: 0 }]])); });
    }
    act(() => { result.current.undo(); });
    act(() => { result.current.toggle(target, second); });
    act(() => { result.current.undo(); });
    expect(result.current.selection?.arranged?.[first.id]?.x).toBe(first.x + 2);
    expect(result.current.selection?.arranged?.[second.id]).toBeUndefined();
    act(() => { result.current.redo(); });
    act(() => { result.current.redo(); });
    act(() => { result.current.toggle(target, second); });
    expect(result.current.selection?.items).toEqual(items);
    expect(result.current.selection?.arranged?.[first.id]?.x).toBe(first.x + 6);
    expect(result.current.selection?.arranged?.[second.id]).toBeUndefined();
  });

  it('drops empty undo and redo steps when only the deselected area moved', () => {
    const { result } = renderHook(() => useGraphicalMoveSelection());
    const second = items[1];
    act(() => { result.current.select(target, items); });
    act(() => { result.current.arrange(new Map([[second.id, { dx: -10, dy: 0 }]])); });
    act(() => { result.current.arrange(new Map([[second.id, { dx: -10, dy: 0 }]])); });
    act(() => { result.current.undo(); });
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(true);
    act(() => { result.current.toggle(target, second); });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);
    expect(result.current.moved).toBe(false);
  });
});
