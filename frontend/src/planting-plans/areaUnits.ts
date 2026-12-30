import { isFootArea } from '../utils/measurementConversion';

/**
 * Areas as whole numbers, so that sums of plans compare without binary float
 * errors. Fine enough for areas measured in feet: five plans of 50 ft² fill a
 * bed of 250 ft².
 */
export const AREA_UNITS_PER_SQM = 1e8;

/** Rounded digits of a sum of areas; far below anything that is shown. */
export const AREA_UNIT_NOISE = 100;

export const toAreaUnits = (areaSqm: number): number => Math.round(areaSqm * AREA_UNITS_PER_SQM);

/** A bed's area. One in metres also holds a plan that was rounded up to the next 0.01 m². */
export const toCapacityUnits = (areaSqm: number): number => (
  toAreaUnits(isFootArea(areaSqm) ? areaSqm : Math.max(areaSqm, Math.round(areaSqm * 100) / 100))
);
