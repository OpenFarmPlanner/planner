/**
 * The recommended period shown at a planned sowing or planting date (#3209):
 * the windows the timing warning checks that date against. The rules live in
 * `crops/timingWindows.ts`; which date uses which kind mirrors `dates_to_check`
 * in backend/farm/services/timing_window_check.py, pinned to it by the
 * `planDates` cases of `tests/fixtures/timing_windows.json`.
 */
import type {
  Bed, Crop, CultivationEnvironment, EffectiveCropTimingWindow, Field, PlantingPlan,
} from '../api/types';
import {
  applicableTimingWindows,
  formatTimingWindowEnvironmentGroup,
  methodTimingWindows,
  timingWindowEnvironment,
  windowsOfKind,
} from '../crops/timingWindows';
import { getPlanPropagationInfo } from '../pages/planSowingDate';
import { type PlanGrowingMethodValue, planGrowingMethod } from './planGrowingMethod';

type RecommendedPeriodPlan = Pick<
  PlantingPlan,
  'cultivation_type' | 'crop_cultivation_type' | 'crop_cultivation_types' | 'crop_propagation_duration_days'
> & { growing_method?: PlanGrowingMethodValue };

/** The windows per date: what the sowing date and the planting date are recommended to lie in. */
export interface RecommendedPeriods {
  sowing: EffectiveCropTimingWindow[];
  planting: EffectiveCropTimingWindow[];
}

/**
 * The growing environment of the plan's parcel, or its bed's parcel. `undefined`
 * when that area is not loaded (a removed bed): the server still knows its
 * parcel, so any period shown could contradict the warning.
 */
export function getPlanEnvironment(
  area: { bedId?: number | null; parcelId?: number | null },
  bedById: ReadonlyMap<number, Pick<Bed, 'field'>>,
  fieldById: ReadonlyMap<number, Pick<Field, 'cultivation_environment'>>,
): CultivationEnvironment | null | undefined {
  if (!area.bedId && !area.parcelId) return null;
  const fieldId = area.bedId ? bedById.get(area.bedId)?.field : area.parcelId;
  const field = fieldId ? fieldById.get(fieldId) : undefined;
  return field ? field.cultivation_environment || null : undefined;
}

/**
 * A home-raised transplant sows in the propagation window and plants in the
 * planting window; a direct sowing has one date for both columns; bought-in
 * plants are only planted.
 */
export function getRecommendedPeriods(
  plan: RecommendedPeriodPlan,
  crop: Crop | null | undefined,
  environment: CultivationEnvironment | null,
): RecommendedPeriods {
  if (!crop) return { sowing: [], planting: [] };
  const cropWindows: EffectiveCropTimingWindow[] = crop.effective_timing_windows
    ?? (crop.timing_windows ?? []).map((window) => ({ ...window, inherited: false }));
  const method = planGrowingMethod(crop, plan.growing_method);
  const methodWindows = (method?.timing_windows ?? []).map((window) => ({ ...window, inherited: false }));
  const windows = applicableTimingWindows(methodTimingWindows(cropWindows, methodWindows), environment);
  const { isPreCultivation, isPurchasedTransplant } = getPlanPropagationInfo(plan, crop);
  if (isPurchasedTransplant) return { sowing: [], planting: windowsOfKind(windows, 'planting') };
  if (isPreCultivation) {
    return { sowing: windowsOfKind(windows, 'pre_cultivation'), planting: windowsOfKind(windows, 'planting') };
  }
  const directSowing = windowsOfKind(windows, 'direct_sowing');
  return { sowing: directSowing, planting: directSowing };
}

/** "Recommended: early March to mid May"; undefined without a window. */
export function formatRecommendedPeriod(
  windows: readonly EffectiveCropTimingWindow[],
  t: (key: string, options?: Record<string, unknown>) => string,
): string | undefined {
  if (windows.length === 0) return undefined;
  return t('plantingPlans:timingWindow.recommended', {
    windows: formatTimingWindowEnvironmentGroup(timingWindowEnvironment(windows[0]), windows, t),
  });
}
