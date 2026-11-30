import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { rotateRect, type GraphicalRotation } from '../pages/graphicalLayoutUtils';
import { clampDelta, moveFits, storedDelta, useGraphicalMoveSelection } from '../pages/useGraphicalMoveSelection';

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
