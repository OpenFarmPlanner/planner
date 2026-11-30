import { describe, expect, it } from 'vitest';
import { rotateRect, type GraphicalRotation } from '../pages/graphicalLayoutUtils';
import { moveFits, storedDelta } from '../pages/useGraphicalMoveSelection';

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
