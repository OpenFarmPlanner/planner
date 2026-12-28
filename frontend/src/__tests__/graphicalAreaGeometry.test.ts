import type { Bed, BedLayoutEntry, Field, Location, LocationLayoutsResponse } from '../api/types';
import { alpha, createTheme } from '@mui/material/styles';
import { freeAreaColor } from '../components/hierarchy/utils/freeAreaColors';
import { defaultLocationPathSpacing } from '../components/hierarchy/utils/locationPathSpacing';
import {
  analyzeGraphicalGeometry, getGraphicalBedLayout, getParcelPlaceholderState, getSavedLocationCoverage,
  getSavedParcelCoverage, getSchematicFieldSize, getSchematicLocationLayout,
  PLACEHOLDER_BED_MARGIN_M, PLACEHOLDER_PARCEL_ASPECT_RATIO,
} from '../pages/graphicalAreaGeometry';
import { rectsOverlap, rotateRect, rotateRectBetweenSizes, type GraphicalRotation } from '../pages/graphicalLayoutUtils';
import { canvasToStem, stemToCanvas } from '../pages/individualPlantGeometry';
import {
  dimensionEditChanged, DRAFT_AREA_ID, findFreeMetricPlacement, removalShownPositions, resolveDrawnAreaRect,
  revertedDimensionEdit, unsavedBedPositions, unsavedFieldPositions, withBedDraft, withEditedDimensions, withFieldDraft,
  type AreaDraft, type DimensionEdit,
} from '../pages/graphicalAreaDraft';

const location: Location = { id: 1, name: 'Farm', width_m: 30, length_m: 30 };
const field: Field = { id: 1, name: 'Plot', location: 1, width_m: 10, length_m: 10 };
const beds: Bed[] = [{ id: 2, field: 1, name: 'Bed', width_m: 2, length_m: 3 }];
const canvas = { width: 540, height: 540 };
const parcel = { id: 1, x: 20, y: 20, width: 180, height: 180, supportsMetricSpacing: true };
const boundary = { x: 0, y: 0, ...canvas };

describe('graphical layout analysis', () => {
  it.each<GraphicalRotation>([0, 90, 180, 270])('keeps fractional parcel gaps consistent with snapping at %s degrees', rotation => {
    const first = { ...field, width_m: 10.02, length_m: 9.05 };
    const second = { ...first, id: 2 };
    const size = getSchematicFieldSize(first);
    expect(size.width).toBeCloseTo(180.36);
    const parcels = [first, second].map((plot, index) => ({
      field: plot,
      rect: rotateRect({ id: index + 1, x: 20 + index * (size.width + 0.75 * 18), y: 20,
        ...size, supportsMetricSpacing: true }, canvas, rotation),
      layout: getGraphicalBedLayout(plot, [], {}, rotation),
    }));
    const result = analyzeGraphicalGeometry(location, rotateRect(boundary, canvas, rotation), parcels,
      defaultLocationPathSpacing, rotation, null);
    expect(result.locationReport.uncertainIds).toEqual([]);
    expect(result.locationReport.issues).toEqual([]);
  });

  it.each<GraphicalRotation>([0, 90, 180, 270])('keeps an overflowing saved bed visible and measures it at %s degrees', rotation => {
    const layout = getGraphicalBedLayout(field, beds, {
      2: { bed: 2, location: 1, x: 144, y: 0, version: 1 },
    }, rotation);
    const graph = analyzeGraphicalGeometry(location, rotateRect(boundary, canvas, rotation), [
      { field, rect: rotateRect(parcel, canvas, rotation), layout },
    ], defaultLocationPathSpacing, rotation, null);
    const report = graph.parcelReports.get(1)!;
    expect(report.issues).toEqual([{ kind: 'outside', id: 2 }]);
    expect(report.coverage.footprintArea).toBeCloseTo(3);
    expect(report.coverage.remainingArea).toBeCloseTo(97);
    expect(graph.locationReport.issues).toEqual([]);
  });

  it('replaces a bed position in the preview without changing the saved layout or moving its parcel', () => {
    const layouts = { 2: { bed: 2, location: 1, x: 144, y: 0, version: 1 } };
    const layout = getGraphicalBedLayout(field, beds, layouts, 0);
    const graph = analyzeGraphicalGeometry(location, boundary, [{ field, rect: parcel, layout }],
      defaultLocationPathSpacing, 0, { type: 'bed', id: 2, locationId: 1, position: { x: 20, y: 0 } });
    expect(graph.parcelReports.get(1)?.issues).toEqual([]);
    expect(graph.parcelReports.get(1)?.coverage.remainingArea).toBeCloseTo(94);
    expect(layout.bedRects[0].x / layout.pixelsPerMeter!.x)
      .toBeCloseTo(layouts[2].x / layout.storedPixelsPerMeter!.x);
    expect(layouts[2].x).toBe(144);
  });

  it.each<GraphicalRotation>([0, 90, 180, 270])('shares the site scale and round-trips old bed coordinates at %s degrees', rotation => {
    const narrow = { ...field, width_m: 3, length_m: 12 };
    const broad = { ...field, id: 3, width_m: 18, length_m: 7 };
    const approximate = { ...field, id: 4, length_m: null };
    const stored = { bed: 2, location: 1, x: 13, y: 63, version: 1 };
    const approxBed = { ...beds[0], field: 4 };
    const scene = getSchematicLocationLayout(
      location, [narrow, broad, approximate], {}, { x: 0, y: 0 }, rotation, 1440, 900, [approxBed], { 2: stored },
    );
    const quarterTurn = rotation % 180 !== 0;
    expect(scene.boundary).toMatchObject({ width: 540, height: 540 });
    expect(scene.fieldViewModels[0]).toMatchObject({
      width: quarterTurn ? 216 : 54, height: quarterTurn ? 54 : 216, supportsMetricSpacing: true,
    });
    expect(scene.fieldViewModels[1]).toMatchObject({
      width: quarterTurn ? 126 : 324, height: quarterTurn ? 324 : 126, supportsMetricSpacing: true,
    });
    expect(scene.fieldViewModels[2].supportsMetricSpacing).toBe(false);
    for (const plot of [narrow, broad, approximate]) {
      const layout = getGraphicalBedLayout(plot, beds, { 2: stored }, rotation);
      const bed = layout.bedRects[0];
      const fieldRect = scene.fieldViewModels.find(rect => rect.id === plot.id)!;
      expect(layout.usableArea).toEqual({ x: 0, y: 0, width: fieldRect.width, height: fieldRect.height });
      expect(bed).toMatchObject({ width: quarterTurn ? 54 : 36, height: quarterTurn ? 36 : 54 });
      const roundTrip = rotateRectBetweenSizes(bed, layout.usableArea, layout.storedUsableArea,
        ((360 - rotation) % 360) as GraphicalRotation);
      expect(roundTrip.x).toBeCloseTo(stored.x);
      expect(roundTrip.y).toBeCloseTo(stored.y);
    }
  });

  it('keeps metre offsets in the bed’s own axes when it runs across a parcel', () => {
    const layout = getGraphicalBedLayout(field, beds, {
      2: { bed: 2, location: 1, x: 23, y: 47, runs_across_parcel: true },
    }, 90);
    const surface = layout.bedRects[0];
    const stem = { x_m: 0.5, y_m: 2 };
    expect(surface).toMatchObject({ width: 36, height: 54, placementRotation: 180 });
    const point = stemToCanvas(stem, beds[0], surface, surface.placementRotation)!;
    expect(point.x - surface.x).toBeCloseTo(27);
    expect(point.y - surface.y).toBeCloseTo(18);
    expect(canvasToStem(point, beds[0], surface, surface.placementRotation)).toEqual(stem);
  });
});

