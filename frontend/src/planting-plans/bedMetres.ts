/**
 * Bed metres (#2362): the full-width bed-equivalent length of a plan's
 * allocated area, area ÷ bed width. It is neither the occupied length of a
 * partly used bed nor the plan's row metres, and it is never stored: an edit
 * becomes an area edit.
 */

export type BedMetresWidth =
  | { kind: 'bed' | 'assumed'; widthM: number }
  | { kind: 'unavailable'; reason: 'bedWithoutWidth' | 'noWidth' };

export interface BedMetresWidthSource {
  /** The bed the row is assigned to right now, or null. */
  bedId: number | null;
  /** The bed whose recorded width the plan response carried, and that width. */
  savedBedId: number | null | undefined;
  savedBedWidthM: number | null | undefined;
}

const positive = (value: number | null | undefined): value is number => (
  typeof value === 'number' && Number.isFinite(value) && value > 0
);

/**
 * The width bed metres divide by. A saved bed uses the width recorded on the
 * plan date; a bed chosen in an unsaved edit uses the season's bed list width.
 * Without a bed the project default is an explicit assumption. An assigned bed
 * without a width never falls back to the default.
 */
export function resolveBedMetresWidth(
  { bedId, savedBedId, savedBedWidthM }: BedMetresWidthSource,
  seasonBedWidthM: (bedId: number) => number | null | undefined,
  projectDefaultWidthM: number | null | undefined,
): BedMetresWidth {
  if (bedId !== null) {
    const width = bedId === savedBedId ? savedBedWidthM : seasonBedWidthM(bedId);
    return positive(width) ? { kind: 'bed', widthM: width } : { kind: 'unavailable', reason: 'bedWithoutWidth' };
  }
  return positive(projectDefaultWidthM)
    ? { kind: 'assumed', widthM: projectDefaultWidthM }
    : { kind: 'unavailable', reason: 'noWidth' };
}

/** Area ÷ width, or null without a non-negative area. */
export function bedMetresFromArea(areaSqm: number | null | undefined, widthM: number): number | null {
  return typeof areaSqm === 'number' && Number.isFinite(areaSqm) && areaSqm >= 0 ? areaSqm / widthM : null;
}

/** Length × width, rounded like a stored plan area (two decimals). */
export function areaFromBedMetres(metres: number, widthM: number): number {
  return Math.round(metres * widthM * 100) / 100;
}
