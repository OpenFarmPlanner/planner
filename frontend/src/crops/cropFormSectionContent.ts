/**
 * Which optional sections of the crop form hold values and therefore open by
 * themselves. A value a variety inherits counts: the field shows it.
 */
import type { Crop, CropTimingWindow, TimingWindowKind } from '../api/types';
import { hasAnyDetailValue, hasDetailValue } from './cropDetailFieldVisibility';
import { GERMINATION_NUMBER_FIELDS } from './germination';
import { normalizeLightRequirements } from './siteHealth';

export function hasMoreDetailValues(
  formData: Partial<Crop>,
  inheritedCanopy: Crop['estimated_canopy_diameter_m'] | undefined,
): boolean {
  return hasAnyDetailValue(
    formData.botanical_name,
    formData.life_cycle,
    formData.seed_type,
    formData.tags,
    formData.sowing_depth_cm,
    formData.sowing_depth_max_cm,
    formData.estimated_canopy_diameter_m,
    inheritedCanopy,
    formData.default_harvest_unit,
    formData.average_harvest_piece_weight_g,
    formData.average_harvest_bunch_weight_g,
  );
}

export function hasCropRotationValues(formData: Partial<Crop>): boolean {
  return hasAnyDetailValue(
    formData.crop_family,
    formData.legacy_crop_family,
    formData.nutrient_demand,
    formData.rotation_break_years,
  );
}

export function hasTimingWindows(
  windows: readonly CropTimingWindow[] | undefined,
  kinds: readonly TimingWindowKind[],
): boolean {
  return (windows ?? []).some((window) => kinds.includes(window.kind));
}

export function hasGerminationValues(formData: Partial<Crop>): boolean {
  return hasAnyDetailValue(
    ...GERMINATION_NUMBER_FIELDS.map((field) => formData[field]),
    formData.germination_temperature_requirement,
    formData.germination_light_requirement,
    formData.germination_pretreatment,
    formData.germination_types,
  );
}

export function hasSiteHealthValues(
  formData: Partial<Crop>,
  inheritedLight: Crop['light_requirement'] | undefined,
  inheritedPlantHealth: Crop['plant_health'] | undefined,
): boolean {
  return hasAnyDetailValue(
    normalizeLightRequirements(formData.light_requirement),
    normalizeLightRequirements(inheritedLight),
    formData.water_requirement,
    formData.winter_hardiness,
    formData.pests_diseases,
    (formData.plant_health ?? inheritedPlantHealth)?.entries,
  );
}

/**
 * Only a variety's own colour is a value the user set: every crop gets a colour
 * assigned on save, which must not open the section.
 */
export function hasOwnVarietyColor(formData: Partial<Crop>): boolean {
  return hasDetailValue(formData.display_color_override === undefined
    ? formData.display_color
    : formData.display_color_override);
}
