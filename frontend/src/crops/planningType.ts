import type { Crop, PlantingPlan } from '../api/types';
import { isPlanningType, type PlanningType } from './siteHealth';
import { getEffectiveCropValue } from './varietyValueSource';

/**
 * Planning type (#2395): how a crop or plan is planned, never derived from the
 * botanical life cycle. A crop's default falls back to single-cycle; each plan
 * stores its own type.
 */
export function effectiveCropPlanningType(crop: Partial<Crop> | null | undefined): PlanningType {
  if (isPlanningType(crop?.effective_planning_type)) return crop.effective_planning_type;
  const value = getEffectiveCropValue(crop, 'planning_type');
  return isPlanningType(value) ? value : 'single_cycle';
}

/** The plan's stored type; plans read from an older API fall back to the crop default. */
export function planPlanningType(
  plan: Pick<PlantingPlan, 'planning_type' | 'crop_planning_type'> | null | undefined,
): PlanningType {
  if (isPlanningType(plan?.planning_type)) return plan.planning_type;
  return isPlanningType(plan?.crop_planning_type) ? plan.crop_planning_type : 'single_cycle';
}

export function isPerennialPlan(
  plan: Pick<PlantingPlan, 'planning_type' | 'crop_planning_type'> | null | undefined,
): boolean {
  return planPlanningType(plan) === 'perennial';
}
