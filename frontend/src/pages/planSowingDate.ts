import type { Crop, PlantingPlan } from '../api/types';
import { getEffectiveCropValue } from '../crops/varietyValueSource';
import { type PlanGrowingMethodValue, planCropDuration, planGrowthDuration } from '../planting-plans/planGrowingMethod';
import { addUtcDays, formatDateToAPI, formatIsoDate, parseIsoDate } from '../utils/isoDate';

export const PRE_CULTIVATION = 'pre_cultivation';
export const DIRECT_SOWING = 'direct_sowing';
export const PURCHASED_TRANSPLANT = 'purchased_transplant';

type PlanCultivationFields = Pick<
  PlantingPlan,
  'cultivation_type' | 'crop_cultivation_type' | 'crop_cultivation_types'
>;

type PlanPropagationFields = PlanCultivationFields
  & Pick<PlantingPlan, 'crop_propagation_duration_days'>
  & { growing_method?: PlanGrowingMethodValue };

type PlanPropagationDateFields = PlanPropagationFields & Pick<PlantingPlan, 'planned_propagation_start_date'>;

type PlanScheduleFields = PlanPropagationDateFields & Pick<PlantingPlan, 'planting_date'>;

/**
 * `planting_date` is typed as an ISO string, but a DataGrid row mid-edit can
 * briefly hold the `Date` object its own `type: 'date'` column works with
 * instead (the same hazard `toIsoDateString`/`toGridDateValue` exist for in
 * `components/data-grid/dateEditCellUtils.ts`) — this re-derives a column
 * for every row on each render, including rows not currently being edited,
 * so it has to tolerate that rather than only the grid's own date column.
 */
function normalizePlantingDate(value: PlantingPlan['planting_date'] | Date): string | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return formatDateToAPI(value);
  }
  return value;
}

export interface PlanSowingSchedule {
  isPreCultivation: boolean;
  /** Planted from bought-in young plants: no own Anzucht and no sowing date. */
  isPurchasedTransplant: boolean;
  /** Effective propagation duration in days, or null when not resolvable. */
  propagationDurationDays: number | null;
  /**
   * ISO date the crop must be sown. Equal to `planting_date` for direct
   * sowing. Null for bought-in plants, and when the plan uses Anzucht but no
   * effective propagation duration can be resolved for the crop.
   */
  sowingDate: string | null;
}

/**
 * A Sorte inherits any timing/cultivation field it does not set from its
 * general Kultur via `effective_values`; the plan row already carries the
 * same resolved values as a fallback for crops that can no longer be
 * resolved (e.g. deleted).
 */
function resolveIsPreCultivation(plan: PlanCultivationFields, crop: Crop | undefined): boolean {
  const cropCultivationType = getEffectiveCropValue(crop, 'cultivation_type')
    || plan.crop_cultivation_type || '';
  const cropCultivationTypes = getEffectiveCropValue(crop, 'cultivation_types')
    || plan.crop_cultivation_types || [];
  return plan.cultivation_type === PRE_CULTIVATION
    || (!plan.cultivation_type && (
      cropCultivationType === PRE_CULTIVATION
      || cropCultivationTypes.includes(PRE_CULTIVATION)
    ));
}

function resolvePropagationDurationDays(
  plan: PlanPropagationFields,
  crop: Crop | undefined,
): number | null {
  // The method's duration wins over the crop's (#2912); the plan's served
  // value already resolves both and stands in while the crop is not loaded.
  return planCropDuration(crop, plan.growing_method, 'propagation_duration_days')
    ?? plan.crop_propagation_duration_days
    ?? null;
}

export function getExplicitPropagationStart(plan: PlanPropagationDateFields, crop?: Crop): string | null {
  return resolveIsPreCultivation(plan, crop) ? plan.planned_propagation_start_date ?? null : null;
}

export interface PlanPropagationInfo {
  isPreCultivation: boolean;
  isPurchasedTransplant: boolean;
  propagationDurationDays: number | null;
}

/**
 * A direct sowing is one step, so its sowing and planting date are the same
 * value (#3208). A plan without a cultivation type is not treated as one.
 */
export const isDirectSowingPlan = (plan: { cultivation_type?: string | null }): boolean => (
  plan.cultivation_type === DIRECT_SOWING
);

const isPurchasedTransplantPlan = (plan: PlanCultivationFields): boolean => (
  plan.cultivation_type === PURCHASED_TRANSPLANT
);

/**
 * Whether a plan uses Anzucht and its effective propagation duration,
 * without requiring a planting date. Used to decide whether a sowing-date
 * input can be computed at all (independent of whether a planting date has
 * been entered yet).
 */
export function getPlanPropagationInfo(
  plan: PlanPropagationFields,
  crop: Crop | undefined,
): PlanPropagationInfo {
  const isPurchasedTransplant = isPurchasedTransplantPlan(plan);
  const isPreCultivation = resolveIsPreCultivation(plan, crop);
  if (!isPreCultivation) {
    return { isPreCultivation: false, isPurchasedTransplant, propagationDurationDays: null };
  }
  return {
    isPreCultivation: true,
    isPurchasedTransplant: false,
    propagationDurationDays: resolvePropagationDurationDays(plan, crop),
  };
}