describe('saved coverage for detail pages', () => {
  it('counts the clipped parcel union and distinguishes unsaved position and empty coverage', () => {
    const fields = [field, { ...field, id: 2 }, { ...field, id: 3 }];
    const layouts: LocationLayoutsResponse = {
      location_boundary: { x: 0, y: 0 }, bed_layouts: [],
      field_layouts: [
        { field: 1, location: 1, x: 0, y: 0 },
        { field: 2, location: 1, x: 90, y: 0 },
        { field: 3, location: 1, x: 522, y: 522 },
      ],
    };
    expect(getSavedLocationCoverage(location, fields, layouts)).toEqual({ grossArea: 900, footprintArea: 151, remainingArea: 749 });
    expect(getSavedLocationCoverage(location, fields, { ...layouts, field_layouts: [] }))
      .toEqual({ grossArea: 900, footprintArea: null, remainingArea: null });
    expect(getSavedLocationCoverage(location, [], layouts)).toEqual({ grossArea: 900, footprintArea: 0, remainingArea: 900 });
  });

  it('decodes the saved coordinates and applies the same physical clipping as the canvas', () => {
    const bedLayout = { bed: 2, location: 1, x: 144, y: 0 };
    const coverage = getSavedParcelCoverage(field, beds, { field_layouts: [], bed_layouts: [bedLayout] });
    expect(coverage.footprintArea).toBeCloseTo(3);
    expect(coverage.remainingArea).toBeCloseTo(97);
    expect(getSavedParcelCoverage(field, [{ ...beds[0], width_m: null }], { field_layouts: [], bed_layouts: [] }))
      .toEqual({ grossArea: 100, footprintArea: null, remainingArea: null });
  });

  it('keeps a saved parcel beyond the original workspace outside the location on every viewport', () => {
    const saved = { field: 1, location: 1, x: 6000, y: 6000 };
    const expandedLocation = { ...location, width_m: 300, length_m: 300 };
    const origin = { x: 0, y: 0 };
    for (const [width, height] of [[375, 600], [1440, 900]]) {
      const canvasLayout = getSchematicLocationLayout(expandedLocation, [field], { 1: saved }, origin, 0, width, height);
      expect(canvasLayout.fieldViewModels[0]).toMatchObject({ x: saved.x, y: saved.y });
    }
    expect(getSavedLocationCoverage(expandedLocation, [field], {
      field_layouts: [saved], bed_layouts: [], location_boundary: origin,
    })).toEqual({ grossArea: 90000, footprintArea: 0, remainingArea: 90000 });
  });

  it.each(['light', 'dark'] as const)('uses the %s theme colors for the legend and rendering', mode => {
    const theme = createTheme({ palette: { mode } });
    expect(freeAreaColor(theme, 'site')).toBe(alpha(theme.palette.info.main, 0.12));
    expect(freeAreaColor(theme, 'parcel')).toBe(alpha(theme.palette.success.main, 0.16));
  });
});

