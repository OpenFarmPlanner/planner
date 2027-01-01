import type { Crop, CultivationType, EffectiveCropGrowingMethod, PlanCultivationType } from '../api/types';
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

/**
 * A plan's cultivation type and method as the one value its combined
 * "Anbauart" choice holds: the type alone, or `type:methodId`.
 */
export const planCultivationValue = (
  cultivationType: PlanCultivationType | '' | null | undefined, methodId: number | null,
): string => (cultivationType && methodId !== null ? `${cultivationType}:${methodId}` : cultivationType ?? '');

export function parsePlanCultivationValue(value: unknown): { cultivationType: string; methodId: number | null } {
  const [cultivationType, methodId] = (typeof value === 'string' ? value : '').split(':');
  return { cultivationType, methodId: toGrowingMethodId(methodId) };
}

/** One entry of the combined choice; `shortLabel` is what a table cell shows. */
export interface PlanCultivationOption {
  value: string;
  label: string;
  shortLabel: string;
}

interface CultivationTypeOption extends PlanCultivationOption {
  value: PlanCultivationType;
}

/**
 * The combined choice of a crop (#2912): every method with each
 * cultivation type it can be grown as, then the crop's types without a
 * method. A crop without methods offers its types as before.
 */
export function planCultivationOptions(
  crop: Crop | null | undefined,
  cropTypes: readonly CultivationTypeOption[],
  allTypes: readonly CultivationTypeOption[],
  withoutMethodLabel: string,
): PlanCultivationOption[] {
  const methods = planGrowingMethodOptions(crop);
  if (methods.length === 0) return [...cropTypes];
  return [
    ...methods.flatMap((method) => allTypes
      .filter((type) => methodAllowsCultivation(method, type.value))
      .map((type) => {
        const label = `${type.shortLabel} · ${method.name}`;
        return { value: planCultivationValue(type.value, method.id), label, shortLabel: label };
      })),
    ...cropTypes.map((type) => ({
      value: type.value, label: `${type.shortLabel} · ${withoutMethodLabel}`, shortLabel: type.shortLabel,
    })),
  ];
}

type PlanDurationField = 'growth_duration_days' | 'harvest_duration_days' | 'propagation_duration_days';

/** A duration as the plan uses it: its method's, else the crop's effective one. */
export function planCropDuration(
  crop: Crop | null | undefined, value: PlanGrowingMethodValue, field: PlanDurationField,
): number | null | undefined {
  return planGrowingMethod(crop, value)?.[field] ?? getEffectiveCropValue(crop, field);
}

/**
 * The cultivation type the crop's growth duration belongs to (#3500), as
 * `growth_duration_cultivation_type`: the only one, else the default. An
 * inherited duration belongs to the type of `generalCrop`.
 */
function growthDurationCultivationType(crop: Crop, generalCrop: Crop | undefined): CultivationType | null {
  const owner = (crop.inherited_fields?.includes('growth_duration_days') && generalCrop) || crop;
  const types = getEffectiveCropValue(owner, 'cultivation_types') ?? [];
  if (types.length === 1) return types[0];
  const fallback = types.includes('pre_cultivation') ? 'pre_cultivation' : types[0];
  return getEffectiveCropValue(owner, 'cultivation_type') || fallback || null;
}

/**
 * The cultivation type for which the crop lacks the growth duration a plan
 * uses: its one duration belongs to the other type (#3500). Null when the
 * growing method supplies the duration, or nothing is missing or known.
 */
export function cropGrowthDurationGap(
  crop: Crop | null | undefined, value: PlanGrowingMethodValue,
  cultivationType: PlanCultivationType | '' | null | undefined, generalCrop: Crop | undefined,
): CultivationType | null {
  if (!crop || !cultivationType) return null;
  if (typeof planGrowingMethod(crop, value)?.growth_duration_days === 'number') return null;
  if (typeof getEffectiveCropValue(crop, 'growth_duration_days') !== 'number') return null;
  const needed = cultivationType === PURCHASED_TRANSPLANT ? PRE_CULTIVATION : cultivationType;
  const enteredFor = growthDurationCultivationType(crop, generalCrop);
  return enteredFor && enteredFor !== needed ? needed : null;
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
