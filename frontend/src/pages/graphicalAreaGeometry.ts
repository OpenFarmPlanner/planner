import type { BedLayoutEntry, FieldLayoutEntry, LocationBoundaryOrigin, LocationLayoutsResponse } from '../api/api';
import type { Bed, Field, Location, LocationPathSpacing } from '../api/types';
import { calculateMetricCoverage, validateAreaGeometry, type AreaFootprint, type GeometryIssue, type MetricCoverage, type MetricRect } from '../components/hierarchy/utils/growingAreaGeometry';
import {
  DEFAULT_STAGE_HEIGHT, LOCATION_FIELD_GAP, LOCATION_LAYOUT_PADDING, WORKSPACE_MIN_HEIGHT, WORKSPACE_MIN_WIDTH,
  FIELD_WORLD_BASE_WIDTH, FIELD_WORLD_MAX_WIDTH, FIELD_WORLD_MIN_HEIGHT, FIELD_WORLD_MIN_WIDTH,
  FIELD_WORLD_PX_PER_METER, FIELD_WORLD_SCALE_FACTOR, getFieldUsableArea, getFitViewportPadding,
  type BedViewModel, type Point, type RectViewModel,
} from './graphicalFieldsGeometry';
import {
  arrangeFieldRects, clampInsideParent, DEFAULT_PLACEMENT_SPACING, getBedRectSizeWithinField,
  getFieldRectSize, getLocationBoundaryRect, initialAutoLayout, isGraphicalLengthHorizontal,
  placeFieldRects, rotateRect, turnRotation,
  type GraphicalRotation, type Rect, type RectSize,
} from './graphicalLayoutUtils';
import { getContentBoundsFromRects } from './graphicalViewport';

export interface GeometryPreview {
  type: 'field' | 'bed';
  id: number;
  locationId: number;
  position: Point;
}

export function getGraphicalFreeRects(coverage: MetricCoverage | undefined, origin: Point, scale: Point): Rect[] {
  return (coverage?.freeRects ?? []).map(rect => ({
    x: origin.x + rect.x * scale.x,
    y: origin.y + rect.y * scale.y,
    width: rect.width * scale.x,
    height: rect.height * scale.y,
  }));
}

export type ParcelPlaceholderKind = 'noDimensions' | 'missingWidth' | 'missingLength' | 'areaOnly';

export interface ParcelPlaceholderState {
  kind: ParcelPlaceholderKind;
  knownLengthM: number | null;
  knownWidthM: number | null;
  declaredAreaSqm: number | null;
}

/** Approximate aspect ratio `r` for area-only placeholders: length = sqrt(area * r), width = sqrt(area / r). */
export const PLACEHOLDER_PARCEL_ASPECT_RATIO = 1.5;
/** Margin added around the bounding box of measured beds on a placeholder parcel (metres per axis). */
export const PLACEHOLDER_BED_MARGIN_M = 2;

