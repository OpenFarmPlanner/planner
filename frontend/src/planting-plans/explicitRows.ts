import type { PlantingPlan } from '../api/types';
import { fitRowCount, type RowDirection } from './plantLayouts';

/**
 * Explicit rows of a planting plan (#961). The backend's
 * `farm/services/plant_count.py` is authoritative; this twin only previews the
 * editor's result and is pinned to it by `tests/fixtures/explicit_rows.json`.
 */
export const hasExplicitRows = (plan: Pick<PlantingPlan, 'plant_count_method'>): boolean => (
  plan.plant_count_method === 'rows'
);

/** Whole plants in equal rows; each takes one in-row spacing, half of it at each end. */
export function plantsInRows(rowCount: number, rowLengthM: number, inRowSpacingM: number): number {
  // The tolerance keeps 0.7 m at 0.1 m spacing at 7 plants despite binary floats.
  return rowCount * Math.floor(rowLengthM / inRowSpacingM + 1e-9);
}

export const toPositiveNumber = (value: string | number | null | undefined): number | null => {
  const numeric = value === null || value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
};

export function suggestNumericRows(
  lengthM: number | null,
  widthM: number | null,
  direction: RowDirection,
  allocationSqm: number | null,
  rowSpacingM: number | null,
): { length: number | null; count: number | null } {
  const [along, across] = direction === 'along_length' ? [lengthM, widthM] : [widthM, lengthM];
  // Round towards the inside of the bed at the API's row length precision.
  const length = along === null ? null : toPositiveNumber(Math.floor(along * 1000 + 1e-8) / 1000);
  if (length === null || across === null || allocationSqm === null || rowSpacingM === null) {
    return { length, count: null };
  }
  // An unlocated strip has only an area budget. Its width is a numerical bound,
  // independent of the physical transverse fit, with no inferred footprint.
  const count = Math.min(fitRowCount(across, rowSpacingM), fitRowCount(allocationSqm / length, rowSpacingM));
  return { length, count };
}

export type ExplicitRowFields = Required<Pick<PlantingPlan, 'row_count' | 'row_length_m' | 'row_spacing_m' | 'in_row_spacing_m'>>;

/** The explicit rows a copy of the plan carries over, or null for any other plan. */
export const explicitRowFields = (plan: PlantingPlan): ExplicitRowFields | null => (
  hasExplicitRows(plan) ? {
    row_count: plan.row_count ?? null,
    row_length_m: plan.row_length_m ?? null,
    row_spacing_m: plan.row_spacing_m ?? null,
    in_row_spacing_m: plan.in_row_spacing_m ?? null,
  } : null
);
