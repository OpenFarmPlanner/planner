import type { Crop, CultivationType, PublicCrop, SeedRateUnit } from '../api/types';
import { normalizeLanguageTag } from '../i18n/languages';
import {
  normalizeCultivationType,
  normalizeHarvestMethod,
  normalizeNutrientDemand,
  normalizeSeedType,
  normalizeSeedingRequirementType,
  normalizeSeedRateUnit,
} from './enumNormalization';
import { buildInitialFormData } from './cropFormDraft';
import { publicCropGrowthDurationTypes } from './growthDurations';
import { buildSeedRateByCultivation } from './seedRatePayload';
import {
  centimetersToMeters, metersToCentimeters, metersToRoundedCentimeters, type UnitSystem,
} from '../utils/measurementConversion';
import type { Measurements } from '../utils/measurements';
import { keepStoredMeasurements } from './cropMeasurements';

const publicCropCentimeters = (
  centimeters: number | null | undefined,
  meters: number | null | undefined,
  system: UnitSystem,
): number | undefined => {
  if (centimeters !== null && centimeters !== undefined) return centimeters;
  return system === 'metric' ? metersToRoundedCentimeters(meters) : metersToCentimeters(meters);
};

const seedRateUnitOrNull = (value: unknown): SeedRateUnit | null => normalizeSeedRateUnit(value) ?? null;

const directSeedRate = (
  crop: PublicCrop,
  type: CultivationType,
): { value?: number | null; unit?: SeedRateUnit | null } => {
  const methodSpecific = crop.seed_rate_by_cultivation?.[type];
  if (methodSpecific) {
    return methodSpecific;
  }
  if (crop.cultivation_type === type || crop.cultivation_types?.includes(type)) {
    return {
      value: crop.seed_rate_value ?? null,
      unit: seedRateUnitOrNull(crop.seed_rate_unit),
    };
  }
  return {};
};

const resolveCultivationTypes = (crop: PublicCrop, general?: PublicCrop | null): CultivationType[] => (
  crop.cultivation_types?.length ? crop.cultivation_types : publicCropGrowthDurationTypes(crop, general)
);

const isCultivationType = (value: unknown): value is CultivationType => (
  value === 'pre_cultivation' || value === 'direct_sowing'
);

const resolveDraftCultivationTypes = (draft: Crop): CultivationType[] => {
  if (draft.cultivation_types && draft.cultivation_types.length > 0) {
    return draft.cultivation_types.filter(isCultivationType);
  }
  const normalized = normalizeCultivationType(draft.cultivation_type);
  return isCultivationType(normalized) ? [normalized] : ['pre_cultivation'];
};

