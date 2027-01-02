import type { SupportedLanguage } from '../i18n/languages';
import type { SpecificProperties } from '../crops/specificProperties';
export type GerminationTemperatureRequirement = '' | 'none' | 'cold_stratification' | 'frost_treatment';
export type GerminationLightRequirement = '' | 'none' | 'light' | 'dark';
import type {
  LifeCycle, LightRequirement, PlanningType, WaterRequirement, WinterHardiness,
} from '../crops/siteHealth';
export type GerminationType = 'cold' | 'frost' | 'light' | 'dark';

export interface PlantHealthSelection {
  name: string;
  catalogue_identity?: string;
}

export interface StagedPlantHealthMapping {
  crop_id: number;
  expected_updated_at: string;
  mappings: Array<{ local_name: string; catalogue_identity: string; catalogue_name?: string }>;
}

/** Null inherits; an empty entries array is an explicit empty override. */
export interface PlantHealthSelections {
  entries: PlantHealthSelection[];
}

export interface SeedPackage {
  id?: number;
  crop?: number;
  size_value: number;
  size_unit: 'g' | 'seeds';
  evidence_text?: string;
  last_seen_at?: string | null;
}

export interface Supplier {
  id?: number;
  name: string;
  homepage_url?: string;
  slug?: string;
  allowed_domains: string[];
  created_at?: string;
  updated_at?: string;
  created?: boolean;
}

export interface SupplierDeleteUsage {
  can_delete: boolean;
  crop_count: number;
  seed_demand_crop_count: number;
  supplier_data_crop_count: number;
  supplier_data_count: number;
  total_crop_count: number;
  crop_ids: number[];
}

export interface SupplierDeleteUndoPayload {
  supplier: {
    id: number;
    name: string;
    homepage_url: string;
    slug: string;
    allowed_domains: string[];
  };
  crop_ids: number[];
  seed_demand_crop_ids: number[];
  supplier_data: Array<{
    id: number;
    crop_id: number;
    supplier_name: string;
    supplier_url: string;
    supplier_product_name: string;
    supplier_product_url: string;
    seed_status?: SeedStatus;
    seed_exemption_status?: SeedExemptionStatus;
    packaging_sizes: SeedPackage[];
    thousand_kernel_weight_g: string | null;
    germination_rate: number | null;
    price: string | null;
    notes: string;
    source_url: string;
  }>;
}

export interface SupplierUnlinkDeleteResponse {
  affected_crop_count: number;
  undo_payload: SupplierDeleteUndoPayload;
}

export interface SupplierDeleteResponse {
  undo_payload: SupplierDeleteUndoPayload;
}

export interface SupplierRestoreUnlinkedDeleteResponse {
  supplier: Supplier;
  restored_crop_count: number;
  restored_supplier_data_count: number;
}

export type SeedRateUnit = 'g_per_m2' | 'g_per_lfm' | 'seeds_per_m2' | 'seeds_per_lfm' | 'seeds_per_plant';
export type CultivationType = 'pre_cultivation' | 'direct_sowing';
/**
 * A planting plan's cultivation type. `purchased_transplant` (bought-in young
 * plants) is plan-only: a crop never lists it, it is selectable whenever the
 * crop allows `pre_cultivation`.
 */
export type PlanCultivationType = CultivationType | 'purchased_transplant';

export interface SeedRateUnitConstraint {
  value_type: 'number' | 'integer';
  step: number;
  minimum: number;
}

export type SeedRateUnitConstraints = Record<SeedRateUnit, SeedRateUnitConstraint>;

export interface SeedRateConstraintsResponse {
  units: SeedRateUnitConstraints;
}

export interface SeedRateByCultivationEntry {
  value: number;
  unit: SeedRateUnit;
}

export type SeedRateByCultivation = Partial<Record<CultivationType, SeedRateByCultivationEntry>>;

export interface SeedRequirementEntry {
  value: number;
  unit: SeedRateUnit;
  safety_percent?: number;
}

export type SeedRequirements = Partial<Record<CultivationType, SeedRequirementEntry>>;

export type CropCreationOrigin = 'manual' | 'file_import' | 'library_import';

export interface Crop {
  /** Explicitly seed empty general-crop fields when creating this variety. */
  copy_values_to_crop?: boolean;
  /** Create only: link the new crop to this published library entry in the same request. */
  link_public_crop?: number | null;
  source_public_crop?: number | null;
  /** Provenance: the entry this crop was imported from or linked to; survives an unlink. */
  derived_from_public_crop?: number | null;
  source_public_version?: number | null;
  origin_type?: 'manual' | 'imported';
  creation_origin?: CropCreationOrigin | null;
  owned_public_crop_id?: number | null;
  owned_public_crop_role?: PublicCropOwnershipRole | null;
  is_modified_from_source?: boolean;
  /** True when the linked library entry has a newer version the user has not decided on yet. */
  public_update_available?: boolean;
  /** True when the user explicitly declined exactly the library version that is pending. */
  public_update_rejected?: boolean;
  /** True while the library moved or withdrew the linked entry and the project has not decided yet (#2762). */
  library_species_review?: boolean;
  /** Library species the project chose not to adopt in the crop species review. */
  library_species_kept?: number | null;
  /** Why pushing this copy into the public library is blocked, or null when it is allowed. */
  public_publish_blocked_reason?: PublicPublishBlockedReason | null;
  /** How many values a moderator did not accept, when the reason above is `values_not_accepted`; else 0. */
  public_not_accepted_count?: number;
  /** True while this crop's own library entry sits under a crop species no moderator reviewed yet. */
  public_crop_species_pending?: boolean;
  /** True while the user's own edit or new-publish proposal for this crop awaits moderation. */
  public_change_proposal_pending?: boolean;
  /** True when the crop has newer local changes beyond its active pending proposal (#2416). */
  public_change_proposal_has_updates?: boolean;
  /** Lifecycle status of the linked library entry; the link outlives a withdrawal or removal. */
  source_public_crop_status?: PublicCropStatus | null;
  /** Where the linked entry went when a crop species change withdrew it (#2762). */
  source_public_crop_replaced_by?: CropSpeciesChangePointer | null;
  /** Display name of the linked library entry, so the crop never needs the public endpoint for it. */
  source_public_crop_title?: string | null;
  /** The linked entry's own original language — read by a republish so it doesn't retag the entry. */
  source_public_crop_original_language?: string | null;
  /** Same predicate the `unlink-public-crop` endpoint applies. */
  can_unlink_public_crop?: boolean;
  /** True for the user's own withdrawn entry: publishing again brings it back. */
  can_republish_public_crop?: boolean;
  unlink_public_crop_blocked_reason?: 'crop_not_linked' | 'crop_link_owned' | null;
  /**
   * Model field names (e.g. `growth_duration_days`, `distance_within_row_m`) this
   * linked crop keeps locally: they stay out of every library diff, pull and push.
   */
  library_pinned_fields?: string[];
  /** Fields this crop may pin; empty while it is not linked to a library entry. */
  library_pinnable_fields?: string[];
  /** The linked entry's current value per pinned field (model units), shown passively. */
  library_pinned_values?: Record<string, unknown>;
  crop_species?: number | null;
  thousand_kernel_weight_g?: number;
  package_size_g?: number; // deprecated, replaced by seed_packages
  seeding_requirement?: number;
  seeding_requirement_type?: 'per_sqm' | 'per_plant' | '';
  seed_packages?: SeedPackage[];
  seed_rate_value?: number | null;
  seed_rate_unit?: SeedRateUnit | null;
  seed_rate_by_cultivation?: SeedRateByCultivation | null;
  seed_requirements?: SeedRequirements;
  seed_rate_direct_value?: number | null;
  seed_rate_direct_unit?: SeedRateUnit | null;
  sowing_calculation_safety_percent_direct?: number | null;
  seed_rate_pre_cultivation_value?: number | null;
  seed_rate_pre_cultivation_unit?: SeedRateUnit | null;
  sowing_calculation_safety_percent_pre_cultivation?: number | null;
  id?: number;
  name: string;
  /** Species name in the request language, after the fallback chain. */
  crop_display_name?: string | null;
  /** Language `crop_display_name` actually came from; '' when no translation exists. */
  crop_display_language_code?: string | null;
  /** Language imported public-library notes actually came from; null when no public description applies. */
  description_language_code?: string | null;
  /** Stored language code of notes imported from or shared with the crop library (#3069). */
  notes_language_code?: string;
  /** Every stored linked species name, keyed by language code. */
  crop_species_translations?: Record<string, string>;
  /** Every linked species name (translations, synonyms, regional names) — page search matches crops under these. */
  crop_species_search_names?: string[];
  /** Read-only EPPO code of the linked crop species (used for exports; not shown in project crop details). */
  eppo_code?: string;
  /**
   * Read-only scientific name of the linked crop species. Derived display fallback for an empty
   * effective `botanical_name` (see `botanicalNameFallback.ts`); never stored on the crop.
   */
  crop_species_scientific_name?: string;
  variety?: string;
  seed_supplier?: string;
  supplier?: Supplier | null;
  selected_seed_demand_supplier?: number | null;
  supplier_product_url?: string | null;
  supplier_data?: CropSupplierData[];
  supplier_data_input?: CropSupplierDataInput[];
  image_file?: MediaFileRef | null;
  image_file_id?: number | null;
  notes?: string;

  /** Botanical name of a plant family from `/plant-families/` (e.g. "Brassicaceae"); null when unset. */
  /** Latin name as the grower writes it; a Sorte without its own inherits the Kultur's. */
  botanical_name?: string;
  crop_family?: string | null;
  /** Localized name of the row's own `crop_family` (read-only). */
  crop_family_display_name?: string | null;
  /** Read-only free text from before the plant-family list; kept until a later release. */
  legacy_crop_family?: string;
  /** Set on a Sorte only and never inherited; blank means unknown. */
  seed_type?: 'open_pollinated' | 'f1_hybrid' | '';
  nutrient_demand?: 'low' | 'medium' | 'high' | '';
  /** Calendar years without this plant family on the same bed in between. */
  rotation_break_years?: number | null;
  /** Own effective break, else the family default, else null (read-only). */
  effective_rotation_break_years?: number | null;
  cultivation_type?: CultivationType | '';
  cultivation_types?: CultivationType[];
  /** The user's own tags; project data, never published. */
  tags?: string[];
  
  /** Null means not set; a variety then inherits the crop's value. */
  growth_duration_pre_cultivation_days?: number | null;
  growth_duration_direct_sowing_days?: number | null;
  /**
   * The API's alias for the default cultivation type's growth duration (#3500),
   * and the only one a library entry has. Project code uses the two above.
   */
  growth_duration_days?: number | null;
  harvest_duration_days?: number | null;
  /** One inclusive yearless interval as MM-DD/MM-DD, or blank. */
  annual_harvest_window?: string;
  first_harvest_delay_years?: number | null;
  propagation_duration_days?: number | null;
  germination_temperature_optimal_min_c?: number | null;
  germination_temperature_optimal_max_c?: number | null;
  germination_temperature_min_c?: number | null;
  germination_days_min?: number | null;
  germination_days_max?: number | null;
  germination_temperature_requirement?: GerminationTemperatureRequirement;
  germination_light_requirement?: GerminationLightRequirement;
  stratification_days_min?: number | null;
  stratification_days_max?: number | null;
  stratification_temperature_min_c?: number | null;
  stratification_temperature_max_c?: number | null;
  germination_types?: GerminationType[];
  germination_pretreatment?: string;
  specific_properties?: SpecificProperties;
  specific_property_profile?: string;
  plant_health?: PlantHealthSelections | null;
  pests_diseases?: string;
  /** Always an array in responses (#2393); a scalar is legacy write input or an old snapshot. */
  light_requirement?: LightRequirement | LightRequirement[] | '';
  water_requirement?: WaterRequirement | '';
  life_cycle?: LifeCycle | '';
  /** Default planning type of new plans; blank on a variety inherits (#2395). */
  planning_type?: PlanningType | '';
  /** Read-only resolved default: own, else the Kultur's, else single-cycle. */
  effective_planning_type?: PlanningType;
  standing_time_years?: number | null;
  estimated_canopy_diameter_m?: number | string | null;
  default_harvest_unit?: HarvestUnit | '';
  average_harvest_piece_weight_g?: number | string | null;
  average_harvest_bunch_weight_g?: number | string | null;
  winter_hardiness?: WinterHardiness | '';
  
  harvest_method?: 'per_plant' | 'per_sqm' | '';
  expected_yield?: number;
  
  distance_within_row_cm?: number;
  row_spacing_cm?: number;
  /** Lower bound of the sowing depth; one depth is a range of one (both bounds equal). */
  sowing_depth_cm?: number | null;
  sowing_depth_max_cm?: number | null;

  sowing_calculation_safety_percent?: number;
  
  display_color?: string;
  /** Saved project-local variety color. Null means the variety uses its general crop color. */
  display_color_override?: string | null;
  /** Resolved base or override color, for display only. */
  effective_display_color?: string;
  
  // Computed, read-only.
  plants_per_m2?: number | null;

  /**
   * Read-only inheritance data for a Sorte: the general Kultur it falls back to
   * (same project, same crop species, no variety) and the resolved value of
   * every inheritable field. The plain fields above always stay the row's *own*
   * values, so a field is inherited exactly when it appears in
   * `inherited_fields`. All three are absent/empty when there is nothing to
   * inherit from — a general Kultur, or a free-text Sorte without a species.
   */
  general_crop?: number | null;
  inherited_fields?: CropInheritableField[];
  effective_values?: Partial<Crop>;

  /**
   * The crop's own Anzucht/Direktsaat/Pflanzung/Ernte windows; a write replaces
   * the whole list. Project data, never synced with the crop library.
   */
  timing_windows?: CropTimingWindow[];
  /** Per kind the own windows, else (for a Sorte) the Kultur's, flagged `inherited` (read-only). */
  effective_timing_windows?: EffectiveCropTimingWindow[];
  /**
   * The crop's own named growing methods (#2912); a write replaces the whole
   * list. A linked Sorte has none and offers its Kultur's. Project data only.
   */
  growing_methods?: CropGrowingMethod[];
  /** The methods a plan of this crop can choose: own, or the Kultur's flagged `inherited` (read-only). */
  effective_growing_methods?: EffectiveCropGrowingMethod[];
  /** Months (1-12) an effective Anzucht or Direktsaat window overlaps this year, any environment (read-only). */
  sowing_months?: number[];
  /**
   * Per growing environment, the months that apply there: per kind its own
   * windows, otherwise the general ones, as the planting-plan hints resolve them (read-only).
   */
  sowing_months_by_environment?: Partial<Record<CultivationEnvironment, number[]>>;

  created_at?: string;
  updated_at?: string;
}

export type CropColorResetEntry = { id: number; updated_at: string };

/** The four kinds of crop timing windows, in display order. */
export type TimingWindowKind = 'pre_cultivation' | 'direct_sowing' | 'planting' | 'harvest';
/** `decade`: month plus third of the month; `iso_week`: ISO calendar weeks 1-52. */
export type TimingWindowUnit = 'decade' | 'iso_week';
export type TimingWindowDecade = 'early' | 'mid' | 'late';

/**
 * One timing window in exactly one unit; the other unit's fields are null.
 * Mirrors `TimingWindow` in backend/farm/services/timing_windows.py.
 */
export interface CropTimingWindow {
  kind: TimingWindowKind;
  unit: TimingWindowUnit;
  start_month: number | null;
  start_decade: TimingWindowDecade | null;
  end_month: number | null;
  end_decade: TimingWindowDecade | null;
  start_week: number | null;
  end_week: number | null;
  /**
   * The final growing environment the window is limited to (a parcel's
   * cultivation environment); null or missing means general.
   */
  environment?: CultivationEnvironment | null;
}

export interface EffectiveCropTimingWindow extends CropTimingWindow {
  inherited: boolean;
}

/**
 * A named growing method of a crop (#2912). Empty values use the crop's.
 * Mirrors `GrowingMethodSerializer` in backend/farm/crops/serializers/growing_methods.py.
 */
export interface CropGrowingMethod {
  /** Omitted for a new method; an existing id updates that method in place. */
  id?: number | null;
  name: string;
  cultivation_type: CultivationType;
  growth_duration_days: number | null;
  harvest_duration_days: number | null;
  propagation_duration_days: number | null;
  row_spacing_cm: number | null;
  distance_within_row_cm: number | null;
  timing_windows: CropTimingWindow[];
}

export interface EffectiveCropGrowingMethod extends CropGrowingMethod {
  id: number;
  inherited: boolean;
}

/** A plan date outside every applicable window of one kind (see docs/timing-windows.md). */
export interface TimingWindowFinding {
  kind: TimingWindowKind;
  /** ISO date that was checked. */
  date: string;
  /** The growing environment the windows are limited to; null when the general windows applied. */
  environment?: CultivationEnvironment | null;
  windows: CropTimingWindow[];
}

/**
 * Crop fields a Sorte inherits from its general Kultur. Mirrors
 * `CROP_INHERITABLE_FIELDS` in backend/farm/services/crop_inheritance.py.
 */
export type CropInheritableField =
  | 'crop_family'
  | 'nutrient_demand'
  | 'rotation_break_years'
  | 'cultivation_type'
  | 'cultivation_types'
  | 'growth_duration_days'
  | 'growth_duration_pre_cultivation_days'
  | 'growth_duration_direct_sowing_days'
  | 'harvest_duration_days'
  | 'annual_harvest_window'
  | 'first_harvest_delay_years'
  | 'propagation_duration_days'
  | 'germination_temperature_optimal_min_c'
  | 'germination_temperature_optimal_max_c'
  | 'germination_temperature_min_c'
  | 'germination_days_min'
  | 'germination_days_max'
  | 'germination_temperature_requirement'
  | 'germination_light_requirement'
  | 'stratification_days_min'
  | 'stratification_days_max'
  | 'stratification_temperature_min_c'
  | 'stratification_temperature_max_c'
  | 'germination_types'
  | 'germination_pretreatment'
  | 'pests_diseases'
  | 'plant_health'
  | 'light_requirement'
  | 'water_requirement'
  | 'life_cycle'
  | 'planning_type'
  | 'standing_time_years'
  | 'default_harvest_unit'
  | 'average_harvest_piece_weight_g'
  | 'average_harvest_bunch_weight_g'
  | 'winter_hardiness'
  | 'harvest_method'
  | 'expected_yield'
  | 'distance_within_row_cm'
  | 'row_spacing_cm'
  | 'sowing_depth_cm'
  | 'sowing_depth_max_cm'
  | 'sowing_calculation_safety_percent'
  | 'sowing_calculation_safety_percent_direct'
  | 'sowing_calculation_safety_percent_pre_cultivation'
  | 'thousand_kernel_weight_g'
  | 'seeding_requirement'
  | 'seeding_requirement_type'
  | 'seed_rate_direct_value'
  | 'seed_rate_direct_unit'
  | 'seed_rate_pre_cultivation_value'
  | 'seed_rate_pre_cultivation_unit'
  | 'tags';

export type SeedStatus = 'organic' | 'in_conversion' | 'conventional' | 'unknown';
export type SeedExemptionStatus = 'approved' | 'not_approved' | 'not_required' | 'unknown';

export interface SupplierSeedPackage extends Omit<SeedPackage, 'size_value'> {
  size_value: number | null;
  price?: number | string | null;
}

export interface CropSupplierData {
  id?: number;
  crop?: number;
  project?: number;
  supplier?: Supplier | null;
  supplier_id?: number | null;
  supplier_name?: string;
  supplier_name_input?: string;
  supplier_url?: string;
  supplier_product_name?: string;
  supplier_product_url?: string;
  seed_status?: SeedStatus;
  seed_exemption_status?: SeedExemptionStatus;
  packaging_sizes?: SupplierSeedPackage[];
  package_currency?: string;
  germination_rate?: number | null;
  price?: number | null;
  notes?: string;
  source_url?: string;
}

export interface CropSupplierDataInput {
  id?: number;
  supplier_id?: number | null;
  supplier_name_input?: string;
  supplier_name?: string;
  supplier_url?: string;
  supplier_product_name?: string;
  supplier_product_url?: string;
  seed_status?: SeedStatus;
  seed_exemption_status?: SeedExemptionStatus;
  packaging_sizes?: SupplierSeedPackage[];
  package_currency?: string;
  germination_rate?: number | null;
  price?: number | null;
  notes?: string;
  source_url?: string;
}




