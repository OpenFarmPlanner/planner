import { describe, expect, it } from 'vitest';
import { raiseSelected } from '../pages/graphicalDrawOrder';

describe('raiseSelected', () => {
  const items = [1, 2, 3, 4, 5];

  it('keeps the input when nothing or everything is raised', () => {
    expect(raiseSelected(items, () => false)).toBe(items);
    expect(raiseSelected(items, () => true)).toBe(items);
  });

  it('draws raised items last and keeps the order within both groups', () => {
    expect(raiseSelected(items, item => item === 2 || item === 4)).toEqual([1, 3, 5, 2, 4]);
    expect(raiseSelected(items, item => item === 1)).toEqual([2, 3, 4, 5, 1]);
    expect(items).toEqual([1, 2, 3, 4, 5]);
  });
});
