import type { Bed, BedLayoutEntry, Field, FieldLayoutEntry } from '../api/types';
import type { Point } from './graphicalFieldsGeometry';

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
