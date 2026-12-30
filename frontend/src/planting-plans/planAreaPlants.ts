import type { Crop, PlantingPlan } from '../api/types';
import { isFootArea, type UnitSystem } from '../utils/measurementConversion';
import type { Measurements } from '../utils/measurements';
import { isIndividualPlacement } from '../pages/individualPlantGeometry';
import { toAreaNumericValue, toNumericValue, type PlantingPlanRow } from '../pages/plantingPlansUtils';
import { hasExplicitRows } from './explicitRows';
import { type PlantDensity, planPlantDensity } from './plantDensity';
import type { PlanGrowingMethodValue } from './planGrowingMethod';

/** The one of the linked area and plant count a user enters; the other follows. */
export type AreaPlantsField = 'area_m2' | 'plants_count';

/**
 * The request fields of an entered area. `area_input_value` takes 0.01 m² only and reports
 * a finer entry. An `exact` area (converted from ft², stored or calculated) keeps its decimals.
 */
export const planAreaInput = (
  areaSqm: number, exact: boolean,
): Pick<PlantingPlan, 'area_input_value' | 'area_input_unit' | 'area_usage_sqm'> => (
  exact && Number(areaSqm.toFixed(2)) !== areaSqm
    ? { area_usage_sqm: areaSqm } : { area_input_value: areaSqm, area_input_unit: 'M2' }
);

/** A typed area as it is saved: to 0.01 m² in a metric project. */
export const enteredPlanArea = (areaSqm: number, system: UnitSystem): number => (
  system !== 'metric' || isFootArea(areaSqm) ? areaSqm : Number(areaSqm.toFixed(2))
);

/** A bed's free area as a plan can take it: to 0.01 m² in a metric project, never more than is free. */
export const fittingPlanArea = (freeAreaSqm: number, system: UnitSystem): number => (
  system !== 'metric' || isFootArea(freeAreaSqm)
    ? freeAreaSqm : Math.floor(freeAreaSqm * 100 + 1e-6) / 100
);

export const PLAN_AREA_INPUT_FORMAT = { maximumFractionDigits: 2 } as const;

/**
 * The area field of a form, null when it is no number. A text that reads like one of the
 * known areas (the stored one, the bed's) means that area, which can be finer than its text.
 */
export const readPlanArea = (
  text: string, knownAreasSqm: readonly number[], { input, parse }: Measurements,
): number | null => (
  knownAreasSqm.find(area => text === input(area, 'area', PLAN_AREA_INPUT_FORMAT)) ?? parse(text, 'area')
);

/** The plan's area: the entered value, otherwise derived from the plant count. */
export const derivePlanAreaSqm = (row: PlantingPlanRow, density: PlantDensity | null): number | null => {
  if (isIndividualPlacement(row)) return null;
  const explicitArea = toNumericValue(row.area_m2);
  if (explicitArea !== null) {
    return explicitArea;
  }
  if (typeof row.plants_count !== 'number' || hasExplicitRows(row) || !density) {
    return null;
  }
  return density.areaFor(row.plants_count);
};

interface AreaPlantsInput {
  growing_method?: PlanGrowingMethodValue;
  area_m2?: unknown;
  plants_count?: unknown;
  /** The stored whole plant count, which the server shows while the area still holds it. */
  quantity?: number | null;
}

/**
 * The partner of the value entered last, for the spacing of the plan's crop and
 * growing method (#3227): what the server reports once the plan is saved, as
 * `farm/services/plant_count.py`; `tests/fixtures/plan_method_change.json` pins
 * both. Null where nothing can be calculated; empty where there is nothing to
 * calculate from.
 */
export function getLinkedAreaOrPlants(
  plan: AreaPlantsInput,
  crop: Crop | undefined,
  enteredLast: AreaPlantsField,
  locale: string,
): { area_m2?: number | null; plants_count?: number | null } {
  const density = planPlantDensity(crop, plan.growing_method);
  if (enteredLast === 'plants_count') {
    const plants = toAreaNumericValue(plan.plants_count, locale);
    if (plants === null) return {};
    return { area_m2: density ? density.areaFor(plants) : null };
  }
  const area = toAreaNumericValue(plan.area_m2, locale);
  if (area === null) {
    // "max" is resolved on save only; an empty cell has nothing to follow.
    return String(plan.area_m2 ?? '').trim() ? { plants_count: null } : {};
  }
  const stored = plan.quantity && plan.quantity > 0 ? plan.quantity : null;
  return { plants_count: density ? density.plantsFor(area, stored) : stored };
}