/** `general` names the cultivation types of a variety that has none of its own. */
export function publicCropToCropFormData(
  crop: PublicCrop, system: UnitSystem, general?: PublicCrop | null,
): Crop {
  const cultivationTypes = resolveCultivationTypes(crop, general);
  const directRate = directSeedRate(crop, 'direct_sowing');
  const preCultivationRate = directSeedRate(crop, 'pre_cultivation');
  const originalLanguageCode = normalizeLanguageTag(crop.original_language_code) ?? '';
  const originalNotes = originalLanguageCode
    ? crop.translations?.[originalLanguageCode] ?? crop.notes ?? ''
    : crop.notes ?? '';

  return {
    id: crop.id,
    name: crop.name,
    crop_species: crop.crop_species ?? null,
    variety: crop.variety ?? '',
    botanical_name: crop.botanical_name ?? '',
    notes: originalNotes,
    crop_family: crop.crop_family ?? null,
    seed_type: crop.seed_type ?? '',
    nutrient_demand: crop.nutrient_demand ?? '',
    cultivation_type: crop.cultivation_type || cultivationTypes[0] || 'pre_cultivation',
    cultivation_types: cultivationTypes,
    growth_duration_pre_cultivation_days: crop.growth_duration_pre_cultivation_days ?? null,
    growth_duration_direct_sowing_days: crop.growth_duration_direct_sowing_days ?? null,
    harvest_duration_days: crop.harvest_duration_days ?? undefined,
    annual_harvest_window: crop.annual_harvest_window ?? '',
    first_harvest_delay_years: crop.first_harvest_delay_years ?? null,
    propagation_duration_days: crop.propagation_duration_days ?? undefined,
    germination_temperature_optimal_min_c: crop.germination_temperature_optimal_min_c ?? undefined,
    germination_temperature_optimal_max_c: crop.germination_temperature_optimal_max_c ?? undefined,
    germination_temperature_min_c: crop.germination_temperature_min_c ?? undefined,
    germination_days_min: crop.germination_days_min ?? undefined,
    germination_days_max: crop.germination_days_max ?? undefined,
    germination_temperature_requirement: crop.germination_temperature_requirement ?? '',
    germination_light_requirement: crop.germination_light_requirement ?? '',
    stratification_days_min: crop.stratification_days_min ?? null,
    stratification_days_max: crop.stratification_days_max ?? null,
    stratification_temperature_min_c: crop.stratification_temperature_min_c ?? null,
    stratification_temperature_max_c: crop.stratification_temperature_max_c ?? null,
    germination_types: crop.germination_types ?? [],
    germination_pretreatment: crop.germination_pretreatment ?? '',
    specific_properties: { ...(crop.specific_properties ?? {}) },
    specific_property_profile: crop.specific_property_profile ?? '',
    pests_diseases: crop.pests_diseases ?? '',
    plant_health: crop.plant_health ?? null,
    light_requirement: crop.light_requirement ?? '',
    water_requirement: crop.water_requirement ?? '',
    life_cycle: crop.life_cycle ?? '',
    // The library form edits the recommendation in the draft's planning_type (#2395).
    planning_type: crop.recommended_planning_type ?? '',
    standing_time_years: crop.standing_time_years ?? null,
    winter_hardiness: crop.winter_hardiness ?? '',
    harvest_method: crop.harvest_method ?? '',
    expected_yield: crop.expected_yield ?? undefined,
    average_harvest_piece_weight_g: crop.average_harvest_piece_weight_g ?? null,
    average_harvest_bunch_weight_g: crop.average_harvest_bunch_weight_g ?? null,
    distance_within_row_cm: publicCropCentimeters(crop.distance_within_row_cm, crop.distance_within_row_m, system),
    row_spacing_cm: publicCropCentimeters(crop.row_spacing_cm, crop.row_spacing_m, system),
    sowing_depth_cm: publicCropCentimeters(crop.sowing_depth_cm, crop.sowing_depth_m, system),
    sowing_depth_max_cm: publicCropCentimeters(crop.sowing_depth_max_cm, crop.sowing_depth_max_m, system),
    seed_rate_value: crop.seed_rate_value ?? null,
    seed_rate_unit: normalizeSeedRateUnit(crop.seed_rate_unit),
    seed_rate_by_cultivation: crop.seed_rate_by_cultivation ?? null,
    seed_rate_direct_value: directRate.value ?? null,
    seed_rate_direct_unit: normalizeSeedRateUnit(directRate.unit),
    seed_rate_pre_cultivation_value: preCultivationRate.value ?? null,
    seed_rate_pre_cultivation_unit: normalizeSeedRateUnit(preCultivationRate.unit),
    thousand_kernel_weight_g: crop.thousand_kernel_weight_g ?? undefined,
    seeding_requirement: crop.seeding_requirement ?? undefined,
    seeding_requirement_type: crop.seeding_requirement_type ?? '',
    seed_packages: crop.seed_packages ?? [],
  };
}

/**
 * Overlays the effective (inherited) value onto every field a Sorte does not
 * set itself, so a value it takes from its general Kultur is published as that
 * resolved value instead of as blank. Mirrors `build_public_crop_payload` on
 * the backend, which resolves the same fields through `resolve_crop_field`.
 * A no-op for crops without inheritance data (a general Kultur, a free-text
 * Sorte, or a draft built from a public crop).
 */
function resolveInheritedCropValues(draft: Crop): Crop {
  const inheritedFields = draft.inherited_fields;
  const effectiveValues = draft.effective_values;
  if (!inheritedFields?.length || !effectiveValues) {
    return draft;
  }
  const resolved: Crop = { ...draft };
  for (const field of inheritedFields) {
    const value = effectiveValues[field];
    if (value !== undefined) {
      Object.assign(resolved, { [field]: value });
    }
  }
  return resolved;
}

