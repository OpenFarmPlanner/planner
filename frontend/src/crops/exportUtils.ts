import type { SpecificProperties } from './specificProperties';
import type { CompanionImportItem, Crop, CropGrowingMethod, CropTimingWindow } from '../api/types';
import { toTimingWindowPayload } from './timingWindows';
import { toGrowingMethodPayload } from './growingMethods';
import type { CompanionItemsByKind } from './companions';
import { formatIsoDate } from '../utils/isoDate';
import { buildProjectDownloadFilename, downloadFilenameWord } from '../utils/downloadFilename';
import { INHERIT_DISPLAY_COLOR } from './displayColor';
import { selectedSupplierName } from './supplierDataRows';
import { portableSelectedSupplier, toPortableOffers, type PortableOffer } from './supplierOffers';

type FilenameT = (key: string) => string;

/** Version 2 adds complete supplier offers and the explicit selection (#2000). */
export const CROP_EXPORT_SCHEMA_VERSION = 2;

interface ExportEnvelopeBase {
  schemaVersion: typeof CROP_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
}

export interface PortableCrop {
  name: string;
  variety: string;
  supplierName: string;
  supplier_names?: string[];
  seed_supplier?: string;
  notes?: string;
  botanical_name?: string;
  eppo_code?: string;
  crop_family?: string;
  seed_type?: Crop['seed_type'];
  nutrient_demand?: Crop['nutrient_demand'];
  cultivation_type?: Crop['cultivation_type'];
  cultivation_types?: Crop['cultivation_types'];
  tags?: string[];
  growth_duration_pre_cultivation_days?: number | null;
  growth_duration_direct_sowing_days?: number | null;
  harvest_duration_days?: number | null;
  annual_harvest_window?: string;
  first_harvest_delay_years?: number | null;
  propagation_duration_days?: number | null;
  germination_temperature_optimal_min_c?: Crop['germination_temperature_optimal_min_c'];
  germination_temperature_optimal_max_c?: Crop['germination_temperature_optimal_max_c'];
  germination_temperature_min_c?: Crop['germination_temperature_min_c'];
  germination_days_min?: Crop['germination_days_min'];
  germination_days_max?: Crop['germination_days_max'];
  germination_temperature_requirement?: Crop['germination_temperature_requirement'];
  germination_light_requirement?: Crop['germination_light_requirement'];
  stratification_days_min?: Crop['stratification_days_min'];
  stratification_days_max?: Crop['stratification_days_max'];
  stratification_temperature_min_c?: Crop['stratification_temperature_min_c'];
  stratification_temperature_max_c?: Crop['stratification_temperature_max_c'];
  germination_types?: Crop['germination_types'];
  germination_pretreatment?: Crop['germination_pretreatment'];
  specific_properties?: SpecificProperties;
  specific_property_profile?: string;
  pests_diseases?: Crop['pests_diseases'];
  plant_health?: Crop['plant_health'];
  light_requirement?: Crop['light_requirement'];
  water_requirement?: Crop['water_requirement'];
  life_cycle?: Crop['life_cycle'];
  planning_type?: Crop['planning_type'];
  standing_time_years?: Crop['standing_time_years'];
  winter_hardiness?: Crop['winter_hardiness'];

  harvest_method?: Crop['harvest_method'];
  expected_yield?: number;
  default_harvest_unit?: Crop['default_harvest_unit'];
  average_harvest_piece_weight_g?: Crop['average_harvest_piece_weight_g'];
  average_harvest_bunch_weight_g?: Crop['average_harvest_bunch_weight_g'];
  distance_within_row_cm?: number;
  row_spacing_cm?: number;
  sowing_depth_cm?: number | null;
  sowing_depth_max_cm?: number | null;
  display_color?: string;
  seed_rate_value?: number | null;
  seed_rate_unit?: Crop['seed_rate_unit'];
  seed_rate_direct_value?: number | null;
  seed_rate_direct_unit?: Crop['seed_rate_direct_unit'];
  sowing_calculation_safety_percent_direct?: number | null;
  seed_rate_pre_cultivation_value?: number | null;
  seed_rate_pre_cultivation_unit?: Crop['seed_rate_pre_cultivation_unit'];
  sowing_calculation_safety_percent_pre_cultivation?: number | null;
  sowing_calculation_safety_percent?: number;
  thousand_kernel_weight_g?: number;
  package_size_g?: number;
  seeding_requirement?: number;
  seeding_requirement_type?: Crop['seeding_requirement_type'];
  /** The crop's own windows; a Sorte leaves out the kinds it inherits. */
  timing_windows?: CropTimingWindow[];
  /** The crop's own growing methods, without ids; the import matches them by name (#2912). */
  growing_methods?: CropGrowingMethod[];
  /** Only on a Kultur (no variety); see docs/crop-companions.md. */
  good_companions?: CompanionImportItem[];
  bad_companions?: CompanionImportItem[];
}

