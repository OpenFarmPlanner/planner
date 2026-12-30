import type { UnitSystem } from './measurementConversion';

/**
 * The steps in which Graphic draws, moves and stores metres (docs/units.md): centimetres in a
 * metric project, hundredths of a foot in a project with US customary units. All values are metres.
 */
export interface MetreGrid {
  /** Decimals of a stored coordinate. */
  decimals: 2 | 6;
  /** Added to requests whose coordinates the server rounds; it rounds to centimetres without it. */
  request: { coordinate_places?: number };
  /** Freehand drawing and resizing of areas, which is also the smallest side drawn. */
  drawStep: number;
  /** Drawing and resizing of areas with an edge that snaps, and the smallest visible step. */
  snappedStep: number;
  /** One arrow key press, and the larger or smaller step with Shift. */
  nudge: { small: number; large: number };
  /** Moves the keyboard's plant cursor. */
  cursorStep: number;
  /** Step of a row spacing that is spread from a fixed row count. */
  spacingStep: number;
  /** Distances that differ by less are equal: stored coordinates are rounded. */
  distanceTolerance: number;
  /** A dragged offset or size. */
  round: (value: number) => number;
  /** A drawn corner. */
  roundCorner: (value: number) => number;
  /** A plant position; also holds every distance in 1/8 in or 0.01 in. */
  roundPoint: (value: number) => number;
  /** Removes floating-point noise from a value derived from stored ones without moving it to the grid. */
  trim: (value: number) => number;
  trimPoint: (value: number) => number;
  /** The largest coordinate within an extent. */
  floor: (value: number) => number;
  ceil: (value: number) => number;
}

const NOISE = 1e-8;

const wholeCentimetres = (value: number) => Math.round(value * 100) / 100;
const fixedCentimetres = (value: number) => Number(value.toFixed(2));

export const METRIC_GRID: MetreGrid = {
  decimals: 2,
  request: {},
  drawStep: 0.1,
  snappedStep: 0.01,
  nudge: { small: 0.1, large: 1 },
  cursorStep: 0.5,
  spacingStep: 0.001,
  distanceTolerance: 1e-8,
  round: wholeCentimetres,
  roundCorner: fixedCentimetres,
  roundPoint: fixedCentimetres,
  trim: wholeCentimetres,
  // Differs from `trim` at exact halves only, such as the edge of a bed 1.115 m wide.
  trimPoint: fixedCentimetres,
  floor: value => Math.floor(value * 100 + NOISE) / 100,
  ceil: value => Math.ceil(value * 100 - NOISE) / 100,
};

const HUNDREDTH_FOOT_M = 0.003048;
/** 0.005 in: the coarsest step that holds every 1/8 in, 0.01 in and 0.01 ft. */
const INCH_STEP_M = 0.000127;
const MICROMETRES = 1e6;

const micrometres = (value: number) => Number(value.toFixed(6)) + 0;
const toStep = (step: number) => (value: number) => micrometres(Math.round(value / step) * step);

/** Removes floating-point noise from a metre value while keeping metric and US (0.01 ft / 0.005 in) precision exact. */
export const trimMetres = micrometres;

const US_GRID: MetreGrid = {
  decimals: 6,
  request: { coordinate_places: 6 },
  drawStep: 0.0762,
  snappedStep: HUNDREDTH_FOOT_M,
  nudge: { small: 0.0762, large: 0.3048 },
  cursorStep: 0.3048,
  spacingStep: INCH_STEP_M,
  distanceTolerance: 0.0002,
  round: toStep(HUNDREDTH_FOOT_M),
  roundCorner: toStep(HUNDREDTH_FOOT_M),
  roundPoint: toStep(INCH_STEP_M),
  trim: micrometres,
  trimPoint: micrometres,
  // Not on the grid: a layout may end exactly at the edge of a bed measured in metres.
  floor: value => Math.floor(value * MICROMETRES + 0.01) / MICROMETRES,
  ceil: value => Math.ceil(value * MICROMETRES - 0.01) / MICROMETRES,
};

export const metreGrid = (system: UnitSystem): MetreGrid => (system === 'metric' ? METRIC_GRID : US_GRID);

/** `count` whole steps in metres, without floating-point noise. */
export const metresFromSteps = (count: number, step: number): number => micrometres(count * step);
