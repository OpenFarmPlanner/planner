import type { Crop } from '../api/types';

export interface InheritedLifecycleValues {
  lifeCycle?: Crop['life_cycle'];
  standingTime?: Crop['standing_time_years'];
  firstHarvestDelay?: Crop['first_harvest_delay_years'];
  annualHarvestWindow?: Crop['annual_harvest_window'];
}

const PERENNIAL_ERROR_KEYS = [
  'standing_time_years',
  'first_harvest_delay_years',
  'annual_harvest_window',
  'annual_harvest_window.start',
  'annual_harvest_window.end',
] as const;

/**
 * Whether the crop form splits its timing into single-cycle and perennial
 * tabs. The harvest windows follow it: inside the single-cycle tab with tabs,
 * with the other seasonal windows without them.
 */
export function shouldShowPlanningTypeTabs(
  formData: Partial<Crop>,
  errors: Readonly<Record<string, string>>,
  effectivePerennial: boolean,
  inherited: InheritedLifecycleValues | undefined,
  inheritedStandingTime: Crop['standing_time_years'] | undefined,
): boolean {
  const effectiveLifeCycle = formData.life_cycle || inherited?.lifeCycle || '';
  const isAnnualOrBiennial = effectiveLifeCycle === 'annual' || effectiveLifeCycle === 'biennial';
  if (!isAnnualOrBiennial || effectivePerennial) return true;
  return (
    formData.standing_time_years != null
    || inheritedStandingTime != null
    || inherited?.standingTime != null
    || formData.first_harvest_delay_years != null
    || inherited?.firstHarvestDelay != null
    || Boolean((formData.annual_harvest_window ?? '').trim())
    || Boolean((inherited?.annualHarvestWindow ?? '').trim())
    || PERENNIAL_ERROR_KEYS.some((key) => Boolean(errors[key]))
  );
}
