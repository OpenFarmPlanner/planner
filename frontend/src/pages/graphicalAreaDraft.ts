import type {
  AreaRemovalGraphicLayout, Bed, BedLayoutEntry, Field, FieldLayoutEntry, GeometryEditMatch, Location,
} from '../api/types';
import {
  emptyDraftHistory, recordDraftStep, redoDraftStep, undoDraftStep, type DraftHistory,
} from './draftHistory';
import type { getGraphicalBedLayout, getSchematicLocationLayout, GraphicalParcel } from './graphicalAreaGeometry';
import type { Point } from './graphicalFieldsGeometry';
import { rotateRect, rotateRectBetweenSizes, type GraphicalRotation } from './graphicalLayoutUtils';

/**
 * A parcel or bed being created in Graphic (#1635). It joins the layout model
 * as a virtual area, so it renders, snaps and gets the overlap and boundary
 * warnings of a real one before anything is saved.
 */
export const DRAFT_AREA_ID = -1;

export interface AreaDraft {
  kind: 'field' | 'bed';
  locationId: number;
  /** The location of a new parcel, the parcel of a new bed. */
  parentId: number;
  name: string;
  lengthM: number | null;
  widthM: number | null;
  /** Stored-frame position once moved; null keeps the automatic free placement. */
  position: Point | null;
}

/** The length and width of an existing area being edited in Graphic (#1636). */
export interface DimensionEdit {
  kind: 'location' | 'field' | 'bed';
  id: number;
  locationId: number;
  name: string;
  original: { lengthM: number | null; widthM: number | null; declaredArea?: string };
  expectedGeometry?: GeometryEditMatch;
  sceneRevision?: string;
  lengthM: number | null;
  widthM: number | null;
  /**
   * Where a resize with the handles moved the area: the stored-frame position
   * of a parcel or bed, the boundary origin of a site; null keeps it.
   */
  position?: Point | null;
  /** A bed's orientation in its parcel, kept with a moved position. */
  runsAcross?: boolean;
  /** Started by a deliberate command, which moves the focus to the inputs (#1776). */
  focusInputs?: boolean;
  correction?: boolean;
  automatic?: boolean;
  declaredArea?: string;
  /** Undo and redo of the unsaved measurements (#1780): one step per resize or typing burst. */
  history?: DraftHistory<DimensionSnapshot>;
}

export function allowsPartialCorrection(edit: DimensionEdit): boolean {
  return Boolean(edit.correction && edit.declaredArea === undefined
    && (edit.original.lengthM === null || edit.original.widthM === null));
}

export function dimensionEditBasis(area: Pick<Location, 'geometry' | 'updated_at' | 'length_m' | 'width_m'>) {
  const { geometry, updated_at } = area;
  return {
    original: { lengthM: area.length_m ?? null, widthM: area.width_m ?? null },
    expectedGeometry: geometry?.timeline_revision && updated_at ? {
      as_of: geometry.as_of, version_id: geometry.version_id, revision: geometry.revision,
      timeline_revision: geometry.timeline_revision, updated_at,
    } : undefined,
  };
}

/** Review a fresh baseline while keeping each side the editor deliberately changed. */
export function reviewDimensionEdit(edit: DimensionEdit, area: Location | Field | Bed): DimensionEdit {
  const basis = dimensionEditBasis(area);
  if (edit.declaredArea !== undefined && area.geometry?.measurement_basis !== 'declared_area') {
    throw new Error('The saved measurement basis changed.');
  }
  const declaredArea = edit.declaredArea === undefined ? undefined : String(area.area_sqm ?? '');
  return {
    ...revertedDimensionEdit(edit), ...basis, name: area.name, focusInputs: true,
    original: { ...basis.original, declaredArea },
    declaredArea: edit.declaredArea === edit.original.declaredArea ? declaredArea : edit.declaredArea,
    lengthM: edit.lengthM === edit.original.lengthM ? basis.original.lengthM : edit.lengthM,
    widthM: edit.widthM === edit.original.widthM ? basis.original.widthM : edit.widthM,
  };
}

