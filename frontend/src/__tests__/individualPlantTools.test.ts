import { describe, expect, it, vi } from 'vitest';
import type { Bed, Crop, Field, Location } from '../api/types';
import i18n from '../i18n';
import { getGraphicalBedLayout, getSchematicLocationLayout } from '../pages/graphicalAreaGeometry';
import { createPlantingTools, resolveDrawingTarget } from '../pages/graphicalPlantingTools';
import {
  createGraphicPlacementContext, createParentLocalPlacement, type GraphicPlacementContext,
} from '../pages/graphicalPlantPlacement';
import type { GraphicalRotation } from '../pages/graphicalLayoutUtils';
import type { PlacementParent } from '../pages/individualPlantGeometry';
import { toolNoticeMessage } from '../pages/toolNoticeMessage';
import type { DraftStem } from '../pages/useIndividualPlants';
import { rectanglesArea } from '../planting-plans/plantLayouts';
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

describe('fill whole area precision (#3404)', () => {
  const FOOT = 0.3048;
  const spacedCrop = {
    id: 10, name: 'Kopfsalat', distance_within_row_cm: 25, row_spacing_cm: 25,
  } as unknown as Crop;
  const unspacedCrop = {
    id: 11, name: 'Gründüngung', distance_within_row_cm: null, row_spacing_cm: null,
  } as unknown as Crop;

  // Matches LayoutMetresField(max_digits=14, decimal_places=9, min_value=0) on the server.
  const expectLayoutMetresValid = (value: number | string) => {
    const num = Number(value);
    expect(Number.isFinite(num)).toBe(true);
    expect(num).toBeGreaterThanOrEqual(0);
    expect(Object.is(num, -0)).toBe(false);
    const serialized = String(value);
    expect(serialized).not.toMatch(/[eE]/);
    const [whole, frac = ''] = serialized.split('.');
    expect(frac.length).toBeLessThanOrEqual(9);
    expect(whole.replace('-', '').length + frac.length).toBeLessThanOrEqual(14);
  };

  function buildScene({
    locationSize,
    parcelSize,
    bedSize,
    origin = { x: 24, y: 36 },
    fieldPos = { x: 54, y: 90 },
    bedPos = { x: 15, y: 12 },
    runsAcross = false,
    rotation = 90 as GraphicalRotation,
  }: {
    locationSize?: { width: number; length: number };
    parcelSize?: { width: number; length: number };
    bedSize?: { width: number; length: number };
    origin?: { x: number; y: number };
    fieldPos?: { x: number; y: number };
    bedPos?: { x: number; y: number };
    runsAcross?: boolean;
    rotation?: GraphicalRotation;
  }) {
    const location = {
      id: 1, name: 'Hof',
      width_m: locationSize?.width ?? null,
      length_m: locationSize?.length ?? null,
    } as Location;
    const fields: Field[] = parcelSize ? [{
      id: 2, name: 'Parzelle', location: 1,
      width_m: parcelSize.width, length_m: parcelSize.length,
    } as Field] : [];
    const beds: Bed[] = bedSize && parcelSize ? [{
      id: 3, name: 'Beet', field: 2,
      width_m: bedSize.width, length_m: bedSize.length,
    } as Bed] : [];
    const fieldLayouts = parcelSize ? { 2: { field: 2, x: fieldPos.x, y: fieldPos.y } } : {};
    const bedLayouts = bedSize && parcelSize ? { 3: { bed: 3, x: bedPos.x, y: bedPos.y, runs_across_parcel: runsAcross } } : {};
    const schematic = getSchematicLocationLayout(
      location, fields, fieldLayouts, locationSize ? origin : null, rotation, 800, 600, beds, bedLayouts,
    );
    const parcels = schematic.fieldViewModels.flatMap(rect => {
      const field = fields.find(item => item.id === rect.id);
      return field ? [{ field, rect, layout: getGraphicalBedLayout(field, beds, bedLayouts, rotation) }] : [];
    });
    const context = createGraphicPlacementContext(
      location, schematic.boundary, locationSize ? origin : null, rotation, parcels,
    );
    return { location, fields, beds, parcels, context };
  }

  function makeFillTools(
    context: GraphicPlacementContext,
    parent: PlacementParent,
    { crop = spacedCrop, grid = metreGrid('metric') }: { crop?: Crop; grid?: MetreGrid } = {},
  ) {
    return createPlantingTools({
      draft: { parent, crop: crop.id, date: '2026-05-15', cultivation: 'direct_sowing', stems: [] },
      context, crops: [crop], plans: [], period: null,
      settings: { along: 'length' }, activeTool: 'area', grid,
    });
  }

  it.each([
    [1.2, 10],
    [1.2, 20],
    [0.8, 15],
    [0.75, 20],
    [1.2, 1.2],
    [0.9, 3.3],
  ])('fills a %d × %d m bed at non-zero offsets with exact dimensions across all rotations', (widthM, lengthM) => {
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const runsAcross of [false, true]) {
        const { context } = buildScene({
          locationSize: { width: 50, length: 40 },
          parcelSize: { width: 25, length: 25 },
          bedSize: { width: widthM, length: lengthM },
          fieldPos: { x: 54, y: 90 },
          bedPos: { x: 15, y: 12 },
          runsAcross,
          rotation,
        });
        const tools = makeFillTools(context!, { kind: 'bed', id: 3 });
        expect(tools.targetRect).toEqual({ x: 0, y: 0, width: widthM, height: lengthM });
        const layout = tools.areaLayout(tools.targetRect!);
        expect(layout).toMatchObject({
          kind: 'rows', x_m: 0, y_m: 0, width_m: widthM, length_m: lengthM,
          direction: widthM > lengthM ? 'across_width' : 'along_length',
        });
        expectLayoutMetresValid(layout.x_m);
        expectLayoutMetresValid(layout.y_m);
        expectLayoutMetresValid(layout.width_m);
        expectLayoutMetresValid(layout.length_m);
        expect(tools.layoutProblem(layout)).toBeNull();
      }
    }
  });

  it('fills an empty parcel and an empty location with exact dimensions for both rows and area layouts', () => {
    const parcelScene = buildScene({
      locationSize: { width: 45, length: 30 },
      parcelSize: { width: 12.6, length: 18.4 },
      fieldPos: { x: 75, y: 111 },
      rotation: 90,
    });
    const locationScene = buildScene({
      locationSize: { width: 45.6, length: 30.8 },
      origin: { x: 37, y: 53 },
      rotation: 90,
    });
    for (const [context, parent, expectedWidth, expectedLength] of [
      [parcelScene.context!, { kind: 'field', id: 2 } as const, 12.6, 18.4],
      [locationScene.context!, { kind: 'location', id: 1 } as const, 45.6, 30.8],
    ] as const) {
      for (const [crop, expectedKind] of [[spacedCrop, 'rows'], [unspacedCrop, 'area']] as const) {
        const tools = makeFillTools(context, parent, { crop });
        expect(tools.targetRect).toEqual({ x: 0, y: 0, width: expectedWidth, height: expectedLength });
        const layout = tools.areaLayout(tools.targetRect!);
        expect(layout).toMatchObject({
          kind: expectedKind, x_m: 0, y_m: 0, width_m: expectedWidth, length_m: expectedLength,
        });
        expectLayoutMetresValid(layout.width_m);
        expectLayoutMetresValid(layout.length_m);
        expect(tools.layoutProblem(layout)).toBeNull();
      }
    }
  });

  it('keeps exact US customary bed dimensions without metric snapping at non-zero offsets', () => {
    const usCases = [
      { widthM: 2.5 * FOOT, lengthM: 100 * FOOT, expectedWidth: 0.762, expectedLength: 30.48, expectedArea: 23.22576 },
      { widthM: 10 * FOOT, lengthM: 20 * FOOT, expectedWidth: 3.048, expectedLength: 6.096, expectedArea: 18.580608 },
      { widthM: 2.5 * FOOT, lengthM: 7.35 * FOOT, expectedWidth: 0.762, expectedLength: 2.24028, expectedArea: 1.70709336 },
    ];
    for (const { widthM, lengthM, expectedWidth, expectedLength, expectedArea } of usCases) {
      const { context } = buildScene({
        locationSize: { width: 200 * FOOT, length: 200 * FOOT },
        parcelSize: { width: 50 * FOOT, length: 120 * FOOT },
        bedSize: { width: widthM, length: lengthM },
        fieldPos: { x: 63, y: 97 },
        bedPos: { x: 21, y: 17 },
        rotation: 90,
      });
      for (const system of ['us_customary', 'metric'] as const) {
        const tools = makeFillTools(context!, { kind: 'bed', id: 3 }, { grid: metreGrid(system) });
        const layout = tools.areaLayout(tools.targetRect!);
        expect(layout).toMatchObject({ x_m: 0, y_m: 0, width_m: expectedWidth, length_m: expectedLength });
        expectLayoutMetresValid(layout.width_m);
        expectLayoutMetresValid(layout.length_m);
        expect(rectanglesArea([[Number(layout.width_m), Number(layout.length_m)]])).toBe(expectedArea);
        expect(tools.layoutProblem(layout)).toBeNull();
      }
    }
  });

  it('trims pixel round-trip noise when a location has no dimensions (parent-local placement)', () => {
    for (const [widthM, lengthM, expectedWidth, expectedLength] of [
      [0.9, 3.3, 0.9, 3.3],
      [2.5 * FOOT, 100 * FOOT, 0.762, 30.48],
    ]) {
      const { parcels } = buildScene({
        parcelSize: { width: 20, length: 40 },
        bedSize: { width: widthM, length: lengthM },
        rotation: 90,
      });
      const localContext = createParentLocalPlacement({ kind: 'bed', id: 3 }, parcels, 90, metreGrid('us_customary'))!;
      const tools = makeFillTools(localContext, { kind: 'bed', id: 3 }, { grid: metreGrid('us_customary') });
      const layout = tools.areaLayout(tools.targetRect!);
      expect(layout).toMatchObject({ x_m: 0, y_m: 0, width_m: expectedWidth, length_m: expectedLength });
      expectLayoutMetresValid(layout.width_m);
      expectLayoutMetresValid(layout.length_m);
    }
  });

  it('names the missing location size for a point that leaves its area without a location frame (#3304)', () => {
    const { parcels } = buildScene({ parcelSize: { width: 20, length: 40 }, bedSize: { width: 1.2, length: 6 } });
    const context = createParentLocalPlacement({ kind: 'bed', id: 3 }, parcels, 0)!;

    expect(context.resolveWorld({ x: context.surface.x - 1, y: context.surface.y })).toEqual({ error: 'locationSizeMissing' });
    expect(context.resolveWorld({ x: context.surface.x, y: context.surface.y })).toHaveProperty('local');
  });

  it('strips IEEE-754 noise directly in areaLayout without flipping square bed direction', () => {
    const { context } = buildScene({
      locationSize: { width: 20, length: 20 },
      parcelSize: { width: 10, length: 10 },
      bedSize: { width: 1.2, length: 1.2 },
    });
    const tools = makeFillTools(context!, { kind: 'bed', id: 3 });
    const square = tools.areaLayout({
      x: -2.220446049250313e-16, y: 4.440892098500626e-16,
      width: 1.2000000000000002, height: 1.1999999999999997,
    });
    expect(square).toMatchObject({
      kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 1.2, direction: 'along_length',
    });
    expectLayoutMetresValid(square.x_m);
    expectLayoutMetresValid(square.y_m);
    expectLayoutMetresValid(square.width_m);
    expectLayoutMetresValid(square.length_m);

    const usNoisy = tools.areaLayout({
      x: 0, y: 0, width: 0.7619999999999996, height: 30.480000000000004,
    });
    expect(usNoisy).toMatchObject({ x_m: 0, y_m: 0, width_m: 0.762, length_m: 30.48 });
  });
});
