/**
 * Align and distribute for several selected areas (#1781), in the drawn (visual) frame, so
 * "left" is left on the screen whatever the camera rotation. Each function returns the visual
 * move per area; sizes never change and the outer extent of a distribution stays put.
 */
export interface ArrangeRect {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AlignEdge = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';
export type DistributeAxis = 'x' | 'y';

export type ArrangeMoves = Map<number, { dx: number; dy: number }>;

/** Aligns every rectangle to the selection bounds' edge or centre line on one axis. */
export function alignRects(rects: readonly ArrangeRect[], edge: AlignEdge): ArrangeMoves {
  const left = Math.min(...rects.map(rect => rect.x));
  const right = Math.max(...rects.map(rect => rect.x + rect.width));
  const top = Math.min(...rects.map(rect => rect.y));
  const bottom = Math.max(...rects.map(rect => rect.y + rect.height));
  return new Map(rects.map(rect => {
    switch (edge) {
      case 'left': return [rect.id, { dx: left - rect.x, dy: 0 }];
      case 'right': return [rect.id, { dx: right - rect.x - rect.width, dy: 0 }];
      case 'centerX': return [rect.id, { dx: (left + right) / 2 - rect.x - rect.width / 2, dy: 0 }];
      case 'top': return [rect.id, { dx: 0, dy: top - rect.y }];
      case 'bottom': return [rect.id, { dx: 0, dy: bottom - rect.y - rect.height }];
      default: return [rect.id, { dx: 0, dy: (top + bottom) / 2 - rect.y - rect.height / 2 }];
    }
  }));
}

/** The equal edge-to-edge gap a distribution along the axis produces, keeping the outer extent. */
export function distributionGap(rects: readonly ArrangeRect[], axis: DistributeAxis): number {
  const start = Math.min(...rects.map(rect => (axis === 'x' ? rect.x : rect.y)));
  const end = Math.max(...rects.map(rect => (axis === 'x' ? rect.x + rect.width : rect.y + rect.height)));
  const sizes = rects.reduce((sum, rect) => sum + (axis === 'x' ? rect.width : rect.height), 0);
  return (end - start - sizes) / (rects.length - 1);
}

/**
 * Equal edge-to-edge gaps along the axis, in the current order; the first and last area stay
 * where they are. The gap can be negative when the areas are longer than their extent.
 */
export function distributeRects(rects: readonly ArrangeRect[], axis: DistributeAxis): ArrangeMoves {
  const position = (rect: ArrangeRect) => (axis === 'x' ? rect.x : rect.y);
  const size = (rect: ArrangeRect) => (axis === 'x' ? rect.width : rect.height);
  const ordered = [...rects].sort((a, b) => position(a) - position(b) || a.id - b.id);
  const gap = distributionGap(rects, axis);
  const moves: ArrangeMoves = new Map();
  let next = position(ordered[0]);
  for (const rect of ordered) {
    const delta = next - position(rect);
    moves.set(rect.id, axis === 'x' ? { dx: delta, dy: 0 } : { dx: 0, dy: delta });
    next += size(rect) + gap;
  }
  return moves;
}