/** A crop of a version 2 file: every offer and the selection, an explicit null for none. */
export interface PortableCropWithOffers extends Omit<PortableCrop, 'supplier_names'> {
  selected_supplier_name: string | null;
  supplier_offers: PortableOffer[];
}

export interface SingleCropExport extends ExportEnvelopeBase {
  type: 'crop';
  crop: PortableCropWithOffers;
}

export interface AllCropsExport extends ExportEnvelopeBase {
  type: 'crops';
  crops: PortableCropWithOffers[];
}

/** ASCII slug of a user-provided name part; `fallback` stands in for an empty one. */
export const slugifyFilenamePart = (value: string, fallback = ''): string => {
  const normalized = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  return normalized || fallback;
};

/**
 * The primary cultivation type first, so an importer that reads one value gets
 * it. Empty means "inherited" and is left out: the API rejects an empty list.
 */
const primaryFirst = (
  types: Crop['cultivation_types'],
  primary: Crop['cultivation_type'],
): Crop['cultivation_types'] => {
  if (!types?.length) return undefined;
  if (!primary || !types.includes(primary)) return types;
  return [primary, ...types.filter((type) => type !== primary)];
};

export const toPortableCrop = (crop: Crop, companions?: CompanionItemsByKind): PortableCrop => {
  const supplierNames = [...new Set(crop.supplier_data?.flatMap(offer => {
    const name = offer.supplier?.name || offer.supplier_name;
    return name ? [name] : [];
  }))];
  const portableCrop: PortableCrop = {
    name: crop.name,
    variety: crop.variety ?? '',
    supplierName: selectedSupplierName(crop),
    supplier_names: supplierNames.length ? supplierNames : undefined,
    seed_supplier: crop.seed_supplier || undefined,
    notes: crop.notes,
    botanical_name: crop.botanical_name || undefined,
    eppo_code: crop.eppo_code || undefined,
    crop_family: crop.crop_family ?? undefined,
    seed_type: crop.seed_type,
    nutrient_demand: crop.nutrient_demand,
    cultivation_type: crop.cultivation_type,
    cultivation_types: primaryFirst(crop.cultivation_types, crop.cultivation_type),
    tags: crop.tags?.length ? crop.tags : undefined,
    growth_duration_pre_cultivation_days: crop.growth_duration_pre_cultivation_days,
    growth_duration_direct_sowing_days: crop.growth_duration_direct_sowing_days,
    harvest_duration_days: crop.harvest_duration_days,
    annual_harvest_window: crop.annual_harvest_window,
    first_harvest_delay_years: crop.first_harvest_delay_years,
    propagation_duration_days: crop.propagation_duration_days,
    germination_temperature_optimal_min_c: crop.germination_temperature_optimal_min_c ?? undefined,
    germination_temperature_optimal_max_c: crop.germination_temperature_optimal_max_c ?? undefined,
    germination_temperature_min_c: crop.germination_temperature_min_c ?? undefined,
    germination_days_min: crop.germination_days_min ?? undefined,
    germination_days_max: crop.germination_days_max ?? undefined,
    germination_temperature_requirement: crop.germination_temperature_requirement ?? '',
    germination_light_requirement: crop.germination_light_requirement ?? '',
    stratification_days_min: crop.stratification_days_min ?? undefined,
    stratification_days_max: crop.stratification_days_max ?? undefined,
    stratification_temperature_min_c: crop.stratification_temperature_min_c ?? undefined,
    stratification_temperature_max_c: crop.stratification_temperature_max_c ?? undefined,
    germination_types: crop.germination_types ?? [],
    germination_pretreatment: crop.germination_pretreatment ?? '',
    specific_properties: { ...(crop.specific_properties ?? {}) },
    specific_property_profile: crop.specific_property_profile ?? '',
    pests_diseases: crop.pests_diseases ?? '',
    plant_health: crop.plant_health === undefined ? undefined : crop.plant_health,
    light_requirement: crop.light_requirement ?? '',
    water_requirement: crop.water_requirement ?? '',
    life_cycle: crop.life_cycle ?? '',
    planning_type: crop.planning_type ?? '',
    standing_time_years: crop.standing_time_years ?? null,
    winter_hardiness: crop.winter_hardiness ?? '',
    harvest_method: crop.harvest_method,
    expected_yield: crop.expected_yield,
    default_harvest_unit: crop.default_harvest_unit,
    average_harvest_piece_weight_g: crop.average_harvest_piece_weight_g ?? null,
    average_harvest_bunch_weight_g: crop.average_harvest_bunch_weight_g ?? null,
    distance_within_row_cm: crop.distance_within_row_cm,
    row_spacing_cm: crop.row_spacing_cm,
    sowing_depth_cm: crop.sowing_depth_cm,
    sowing_depth_max_cm: crop.sowing_depth_max_cm,
    display_color: crop.variety?.trim() && crop.display_color_override !== undefined
      ? crop.display_color_override ?? INHERIT_DISPLAY_COLOR
      : crop.display_color,
    seed_rate_value: crop.seed_rate_value,
    seed_rate_unit: crop.seed_rate_unit,
    seed_rate_direct_value: crop.seed_rate_direct_value,
    seed_rate_direct_unit: crop.seed_rate_direct_unit,
    sowing_calculation_safety_percent_direct: crop.sowing_calculation_safety_percent_direct,
    seed_rate_pre_cultivation_value: crop.seed_rate_pre_cultivation_value,
    seed_rate_pre_cultivation_unit: crop.seed_rate_pre_cultivation_unit,
    sowing_calculation_safety_percent_pre_cultivation: crop.sowing_calculation_safety_percent_pre_cultivation,
    sowing_calculation_safety_percent: crop.sowing_calculation_safety_percent,
    thousand_kernel_weight_g: crop.thousand_kernel_weight_g,
    package_size_g: crop.package_size_g,
    seeding_requirement: crop.seeding_requirement,
    seeding_requirement_type: crop.seeding_requirement_type,
    timing_windows: crop.timing_windows?.length ? crop.timing_windows.map(toTimingWindowPayload) : undefined,
    growing_methods: crop.growing_methods?.length
      ? crop.growing_methods.map((method) => toGrowingMethodPayload(method, false)) : undefined,
    good_companions: companions?.good.length ? companions.good : undefined,
    bad_companions: companions?.bad.length ? companions.bad : undefined,
  };

  return Object.fromEntries(Object.entries(portableCrop).filter(([, value]) => value !== undefined)) as PortableCrop;
};

