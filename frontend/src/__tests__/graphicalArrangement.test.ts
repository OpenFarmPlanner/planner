import { describe, expect, it } from 'vitest';
import { alignRects, distributeRects, distributionGap } from '../pages/graphicalArrangement';

const rects = [
  { id: 1, x: 0, y: 0, width: 10, height: 4 },
  { id: 2, x: 30, y: 6, width: 20, height: 2 },
  { id: 3, x: 15, y: 3, width: 5, height: 6 },
];

describe('graphical arrangement', () => {
  it('aligns edges and centre lines to the selection bounds', () => {
    expect(alignRects(rects, 'left').get(2)).toEqual({ dx: -30, dy: 0 });
    expect(alignRects(rects, 'right').get(1)).toEqual({ dx: 40, dy: 0 });
    expect(alignRects(rects, 'top').get(2)).toEqual({ dx: 0, dy: -6 });
    expect(alignRects(rects, 'bottom').get(1)).toEqual({ dx: 0, dy: 5 });
    expect(alignRects(rects, 'centerX').get(3)).toEqual({ dx: 25 - 17.5, dy: 0 });
  });

  it('spreads unequal sizes with equal gaps and keeps the outer extent', () => {
    expect(distributionGap(rects, 'x')).toBeCloseTo((50 - 35) / 2);
    const moves = distributeRects(rects, 'x');
    const placed = rects.map(rect => ({ ...rect, x: rect.x + moves.get(rect.id)!.dx }))
      .sort((a, b) => a.x - b.x);
    expect(placed[0].x).toBe(0);
    expect(placed[2].x + placed[2].width).toBe(50);
    expect(placed[1].x - (placed[0].x + placed[0].width)).toBeCloseTo(7.5);
    expect(placed[2].x - (placed[1].x + placed[1].width)).toBeCloseTo(7.5);
    expect([...moves.values()].every(move => move.dy === 0)).toBe(true);
  });
});
