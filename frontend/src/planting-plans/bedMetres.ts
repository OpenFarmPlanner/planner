/**
 * Bed metres (#2362): the full-width bed-equivalent length of a plan's
 * allocated area, area ÷ bed width. It is neither the occupied length of a
 * partly used bed nor the plan's row metres, and it is never stored: an edit
 * becomes an area edit.
 */
import type { BedWidthRecord } from '../api/types';
import { floorToFootArea, footGridArea, isSameMeasurement, type UnitSystem } from '../utils/measurementConversion';

export type BedMetresWidth =
  | { kind: 'bed' | 'assumed'; widthM: number }
  | { kind: 'unavailable'; reason: 'bedWithoutWidth' | 'noWidth' }
  | { kind: 'unavailable'; reason: 'widthRecordedLater'; recordedFrom: string };

export interface BedMetresWidthSource {
  /** The bed the row is assigned to right now, or null. */
  bedId: number | null;
  /** The planting date the row is saved with; null reads the season's view date. */
  planDate: string | null;
  /** The bed and date the plan response carried a width for, and that width. */
  savedBedId: number | null | undefined;
  savedPlanDate: string | null | undefined;
  savedBedWidthM: number | null | undefined;
}

/** What the season's bed list knows about a bed. */
export interface SeasonBedWidth {
  /** The width at the season's view date. */
  widthM: number | null | undefined;
  viewDate: string | undefined;
  /** Recorded widths, each holding from its date until the next one. */
  history: readonly BedWidthRecord[] | undefined;
}

const positive = (value: number | null | undefined): value is number => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
);

/**
 * The width recorded on the plan date, as the server resolves it
 * (`BedWidthIndex` in `growing_area_geometry.py`): a plan never reads a later width.
 */
function resolveRecordedWidth(
  { bedId, planDate, savedBedId, savedPlanDate, savedBedWidthM }: BedMetresWidthSource,
  bed: SeasonBedWidth | undefined,
): BedMetresWidth {
  const day = planDate ?? bed?.viewDate;
  const history = bed?.history;
  let width: number | null | undefined;
  if (bedId === savedBedId && planDate === savedPlanDate) {
    width = savedBedWidthM;
  } else if (history) {
    width = day === undefined ? null
      : [...history].reverse().find((record) => record.effective_from <= day)?.width_m;
  } else {
    width = bed?.widthM;
  }
  if (positive(width)) return { kind: 'bed', widthM: width };
  const later = day === undefined ? undefined
    : history?.find((record) => record.effective_from > day && positive(record.width_m));
  return later
    ? { kind: 'unavailable', reason: 'widthRecordedLater', recordedFrom: later.effective_from }
    : { kind: 'unavailable', reason: 'bedWithoutWidth' };
}

/**
 * The width bed metres divide by, for open and saved rows alike. Without a bed
 * the project default is an explicit assumption. An assigned bed without a
 * width never falls back to the default.
 */
export function resolveBedMetresWidth(
  source: BedMetresWidthSource,
  seasonBed: (bedId: number) => SeasonBedWidth | undefined,
  projectDefaultWidthM: number | null | undefined,
): BedMetresWidth {
  if (source.bedId !== null) {
    return resolveRecordedWidth(source, seasonBed(source.bedId));
  }
  return positive(projectDefaultWidthM)
    ? { kind: 'assumed', widthM: projectDefaultWidthM }
    : { kind: 'unavailable', reason: 'noWidth' };
}

/** Area ÷ width, or null without a non-negative area. */
export function bedMetresFromArea(areaSqm: number | null | undefined, widthM: number): number | null {
  return typeof areaSqm === 'number' && Number.isFinite(areaSqm) && areaSqm >= 0 ? areaSqm / widthM : null;
}

/**
 * Length × width, rounded like a stored plan area (two decimals); exact for sides measured
 * in feet. Where that rounding would show another number of feet, the area is finer.
 */
export function areaFromBedMetres(metres: number, widthM: number, system: UnitSystem): number {
  const exact = footGridArea(metres, widthM);
  if (exact !== null) return exact;
  const rounded = Math.round(metres * widthM * 100) / 100;
  return system === 'metric' || isSameMeasurement(rounded / widthM, metres, 'length', system)
    ? rounded : floorToFootArea(metres * widthM);
}