/** The parts of a size draft that undo and redo restore. */
export type DimensionSnapshot = Pick<DimensionEdit, 'lengthM' | 'widthM' | 'position' | 'runsAcross' | 'declaredArea'>;

export const dimensionSnapshot = ({ lengthM, widthM, position, runsAcross, declaredArea }: DimensionEdit): DimensionSnapshot => ({
  lengthM, widthM, position: position ?? null, runsAcross, declaredArea,
});

const sameSnapshot = (a: DimensionSnapshot, b: DimensionSnapshot) => a.lengthM === b.lengthM && a.widthM === b.widthM
  && (a.position?.x ?? null) === (b.position?.x ?? null) && (a.position?.y ?? null) === (b.position?.y ?? null)
  && a.runsAcross === b.runsAcross && a.declaredArea === b.declaredArea;

/** Records `before` as one step, unless the edit is unchanged since then. */
export function recordDimensionStep(edit: DimensionEdit, before: DimensionSnapshot): DimensionEdit {
  if (sameSnapshot(before, dimensionSnapshot(edit))) return edit;
  return { ...edit, history: recordDraftStep(edit.history ?? emptyDraftHistory(), before) };
}

/** The edit one step back or forward, or null when there is no such step. */
export function stepDimensionEdit(edit: DimensionEdit, direction: 'undo' | 'redo'): DimensionEdit | null {
  const history = edit.history ?? emptyDraftHistory<DimensionSnapshot>();
  const result = direction === 'undo'
    ? undoDraftStep(history, dimensionSnapshot(edit)) : redoDraftStep(history, dimensionSnapshot(edit));
  return result && { ...edit, ...result.value, history: result.history };
}

/** The edit with its unsaved measurements, position and history dropped. */
export const revertedDimensionEdit = (edit: DimensionEdit): DimensionEdit => ({
  ...edit, ...edit.original, position: null, history: undefined,
});

/** Whether the edit changes anything yet. */
export const dimensionEditChanged = (edit: DimensionEdit): boolean => Boolean(edit.position)
  || edit.lengthM !== edit.original.lengthM || edit.widthM !== edit.original.widthM
  || edit.declaredArea !== edit.original.declaredArea;

/** The areas of one kind with the edited area's measurements previewed. */
export function withEditedDimensions<T extends { id?: number; length_m?: number | null; width_m?: number | null }>(
  areas: T[], kind: DimensionEdit['kind'], edit: DimensionEdit | null,
): T[] {
  const lengthM = edit?.lengthM ?? 0;
  const widthM = edit?.widthM ?? 0;
  if (edit?.kind !== kind || lengthM <= 0 || widthM <= 0) return areas;
  return areas.map(area => (area.id === edit.id ? {
    ...area, length_m: lengthM, width_m: widthM, ...('area_sqm' in area ? { area_sqm: lengthM * widthM } : {}),
  } : area));
}

const measured = (draft: AreaDraft): draft is AreaDraft & { lengthM: number; widthM: number } =>
  (draft.lengthM ?? 0) > 0 && (draft.widthM ?? 0) > 0;

export function withFieldDraft(
  fields: Field[], layouts: Record<number, FieldLayoutEntry>, draft: AreaDraft | null,
): [Field[], Record<number, FieldLayoutEntry>] {
  if (draft?.kind !== 'field' || !measured(draft)) return [fields, layouts];
  const field = {
    id: DRAFT_AREA_ID, name: draft.name, location: draft.parentId,
    length_m: draft.lengthM, width_m: draft.widthM, area_sqm: draft.lengthM * draft.widthM,
  } as Field;
  return [[...fields, field], draft.position ? {
    ...layouts, [DRAFT_AREA_ID]: { field: DRAFT_AREA_ID, location: draft.locationId, ...draft.position },
  } : layouts];
}