describe('creating an area next to unsaved ones (#1635)', () => {
  const open: Location = { id: 1, name: 'Farm' };
  const plots: Field[] = [
    { id: 1, name: 'A', location: 1, width_m: 10, length_m: 20 },
    { id: 2, name: 'B', location: 1, width_m: 8, length_m: 12 },
  ];
  const draft = (kind: AreaDraft['kind'], position: { x: number; y: number } | null): AreaDraft => ({
    kind, locationId: 1, parentId: 1, name: 'New', lengthM: 4, widthM: 3, position,
  });

  it.each<GraphicalRotation>([0, 90, 180, 270])('keeps unsaved parcels in place at %s degrees', rotation => {
    const before = getSchematicLocationLayout(open, plots, {}, null, rotation, 1440, 900);
    const pinned = unsavedFieldPositions(before, {});
    expect(Object.keys(pinned)).toEqual(['1', '2']);
    for (const position of [null, { x: 50, y: 50 }]) {
      const [fields, layouts] = withFieldDraft(plots, pinned, draft('field', position));
      const after = getSchematicLocationLayout(open, fields, layouts, null, rotation, 1440, 900);
      expect(after.fieldViewModels.slice(0, 2)).toEqual(before.fieldViewModels);
    }
    // Without pinning the first saved parcel repacks the others.
    const [fields, layouts] = withFieldDraft(plots, {}, draft('field', { x: 50, y: 50 }));
    expect(getSchematicLocationLayout(open, fields, layouts, null, rotation, 1440, 900).fieldViewModels.slice(0, 2))
      .not.toEqual(before.fieldViewModels);
  });

  it.each<GraphicalRotation>([0, 90, 180, 270])('keeps unsaved beds in place at %s degrees', rotation => {
    const plot = { ...plots[0], width_m: 6, length_m: 10 };
    const unsaved: Bed[] = [
      { id: 5, field: 1, name: 'B1', width_m: 1.2, length_m: 4 },
      { id: 6, field: 1, name: 'B2', width_m: 1.2, length_m: 4 },
    ];
    const before = getGraphicalBedLayout(plot, unsaved, {}, rotation);
    const pinned = unsavedBedPositions(before, rotation, 1, {});
    expect(Object.keys(pinned)).toEqual(['5', '6']);
    for (const position of [null, { x: 0, y: 0 }]) {
      const [withDraft, layouts] = withBedDraft(unsaved, pinned, draft('bed', position));
      const after = getGraphicalBedLayout(plot, withDraft, layouts, rotation);
      after.bedRects.slice(0, 2).forEach((rect, index) => {
        expect(rect.x).toBeCloseTo(before.bedRects[index].x);
        expect(rect.y).toBeCloseTo(before.bedRects[index].y);
      });
    }
  });
});

