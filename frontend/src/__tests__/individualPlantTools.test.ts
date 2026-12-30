import { describe, expect, it, vi } from 'vitest';
import type { Crop } from '../api/types';
import i18n from '../i18n';
import { createPlantingTools, resolveDrawingTarget } from '../pages/graphicalPlantingTools';
import type { GraphicPlacementContext } from '../pages/graphicalPlantPlacement';
import type { PlacementParent } from '../pages/individualPlantGeometry';
import { toolNoticeMessage } from '../pages/toolNoticeMessage';
import type { DraftStem } from '../pages/useIndividualPlants';
import { testMeasurements } from './helpers/measurements';
import { areaFromCorners, areaPlants, clampToBounds, createTargetFrame, insetRect, rowPoints, worldRectOf } from '../pages/individualPlantTools';
import { metreGrid, type MetreGrid } from '../utils/metreGrid';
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

describe('live placement validation and excluded child areas (#2500)', () => {
  const location = { kind: 'location', id: 1 } as const;
  const bed = { kind: 'bed', id: 3 } as const;
  const crop = {
    id: 10, name: 'Kopfsalat', distance_within_row_cm: 50, row_spacing_cm: 50,
  } as unknown as Crop;
  const makeTools = (parent: PlacementParent, bounds: { width: number; height: number },
    excluded: { x: number; y: number; width: number; height: number; name?: string }[] = [],
    activeTool: 'row' | 'area' = 'row', grid?: MetreGrid) => {
    const context = {
      projectToWorld: (_target: PlacementParent, point: { x_m: number; y_m: number }) => ({ x: point.x_m * 10, y: point.y_m * 10 }),
      generationGeometry: () => ({ bounds: { x: 0, y: 0, ...bounds }, excluded }),
      projectBetweenParents: () => null,
      resolveLocal: () => ({ error: 'geometryUnknown' as const }),
      resolveWorld: () => ({ error: 'geometryUnknown' as const }),
      resolveMetric: () => ({ error: 'geometryUnknown' as const }),
      targetFrame: () => null,
      scene: undefined,
    } as unknown as GraphicPlacementContext;
    return createPlantingTools({
      draft: { parent, crop: crop.id, date: '2026-05-15', cultivation: 'pre_cultivation', stems: [] },
      context, crops: [crop], plans: [], period: null,
      settings: { along: 'length' }, activeTool, grid,
    });
  };

  it('ends an area at the edge of a bed measured in metres in a US customary project (#3231)', () => {
    const tools = makeTools(bed, { width: 1.2, height: 10 }, [], 'area', metreGrid('us_customary'));
    for (const end of [{ x: 12, y: 100 }, { x: 12.03, y: 100.03 }, { x: 11.97, y: 99.97 }]) {
      const drawn = tools.segment('area', { x: 0, y: 0 }, end);
      expect(drawn?.problem).toBeUndefined();
      expect(drawn?.layout).toMatchObject({ x_m: 0, y_m: 0, width_m: 1.2, length_m: 10 });
    }
    expect(tools.segment('area', { x: 0, y: 0 }, { x: 13, y: 100 })?.problem).toBe('layoutOutside');
  });

  it('detects starts inside excluded child areas while allowing free space and outer edges', () => {
    const tools = makeTools(location, { width: 20, height: 20 }, [
      { x: 4, y: 4, width: 6, height: 8, name: 'Parzelle' },
    ]);
    expect(tools.startsInExcluded({ x: 50, y: 60 })).toBe(true);
    expect(tools.startsInExcluded({ x: 20, y: 60 })).toBe(false);
    expect(tools.startsInExcluded({ x: 40, y: 60 })).toBe(false);
  });

  it('flags live row and area previews crossing into an excluded child area with zero count', () => {
    const tools = makeTools(location, { width: 20, height: 20 }, [
      { x: 4, y: 4, width: 6, height: 8, name: 'Parzelle' },
    ]);
    const validRow = tools.segment('row', { x: 10, y: 10 }, { x: 10, y: 40 });
    expect(validRow?.problem).toBeUndefined();
    expect(validRow?.count).toBeGreaterThan(0);

    const crossingRow = tools.segment('row', { x: 20, y: 60 }, { x: 80, y: 60 });
    expect(crossingRow?.problem).toBe('layoutChildArea');
    expect(crossingRow?.intersectedAreaName).toBe('Parzelle');
    expect(crossingRow?.count).toBe(0);

    const areaTools = makeTools(location, { width: 20, height: 20 }, [
      { x: 4, y: 4, width: 6, height: 8, name: 'Parzelle' },
    ], 'area');
    const crossingArea = areaTools.segment('area', { x: 10, y: 10 }, { x: 70, y: 70 });
    expect(crossingArea?.problem).toBe('layoutChildArea');
    expect(crossingArea?.intersectedAreaName).toBe('Parzelle');
    expect(crossingArea?.count).toBe(0);
  });

  it('flags live row and area previews exceeding target bounds, including near narrow bed edges', () => {
    const tools = makeTools(bed, { width: 1.2, height: 6 });
    // Row centred at x=0.1m with 0.5m width protrudes past x=0m.
    const edgeRow = tools.segment('row', { x: 1, y: 10 }, { x: 1, y: 40 });
    expect(edgeRow?.problem).toBe('layoutOutside');
    expect(edgeRow?.count).toBe(0);

    // Row extending past the bottom edge of the 6m bed is flagged live instead of clamped valid.
    const outRow = tools.segment('row', { x: 6, y: 10 }, { x: 6, y: 75 });
    expect(outRow?.problem).toBe('layoutOutside');
    expect(outRow?.count).toBe(0);

    // Valid centred row inside the bed stays valid with its plant count.
    const goodRow = tools.segment('row', { x: 6, y: 10 }, { x: 6, y: 40 });
    expect(goodRow?.problem).toBeUndefined();
    expect(goodRow?.count).toBeGreaterThan(0);
  });

  it('formats the notices of a released row or area that was not taken over (#2670)', () => {
    const notice = (problem: string) => toolNoticeMessage(i18n.t.bind(i18n), { problem, max: 50, free: 0, cap: 0 }, testMeasurements());
    expect(notice('drawOverlap')).toBe('Das Pflanzmuster überschneidet ein anderes Pflanzmuster dieses Plans und wurde nicht übernommen.');
    expect(notice('drawPartLimit')).toBe('Ein Plan kann höchstens 50 Pflanzmuster haben.');
    expect(notice('drawUnsaved')).toContain('noch nicht gespeichert');
    expect(notice('drawLoadFailed')).toContain('konnte nicht geladen werden');
  });
});

describe('measurements named by planting notices (#3231)', () => {
  const clearance = { axis: 'width' as const, extent: 0.762, required: 1.2 };
  const text = (system: 'metric' | 'us_customary') => toolNoticeMessage(i18n.t.bind(i18n),
    { problem: 'noFit', max: 50, free: 0, cap: 0, clearance } as unknown as Parameters<typeof toolNoticeMessage>[1], testMeasurements(system));

  it('names a missing width in metres or feet', () => {
    expect(text('metric')).toMatch(/0,762.*1,2.*m/);
    expect(text('us_customary')).toMatch(/2,5.*3,94.*ft/);
    expect(text('us_customary')).not.toMatch(/\d m\b/);
  });
});