export interface PublicCrop {
  id: number;
  status: PublicCropStatus;
  removal_reason?: PublicCropRemovalReason | '';
  /** Set while a committed crop species change has withdrawn this entry (#2762). */
  replaced_by?: CropSpeciesChangePointer | null;
  name: string;
  variety?: string;
  notes?: string;
  crop_species?: number | null;
  /** Species common name already resolved into the request language. */
  crop_species_name?: string;
  /** Canonical, language-independent species label (editorial use). */
  crop_species_canonical_name?: string;
  /** Every stored species name, keyed by language code. */
  crop_species_translations?: Record<string, string>;
  /** Canonical name, translations, synonyms, and regional names used for Kulturart matching. */
  crop_species_search_names?: string[];
  /** Moderation state of the linked species; 'proposed' means still awaiting review. */
  crop_species_status?: CropSpecies['status'] | '';
  /** Species group (Sammelart) membership summary for the linked species, if any. */
  crop_species_group?: CropSpeciesGroupSummary | null;
  /** Read-only EPPO code of the linked crop species. */
  eppo_code?: string;
  /** Read-only scientific name of the linked crop species; derived fallback for an empty `botanical_name`. */
  crop_species_scientific_name?: string;
  /** Species name in the request language, after the fallback chain. */
  display_name?: string;
  /** Language `display_name` actually came from; '' when no translation exists. */
  display_language_code?: string;
  /** Public description in the request language, after the fallback chain. */
  description?: string;
  /** Language `description` actually came from; null when none exists. */
  description_language_code?: string | null;
  /** Every stored public description, keyed by language code. */
  translations?: Record<string, string>;
  original_language_code?: string;
  /** Botanical name of a plant family; null when unset. */
  /** Latin name as the grower writes it; a Sorte without its own inherits the Kultur's. */
  botanical_name?: string;
  crop_family?: string | null;
  crop_family_display_name?: string | null;
  /** Blank means unknown; always blank on a species-level entry. */
  seed_type?: 'open_pollinated' | 'f1_hybrid' | '';
  nutrient_demand?: 'low' | 'medium' | 'high' | '';
  cultivation_type?: CultivationType | '';
  cultivation_types?: CultivationType[];
  /** Days from planting to harvest (#3500). */
  growth_duration_pre_cultivation_days?: number | null;
  /** Days from direct sowing to harvest (#3500). */
  growth_duration_direct_sowing_days?: number | null;
  harvest_duration_days?: number | null;
  annual_harvest_window?: string;
  first_harvest_delay_years?: number | null;
  propagation_duration_days?: number | null;
  germination_temperature_optimal_min_c?: number | null;
  germination_temperature_optimal_max_c?: number | null;
  germination_temperature_min_c?: number | null;
  germination_days_min?: number | null;
  germination_days_max?: number | null;
  germination_temperature_requirement?: GerminationTemperatureRequirement;
  germination_light_requirement?: GerminationLightRequirement;
  stratification_days_min?: number | null;
  stratification_days_max?: number | null;
  stratification_temperature_min_c?: number | null;
  stratification_temperature_max_c?: number | null;
  germination_types?: GerminationType[];
  germination_pretreatment?: string;
  specific_properties?: SpecificProperties;
  specific_property_profile?: string;
  plant_health?: PlantHealthSelections | null;
  pests_diseases?: string;
  /** Always an array in responses (#2393); a scalar is legacy write input or an old snapshot. */
  light_requirement?: LightRequirement | LightRequirement[] | '';
  water_requirement?: WaterRequirement | '';
  life_cycle?: LifeCycle | '';
  /** Optional library recommendation; blank on a variety uses its general entry's (#2395). */
  recommended_planning_type?: PlanningType | '';
  standing_time_years?: number | null;
  average_harvest_piece_weight_g?: number | string | null;
  average_harvest_bunch_weight_g?: number | string | null;
  winter_hardiness?: WinterHardiness | '';
  harvest_method?: 'per_plant' | 'per_sqm' | '';
  expected_yield?: number | null;
  distance_within_row_m?: number | null;
  distance_within_row_cm?: number | null;
  row_spacing_m?: number | null;
  row_spacing_cm?: number | null;
  sowing_depth_m?: number | null;
  sowing_depth_cm?: number | null;
  sowing_depth_max_m?: number | null;
  sowing_depth_max_cm?: number | null;
  seed_rate_value?: number | null;
  seed_rate_unit?: SeedRateUnit | null;
  seed_rate_by_cultivation?: SeedRateByCultivation | null;
  seed_requirements?: SeedRequirements;
  seed_rate_direct_value?: number | null;
  seed_rate_direct_unit?: SeedRateUnit | null;
  seed_rate_pre_cultivation_value?: number | null;
  seed_rate_pre_cultivation_unit?: SeedRateUnit | null;
  thousand_kernel_weight_g?: number | null;
  seeding_requirement?: number | null;
  seeding_requirement_type?: 'per_sqm' | 'per_plant' | '';
  display_color?: string;
  seed_packages?: SeedPackage[];
  /** Only on the species-level entry; see docs/crop-companions.md. */
  companions?: PublicCropCompanion[];
  /** Own field-group provenance, curation status and protection metadata (#2418). */
  field_provenance?: Record<string, PublicCropFieldProvenance>;
  /** Effective provenance including inherited species-level curation (#2418). */
  effective_field_provenance?: Record<string, PublicCropFieldProvenance>;
  version: number;
  published_at?: string | null;
  created_at?: string;
  updated_at?: string;
  created_by_label?: string;
  /** True when the signed-in user is the contributor who published this entry. */
  is_contributor?: boolean;
  source_project_crop?: number | null;
  source_project?: number | null;
  /** Set when the active project already imported this entry; null otherwise. */
  project_import_status?: PublicCropProjectImportStatus | null;
  /** Number of project crops (across all projects) currently linked to this entry. */
  imported_crops_count?: number;
}

export type PublicCropFieldProvenanceStatus = 'community' | 'reviewed' | 'curated';

export type PublicCropProvenanceSourceKind =
  | 'reference'
  | 'extension'
  | 'trial'
  | 'seed_supplier'
  | 'community'
  | 'other';

export interface PublicCropProvenanceSource {
  url: string;
  title: string;
  kind?: PublicCropProvenanceSourceKind;
  note?: string;
}

export interface PublicCropFieldProvenance {
  status: PublicCropFieldProvenanceStatus;
  protected: boolean;
  sources: PublicCropProvenanceSource[];
  scope: string;
  author_label?: string;
  reviewed_by_label?: string;
  reviewed_at?: string | null;
  revision?: number | null;
  updated_at?: string | null;
  source_provided?: boolean;
  moderator_reviewed?: boolean;
  inherited?: boolean;
  inherited_from?: PublicCropEntryReference | null;
}

export interface PublicCropFieldProvenanceUpdate {
  status: PublicCropFieldProvenanceStatus;
  protected: boolean;
  sources: PublicCropProvenanceSource[];
  scope?: string;
}

export interface PublicCropProposedProvenance {
  sources: PublicCropProvenanceSource[];
  scope?: string;
}

export interface PublicCropUnavailableError {
  code?: 'public_crop_withdrawn' | 'public_crop_removed' | string;
  detail?: string;
  public_crop_id?: number;
  entry_status?: 'withdrawn' | 'removed';
  can_restore?: boolean;
  source_crop_id?: number | null;
  /** Where the entry went when a crop species change withdrew it (#2762). */
  replaced_by?: CropSpeciesChangePointer | null;
  /** Crop name in the request language; null unless the caller may know it (#3474). */
  display_name?: string | null;
  variety?: string | null;
  /** Null unless the caller moderates the library. */
  removal_reason?: PublicCropRemovalReason | null;
}

export interface PublicCropUpdateFieldChange {
  field: string;
  local_value: unknown;
  public_value: unknown;
  /** The copy changed this field since its baseline: applying overwrites a local edit. */
  locally_changed?: boolean;
  /** @deprecated Use `locally_changed` with `pinnable`; kept for clients of the earlier dialog. */
  can_keep_local?: boolean;
  /** May be kept locally ("Nur lokal"): a pinnable field with a project value. */
  pinnable?: boolean;
  /** Why it may not (backend `library_pin_blocked_reason`); null exactly when `pinnable`. */
  pin_blocked_reason?: PublicCropSyncPinBlockedReason | null;
  /** Why applying the update leaves this field alone (backend `library_pull_blocked_reason`). */
  pull_blocked_reason?: PublicCropSyncPullBlockedReason | null;
  /** The project's value was proposed for the library and a moderator did not accept it (#3232). */
  not_accepted?: boolean;
  /** The moderator's note written specifically for this field's group; empty when there is none or this reader may not see it (#3361). */
  moderator_note?: string;
}

/** A contribution's general moderator note and the listed fields it applies to (#3361). */
export interface PublicCropModeratorNote {
  note: string;
  fields: string[];
}

/** A locally pinned field whose library value moved since the copy's baseline. */
export interface PublicCropPinnedFieldChange {
  field: string;
  local_value: unknown;
  previous_public_value: unknown;
  public_value: unknown;
}

/**
 * Preview of the pending library update for one imported project crop.
 * `available: false` means the copy is already on the library's current
 * version (or is not linked to a published entry at all).
 */
export interface CropPublicUpdate {
  available: boolean;
  public_crop_id?: number;
  public_crop_name?: string;
  public_version?: number;
  local_version?: number | null;
  has_local_changes?: boolean;
  /** True when this exact public version was already declined by the user. */
  is_rejected?: boolean;
  /** General moderator notes from declined contributions, grouped with the listed fields they apply to (#3361). */
  moderator_notes?: PublicCropModeratorNote[];
  changes?: PublicCropUpdateFieldChange[];
  /** Pinned fields the update leaves alone although the library changed them. */
  pinned_changes?: PublicCropPinnedFieldChange[];
}

/** One field where a crop and its public entry differ, for the field-by-field sync. */
export interface PublicCropSyncFieldChange {
  field: string;
  local_value: unknown;
  public_value: unknown;
  /** Whether this user may write the local value into the entry (e.g. not the fixed `name`, not an empty value). */
  pushable: boolean;
  /** Why it may not (backend preview); null exactly when `pushable`. */
  push_blocked_reason?: PublicCropSyncPushBlockedReason | null;
  /** Kept locally right now; choosing the library or the local value releases the pin. */
  pinned?: boolean;
  /** May be kept locally ("Nur lokal"): a pinnable field with a local value. */
  pinnable?: boolean;
  /** Why it may not (backend `library_pin_blocked_reason`); null exactly when `pinnable`. */
  pin_blocked_reason?: PublicCropSyncPinBlockedReason | null;
  /** Why taking the library value leaves the project's (backend `library_pull_blocked_reason`). */
  pull_blocked_reason?: PublicCropSyncPullBlockedReason | null;
  /** The local value is inherited from the project's general crop, not set on the variety: never shared by default. */
  local_inherited?: boolean;
  /** Effectively protected on the entry or its species-level entry (#2418). */
  protected?: boolean;
  protected_inherited?: boolean;
  requires_review_for_push?: boolean;
  /** Why a shared value of this field goes to review (#2419); null when it would publish directly. */
  push_review_reason?: CropLibraryContributionRouteReason | null;
  /** Why a shared value of this field publishes directly (#2578); null when reviewed or inactive. */
  push_live_reason?: CropLibraryContributionRouteReason | null;
  provenance?: PublicCropFieldProvenance | null;
  /** The project's value was proposed for the library and a moderator did not accept it (#3232). */
  not_accepted?: boolean;
  /** The moderator's note written specifically for this field's group; empty when there is none or this reader may not see it (#3361). */
  moderator_note?: string;
}

/**
 * `identity`: the fixed name or a variety this user may not rename; `empty`: no local value;
 * `own_names`: only own pest names, which are never shared (#3490).
 */
export type PublicCropSyncPushBlockedReason = 'identity' | 'empty' | 'own_names';

/** `identity`: name/variety; `species_invariant`: a linked Sorte's species fields; `empty` and `own_names` as above. */
export type PublicCropSyncPinBlockedReason = 'identity' | 'species_invariant' | 'empty' | 'own_names';

/** `library_value_out_of_range`: the library holds a number outside the allowed crop range (#1252). */
export type PublicCropSyncPullBlockedReason =
  | 'library_value_out_of_range'
  | 'crop_name_conflict'
  | 'crop_variety_conflict';

export interface CropPublicSyncPreview {
  crop_updated_at?: string;
  public_crop_id: number;
  public_version: number;
  /** Every shared value of the user goes to the moderation queue. */
  requires_moderation: boolean;
  contribution_policy?: CropLibraryContributionPolicy;
  /** Stored language of the crop's notes when imported from or shared with the library (#3069). */
  notes_language_code?: string;
  /** Original language of the target public entry (#3069). */
  public_original_language_code?: string;
  /** General moderator notes from declined contributions, grouped with the listed fields they apply to (#3361). */
  moderator_notes?: PublicCropModeratorNote[];
  changes: PublicCropSyncFieldChange[];
}

/** Who a contribution policy applies to (#2419); derived from the account and credential. */
export type CropLibraryContributionTier =
  | 'moderator'
  | 'direct_token'
  | 'trusted'
  | 'ordinary'
  | 'review_required'
  | 'contributions_disabled'
  | 'api_token'
  | 'declared_agent'
  | 'legacy_live'
  | 'legacy_reviewed';

export interface CropLibraryContributionPolicy {
  tier: CropLibraryContributionTier;
  direct_publication_enabled: boolean;
  /** No value of this caller publishes directly. */
  reviews_everything: boolean;
}

/** Why a field group published directly or waits for review (#2419, #2578). */
export type CropLibraryContributionRouteReason =
  | 'missing_value'
  | 'same_as_inherited'
  | 'trusted_contributor'
  | 'library_editor'
  | 'new_identity'
  | 'own_unused_entry'
  | 'protected'
  | 'changes_existing_value'
  | 'overrides_inherited'
  | 'removes_value'
  | 'cultivation_methods'
  | 'risky_group'
  | 'sources_need_review'
  | 'identity'
  | 'account_review_required'
  | 'api_token'
  | 'declared_agent'
  | 'direct_publication_paused'
  | 'new_general_entry'
  | 'species_pending'
  | 'possible_duplicate'
  | 'identity_ambiguous'
  | 'entry_not_published'
  | 'moderated';

export interface CropLibraryContributionGroupRoute {
  group: string;
  fields: string[];
  route: 'live' | 'review';
  reason: CropLibraryContributionRouteReason;
}

/**
 * Routing recorded for a contribution. Contributions created before routing
 * was stored are serialized as `{}`, so every member may be absent (#2602).
 */
export type CropLibraryContributionRouting = {
  whole_review_reason?: CropLibraryContributionRouteReason | null;
  whole_live_reason?: CropLibraryContributionRouteReason | null;
  groups?: CropLibraryContributionGroupRoute[];
};

/** Which field groups of one submission went live and which wait for review (#2419). */
export interface CropLibraryContributionOutcome {
  live_groups: CropLibraryContributionGroupRoute[];
  pending_groups: CropLibraryContributionGroupRoute[];
  whole_review_reason: CropLibraryContributionRouteReason | null;
  whole_live_reason: CropLibraryContributionRouteReason | null;
  /** The live record of the published part, if any. */
  live_contribution: number | null;
}

export interface CropPublicSyncRequest {
  plant_health_mappings?: StagedPlantHealthMapping[];
  expected_updated_at?: string;
  public_crop_id: number;
  base_version: number;
  /** Fields that take the library's value locally. */
  pull_fields: string[];
  /** Fields whose local value is written into the library entry. */
  push_fields: string[];
  /** Fields kept locally (pinned); a pinned field named in pull/push is released. */
  pin_fields?: string[];
  accepted_public_library_terms?: boolean;
  /** Optional contributor-supplied source/scope per field group (#2579). */
  proposed_provenance?: Record<string, PublicCropProposedProvenance>;
  /** Target language version when sharing notes (#3069). */
  notes_language_code?: string;
}

export type ProposalSubmissionOutcome =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'no_op'
  | 'withdrawn';

export interface CropPublicSyncResponse {
  /** `pending_moderation`: the pushed values became or updated an edit proposal. */
  operation: 'synced' | 'pending_moderation' | 'no_op' | 'withdrawn';
  proposal_outcome?: ProposalSubmissionOutcome | null;
  crop: Crop;
  change_proposal: PublicCropChangeProposal | null;
  contribution?: CropLibraryContributionOutcome | null;
}

export interface PublicCropProjectImportStatus {
  crop_id: number;
  crop_name: string;
  is_modified_from_source: boolean;
  /**
   * True when re-importing this entry would change nothing in the project —
   * the copy already carries the library's current values, or differs only in
   * values a moderator did not accept.
   * The update action is disabled on it, so the no-op never has to be
   * explained after the fact.
   */
  is_up_to_date: boolean;
}

export interface PublicCropTranslations {
  original_language_code: string;
  translations: Record<string, string>;
  crop_species_translations?: Record<string, string>;
}

export type PublicCropChangeProposalStatus =
  | 'pending'
  | 'approved'
  | 'partially_approved'
  | 'rejected'
  | 'withdrawn'
  | 'closed'
  | 'merged'
  /** Published directly without a moderator's review (#2419). */
  | 'live'
  /** Published directly, then reverted by a moderator. */
  | 'reverted';

/** An edit to an existing entry, or a brand-new publish awaiting approval. */
/** `species_correction`: a crop species correction a moderator's token prepared (#2931). */
export type PublicCropChangeProposalKind = 'edit' | 'new_publish' | 'species_correction';

export type CropLibraryContributionKind = 'new_publish' | 'edit' | 'sync_push' | 'restore' | 'species_correction';

export type CropLibraryContributionStatusFilter = 'all' | PublicCropChangeProposalStatus;

export interface CropLibraryContributionStatusCounts {
  all: number;
  pending: number;
  approved: number;
  partially_approved: number;
  rejected: number;
  withdrawn: number;
  closed: number;
  merged: number;
  /** Only while contributor trust is active (#2419). */
  live?: number;
  reverted?: number;
}

export interface CropLibraryContributionEntry {
  id: number;
  label: string;
  name: string;
  variety: string;
  status: string;
  version: number;
  crop_species_id: number | null;
  crop_species_name: string | null;
}

export interface CropLibraryContributionContributor {
  display_name: string | null;
  is_self: boolean;
}

export interface CropLibraryContributionReviewer {
  display_name: string | null;
}

export interface CropLibraryContributionSourceProject {
  id: number;
  name: string;
}

export interface CropLibraryContributionMergedTarget {
  id: number;
  status: PublicCropChangeProposalStatus;
  summary: string;
  public_crop_id: number;
  public_crop_label: string;
}

export interface CropLibraryContributionComment {
  scope: 'proposal' | 'field_group';
  group: string | null;
  fields: string[];
  decision: string | null;
  comment: string;
  author: CropLibraryContributionReviewer | null;
  created_at: string | null;
}

export interface ProposalConsolidationEvent {
  at: string;
  action: 'updated' | 'merged' | 'withdrawn_noop';
  revision: number;
  updated_groups?: string[];
  cancelled_groups?: string[];
  source_proposal_id?: number;
  merged_by?: string | null;
  summary?: string;
}

export type ProposalMergeCandidateReason =
  | 'same_contributor_duplicate'
  | 'same_entry_other_contributor'
  | 'pending_exact_identity';

export interface PublicCropProposalMergeCandidateContributor {
  display_name: string | null;
  trust_level?: ContributorTrustLevel | null;
  /** Account id; present only for a moderator's browser session (#3159). */
  id?: number | null;
}

export interface PublicCropProposalMergeCandidate {
  proposal_id: number;
  public_crop_id: number;
  public_crop_label: string;
  kind: CropLibraryContributionKind;
  revision: number;
  contributor: PublicCropProposalMergeCandidateContributor;
  fields: string[];
  created_at: string | null;
  updated_at: string | null;
  match_reason: ProposalMergeCandidateReason;
  can_merge: boolean;
  /** False for an edit of the same entry that shares no field group (#2936). */
  blocks_bulk_approval?: boolean;
}

export interface CropLibraryContribution {
  id: number;
  status: PublicCropChangeProposalStatus;
  kind: CropLibraryContributionKind;
  proposal_kind: PublicCropChangeProposalKind;
  summary: string;
  origin_api: boolean;
  origin_declared_agent: boolean;
  public_crop: CropLibraryContributionEntry;
  source_project: CropLibraryContributionSourceProject | null;
  base_version: number | null;
  base_status: PublicCropChangeProposalBaseStatus;
  revision?: number;
  restore_version: number | null;
  contributor: CropLibraryContributionContributor;
  reviewer: CropLibraryContributionReviewer | null;
  reviewed_at: string | null;
  review_note: string;
  withdrawn_at: string | null;
  merged_into: CropLibraryContributionMergedTarget | null;
  /** The other half of a mixed submission: the live record of a queued one, or the reverse. */
  paired_contribution?: { id: number; status: PublicCropChangeProposalStatus } | null;
  routing?: CropLibraryContributionRouting | null;
  reverted_at?: string | null;
  can_withdraw: boolean;
  created_at: string;
  updated_at: string;
}

export interface CropLibraryContributionDetail extends CropLibraryContribution {
  /** Last change of the values after the submission (#3495); null if never changed. */
  values_updated_at?: string | null;
  proposed_data: Partial<PublicCrop>;
  group_decisions: PublicCropProposalGroupDecision[];
  consolidation_events?: ProposalConsolidationEvent[];
  review: PublicCropProposalReview;
  moderator_comments: CropLibraryContributionComment[];
}

export interface CropLibraryContributionsListResponse {
  count: number;
  next: string | null;
  previous: string | null;
  status_counts: CropLibraryContributionStatusCounts;
  results: CropLibraryContribution[];
}

export type PublicCropChangeProposalBaseStatus = 'recorded' | 'unknown' | 'not_applicable';

/** The state a moderator reviewed, which an approval or rejection must still match. */
export interface PublicCropChangeProposalReviewedState {
  expected_version: number;
  expected_proposal_updated_at: string;
  expected_proposal_revision?: number;
  /** Explicit confirmation for a proposal without a recorded base. */
  review_against_current?: boolean;
  /** `submitted_at` of the AI suggestion shown in the review; only that one is evaluated (#2751). */
  ai_suggestion_submitted_at?: string;
}

export type PublicCropProposalGroupDecisionValue = 'accept' | 'reject';

/** A moderator's decision on one field group of a proposal (#2415). */
export interface PublicCropProposalGroupDecision {
  group: string;
  decision: PublicCropProposalGroupDecisionValue;
  note: string;
  /** The proposed fields of the group; set on recorded decisions. */
  fields?: string[];
  /** Echoes a conflicting group's token when its proposed value is accepted (#2936). */
  conflict_token?: string;
  /** Recorded when an accepted conflicting group replaced a newer value (#2936). */
  replaced_newer_value?: boolean;
}

/** A field as an entry stores and shows it: a variety shows its species entry's value while unset. */
export interface PublicCropProposalFieldState {
  value: unknown;
  effective: unknown;
  inherited_from: number | null;
  inherited_version?: number | null;
}

/** How a proposed value relates to what the entry shows without it. */
export type PublicCropProposalFieldChange =
  | 'unchanged'
  | 'added'
  | 'changed'
  | 'removed'
  | 'inherits'
  | 'overrides_inherited'
  | 'same_as_inherited';

export type PublicCropProposalGroupStatus =
  | 'apply'
  | 'unchanged'
  | 'already_applied'
  | 'conflict'
  | 'unknown_base'
  | 'new';