describe('removing an area next to unsaved ones (#2128)', () => {
  const site: Location = { id: 1, name: 'Saisongarten', width_m: 24, length_m: 14 };
  const nord: Field = { id: 1, name: 'Nord', location: 1, width_m: 10, length_m: 20 };
  const fixtureBeds: Bed[] = [3, 4, 5, 6, 7].map(id => ({ id, field: 1, name: `Bed ${id}`, width_m: 1, length_m: 10 }));
  type BedLayouts = Record<number, BedLayoutEntry>;
  type Box = { id: number; x: number; y: number; width: number; height: number };

  const shown = (beds: readonly Bed[], layouts: BedLayouts, rotation: GraphicalRotation) => {
    const location = getSchematicLocationLayout(site, [nord], {}, null, rotation, 1440, 900);
    return { location, parcels: [{ layout: getGraphicalBedLayout(nord, beds, layouts, rotation) }] };
  };
  const bedsById = (beds: readonly Bed[], layouts: BedLayouts, rotation: GraphicalRotation) =>
    byId(shown(beds, layouts, rotation).parcels[0].layout.bedRects);
  const byId = (rects: readonly Box[]) =>
    Object.fromEntries(rects.map(({ id, x, y, width, height }) => [id, { x, y, width, height }]));
  const expectSamePlaces = (actual: Record<number, Omit<Box, 'id'>>, expected: Record<number, Omit<Box, 'id'>>) => {
    for (const [id, rect] of Object.entries(expected)) {
      expect(actual[Number(id)].x).toBeCloseTo(rect.x);
      expect(actual[Number(id)].y).toBeCloseTo(rect.y);
      expect(actual[Number(id)]).toMatchObject({ width: rect.width, height: rect.height });
    }
  };
  const without = (beds: readonly Bed[], id: number) => beds.filter(bed => bed.id !== id);
  /** The layouts after a removal from Graphic: the shown positions saved next to the saved ones. */
  const removeBed = (beds: readonly Bed[], saved: BedLayouts, id: number, rotation: GraphicalRotation): BedLayouts => {
    const { location, parcels } = shown(beds, saved, rotation);
    const pins = removalShownPositions('bed', [id], location, parcels, { fields: {}, beds: saved });
    return {
      ...Object.fromEntries((pins?.inferred_positions ?? [])
        .map(pin => [pin.id, { bed: pin.id, location: 1, x: pin.x, y: pin.y }])),
      ...saved,
    };
  };

  it.each<[GraphicalRotation, number]>([[0, 3], [90, 3], [180, 5], [270, 5], [90, 5]])(
    'keeps the surviving beds in place at %s degrees when bed %s is removed', (rotation, id) => {
      const before = bedsById(fixtureBeds, {}, rotation);
      const layouts = removeBed(fixtureBeds, {}, id, rotation);
      const { [id]: removed, ...survivors } = before;
      expect(removed).toBeDefined();
      const after = bedsById(without(fixtureBeds, id), layouts, rotation);
      expect(Object.keys(after)).toEqual(Object.keys(survivors));
      expectSamePlaces(after, survivors);
      // Undo brings the bed back where it was removed from.
      expectSamePlaces(bedsById(fixtureBeds, layouts, rotation), before);
      // Without the saved positions the remaining beds are packed again.
      const repacked = bedsById(without(fixtureBeds, id), {}, rotation);
      expect(Object.entries(survivors).some(([bed, rect]) => Math.abs(repacked[Number(bed)].x - rect.x) > 0.01
        || Math.abs(repacked[Number(bed)].y - rect.y) > 0.01)).toBe(true);
    },
  );

  it.each<GraphicalRotation>([0, 90, 180, 270])('keeps mixed saved and unsaved beds in place at %s degrees', rotation => {
    const saved: BedLayouts = { 7: { bed: 7, location: 1, x: 90, y: 12 } };
    const before = bedsById(fixtureBeds, saved, rotation);
    const layouts = removeBed(fixtureBeds, saved, 4, rotation);
    expect(layouts[7]).toBe(saved[7]);
    const { 4: removed, ...survivors } = before;
    expect(removed).toBeDefined();
    expectSamePlaces(bedsById(without(fixtureBeds, 4), layouts, rotation), survivors);
  });

  it('saves only the unsaved beds of the parcels that lose a bed', () => {
    const saved: BedLayouts = { 7: { bed: 7, location: 1, x: 90, y: 12 } };
    const south: Field = { ...nord, id: 2, name: 'Süd' };
    const southBed: Bed = { id: 8, field: 2, name: 'Süd 1', width_m: 1, length_m: 10 };
    const { location, parcels } = shown(fixtureBeds, saved, 90);
    const southParcel = { layout: getGraphicalBedLayout(south, [southBed], {}, 90) };
    const pins = removalShownPositions('bed', [4], location, [...parcels, southParcel], { fields: {}, beds: saved });
    expect(pins?.inferred_positions.map(pin => pin.id)).toEqual([3, 4, 5, 6]);
    expect(pins).not.toHaveProperty('location_boundary');
    const allSaved = { ...saved, ...Object.fromEntries([3, 4, 5, 6].map(id => [id, { bed: id, location: 1, x: 0, y: 0 }])) };
    expect(removalShownPositions('bed', [7], location, parcels, { fields: {}, beds: allSaved })).toBeNull();
  });

  it('still places a new unsaved bed in free space after a removal', () => {
    // The fixture parcel is too full for a sixth bed, so this one leaves room.
    const roomy: Field = { ...nord, width_m: 20 };
    const before = { layout: getGraphicalBedLayout(roomy, fixtureBeds, {}, 90) };
    const pins = removalShownPositions('bed', [4], shown(fixtureBeds, {}, 90).location, [before], { fields: {}, beds: {} })!;
    const layouts = Object.fromEntries(pins.inferred_positions.map(pin => [pin.id, { bed: pin.id, location: 1, x: pin.x, y: pin.y }]));
    const fresh: Bed = { id: 9, field: 1, name: 'Neu', width_m: 1, length_m: 10 };
    const { bedRects: rects } = getGraphicalBedLayout(roomy, [...without(fixtureBeds, 4), fresh], layouts, 90);
    const { 4: removed, ...survivors } = byId(before.layout.bedRects);
    expect(removed).toBeDefined();
    expectSamePlaces(byId(rects), survivors);
    const placed = rects.find(rect => rect.id === 9)!;
    const overlaps = (a: Box, b: Box) => a.x < b.x + b.width - 0.01 && b.x < a.x + a.width - 0.01
      && a.y < b.y + b.height - 0.01 && b.y < a.y + a.height - 0.01;
    expect(rects.filter(rect => rect.id !== 9).some(rect => overlaps(rect, placed))).toBe(false);
  });

  it.each<GraphicalRotation>([0, 90, 180, 270])('keeps unsaved parcels and the site boundary in place at %s degrees', rotation => {
    const plots: Field[] = [
      { id: 1, name: 'A', location: 1, width_m: 10, length_m: 20 },
      { id: 2, name: 'B', location: 1, width_m: 8, length_m: 12 },
      { id: 3, name: 'C', location: 1, width_m: 6, length_m: 9 },
    ];
    const before = getSchematicLocationLayout(site, plots, {}, null, rotation, 1440, 900);
    const pins = removalShownPositions('field', [1], before, [], { fields: {}, beds: {} })!;
    expect(pins.inferred_positions.map(pin => pin.id)).toEqual([1, 2, 3]);
    expect(pins.location_boundary).toEqual(before.unsavedBoundaryOrigin);
    const layouts = Object.fromEntries(pins.inferred_positions
      .map(pin => [pin.id, { field: pin.id, location: 1, x: pin.x, y: pin.y }]));
    const after = getSchematicLocationLayout(site, plots.slice(1), layouts, pins.location_boundary!, rotation, 1440, 900);
    const { 1: removed, ...survivors } = byId(before.fieldViewModels);
    expect(removed).toBeDefined();
    expect(byId(after.fieldViewModels)).toEqual(survivors);
    expect(after.boundary).toEqual(before.boundary);
    // Without the saved positions the remaining parcels are arranged again.
    expect(byId(getSchematicLocationLayout(site, plots.slice(1), {}, null, rotation, 1440, 900).fieldViewModels))
      .not.toEqual(survivors);
    const undone = getSchematicLocationLayout(site, plots, layouts, pins.location_boundary!, rotation, 1440, 900);
    expect(undone.fieldViewModels).toEqual(before.fieldViewModels);
    expect(removalShownPositions('field', [1], undone, [], { fields: layouts, beds: {} })).toBeNull();
  });
});