export function buildPublicCropUpdatePayload(
  rawDraft: Crop,
  baseVersion: number,
): Partial<PublicCrop> & { base_version: number } {
  const draft = resolveInheritedCropValues(rawDraft);
  const cultivationTypes = resolveDraftCultivationTypes(draft);
  const seedRateFallbackFields = buildSeedRateByCultivation(
    draft,
    cultivationTypes,
    seedRateUnitOrNull(draft.seed_rate_unit),
    seedRateUnitOrNull(draft.seed_rate_direct_unit),
    seedRateUnitOrNull(draft.seed_rate_pre_cultivation_unit),
  );
  return {
    base_version: baseVersion,
    variety: draft.variety ?? '',
    botanical_name: draft.botanical_name ?? '',
    notes: draft.notes ?? '',
    crop_family: draft.crop_family || null,
    // A blank variety marks the species-level entry, which holds no seed type.
    seed_type: draft.variety?.trim() ? normalizeSeedType(draft.seed_type) : '',
    nutrient_demand: normalizeNutrientDemand(draft.nutrient_demand),
    cultivation_type: normalizeCultivationType(draft.cultivation_type),
    cultivation_types: cultivationTypes,
    growth_duration_pre_cultivation_days: draft.growth_duration_pre_cultivation_days ?? null,
    growth_duration_direct_sowing_days: draft.growth_duration_direct_sowing_days ?? null,
    harvest_duration_days: draft.harvest_duration_days ?? null,
    annual_harvest_window: draft.annual_harvest_window ?? '',
    first_harvest_delay_years: draft.first_harvest_delay_years ?? null,
    propagation_duration_days: draft.propagation_duration_days ?? null,
    germination_temperature_optimal_min_c: draft.germination_temperature_optimal_min_c ?? null,
    germination_temperature_optimal_max_c: draft.germination_temperature_optimal_max_c ?? null,
    germination_temperature_min_c: draft.germination_temperature_min_c ?? null,
    germination_days_min: draft.germination_days_min ?? null,
    germination_days_max: draft.germination_days_max ?? null,
    germination_temperature_requirement: draft.germination_temperature_requirement ?? '',
    germination_light_requirement: draft.germination_light_requirement ?? '',
    stratification_days_min: draft.stratification_days_min ?? null,
    stratification_days_max: draft.stratification_days_max ?? null,
    stratification_temperature_min_c: draft.stratification_temperature_min_c ?? null,
    stratification_temperature_max_c: draft.stratification_temperature_max_c ?? null,
    germination_types: draft.germination_types ?? [],
    germination_pretreatment: draft.germination_pretreatment ?? '',
    specific_properties: { ...(draft.specific_properties ?? {}) },
    pests_diseases: draft.pests_diseases ?? '',
    plant_health: draft.plant_health ?? null,
    light_requirement: draft.light_requirement ?? '',
    water_requirement: draft.water_requirement ?? '',
    life_cycle: draft.life_cycle ?? '',
    recommended_planning_type: draft.planning_type ?? '',
    standing_time_years: draft.standing_time_years ?? null,
    winter_hardiness: draft.winter_hardiness ?? '',
    harvest_method: normalizeHarvestMethod(draft.harvest_method),
    expected_yield: draft.expected_yield ?? null,
    average_harvest_piece_weight_g: draft.average_harvest_piece_weight_g ?? null,
    average_harvest_bunch_weight_g: draft.average_harvest_bunch_weight_g ?? null,
    distance_within_row_m: centimetersToMeters(draft.distance_within_row_cm),
    row_spacing_m: centimetersToMeters(draft.row_spacing_cm),
    sowing_depth_m: centimetersToMeters(draft.sowing_depth_cm),
    sowing_depth_max_m: centimetersToMeters(draft.sowing_depth_max_cm),
    seed_rate_value: seedRateFallbackFields.seed_rate_value,
    seed_rate_unit: seedRateFallbackFields.seed_rate_unit,
    seed_rate_by_cultivation: seedRateFallbackFields.seed_rate_by_cultivation,
    thousand_kernel_weight_g: draft.thousand_kernel_weight_g ?? null,
    seeding_requirement: draft.seeding_requirement ?? null,
    seeding_requirement_type: normalizeSeedingRequirementType(draft.seeding_requirement_type),
    seed_packages: draft.seed_packages ?? [],
  };
}

export function buildPublicCropEditChanges(
  initial: Crop,
  draft: Crop,
  version: number,
  measurements: Measurements,
): Partial<PublicCrop> {
  const stored: Crop = {
    ...initial,
    ...buildInitialFormData(initial, undefined, measurements.system),
    notes: initial.notes,
  };
  const baseline = buildPublicCropUpdatePayload(stored, version);
  const payload = buildPublicCropUpdatePayload(keepStoredMeasurements(draft, stored, measurements), version);
  const changes: Partial<PublicCrop> = Object.fromEntries(
    Object.entries(payload).filter(([field, value]) =>
      JSON.stringify(value) !== JSON.stringify(baseline[field as keyof typeof baseline])),
  );
  // Older clients send only the minimum to set both ends of the range.
  if ('sowing_depth_m' in changes) changes.sowing_depth_max_m = payload.sowing_depth_max_m;
  return changes;
}