function positiveFinite(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function getParcelPlaceholderState(
  field: {
    width_m?: number | string | null;
    length_m?: number | string | null;
    area_sqm?: number | string | null;
  },
): ParcelPlaceholderState | null {
  const knownWidthM = positiveFinite(field.width_m);
  const knownLengthM = positiveFinite(field.length_m);
  if (knownWidthM !== null && knownLengthM !== null) return null;
  const declaredAreaSqm = positiveFinite(field.area_sqm);
  if (knownLengthM !== null) {
    return { kind: 'missingWidth', knownLengthM, knownWidthM: null, declaredAreaSqm };
  }
  if (knownWidthM !== null) {
    return { kind: 'missingLength', knownLengthM: null, knownWidthM, declaredAreaSqm };
  }
  if (declaredAreaSqm !== null) {
    return { kind: 'areaOnly', knownLengthM: null, knownWidthM: null, declaredAreaSqm };
  }
  return { kind: 'noDimensions', knownLengthM: null, knownWidthM: null, declaredAreaSqm: null };
}

function measuredSize(area: Pick<Field, 'width_m' | 'length_m'>, rotation: GraphicalRotation): RectSize | null {
  const width = positiveFinite(area.width_m);
  const height = positiveFinite(area.length_m);
  if (width === null || height === null) return null;
  return isGraphicalLengthHorizontal(rotation) ? { width: height, height: width } : { width, height };
}

export function getMeasuredArea(area: Pick<Field, 'width_m' | 'length_m'>): number | null {
  const size = measuredSize(area, 0);
  return size ? size.width * size.height : null;
}

function legacyUsableArea(field: Field): Rect {
  const frame = getFieldRectSize(field, FIELD_WORLD_PX_PER_METER, {
    baseWidth: FIELD_WORLD_BASE_WIDTH,
    minWidth: FIELD_WORLD_MIN_WIDTH,
    maxWidth: FIELD_WORLD_MAX_WIDTH,
    minHeight: FIELD_WORLD_MIN_HEIGHT,
    scaleFactor: FIELD_WORLD_SCALE_FACTOR,
  });
  return getFieldUsableArea(frame);
}

/** How many units of a saved bed position make a metre, which depends on the parcel's size. */
export function storedBedUnitsPerMeter(field: Field): Point | null {
  const meters = measuredSize(field, 0);
  if (!meters) return null;
  const usable = legacyUsableArea(field);
  return { x: usable.width / meters.width, y: usable.height / meters.height };
}

function sizeInWorld(meters: RectSize): RectSize {
  return { width: meters.width * FIELD_WORLD_PX_PER_METER, height: meters.height * FIELD_WORLD_PX_PER_METER };
}

function measuredBedPlaceholderBounds(
  beds: readonly Bed[],
  savedLayouts: Readonly<Record<number, BedLayoutEntry>>,
  storedUsableArea: Rect,
): { width: number; height: number; minContainWidth: number; minContainHeight: number } | null {
  const entries: Array<{ width: number; height: number; saved?: BedLayoutEntry }> = [];
  for (const bed of beds) {
    const saved = bed.id !== undefined ? savedLayouts[bed.id] : undefined;
    const dimensions = saved?.runs_across_parcel
      ? { ...bed, length_m: bed.width_m, width_m: bed.length_m } : bed;
    const bedMeters = measuredSize(dimensions, 0);
    if (!bedMeters) continue;
    entries.push({ ...sizeInWorld(bedMeters), saved });
  }
  if (!entries.length) return null;

  const marginPx = PLACEHOLDER_BED_MARGIN_M * FIELD_WORLD_PX_PER_METER;
  const targetAspect = storedUsableArea.height / Math.max(1, storedUsableArea.width);
  const arranged = arrangeFieldRects(entries, targetAspect, DEFAULT_PLACEMENT_SPACING);
  const boxedWidth = arranged.width + marginPx;
  const boxedHeight = arranged.height + marginPx;
  let minContainWidth = boxedWidth;
  let minContainHeight = boxedHeight;

  for (const entry of entries) {
    if (!entry.saved) continue;
    if (entry.saved.x >= 0 && entry.saved.x < storedUsableArea.width && storedUsableArea.width > 0) {
      const remainingFraction = Math.max(0.1, 1 - entry.saved.x / storedUsableArea.width);
      minContainWidth = Math.max(minContainWidth, Math.ceil(entry.width / remainingFraction));
    }
    if (entry.saved.y >= 0 && entry.saved.y < storedUsableArea.height && storedUsableArea.height > 0) {
      const remainingFraction = Math.max(0.1, 1 - entry.saved.y / storedUsableArea.height);
      minContainHeight = Math.max(minContainHeight, Math.ceil(entry.height / remainingFraction));
    }
  }

  return { width: boxedWidth, height: boxedHeight, minContainWidth, minContainHeight };
}

export function getSchematicFieldSize(
  field: Field,
  beds: readonly Bed[] = [],
  savedBedLayouts: Readonly<Record<number, BedLayoutEntry>> = {},
): RectSize {
  const meters = measuredSize(field, 0);
  if (meters) return sizeInWorld(meters);

  const legacy = legacyUsableArea(field);
  const knownWidthM = positiveFinite(field.width_m);
  const knownLengthM = positiveFinite(field.length_m);
  const declaredAreaSqm = positiveFinite(field.area_sqm);
  const bedBounds = measuredBedPlaceholderBounds(beds, savedBedLayouts, legacy);

  let width: number;
  if (knownWidthM !== null) {
    width = knownWidthM * FIELD_WORLD_PX_PER_METER;
  } else if (declaredAreaSqm !== null) {
    const derivedWidthM = knownLengthM !== null
      ? declaredAreaSqm / knownLengthM
      : Math.sqrt(declaredAreaSqm / PLACEHOLDER_PARCEL_ASPECT_RATIO);
    width = derivedWidthM * FIELD_WORLD_PX_PER_METER;
  } else if (bedBounds !== null) {
    width = bedBounds.width;
  } else {
    width = legacy.width;
  }

  let height: number;
  if (knownLengthM !== null) {
    height = knownLengthM * FIELD_WORLD_PX_PER_METER;
  } else if (declaredAreaSqm !== null) {
    const derivedLengthM = knownWidthM !== null
      ? declaredAreaSqm / knownWidthM
      : Math.sqrt(declaredAreaSqm * PLACEHOLDER_PARCEL_ASPECT_RATIO);
    height = derivedLengthM * FIELD_WORLD_PX_PER_METER;
  } else if (bedBounds !== null) {
    height = bedBounds.height;
  } else {
    height = legacy.height;
  }

  if (bedBounds !== null) {
    width = Math.max(width, bedBounds.minContainWidth);
    height = Math.max(height, bedBounds.minContainHeight);
  }

  return { width, height };
}

export function getGraphicalBedLayout(
  field: Field,
  beds: readonly Bed[],
  savedLayouts: Readonly<Record<number, BedLayoutEntry>>,
  rotation: GraphicalRotation,
) {
  const storedUsableArea = legacyUsableArea(field);
  const unrotated = getSchematicFieldSize(field, beds, savedLayouts);
  const usableArea = rotateRect({ ...unrotated, x: 0, y: 0 }, unrotated, rotation);
  const scaleX = unrotated.width / storedUsableArea.width;
  const scaleY = unrotated.height / storedUsableArea.height;
  const storedPixelsPerMeter = storedBedUnitsPerMeter(field);
  const fieldMeters = measuredSize(field, rotation);
  const pixelsPerMeter = fieldMeters ? { x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER } : null;
  const sizes = new Map<number, RectSize>();
  const storedSizes = new Map<number, RectSize>();
  const missing: number[] = [];
  const occupied: Rect[] = [];
  for (const bed of beds) {
    if (bed.id === undefined) continue;
    const saved = savedLayouts[bed.id];
    const dimensions = saved?.runs_across_parcel
      ? { ...bed, length_m: bed.width_m, width_m: bed.length_m } : bed;
    const bedMeters = measuredSize(dimensions, 0);
    const storedSize = getBedRectSizeWithinField(dimensions, field, storedUsableArea);
    const size = bedMeters ? sizeInWorld(bedMeters)
      : { width: storedSize.width * scaleX, height: storedSize.height * scaleY };
    const packingSize = storedPixelsPerMeter || !bedMeters ? storedSize
      : { width: size.width / scaleX, height: size.height / scaleY };
    sizes.set(bed.id, size);
    storedSizes.set(bed.id, packingSize);
    if (saved) occupied.push({ x: saved.x, y: saved.y, ...packingSize });
    else missing.push(bed.id);
  }
  // Retain the inferred offsets for existing measured parcels as well.
  const arranged = initialAutoLayout(
    missing, storedSizes, storedUsableArea, DEFAULT_PLACEMENT_SPACING, occupied, DEFAULT_PLACEMENT_SPACING,
  );
  const bedRects: BedViewModel[] = beds.flatMap(bed => {
    if (bed.id === undefined) return [];
    const size = sizes.get(bed.id)!;
    // A subsequent resize may leave the saved position outside the usable area.
    // Keep that position visible so the warning names the actual footprint.
    const storedPosition = savedLayouts[bed.id] ?? clampInsideParent(
      arranged.get(bed.id) ?? { x: 10, y: 10 }, storedSizes.get(bed.id)!, storedUsableArea,
    );
    // Convert the old unrotated inner-frame offsets before rotating.
    const position = { x: storedPosition.x * scaleX, y: storedPosition.y * scaleY };
    const rect = rotateRect({ ...position, ...size }, unrotated, rotation);
    return [{ ...rect, id: bed.id, name: bed.name, area: Number(bed.area_sqm ?? 0),
      supportsMetricSpacing: measuredSize(bed, rotation) !== null,
      placementRotation: savedLayouts[bed.id]?.runs_across_parcel ? turnRotation(rotation, 1) : rotation }];
  });
  return { usableArea, storedUsableArea, fieldMeters, pixelsPerMeter, storedPixelsPerMeter, bedRects };
}

type GraphicalBedLayout = ReturnType<typeof getGraphicalBedLayout>;

export interface GraphicalParcel {
  field: Field;
  rect: RectViewModel;
  layout: GraphicalBedLayout;
}

export function getBedWorldRect(parcel: GraphicalParcel, bed: BedViewModel, preview: GeometryPreview | null = null): Rect {
  const field = previewPosition(parcel.rect, preview, 'field');
  const position = previewPosition(bed, preview, 'bed');
  return { width: bed.width, height: bed.height,
    x: field.x + parcel.layout.usableArea.x + position.x,
    y: field.y + parcel.layout.usableArea.y + position.y };
}

export function previewPosition(rect: RectViewModel, preview: GeometryPreview | null, type: GeometryPreview['type']): Point {
  return preview?.type === type && preview.id === rect.id ? preview.position : rect;
}

function getLocationMetricGeometry(
  location: Location,
  boundary: Rect | null,
  parcels: readonly Pick<GraphicalParcel, 'field' | 'rect'>[],
  rotation: GraphicalRotation,
  preview: GeometryPreview | null,
) {
  const locationMeters = measuredSize(location, rotation);
  const bounds: MetricRect | null = boundary && locationMeters ? { x: 0, y: 0, ...locationMeters } : null;
  const origin = boundary ?? { x: 0, y: 0 };
  const footprints = parcels.map<AreaFootprint>(({ field, rect }) => {
    const size = rect.supportsMetricSpacing ? measuredSize(field, rotation) : null;
    const position = previewPosition(rect, preview, 'field');
    return {
      id: rect.id,
      rect: size ? { x: (position.x - origin.x) / FIELD_WORLD_PX_PER_METER,
        y: (position.y - origin.y) / FIELD_WORLD_PX_PER_METER, ...size } : null,
    };
  });
  return { bounds, footprints };
}

function getParcelMetricGeometry(layout: GraphicalBedLayout, preview: GeometryPreview | null) {
  const bounds: MetricRect | null = layout.fieldMeters ? { x: 0, y: 0, ...layout.fieldMeters } : null;
  const scale = layout.pixelsPerMeter;
  const footprints = layout.bedRects.map<AreaFootprint>(bed => {
    const position = previewPosition(bed, preview, 'bed');
    return {
      id: bed.id,
      rect: bed.supportsMetricSpacing && scale && scale.x > 0 && scale.y > 0
        ? { x: position.x / scale.x, y: position.y / scale.y, width: bed.width / scale.x, height: bed.height / scale.y }
        : null,
    };
  });
  return { bounds, footprints };
}

/** Use the same automatic packing frame whether the canvas is mounted or not. */
export function readParcelPackingSize(): RectSize {
  return { width: window.innerWidth, height: window.innerHeight };
}

export function getSchematicLocationLayout(
  location: Location,
  fields: readonly Field[],
  savedPositions: Readonly<Record<number, FieldLayoutEntry>>,
  savedBoundaryOrigin: LocationBoundaryOrigin | null,
  rotation: GraphicalRotation,
  stageWidth: number,
  stageHeight: number,
  beds: readonly Bed[] = [],
  savedBedLayouts: Readonly<Record<number, BedLayoutEntry>> = {},
) {
  const bedsByField = new Map<number, Bed[]>();
  for (const bed of beds) {
    if (bed.field === undefined || bed.field === null) continue;
    const list = bedsByField.get(bed.field);
    if (list) list.push(bed);
    else bedsByField.set(bed.field, [bed]);
  }
  const sizedFields = fields.map(field => ({
    field,
    ...getSchematicFieldSize(field, field.id !== undefined ? bedsByField.get(field.id) : undefined, savedBedLayouts),
  }));
  const fitPadding = getFitViewportPadding(stageWidth, stageHeight);
  const arrangement = arrangeFieldRects(
    sizedFields,
    // Pack for the default quarter turn; later rotations preserve this arrangement.
    Math.max(1, stageHeight - fitPadding.top - fitPadding.bottom) /
      Math.max(1, stageWidth - fitPadding.left - fitPadding.right),
    LOCATION_FIELD_GAP,
  );
  const originX = Math.max(LOCATION_LAYOUT_PADDING, Math.round(WORKSPACE_MIN_WIDTH / 2 - arrangement.width / 2));
  const originY = Math.max(LOCATION_LAYOUT_PADDING, Math.round(WORKSPACE_MIN_HEIGHT / 2 - arrangement.height / 2));
  const defaultFieldRects = sizedFields.map((entry, index) => ({
    ...entry, defaultX: originX + arrangement.positions[index].x, defaultY: originY + arrangement.positions[index].y,
  }));
  const fieldsContentSize = {
    width: Math.max(WORKSPACE_MIN_WIDTH, ...defaultFieldRects.map(rect => rect.width + rect.defaultX + LOCATION_LAYOUT_PADDING)),
    height: Math.max(WORKSPACE_MIN_HEIGHT, DEFAULT_STAGE_HEIGHT, originY + arrangement.height + LOCATION_LAYOUT_PADDING),
  };
  // A narrow viewport must not move a saved parcel into the site's boundary.
  for (const rect of defaultFieldRects) {
    const saved = savedPositions[rect.field.id!];
    if (!saved) continue;
    fieldsContentSize.width = Math.max(fieldsContentSize.width, saved.x + rect.width);
    fieldsContentSize.height = Math.max(fieldsContentSize.height, saved.y + rect.height);
  }
  const storedFieldRects = placeFieldRects(defaultFieldRects, savedPositions, fieldsContentSize);
  const storedFieldBounds = getContentBoundsFromRects(storedFieldRects);
  const sceneOrigin = savedBoundaryOrigin ?? (storedFieldBounds
    ? { x: storedFieldBounds.minX, y: storedFieldBounds.minY } : { x: originX, y: originY });
  const storedBoundary = getLocationBoundaryRect(
    location,
    FIELD_WORLD_PX_PER_METER,
    sceneOrigin,
  );
  const storedContentSize = {
    width: Math.max(fieldsContentSize.width, storedBoundary ? storedBoundary.x + storedBoundary.width + LOCATION_LAYOUT_PADDING : 0),
    height: Math.max(fieldsContentSize.height, storedBoundary ? storedBoundary.y + storedBoundary.height + LOCATION_LAYOUT_PADDING : 0),
  };
  const rotatedContent = rotateRect({ x: 0, y: 0, ...storedContentSize }, storedContentSize, rotation);
  const metricFieldIds = new Set(sizedFields
    .filter(rect => measuredSize(rect.field, 0) !== null)
    .map(rect => rect.field.id));
  const fieldViewModels = storedFieldRects.map(rect => ({
    ...rotateRect(rect, storedContentSize, rotation),
    supportsMetricSpacing: metricFieldIds.has(rect.id),
  }));
  return {
    location, defaultFieldRects, fieldViewModels, rotation,
    sceneOrigin, storedContentSize,
    boundary: storedBoundary ? rotateRect(storedBoundary, storedContentSize, rotation) : null,
    unsavedBoundaryOrigin: storedBoundary && !savedBoundaryOrigin ? { x: storedBoundary.x, y: storedBoundary.y } : null,
    contentWidth: rotatedContent.width,
    contentHeight: rotatedContent.height,
  };
}

export function getSavedLocationCoverage(location: Location, fields: readonly Field[], layouts: LocationLayoutsResponse) {
  const positions = Object.fromEntries(layouts.field_layouts.map(layout => [layout.field, layout]));
  const locationFields = fields.filter(field => field.id !== undefined && field.id > 0 && field.location === location.id);
  const layout = getSchematicLocationLayout(
    location, locationFields, positions, layouts.location_boundary ?? null, 0, WORKSPACE_MIN_WIDTH, WORKSPACE_MIN_HEIGHT,
  );
  // An auto-placed parcel is unambiguous only when it is the sole parcel
  // and the boundary is anchored to it. Other positions can depend on the canvas.
  const anchoredToOnlyParcel = locationFields.length === 1 && !layouts.location_boundary;
  const fieldsById = new Map(locationFields.map(field => [field.id, field]));
  const parcels = layout.fieldViewModels.map(rect => ({
    field: fieldsById.get(rect.id)!,
    rect: { ...rect, supportsMetricSpacing: rect.supportsMetricSpacing && (anchoredToOnlyParcel || Boolean(positions[rect.id])) },
  }));
  const { bounds, footprints } = getLocationMetricGeometry(location, layout.boundary, parcels, 0, null);
  return calculateMetricCoverage(bounds, footprints);
}

export function getSavedParcelCoverage(field: Field, beds: readonly Bed[], layouts: LocationLayoutsResponse) {
  const bedLayouts = Object.fromEntries(layouts.bed_layouts.map(layout => [layout.bed, layout]));
  const layout = getGraphicalBedLayout(field, beds, bedLayouts, 0);
  const { bounds, footprints } = getParcelMetricGeometry(layout, null);
  return calculateMetricCoverage(bounds, footprints);
}

export interface GraphicalGeometryAnalysis {
  locationReport: ReturnType<typeof validateAreaGeometry>;
  parcelReports: Map<number, ReturnType<typeof validateAreaGeometry>>;
}

export function analyzeGraphicalGeometry(
  location: Location,
  boundary: Rect | null,
  parcels: readonly GraphicalParcel[],
  spacing: LocationPathSpacing,
  rotation: GraphicalRotation,
  drag: GeometryPreview | null,
  includeFreeRects = false,
  saved?: Partial<GraphicalGeometryAnalysis>,
): GraphicalGeometryAnalysis {
  const preview = drag?.locationId === location.id ? drag : null;
  let locationReport = preview?.type !== 'field' ? saved?.locationReport : undefined;
  if (!locationReport) {
    const { bounds, footprints } = getLocationMetricGeometry(location, boundary, parcels, rotation, preview);
    locationReport = validateAreaGeometry(bounds, footprints, spacing.parcel_path_spacing_cm / 100, includeFreeRects);
  }
  const parcelReports = new Map(parcels.map(({ rect, layout }) => {
    const movingBed = preview?.type === 'bed' && layout.bedRects.some(bed => bed.id === preview.id);
    const previous = movingBed ? undefined : saved?.parcelReports?.get(rect.id);
    if (previous) return [rect.id, previous] as const;
    const { bounds, footprints } = getParcelMetricGeometry(layout, preview);
    return [rect.id, validateAreaGeometry(bounds, footprints, spacing.bed_path_spacing_cm / 100, includeFreeRects)] as const;
  }));
  return { locationReport, parcelReports };
}

export type OutlineKind = 'outside' | 'overlap' | 'shortGap';

const severity: Record<OutlineKind, number> = { shortGap: 0, overlap: 1, outside: 2 };

export function getGeometryOutlines(issues: readonly GeometryIssue[]): Map<number, OutlineKind> {
  const result = new Map<number, OutlineKind>();
  for (const issue of issues) {
    if (issue.kind === 'noPathSpace') continue;
    const ids = issue.kind === 'outside' ? [issue.id] : issue.ids;
    for (const id of ids) {
      const current = result.get(id);
      if (current === undefined || severity[issue.kind] > severity[current]) result.set(id, issue.kind);
    }
  }
  return result;
}
