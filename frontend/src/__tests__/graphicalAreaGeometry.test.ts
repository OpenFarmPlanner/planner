import type { Bed, Field, Location, LocationLayoutsResponse } from '../api/types';
import { alpha, createTheme } from '@mui/material/styles';
import { freeAreaColor } from '../components/hierarchy/utils/freeAreaColors';
import { defaultLocationPathSpacing } from '../components/hierarchy/utils/locationPathSpacing';
import { analyzeGraphicalGeometry, getGraphicalBedLayout, getSavedLocationCoverage, getSavedParcelCoverage, getSchematicFieldSize, getSchematicLocationLayout } from '../pages/graphicalAreaGeometry';
import { rotateRect, rotateRectBetweenSizes, type GraphicalRotation } from '../pages/graphicalLayoutUtils';
import { canvasToStem, stemToCanvas } from '../pages/individualPlantGeometry';
import {
  dimensionEditChanged, revertedDimensionEdit, unsavedBedPositions, unsavedFieldPositions, withBedDraft, withEditedDimensions, withFieldDraft,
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
    const scene = getSchematicLocationLayout(location, [narrow, broad, approximate], {}, { x: 0, y: 0 }, rotation, 1440, 900);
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