describe('previewing edited dimensions (#1636)', () => {
  const edit = (kind: DimensionEdit['kind'], lengthM: number | null, widthM: number | null): DimensionEdit => ({
    kind, id: 1, locationId: 1, name: 'Plot', original: { lengthM: 10, widthM: 10 }, lengthM, widthM,
  });

  it('applies complete measurements to the edited area of that kind only', () => {
    const fields: Field[] = [field, { ...field, id: 2 }];
    const [edited, other] = withEditedDimensions(fields, 'field', edit('field', 12.5, 4));
    expect(edited).toMatchObject({ id: 1, length_m: 12.5, width_m: 4 });
    expect(other).toBe(fields[1]);
    expect(withEditedDimensions(fields, 'bed', edit('field', 12.5, 4))).toBe(fields);
    expect(withEditedDimensions([location], 'location', edit('location', 40, 30))[0])
      .toMatchObject({ length_m: 40, width_m: 30 });
  });

  it('counts a moved position or new measurements as a change', () => {
    expect(dimensionEditChanged(edit('field', 10, 10))).toBe(false);
    expect(dimensionEditChanged(edit('field', 10.5, 10))).toBe(true);
    expect(dimensionEditChanged({ ...edit('field', 10, 10), position: { x: 18, y: 0 } })).toBe(true);
  });

  it('reverts unsaved measurements and a moved position but keeps the selection', () => {
    const reverted = revertedDimensionEdit({ ...edit('field', 12, 8), position: { x: 18, y: 0 }, focusInputs: true });
    expect(dimensionEditChanged(reverted)).toBe(false);
    expect(reverted).toMatchObject({ kind: 'field', lengthM: 10, widthM: 10, position: null, focusInputs: true });
  });

  it('keeps the stored measurements while an entry is incomplete', () => {
    const fields: Field[] = [field];
    expect(withEditedDimensions(fields, 'field', edit('field', null, 4))).toBe(fields);
    expect(withEditedDimensions(fields, 'field', null)).toBe(fields);
  });
});

