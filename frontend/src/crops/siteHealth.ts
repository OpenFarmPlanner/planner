import type { TFunction } from 'i18next';
import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';

/**
 * Site, life cycle and plant health of a crop: descriptive values a Sorte
 * inherits from its Kultur and the crop library carries like any copy field.
 * Light and water also inform advisory checks against the selected bed.
 */
export const SITE_HEALTH_CHOICES = {
  light_requirement: ['full_sun', 'partial_shade', 'shade'],
  water_requirement: ['low', 'medium', 'high'],
  life_cycle: ['annual', 'biennial', 'perennial'],
  winter_hardiness: ['hardy', 'with_protection', 'not_hardy'],
} as const;

/** How a crop or plan is planned (#2395); independent of the botanical life cycle. */
export const PLANNING_TYPES = ['single_cycle', 'perennial'] as const;
export type PlanningType = typeof PLANNING_TYPES[number];

export function isPlanningType(value: unknown): value is PlanningType {
  return (PLANNING_TYPES as readonly unknown[]).includes(value);
}

export type SiteHealthChoiceField = keyof typeof SITE_HEALTH_CHOICES;
export const SITE_HEALTH_CHOICE_FIELDS = ['light_requirement', 'water_requirement', 'winter_hardiness'] as const;
export const SITE_HEALTH_FIELDS = [...SITE_HEALTH_CHOICE_FIELDS, 'pests_diseases'] as const;
const LIFE_CYCLE_FIELDS = ['life_cycle', 'planning_type', 'standing_time_years'] as const;
const PUBLIC_LIFE_CYCLE_FIELDS = ['life_cycle', 'recommended_planning_type', 'standing_time_years'] as const;
export type SiteHealthField = typeof SITE_HEALTH_FIELDS[number] | typeof LIFE_CYCLE_FIELDS[number]
  | typeof PUBLIC_LIFE_CYCLE_FIELDS[number];

export type LightRequirement = typeof SITE_HEALTH_CHOICES.light_requirement[number];
export type WaterRequirement = typeof SITE_HEALTH_CHOICES.water_requirement[number];
export type LifeCycle = typeof SITE_HEALTH_CHOICES.life_cycle[number];
export type WinterHardiness = typeof SITE_HEALTH_CHOICES.winter_hardiness[number];

/** Detail rows of the life-cycle group; the lifespan belongs to perennial plantings. */
export function lifeCycleDetailFields(planningType: PlanningType | '' | null | undefined) {
  return planningType === 'perennial' ? LIFE_CYCLE_FIELDS : ['life_cycle', 'planning_type'] as const;
}

/** The crop library's life-cycle rows, which carry a recommendation instead of a default. */
export function publicLifeCycleDetailFields(recommendation: PlanningType | '' | null | undefined) {
  return recommendation === 'perennial'
    ? PUBLIC_LIFE_CYCLE_FIELDS : ['life_cycle', 'recommended_planning_type'] as const;
}

export function normalizeLightRequirements(value: unknown): LightRequirement[] {
  const choices = Array.isArray(value) ? value : [value];
  return SITE_HEALTH_CHOICES.light_requirement.filter((choice) => choices.includes(choice));
}


export function formatSiteHealthValue(field: SiteHealthField, value: unknown, t: TFunction): string {
  if (value == null || value === '') return t('noData');
  if (field === 'pests_diseases') return String(value);
  if (field === 'standing_time_years') return formatLocalizedNumber(Number(value), getActiveFormattingLocale());
  if (field === 'planning_type' || field === 'recommended_planning_type') {
    return isPlanningType(value) ? t(`siteHealth.values.planning_type.${value}`) : String(value);
  }
  if (field === 'light_requirement') {
    return normalizeLightRequirements(value)
      .map((choice) => t(`siteHealth.values.light_requirement.${choice}`)).join(', ') || t('noData');
  }
  const choices: readonly string[] = SITE_HEALTH_CHOICES[field];
  return choices.includes(String(value)) ? t(`siteHealth.values.${field}.${String(value)}`) : String(value);
}