export interface PublicCropProposalGroupReview {
  key: string;
  fields: string[];
  status: PublicCropProposalGroupStatus;
  /** The group when the proposal was submitted; `null` when unknown or for a new entry. */
  base: Record<string, PublicCropProposalFieldState> | null;
  /** The group now; for a new entry, what it would show without the proposed values. */
  current: Record<string, PublicCropProposalFieldState>;
  proposed: Record<string, unknown>;
  changes: Partial<Record<string, PublicCropProposalFieldChange>>;
  /** Whether the moderator decides this group; no-op groups need no decision. */
  decidable: boolean;
  /** Whether the group may be rejected on its own (never a new entry's identity or a restore). */
  rejectable: boolean;
  /** Set on a conflict whose proposed value may be taken over after review (#2936). */
  conflict_token?: string | null;
  /** Whether the group is effectively protected directly or via its species entry (#2418). */
  protected?: boolean;
  /** Whether effective protection comes from the species entry rather than the variety itself (#2418). */
  protected_inherited?: boolean;
  /** Reviewed or curated, own or inherited; a prepared change to it needs its own decision (#2931). */
  reviewed?: boolean;
  /** Effective provenance currently attached to this field group (#2418). */
  current_provenance?: PublicCropFieldProvenance | null;
  /** Unreviewed source/context supplied with this proposal for this field group (#2418). */
  proposed_provenance?: PublicCropFieldProvenance | null;
  /** Target language version when this group modifies notes (#3069). */
  notes_language_code?: string | null;
  /** Original-language notes shown as read-only reference when adding a new language version (#3392). */
  notes_original_reference?: PublicCropNotesOriginalReference | null;
}

/** Original-language notes shown as read-only reference when adding a new language version (#3392). */
export interface PublicCropNotesOriginalReference {
  language_code: string;
  text: string;
}

export type PublicCropProposalReviewStatus =
  | 'approvable'
  | 'conflict'
  | 'unknown_base'
  | 'invalid'
  | 'identity_conflict'
  | 'dependency_pending'
  | 'parent_changed'
  | 'not_pending';

export interface PublicCropEntryReference {
  id: number;
  label: string;
}

/** Earlier declined decision of the same contributor for the same proposed value (#3360, #3432). */
export interface PublicCropEarlierDeclinedDecision {
  proposal_id: number;
  reviewed_at: string | null;
  /** Note written specifically for this field's group; empty when there was none. */
  note: string;
  /** General review note of the earlier contribution, shown once above the field list (#3432). */
  general_note?: string;
}

/** The moderator-only field-group review of a proposal (#2414, #2415, #2416). */
export interface PublicCropProposalReview {
  proposal: number;
  proposal_updated_at: string;
  proposal_revision?: number;
  kind: PublicCropChangeProposalKind;
  status: PublicCropProposalReviewStatus;
  base_status: PublicCropChangeProposalBaseStatus;
  base_version: number | null;
  current_version: number;
  bulk_eligible: boolean;
  /** Why a bulk approval leaves the proposal to single review (#2394), or `null`. */
  bulk_blocker?: PublicCropBulkApprovalBlocker | null;
  groups: PublicCropProposalGroupReview[];
  /** The types whose growth duration the reviewed entry shows (#3500); empty when unknown. */
  growth_duration_types?: CultivationType[];
  /** A new entry's values it would show from its species entry. */
  inherited: Record<string, PublicCropProposalFieldState>;
  inherits_from: PublicCropEntryReference | null;
  identity_conflict: PublicCropEntryReference | null;
  decisions: PublicCropProposalGroupDecision[];
  merge_candidates?: PublicCropProposalMergeCandidate[];
  /** Advisory name hints of a new variety within its species (#2421). */
  name_suggestions?: PublicCropNameSuggestion[];
  type_name_match?: PublicCropTypeNameMatch | null;
  /** The species' canonical name and translations, to name it in the UI language. */
  type_name_species?: PublicCropTypeNameSpecies | null;
  /** The contributor's own explanation submitted with a new publication. */
  contributor_note?: string;
  /** An AI client's suggested decision, in a moderator's own session only (#2751). */
  ai_suggestion?: PublicCropModerationSuggestion | null;
  /** Earlier declined decisions by field name, in a moderator's own session only (#3360). */
  earlier_declined_values?: Record<string, PublicCropEarlierDeclinedDecision>;
  /** The change package of a change a moderator's token prepared (#2931). */
  package?: number | null;
  /** A prepared crop species correction, before and after (#2931). */
  species_correction?: PublicCropSpeciesCorrectionReview | null;
}

/** A crop species reference in a species correction review (#2931). */
export interface PublicCropSpeciesReference {
  id: number;
  name: string;
  status: string;
}

/** What a prepared crop species correction changes (#2931). */
export interface PublicCropSpeciesCorrectionReview {
  from_species: PublicCropSpeciesReference | null;
  to_species: PublicCropSpeciesReference | null;
  variety_from: string;
  variety_to: string;
  variety_changed: boolean;
  name_from: string;
  /** The entry's name and variety after the correction. */
  resulting_name: string;
  note: string;
}

/** A queue row's prepared crop species correction (#2931); `variety` is absent when unchanged. */
export interface PublicCropSpeciesCorrection {
  crop_species: number;
  crop_species_name: string;
  variety?: string;
  note: string;
}

/** Crop-library changes one moderator token prepared, waiting for confirmation (#2931). */
export interface PublicCropChangePackage {
  id: number;
  token_name: string;
  token_prefix: string;
  status: 'open' | 'completed';
  prepared_by_label: string;
  /** Only the preparer may discard the remaining changes. */
  is_mine: boolean;
  pending_count: number;
  confirmed_count: number;
  /** The pending changes, serialized like the queue rows. */
  proposals: PublicCropChangeProposal[];
  created_at: string;
  updated_at: string;
}

/** What an AI client recommends for a pending contribution (#2751). */
export type ModerationSuggestionRecommendation = 'approve' | 'reject' | 'unclear';

/** A queue row's mark of an AI suggestion (#2751). */
export interface PublicCropModerationSuggestionMarker {
  recommendation: ModerationSuggestionRecommendation;
  /** The contribution or its entry changed since the suggestion; it cannot be taken over. */
  outdated: boolean;
  /** True when a suggested approval leaves out at least one field group (#3165). */
  partial?: boolean;
}

/**
 * An AI client's suggested decision as the moderation view shows it (#2751).
 * Every text is untrusted plain text; `sources` may hold only http(s) links.
 */
export interface PublicCropModerationSuggestion extends PublicCropModerationSuggestionMarker {
  reason: string;
  group_decisions: PublicCropProposalGroupDecision[];
  sources: string[];
  review_note_draft: string;
  proposal_revision: number;
  entry_version: number;
  submitted_at: string;
  connection_kind: 'mcp_connection' | 'api_token';
  /** The OAuth client or API token name the suggestion came through. */
  connection_name: string;
}

/** How moderators decided on AI suggestions in the last `window_days` days, without names (#2751). */
export interface PublicCropModerationSuggestionEvaluation {
  window_days: number;
  matched: number;
  changed: number;
  opposite: number;
  unclear: number;
  total: number;
}

/** Why a bulk approval leaves a proposal to single review (#2394). */
export type PublicCropBulkApprovalBlocker =
  | 'not_pending'
  | 'conflict'
  | 'invalid'
  | 'unknown_base'
  | 'identity_conflict'
  | 'dependency_pending'
  | 'parent_changed'
  | 'protected'
  | 'possible_duplicate'
  /** A prepared crop species correction that also renames the variety (#2931). */
  | 'identity_change'
  /** A moderator question waits for the contributor's reply (#2753). */
  | 'question_open'
  /** The contributor's reply waits for a moderator (#2753). */
  | 'reply_unread';

/** One selected proposal in the bulk-approval preview (#2394). */
export interface PublicCropBulkApprovalPreviewItem {
  proposal: number;
  eligible: boolean;
  blocker: PublicCropBulkApprovalBlocker | null;
  /** The selected general entry's proposal a variety is approved after. */
  depends_on: number | null;
  review: PublicCropProposalReview | null;
}

export interface PublicCropBulkApprovalPreview {
  limit: number;
  results: PublicCropBulkApprovalPreviewItem[];
}

export interface PublicCropBulkApprovalItem {
  proposal: number;
  expected_version: number;
  expected_proposal_updated_at: string;
  expected_proposal_revision: number;
}

export type PublicCropBulkApprovalOutcome = 'approved' | 'skipped' | 'failed';

/** The outcome of one item; `reason` is a blocker, `stale` or a failure code. */
export interface PublicCropBulkApprovalResultItem {
  proposal: number;
  outcome: PublicCropBulkApprovalOutcome;
  reason: string | null;
  status: PublicCropChangeProposalStatus | null;
}

export interface PublicCropBulkApprovalResult {
  results: PublicCropBulkApprovalResultItem[];
  approved: number;
  skipped: number;
  failed: number;
}

export interface PublicCropChangeProposal {
  id: number;
  public_crop: number;
  /** Display name of the entry, so the cross-entry queue can label a row. */
  public_crop_label?: string;
  /** The entry's stored name in its original language, never localized. */
  public_crop_name?: string;
  /** The crop species of the entry, for the queue's crop filter (#2757); null without one. */
  public_crop_species_id?: number | null;
  /** Species name in the moderator's language (the stored name without a species). */
  public_crop_species_name?: string;
  /** The stored name, only when it differs from the species name shown. */
  public_crop_original_name?: string;
  /** Language the original name is in; empty when unknown. */
  public_crop_original_language_code?: string;
  kind?: PublicCropChangeProposalKind;
  /** Submitted through a ProjectApiToken. Derived from the credential. */
  origin_api?: boolean;
  /** Self-declared automated client — context for a moderator, never trusted. */
  origin_declared_agent?: boolean;
  summary: string;
  proposed_data: Partial<PublicCrop>;
  proposed_provenance?: Record<string, PublicCropFieldProvenance>;
  restore_version?: number | null;
  /** Current version of the entry; approval sends back the version that was reviewed. */
  public_crop_version?: number;
  /** Entry version an edit proposal was submitted against. */
  base_version?: number | null;
  /** `unknown` for edit proposals submitted before their base was recorded. */
  base_status?: PublicCropChangeProposalBaseStatus;
  revision?: number;
  consolidation_events?: ProposalConsolidationEvent[];
  /** Last change of the values after the submission (#3495); null if never changed. */
  values_updated_at?: string | null;
  status: PublicCropChangeProposalStatus;
  proposed_by_label?: string;
  /** Account id of the contributor; only for a moderator's own session, to open the trust controls. */
  contributor_id?: number | null;
  /** Explicit UI language setting of the contributor; only for a moderator's own session (#3163). */
  contributor_language?: string | null;
  /** The live record of a mixed submission's published part (#2419). */
  paired_contribution?: number | null;
  routing?: CropLibraryContributionRouting | null;
  reviewed_by_label?: string;
  review_note?: string;
  /** The decision on each field group, when the proposal was decided group by group. */
  group_decisions?: PublicCropProposalGroupDecision[];
  reviewed_at?: string | null;
  withdrawn_at?: string | null;
  created_at?: string;
  updated_at?: string;
  /** Message thread state, in a moderator's own session only (#2753). */
  message_state?: ContributionMessageState | null;
  /** When the oldest reply still waiting for a moderator was sent, in the "New replies" view. */
  reply_waiting_since?: string | null;
  /** An AI client's suggestion, in a moderator's own session queue only (#2751). */
  ai_suggestion?: PublicCropModerationSuggestionMarker | null;
  /** Number of internal moderator notes, in a moderator's own session only (#3166). */
  internal_note_count?: number;
  /** The change package of a change a moderator's token prepared (#2931). */
  package?: number | null;
  /** A prepared crop species correction (#2931); `null` for every other kind. */
  species_correction?: PublicCropSpeciesCorrection | null;
}

/** Where a contribution's conversation stands for the moderators (#2753). */
export type ContributionMessageState = 'question_open' | 'reply_received' | 'reply_handled';

/** The moderation queue views; `new_replies` lists contributions of any status (#2753). */
export type PublicCropChangeProposalQueueStatus = 'pending' | 'rejected' | 'new_replies';

/** A page of the moderation queue; the "New replies" view adds the decided ones the badge counts. */
export interface PublicCropChangeProposalQueuePage extends PaginatedResponse<PublicCropChangeProposal> {
  decided_count?: number;
}

/**
 * One entry of a contribution's conversation (#2753): a message, or the
 * moderators' decision note at its place in time. `body` is plain text
 * written by a person; it is shown verbatim and never translated.
 */
export interface ContributionMessageEntry {
  id: number | null;
  kind: 'message' | 'decision';
  author_role: 'contributor' | 'moderator';
  author_label: string | null;
  /** Account id for contributor messages in a moderator's browser session only (#3159). */
  author_id?: number | null;
  is_self: boolean;
  status: PublicCropChangeProposalStatus | null;
  body: string;
  /** Decision entries only: the outcome per field group of a partial approval (#3233). */
  groups?: ContributionDecisionGroupOutcome[];
  created_at: string;
  handled: boolean;
}

/** What a field-group review did with some proposed fields, with the moderator's note. */
export interface ContributionDecisionGroupOutcome {
  fields: string[];
  decision: PublicCropProposalGroupDecisionValue;
  note?: string;
}

export type ContributionReplyUnavailableReason = 'closed' | 'not_available' | 'limit_reached';

interface ContributionMessageThreadBase {
  contribution: number;
  status: PublicCropChangeProposalStatus;
  entries: ContributionMessageEntry[];
  state: ContributionMessageState | null;
  max_length: number;
}

/** The contributor's view of their contribution's conversation. */
export interface ContributorMessageThread extends ContributionMessageThreadBase {
  can_reply: boolean;
  reply_unavailable_reason: ContributionReplyUnavailableReason | null;
  streak_limit: number;
}

/** A moderator's view; `proposal` lets a notification open the contribution directly. */
export interface ModeratorMessageThread extends ContributionMessageThreadBase {
  can_send: boolean;
  has_unhandled_reply: boolean;
  proposal?: PublicCropChangeProposal;
}

export type ContributionInternalNoteAuthorState = 'active' | 'former_moderator' | 'deleted';

export interface ContributionInternalNote {
  id: number;
  author_state: ContributionInternalNoteAuthorState;
  author_id: number | null;
  author_label: string;
  is_self: boolean;
  body: string;
  created_at: string;
  can_delete: boolean;
}

export interface ContributionInternalNotesPayload {
  contribution: number;
  status: PublicCropChangeProposalStatus;
  can_write: boolean;
  max_length: number;
  notes: ContributionInternalNote[];
}

export interface PublicCropChangeProposalRejectionUndo {
  token: string;
  expires_at: string;
  window_seconds: number;
}

export interface PublicCropChangeProposalApprovalResponse extends PublicCropChangeProposal {
  approval_undo?: PublicCropChangeProposalRejectionUndo;
}

export interface PublicCropChangeProposalRejectionResponse extends PublicCropChangeProposal {
  rejection_undo?: PublicCropChangeProposalRejectionUndo;
}

export interface PublicCropChangeProposalUndoRejectionPayload {
  undo_token: string;
  expected_proposal_updated_at?: string;
  expected_proposal_revision?: number;
}

export type PublicCropChangeProposalUndoApprovalPayload =
  PublicCropChangeProposalUndoRejectionPayload;

export interface PublicCropRevisionChange {
  field: string;
  old_value: unknown;
  new_value: unknown;
}

export interface PublicCropRevision {
  id: number;
  public_crop: number;
  version: number;
  action: 'created' | 'updated' | 'restored' | 'species_relinked' | 'approval_undone';
  snapshot: Partial<PublicCrop>;
  field_provenance?: Record<string, PublicCropFieldProvenance>;
  changed_fields: PublicCropRevisionChange[];
  restored_from_version?: number | null;
  created_by_label?: string;
  /** Per-entry pseudonym number for authors without a public name, else null. */
  created_by_anonymous_number?: number | null;
  /** Written through an API token. Derived from the credential. */
  origin_api?: boolean;
  /** Self-declared automated client — context only, never trusted. */
  origin_declared_agent?: boolean;
  /** Display prefix of the API token that wrote the version; moderators only, else null (#2761). */
  origin_api_token_prefix?: string | null;
  /** Who prepared a change a moderator confirmed (#2931); moderators only, else null. */
  prepared_by_label?: string | null;
  created_at?: string;
}

/**
 * One inheritable field moving from an old to a new value.
 *
 * Emitted in a notification's `changed_fields` context so the UI can render it
 * with the same labels and value formatting as the public-update diff table.
 */
export interface PublicCropFieldChange {
  field: string;
  old_value: unknown;
  new_value: unknown;
}

export interface PublicCropSpeciesRelinkRequest {
  id: number;
  public_crop: number;
  from_crop_species: number | null;
  to_crop_species: number;
  to_variety: string | null;
  status: 'pending' | 'completed' | 'cancelled';
  note: string;
  resolution_note: string;
  requested_by_label?: string;
  created_at?: string;
  resolved_at?: string | null;
}

export interface PublicCropSpeciesRelinkResponse {
  /**
   * `relinked` when the correction was applied. `pending_species_proposal`
   * when the target species is still awaiting moderation — the entry keeps its
   * current species and the relink runs on approval.
   */
  relink_status: 'relinked' | 'pending_species_proposal';
  crop: PublicCrop;
  relink_request: PublicCropSpeciesRelinkRequest | null;
}

export interface PublicCropDiscussionComment {
  id: number;
  topic: number;
  parent?: number | null;
  body: string;
  created_by_label?: string;
  /** Per-topic pseudonym number for authors without a public name, else null. */
  created_by_anonymous_number?: number | null;
  is_own?: boolean;
  is_topic_starter?: boolean;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  deletion_kind?: 'author' | 'moderator' | 'unknown' | null;
  delete_blocked_reason?: 'visible_replies' | null;
  is_edited: boolean;
  can_edit: boolean;
  can_delete?: boolean;
  /** True for moderators on someone else's visible comment (removal keeps the text server-side). */
  can_moderate?: boolean;
}

export interface PublicCropDiscussionTopic {
  id: number;
  public_crop: number;
  title: string;
  created_by_label?: string;
  created_by_anonymous_number?: number | null;
  created_at?: string;
  revision?: number | null;
  version?: number | null;
  comment_count: number;
  last_activity_at?: string | null;
  last_comment_preview?: string | null;
}

/**
 * How the current user relates to the public-library entry linked to a project
 * crop. Contributors remove their own entry without a reason, moderators
 * remove somebody else's entry and must pick a moderation reason.
 */
export type PublicCropOwnershipRole = 'contributor' | 'moderator';

/**
 * Why a linked project crop may not be pushed into the public library:
 * an undecided library update, a version the user declined, or a copy that is
 * aligned with the library and carries no local edits worth contributing.
 */
export type PublicCropStatus = 'draft' | 'published' | 'withdrawn' | 'removed';

export type PublicPublishBlockedReason =
  | 'update_pending'
  | 'update_rejected'
  | 'no_local_changes'
  | 'values_not_accepted'
  | 'entry_withdrawn'
  | 'entry_removed';

export type PublicCropRemovalReason =
  | 'accidental_publication'
  | 'test_data'
  | 'duplicate'
  | 'wrong_mapping'
  | 'unlawful_content'
  // System-applied only, set when the crop species behind an entry is
  // rejected — never offered as a choice in the manual removal dialog.
  | 'species_rejected'
  | 'proposal_rejected'
  | 'proposal_withdrawn'
  // A moderator reverted a new entry that was published directly (#2419).
  | 'contribution_reverted'
  | 'other';

export interface PublicCropDuplicateCandidate {
  id: number;
  name: string;
  display_name?: string;
  variety?: string;
  version: number;
  published_at?: string | null;
  created_by_label?: string;
  is_mine: boolean;
}

/** How a published entry's name resembles a new variety's name (#2421); advisory only. */
export type PublicCropNameSuggestionKind =
  | 'spelling_variant'
  | 'composite_name'
  | 'similar_spelling';

export interface PublicCropNameSuggestion {
  id: number;
  name: string;
  display_name?: string;
  variety: string;
  version: number;
  kind: PublicCropNameSuggestionKind;
  /** The original name or trade name that matched. */
  matched_name: string;
  matched_trade_name: { language_code: string; name: string } | null;
}

/** The canonical species name, translation, synonym or regional name a variety name equals. */
export interface PublicCropTypeNameMatch {
  name: string;
  source: 'name' | 'translation' | 'synonym' | 'regional_name';
  language_code: string;
}

export interface PublicCropTypeNameSpecies {
  name: string;
  translations: Record<string, string>;
}

export interface GeneralCropNotice {
  public_crop_id: number;
  updated_at: string;
  is_stale: boolean;
  is_incomplete: boolean;
}

export interface CropDuplicateCheckResponse {
  exists: boolean;
  name_exists?: boolean;
}

export interface CropDeletePreview {
  crop_ids: number[];
  varieties: Array<{ id: number; name: string }>;
  variety_count: number;
  /** Varieties that stay because another general crop of the species remains (#3013). */
  kept_variety_count?: number;
  /** The general crop (stored name) the kept varieties inherit from afterwards, when that changes. */
  inheritance_source?: { id: number; name: string } | null;
  inherited_values_change?: boolean;
  planning_data_count: number;
  deletes_general_crop: boolean;
  group_without_general: boolean;
  /** The group holds several general crops; deleting one of them removes only that row. */
  ambiguous_general_group?: boolean;
  /** Signed token binding the previewed deletion set so DELETE rejects stale confirms (#3029). */
  preview_token?: string;
}

export interface CropBulkDeleteSelection {
  expected_project_id: number;
  scope: 'selected' | 'all';
  crop_ids?: number[];
  delete_varieties: boolean;
}

export interface CropBulkDeleteSample {
  id: number;
  name: string;
}

export interface CropBulkDeleteRecord {
  id: number;
  name: string;
  variety: string | null;
  parent_id: number | null;
  parent_name: string;
}

