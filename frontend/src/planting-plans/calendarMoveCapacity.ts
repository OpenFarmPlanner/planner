import type { PlantingPlan } from '../api/types';
import { addUtcDays, formatIsoDate, parseIsoDate } from '../utils/isoDate';

const shiftDate = (value: string | null | undefined, days: number): string | null | undefined => {
  const date = parseIsoDate(value);
  return date ? formatIsoDate(addUtcDays(date, days)) : value;
};

/**
 * The plan as a Crop Calendar move would place it: every occupancy date shifted by
 * whole days, like the linked growth and harvest bars (#1519). Only for previews; the
 * server derives the stored dates on drop.
 */
export function shiftedOccupancyPlan<T extends PlantingPlan>(plan: T, days: number): T {
  if (days === 0) return plan;
  const period = plan.bed_layout_period;
  return {
    ...plan,
    planting_date: shiftDate(plan.planting_date, days) ?? plan.planting_date,
    harvest_date: shiftDate(plan.harvest_date, days),
    harvest_end_date: shiftDate(plan.harvest_end_date, days),
    clearing_date: shiftDate(plan.clearing_date, days),
    occupancy_end_date: shiftDate(plan.occupancy_end_date, days),
    seasonal_harvest: plan.seasonal_harvest && {
      ...plan.seasonal_harvest,
      occupancy_start_date: shiftDate(plan.seasonal_harvest.occupancy_start_date, days),
    },
    bed_layout_period: period && {
      start: shiftDate(period.start, days) ?? period.start,
      end: shiftDate(period.end, days) ?? period.end,
      ...(period.occupied_end ? { occupied_end: shiftDate(period.occupied_end, days) ?? period.occupied_end } : {}),
    },
  };
}
