import { describe, expect, it } from 'vitest';
import type { CanvasStem } from '../pages/GraphicalIndividualPlantsLayer';
import { aggregateDenseStems, aggregateZoomTarget } from '../pages/individualPlantAggregation';

const stem = (planId: number, index: number, x: number, y: number, selected = false): CanvasStem => ({
  key: `${planId}-${index}`, id: `${planId}-${index}`, x_m: x, y_m: y, planId, canopy: 0, selected,
} as CanvasStem);
const grid = (planId: number, count: number, spacing: number) => Array.from({ length: count },
  (_, index) => stem(planId, index, (index % 8) * spacing, Math.floor(index / 8) * spacing));
const toCanvas = (item: CanvasStem) => ({ x: Number(item.x_m), y: Number(item.y_m) });
const keepNone = () => false;

describe('aggregateDenseStems', () => {
  it('draws a dense plan as one count with its bounds and leaves a sparse or small plan alone', () => {
    const result = aggregateDenseStems([...grid(1, 40, 1), ...grid(2, 40, 10), ...grid(3, 11, 1)], toCanvas, 1, keepNone);
    expect([...result.keys()]).toEqual([1]);
    expect(result.get(1)).toMatchObject({ count: 40, bounds: { x: 0, y: 0, width: 7, height: 4 }, centre: { x: 3.5, y: 2 } });
  });

  it('draws the plants one by one again once zoomed in far enough', () => {
    expect(aggregateDenseStems(grid(1, 40, 1), toCanvas, 10, keepNone).size).toBe(0);
  });

  it('never aggregates a plan being edited or with a selected plant', () => {
    expect(aggregateDenseStems(grid(1, 40, 1), toCanvas, 1, planId => planId === 1).size).toBe(0);
    const selected = grid(1, 40, 1);
    selected[3] = { ...selected[3], selected: true };
    expect(aggregateDenseStems(selected, toCanvas, 1, keepNone).size).toBe(0);
  });

  it('measures a single straight row by its length per plant, not its zero area', () => {
    const row = Array.from({ length: 20 }, (_, index) => stem(1, index, index * 2, 0));
    expect(aggregateDenseStems(row, toCanvas, 4, keepNone).size).toBe(0);
    expect(aggregateDenseStems(row, toCanvas, 1, keepNone).size).toBe(1);
  });
});

describe('aggregateDenseStems options', () => {
  it('keeps the minimum count and spacing limits independent', () => {
    const few = grid(1, 3, 10);
    expect(aggregateDenseStems(few, toCanvas, 1, keepNone).size).toBe(0);
    expect(aggregateDenseStems(few, toCanvas, 1, keepNone, { minimum: 2 }).size).toBe(0);
    expect(aggregateDenseStems(few, toCanvas, 1, keepNone, { maximumSpacing: Infinity }).size).toBe(0);
    const taskGroups = aggregateDenseStems(few, toCanvas, 1, keepNone, { minimum: 2, maximumSpacing: Infinity });
    expect(taskGroups.get(1)?.count).toBe(3);
  });

  it('aggregates a plan with a selected plant unless the selection is preserved', () => {
    const selected = grid(1, 40, 1);
    selected[3] = { ...selected[3], selected: true };
    expect(aggregateDenseStems(selected, toCanvas, 1, keepNone, { preserveSelection: false }).size).toBe(1);
    expect(aggregateDenseStems(selected, toCanvas, 1, keepNone, { preserveSelection: true }).size).toBe(0);
  });

  it('uses a visible stem for an offscreen marker while retaining the whole plan count and bounds', () => {
    const stems = [stem(1, 0, 100, 4), stem(1, 1, 5, 6), stem(1, 2, 80, 5)];
    const groups = aggregateDenseStems(stems, toCanvas, 1, keepNone, {
      minimum: 2, maximumSpacing: Infinity, viewport: { x: 0, y: 0, width: 20, height: 20 },
    });
    expect(groups.get(1)).toMatchObject({
      count: 3, centre: { x: 5, y: 6 }, bounds: { x: 5, y: 4, width: 95, height: 2 }, stem: stems[1],
    });
  });
});

describe('aggregateZoomTarget', () => {
  it('gives a straight row some extent across, centred on it, and leaves an area alone', () => {
    expect(aggregateZoomTarget({ x: 10, y: 20, width: 40, height: 0 })).toEqual({ x: 10, y: 15, width: 40, height: 10 });
    expect(aggregateZoomTarget({ x: 0, y: 0, width: 0, height: 0 })).toEqual({ x: -0.5, y: -0.5, width: 1, height: 1 });
    expect(aggregateZoomTarget({ x: 0, y: 0, width: 8, height: 4 })).toEqual({ x: 0, y: 0, width: 8, height: 4 });
  });
});