/**
 * Resolves whether a plan is grown via Anzucht and, if so, its sowing date
 * (planting date minus the crop's effective propagation duration). Bought-in
 * plants have neither Anzucht nor a sowing date. Returns null when the plan
 * has no planting date yet (nothing to anchor on).
 */
export function getPlanSowingSchedule(
  plan: PlanScheduleFields,
  crop: Crop | undefined,
): PlanSowingSchedule | null {
  const plantingDateIso = normalizePlantingDate(plan.planting_date);
  const propagationStart = getExplicitPropagationStart(plan, crop);
  if (propagationStart) {
    const sowing = parseIsoDate(propagationStart);
    const planting = parseIsoDate(plantingDateIso);
    const days = sowing && planting ? (planting.getTime() - sowing.getTime()) / 86_400_000 : 0;
    return {
      isPreCultivation: true, isPurchasedTransplant: false,
      propagationDurationDays: days > 0 ? days : null, sowingDate: propagationStart,
    };
  }
  if (!plantingDateIso) {
    return null;
  }

  if (isPurchasedTransplantPlan(plan)) {
    return { isPreCultivation: false, isPurchasedTransplant: true, propagationDurationDays: null, sowingDate: null };
  }

  const isPreCultivation = resolveIsPreCultivation(plan, crop);
  if (!isPreCultivation) {
    return { isPreCultivation: false, isPurchasedTransplant: false, propagationDurationDays: null, sowingDate: plantingDateIso };
  }

  const propagationDurationDays = resolvePropagationDurationDays(plan, crop);
  if (!propagationDurationDays || propagationDurationDays <= 0) {
    return { isPreCultivation: true, isPurchasedTransplant: false, propagationDurationDays: null, sowingDate: null };
  }

  const plantingDate = parseIsoDate(plantingDateIso);
  if (!plantingDate) {
    return { isPreCultivation: true, isPurchasedTransplant: false, propagationDurationDays, sowingDate: null };
  }

  const sowingDate = formatIsoDate(addUtcDays(plantingDate, -propagationDurationDays));
  return { isPreCultivation: true, isPurchasedTransplant: false, propagationDurationDays, sowingDate };
}

/**
 * Inverse of `getPlanSowingSchedule`'s sowing date: given a sowing date the
 * user just entered, resolves the planting date to store. Identity for
 * direct sowing. Returns the sowing date unchanged if the plan uses Anzucht
 * but has no resolvable propagation duration (the sowing-date cell is not
 * editable in that case, so this should not normally be reached).
 */
export function getPlantingDateFromSowingDate(
  sowingDateIso: string,
  plan: PlanPropagationFields,
  crop: Crop | undefined,
): string {
  if (!resolveIsPreCultivation(plan, crop)) {
    return sowingDateIso;
  }

  const propagationDurationDays = resolvePropagationDurationDays(plan, crop);
  if (!propagationDurationDays || propagationDurationDays <= 0) {
    return sowingDateIso;
  }

  const sowingDate = parseIsoDate(sowingDateIso);
  if (!sowingDate) {
    return sowingDateIso;
  }

  return formatIsoDate(addUtcDays(sowingDate, propagationDurationDays));
}

type PlanTimingFields = {
  growing_method?: PlanGrowingMethodValue; cultivation_type?: PlantingPlan['cultivation_type'] | '' | null;
};

const shiftIsoDate = (iso: string, days: number): string | null => {
  const date = parseIsoDate(iso);
  return date && formatIsoDate(addUtcDays(date, days));
};

export interface PlanHarvestDates {
  harvest_date: string | null;
  harvest_end_date: string | null;
}

/**
 * The harvest end a harvest start on `harvestStartIso` leads to, as the backend's
 * `PlantingPlan.harvest_end_from`; pinned by `tests/fixtures/plan_harvest_dates.json` (#3370).
 */
export function getHarvestEndFromHarvestStart(
  harvestStartIso: string, plan: PlanTimingFields, crop: Crop | undefined,
): string | null {
  const harvestDays = planCropDuration(crop, plan.growing_method, 'harvest_duration_days');
  return typeof harvestDays === 'number' ? shiftIsoDate(harvestStartIso, harvestDays) : null;
}

/**
 * The harvest a field start on `plantingDateIso` leads to, as the backend's
 * `PlantingPlan.harvest_dates_from`; both are pinned by
 * `tests/fixtures/plan_harvest_dates.json` (#3212).
 */
export function getHarvestDatesFromPlantingDate(
  plantingDateIso: string, plan: PlanTimingFields, crop: Crop | undefined,
): PlanHarvestDates {
  const growthDays = planGrowthDuration(crop, plan.growing_method, plan.cultivation_type);
  const start = typeof growthDays === 'number' ? shiftIsoDate(plantingDateIso, growthDays) : null;
  return {
    harvest_date: start,
    harvest_end_date: start ? getHarvestEndFromHarvestStart(start, plan, crop) : null,
  };
}

/** Inverse of the harvest start above: the planting date to store, or null without a growth duration. */
export function getPlantingDateFromHarvestStart(
  harvestStartIso: string, plan: PlanTimingFields, crop: Crop | undefined,
): string | null {
  const growthDays = planGrowthDuration(crop, plan.growing_method, plan.cultivation_type);
  return typeof growthDays === 'number' ? shiftIsoDate(harvestStartIso, -growthDays) : null;
}