export function withBedDraft(
  beds: Bed[], layouts: Record<number, BedLayoutEntry>, draft: AreaDraft | null,
): [Bed[], Record<number, BedLayoutEntry>] {
  if (draft?.kind !== 'bed' || !measured(draft)) return [beds, layouts];
  const bed = {
    id: DRAFT_AREA_ID, name: draft.name, field: draft.parentId,
    length_m: draft.lengthM, width_m: draft.widthM, area_sqm: draft.lengthM * draft.widthM,
  } as Bed;
  return [[...beds, bed], draft.position ? {
    ...layouts, [DRAFT_AREA_ID]: { bed: DRAFT_AREA_ID, location: draft.locationId, ...draft.position },
  } : layouts];
}

const inverse = (rotation: GraphicalRotation) => ((360 - rotation) % 360) as GraphicalRotation;

/*
 * Parcels and beds without a saved position are packed around the saved ones,
 * so a new saved area would move them. While an area is created they keep the
 * stored position shown before, and saving persists exactly that (#1635).
 */
export function unsavedFieldPositions(
  layout: ReturnType<typeof getSchematicLocationLayout>, saved: Readonly<Record<number, FieldLayoutEntry>>,
): Record<number, FieldLayoutEntry> {
  const bounds = { width: layout.contentWidth, height: layout.contentHeight };
  return Object.fromEntries(layout.fieldViewModels.filter(rect => !saved[rect.id]).map(rect => {
    const stored = rotateRect(rect, bounds, inverse(layout.rotation));
    return [rect.id, { field: rect.id, location: layout.location.id!, x: stored.x, y: stored.y }];
  }));
}

export function unsavedBedPositions(
  layout: ReturnType<typeof getGraphicalBedLayout>, rotation: GraphicalRotation, locationId: number,
  saved: Readonly<Record<number, BedLayoutEntry>>,
): Record<number, BedLayoutEntry> {
  return Object.fromEntries(layout.bedRects.filter(rect => !saved[rect.id]).map(rect => {
    const stored = rotateRectBetweenSizes(rect, layout.usableArea, layout.storedUsableArea, inverse(rotation));
    return [rect.id, { bed: rect.id, location: locationId, x: stored.x, y: stored.y }];
  }));
}

/*
 * Removing an area would repack the unsaved ones around it, so a removal from Graphic saves
 * where they are shown (#2128): every unsaved sibling in the targets' parents, the targets
 * included so Undo puts them back in place, and for parcels an unsaved boundary origin.
 */
export function removalShownPositions(
  kind: 'field' | 'bed',
  ids: readonly number[],
  location: ReturnType<typeof getSchematicLocationLayout>,
  parcels: readonly Pick<GraphicalParcel, 'layout'>[],
  saved: { fields: Readonly<Record<number, FieldLayoutEntry>>; beds: Readonly<Record<number, BedLayoutEntry>> },
): Omit<AreaRemovalGraphicLayout, 'scene_revision'> | null {
  if (kind === 'field') {
    const positions = Object.values(unsavedFieldPositions(location, saved.fields))
      .map(({ field, x, y }) => ({ id: field, x, y }));
    const boundary = location.unsavedBoundaryOrigin;
    return positions.length || boundary
      ? { inferred_positions: positions, ...(boundary && { location_boundary: boundary }) } : null;
  }
  const targets = new Set(ids);
  const positions = parcels.filter(({ layout }) => layout.bedRects.some(bed => targets.has(bed.id)))
    .flatMap(({ layout }) => Object.values(
      unsavedBedPositions(layout, location.rotation, location.location.id!, saved.beds),
    ))
    .map(({ bed, x, y }) => ({ id: bed, x, y }));
  return positions.length ? { inferred_positions: positions } : null;
}