export interface CropBulkDeletePreview {
  scope: CropBulkDeleteSelection['scope'];
  selected_count: number;
  affected_count: number;
  variety_count: number;
  general_count: number;
  additional_count: number;
  missing_count: number;
  blocked_count: number;
  planting_plan_count: number;
  seed_package_count: number;
  supplier_offer_count: number;
  samples: CropBulkDeleteSample[];
  affected_records: CropBulkDeleteRecord[];
  required_varieties: CropBulkDeleteRecord[];
  blockers: Array<{
    code: 'varieties_required' | 'planting_plans';
    count: number;
    samples: CropBulkDeleteSample[];
  }>;
  token: string | null;
}

export interface CropBulkDeleteResult {
  batch_id: number;
  deleted_count: number;
  skipped_count: number;
  blocked_count: number;
  failed_count: number;
}

export interface CropBulkLibraryUpdateSelection {
  expected_project_id: number;
  crop_ids: number[];
}

export type BulkLibraryFieldClassification =
  | 'safe_update'
  | 'safe_fill'
  | 'protected_pin'
  | 'conflict';

export type BulkLibraryConflictReason =
  | 'both_changed'
  | 'local_modified'
  | 'locally_cleared'
  | 'library_removed'
  | 'missing_baseline';

export type BulkLibraryConflictStrategy = 'keep_local' | 'take_library' | 'individual';

export type BulkLibraryGroupDecision = 'take_library' | 'keep_local' | 'keep_local_and_pin';

export type BulkLibraryItemStatus =
  | 'eligible'
  | 'up_to_date'
  | 'rejected'
  | 'unlinked'
  | 'unavailable'
  | 'error';

export interface BulkLibraryFieldChange {
  field: string;
  local_value: unknown;
  public_value: unknown;
  baseline_value: unknown;
  pinnable: boolean;
  pin_blocked_reason: PublicCropSyncPinBlockedReason | null;
  pull_blocked_reason?: PublicCropSyncPullBlockedReason | null;
  local_inherited: boolean;
}

export interface BulkLibraryFieldGroup {
  group: string;
  fields: string[];
  classification: BulkLibraryFieldClassification;
  conflict_reason: BulkLibraryConflictReason | null;
  pinnable: boolean;
  pin_blocked_reason: PublicCropSyncPinBlockedReason | null;
  local_inherited: boolean;
  /** Whether taking the library side changes a value of the crop. */
  writes_library_value: boolean;
  changes: BulkLibraryFieldChange[];
}

export interface BulkLibraryPreviewItem {
  crop_id: number;
  crop_name: string;
  variety: string;
  is_variety: boolean;
  parent_crop_id: number | null;
  status: BulkLibraryItemStatus;
  unavailable_reason: string | null;
  error_code: string | null;
  public_crop_id: number | null;
  public_crop_name: string | null;
  local_version: number | null;
  public_version: number | null;
  has_trusted_baseline: boolean;
  inherits_from_parent_update: boolean;
  safe_update_count: number;
  safe_fill_count: number;
  protected_pin_count: number;
  conflict_count: number;
  groups: BulkLibraryFieldGroup[];
}

export interface BulkLibraryPreviewSummary {
  selected_count: number;
  eligible_count: number;
  up_to_date_count: number;
  rejected_count: number;
  unlinked_count: number;
  unavailable_count: number;
  error_count: number;
  safe_update_count: number;
  safe_fill_count: number;
  protected_pin_count: number;
  conflict_count: number;
  crops_with_conflicts_count: number;
}

export interface CropBulkLibraryUpdatePreview {
  preview_token: string;
  summary: BulkLibraryPreviewSummary;
  items: BulkLibraryPreviewItem[];
}

export interface BulkLibraryApplyDecision {
  crop_id: number;
  groups: Record<string, BulkLibraryGroupDecision>;
}

export interface CropBulkLibraryUpdateApplyPayload extends CropBulkLibraryUpdateSelection {
  request_id: string;
  preview_token: string;
  conflict_strategy: BulkLibraryConflictStrategy;
  decisions?: BulkLibraryApplyDecision[];
}

export interface BulkLibraryCropOutcome {
  crop_id: number;
  crop_name: string;
  variety: string;
  status: 'updated' | 'skipped' | 'conflict' | 'failed';
  reason: string | null;
  applied_groups: string[];
  kept_local_groups: string[];
  pinned_groups: string[];
  protected_pin_groups: string[];
  remaining_conflict_count: number;
  blocked_fields?: string[];
}

export interface CropBulkLibraryUpdateResult {
  batch_id: number | null;
  updated_count: number;
  skipped_count: number;
  conflict_count: number;
  failed_count: number;
  applied_safe_updates: number;
  applied_safe_fills: number;
  applied_conflict_library: number;
  kept_local_conflicts: number;
  pinned_conflicts: number;
  protected_pins: number;
  blocked_fields_count?: number;
  outcomes: BulkLibraryCropOutcome[];
}

export interface PublicCropMatchResponse {
  exists: boolean;
  crop: Pick<PublicCrop, 'id' | 'name' | 'variety'> | null;
}

export interface PublishPublicCropDuplicateError {
  code: 'duplicate_public_crop';
  detail: string;
  duplicates: PublicCropDuplicateCandidate[];
  normalized_identity?: {
    name: string;
    variety: string;
  };
}

export type ImportPublicCropOperation = 'created' | 'unchanged' | 'updated';

export interface ImportPublicCropResponse {
  crop: Crop;
  operation: ImportPublicCropOperation;
}

export interface ImportPublicCropConfirmationRequiredError {
  can_import_as_new?: boolean;
  code: 'import_requires_confirmation';
  detail: string;
  existing_crop_id: number;
  existing_crop_name: string;
  /** Whether the library entry's variety name differs from the local copy's current variety. */
  variety_changed?: boolean;
  existing_variety?: string;
  public_variety?: string;
}

export interface CropSpeciesTranslation {
  language_code: string;
  common_name: string;
  synonyms?: string[];
  regional_names?: Record<string, string>;
}

/** Why a species matched a `?q=` search: see `crops.services.CropSpeciesSearchHit`. */
export type CropSpeciesMatchSource = 'name' | 'synonym' | 'botanical' | 'eppo' | 'fuzzy';

export interface CropSpeciesSearchMatch {
  source: CropSpeciesMatchSource;
  /** The synonym, regional or other-language name that matched; '' unless `source` is 'synonym'. */
  synonym: string;
}

/** One entry of the global vascular plant-family catalogue (`/plant-families/`). */
export interface PlantFamily {
  /** Stable key, e.g. "Brassicaceae". */
  botanical_name: string;
  /** Name in the request language, falling back to the botanical name. */
  display_name: string;
  /** Attested display name per language code. */
  translations: Record<string, string>;
  /** Default rotation break in calendar years; null means unknown / no default. */
  default_rotation_break_years: number | null;
  /** Whether this family is prioritized in initial horticultural choices. */
  is_common?: boolean;
}

export interface CropSpeciesGroupSummary {
  id: number;
  name: string;
  display_name: string;
  scientific_name: string;
  member_count: number;
  /** Covered species in the request language; only on the flagged group itself. */
  member_names?: string[];
}

export interface SpeciesGroupUnflagLibraryRelation {
  public_crop_id: number;
  display_name: string;
  status: PublicCrop['status'];
  kind: CompanionKind;
  reason: CompanionReason;
  split_species_count: number;
}

export interface SpeciesGroupUnflagProjectRelation {
  kind: CompanionKind;
  reason: CompanionReason;
  source_species_display_name: string | null;
  target_crop_count: number;
}

export interface SpeciesGroupUnflagPreview {
  species_id: number;
  species_name: string;
  species_display_name: string;
  scientific_name: string;
  is_species_group: boolean;
  member_species: Array<{
    id: number;
    name: string;
    display_name: string;
    scientific_name: string;
  }>;
  library_relations: SpeciesGroupUnflagLibraryRelation[];
  project_relations: SpeciesGroupUnflagProjectRelation[];
  library_relation_count: number;
  project_relation_count: number;
  affected_project_count: number;
  total_dependent_count: number;
}

export interface SpeciesGroupUnflagResult {
  species: CropSpecies;
  split_project_relations: number;
  created_project_relations: number;
  split_library_entries: number;
}

export interface CropSpecies {
  id: number;
  name: string;
  specific_property_profile?: string;
  scientific_name?: string;
  eppo_code?: string;
  eppo_source_url?: string;
  family?: string;
  categories?: string[];
  is_species_group?: boolean;
  can_be_species_group?: boolean;
  species_group?: CropSpeciesGroupSummary | null;
  display_name?: string;
  display_language_code?: string;
  translations?: CropSpeciesTranslation[];
  /** Canonical name, translations, synonyms, and regional names used for Kulturart matching. */
  search_names?: string[];
  /** Only set on `?q=` search results; null on plain list/detail responses. */
  search_match?: CropSpeciesSearchMatch | null;
  status: 'published' | 'proposed' | 'rejected';
  /**
   * A committed merge or swap retired the species (#2762): it is no new choice.
   * Lists leave it out unless a moderator asks with `include_retired`.
   */
  is_retired?: boolean;
  proposed_by_label?: string;
  /** Account id of the proposer; present only for a moderator's browser session (#3159). */
  proposed_by_id?: number | null;
  reviewed_by_label?: string;
  review_note?: string;
  reviewed_at?: string | null;
  similar_species?: Array<{
    id: number;
    name: string;
    match_type: 'exact' | 'similar';
  }>;
}

export interface CropSpeciesRejectionResponse extends CropSpecies {
  rejection_undo?: PublicCropChangeProposalRejectionUndo;
}

export interface CropSpeciesUndoRejectionPayload {
  undo_token: string;
}

/** A published species that shares a Latin name (or a species group) with the reviewed one. */
export interface SharedScientificNameSpeciesRef {
  id: number;
  name: string;
  display_name?: string;
}

/** A name of the reviewed species that resembles a name of a species sharing its Latin name. */
export interface SharedScientificNameDuplicateSignal {
  species_id: number;
  species_name: string;
  species_display_name?: string;
  own_name: string;
  matching_name: string;
}

/**
 * Published species that carry the same Latin name, from the preview and the
 * 409 `shared_scientific_name` payload. Only a non-empty `duplicate_signals`
 * asks the moderator for a confirmation.
 */
export interface SharedScientificNameReview {
  species: SharedScientificNameSpeciesRef[];
  species_total: number;
  species_group: SharedScientificNameSpeciesRef | null;
  duplicate_signals: SharedScientificNameDuplicateSignal[];
}

export type PublicLibraryModeratorRequestStatus = 'pending' | 'approved' | 'rejected';

