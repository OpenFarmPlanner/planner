import type { Crop, PlantHealthSelections, PublicCropSyncFieldChange } from '../api/types';
import { mergeOfficialPlantHealth, officialPlantHealth, samePlantHealthIdentities } from './plantHealth';
import {
  arePublicValuesEqual,
  isEmptyPublicValue,
} from '../crop-library/components/publicCropLibrary/formatters';
import type { PublicCropSyncChoices } from './publicCropSync';
import type { Measurements } from '../utils/measurements';
import { readsTheSame } from './cropMeasurements';

/**
 * The Kultur form fields a library link compares and fills. Identity fields
 * (name, variety, species), provenance, colour and seed packages are not
 * values of the entry the user decides about.
 */
export const LIBRARY_LINK_FIELDS = [
  'notes',
  'seed_type',
  'crop_family',
  'nutrient_demand',
  'cultivation_types',
  'cultivation_type',
  'growth_duration_pre_cultivation_days',
  'growth_duration_direct_sowing_days',
  'harvest_duration_days',
  'annual_harvest_window',
  'first_harvest_delay_years',
  'propagation_duration_days',
  'germination_temperature_optimal_min_c',
  'germination_temperature_optimal_max_c',
  'germination_temperature_min_c',
  'germination_days_min',
  'germination_days_max',
  'germination_temperature_requirement',
  'germination_light_requirement',
  'stratification_days_min',
  'stratification_days_max',
  'stratification_temperature_min_c',
  'stratification_temperature_max_c',
  'germination_types',
  'germination_pretreatment',
  'specific_properties',
  'pests_diseases',
  'plant_health',
  'light_requirement',
  'water_requirement',
  'life_cycle',
  'standing_time_years',
  'winter_hardiness',
  'harvest_method',
  'expected_yield',
  'average_harvest_piece_weight_g',
  'average_harvest_bunch_weight_g',
  'distance_within_row_cm',
  'row_spacing_cm',
  'sowing_depth_cm',
  'sowing_depth_max_cm',
  'seed_rate_value',
  'seed_rate_unit',
  'seed_rate_by_cultivation',
  'seed_rate_direct_value',
  'seed_rate_direct_unit',
  'seed_rate_pre_cultivation_value',
  'seed_rate_pre_cultivation_unit',
  'thousand_kernel_weight_g',
  'seeding_requirement',
  'seeding_requirement_type',
] as const satisfies readonly (keyof Crop)[];

export type LibraryLinkField = (typeof LIBRARY_LINK_FIELDS)[number];

/** What ties `crop` to a library entry, or to none: what a pick in the form overwrites. */
export const libraryLinkMarkers = (crop: Partial<Crop>): Partial<Crop> => ({
  source_public_crop: crop.source_public_crop,
  source_public_version: crop.source_public_version,
  origin_type: crop.origin_type,
  is_modified_from_source: crop.is_modified_from_source,
});

/** Fields the Kultur form prefills, so their untouched default counts as empty. */
const FORM_DEFAULTS: Partial<Record<LibraryLinkField, unknown>> = {
  cultivation_type: 'pre_cultivation',
  cultivation_types: ['pre_cultivation'],
};

const isEmptyFormValue = (field: LibraryLinkField, value: unknown): boolean => (
  isEmptyPublicValue(value)
  || (field in FORM_DEFAULTS && arePublicValuesEqual(value, FORM_DEFAULTS[field]))
);

export interface LibraryLinkPlan {
  /** Library values for fields the user left empty. */
  fills: Partial<Crop>;
  /** Fields where the user's value and the library's differ. */
  conflicts: PublicCropSyncFieldChange[];
}

/**
 * What linking `libraryValues` into `formValues` does: empty fields take the
 * library value, and so does a value that reads the same after converting it;
 * a value the user entered that differs becomes a conflict for
 * the per-field sync choice. Nothing is overwritten here.
 */
export function planLibraryLink(
  formValues: Partial<Crop>,
  libraryValues: Partial<Crop>,
  measurements: Measurements,
): LibraryLinkPlan {
  const fills: Partial<Crop> = {};
  const conflicts: PublicCropSyncFieldChange[] = [];
  LIBRARY_LINK_FIELDS.forEach((field) => {
    const libraryValue = libraryValues[field];
    const formValue = formValues[field];
    if (field === 'plant_health') {
      const remote = officialPlantHealth(libraryValues.plant_health);
      const local = formValues.plant_health;
      if (!remote || samePlantHealthIdentities(local, remote)) return;
      if (local == null || (local.entries.length > 0 && !local.entries.some(entry => entry.catalogue_identity))) {
        fills.plant_health = mergeOfficialPlantHealth(local, remote);
      } else {
        conflicts.push({ field, local_value: local, public_value: remote, pushable: true });
      }
      return;
    }
    if (isEmptyPublicValue(libraryValue) || arePublicValuesEqual(formValue, libraryValue)) {
      return;
    }
    if (isEmptyFormValue(field, formValue) || readsTheSame(
      field, formValue, libraryValue, measurements, { ...formValues }, { ...libraryValues },
    )) {
      (fills as Record<string, unknown>)[field] = libraryValue;
      return;
    }
    conflicts.push({ field, local_value: formValue, public_value: libraryValue, pushable: true });
  });
  return { fills, conflicts };
}

/** The library values of the conflicts the user resolved in favour of the library. */
export function pickLibraryChoices(
  conflicts: readonly PublicCropSyncFieldChange[],
  choices: PublicCropSyncChoices,
): Partial<Crop> {
  return Object.fromEntries(conflicts
    .filter((change) => choices[change.field] !== 'mine')
    .map((change) => [change.field, change.field === 'plant_health'
      ? mergeOfficialPlantHealth(change.local_value as PlantHealthSelections | null, change.public_value as PlantHealthSelections | null)
      : change.public_value]));
}

/** The entry's non-empty values for the linked fields, e.g. for the general Kultur. */
export function pickLibraryLinkValues(libraryValues: Partial<Crop>): Partial<Crop> {
  return Object.fromEntries(LIBRARY_LINK_FIELDS
    .filter((field) => !isEmptyPublicValue(libraryValues[field]))
    .map((field) => [field, libraryValues[field]]));
}
