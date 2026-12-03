import { describe, expect, it } from 'vitest';
import { dragCrop, FULL_IMAGE } from '../components/data-grid/imageCropGeometry';

const bounds = { width: 200, height: 100 };
const inside = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };

describe('image crop geometry', () => {
  it('resizes by the drag distance from an off-center handle grab and anchors the opposite corner', () => {
    const rect = dragCrop(FULL_IMAGE, 'nw', { x: 0.1, y: 0.2 }, { x: 0.25, y: 0.5 }, bounds);
    expect(rect).toEqual({ x: 0.25, y: 0.5, width: 0.75, height: 0.5 });
    expect(dragCrop(inside, 'w', inside, { x: 2, y: 2 }, bounds)).toEqual({ ...inside, x: 0.63, width: 0.12 });
  });

  it('anchors a new selection when the captured pointer travels past either image edge', () => {
    expect(dragCrop(inside, 'draw', { x: 0.75, y: 0.25 }, { x: 0.75, y: -1 }, bounds))
      .toEqual({ x: 0.75, y: 0, width: 0.25, height: 0.25 });
  });

  it('keeps moved and drawn selections within the image even next to its lower right corner', () => {
    expect(dragCrop(inside, 'move', inside, { x: 1, y: -1 }, bounds)).toEqual({ ...inside, x: 0.5, y: 0 });
    expect(dragCrop(inside, 'draw', { x: 0.99, y: 0.99 }, { x: 0.01, y: 0.01 }, bounds))
      .toEqual({ x: 0.88, y: 0.76, width: 0.12, height: 0.24 });
    expect(dragCrop(FULL_IMAGE, 'ne', inside, { x: -1, y: 1 }, { width: 10, height: 9 })).toEqual(FULL_IMAGE);
  });
});
