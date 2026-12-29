import type { Crop } from '../api/types';
import { isIndividualPlacement } from '../pages/individualPlantGeometry';
import { toAreaNumericValue, toNumericValue, type PlantingPlanRow } from '../pages/plantingPlansUtils';
import { hasExplicitRows } from './explicitRows';
import { type PlanGrowingMethodValue, planPlantsPerSqm } from './planGrowingMethod';

/** The one of the linked area and plant count a user enters; the other follows. */
export type AreaPlantsField = 'area_m2' | 'plants_count';

/** The plan's area: the entered value, otherwise derived from the plant count. */
export const derivePlanAreaSqm = (row: PlantingPlanRow, plantsPerSqm: number | null): number | null => {
  if (isIndividualPlacement(row)) return null;
  const explicitArea = toNumericValue(row.area_m2);
  if (explicitArea !== null) {
    return explicitArea;
  }
  if (typeof row.plants_count !== 'number' || hasExplicitRows(row) || !plantsPerSqm) {
    return null;
  }
  return Number((row.plants_count / plantsPerSqm).toFixed(2));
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
  const plantsPerSqm = planPlantsPerSqm(crop, plan.growing_method);
  if (enteredLast === 'plants_count') {
    const plants = toAreaNumericValue(plan.plants_count, locale);
    if (plants === null) return {};
    return { area_m2: plantsPerSqm ? Number((plants / plantsPerSqm).toFixed(2)) : null };
  }
  const area = toAreaNumericValue(plan.area_m2, locale);
  if (area === null) {
    // "max" is resolved on save only; an empty cell has nothing to follow.
    return String(plan.area_m2 ?? '').trim() ? { plants_count: null } : {};
  }
  const stored = plan.quantity && plan.quantity > 0 ? plan.quantity : null;
  if (!plantsPerSqm) return { plants_count: stored };
  const holdsStored = stored !== null && Number((stored / plantsPerSqm).toFixed(2)) === area;
  return { plants_count: holdsStored ? stored : Math.round(area * plantsPerSqm) };
}
