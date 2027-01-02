import type {
  Crop,
  CropSupplierData,
  CropSupplierDataInput,
  SeedRateByCultivation,
  SupplierSeedPackage,
} from '../api/types';
import { normalizeCropTags } from './cropTags';
import { normalizePlantHealthSelections } from './plantHealth';
import { toTimingWindowPayload } from './timingWindows';
import { isEmptySupplierDataRow } from './supplierDataRows';
import { normalizeLightRequirements } from './siteHealth';
import type { Measurements } from '../utils/measurements';
import { keepStoredMeasurements } from './cropMeasurements';

type SupplierDataDraft = CropSupplierData | CropSupplierDataInput;

const textFields = [
  'name',
  'variety',
  'botanical_name',
  'crop_family',
  'notes',
  'germination_temperature_requirement',
  'germination_light_requirement',
  'germination_pretreatment',
  'pests_diseases',
  'annual_harvest_window',
] as const satisfies readonly (keyof Crop)[];

const enumFields = [
  'seed_type',
  'water_requirement',
  'life_cycle',
  'planning_type',
  'winter_hardiness',
  'nutrient_demand',
  'harvest_method',
  'default_harvest_unit',
  'seeding_requirement_type',
  'seed_rate_unit',
  'seed_rate_direct_unit',
  'seed_rate_pre_cultivation_unit',
] as const satisfies readonly (keyof Crop)[];

const numberFields = [
  'crop_species',
  'source_public_crop',
  'growth_duration_days',
  'growth_duration_pre_cultivation_days',
  'growth_duration_direct_sowing_days',
  'harvest_duration_days',
  'first_harvest_delay_years',
  'propagation_duration_days',
  'germination_temperature_optimal_min_c',
  'germination_temperature_optimal_max_c',
  'germination_temperature_min_c',
  'germination_days_min',
  'germination_days_max',
  'stratification_days_min',
  'stratification_days_max',
  'stratification_temperature_min_c',
  'stratification_temperature_max_c',


  'rotation_break_years',
  'standing_time_years',
  'estimated_canopy_diameter_m',
  'expected_yield',
  'average_harvest_piece_weight_g',
  'average_harvest_bunch_weight_g',
  'distance_within_row_cm',
  'row_spacing_cm',
  'sowing_depth_cm',
  'sowing_depth_max_cm',
  'sowing_calculation_safety_percent',
  'sowing_calculation_safety_percent_direct',
  'sowing_calculation_safety_percent_pre_cultivation',
  'thousand_kernel_weight_g',
  'seeding_requirement',
  'seed_rate_value',
  'seed_rate_direct_value',
  'seed_rate_pre_cultivation_value',
] as const satisfies readonly (keyof Crop)[];

const normalizeText = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const normalizeEnum = (value: unknown): string | null => normalizeText(value);

const normalizeColor = (value: unknown): string | null => normalizeText(value)?.toLowerCase() ?? null;

