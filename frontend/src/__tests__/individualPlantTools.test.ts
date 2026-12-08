import { describe, expect, it, vi } from 'vitest';
import { resolveDrawingTarget } from '../pages/graphicalPlantingTools';
import type { GraphicPlacementContext } from '../pages/graphicalPlantPlacement';
import type { PlacementParent } from '../pages/individualPlantGeometry';
import type { DraftStem } from '../pages/useIndividualPlants';
import { areaFromCorners, areaPlants, clampToBounds, createTargetFrame, insetRect, rowPoints, worldRectOf } from '../pages/individualPlantTools';
import { schematicDirectionOfAngle, snapSchematicRow, turnSchematicRow } from '../pages/schematicRowDirection';

const spacing = { plantSpacing: 0.5, rowSpacing: 1, marginWidth: 0, marginLength: 0, along: 'length' as const };
const wholeBed = { bounds: { x: 0, y: 0, width: 2, height: 4 }, excluded: [] };

describe('schematic row directions', () => {
  it.each([[1, 1], [1, -1], [-1, 1], [-1, -1]])('uses the dominant local axis for signs %i and %i', (x, y) => {
    const start = { x_m: 5, y_m: 5 };
    expect(snapSchematicRow(start, { x_m: 5 + 3 * x, y_m: 5 + 2 * y }, 'along_length')).toEqual({
      direction: 'across_width', end: { x_m: 5 + 3 * x, y_m: 5 },
    });
    expect(snapSchematicRow(start, { x_m: 5 + x, y_m: 5 + 2 * y }, 'across_width')).toEqual({
      direction: 'along_length', end: { x_m: 5, y_m: 5 + 2 * y },
    });
  });

  it('breaks a tie using the target preference and keeps a reversed axis', () => {
    const start = { x_m: 5, y_m: 5 };
    const end = { x_m: 3, y_m: 7 };
    expect(snapSchematicRow(start, end, 'along_length').end).toEqual({ x_m: 5, y_m: 7 });
    expect(snapSchematicRow(start, end, 'across_width').end).toEqual({ x_m: 3, y_m: 5 });
    expect(schematicDirectionOfAngle(180)).toBe('along_length');
    expect(schematicDirectionOfAngle(-90)).toBe('across_width');
    expect(schematicDirectionOfAngle(30)).toBeNull();
  });

  it('keeps the midpoint on an explicit direction change or fits the row at the target edge', () => {
    const target = { widthM: 10, lengthM: 10 };
    expect(turnSchematicRow({ x: 3, y: 2, width: 1, height: 4 }, 0, 90, target))
      .toEqual({ xM: 1.5, yM: 3.5 });
    expect(turnSchematicRow({ x: 9, y: 2, width: 1, height: 4 }, 0, 90, target))
      .toEqual({ xM: 6, yM: 3.5 });
  });
});

describe('row tool (#2117)', () => {
  it('places plants from the start every spacing and never past the end', () => {
    expect(rowPoints({ x_m: 0, y_m: 0 }, { x_m: 0, y_m: 1.2 }, 0.5)).toEqual([
      { x_m: 0, y_m: 0 }, { x_m: 0, y_m: 0.5 }, { x_m: 0, y_m: 1 },
    ]);
    expect(rowPoints({ x_m: 1, y_m: 1 }, { x_m: 4, y_m: 5 }, 2.5)).toEqual([
      { x_m: 1, y_m: 1 }, { x_m: 2.5, y_m: 3 }, { x_m: 4, y_m: 5 },
    ]);
  });

  it('keeps a short row as one plant and requires a spacing', () => {
    expect(rowPoints({ x_m: 1, y_m: 1 }, { x_m: 1.2, y_m: 1 }, 0.5)).toEqual([{ x_m: 1, y_m: 1 }]);
    expect(rowPoints({ x_m: 0, y_m: 0 }, { x_m: 3, y_m: 0 }, null)).toEqual([]);
    expect(rowPoints({ x_m: 0, y_m: 0 }, { x_m: 3, y_m: 0 }, 0)).toEqual([]);
  });

  it('keeps drawn points inside the target', () => {
    expect(clampToBounds({ x_m: -1, y_m: 5 }, wholeBed.bounds)).toEqual({ x_m: 0, y_m: 4 });
  });
});

