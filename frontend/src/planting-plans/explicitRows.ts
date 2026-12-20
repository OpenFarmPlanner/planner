import type { PlantingPlan, PreviousRowSettings } from '../api/types';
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

/**
 * Suggested rows for an allocation (#2863). A partial allocation is a
 * full-width section of the bed length, i.e. its bed metres (area / width);
 * a full allocation gives the whole bed.
 */
export function suggestNumericRows(
  lengthM: number | null,
  widthM: number | null,
  direction: RowDirection,
  allocationSqm: number | null,
  rowSpacingM: number | null,
): { length: number | null; count: number | null } {
  const bedMetres = allocationSqm !== null && widthM !== null && widthM > 0 ? allocationSqm / widthM : null;
  const section = lengthM !== null && bedMetres !== null ? Math.min(lengthM, bedMetres) : lengthM;
  const [along, across] = direction === 'along_length' ? [section, widthM] : [widthM, section];
  // Round towards the inside of the bed at the API's row length precision.
  const length = along === null ? null : toPositiveNumber(Math.floor(along * 1000 + 1e-8) / 1000);
  if (length === null || across === null || bedMetres === null || rowSpacingM === null) {
    return { length, count: null };
  }
  return { length, count: fitRowCount(across, rowSpacingM) };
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

/** Select settings without changing the new plan's allocation or geometry. */
export function compatibleRowSettings(source: PreviousRowSettings, target: {
  length: number | null;
  width: number | null;
  area: number | null;
  direction: RowDirection;
  cropRowSpacing: number | null;
  cropPlantSpacing: number | null;
}) {
  const count = source.row_count;
  const length = toPositiveNumber(source.row_length_m);
  const ownRowSpacing = toPositiveNumber(source.row_spacing_m);
  const ownPlantSpacing = toPositiveNumber(source.in_row_spacing_m);
  const pitch = ownRowSpacing ?? target.cropRowSpacing;
  const spacing = ownPlantSpacing ?? target.cropPlantSpacing;
  const direction = source.direction ?? target.direction;
  const [along, across] = direction === 'along_length' ? [target.length, target.width] : [target.width, target.length];
  if (!length || !pitch || !spacing || !Number.isInteger(count) || count < 1 || count > 32767
      || plantsInRows(1, length, spacing) < 1
      || (along !== null && length > along + 1e-8)
      || (across !== null && count > fitRowCount(across, pitch))
      || target.area === null || count * length * pitch > target.area + 1e-8) return null;
  return { sourceId: source.id, date: source.planting_date, count, length, direction,
    ownPlantSpacing, ownRowSpacing, spacing, pitch };
}