/** The offers carry the supplier names, so the names-only association list is left out. */
export const toPortableCropWithOffers = (
  crop: Crop, companions?: CompanionItemsByKind,
): PortableCropWithOffers => {
  const portable: Partial<PortableCrop> = toPortableCrop(crop, companions);
  delete portable.supplier_names;
  return {
    ...portable as Omit<PortableCrop, 'supplier_names'>,
    selected_supplier_name: portableSelectedSupplier(crop),
    supplier_offers: toPortableOffers(crop),
  };
};

export const buildSingleCropExport = (
  crop: Crop,
  date = new Date(),
  companionsByCrop?: ReadonlyMap<number, CompanionItemsByKind>,
): SingleCropExport => ({
  schemaVersion: CROP_EXPORT_SCHEMA_VERSION,
  exportedAt: formatIsoDate(date),
  type: 'crop',
  crop: toPortableCropWithOffers(crop, crop.id === undefined ? undefined : companionsByCrop?.get(crop.id)),
});

export const buildAllCropsExport = (
  crops: Crop[],
  date = new Date(),
  companionsByCrop?: ReadonlyMap<number, CompanionItemsByKind>,
): AllCropsExport => ({
  schemaVersion: CROP_EXPORT_SCHEMA_VERSION,
  exportedAt: formatIsoDate(date),
  type: 'crops',
  crops: crops.map((crop) => toPortableCropWithOffers(
    crop, crop.id === undefined ? undefined : companionsByCrop?.get(crop.id),
  )),
});

export const downloadJsonFile = (data: object, filename: string): void => {
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  URL.revokeObjectURL(url);
};

export const buildSingleCropFilename = (
  crop: Crop,
  t: FilenameT,
  projectName: string | undefined,
  date = new Date(),
): string => {
  const unknown = downloadFilenameWord(t, 'unknown');
  const name = slugifyFilenamePart(crop.name ?? '', unknown);
  const variety = slugifyFilenamePart(crop.variety ?? '', unknown);
  return buildProjectDownloadFilename(t, t('common:downloadFilenames.crop'), 'json', {
    projectName, parts: [name, variety], date,
  });
};

export const buildAllCropsFilename = (
  t: FilenameT,
  projectName: string | undefined,
  date = new Date(),
  extension = 'json',
): string => buildProjectDownloadFilename(t, t('common:downloadFilenames.cropExport'), extension, { projectName, date });