const normalizeNumber = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value === 'string') {
    const parsed = Number(value.trim().replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
};

const normalizeCultivationTypes = (crop: Partial<Crop>): string[] => {
  const values = crop.cultivation_types?.length
    ? crop.cultivation_types
    : crop.cultivation_type
      ? [crop.cultivation_type]
      : [];

  return Array.from(
    new Set(values.map((value) => normalizeEnum(value)).filter((value): value is string => value !== null)),
  ).sort();
};

const normalizeSeedRateByCultivation = (value: SeedRateByCultivation | null | undefined): Record<string, { value: number | null; unit: string | null }> | null => {
  if (!value) {
    return null;
  }

  const entries: Array<[string, { value: number | null; unit: string | null }]> = Object.entries(value)
    .map(([key, entry]) => [
      key,
      {
        value: normalizeNumber(entry?.value),
        unit: normalizeEnum(entry?.unit),
      },
    ]);
  const normalized = Object.fromEntries(
    entries
      .filter(([, entry]) => entry.value !== null || entry.unit !== null)
      .sort(([left], [right]) => left.localeCompare(right)),
  );

  return Object.keys(normalized).length > 0 ? normalized : null;
};

const normalizePackage = (seedPackage: SupplierSeedPackage) => ({
  size_value: normalizeNumber(seedPackage.size_value),
  size_unit: normalizeEnum(seedPackage.size_unit),
  price: normalizeNumber(seedPackage.price),
});

const normalizeSupplierRow = (row: SupplierDataDraft): Record<string, unknown> => {
  const supplierId = normalizeNumber(row.supplier_id ?? (row as CropSupplierData).supplier?.id);
  const supplierNameInput = normalizeText(row.supplier_name_input);
  const supplierName = normalizeText(row.supplier_name ?? (row as CropSupplierData).supplier?.name);
  const packagingSizes = (row.packaging_sizes ?? [])
    .map(normalizePackage)
    .filter((seedPackage) => seedPackage.size_value !== null || seedPackage.size_unit !== null)
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));

  return {
    supplier_id: supplierId,
    supplier_name_input: supplierNameInput,
    supplier_name: supplierId === null ? supplierName : null,
    supplier_url: normalizeText(row.supplier_url),
    supplier_product_name: normalizeText(row.supplier_product_name),
    supplier_product_url: normalizeText(row.supplier_product_url),
    seed_status: row.seed_status ?? 'unknown',
    seed_exemption_status: row.seed_exemption_status ?? 'unknown',
    packaging_sizes: packagingSizes,
    package_currency: normalizeEnum(row.package_currency),
    germination_rate: normalizeNumber(row.germination_rate),
    price: normalizeNumber(row.price),
    notes: normalizeText(row.notes),
    source_url: normalizeText(row.source_url),
  };
};

const normalizeSupplierRows = (rows: SupplierDataDraft[] | undefined): Record<string, unknown>[] => (
  (rows ?? [])
    .filter((row) => !isEmptySupplierDataRow(row))
    .map(normalizeSupplierRow)
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
);

export function hasSupplierRowChanges(
  initialRows: SupplierDataDraft[],
  currentRows: SupplierDataDraft[],
): boolean {
  return JSON.stringify(normalizeSupplierRows(initialRows)) !== JSON.stringify(normalizeSupplierRows(currentRows));
}

export function normalizeCropFormData(crop: Partial<Crop>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};

  textFields.forEach((field) => {
    normalized[field] = normalizeText(crop[field]);
  });
  enumFields.forEach((field) => {
    normalized[field] = normalizeEnum(crop[field]);
  });
  numberFields.forEach((field) => {
    normalized[field] = normalizeNumber(crop[field]);
  });

  normalized.cultivation_types = normalizeCultivationTypes(crop);
  normalized.display_color = normalizeColor(crop.variety?.trim() && crop.display_color_override !== undefined
    ? crop.display_color_override
    : crop.display_color);
  normalized.seed_rate_by_cultivation = normalizeSeedRateByCultivation(crop.seed_rate_by_cultivation);
  normalized.supplier_data = normalizeSupplierRows(crop.supplier_data);
  normalized.specific_properties = Object.fromEntries(Object.entries(crop.specific_properties ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  normalized.germination_types = [...(crop.germination_types ?? [])].sort();
  normalized.light_requirement = normalizeLightRequirements(crop.light_requirement);
  normalized.tags = normalizeCropTags(crop.tags ?? []);
  normalized.plant_health = crop.plant_health == null ? null
    : { entries: normalizePlantHealthSelections(crop.plant_health.entries) };
  normalized.library_pinned_fields = [...(crop.library_pinned_fields ?? [])].sort();
  normalized.timing_windows = (crop.timing_windows ?? []).map(toTimingWindowPayload);

  return normalized;
}

export function hasEffectiveCropFormChanges(
  initialData: Partial<Crop>,
  currentData: Partial<Crop>,
  measurements: Measurements,
): boolean {
  const comparedData = keepStoredMeasurements(currentData, initialData, measurements);
  return JSON.stringify(normalizeCropFormData(initialData)) !== JSON.stringify(normalizeCropFormData(comparedData));
}