describe('in-bounds automatic placement and direct drawing (#2486)', () => {
  it.each<GraphicalRotation>([0, 90, 180, 270])(
    'places a new parcel inside an empty 20 × 15 m location with saved boundary at %s degrees',
    rotation => {
      const site20x15: Location = { id: 1, name: 'Hof', length_m: 20, width_m: 15 };
      const boundaryOrigin = { x: 10000, y: 10000 };
      const found = findFreeMetricPlacement({ width: 15, height: 20 }, { width: 4.5, height: 10.25 }, [], 0.75, rotation);
      expect(found).not.toBeNull();
      expect(found!.x).toBeGreaterThanOrEqual(0);
      expect(found!.y).toBeGreaterThanOrEqual(0);
      expect(found!.x + 4.5).toBeLessThanOrEqual(15 + 1e-7);
      expect(found!.y + 10.25).toBeLessThanOrEqual(20 + 1e-7);
      const draft: AreaDraft = {
        kind: 'field', locationId: 1, parentId: 1, name: 'esf', lengthM: 10.25, widthM: 4.5, position: null,
      };
      const [fieldsWithDraft, layouts] = withFieldDraft([], {}, draft, {
        x: boundaryOrigin.x + found!.x * 18, y: boundaryOrigin.y + found!.y * 18,
      });
      const scene = getSchematicLocationLayout(site20x15, fieldsWithDraft, layouts, boundaryOrigin, rotation, 1440, 900);
      const parcels = scene.fieldViewModels.map(rect => ({
        field: fieldsWithDraft.find(item => item.id === rect.id)!,
        rect,
        layout: getGraphicalBedLayout(fieldsWithDraft.find(item => item.id === rect.id)!, [], {}, rotation),
      }));
      const analysis = analyzeGraphicalGeometry(site20x15, scene.boundary, parcels, defaultLocationPathSpacing, rotation, null);
      expect(analysis.locationReport.issues).toEqual([]);
    },
  );

  it('prefers configured path spacing and falls back to tight non-overlapping space inside a parcel', () => {
    const existing = [{ rect: { x: 0, y: 0, width: 5, height: 10 }, isSibling: true }];
    // 10 m wide parcel with a 5 m bed on the left and 0.5 m path spacing: a 4 m bed gets the 0.5 m gap.
    const spaced = findFreeMetricPlacement({ width: 10, height: 10 }, { width: 4, height: 10 }, existing, 0.5, 0);
    expect(spaced).toEqual({ x: 5.5, y: 0 });
    // A 4.8 m bed cannot keep 0.5 m path spacing, yet fits cleanly without overlap at x = 5.
    const tight = findFreeMetricPlacement({ width: 10, height: 10 }, { width: 4.8, height: 10 }, existing, 0.5, 0);
    expect(tight).toEqual({ x: 5, y: 0 });
    // A 5.2 m bed cannot fit without overlapping or leaving bounds.
    expect(findFreeMetricPlacement({ width: 10, height: 10 }, { width: 5.2, height: 10 }, existing, 0.5, 0)).toBeNull();
  });

  it('preserves orientation and refuses oversized or full parents without adding an automatic fallback', () => {
    // 18 × 12 m fits in a 15 × 20 m parent only if rotated; orientation must be preserved.
    expect(findFreeMetricPlacement({ width: 15, height: 20 }, { width: 18, height: 12 }, [], 0.75, 90)).toBeNull();
    // Direct crop layouts block overlap without demanding sibling path spacing.
    const cropOnly = [{ rect: { x: 0, y: 0, width: 5, height: 10 }, isSibling: false }];
    expect(findFreeMetricPlacement({ width: 10, height: 10 }, { width: 5, height: 10 }, cropOnly, 0.5, 0))
      .toEqual({ x: 5, y: 0 });
    // Passing automaticPosition = null omits the virtual draft rectangle completely.
    const draft: AreaDraft = {
      kind: 'field', locationId: 1, parentId: 1, name: 'TooBig', lengthM: 25, widthM: 10, position: null,
    };
    const [fields, layouts] = withFieldDraft([field], {}, draft, null);
    expect(fields.some(item => item.id === DRAFT_AREA_ID)).toBe(false);
    expect(layouts[DRAFT_AREA_ID]).toBeUndefined();
    const bedDraft: AreaDraft = {
      kind: 'bed', locationId: 1, parentId: 1, name: 'TooBigBed', lengthM: 12, widthM: 2, position: null,
    };
    const [nextBeds, bedLayouts] = withBedDraft(beds, {}, bedDraft, null);
    expect(nextBeds.some(item => item.id === DRAFT_AREA_ID)).toBe(false);
    expect(bedLayouts[DRAFT_AREA_ID]).toBeUndefined();
  });

  it.each<[string, { x: number; y: number }, { x: number; y: number }, GraphicalRotation, { lengthM: number; widthM: number }]>([
    ['down-right at 90°', { x: 100, y: 100 }, { x: 208, y: 154 }, 90, { lengthM: 6, widthM: 3 }],
    ['up-left at 90°', { x: 208, y: 154 }, { x: 100, y: 100 }, 90, { lengthM: 6, widthM: 3 }],
    ['up-right at 0°', { x: 100, y: 154 }, { x: 208, y: 100 }, 0, { lengthM: 3, widthM: 6 }],
    ['down-left at 180°', { x: 208, y: 100 }, { x: 100, y: 154 }, 180, { lengthM: 3, widthM: 6 }],
    ['up-left at 270°', { x: 208, y: 154 }, { x: 100, y: 100 }, 270, { lengthM: 6, widthM: 3 }],
  ])('resolves live drawn rectangles dragged %s and clamps inside parent bounds', (_label, start, end, rotation, expected) => {
    const limit = { x: 50, y: 50, width: 360, height: 270 };
    const result = resolveDrawnAreaRect(start, end, limit, rotation);
    expect(result).not.toBeNull();
    expect(result!.lengthM).toBe(expected.lengthM);
    expect(result!.widthM).toBe(expected.widthM);
    expect(result!.rect.x).toBeGreaterThanOrEqual(limit.x);
    expect(result!.rect.y).toBeGreaterThanOrEqual(limit.y);
    expect(result!.rect.x + result!.rect.width).toBeLessThanOrEqual(limit.x + limit.width + 1e-7);
    expect(result!.rect.y + result!.rect.height).toBeLessThanOrEqual(limit.y + limit.height + 1e-7);
    // Dragging beyond the boundary clamps cleanly inside limit.
    const clamped = resolveDrawnAreaRect({ x: 320, y: 230 }, { x: 900, y: 900 }, limit, 90);
    expect(clamped).not.toBeNull();
    expect(clamped!.rect.x + clamped!.rect.width).toBeLessThanOrEqual(limit.x + limit.width + 1e-7);
    expect(clamped!.rect.y + clamped!.rect.height).toBeLessThanOrEqual(limit.y + limit.height + 1e-7);
    // Tiny drag below 0.1 m returns null.
    expect(resolveDrawnAreaRect({ x: 100, y: 100 }, { x: 100.5, y: 100.5 }, limit, 90)).toBeNull();
  });

  it('snaps drawn edges to sibling path spacing and bypasses snapping when disabled', () => {
    const limit = { x: 0, y: 0, width: 540, height: 360 };
    const neighbor = { id: 10, x: 200, y: 50, width: 90, height: 180, supportsMetricSpacing: true };
    // 50 cm path spacing = 9 px before neighbor.x = 200 -> target x = 191. Pointer at 188 snaps to 191.
    const snapped = resolveDrawnAreaRect({ x: 100, y: 50 }, { x: 188, y: 140 }, limit, 90, {
      enabled: true, thresholdPx: 14, zoom: 1, neighbors: [neighbor],
      spacing: { centimeters: 50, pixelsPerMeter: { x: 18, y: 18 } },
    });
    expect(snapped).not.toBeNull();
    expect(snapped!.guides.some(guide => guide.gapCm === 50)).toBe(true);
    expect(neighbor.x - (snapped!.rect.x + snapped!.rect.width)).toBeGreaterThanOrEqual(9 - 1e-6);
    // With snapping disabled (Shift bypass), no guides are produced.
    const free = resolveDrawnAreaRect({ x: 100, y: 50 }, { x: 188, y: 140 }, limit, 90, {
      enabled: false, thresholdPx: 14, zoom: 1, neighbors: [neighbor],
      spacing: { centimeters: 50, pixelsPerMeter: { x: 18, y: 18 } },
    });
    expect(free!.guides).toEqual([]);
  });
});