export interface PublicLibraryModeratorRequest {
  id: number;
  user: number;
  user_label: string;
  motivation: string;
  team_name?: string;
  languages?: string[];
  status: PublicLibraryModeratorRequestStatus;
  reviewed_by_label?: string;
  review_note?: string;
  reviewed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface PublicLibraryModeratorProfile {
  team_name: string;
  languages: string[];
}

export interface PublicLibraryModeratorTeamMember {
  user_id: number;
  name: string;
  languages: string[];
  is_admin: boolean;
}

export interface PublicLibraryModeratorTeam {
  members: PublicLibraryModeratorTeamMember[];
}

export interface PublicLibraryModeratorRequestMine {
  is_moderator: boolean;
  /** A moderator whose role can be given up; admins moderate through their account. */
  can_give_up?: boolean;
  /** Own moderation team name and languages, only when the caller is a moderator (#3166). */
  profile?: PublicLibraryModeratorProfile | null;
  /** The open invitation to moderate, waiting for this account's answer. */
  invitation?: { id: number; created_at: string } | null;
  request: PublicLibraryModeratorRequest | null;
}

export interface PublicLibraryModerator {
  user_id: number;
  user_label: string;
  email: string;
  is_admin: boolean;
  team_name?: string;
  languages?: string[];
}

export interface PublicLibraryModeratorInvitation {
  id: number;
  user_label: string;
  email: string;
  invited_by_label: string;
  created_at: string;
}

export interface PublicLibraryModeratorOverview {
  moderators: PublicLibraryModerator[];
  invitations: PublicLibraryModeratorInvitation[];
}

export type PublicLibraryModeratorRoleAction =
  | 'invited'
  | 'accepted'
  | 'declined'
  | 'withdrawn'
  | 'approved'
  | 'removed'
  | 'given_up';

export interface PublicLibraryModeratorRoleEvent {
  id: number;
  action: PublicLibraryModeratorRoleAction;
  user_label: string;
  /** Empty once the acting account was deleted. */
  actor_label: string;
  created_at: string;
}

/** Why `PublishPublicCropPreview.can_publish` is false; one entry per blocker. */
export type PublishBlockingReason =
  | 'invalid_specific_properties'
  | 'missing_crop_species'
  | 'crop_species_unavailable'
  | 'species_group_not_publishable'
  | 'missing_original_language'
  | 'missing_required_fields'
  | 'linked_parent_species_mismatch'
  | 'linked_parent_entry_unavailable'
  | 'linked_parent_variety_required'
  | 'duplicates';

/** A neighbour in the crop library: a crop species (with its name at publishing) or a family. */
export interface PublicCropCompanion {
  species: number | null;
  species_name: string;
  family: string | null;
  kind: CompanionKind;
  reason: CompanionReason;
  note: string;
  notes?: Partial<Record<SupportedLanguage, string>>;
  note_language_code?: string;
  is_species_group?: boolean;
}

export interface VarietyPublicationParent {
  id: number;
  name: string;
  display_name?: string;
  updated_at: string;
  already_linked: boolean;
  library_entry: {
    id: number;
    name: string;
    display_name?: string;
    crop_species: number | null;
    version: number;
    available: boolean;
  } | null;
}

export interface VarietyParentPublicationDecision {
  crop_id: number;
  public_crop_id: number | null;
  already_linked: boolean;
  expected_updated_at: string;
  base_version?: number;
  pull_fields?: string[];
  pin_fields?: string[];
}

export interface CoPublishedVariety {
  crop_id: number;
  expected_updated_at: string;
  public_crop_id: number | null;
  base_version?: number;
}

export interface PendingDraftProposalSummary {
  id: number;
  revision: number;
  summary: string;
  updated_at: string;
}

export interface PendingDuplicateCandidate {
  proposal_id: number | null;
  is_mine: boolean;
  name: string;
  variety: string;
  crop_species_id: number | null;
  created_at: string;
}

export interface PublishInlineFieldUpdates {
  growth_duration_days?: number;
  harvest_duration_days?: number;
  standing_time_years?: number;
  annual_harvest_window?: string;
}

export interface PublishPublicCropPreview {
  crop_species: (Pick<CropSpecies, 'id' | 'name'> & { display_name?: string }) | null;
  original_language_code: string;
  available_language_codes: string[];
  missing_required_fields: Array<{ field: string; label_key: string }>;
  duplicates: PublicCropDuplicateCandidate[];
  can_publish: boolean;
  /** Empty exactly when `can_publish` is true. */
  blocking_reasons: PublishBlockingReason[];
  general_crop_notice: GeneralCropNotice | null;
  /** Neighbours of the crop's Kultur that stay in the project (free text, or no crop species). */
  unpublishable_companion_count?: number;
  unpublishable_plant_health_count?: number;
  /** Not every value would publish directly; see `contribution_policy`. */
  requires_moderation?: boolean;
  contribution_policy?: CropLibraryContributionPolicy;
  variety_parent?: VarietyPublicationParent | null;
  pending_draft_proposal?: PendingDraftProposalSummary | null;
  pending_duplicates?: PendingDuplicateCandidate[];
  /** Advisory name hints within the species; never blocking (#2421). */
  name_suggestions?: PublicCropNameSuggestion[];
  type_name_match?: PublicCropTypeNameMatch | null;
  /** Canonical provenance group keys actually published by this contribution (#2706). */
  contributed_provenance_groups?: string[];
}

export interface PublishPublicCropResponse {
  /**
   * `pending_moderation` means the contribution was queued for review instead
   * of published: the response then carries `change_proposal` and no
   * `public_crop`.
   */
  operation: 'created' | 'updated' | 'pending_moderation' | 'no_op' | 'withdrawn';
  proposal_outcome?: ProposalSubmissionOutcome | null;
  public_crop?: PublicCrop;
  change_proposal?: PublicCropChangeProposal | null;
  duplicates: PublicCropDuplicateCandidate[];
  varieties?: { published: number; linked: number; pending_moderation: number };
  contribution?: CropLibraryContributionOutcome | null;
}

export type ContributorTrustLevel = 'new' | 'established' | 'review_required' | 'contributions_disabled';

export interface ModeratedContributor {
  /** `null` once the account is deleted. */
  id: number | null;
  display_name: string | null;
  trust_level: ContributorTrustLevel | null;
}

export interface ModeratorActorReference {
  display_name: string | null;
}

export type LiveContributionRevertBlocker =
  | 'not_live'
  | 'entry_not_published'
  | 'later_versions'
  | 'has_varieties'
  | 'paired_proposal_pending'
  | 'already_reverted'
  | 'conflict';

export interface LiveContributionRevertGroup {
  group: string;
  fields: string[];
  /** `conflict`: a later edit changed the group, so the revert leaves it as it is. */
  status: 'revertible' | 'already_reverted' | 'conflict';
  live: Record<string, unknown>;
  previous: Record<string, unknown>;
  current: Record<string, unknown>;
}

export interface LiveContributionRevertPreview {
  contribution: number;
  kind: PublicCropChangeProposalKind;
  current_version: number;
  live_version: number | null;
  groups: LiveContributionRevertGroup[];
  /** Why nothing can be reverted; `null` when at least one group (or the new entry) can. */
  blocker: LiveContributionRevertBlocker | null;
  later_versions: number;
}

export interface LiveContributionRevertResult {
  reverted_groups?: string[];
  conflict_groups?: string[];
  removed_entry?: boolean;
  reverted_version?: number;
}

export interface LiveContributionRevertResponse {
  contribution: LiveContribution;
  preview: LiveContributionRevertPreview;
}

/** A contribution published directly, as the moderators' recent-live feed lists it (#2419). */
export interface LiveContribution {
  id: number;
  status: 'live' | 'reverted';
  kind: CropLibraryContributionKind;
  proposal_kind: PublicCropChangeProposalKind;
  summary: string;
  origin_api: boolean;
  origin_declared_agent: boolean;
  public_crop: CropLibraryContributionEntry;
  contributor: ModeratedContributor;
  changed_fields: string[];
  /** The types whose growth duration the entry shows (#3500); empty when unknown. */
  growth_duration_types?: CultivationType[];
  /** Contributor-supplied sources and scope carried live (#2579). */
  proposed_provenance?: Record<string, PublicCropProposedProvenance>;
  base_version: number | null;
  live_version: number | null;
  routing: CropLibraryContributionRouting | null;
  paired_contribution: { id: number; status: PublicCropChangeProposalStatus } | null;
  open_report_count: number;
  moderator_seen_at: string | null;
  seen_by: ModeratorActorReference | null;
  reverted_at: string | null;
  reverted_by: ModeratorActorReference | null;
  revert_result: LiveContributionRevertResult | null;
  created_at: string;
}

export interface LiveContributionFilters {
  status?: 'live' | 'reverted' | 'all';
  seen?: 'unseen' | 'seen' | 'all';
  kind?: PublicCropChangeProposalKind;
  since?: string;
  until?: string;
  /** Part of the contributor's public display name. */
  contributor?: string;
  search?: string;
  reported?: boolean;
  page?: number;
  page_size?: number;
}

/** Library-wide counts on the moderation page (#2419). */
export interface CropLibraryContributionStats {
  queued: number;
  live: number;
  /** Submissions split into a published and a queued half. */
  partial_submissions: number;
  accepted: number;
  partially_accepted: number;
  rejected: number;
  reverted: number;
  /** Queued edits whose entry changed after they were submitted. */
  conflict: number;
  unseen_live: number;
}

export interface ContributorTrustTransition {
  from_level: ContributorTrustLevel;
  to_level: ContributorTrustLevel;
  reason: string;
  actor: ModeratorActorReference | null;
  created_at: string;
}

export interface ContributorTrustSummary {
  user_id: number;
  display_name: string | null;
  trust_level: ContributorTrustLevel;
  updated_at: string;
}

export interface ContributorTrustDetail {
  user_id: number;
  display_name: string | null;
  trust_level: ContributorTrustLevel;
  is_moderator: boolean;
  can_change: boolean;
  /** The account's contributions by status. */
  contribution_counts: Partial<Record<PublicCropChangeProposalStatus, number>>;
  /** The decision a new one would supersede; sent back to detect a concurrent change. */
  current_decision_id: number | null;
  transitions: ContributorTrustTransition[];
}

export interface DirectPublicationSwitchEvent {
  direct_publication_enabled: boolean;
  reason: string;
  actor: ModeratorActorReference | null;
  created_at: string;
}

export interface DirectPublicationSwitch {
  direct_publication_enabled: boolean;
  changed_at: string | null;
  reason: string;
  history: DirectPublicationSwitchEvent[];
}

export type YoungPlantDemandBlocker = 'missing_area' | 'missing_plant_spacing';

export interface YoungPlantDemandWeek {
  iso_year: number;
  iso_week: number;
  /** ISO date of the week's Monday. */
  start_date: string;
  /** ISO date of the week's Sunday. */
  end_date: string;
}

export interface YoungPlantDemandPlan {
  plan_id: number;
  planting_date: string | null;
  bed_id: number | null;
  bed_name: string;
  field_name: string;
  location_name: string;
  /** m² */
  area_usage_sqm: number | null;
  plant_count: number | null;
  calculation_blockers: YoungPlantDemandBlocker[];
}

/** One crop + planting-week group of bought-in transplants (Jungpflanzenbedarf). */
export interface YoungPlantDemand {
  key: string;
  crop_id: number;
  crop_name: string;
  crop_display_name?: string | null;
  crop_display_language_code?: string | null;
  variety: string;
  planting_week: YoungPlantDemandWeek | null;
  /** Summed plant count without reserve; null when any plan cannot be calculated. */
  plant_count: number | null;
  /** `plant_count` plus `reserve_percent`, rounded up to whole plants. */
  plant_count_with_reserve: number | null;
  reserve_percent: number;
  calculation_blockers: YoungPlantDemandBlocker[];
  plan_count: number;
  bed_count: number;
  plans: YoungPlantDemandPlan[];
}

export type SeedDemandInput =
  | {
    field: string;
    plan_id: number;
    season_id: number | null;
    /** Bed, parcel or location of the plan; absent in older responses. */
    area_name?: string | null;
    /** ISO date (YYYY-MM-DD); absent in older responses. */
    planting_date?: string | null;
  }
  | { field: string; crop_id: number; offer_id?: number };

export interface SeedDemand {
  blocker_inputs?: Record<string, SeedDemandInput[]>;
  crop_id: number;
  crop_name: string;
  crop_display_name?: string | null;
  crop_display_language_code?: string | null;
  variety?: string | null;
  supplier?: string | null;
  selected_supplier_id?: number | null;
  supplier_options?: Array<{ supplier_id: number; supplier_name: string; offer_id?: number }>;
  total_grams: number | null;
  required_amount_value: number | null;
  required_amount_unit: 'g' | 'seeds' | null;
  required_amount_warning?: 'missing_tkg' | string | null;
  calculation_blockers?: Array<
    | 'missing_cultivation_type'
    | 'missing_seed_rate'
    | 'missing_area'
    | 'missing_row_spacing'
    | 'missing_row_length'
    | 'missing_plant_quantity'
    | 'missing_tkg'
    | 'unsupported_seed_rate_unit'
    | string
  >;
  seed_packages?: Array<{ size_value: number; size_unit: 'g' | 'seeds' }>;
  package_suggestion?: {
    selection: Array<{ size_value: number; size_unit: 'g' | 'seeds'; count: number }>;
    total_amount: number;
    overage: number;
    pack_count: number;
    unit?: 'g' | 'seeds';
  } | null;
  package_blocker?:
    | 'required_amount_unavailable'
    | 'supplier_data_missing'
    | 'supplier_not_selected'
    | 'package_sizes_missing'
    | 'unit_conversion_unavailable'
    | 'no_matching_package_sizes'
    | string
    | null;
  warning: string | null;
}

export type LightCondition = 'sunny' | 'partial_shade' | 'shade';
export type SoilMoisture = 'dry' | 'normal' | 'moist';
export type IrrigationAvailability = 'available' | 'unavailable';
export type SoilType = 'sand' | 'loam' | 'clay';
export type CultivationEnvironment = 'open_field' | 'polytunnel' | 'greenhouse';
export type SiteConditionLevel = 'location' | 'field' | 'bed';

/** One inherited property resolved by the backend (`farm/services/site_conditions.py`). */
export interface EffectiveSiteCondition<V extends string = string> {
  value: V | null;
  source: SiteConditionLevel | null;
  source_id: number | null;
  source_name: string | null;
}

export interface EffectiveSiteConditions {
  light_condition: EffectiveSiteCondition<LightCondition>;
  soil_moisture: EffectiveSiteCondition<SoilMoisture>;
  irrigation: EffectiveSiteCondition<IrrigationAvailability>;
  soil_type: EffectiveSiteCondition<SoilType>;
}

export type SiteSuitabilityFinding = {
  code: 'light_mismatch';
  crop_light: LightRequirement[];
  light: EffectiveSiteCondition<LightCondition>;
} | {
  code: 'water_mismatch';
  crop_water: 'high';
  soil_moisture: EffectiveSiteCondition<SoilMoisture>;
  irrigation: EffectiveSiteCondition<IrrigationAvailability>;
};

/**
 * Optional site conditions of locations, fields and beds (#1075). The
 * structured values are inherited location → field → bed (null means "not
 * specified here"); the texts belong to their own entity only.
 */
export interface SiteConditionFields {
  light_condition?: LightCondition | null;
  soil_moisture?: SoilMoisture | null;
  irrigation?: IrrigationAvailability | null;
  soil_type?: SoilType | null;
  soil_description?: string;
  wind_exposure?: string;
  water_supply?: string;
  /** Read-only, as of the last response; the UI recomputes it locally. */
  effective_site_conditions?: EffectiveSiteConditions;
}

export interface LocationPathSpacing {
  bed_path_spacing_cm: number;
  parcel_path_spacing_cm: number;
  snap_to_path_spacing: boolean;
}

/** Recorded geometry of a growing area at the selected season's view date (#1634). */
export type GrowingAreaGeometryStatus = 'active' | 'retired' | 'not_yet_available' | 'unknown';
export type GrowingAreaKind = 'location' | 'field' | 'bed';

export interface GrowingAreaGeometry {
  as_of: string;
  status: GrowingAreaGeometryStatus;
  assignable: boolean;
  version_id: number | null;
  revision: number | null;
  timeline_revision?: string;
  effective_from: string | null;
  next_effective_from: string | null;
  parent_id?: number | null;
  measurement_basis: 'dimensions' | 'declared_area' | 'unknown';
  origin: string | null;
  /** True when no geometry is recorded for the date and the present values are shown. */
  reference: boolean;
  /** Beds only: the recorded width from each observation on, for plans on other dates. */
  width_history?: BedWidthRecord[];
}

export interface BedWidthRecord {
  effective_from: string;
  width_m: number | null;
}

export type GeometryEditMatch = Pick<GrowingAreaGeometry, 'as_of' | 'version_id' | 'revision'> & {
  timeline_revision: string;
  updated_at: string;
  scene_revision?: string;
  inferred_positions?: Array<{ id: number; x: number; y: number }>;
};

export interface GraphicMeasurementUpdate {
  length_m?: number | null;
  width_m?: number | null;
  area_sqm?: number;
  expected_geometry: GeometryEditMatch;
  layout?: { x: number; y: number; runs_across_parcel?: boolean };
  location_boundary?: { x: number; y: number };
}

export interface PreviewedGraphicResize {
  expected_geometry: GeometryEditMatch;
  placement: GraphicMeasurementUpdate['layout'] | null;
  view_season: number | null;
  automatic?: boolean;
  initial_setup?: boolean;
}

export interface GeometryFactsPayload {
  length_m: number | null;
  width_m: number | null;
  area_sqm: number | null;
  measurement_basis: GrowingAreaGeometry['measurement_basis'];
  parent_id: number | null;
}

/** Beds that change with the length of their parcel (#3358); no old length when it differed. */
export interface BedLengthChange {
  count: number;
  previous_length_m: number | null;
  length_m: number;
}

/** The 409 body of a structure write that needs the preview/confirm workflow. */
export interface GeometryPreviewRequired {
  code: 'geometry_preview_required';
  kind: GrowingAreaKind;
  id: number;
  name?: string;
  version_id: number | null;
  revision: number | null;
  version_effective_from: string | null;
  season: number | null;
  season_start: string | null;
  season_label?: string | null;
  previous: GeometryFactsPayload;
  proposed: GeometryFactsPayload;
  graphic_position_edit?: boolean;
  graphic_resize?: PreviewedGraphicResize;
  physical_change_available?: boolean;
  correction_available?: boolean;
  measurement_action?: Exclude<GeometryChangeAction, 'retirement'>;
}

/** The 409 body of a refused deletion of a used area (#1634). */
export interface AreaInUse {
  code: 'area_in_use';
  kind: GrowingAreaKind;
  id: number;
  name: string;
  version_id: number | null;
  revision: number | null;
  version_effective_from: string | null;
  season: number | null;
  season_start: string | null;
  season_label: string | null;
}

export type GeometryChangeAction = 'physical_change' | 'correction' | 'retirement';

export interface GeometryChangeRequest {
  kind: GrowingAreaKind;
  id: number;
  action: GeometryChangeAction;
  season?: number | null;
  version_id?: number | null;
  revision?: number | null;
  length_m?: number | null;
  width_m?: number | null;
  area_sqm?: number | null;
  parent_id?: number | null;
  graphic_position_edit?: boolean;
  graphic_resize?: PreviewedGraphicResize;
}

export interface GeometryFinding {
  code: string;
  tasks?: Array<GeometryDependency & {
    title: string;
    origin?: TaskOrigin;
    source_key?: string;
    due_date?: string | null;
    show_task_id?: boolean;
    status?: TaskStatus;
  }>;
  task_count?: number;
  [detail: string]: unknown;
}

/** The first later season from which a blocked retirement or removal is possible (#1774). */
export interface SuggestedSeason {
  id: number;
  label: string;
  start_date: string;
}

export interface GeometryDependency {
  id: number;
  season?: SuggestedSeason | null;
  linkable?: boolean;
}

/** One target of a growing-area removal (#1637): deleted when unused, else retired. */
export interface AreaRemovalEntries {
  tasks: NonNullable<GeometryFinding['tasks']>;
  task_count: number;
  plan_count: number;
  unassign_plans: number;
  unassign_tasks: number;
  actuals: number;
  allocations: number;
  losses: number;
  completed_tasks: number;
  attachments: number;
  delete_restricted: boolean;
}

export interface AreaRemovalTarget {
  entries?: AreaRemovalEntries;
  id: number;
  name: string;
  outcome: 'delete' | 'retire';
  /** Deleted parcels and beds below a deleted area, or the retired descendants' total. */
  descendants: { field?: number; bed?: number; total?: number };
  effective_from: string | null;
  suggested_season: SuggestedSeason | null;
  affected_plans?: GeometryChangePreview['affected_plans'];
  conflicts: GeometryFinding[];
}

export interface AreaRemovalPreview {
  kind: GrowingAreaKind;
  season: number | null;
  season_label: string;
  targets: AreaRemovalTarget[];
  conflicts: GeometryFinding[];
  can_confirm: boolean;
  suggested_season: SuggestedSeason | null;
  token: string | null;
}

export interface AreaRemovalDependencyPage {
  area: number;
  kind: 'plans' | 'tasks';
  offset: number;
}

/**
 * Where Graphic showed the parcels or beds without a saved position (#2128).
 * The removal saves them, so removing one area does not repack the others.
 */
export interface AreaRemovalGraphicLayout {
  scene_revision: string;
  inferred_positions: Array<{ id: number; x: number; y: number }>;
  location_boundary?: LocationBoundaryOrigin;
}

export interface AreaRemovalConfirmation {
  token: string;
  request_id: string;
  graphic_history?: boolean;
  graphic_layout?: AreaRemovalGraphicLayout;
}

export interface AreaRemovalReceipt {
  kind: GrowingAreaKind;
  name: string;
  count: number;
  targets: Array<{ id: number; name: string; outcome: 'delete' | 'retire' }>;
  season_label: string;
  season?: number | null;
  batch_id: number;
  /** The positions the removal saved, when it was checked with a Graphic layout. */
  graphic_layout?: Omit<AreaRemovalGraphicLayout, 'scene_revision' | 'location_boundary'> & {
    location: number;
    location_boundary: LocationBoundaryOrigin | null;
  };
}

export interface GeometryPhysicalUse {
  source: 'plans' | 'tasks';
  plans: GeometryChangePreview['affected_plans'];
}

export interface GeometryContinuingPlan extends GeometryDependency {
  label: string;
  is_perennial: boolean;
}

export type GeometryLaterSeasonBlock =
  | { reason: 'no_later_season' }
  | {
    reason: 'continuing_cultivation';
    season: SuggestedSeason;
    plans: GeometryContinuingPlan[];
    plan_count: number;
  }
  | {
    reason: 'conflict';
    season: SuggestedSeason;
    conflicts: GeometryFinding[];
  }
  | {
    reason: 'later_season_used';
    season: SuggestedSeason;
    source: 'plans' | 'tasks';
  };

/** An old and a new value, or null when the value stays. */
export type GeometryPlanValueChange = { old: number; new: number } | null;

export interface GeometryShortenedPlan extends GeometryDependency {
  label: string;
  start: string | null;
  area_sqm: GeometryPlanValueChange;
  row_count: GeometryPlanValueChange;
  row_length_m: GeometryPlanValueChange;
  /** Only a plant count the grower entered; others are estimates. */
  plant_count: GeometryPlanValueChange;
}

/** The offer to save a shorter bed together with its shortened plans (#3357). */
export interface GeometryPlanShortening {
  plans: GeometryShortenedPlan[];
  token: string;
}

export interface GeometryChangePreview {
  kind: GrowingAreaKind;
  id: number;
  name: string;
  action: GeometryChangeAction;
  season?: SuggestedSeason | null;
  effective_from: string;
  interval_end: string | null;
  target_version: { id: number; revision: number; effective_from: string; origin: string };
  continues_after: { id: number; effective_from: string; state: string; area_sqm: number | null } | null;
  previous: GeometryFactsPayload;
  proposed: GeometryFactsPayload;
  affected_plans: {
    count: number;
    results: Array<GeometryDependency & {
      label: string;
      start: string | null;
      end: string | null;
      show_planting_date?: boolean;
      show_plan_id?: boolean;
      requires_move?: boolean;
      facts?: Array<{
        kind: 'harvest' | 'loss' | 'attachment' | 'propagation' | 'sowing' | 'transplanting' | 'harvest_start' | 'harvest_end';
        id?: number; date?: string; quantity?: string; unit?: string; name?: string;
      }>;
    }>;
  };
  descendant_count: number;
  /** The first later season the same checks allow for the proposed change. */
  suggested_season?: SuggestedSeason | null;
  /** Details when physical use blocks the previewed season (#2743). */
  physical_use?: GeometryPhysicalUse | null;
  /** Why no later season passed the checks for a physical change (#2743). */
  later_season_block?: GeometryLaterSeasonBlock | null;
  conflicts: GeometryFinding[];
  warnings: GeometryFinding[];
  can_confirm: boolean;
  token: string | null;
  plan_shortening?: GeometryPlanShortening | null;
  bed_lengths?: BedLengthChange | null;
}

export interface Location extends SiteConditionFields, Partial<LocationPathSpacing> {
  geometry?: GrowingAreaGeometry;
  id?: number;
  name: string;
  address?: string;
  description?: string;
  exposure?: 'north' | 'south' | 'east' | 'west' | 'flat' | null;
  latitude?: number;
  longitude?: number;
  /** Optional outer dimensions in metres; area_sqm is their read-only product (#1190). */
  length_m?: number | null;
  width_m?: number | null;
  area_sqm?: number | null;
  boundary_x?: number | null;
  boundary_y?: number | null;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export type GrowingAreaImportType = 'location' | 'field' | 'bed';

export interface GrowingAreaImportLayout {
  x: number;
  y: number;
  runs_across_parcel?: boolean;
}

export interface GrowingAreaImportAreaInput {
  type?: GrowingAreaImportType;
  id?: string | null;
  parent_id?: string | null;
  location?: string | null;
  field?: string | null;
  bed?: string | null;
  name?: string | null;
  length_m?: number | null;
  width_m?: number | null;
  area_sqm?: number | null;
  light_condition?: Location['light_condition'];
  soil_moisture?: Location['soil_moisture'];
  irrigation?: Location['irrigation'];
  soil_type?: Location['soil_type'];
  cultivation_environment?: CultivationEnvironment | null;
  exposure?: Location['exposure'];
  address?: string | null;
  description?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  soil_description?: string | null;
  wind_exposure?: string | null;
  water_supply?: string | null;
  notes?: string | null;
  layout?: GrowingAreaImportLayout | null;
  layout_x?: number | null;
  layout_y?: number | null;
  runs_across_parcel?: boolean | null;
  source_sheet?: string | null;
  source_row?: number | null;
}

export interface GrowingAreaImportIssue {
  code: string;
  field?: string;
  detail: string;
  current?: unknown;
  incoming?: unknown;
}

export interface GrowingAreaImportPreviewItem {
  index: number;
  type: GrowingAreaImportType | null;
  name: string;
  location: string | null;
  field: string | null;
  bed: string | null;
  status: 'create' | 'skip' | 'conflict' | 'error';
  matched_id: number | null;
  source_sheet: string | null;
  source_row: number | null;
  conflicts: GrowingAreaImportIssue[];
  errors: GrowingAreaImportIssue[];
}

export interface GrowingAreaImportPreviewResponse {
  project: { id: number; name: string };
  season: { id: number; label: string; start_date: string; end_date: string } | null;
  view_date: string;
  summary: {
    total: number;
    create: number;
    skip: number;
    conflict: number;
    error: number;
    locations_to_create: number;
    fields_to_create: number;
    beds_to_create: number;
  };
  can_apply: boolean;
  /** Untouched, automatically created location this import would leave empty (#2639). */
  replaceable_default_location: { id: number; name: string } | null;
  items: GrowingAreaImportPreviewItem[];
}

export interface GrowingAreaImportApplyResponse {
  source: 'growing_area_import';
  batch_id: number | null;
  created_count: number;
  skipped_count: number;
  location_count: number;
  field_count: number;
  bed_count: number;
  season_label: string | null;
  created_ids: {
    locations: number[];
    fields: number[];
    beds: number[];
  };
  replaced_default_location: { id: number; name: string } | null;
  project: { id: number; name: string };
  season: { id: number; label: string; start_date: string; end_date: string } | null;
}

export interface PlantingPlanImportIssue {
  code: string;
  severity: 'error' | 'warning' | 'info';
  field?: string;
  detail: string;
  params?: Record<string, unknown>;
}

export interface PlantingPlanImportRowInput {
  season?: string | null;
  location?: string | null;
  parcel?: string | null;
  bed?: string | null;
  bed_id?: number | null;
  crop?: string | null;
  variety?: string | null;
  crop_id?: number | null;
  cultivation_type?: string | null;
  /** Name of one of the crop's growing methods; blank for none (#2912). */
  growing_method?: string | null;
  /** Canonical code (`single_cycle`, `perennial`); blank takes the crop's default (#2395). */
  planning_type?: string | null;
  planned_planting_date?: string | null;
  planned_harvest_start?: string | null;
  planned_harvest_end?: string | null;
  area_usage_sqm?: number | string | null;
  bed_share?: number | string | null;
  actual_planting_date?: string | null;
  actual_sowing_date?: string | null;
  actual_transplanting_date?: string | null;
  actual_harvest_start?: string | null;
  actual_harvest_end?: string | null;
  notes?: string | null;
  source_sheet?: string | null;
  source_row?: number | null;
}

export interface PlantingPlanImportResolutions {
  crops?: Record<string, number | 'skip'>;
  beds?: Record<string, number | 'skip'>;
}

export interface PlantingPlanImportReferenceOption {
  id: number;
  label: string;
  name?: string;
  variety?: string;
  location?: string;
  parcel?: string;
  bed?: string;
}

export interface PlantingPlanImportUnresolvedReference {
  kind: 'unknown' | 'ambiguous';
  entity_type: 'crop' | 'bed';
  source_key: string;
  source_label: string;
  row_count: number;
  row_indices: number[];
  candidates: PlantingPlanImportReferenceOption[];
}

export interface PlantingPlanImportSeasonSummary {
  key: string;
  label: string;
  season_id: number | null;
  start_date: string;
  end_date: string;
  exists: boolean;
  is_past: boolean;
  total_rows: number;
  create_count: number;
  duplicate_count: number;
  skipped_count: number;
  error_count: number;
  /** Part of `error_count`, like `summary.open_assignment_rows`. */
  open_assignment_count: number;
  warning_count: number;
  history_count: number;
}

export interface PlantingPlanImportMissingSeason {
  key: string;
  label: string;
  season_id: null;
  start_date: string;
  end_date: string;
  exists: false;
  is_past: boolean;
  row_count: number;
}

export interface PlantingPlanImportPreviewItem {
  index: number;
  status: 'create' | 'duplicate' | 'skipped' | 'error';
  assignment_open: boolean;
  source_sheet: string | null;
  source_row: number | null;
  season: string | null;
  season_key: string | null;
  crop_id: number | null;
  crop: string | null;
  variety: string | null;
  bed_id: number | null;
  bed: string | null;
  cultivation_type: string | null;
  area_usage_sqm: number | null;
  planting_date: string | null;
  is_history: boolean;
  errors: PlantingPlanImportIssue[];
  warnings: PlantingPlanImportIssue[];
}

export interface PlantingPlanImportPreviewResponse {
  project: { id: number; name: string };
  active_season: { id: number; label: string; start_date: string; end_date: string } | null;
  summary: {
    total: number;
    create: number;
    duplicate: number;
    skipped: number;
    error: number;
    /** Part of `error`: rows that only lack a crop or bed assignment (#2939). */
    open_assignment_rows: number;
    warning_rows: number;
    history_rows: number;
    missing_seasons: number;
  };
  can_apply: boolean;
  seasons: PlantingPlanImportSeasonSummary[];
  missing_seasons: PlantingPlanImportMissingSeason[];
  /** Actual-only rows established before the first season and placed in it (#2700). */
  first_season_assignment?: {
    season: string;
    row_count: number;
    standing_time_expired_count: number;
  } | null;
  unresolved_references: {
    crops: PlantingPlanImportUnresolvedReference[];
    beds: PlantingPlanImportUnresolvedReference[];
  };
  items: PlantingPlanImportPreviewItem[];
}

export interface PlantingPlanImportApplyResponse {
  source: 'planting_plan_import';
  batch_id: number | null;
  created_count: number;
  season_count: number;
  created_seasons: Array<{
    id: number;
    label: string;
    start_date: string;
    end_date: string;
  }>;
  duplicate_count: number;
  skipped_count: number;
  error_count: number;
  history_count: number;
  task_count: number;
  season_labels: string[];
  project: { id: number; name: string };
}

export interface Field extends SiteConditionFields {
  geometry?: GrowingAreaGeometry;
  id?: number;
  name: string;
  location: number;
  location_name?: string;
  area_sqm?: number;
  length_m?: number | null;
  width_m?: number | null;
  notes?: string;
  cultivation_environment?: CultivationEnvironment | null;
  created_at?: string;
  updated_at?: string;
}

export interface Bed extends SiteConditionFields {
  geometry?: GrowingAreaGeometry;
  id?: number;
  name: string;
  field: number;
  field_name?: string;
  area_sqm?: number;
  length_m?: number | null;
  width_m?: number | null;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}



export interface BulkBedPlacement {
  x: number;
  y: number;
  runs_across_parcel: boolean;
}

export interface BulkBedCreatePayload {
  field: number;
  /** Dimensions in meters; both are required and > 0. */
  beds: Array<{
    name: string; length_m: number; width_m: number; layout?: BulkBedPlacement;
    /** Structured site conditions of a duplicated bed; omitted or null leaves them inherited. */
    light_condition?: Bed['light_condition']; soil_moisture?: Bed['soil_moisture'];
    irrigation?: Bed['irrigation']; soil_type?: Bed['soil_type'];
  }>;
}

export interface FieldDuplicatePayload {
  name: string;
  copy_beds: boolean;
  /** Replaced in each copied bed name (first case-sensitive occurrence); empty keeps the names. */
  replace_search: string;
  replace_with: string;
}

export interface FieldDuplicateResponse {
  field: Field;
  beds: Bed[];
}

export interface BedLayoutEntry {
  id?: number;
  bed: number;
  location: number;
  field_id?: number;
  x: number;
  y: number;
  version?: number;
  scale?: number | null;
  runs_across_parcel?: boolean;
  created_at?: string;
  updated_at?: string;
}


export interface FieldLayoutEntry {
  id?: number;
  field: number;
  location: number;
  x: number;
  y: number;
  version?: number;
  scale?: number | null;
  created_at?: string;
  updated_at?: string;
}

/** Fixed top-left corner of a location's drawn boundary, in unrotated canvas units. */
export interface LocationBoundaryOrigin {
  x: number;
  y: number;
}

export interface LocationLayoutsResponse {
  bed_layouts: BedLayoutEntry[];
  field_layouts: FieldLayoutEntry[];
  /** Null until the origin is saved; the boundary then starts at the plots' top-left corner. */
  location_boundary?: LocationBoundaryOrigin | null;
  move_revision?: string;
}

export interface GraphicAreaMoveGroup {
  kind: 'field' | 'bed';
  parent: number;
  ids: number[];
  inferred: { id: number; x: number; y: number }[];
  dx: number;
  dy: number;
}

export type GraphicAreaMovePayload = { revision: string } & (
  GraphicAreaMoveGroup | { groups: GraphicAreaMoveGroup[] }
);

export interface CropLayoutMoveInput {
  bed?: number;
  parcel?: number;
  site?: number;
  graphic_scene?: GraphicPlacementScene;
  destination_bed?: number;
  proposed_y_m?: number;
  members: { id: number; updated_at: string }[];
  dx_m: number;
  dy_m: number;
}

export type GraphicPlantingOperation =
  | { type: 'layout_move'; data: CropLayoutMoveInput }
  | { type: 'layout_removal'; plan: number; data: { expected_updated_at: string; graphic_scene?: GraphicPlacementScene } }
  | { type: 'stem_translation'; plan: number; data: {
    placement_updated_at: string; stems: string[]; dx_m: number; dy_m: number; scene?: GraphicPlacementScene;
    coordinate_places?: number;
  } }
  | { type: 'stem_move'; plan: number; data: {
    placement_updated_at: string; scene: GraphicPlacementScene; consolidate: true; coordinate_places?: number;
    points: (GraphicStemPoint & { id: string })[];
  } }
  | { type: 'stem_removal'; data: {
    request_id: string; mode: 'plant' | 'position';
    plans: { plan: number; placement_updated_at: string; stems: string[] }[];
  } };

export interface LocationLayoutsPayload {
  pin_missing_only?: boolean;
  bed_layouts: BedLayoutEntry[];
  field_layouts: FieldLayoutEntry[];
  /** Omit to keep the stored origin; null clears it. */
  location_boundary?: LocationBoundaryOrigin | null;
}
export interface PlantingPlanActualDates {
  actual_propagation_start_date?: string | null;
  actual_sowing_date?: string | null;
  actual_transplanting_date?: string | null;
  actual_harvest_start_date?: string | null;
  recorded_harvest_end_date?: string | null;
}

export interface SeasonalHarvestPeriod {
  start_date: string;
  end_date: string;
}

export interface HarvestWindowOccurrence {
  year: number;
  default: SeasonalHarvestPeriod | null;
  override: SeasonalHarvestPeriod | null;
  conflict: boolean;
  actual_start_date?: string | null;
  actual_end_date?: string | null;
}

export interface HarvestWindowPage {
  occurrences: HarvestWindowOccurrence[];
  previous_year: number | null;
  next_year: number | null;
}

export interface HarvestWindowUpdate {
  harvest_windows_by_year: HarvestWindowPage;
  seasonal_harvest: PlantingPlanSeasonalHarvest | null;
}

export interface PlantingPlanSeasonalHarvest {
  periods: SeasonalHarvestPeriod[];
  occupancy_start_date?: string | null;
  planting_recorded?: boolean;
  actual_start_date: string | null;
  actual_end_date: string | null;
}

export interface HarvestActualOccurrence {
  year: number | null;
  planned_start_date: string | null;
  planned_end_date: string | null;
  actual_start_date: string | null;
  actual_end_date: string | null;
}

export interface HarvestActualDateUpdate {
  year: number | null;
  start_date?: string | null;
  end_date?: string | null;
}

export type HarvestActualDateResult = Pick<PlantingPlan,
  'actual_harvest_start_date' | 'recorded_harvest_end_date' | 'harvest_actual_occurrences' | 'seasonal_harvest'>;

export interface StemCoordinates {
  x_m: number;
  y_m: number;
}

export interface IndividualPlantPosition extends StemCoordinates {
  id: string;
}

export interface IndividualPlacementInput {
  individual_positions: (StemCoordinates & { id?: string })[];
  estimated_canopy_diameter_m?: number | string | null;
  individual_count?: number | null;
}

export type PlantingPlanPlacementMode = 'area' | 'individual_bed' | 'individual_parcel' | 'individual_site';

export type IndividualPlacementParent = { kind: 'location' | 'field' | 'bed'; id: number };

export interface GraphicStemPoint extends StemCoordinates {
  parent: IndividualPlacementParent;
}

export interface GraphicPlacementScene {
  location: number;
  origin_x: number;
  origin_y: number;
  footprints: (IndividualPlacementParent & { x: number; y: number; width: number; height: number })[];
}

export interface GraphicAppendChoice {
  parent: IndividualPlacementParent;
  plan: number | null;
  match_token: string;
}

export interface GraphicAppendGroup {
  parent: IndividualPlacementParent;
  match_token: string;
  added: number;
  candidates: { plan: number; total: number; positioned: number }[];
}

/** A saved-plant move that cannot keep the meaning of these records stops with them (#2126). */
export type IndividualMoveFact = {
  key: string;
  date: string | null;
  action: 'lossScope' | 'harvestPrecision' | 'separateEdits';
} & (
  | { kind: 'harvest'; id: number; record_id: number; quantity: string | number; unit: HarvestUnit; area_sqm: number | string | null }
  | { kind: 'loss'; id: number; loss_type: 'total' | 'partial'; cause: CropLossCause; unit: CropLossUnit | ''; quantity: string | number | null }
);

export interface IndividualMoveAssessment {
  plan: number;
  crop: string;
  source: string;
  destinations: string[];
  moved: number;
  total: number;
  records: IndividualMoveFact[];
}

/** What a saved-plant move changed beyond positions: a new plan, a merge, harvest shares. */
export interface IndividualMoveReassignment {
  split: boolean;
  merged: boolean;
  harvest_shares: boolean;
}

export interface IndividualMoveResponse {
  plans: PlantingPlan[];
  undo_batch_id?: number | null;
  retired_plans?: number[];
  reassignment?: IndividualMoveReassignment | null;
}

export interface GraphicPlacementInput {
  request_id: string;
  scene: GraphicPlacementScene;
  points: (GraphicStemPoint & { id?: string })[];
  /** Decimals of the stored coordinates in metres; 2 without it. */
  coordinate_places?: number;
  plan?: number;
  placement_updated_at?: string;
  crop?: number;
  planting_date?: string;
  cultivation_type?: PlanCultivationType | '';
  estimated_canopy_diameter_m?: number | string | null;
  existing_positions?: IndividualPlacementInput['individual_positions'];
  individual_count?: number | null;
  pending_parent?: IndividualPlacementParent;
  append_choices?: GraphicAppendChoice[];
}

export type GrowingAreaPlanSummary = Pick<PlantingPlan,
  'id' | 'crop_name' | 'crop_display_name' | 'crop_variety' | 'bed' | 'parcel' | 'site' | 'placement_mode' | 'carried_over'
  | 'pending_plants_count' | 'positioned_plants_count' | 'plant_count_method'>
  & { plants_count: number | null };

/** Why a crop layout cannot move unchanged to another bed (#3505). */
export type PlacementMoveRefusal =
  | 'layout_move_bed_too_small'
  | 'layout_move_bed_unmeasured'
  | 'layout_move_position_occupied';

export interface PlantingPlan extends PlantingPlanActualDates {
  undo_batch_id?: number | null;
  id?: number;
  carried_over?: boolean;
  can_edit_documentation?: boolean;
  origin_season_label?: string | null;
  occupancy_end_date?: string | null;
  /** Inclusive bed occupancy: `end` is the last firm day; a permitted follow-up may use the area until `occupied_end`. */
  bed_layout_period?: { start: string; end: string; occupied_end?: string } | null;
  // Optional until the plan is fully filled in — a plan can be saved as a
  // draft as long as at least one of crop/bed is chosen.
  crop: number | null;
  cultivation_type?: PlanCultivationType | '';
  /** One of the crop's `effective_growing_methods`, or null (#2912). */
  growing_method?: number | null;
  /** Read-only name of `growing_method`. */
  growing_method_name?: string | null;
  /** Stored per plan; omitted on create, the crop's default applies (#2395). */
  planning_type?: PlanningType;
  crop_name?: string | null;
  crop_display_name?: string | null;
  crop_display_language_code?: string | null;
  crop_variety?: string | null;
  crop_display_color?: string | null;
  crop_propagation_duration_days?: number | null;
  crop_cultivation_type?: CultivationType | '' | null;
  crop_cultivation_types?: CultivationType[] | null;
  /** @deprecated Mirrors the plan type for older clients; read `planning_type`. */
  crop_life_cycle?: LifeCycle | '';
  /** The crop's effective default planning type (#2395). */
  crop_planning_type?: PlanningType;
  crop_standing_time_years?: number | null;
  expected_harvest?: PlanExpectedHarvest | null;
  actual_harvest?: PlanActualHarvest | null;
  crop_loss_count?: number;
  bed: number | null;
  bed_name?: string | null;
  /** The plan keeps its bed, parcel or site as recorded history while the area is removed in the selected season. */
  historical_area?: boolean;
  /** Recorded width of the assigned bed at the plan date or season view date; null when unknown (#2362). */
  bed_width_m?: number | null;
  parcel?: number | null;
  parcel_name?: string | null;
  site?: number | null;
  site_name?: string | null;
  parcel_location_id?: number | null;
  placement_mode?: PlantingPlanPlacementMode;
  /** Scene used to validate a direct crop footprint when saving in Graphic. */
  graphic_scene?: GraphicPlacementScene;
  individual_positions?: IndividualPlantPosition[];
  individual_count?: number | null;
  positioned_plants_count?: number | null;
  pending_plants_count?: number | null;
  placement_updated_at?: string;
  estimated_canopy_diameter_m?: number | string | null;
  recommended_plant_spacing_m?: number | null;
  recommended_within_row_spacing_m?: number | null;
  season?: number | null;
  planting_date: string | null;
  clearing_date?: string | null;
  suggested_clearing_date?: string | null;
  /**
   * A perennial established before its season whose removal date is missing or
   * does not reach into that season (#2700); `standing_time_end` is the expired
   * end of its usual productive lifespan.
   */
  clearing_date_review?: { standing_time_end: string | null } | null;
  planned_propagation_start_date?: string | null;
  planned_sowing_date?: string | null;
  /** Resolved dates, including explicitly planned overrides. */
  harvest_date?: string | null;
  harvest_end_date?: string | null;
  harvest_date_is_explicit?: boolean;
  harvest_end_date_is_explicit?: boolean;
  /**
   * Read-only operational schedule (#2371): the recorded field start, otherwise the
   * planned start, and the harvest phase following it. Planned dates stay the baseline.
   */
  operational_start_date?: string | null;
  operational_harvest_start_date?: string | null;
  operational_harvest_end_date?: string | null;
  /** Write responses only: a conflict revealed by recorded dates, saved anyway (#2371). */
  capacity_warning?: { code: string; detail: string } | null;
  /** Write-only: keep a new recorded-only plan in its target season (#2371). */
  confirm_season?: boolean;
  /** Confirms that a bed change removes the crop layout that cannot move along (#3505). */
  allow_placement_removal?: boolean;
  /** Write-only. Null restores the duration-based calculation. */
  planned_harvest_start_date?: string | null;
  planned_harvest_end_date?: string | null;
  /** Season-clipped perennial harvest, with an empty list before eligibility. */
  seasonal_harvest?: PlantingPlanSeasonalHarvest | null;
  harvest_actual_occurrences?: HarvestActualOccurrence[] | null;
  quantity?: number | null;
  plants_count?: number | null;
  /** Read-only: what decides plants_count; never the current view (#961). */
  plant_count_method?: PlantCountMethod;
  /**
   * Optional explicit rows (#961, #3407): their count, common length, plan-local
   * spacings in metres (decimal strings; null spacing = the crop's value), and
   * optional fixed total plant count (null calculates from the rows).
   */
  row_count?: number | null;
  row_length_m?: string | number | null;
  row_spacing_m?: string | number | null;
  in_row_spacing_m?: string | number | null;
  row_plant_count?: number | null;
  /** True when the occupied area of an explicit row plan was entered on purpose (#3355). */
  row_area_is_explicit?: boolean | null;
  /** Read-only: row count × row length for a plan with explicit rows. */
  planned_row_metres?: number | null;
  /** Optional graphical placement in the bed (#1582); null when unplaced or to remove it. */
  layout?: PlantLayout | null;
  layout_recommended_spacing?: { in_row_m: number | null; row_m: number | null } | null;
  /** Read-only: effective spacings in metres for numeric or positioned rows. */
  layout_spacing?: { in_row_m: number; row_m: number } | null;
  layout_location_id?: number | null;
  area_usage_sqm?: number;
  // Write-only input used on create/update.
  area_input_value?: number;
  // Write-only input used on create/update.
  area_input_unit?: 'M2' | 'PLANTS';
  notes?: string;
  note_attachment_count?: number;
  // Read-only crop rotation check (see docs/crop-rotation.md).
  rotation_status?: RotationStatus;
  rotation_findings?: RotationFinding[];
  // Read-only companion-planting check (see docs/crop-companions.md): other
  // plans on the same bed in an overlapping period that are listed neighbours.
  companion_findings?: CompanionFinding[];
  site_suitability_findings?: SiteSuitabilityFinding[];
  // Read-only, calculated: allowed overlaps with a follow-up crop during a
  // harvest phase (see docs/bed-occupancy.md). Infos, never errors.
  harvest_overlaps?: HarvestOverlap[];
  /** Plan dates outside the crop's timing windows; hints only, never blocking. */
  germination_findings?: { code: 'cold_period_required' | 'propagation_shorter_than_germination' }[];
  expected_emergence?: { min: string; max: string } | null;
  timing_window_findings?: TimingWindowFinding[];
  // Read-only, calculated: the earliest follow-up's first day; null without one.
  actual_harvest_end_date?: string | null;
  // Writable flag; true records the current user and time on the server.
  rotation_conflict_accepted?: boolean;
  rotation_conflict_accepted_at?: string | null;
  rotation_conflict_accepted_by_user?: RotationAcceptedByUser | null;
  created_at?: string;
  updated_at?: string;
}

export type PlantCountMethod = 'individual' | 'rows' | 'area';

/**
 * A crop layout in the bed frame (#1582): x and width across the bed width,
 * y and length along its length, metres as decimal strings when read.
 * Rows also carry their direction and the least margin to the edge.
 */
/** Plan-local settings from an earlier explicit row plan of the exact project crop. */
export interface PreviousRowSettings {
  id: number;
  planting_date: string | null;
  row_count: number;
  row_length_m: number | string;
  row_spacing_m: number | string | null;
  in_row_spacing_m: number | string | null;
  direction: 'along_length' | 'across_width' | null;
}

/** One independently placed rows layout of a plan drawn in several pieces (#2299). */
export type PlantLayoutPart = Omit<PlantLayout, 'procedural' | 'parts'>;

export interface PlantLayout {
  angle_deg?: string | number;
  margin_width_m?: string | number;
  margin_length_m?: string | number;
  plant_diameter_m?: string | number;
  plant_limit?: number;
  kind: 'area' | 'rows';
  x_m: string | number;
  y_m: string | number;
  width_m: string | number;
  length_m: string | number;
  direction?: 'along_length' | 'across_width';
  margin_m?: string | number | null;
  procedural?: boolean;
  /** The pieces of a layout drawn in one Graphic session; the rectangle is then their bounding box. */
  parts?: PlantLayoutPart[];
}

export interface CropLayoutAllocation {
  area_sqm: string | null;
  row_count: number | null;
  row_metres: string | null;
  plants: number | null;
}

type LayoutAmount = number | string;

export interface CropLayoutAllocationDetails extends CropLayoutAllocation {
  row_length_m: LayoutAmount | null;
  in_row_spacing_m: LayoutAmount | null;
  row_spacing_m: LayoutAmount | null;
}

export interface CropLayoutRecordedEvent {
  kind: 'propagation' | 'sowing' | 'transplanting' | 'harvest_start' | 'harvest_end';
  date: string;
  year: number | null;
}

interface CropLayoutRecordedHarvest {
  id: number;
  date: string;
  quantity: LayoutAmount;
  unit: HarvestUnit;
  area_sqm: LayoutAmount | null;
}

interface CropLayoutRecordedLoss {
  id: number;
  date: string;
  loss_type: CropLossType;
  cause: CropLossCause;
  extent_value: LayoutAmount | null;
  extent_unit: CropLossUnit | '';
}

interface CropLayoutRecordSample<T> {
  count: number;
  items: T[];
}

export interface CropLayoutPlacementPreview {
  before: CropLayoutAllocation;
  after: CropLayoutAllocation;
  before_details?: CropLayoutAllocationDetails;
  after_details?: CropLayoutAllocationDetails;
  expected_updated_at?: string;
  confirmation_token?: string;
  recorded_work?: {
    events: CropLayoutRecordSample<CropLayoutRecordedEvent>;
    harvests: CropLayoutRecordSample<CropLayoutRecordedHarvest>;
    losses: CropLayoutRecordSample<CropLayoutRecordedLoss>;
  } | null;
}

export interface CropLayoutRecordedConflict {
  kind: 'harvest' | 'loss';
  id: number;
  date: string;
  unit: 'plants' | 'sqm';
  recorded: LayoutAmount;
  proposed: LayoutAmount;
}

export interface CropLayoutSpacingInput {
  in_row_spacing_m?: number | null;
  row_spacing_m?: number | null;
}

export interface PlantingPlanDetail extends PlantingPlan {
  id: number;
  field_name: string | null;
  location_name: string | null;
  crop_available: boolean;
  bed_area_sqm?: number | null;
  bed_dimensions?:{ length_m: number | null; width_m: number | null } | null;
  previous_season_reference?: PlantingPlanPreviousSeasonReference | null;
  harvest_windows_by_year?: HarvestWindowPage | null;
  observed_first_harvest_date?: string | null;
  record_season_ids?: number[];
  /** The crop's effective spacings in metres, suggested for explicit rows. */
  crop_row_spacing_m?: number | null;
  crop_in_row_spacing_m?: number | null;
  /** The area estimate's plant count, i.e. of the plan without explicit rows. */
  area_estimate_plants_count?: number | null;
  /** The type the crop has no growth duration for, when the harvest start uses the other type's (#3500). */
  missing_growth_duration_type?: CultivationType | null;
}

export type PlantingPlanPreviousSeasonReference = { available: false } | {
  available: true;
  source_plan_id: number;
  source_season_id: number;
  source_season_label: string;
  actual_dates: PlantingPlanActualDates;
  harvest_quantities: HarvestQuantity[];
  crop_loss_count: number;
};

export type RotationStatus = 'conflict' | 'accepted' | 'hint' | 'info' | 'ok';

export type RotationFindingKind =
  | 'family_conflict'
  | 'nutrient_hint'
  | 'no_family'
  | 'no_break'
  | 'previous_no_family'
  | 'no_history'
  | 'incomplete'
  | 'ok';

export interface RotationFinding {
  kind: RotationFindingKind;
  crop_label: string | null;
  family_key: string | null;
  family_name: string | null;
  previous_plan_id: number | null;
  previous_crop_label: string | null;
  /** Botanical key of the previous culture's family; render it through the plant-family catalog. */
  previous_family_key: string | null;
  previous_family_name: string | null;
  year: number | null;
  break_years: number | null;
  earliest_year: number | null;
  break_source: 'crop' | 'family_default' | null;
  settings_crop_id: number | null;
  settings_crop_label: string | null;
  /** Only on `no_history`: plans grow on the bed at the same time, so it is not empty. */
  has_concurrent_plans?: boolean;
}

export interface RotationAcceptedByUser {
  id: number;
  email: string;
  display_name: string;
  display_label: string;
}

export interface RotationBedHistoryEntry {
  plan_id: number | null;
  crop_label: string;
  family_key: string | null;
  family_name: string | null;
  first_year: number;
  last_year: number;
}

export interface RotationCheckResponse {
  status: RotationStatus;
  findings: RotationFinding[];
  bed_history: RotationBedHistoryEntry[];
  companion_findings?: CompanionFinding[];
  site_suitability_findings?: SiteSuitabilityFinding[];
}

export type CompanionKind = 'good' | 'bad';
export type CompanionPairPlan = Record<string, [CompanionKind, Record<string, string>]>;

export type CompanionReason =
  | 'competition'
  | 'allelopathy'
  | 'pest_control'
  | 'soil'
  | 'shared_pests_diseases'
  | 'other';

/**
 * A good or bad neighbour of a general crop (Kultur). Between two Kulturen it
 * is one shared pair: `crop` holds the lower id and the relation applies to
 * both. Exactly one of `companion_crop`, `companion_family`, `companion_text`
 * is set.
 */
export interface CropCompanion {
  id?: number;
  crop: number;
  companion_crop: number | null;
  /** Flagged species group (Sammelart) id when targeting a whole cultivated species. */
  companion_species?: number | null;
  companion_species_display_name?: string | null;
  /** Botanical key; render it through the plant-family catalog. */
  companion_family: string | null;
  companion_text: string;
  kind: CompanionKind;
  reason: CompanionReason;
  note: string;
  notes?: Partial<Record<SupportedLanguage, string>>;
  note_language_code?: string;
}

/** One neighbour of `PUT /crop-companions/replace/`, named from the Kultur's side. */
export type CompanionReplaceItem = Pick<
  CropCompanion,
  'companion_crop' | 'companion_species' | 'companion_family' | 'companion_text' | 'kind' | 'reason' | 'note_language_code' | 'notes'
> & Partial<Pick<CropCompanion, 'note'>> & { initial_notes?: CropCompanion['notes'] };

export interface CompanionImportPreview {
  warnings?: string[];
  count: number;
  unresolved: string[];
  /** Neighbours already stored with the other kind; the import keeps the stored one. */
  conflicts?: string[];
}

export interface CropImportIdentity {
  name: string;
  variety: string | null;
}

export interface CropImportRowResult {
  index: number;
  status: 'created' | 'updated' | 'skipped' | 'duplicate' | 'error' | 'companions_applied';
  crop_id?: number;
  duplicate_of_index?: number;
  species_changed?: boolean;
}

export interface CropImportApplyResult {
  created_count: number;
  updated_count: number;
  skipped_count: number;
  duplicate_count?: number;
  errors: Array<{ index: number; error: unknown; error_code?: string }>;
  results?: CropImportRowResult[];
  companions?: CompanionImportSummary;
}

export interface CompanionImportSummary {
  created: number;
  /** Names kept as free text because they match no crop or crop family. */
  unresolved: string[];
  /** Pairs already listed with the other kind; the existing one was kept. */
  conflicts: Array<{ crop: string; neighbour: string; kept: CompanionKind }>;
}

/** A neighbour as named in an import/export cell or JSON entry. */
export interface CompanionImportItem {
  name: string;
  reason: CompanionReason;
  note: string;
  notes?: Partial<Record<SupportedLanguage, string>>;
  note_language_code?: string;
  legacy?: boolean;
}

export interface CompanionFinding {
  kind: CompanionKind;
  reason: CompanionReason;
  note: string;
  other_plan_id: number;
  other_crop_id: number;
  other_crop_label: string;
  other_start: string;
  other_end: string;
  /** Set when the relation names a plant family rather than the crop itself. */
  via_family_key: string | null;
  /** Set when the relation names a flagged species group (Sammelart). */
  via_species_group_id?: number | null;
  via_species_group_name?: string | null;
}

export type BedSuggestionCategory = 'good' | 'fits' | 'hint' | 'no_data' | 'conflict';

/** The plan whose area on a bed is freed last in the checked period. */
export interface BedBlockingPlan {
  plan_id: number;
  crop_label: string;
  /** ISO date the plan stops occupying the bed. */
  end_date: string;
}

/**
 * One bed for a culture and period: its rotation fit and its free area in the
 * period (the same capacity rule as the save check, see docs/crop-rotation.md).
 */
export interface BedSuggestion {
  bed_id: number;
  bed_name: string;
  field_id: number | null;
  field_name: string;
  location_id: number | null;
  location_name: string;
  category: BedSuggestionCategory;
  status: RotationStatus;
  findings: RotationFinding[];
  years_since_family: number | null;
  previous_is_soil_improver: boolean;
  /** Null when the bed has no area recorded. */
  bed_area_sqm: number | null;
  used_area_sqm: number;
  free_area_sqm: number | null;
  has_unmeasured_placement?: boolean;
  /** False when the plan's area does not fit; always true without an area. */
  has_enough_area: boolean;
  is_partially_occupied: boolean;
  blocking_plan: BedBlockingPlan | null;
}

export interface BedSuggestionsResponse {
  /** Every bed of the project, best fit first; beds without room come last. */
  count: number;
  available_count: number;
  /** ISO dates of the checked period. */
  start_date: string;
  end_date: string;
  results: BedSuggestion[];
}

export interface RotationQueryParams {
  crop_id: number;
  planting_date: string;
  end_date?: string;
  bed_id?: number;
  exclude_plan_id?: number;
  cultivation_type?: PlantingPlan['cultivation_type'];
  /** The plan's area in m²; beds that cannot hold it are flagged. */
  area_sqm?: number;
  /** The plan's growing method, blank for none; omitted, an edited plan keeps its own (#2912). */
  growing_method_id?: number | '';
}

export type SeasonCopyRotationMode = 'keep' | 'without_bed' | 'skip';

export interface SeasonCopyPreviewItem {
  requires_bed?: boolean;
  source_plan_id: number;
  crop_label: string;
  bed_id: number | null;
  bed_name: string;
  status: RotationStatus;
  findings: RotationFinding[];
}

export interface ParcelRotationGroup {
  id: number;
  name: string;
  /** @deprecated Unequal bed counts are now allowed (#3154); kept for open tabs. */
  valid: boolean;
  parcels: { id: number; name: string; beds: { id: number; name: string }[] }[];
}

export interface ParcelRotationConfiguration {
  name: string;
  parcels: { id: number; bed_ids: number[] }[];
}

export interface ParcelRotationConfirmation {
  rotate_parcels: true;
  parcel_rotation_fingerprint: string;
}

export type ParcelRotationIssue =
  /** @deprecated No longer emitted by the backend (#3154); kept for open tabs. */
  | { code: 'unequal_bed_counts'; group: string; parcels: { name: string; count: number }[] }
  | { code: 'missing_bed_area'; bed: string; source_bed: string }
  | { code: 'bed_placement_incompatible'; bed: string; source_bed: string }
  | { code: 'bed_unavailable'; bed: string }
  | { code: 'bed_capacity'; bed: string; parcel: string };

/** A plan whose crop layout is not copied; areas are beds, else the parcel or location. */
export interface UnplacedLayoutPlan {
  source_plan_id: number;
  crop: string;
  source_bed_id: number | null;
  source_bed: string | null;
  target_bed_id: number | null;
  target_bed: string | null;
  old_area_sqm: number | null;
  new_area_sqm: number | null;
  old_plant_count: number | null;
  new_plant_count: number | null;
}

export interface ParcelRotationSummary {
  eligible: boolean;
  available: boolean;
  enabled: boolean;
  fingerprint: string | null;
  continuing_count: number;
  /** Rotated copies that keep a bed and stay on their source bed (outside every group). */
  unchanged_count?: number;
  /** Rotated area plans copied without a bed because the target parcel has fewer beds (#3154). */
  without_bed_plans?: {
    source_plan_id: number;
    crop: string;
    source_bed_id: number | null;
    source_bed: string;
    area_sqm: number | null;
    planting_date: string | null;
    planned_sowing_date: string | null;
  }[];
  /** Individually placed bed plans not copied because the target parcel has fewer beds (#3154). */
  skipped_individual_plans?: {
    source_plan_id: number;
    crop: string;
    source_bed_id: number | null;
    source_bed: string;
    individual_count: number;
    planting_date: string | null;
  }[];
  /** @deprecated Use the unplaced layout list; kept for open tabs. */
  unplaced_layout_count?: number;
  issues: ParcelRotationIssue[];
  mappings: {
    group: string;
    source_parcel_id: number;
    source_parcel: string;
    target_parcel_id: number;
    target_parcel: string;
  }[];
  moves: {
    source_plan_id: number;
    crop: string;
    source_bed: string;
    target_bed: string;
    old_area_sqm: number | null;
    new_area_sqm: number | null;
    old_plant_count: number | null;
    new_plant_count: number | null;
    quantity_override: number | null;
    seed_requirement: number | null;
    seed_unit: string | null;
    planting_date: string | null;
    planned_sowing_date: string | null;
    layout_kept?: boolean;
  }[];
  crop_rotation?: Pick<SeasonCopyPreview, 'total' | 'conflict_count' | 'hint_count' | 'conflict_free_count' | 'items'>;
}

export interface SeasonCopyPreview {
  total: number;
  conflict_count: number;
  hint_count: number;
  conflict_free_count: number;
  /** Plans outside the period plus those counted in `unavailable_area_count`. */
  skipped_count: number;
  /** Plans not copied because their growing area is unavailable in the target season. */
  unavailable_area_count?: number;
  continuing_count?: number;
  unconfigured_perennial_count?: number;
  /** Placed crop layouts (#1582) that no longer fit their bed and are copied unplaced. */
  unplaced_layout_plans?: UnplacedLayoutPlan[];
  /** @deprecated The length of `unplaced_layout_plans`; kept for open tabs. */
  unplaced_layout_count?: number;
  source_season_id: number;
  source_season_label: string;
  is_preceding_source: boolean;
  parcel_rotation?: ParcelRotationSummary;
  items: SeasonCopyPreviewItem[];
}



export interface Season {
  id: number;
  project: number;
  start_date: string;
  end_date: string;
  custom_label: string;
  label: string;
  computed_label: string;
  planting_plan_count: number;
  created_at: string;
  updated_at: string;
}

export interface SeasonPattern {
  id: number;
  project: number;
  start_day: number;
  start_month: number;
  created_at: string;
  updated_at: string;
}

export interface SeasonPatternPreviewPeriod {
  start_date: string;
  end_date: string;
  is_current: boolean;
}

export interface SeasonPeriodRange {
  start_date: string;
  end_date: string;
}

export interface SeasonTransitionPeriods {
  expected_transition: SeasonPeriodRange;
  expected_followup: SeasonPeriodRange;
}

/** A gap or overlap between the end of one season period and the start of the next. */
export interface SeasonPeriodTransition {
  kind: 'gap' | 'overlap';
  start_date: string;
  end_date: string;
}

export interface SeasonPatternPreviewResponse {
  periods: SeasonPatternPreviewPeriod[];
  reference_season: { start_date: string; end_date: string; label: string } | null;
  transition: SeasonPeriodTransition | null;
}

/** How many of a source season's planting plans would land inside a target period. */
export interface SeasonCopyCounts {
  total: number;
  copied: number;
  /** Plans outside the period plus those counted in `unavailable_area_count`. */
  skipped: number;
  /** Plans not copied because their growing area is unavailable in the target season. */
  unavailable_area_count?: number;
  continuing_count?: number;
  unconfigured_perennial_count?: number;
}

export type SeasonCreationCopyTarget = 'adopt' | 'transition' | 'manual';

/** A deleted season that creating the period brings back, with its planting plans. */
export interface RestoredSeason {
  label: string;
  planting_plan_count: number;
}

export interface SeasonCreationOptions {
  start_day: number;
  start_month: number;
  first_season?: boolean;
  last_season: { start_date: string; end_date: string; label: string } | null;
  due_period: SeasonPeriodRange | null;
  transition: SeasonPeriodTransition | null;
  seamless_period: SeasonPeriodRange | null;
  manual_period: SeasonPeriodRange | null;
  manual_residual: SeasonPeriodTransition | null;
  copy_source_season_id: number | null;
  copy_source_label: string | null;
  copy_sources: Record<SeasonCreationCopyTarget, { id: number; label: string }[]>;
  copy_is_preceding_source: Record<SeasonCreationCopyTarget, boolean>;
  preferred_active_season_id?: number | null;
  restored_seasons?: Record<SeasonCreationCopyTarget, RestoredSeason | null>;
  parcel_rotation?: Record<SeasonCreationCopyTarget, ParcelRotationSummary | null>;
  copy_preview: {
    adopt: SeasonCopyCounts | null;
    transition: SeasonCopyCounts | null;
    transition_followup: SeasonCopyCounts | null;
    manual: SeasonCopyCounts | null;
  };
  unplaced_layout_plans?: Record<'adopt' | 'transition' | 'manual', UnplacedLayoutPlan[] | null>;
}

export interface SeasonPeriodEditPlantingConflict {
  id: number | string;
  label: string;
  crop: string;
  planting_date: string;
}

export interface SeasonPeriodEditOverlapConflict {
  season_id: number;
  season_label: string;
  overlap_start_date: string;
  overlap_end_date: string;
}

export interface SeasonPeriodEditConflict {
  code: 'season_period_edit_conflict';
  detail?: string;
  planting_plan_conflicts: SeasonPeriodEditPlantingConflict[];
  overlap_conflicts: SeasonPeriodEditOverlapConflict[];
}

export interface SeasonCreateTransitionResponse {
  transition_season: Season;
  followup_season: Season;
  transition_copied_count: number;
  followup_copied_count: number;
  /** Plans outside both periods plus those counted in `unavailable_area_count`. */
  skipped_count: number;
  unavailable_area_count?: number;
  continuing_count?: number;
  unconfigured_perennial_count?: number;
}

export interface SeasonDueSuggestion {
  due: boolean;
  start_date?: string;
  end_date?: string;
}

export interface SeasonCopyFromResponse {
  copied_count: number;
  skipped_count: number;
  continuing_count?: number;
  unconfigured_perennial_count?: number;
  target_planting_plan_count: number;
}

export interface SeasonSetupStatus {
  needs_setup: boolean;
  unassigned_planting_plan_count: number;
  start_day: number;
  start_month: number;
  computed_start_date: string;
  computed_end_date: string;
}

export interface SeasonSetupApplyResponse {
  season: Season;
  assigned_planting_plan_count: number;
  start_day: number;
  start_month: number;
}

/**
 * A follow-up crop planted during the harvest phase of a previous crop on the
 * same bed. `role` is the plan's own part: as the `predecessor` its harvest
 * ends on `date` at the latest (the follow-up's first day); as the `successor`
 * `date` is the predecessor's planned harvest end.
 */
export interface HarvestOverlap {
  role: 'predecessor' | 'successor';
  other_plan_id: number | null;
  other_crop_label: string;
  date: string;
}

/** When a follow-up may take over the bed, for the "Beetfläche überschritten" message. */
export interface SuccessionLimit {
  crop_label: string;
  harvest_start_date: string;
  min_days_after_harvest_start: number;
  earliest_date: string;
}

export type HarvestUnit = 'kg' | 'g' | 'piece' | 'bunch';
export type HarvestConversionSource = '' | 'crop' | 'library' | 'manual';

export interface HarvestQuantity {
  quantity: string;
  unit: HarvestUnit;
}

export interface HarvestTotals {
  quantities: HarvestQuantity[];
  measured_kg: string | null;
  estimated_kg: string | null;
  has_unconvertible_quantity: boolean;
}

export type ExpectedHarvestBlocker =
  | 'missing_crop'
  | 'missing_yield_rate'
  | 'missing_yield_unit'
  | 'missing_area'
  | 'missing_plant_spacing'
  | 'zero_plant_count'
  | 'missing_harvest_period';

export interface PlanExpectedHarvest {
  quantity: string | null;
  unit: HarvestUnit | null;
  kilograms: string | null;
  blockers: ExpectedHarvestBlocker[];
}

export interface PlanActualHarvest extends HarvestTotals {
  forecast_kg: string | null;
  actual_kg_per_sqm: string | null;
  forecast_percentage: string | null;
}

export interface HarvestAllocationWrite {
  planting_plan: number;
  quantity: string;
  harvested_area_sqm?: string | null;
}

export interface HarvestAllocation extends HarvestAllocationWrite {
  id: number;
  bed_name: string | null;
  parcel_name?: string | null;
  site_name?: string | null;
  season_label: string | null;
  planting_date: string | null;
  kilograms_per_harvested_sqm: string | null;
}

export interface HarvestWrite {
  crop: number;
  date: string;
  quantity: string;
  unit: HarvestUnit;
  note: string;
  grams_per_unit?: string | null;
  allocations?: HarvestAllocationWrite[];
}

export interface HarvestRecord extends HarvestWrite {
  id: number;
  crop_label: string;
  grams_per_unit: string | null;
  conversion_source: HarvestConversionSource;
  measured_kg: string | null;
  estimated_kg: string | null;
  unallocated_quantity: string;
  allocations: HarvestAllocation[];
}

export interface HarvestPlanSuggestion {
  id: number;
  bed_name: string;
  field_name: string;
  site_name?: string;
  season_label: string;
  planting_date: string | null;
  harvest_start: string | null;
  harvest_end: string | null;
  area_sqm: string | null;
}

export type CropLossType = 'total' | 'partial';
export type CropLossCause = 'frost' | 'drought' | 'waterlogging' | 'pests' | 'disease' | 'other';
export type CropLossUnit = 'percent' | 'plants' | 'sqm';

export interface CropLossWrite {
  planting_plan: number;
  date: string;
  loss_type: CropLossType;
  cause: CropLossCause;
  extent_value: string | null;
  extent_unit: CropLossUnit | '';
  note: string;
}

export interface CropLoss extends CropLossWrite {
  id: number;
}

/** A plan taking up area on the bed, with the dates its card shows (#3577). */
export interface BedOccupyingPlan {
  plan_id: number;
  /** Empty for a plan without a crop. */
  crop_label: string;
  start_date: string | null;
  end_date: string | null;
}

export interface RemainingAreaResponse {
  bed_id: number;
  bed_area_sqm: number;
  /** False when the bed has no area recorded; the area check is skipped then. */
  has_bed_area: boolean;
  area_capacity_known?: boolean;
  unallocated_measured_area_sqm?: number | null;
  /** Peak area other plans occupy firmly during the plan's firm stage. */
  overlapping_used_area_sqm: number;
  remaining_area_sqm: number | null;
  start_date: string;
  end_date: string;
  harvest_start_date?: string | null;
  harvest_overlaps?: HarvestOverlap[];
  succession_limit?: SuccessionLimit | null;
  /** Largest area first, ties by start date. */
  occupying_plans?: BedOccupyingPlan[];
}

/** The `capacity` of a 409 `bed_capacity_exceeded` answer to a checked Crop Calendar move (#1519). */
export interface BedCapacityConflict extends Omit<RemainingAreaResponse, 'harvest_overlaps'> {
  requested_area_sqm: number;
  /** Why the plan's area is not reduced here; null for an ordinary area allocation. */
  reduction_blocker: 'rows' | 'layout' | 'individual' | 'recorded_work' | null;
}

export interface YieldCalendarCrop {
  crop_id: number;
  crop_name: string;
  crop_display_name?: string | null;
  crop_display_language_code?: string | null;
  color: string;
  yield: number;
}

export interface YieldCalendarWeek {
  iso_week: string;
  week_start: string;
  week_end: string;
  crops: YieldCalendarCrop[];
}

export interface YieldForecastCropGroup extends Omit<YieldCalendarCrop, 'yield'> {
  crop_variety?: string | null;
  general_crop_id: number;
  general_crop_name: string;
  effective_color: string;
  has_color_override: boolean;
  /** The crop's effective tags (a Sorte without its own uses its Kultur's). */
  tags?: string[];
  /** Species names, synonyms and regional names for the crop search. */
  search_names?: string[];
}

/** A planting plan with a complete forecast within the requested growing-area scope. */
export interface YieldForecastPlan {
  plan_id: number;
  crop_id: number;
}

/** A plan left out by an area filter because it cannot be attributed to that area. */
export interface YieldForecastExcludedPlan {
  plan_id: number;
  crop_id: number | null;
  reason: 'unassigned' | 'broader_area';
}

export interface YieldGrowingAreaOptions {
  locations: { id: number; name: string }[];
  fields: { id: number; name: string; location_id: number }[];
  beds: { id: number; name: string; field_id: number }[];
}

/** Server-side forecast scope: growing area and harvest dates (ISO, inclusive). */
export interface YieldForecastQuery {
  locationId: number | null;
  fieldId: number | null;
  bedId: number | null;
  startDate: string | null;
  endDate: string | null;
}

export interface IncompleteYieldPlan {
  plan_id: number;
  crop_id?: number | null;
  crop_name: string;
  crop_display_name: string | null;
  crop_display_language_code: string;
  crop_variety: string | null;
  bed_name: string;
  parcel_name?: string;
  site_name?: string;
  planting_date: string | null;
  calculation_blockers: (
    | 'missing_crop'
    | 'missing_yield_rate'
    | 'missing_yield_unit'
    | 'missing_area'
    | 'missing_plant_spacing'
    | 'zero_plant_count'
    | 'missing_harvest_period'
  )[];
}

export interface YieldCalendarForecast {
  weeks: YieldCalendarWeek[];
  incomplete_plans: IncompleteYieldPlan[];
  crop_groups?: YieldForecastCropGroup[];
  forecast_plans?: YieldForecastPlan[];
  excluded_plans?: YieldForecastExcludedPlan[];
  growing_areas?: YieldGrowingAreaOptions;
}

export type YieldComparisonCropTiming = Pick<PlantingPlan,
  'crop_cultivation_type' | 'crop_cultivation_types' | 'crop_propagation_duration_days'>;

export type YieldComparisonPlanDates = PlantingPlanActualDates & Pick<PlantingPlan,
  'cultivation_type' | 'planting_date' | 'planned_propagation_start_date' | 'planned_sowing_date'
  | 'harvest_date' | 'harvest_end_date' | 'seasonal_harvest' | 'harvest_actual_occurrences' | 'carried_over'> & YieldComparisonCropTiming & {
    id: number;
    bed_name: string;
    parcel_name?: string;
    site_name?: string;
    crop_label?: string;
  };

export interface YieldComparisonFilters {
  cropKeys: string[];
  locationId: number | null;
  fieldId: number | null;
  bedId: number | null;
  varietyId: number | null;
  seasonWindow: '3' | '5' | 'all';
}

export interface YieldComparisonFilterOptions extends YieldGrowingAreaOptions {
  crops: {
    id: number;
    name: string;
    culture: string;
    culture_label: string | null;
    crop_species: number | null;
    variety: string;
    search_names: string[];
  }[];
}

export interface YieldComparisonSeason {
  id: number;
  label: string;
  start_date: string;
  end_date: string;
  forecast_kg: string | null;
  forecast_kg_per_sqm: string | null;
  forecast_plan_count: number;
  expected_plan_count: number;
  recorded: HarvestTotals;
  unassigned: HarvestQuantity[];
  excluded_unassigned_records?: number;
  assigned_plan_count: number;
  assigned_forecast_plan_count: number;
  recorded_kg_per_plan_sqm: string | null;
  recorded_kg_per_plan_sqm_estimated: boolean;
  comparable: boolean;
  harvested_areas: {
    id: number;
    date: string;
    plan_id: number;
    bed_name: string;
    parcel_name?: string;
    site_name?: string;
    area_sqm: string;
    kg_per_sqm: string | null;
    estimated: boolean;
  }[];
  losses: (Pick<CropLoss, 'id' | 'date' | 'loss_type' | 'cause' | 'extent_value' | 'extent_unit'> & {
    planting_plan_id: number;
    bed_name: string;
    parcel_name?: string;
    site_name?: string;
  })[];
  plan_dates: YieldComparisonPlanDates[];
}

export interface YieldComparison {
  crop_timing: YieldComparisonCropTiming;
  seasons: YieldComparisonSeason[];
  summary: YieldComparisonSummary;
  crop_yields: YieldComparisonCropYield[];
}

export interface YieldComparisonCropRate {
  season_id: number;
  status: 'missing' | 'unassigned' | 'unavailable' | 'measured' | 'estimated';
  value: string | null;
  partial: boolean;
  below_resolution: boolean;
}

export interface YieldComparisonCropYield {
  key: string;
  name: string;
  crop_ids: number[];
  rates: YieldComparisonCropRate[];
  trend: { from_season_id: number; to_season_id: number; change: string } | null;
}

export interface YieldComparisonSummary {
  planned_area_sqm: string | null;
  plans_without_area_count: number;
  recorded_quantities: HarvestQuantity[];
  excluded_unassigned_records: number;
  crop_count: number;
  recorded_crop_count: number;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}


export interface NoteAttachment {
  id: number;
  planting_plan: number;
  image: string;
  image_url?: string;
  caption?: string;
  created_at: string;
  width?: number;
  height?: number;
  size_bytes?: number;
  mime_type?: string;
}


export interface MediaFileRef {
  id: number;
  storage_path: string;
  uploaded_at?: string;
}

export interface HistoryActorOrigin {
  kind: 'api_token' | 'mcp_connection';
  name: string;
}

export interface CropHistoryEntry {
  history_id: number;
  crop_id?: number;
  history_date: string;
  history_type: string;
  history_user: string | null;
  summary: string;
  object_type?: string;
  object_id?: number;
  object_display_name?: string | null;
  action?: string;
  actor_label?: string | null;
  /** Set when the change came through an API token or MCP connection. */
  actor_origin?: HistoryActorOrigin;
  /** Set for a change no member made: a crop library change the project took over automatically. */
  actor_kind?: 'crop_library';
  is_current_version?: boolean;
  is_automatic_backup?: boolean;
  changes?: CropHistoryChange[];
  /** Project history only: this entry groups a cascading action's revisions. */
  is_batch?: boolean;
  batch_id?: number;
  batch_operation_type?: string;
  batch_context?: Record<string, unknown>;
  children?: CropHistoryEntry[];
}

export interface CropHistoryChange {
  field: string;
  old_value: unknown;
  new_value: unknown;
}

/** A record the selective import undo names, by a code the dialog localizes. */
export interface ImportUndoIssue {
  code: string;
  object_type: string;
  object_id: number;
  object_display_name?: string;
}

export interface ImportUndoPreview {
  created_count: number;
  updated_count: number;
  /** Block the undo. */
  conflicts: ImportUndoIssue[];
  /** Crops outside the import whose inherited values the undo changes; confirming the undo confirms them (#2904). */
  warnings?: ImportUndoIssue[];
}

export interface ProjectRestoreImpactCount {
  count: number;
  names: string[];
}

export interface ProjectRestoreImpact {
  category:
    | 'crops' | 'varieties' | 'planting_plans' | 'locations' | 'fields' | 'beds'
    | 'area_measurements' | 'harvests' | 'crop_losses' | 'tasks' | 'other';
  removed: ProjectRestoreImpactCount;
  restored: ProjectRestoreImpactCount;
  changed: ProjectRestoreImpactCount;
}

export interface ProjectRestorePreview {
  token: string;
  impact: ProjectRestoreImpact[];
}

/**
 * Scope of a project-bound API token.
 *
 * `read` permits safe requests only; `write` additionally permits creating and
 * updating project data; `delete` also permits crop soft-delete and restore.
 * No scope can reach administrative endpoints — see docs/agent-api.md.
 */
export type ApiTokenScope = 'read' | 'write' | 'delete';

/** Lifecycle status derived server-side from expiry and revocation. */
export type ApiTokenStatus = 'active' | 'expired' | 'revoked';

/**
 * A project-bound API token as listed in the account settings.
 *
 * Deliberately without the secret: the plaintext value exists only in the
 * creation response (`ApiTokenCreated`) and is never returned again.
 */
export interface ApiToken {
  id: number;
  name: string;
  project: number;
  project_name: string;
  scope: ApiTokenScope;
  /** Superuser opt-in: crop-library writes through this token apply live (#1650). */
  library_direct_edit: boolean;
  /** Moderator or superuser opt-in: crop-library changes wait in moderation as a package (#2931). */
  library_prepare_changes: boolean;
  /** How the token changes the crop library; a moderator's #2761 direct-edit token reads `prepare`. */
  library_changes: ApiTokenLibraryChanges | null;
  /** Moderator opt-in: grants read-only access to the crop-library moderation queue (#2503). */
  library_moderation_read: boolean;
  /** Second moderator opt-in: may add suggested decisions to pending contributions (#2751). */
  library_moderation_suggest: boolean;
  token_prefix: string;
  status: ApiTokenStatus;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Creation response — the only place the plaintext token is ever available. */
export interface ApiTokenCreated extends ApiToken {
  token: string;
}

/** `prepare`: changes wait for a moderator's confirmation; `direct`: they apply live (#2931). */
export type ApiTokenLibraryChanges = 'prepare' | 'direct';

export interface ApiTokenCreatePayload {
  name: string;
  project: number;
  scope: ApiTokenScope;
  expires_at?: string | null;
  /** Accepted only for a superuser's own write or delete token. */
  library_direct_edit?: boolean;
  /** Accepted only for a moderator's or superuser's write or delete token; excludes direct edits. */
  library_prepare_changes?: boolean;
  /** Accepted only for a crop-library moderator's token (read-only moderation queue access). */
  library_moderation_read?: boolean;
  /** Accepted only together with `library_moderation_read` (#2751). */
  library_moderation_suggest?: boolean;
}

export type McpOAuthConnectionStatus = 'active' | 'revoked';

/** A project an MCP connection reaches, with the permission granted for it. */
export interface McpOAuthConnectedProject {
  id: number;
  name: string;
  scope: ApiTokenScope;
}

/** One selected project as sent to the consent decision and the connection edit. */
export interface McpOAuthProjectSelectionItem {
  project_id: number;
  scope: ApiTokenScope;
}

export interface McpOAuthConnection {
  id: number;
  client_id: string;
  client_name: string;
  client_uri: string;
  /** Projects the connection reaches right now (active projects the user is still a member of). */
  projects: McpOAuthConnectedProject[];
  auto_add_new_projects: boolean;
  /** Moderation queue read access in effect: the switch is on and the user is a moderator (#2750). */
  library_moderation_read: boolean;
  /** Suggested decisions in effect: needs `library_moderation_read` (#2751). */
  library_moderation_suggest: boolean;
  status: McpOAuthConnectionStatus;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface McpOAuthAuthorizeProject {
  id: number;
  name: string;
}

export interface McpOAuthAuthorizeContext {
  client_id: string;
  client_name: string;
  /** Host of a client ID metadata document URL (verified); empty for registered clients. */
  client_id_host: string;
  client_uri: string;
  redirect_uri: string;
  redirect_host: string;
  requested_scope: ApiTokenScope;
  allowed_scopes: ApiTokenScope[];
  resource: string;
  state: string;
  projects: McpOAuthAuthorizeProject[];
  /** Whether the signed-in user is a crop-library moderator and is offered the queue switch. */
  can_read_library_moderation: boolean;
}

export interface McpOAuthAuthorizeDecisionPayload {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  scope: string;
  state: string;
  resource: string;
  decision: 'approve' | 'deny';
  projects?: McpOAuthProjectSelectionItem[];
  auto_add_new_projects?: boolean;
  /** Accepted only from a crop-library moderator (read-only queue access, #2750). */
  library_moderation_read?: boolean;
  /** Accepted only from a moderator and together with `library_moderation_read` (#2751). */
  library_moderation_suggest?: boolean;
}

export interface McpOAuthConnectionUpdatePayload {
  projects: McpOAuthProjectSelectionItem[];
  auto_add_new_projects: boolean;
  /** Sent only by moderators; left unchanged when omitted (#2750). */
  library_moderation_read?: boolean;
  /** Sent only by moderators; needs queue access, which switching off also ends (#2751). */
  library_moderation_suggest?: boolean;
}

export interface McpOAuthAuthorizeDecisionResponse {
  redirect_url: string;
}

/**
 * Scope for the platform-scoped crop library token — see
 * docs/crop-library-api-tokens.md. Narrower than `ApiTokenScope`: no
 * `delete`, since species deletion stays UI/session-only.
 */
export type CropLibraryTokenScope = 'read' | 'write';

/**
 * A platform-scoped crop-species API token, bound to its creating superuser
 * only (never a project). Superuser-only to create — see
 * docs/crop-library-api-tokens.md.
 */
export interface CropLibraryToken {
  id: number;
  name: string;
  scope: CropLibraryTokenScope;
  token_prefix: string;
  status: ApiTokenStatus;
  created_at: string;
  expires_at: string | null;
  last_used_at: string | null;
  revoked_at: string | null;
}

/** Creation response — the only place the plaintext token is ever available. */
export interface CropLibraryTokenCreated extends CropLibraryToken {
  token: string;
}

export interface CropLibraryTokenCreatePayload {
  name: string;
  scope: CropLibraryTokenScope;
  expires_at?: string | null;
}

/**
 * One in-app notification. The backend keeps `message` in English for
 * admin/API consumers; the UI renders `notification_type` + `context` through
 * i18n instead, so the same row reads in whatever language the user picked.
 */
export type NotificationType =
  | 'crop_species_proposal_accepted'
  | 'crop_species_proposal_rejected'
  | 'crop_species_proposal_submitted'
  | 'moderator_request_submitted'
  | 'moderator_request_approved'
  | 'moderator_request_rejected'
  | 'moderator_invitation'
  | 'moderator_invitation_accepted'
  | 'moderator_invitation_declined'
  | 'moderator_role_removed'
  | 'public_crop_removed'
  | 'public_crop_change_proposal_submitted'
  | 'public_crop_change_proposal_reviewed'
  | 'public_crop_change_proposal_closed'
  | 'public_crop_trade_name_reported'
  /** One summary per moderator of queued and unseen live contributions (#2419). */
  | 'crop_library_moderation_summary'
  /** A moderator's question before the decision, or message after it, to the contributor (#2753). */
  | 'public_crop_contribution_question'
  | 'public_crop_contribution_message'
  /** The contributor replied; one unread row per contribution and moderator (#2753). */
  | 'public_crop_contribution_reply'
  | 'public_crop_contribution_internal_note'
  /** The crop library moved entries a project's crops are linked to (#2762). */
  | 'crop_library_species_changed'
  /** One per package of crop-library changes a moderator's token prepared (#2931). */
  | 'crop_library_change_package'
  /** Seven-day expiry reminder for project API tokens (#3161). */
  | 'api_token_expiring'
  /** Public community board notifications (#2930). */
  | 'community_topic_created'
  | 'community_topic_reply'
  | 'community_topic_status'
  | 'community_voted_topic_status';

export type NotificationTargetType =
  | 'crop'
  | 'public_crop'
  | 'crop_species'
  | 'public_library_moderation'
  | 'public_crop_contribution'
  | 'api_tokens'
  | 'community_topic'
  | '';

export interface AppNotification {
  id: number;
  notification_type: NotificationType;
  /** English fallback text — never rendered by the app UI. */
  message: string;
  context: Record<string, string>;
  target_type: NotificationTargetType;
  target_id: number | null;
  is_read: boolean;
  created_at: string;
}

/**
 * What the backend says about an announced deploy: the seconds left (computed
 * by the server, so the browser clock never matters) and the running version.
 * The same shape arrives by REST and as the `deploy.announcement` socket event.
 */
export interface DeployAnnouncementPayload {
  announcement: { remaining_seconds: number } | null;
  version: string;
  maintenance_locked?: boolean;
  expected_duration_seconds?: number;
  update_remaining_seconds?: number | null;
}

export interface NotificationListResponse extends PaginatedResponse<AppNotification> {
  unread_count: number;
}


export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type TaskOrigin = 'manual' | 'automatic' | 'template';

export interface Task {
  id: number;
  project: number;
  season: number | null;
  title: string;
  description: string;
  status: TaskStatus;
  due_date: string | null;
  planting_plan: number | null;
  planting_plan_name?: string | null;
  crop: number | null;
  field?: number | null;
  assigned_to: number | null;
  origin: TaskOrigin;
  calculated_due_date: string | null;
  due_date_overridden: boolean;
  source_key: string;
  occurrence_index: number;
  created_at: string;
  updated_at: string;
}


export interface TaskWritePayload {
  title: string;
  description: string;
  due_date?: string | null;
  status: TaskStatus;
  planting_plan?: number | null;
  crop?: number | null;
  field: number | null;
  assigned_to: number | null;
  season?: number;
}

export type TaskReferenceEvent = 'propagation_start' | 'sowing' | 'planting' | 'harvest_start' | 'harvest_end' | 'calendar_date';
export interface CropTaskTemplateWrite {
  crop: number;
  title: string;
  description: string;
  reference_event: TaskReferenceEvent;
  day_offset: number;
  repeat_yearly?: boolean;
  calendar_month_day?: string;
  repeat_interval_days?: number | null;
  repeat_until?: '' | 'count' | 'harvest_start' | 'harvest_end';
  repeat_count?: number | null;
}
export interface CropTaskTemplate extends CropTaskTemplateWrite {
  id: number;
  project: number;
}

export type PublicCropImportCandidateMatchType = 'species' | 'official_name' | 'ambiguous_name' | 'alias';

export interface PublicCropImportDecision {
  public_crop_id: number;
  base_version: number;
  target_id?: number;
  expected_updated_at?: string;
  link_to_library: boolean;
  mode?: 'auto' | 'new';
  pull_fields?: string[];
  pin_fields?: string[];
  push_fields?: string[];
}

export interface PublicCropSelectionImportResult {
  entries: { public_crop_id: number; crop_id: number; operation: 'created' | 'linked' | 'copied' | 'unchanged' }[];
}

export interface PublicCropBatchImportRequest {
  expected_project_id: number;
  request_id: string;
  groups: { parent_id: number; decisions: PublicCropImportDecision[] }[];
}

export type PublicCropBatchImportOutcome = { parent_id: number } & (
  PublicCropSelectionImportResult | { error_code: string }
);

export interface PublicCropBatchImportResult {
  groups: PublicCropBatchImportOutcome[];
}

/** Crop species changes: a moderator's reviewed split, merge or swap (#2762). */
export type CropSpeciesChangeType = 'split' | 'merge' | 'swap';
export type CropSpeciesChangeStatus = 'draft' | 'committed' | 'reverted' | 'cancelled';
/** `''` is an entry the moderator has not mapped yet. */
export type CropSpeciesChangeAction = 'move' | 'keep' | 'withdraw' | '';

/** One output species a withdrawn library entry points to. */
export interface CropSpeciesChangeSuccessor {
  crop_species_id: number;
  /** Species name in the request language. */
  display_name: string;
  /** The species' published general library entry, or null when it has none. */
  public_crop_id: number | null;
}

/** Where a library entry withdrawn by a committed crop species change went ("split into X and Y"). */
export interface CropSpeciesChangePointer {
  change_id: number;
  change_type: CropSpeciesChangeType;
  committed_at: string | null;
  successors: CropSpeciesChangeSuccessor[];
}

export interface CropSpeciesChangeSpecies {
  id: number;
  name: string;
  display_name: string;
  status: CropSpecies['status'];
}

export interface CropSpeciesChangeBlocker {
  code: string;
  public_crop_id?: number;
  species_id?: number;
  conflicting_public_crop_id?: number;
}

export interface CropSpeciesChange {
  id: number;
  change_type: CropSpeciesChangeType;
  status: CropSpeciesChangeStatus;
  reason: string;
  input_species: CropSpeciesChangeSpecies[];
  output_species: CropSpeciesChangeSpecies[];
  created_by: string | null;
  committed_by: string | null;
  reverted_by: string | null;
  created_at: string;
  updated_at: string;
  committed_at: string | null;
  reverted_at: string | null;
  /** Entries per mapping action; unmapped entries count under `unmapped`. */
  entry_counts: Partial<Record<'move' | 'keep' | 'withdraw' | 'unmapped', number>>;
  /** Only on a committed change's detail: why it can no longer be reverted (empty when it can). */
  revert_blockers?: CropSpeciesChangeBlocker[] | null;
}

export interface CropSpeciesChangeSourceCrop {
  crop_id: number;
  project_id: number;
  project_name: string;
  display_name: string;
  crop_species_id: number | null;
  changed_fields: PublicCropFieldChange[];
}

export interface CropSpeciesChangePreviewEntry {
  id: number;
  public_crop_id: number;
  status: 'published' | 'draft' | 'withdrawn' | 'removed';
  is_general: boolean;
  display_name: string;
  new_display_name: string;
  crop_species_id: number | null;
  action: CropSpeciesChangeAction;
  target_species_id: number | null;
  suggested_species_id: number | null;
  general_entry_after: { id: number; display_name: string } | null;
  conflicting_public_crop_id: number | null;
  imported_crop_count: number;
  imported_project_count: number;
  source_crop: CropSpeciesChangeSourceCrop | null;
  pending_proposal_count: number;
  has_parked_species_correction: boolean;
}

export interface CropSpeciesChangePreview {
  change_id: number;
  status: CropSpeciesChangeStatus;
  input_species: CropSpeciesChangeSpecies[];
  output_species: CropSpeciesChangeSpecies[];
  entries: CropSpeciesChangePreviewEntry[];
  totals: {
    entries: number;
    moved: number;
    withdrawn: number;
    kept: number;
    unmapped: number;
    drafts: number;
    imported_crops: number;
    source_crops: number;
    projects: number;
    pending_proposals: number;
  };
  blockers: CropSpeciesChangeBlocker[];
  can_commit: boolean;
}

export interface CropSpeciesChangeMapping {
  public_crop: number;
  action: CropSpeciesChangeAction;
  target_species?: number | null;
}

/** The project's review of crop library species changes (#2762). */
export type CropSpeciesReviewKind = 'moved' | 'withdrawn';
export type CropSpeciesReviewBlockedReason = 'general_crop_exists' | 'invalid_specific_properties';

export interface CropSpeciesReviewSpecies {
  id: number;
  display_name: string;
  /** The crop name the crop takes when it is renamed after this species. */
  rename_to: string;
}

export interface CropSpeciesReviewOption {
  species: CropSpeciesReviewSpecies;
  /** The crop's name with variety after a rename. */
  new_display_name: string;
  /** Renaming would collide with another crop of the project. */
  rename_conflict: boolean;
  /** The general crop a variety inherits from afterwards: the project's own or one imported from the library. */
  general_crop: { name: string; source: 'existing' | 'library' } | null;
  /** Effective values that change once the crop sits on this species. */
  changed_values: PublicCropFieldChange[];
  blocked_reason: CropSpeciesReviewBlockedReason | null;
  /**
   * For a general crop: reviewed varieties of its current species that stay
   * behind unless decided too, with the effective values they lose.
   */
  left_behind_varieties: CropSpeciesReviewLeftVariety[];
}

export interface CropSpeciesReviewLeftVariety {
  crop_id: number;
  display_name: string;
  changed_values: PublicCropFieldChange[];
}

export interface CropSpeciesReviewItem {
  crop_id: number;
  name: string;
  variety: string;
  display_name: string;
  is_variety: boolean;
  crop_species: CropSpeciesReviewSpecies | null;
  kind: CropSpeciesReviewKind;
  change_id: number | null;
  change_type: CropSpeciesChangeType | null;
  /** The linked entry; its crop species is sent back with the decision. */
  library_entry: { id: number; display_name: string; crop_species_id: number | null };
  /** The library's mapping for the crop's entry; null when the crop has to be decided by hand. */
  suggested_species_id: number | null;
  options: CropSpeciesReviewOption[];
  /** Varieties of a general crop that are not reviewed themselves; applying offers to take them along. */
  group_varieties: { crop_id: number; display_name: string }[];
}

export interface CropSpeciesReview {
  items: CropSpeciesReviewItem[];
}

export interface CropSpeciesReviewDecision {
  crop_id: number;
  action: 'apply' | 'keep';
  /** The entry's crop species as the review showed it; the server refuses a stale one. */
  expected_entry_species_id: number | null;
  species_id?: number;
  rename?: boolean;
  variety_ids?: number[];
}

export interface CropSpeciesReviewApplyPayload {
  expected_project_id: number;
  request_id: string;
  decisions: CropSpeciesReviewDecision[];
}

export interface CropSpeciesReviewResult {
  batch_id: number | null;
  applied_count: number;
  kept_count: number;
  moved_variety_count: number;
  created_general_count: number;
}
