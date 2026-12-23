import type { Crop, EffectiveCropGrowingMethod, PlanCultivationType } from '../api/types';
import { getEffectiveCropValue } from '../crops/varietyValueSource';

/**
 * The growing method of a planting plan (Anbauverfahren, #2912). Mirrors
 * `farm/services/growing_methods.py`: a plan offers the methods its crop
 * offers (a Sorte its Kultur's), and its values win over the crop's below the
 * plan's own. See docs/growing-methods.md.
 */

/** A method id as a plan, a form (string) or a grid row holds it; empty means none. */
export type PlanGrowingMethodValue = number | string | null | undefined;

const PURCHASED_TRANSPLANT = 'purchased_transplant';
const PRE_CULTIVATION = 'pre_cultivation';

export const toGrowingMethodId = (value: PlanGrowingMethodValue): number | null => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** The methods a plan of ``crop`` can choose, in the crop's order. */
export const planGrowingMethodOptions = (crop: Crop | null | undefined): EffectiveCropGrowingMethod[] => (
  crop?.effective_growing_methods ?? []
);

/** The plan's method if its crop offers it, else null (as `plan_growing_method`). */
export function planGrowingMethod(
  crop: Crop | null | undefined, value: PlanGrowingMethodValue,
): EffectiveCropGrowingMethod | null {
  const id = toGrowingMethodId(value);
  if (id === null) return null;
  return planGrowingMethodOptions(crop).find((method) => method.id === id) ?? null;
}

/** Whether a plan grown as ``cultivationType`` can use ``method`` (as `method_allows_cultivation`). */
export function methodAllowsCultivation(
  method: Pick<EffectiveCropGrowingMethod, 'cultivation_type'>, cultivationType: PlanCultivationType | '' | null | undefined,
): boolean {
  if (!cultivationType || cultivationType === method.cultivation_type) return true;
  return method.cultivation_type === PRE_CULTIVATION && cultivationType === PURCHASED_TRANSPLANT;
}

/** The methods that fit the plan's cultivation type; a blank type fits all. */
export const compatibleGrowingMethods = (
  crop: Crop | null | undefined, cultivationType: PlanCultivationType | '' | null | undefined,
): EffectiveCropGrowingMethod[] => (
  planGrowingMethodOptions(crop).filter((method) => methodAllowsCultivation(method, cultivationType))
);

/**
 * The method a plan keeps after its crop or cultivation type changed: null
 * once the crop no longer offers it or the type does not fit, as the API
 * clears it then.
 */
export function keptGrowingMethodId(
  crop: Crop | null | undefined, value: PlanGrowingMethodValue,
  cultivationType: PlanCultivationType | '' | null | undefined,
): number | null {
  const method = planGrowingMethod(crop, value);
  return method && methodAllowsCultivation(method, cultivationType) ? method.id : null;
}

/** The cultivation type after choosing ``method``: the method's, unless the current one already fits. */
export function cultivationTypeForMethod(
  method: Pick<EffectiveCropGrowingMethod, 'cultivation_type'> | null,
  current: PlanCultivationType | '',
): PlanCultivationType | '' {
  if (!method || (current && methodAllowsCultivation(method, current))) return current;
  return method.cultivation_type;
}

type PlanDurationField = 'growth_duration_days' | 'harvest_duration_days' | 'propagation_duration_days';

/** A duration as the plan uses it: its method's, else the crop's effective one. */
export function planCropDuration(
  crop: Crop | null | undefined, value: PlanGrowingMethodValue, field: PlanDurationField,
): number | null | undefined {
  return planGrowingMethod(crop, value)?.[field] ?? getEffectiveCropValue(crop, field);
}

/** A spacing in cm as the plan uses it: its method's, else the crop's effective one. */
export function planCropSpacing(
  crop: Crop | null | undefined, value: PlanGrowingMethodValue,
  field: 'row_spacing_cm' | 'distance_within_row_cm',
): number | null | undefined {
  return planGrowingMethod(crop, value)?.[field] ?? getEffectiveCropValue(crop, field);
}

/** Plants per m² from the spacing the plan uses: its method's, else the crop's effective one. */
export function planPlantsPerSqm(crop: Crop | null | undefined, value: PlanGrowingMethodValue): number | null {
  const method = planGrowingMethod(crop, value);
  if (!method || (method.row_spacing_cm == null && method.distance_within_row_cm == null)) {
    return crop?.plants_per_m2 && crop.plants_per_m2 > 0 ? crop.plants_per_m2 : null;
  }
  const rowCm = planCropSpacing(crop, value, 'row_spacing_cm');
  const plantCm = planCropSpacing(crop, value, 'distance_within_row_cm');
  if (!rowCm || !plantCm || !(rowCm > 0) || !(plantCm > 0)) return null;
  return 10000 / (rowCm * plantCm);
}