describe('unmeasured parcel placeholders (#2631)', () => {
  it('classifies all four placeholder states and returns null for measured parcels', () => {
    expect(getParcelPlaceholderState({ width_m: 10, length_m: 20, area_sqm: 200 })).toBeNull();
    expect(getParcelPlaceholderState({ width_m: null, length_m: null, area_sqm: null })).toEqual({
      kind: 'noDimensions', knownLengthM: null, knownWidthM: null, declaredAreaSqm: null,
    });
    expect(getParcelPlaceholderState({ width_m: null, length_m: 20, area_sqm: null })).toEqual({
      kind: 'missingWidth', knownLengthM: 20, knownWidthM: null, declaredAreaSqm: null,
    });
    expect(getParcelPlaceholderState({ width_m: 12, length_m: null, area_sqm: null })).toEqual({
      kind: 'missingLength', knownLengthM: null, knownWidthM: 12, declaredAreaSqm: null,
    });
    expect(getParcelPlaceholderState({ width_m: null, length_m: null, area_sqm: 450 })).toEqual({
      kind: 'areaOnly', knownLengthM: null, knownWidthM: null, declaredAreaSqm: 450,
    });
  });

  it('derives placeholder size across all five priority steps per axis', () => {
    const px = 18;
    // Step 1: both sides recorded -> exact metric
    expect(getSchematicFieldSize({ id: 1, name: 'M', location: 1, width_m: 10, length_m: 20 }))
      .toEqual({ width: 10 * px, height: 20 * px });

    // Step 2: one recorded side used on its axis; missing axis falls back to legacy when no area/beds
    const onlyLength = getSchematicFieldSize({ id: 2, name: 'L', location: 1, width_m: null, length_m: 20 });
    expect(onlyLength.height).toBeCloseTo(20 * px);
    expect(onlyLength.width).toBe(545);
    const onlyWidth = getSchematicFieldSize({ id: 3, name: 'W', location: 1, width_m: 12, length_m: null });
    expect(onlyWidth.width).toBeCloseTo(12 * px);
    expect(onlyWidth.height).toBe(176);

    // Step 3: declared area -> sqrt(area * r) and sqrt(area / r)
    const areaOnly = getSchematicFieldSize({ id: 4, name: 'A', location: 1, width_m: null, length_m: null, area_sqm: 450 });
    expect(areaOnly.height).toBeCloseTo(Math.sqrt(450 * PLACEHOLDER_PARCEL_ASPECT_RATIO) * px);
    expect(areaOnly.width).toBeCloseTo(Math.sqrt(450 / PLACEHOLDER_PARCEL_ASPECT_RATIO) * px);
    expect((areaOnly.width / px) * (areaOnly.height / px)).toBeCloseTo(450);

    // Step 4: bounding box of measured beds plus 2 m margin (including a 30 m² bed larger than the 176 px legacy frame)
    const bigBed: Bed = { id: 10, field: 5, name: '30m2', width_m: 3, length_m: 10 };
    const noDims: Field = { id: 5, name: 'Empty', location: 1, width_m: null, length_m: null };
    const sizedFromBed = getSchematicFieldSize(noDims, [bigBed]);
    expect(sizedFromBed.width).toBeCloseTo((3 + PLACEHOLDER_BED_MARGIN_M) * px);
    expect(sizedFromBed.height).toBeCloseTo((10 + PLACEHOLDER_BED_MARGIN_M) * px);
    expect(sizedFromBed.height).toBeGreaterThan(176);

    // Step 5: no dimensions, no area, no measured beds -> existing fixed legacy size
    expect(getSchematicFieldSize(noDims, [])).toEqual({ width: 545, height: 176 });
  });

  it('keeps a measured bed larger than the legacy frame fully inside the placeholder at all rotations', () => {
    const noDims: Field = { id: 5, name: 'Unmeasured', location: 1, width_m: null, length_m: null };
    const bigBed: Bed = { id: 10, field: 5, name: '30m2', width_m: 2, length_m: 15 };
    for (const rotation of [0, 90, 180, 270] as GraphicalRotation[]) {
      const layout = getGraphicalBedLayout(noDims, [bigBed], {}, rotation);
      const [bed] = layout.bedRects;
      expect(bed.x).toBeGreaterThanOrEqual(0);
      expect(bed.y).toBeGreaterThanOrEqual(0);
      expect(bed.x + bed.width).toBeLessThanOrEqual(layout.usableArea.width + 1e-6);
      expect(bed.y + bed.height).toBeLessThanOrEqual(layout.usableArea.height + 1e-6);
    }
  });

  it('expands an area-only placeholder when a measured bed is longer than the derived side and preserves saved bed coordinates', () => {
    const smallArea: Field = { id: 6, name: 'SmallArea', location: 1, width_m: null, length_m: null, area_sqm: 25 };
    const longBed: Bed = { id: 11, field: 6, name: 'Long', width_m: 1.5, length_m: 12 };
    const saved = { 11: { bed: 11, location: 1, x: 40, y: 30, version: 1 } };
    const layout = getGraphicalBedLayout(smallArea, [longBed], saved, 90);
    const [bed] = layout.bedRects;
    expect(bed.x).toBeGreaterThanOrEqual(0);
    expect(bed.y).toBeGreaterThanOrEqual(0);
    expect(bed.x + bed.width).toBeLessThanOrEqual(layout.usableArea.width + 1e-6);
    expect(bed.y + bed.height).toBeLessThanOrEqual(layout.usableArea.height + 1e-6);
    // Saved bed position is never mutated and round-trips cleanly back to legacy coordinates.
    expect(saved[11]).toEqual({ bed: 11, location: 1, x: 40, y: 30, version: 1 });
    const roundTrip = rotateRectBetweenSizes(bed, layout.usableArea, layout.storedUsableArea, 270);
    expect(roundTrip.x).toBeCloseTo(40);
    expect(roundTrip.y).toBeCloseTo(30);
  });

  it('produces no geometry warning for unmeasured placeholder parcels', () => {
    const unmeasured: Field = { id: 7, name: 'Placeholder', location: 1, width_m: null, length_m: null };
    const scene = getSchematicLocationLayout(location, [unmeasured], {}, { x: 0, y: 0 }, 90, 1440, 900);
    const parcelEntry = {
      field: unmeasured,
      rect: scene.fieldViewModels[0],
      layout: getGraphicalBedLayout(unmeasured, [], {}, 90),
    };
    const analysis = analyzeGraphicalGeometry(location, scene.boundary, [parcelEntry], defaultLocationPathSpacing, 90, null);
    expect(analysis.locationReport.issues).toEqual([]);
    expect(analysis.parcelReports.get(7)?.issues).toEqual([]);
  });
});