describe('area tool (#2117)', () => {
  it('spans a rectangle from two corners in any order', () => {
    expect(areaFromCorners({ x_m: 2, y_m: 3 }, { x_m: 0.5, y_m: 1 })).toEqual({ x: 0.5, y: 1, width: 1.5, height: 2 });
    expect(areaFromCorners({ x_m: 1, y_m: 1 }, { x_m: 1, y_m: 3 })).toBeNull();
    expect(areaFromCorners({ x_m: 0.3, y_m: 0 }, { x_m: 1.44, y_m: 0.1 + 0.2 })).toEqual({ x: 0.3, y: 0, width: 1.14, height: 0.3 });
  });

  it('fills the drawn rectangle from its corner at the effective spacing', () => {
    const preview = areaPlants({ x: 0.5, y: 1, width: 1, height: 1 }, spacing, [], 0, wholeBed);
    expect(preview.problem).toBeUndefined();
    expect(preview.positions).toEqual([
      { x_m: 0.5, y_m: 1 }, { x_m: 0.5, y_m: 1.5 }, { x_m: 0.5, y_m: 2 },
      { x_m: 1.5, y_m: 1 }, { x_m: 1.5, y_m: 1.5 }, { x_m: 1.5, y_m: 2 },
    ]);
  });

  it('skips excluded child areas and occupied positions', () => {
    const geometry = { bounds: wholeBed.bounds, excluded: [{ x: 1.2, y: 0, width: 0.8, height: 4 }] };
    const preview = areaPlants({ x: 0.5, y: 1, width: 1, height: 1 }, spacing, [{ x_m: 0.5, y_m: 1.5 }], 0, geometry);
    expect(preview.positions).toEqual([{ x_m: 0.5, y_m: 1 }, { x_m: 0.5, y_m: 2 }]);
  });

  it('keeps the fill inside the target and stops at a deliberate limit', () => {
    const outside = areaPlants({ x: 1.5, y: 3.5, width: 2, height: 2 }, spacing, [], 0, wholeBed);
    expect(outside.positions.every(point => point.x_m <= 2 && point.y_m <= 4)).toBe(true);
    const limited = areaPlants({ x: 0, y: 0, width: 2, height: 4 }, { ...spacing, limit: 4 }, [], 0, wholeBed);
    expect(limited.positions).toHaveLength(4);
    expect(limited.problem).toBeUndefined();
  });

  it('reports missing spacing and a full position allowance instead of truncating', () => {
    expect(areaPlants({ x: 0, y: 0, width: 2, height: 4 }, { ...spacing, plantSpacing: null }, [], 0, wholeBed).problem)
      .toBe('spacing');
    const capped = areaPlants({ x: 0, y: 0, width: 2, height: 4 }, spacing, [], 0, wholeBed, 3);
    expect(capped.problem).toBe('cap');
    expect(capped.positions).toEqual([]);
  });
});

describe('target frame (#2117)', () => {
  it('round-trips points through a rotated canvas frame', () => {
    // A quarter turn: local x runs down the canvas, local y runs to the left, 50 px per metre.
    const frame = createTargetFrame(({ x_m, y_m }) => ({ x: 300 - y_m * 50, y: 100 + x_m * 50 }))!;
    expect(frame.toWorld({ x_m: 2, y_m: 1 })).toEqual({ x: 250, y: 200 });
    expect(frame.toLocal({ x: 250, y: 200 })).toEqual({ x_m: 2, y_m: 1 });
    expect(worldRectOf(frame, { x: 0, y: 0, width: 2, height: 1 })).toEqual({ x: 250, y: 100, width: 50, height: 100 });
    expect(createTargetFrame(() => null)).toBeNull();
  });
});

describe('insetRect (#2140)', () => {
  it('keeps the margins inside the bounds and reports when nothing is left', () => {
    expect(insetRect({ x: 1, y: 2, width: 6, height: 8 }, 0.25, 0.75)).toEqual({ x: 1.25, y: 2.75, width: 5.5, height: 6.5 });
    expect(insetRect({ x: 0, y: 0, width: 1, height: 1 }, 0.5, 0.5)).toEqual({ x: 0.5, y: 0.5, width: 0, height: 0 });
    expect(insetRect({ x: 0, y: 0, width: 1, height: 1 }, 0.6, 0)).toBeNull();
  });
});

describe('drawing target of a new row or area (#2351)', () => {
  const location = { kind: 'location', id: 1 } as const;
  const parcel = { kind: 'field', id: 2 } as const;
  const bed = { kind: 'bed', id: 3 } as const;
  const resolving = (result: ReturnType<GraphicPlacementContext['resolveWorld']>) => ({ resolveWorld: vi.fn(() => result) });
  const frameOf = (parent: PlacementParent) => ({ frame: { parent } }) as unknown as ReturnType<GraphicPlacementContext['resolveWorld']>;
  const start = { x: 4, y: 5 };

  it('joins the deepest measured area at the start of a new plan opened on the location', () => {
    expect(resolveDrawingTarget({ parent: location, stems: [] }, resolving(frameOf(bed)), start)).toEqual({ parent: bed });
    expect(resolveDrawingTarget({ parent: location, stems: [] }, resolving(frameOf(parcel)), start)).toEqual({ parent: parcel });
    expect(resolveDrawingTarget({ parent: location, stems: [] }, resolving(frameOf(location)), start)).toEqual({ parent: location });
  });

  it('names an unmeasured or ambiguous start instead of falling back to the location', () => {
    for (const error of ['geometryUnknown', 'parentAmbiguous'] as const) {
      expect(resolveDrawingTarget({ parent: location, stems: [] }, resolving({ error }), start)).toEqual({ error });
    }
    expect(resolveDrawingTarget({ parent: location, stems: [] }, resolving({ error: 'outsideLocation' }), start))
      .toEqual({ parent: location });
  });

  it('keeps an explicit area, a saved plan and a draft that already holds plants', () => {
    const context = resolving(frameOf(bed));
    expect(resolveDrawingTarget({ parent: parcel, stems: [] }, context, start)).toEqual({ parent: parcel });
    expect(resolveDrawingTarget({ parent: location, planId: 9, stems: [] }, context, start)).toEqual({ parent: location });
    expect(resolveDrawingTarget({ parent: location, stems: [{ key: 'a' } as DraftStem] }, context, start)).toEqual({ parent: location });
    expect(context.resolveWorld).not.toHaveBeenCalled();
  });
});
