import type { PlantingPlan } from '../api/types';
import type { GeneratedRows } from '../planting-plans/plantLayouts';
import {
  activeCropLayout, cropLayoutPartSummaries, cropLayoutRows, isMultiPartCropLayout, type CropLayoutEdit,
} from './useCropLayoutEdit';

/** Match the backend's decimal allocation and plant-count rounding at exact halves. */
export function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  return Math.abs(value - floor - 0.5) <= 1e-8 ? floor + floor % 2 : Math.round(value);
}

/** What a crop layout allocates to its plan (#2348); null where a value does not apply. */
export interface CropLayoutPlantingValues {
  /** All layouts of the plan, in square metres. */
  areaSqm: number | null;
  rowCount: number | null;
  /** The length of each row in metres, when every row has the same length. */
  rowLengthM: number | null;
  /** All rows together, in metres. */
  rowMetres: number | null;
  /** The plants the demand calculation uses. */
  plants: number | null;
}

export interface CropLayoutPlantEstimate {
  /** Plants per square metre of the crop, for an area without rows. */
  plantsPerSqm?: number | null;
  /** The saved plan's area-based plant estimate. */
  areaEstimate?: number | null;
}

const NO_ROWS = { rowCount: null, rowLengthM: null, rowMetres: null };

/** Like the backend's planned row metres: a plant limit shortens the rows it fills. */
function rowMetres(rows: GeneratedRows, inRowSpacingM: number | null | undefined): number {
  return rows.plantCount < rows.capacity && inRowSpacingM ? rows.plantCount * inRowSpacingM : rows.rowCount * rows.rowLengthM;
}

function rowValues(rows: readonly GeneratedRows[], inRowSpacingM: number | null | undefined) {
  const lengths = new Set(rows.filter(part => part.rowCount > 0).map(part => roundHalfEven(part.rowLengthM * 1000) / 1000));
  return {
    rowCount: rows.reduce((sum, part) => sum + part.rowCount, 0),
    rowLengthM: lengths.size === 1 ? [...lengths][0] : null,
    rowMetres: rows.reduce((sum, part) => sum + rowMetres(part, inRowSpacingM), 0),
  };
}

/** The draft's values with the same calculation the canvas draws its rows with. */
export function cropLayoutPlantingValues(edit: CropLayoutEdit, estimate: CropLayoutPlantEstimate = {}): CropLayoutPlantingValues {
  const { values, plan } = edit;
  const summaries = isMultiPartCropLayout(edit) ? cropLayoutPartSummaries(edit) : null;
  const partAreas = summaries ? summaries.parts.map(part => part.widthM !== null && part.lengthM !== null
    ? part.widthM * part.lengthM : null) : [values.widthM !== null && values.lengthM !== null ? values.widthM * values.lengthM : null];
  const areaSqm = partAreas.every(value => value !== null)
    ? roundHalfEven(partAreas.reduce<number>((sum, value) => sum + value!, 0) * 100) / 100 : null;
  if (summaries) {
    const rows = summaries.parts.map(part => part.rows);
    return rows.every(part => part !== null)
      ? { areaSqm, ...rowValues(rows as GeneratedRows[], values.inRowSpacingM), plants: summaries.plantCount }
      : { areaSqm, ...NO_ROWS, plants: null };
  }
  if (activeCropLayout(edit)?.kind === 'rows') {
    const rows = cropLayoutRows(edit);
    return rows ? { areaSqm, ...rowValues([rows], values.inRowSpacingM), plants: rows.plantCount } : { areaSqm, ...NO_ROWS, plants: null };
  }
  const savedArea = areaSqm === Number(plan.area_usage_sqm);
  const density = edit.creation?.plantsPerSqm ?? estimate.plantsPerSqm;
  const plants = plan.plant_count_method !== 'rows' && plan.plants_count != null && savedArea ? plan.plants_count
    : estimate.areaEstimate != null && savedArea ? estimate.areaEstimate
      : density && areaSqm !== null ? Math.round(areaSqm * density) : null;
  return { areaSqm, ...NO_ROWS, plants };
}

const amount = (value: number | string | null | undefined) => {
  const number = value === null || value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(number) ? number : null;
};

/** The plan's last saved values, the baseline a draft is compared with. */
export function savedPlantingValues(plan: PlantingPlan, estimate: CropLayoutPlantEstimate = {}): CropLayoutPlantingValues {
  const rowCount = plan.row_count ?? null;
  return {
    areaSqm: amount(plan.area_usage_sqm),
    rowCount,
    rowLengthM: rowCount ? amount(plan.row_length_m) : null,
    rowMetres: rowCount ? amount(plan.planned_row_metres) : null,
    plants: plan.plants_count ?? estimate.areaEstimate ?? null,
  };
}