describe('automatic bed arrangement without stacking (#2478)', () => {
  const makeBeds = (specs: ReadonlyArray<[number, number]>, fieldId = 1): Bed[] =>
    specs.map(([width_m, length_m], index) => ({
      id: 100 + index,
      field: fieldId,
      name: `Bed ${index + 1}`,
      width_m,
      length_m,
    }));

  const fourBeds = makeBeds([[1.2, 5], [1.2, 5], [1.2, 5], [1.2, 5]]);

  const expectNoOverlapsInside = (
    bedRects: ReadonlyArray<{ id: number; x: number; y: number; width: number; height: number }>,
    bounds: { width: number; height: number },
  ) => {
    for (const rect of bedRects) {
      expect(rect.x).toBeGreaterThanOrEqual(-1e-6);
      expect(rect.y).toBeGreaterThanOrEqual(-1e-6);
      expect(rect.x + rect.width).toBeLessThanOrEqual(bounds.width + 1e-6);
      expect(rect.y + rect.height).toBeLessThanOrEqual(bounds.height + 1e-6);
    }
    for (let i = 0; i < bedRects.length; i += 1) {
      for (let j = i + 1; j < bedRects.length; j += 1) {
        expect(rectsOverlap(bedRects[i], bedRects[j], -1e-6)).toBe(false);
      }
    }
  };

  it.each([
    [8, 8],
    [8, 10],
    [9, 8],
  ])('places four 1.2 × 5 m beds without overlap or warnings in a %s × %s m parcel', (width_m, length_m) => {
    const plot: Field = { id: 1, name: 'Plot', location: 1, width_m, length_m };
    const layout = getGraphicalBedLayout(plot, fourBeds, {}, 0);
    expectNoOverlapsInside(layout.bedRects, layout.usableArea);
    const analysis = analyzeGraphicalGeometry(
      { id: 1, name: 'Farm', width_m: 30, length_m: 30 },
      null,
      [{ field: plot, rect: { id: 1, x: 0, y: 0, width: layout.usableArea.width, height: layout.usableArea.height }, layout }],
      defaultLocationPathSpacing,
      0,
      null,
    );
    expect(analysis.parcelReports.get(1)?.issues).toEqual([]);
  });

  it.each<[string, ReadonlyArray<[number, number]>]>([
    ['tall bed first', [[1.2, 10], [1.2, 5], [1.2, 5], [1.2, 5], [1.2, 5]]],
    ['tall bed last', [[1.2, 5], [1.2, 5], [1.2, 5], [1.2, 5], [1.2, 10]]],
  ])('places one 1.2 × 10 m and four 1.2 × 5 m beds without overlap or warnings in a 6 × 12 m parcel (%s)', (_label, specs) => {
    const plot: Field = { id: 1, name: 'Plot', location: 1, width_m: 6, length_m: 12 };
    const layout = getGraphicalBedLayout(plot, makeBeds(specs), {}, 0);
    expectNoOverlapsInside(layout.bedRects, layout.usableArea);
    const analysis = analyzeGraphicalGeometry(
      { id: 1, name: 'Farm', width_m: 30, length_m: 30 },
      null,
      [{ field: plot, rect: { id: 1, x: 0, y: 0, width: layout.usableArea.width, height: layout.usableArea.height }, layout }],
      defaultLocationPathSpacing,
      0,
      null,
    );
    expect(analysis.parcelReports.get(1)?.issues).toEqual([]);
  });

  it.each([
    [10, 6],
    [10, 8],
    [12, 6],
    [12, 8],
    [8, 12],
  ])('keeps four 1.2 × 5 m beds non-overlapping in a %s × %s m parcel', (width_m, length_m) => {
    const plot: Field = { id: 1, name: 'Plot', location: 1, width_m, length_m };
    const layout = getGraphicalBedLayout(plot, fourBeds, {}, 0);
    expectNoOverlapsInside(layout.bedRects, layout.usableArea);
  });

  it('keeps saved bed positions authoritative and unchanged while avoiding overlap for unplaced beds', () => {
    const plot: Field = { id: 1, name: 'Plot', location: 1, width_m: 8, length_m: 8 };
    const saved = { 100: { bed: 100, location: 1, x: 5, y: 5, version: 1 } };
    const layout = getGraphicalBedLayout(plot, fourBeds, saved, 0);
    const savedRect = layout.bedRects.find(rect => rect.id === 100)!;
    expect(savedRect.x / layout.pixelsPerMeter!.x).toBeCloseTo(saved[100].x / layout.storedPixelsPerMeter!.x);
    expect(savedRect.y / layout.pixelsPerMeter!.y).toBeCloseTo(saved[100].y / layout.storedPixelsPerMeter!.y);
    expectNoOverlapsInside(layout.bedRects, layout.usableArea);
  });

  it('handles truly oversized or impossible parcels gracefully without crashing', () => {
    const tinyPlot: Field = { id: 1, name: 'Tiny', location: 1, width_m: 2, length_m: 2 };
    const hugeBeds = makeBeds([[2, 2], [2, 2], [2, 2]]);
    const layout = getGraphicalBedLayout(tinyPlot, hugeBeds, {}, 0);
    expect(layout.bedRects).toHaveLength(3);
    for (const rect of layout.bedRects) {
      expect(Number.isFinite(rect.x)).toBe(true);
      expect(Number.isFinite(rect.y)).toBe(true);
    }

    const oversizedPlot: Field = { id: 2, name: 'Small', location: 1, width_m: 3, length_m: 3 };
    const oversizedBed = makeBeds([[5, 5], [1, 1]], 2);
    const oversizedLayout = getGraphicalBedLayout(oversizedPlot, oversizedBed, {}, 0);
    expect(oversizedLayout.bedRects).toHaveLength(2);
    for (const rect of oversizedLayout.bedRects) {
      expect(Number.isFinite(rect.x)).toBe(true);
      expect(Number.isFinite(rect.y)).toBe(true);
    }
  });
});
