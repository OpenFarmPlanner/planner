import type { PlantingPlan } from '../api/types';
import { isIndividualPlacement } from '../pages/individualPlantGeometry';
import { isDirectAreaPlacement } from './cropLayoutPlacement';
import { hasExplicitRows } from './explicitRows';

export const PLANTING_PATTERN_LABELS = {
  allocation: 'plantingPlans:plantingPattern.allocation',
  rectangle: 'plantingPlans:plantingPattern.rectangle',
  rows: 'plantingPlans:placement.rows',
  individual: 'fields:individualPlants.title',
} as const;

export type PlantingPattern = keyof typeof PLANTING_PATTERN_LABELS;

type PlanPatternFields = Pick<PlantingPlan,
  'placement_mode' | 'parcel' | 'site' | 'layout' | 'area_usage_sqm' | 'plant_count_method'>;

export function getPlantingPattern(plan: PlanPatternFields): PlantingPattern | null {
  if (isIndividualPlacement(plan)) return 'individual';
  if (plan.layout?.kind === 'area') return 'rectangle';
  if (plan.layout?.kind === 'rows') return 'rows';
  if (plan.layout || isDirectAreaPlacement(plan)) return null;
  if (hasExplicitRows(plan)) return 'rows';
  return Number(plan.area_usage_sqm) > 0 ? 'allocation' : null;
}
