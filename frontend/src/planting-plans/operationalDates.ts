import type { PlantingPlan } from '../api/types';
import { getPlanPropagationInfo } from '../pages/planSowingDate';

/**
 * The plan as it describes the ground (#2371): the server's operational schedule
 * replaces the planned planting and harvest dates, and the planned start is kept
 * for the calendar's planned-start marker. Planned dates remain the baseline the
 * table's Planned mode and every plan edit work with; never write this copy back.
 */
export type OperationalPlantingPlan<T extends PlantingPlan = PlantingPlan> = T & {
  planned_planting_date: string | null;
};

type OperationalSource = Pick<PlantingPlan,
  'planting_date' | 'operational_start_date' | 'actual_sowing_date' | 'actual_transplanting_date'
  | 'cultivation_type' | 'crop_cultivation_type' | 'crop_cultivation_types' | 'crop_propagation_duration_days'>
  & { planned_planting_date?: string | null };

/** Whether a recorded field start, not the plan, anchors the operational start. */
export function hasRecordedFieldStart(plan: OperationalSource): boolean {
  const start = plan.operational_start_date;
  if (!start) return false;
  const planned = plan.planned_planting_date !== undefined ? plan.planned_planting_date : plan.planting_date;
  if (start !== planned) return true;
  // Nursery sowing of a transplanted crop is not its field start.
  const { isPreCultivation, isPurchasedTransplant } = getPlanPropagationInfo(plan, undefined);
  return start === (isPreCultivation || isPurchasedTransplant ? plan.actual_transplanting_date : plan.actual_sowing_date);
}

/** The planned start to mark beside an operational bar; null when absent or identical. */
export function plannedStartDeviation(
  plan: Pick<PlantingPlan, 'operational_start_date'> & { planned_planting_date?: string | null },
): string | null {
  const planned = plan.planned_planting_date ?? null;
  return planned && plan.operational_start_date && planned !== plan.operational_start_date
    ? planned : null;
}

export function toOperationalPlan<T extends PlantingPlan>(plan: T): OperationalPlantingPlan<T> {
  // Rows the server has not answered for yet (new drafts) keep their planned dates.
  if (plan.operational_start_date === undefined) {
    return { ...plan, planned_planting_date: plan.planting_date };
  }
  return {
    ...plan,
    planned_planting_date: plan.planting_date,
    planting_date: plan.operational_start_date,
    harvest_date: plan.operational_harvest_start_date ?? null,
    harvest_end_date: plan.operational_harvest_end_date ?? null,
  };
}

/**
 * The operational dates a calendar move gives a plan until the server answers:
 * its start moves; a recorded one-off harvest stays where it was recorded.
 */
export function movedOperationalDates(
  plan: Pick<PlantingPlan, 'actual_harvest_start_date' | 'recorded_harvest_end_date' | 'seasonal_harvest'
    | 'operational_harvest_start_date' | 'operational_harvest_end_date'>,
  moved: { planting_date: string; harvest_date: string | null; harvest_end_date: string | null },
): Pick<PlantingPlan, 'operational_start_date' | 'operational_harvest_start_date' | 'operational_harvest_end_date'> {
  const recordedHarvest = !plan.seasonal_harvest
    && Boolean(plan.actual_harvest_start_date || plan.recorded_harvest_end_date);
  return {
    operational_start_date: moved.planting_date,
    operational_harvest_start_date: recordedHarvest ? plan.operational_harvest_start_date : moved.harvest_date,
    operational_harvest_end_date: recordedHarvest ? plan.operational_harvest_end_date : moved.harvest_end_date,
  };
}
