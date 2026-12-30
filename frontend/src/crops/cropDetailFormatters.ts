/**
 * Storage key, persisted-filter shape, and pure value formatters for the
 * crop detail view. Extracted verbatim from crops/CropDetail.tsx.
 */

import { formatLocalizedNumber, getActiveFormattingLocale } from '../utils/numberLocalization';
import { metricUnit, type Measurements } from '../utils/measurements';
import type { CultivationEnvironment, PlantHealthSelection } from '../api/types';
import { expectedYieldKind, seedRateKind } from './cropMeasurements';

export const CROP_FILTERS_STORAGE_KEY = 'cropsDetailFiltersV1';
/** Pre-"Crop" spelling, still present in a tab opened before the rename. */
export const LEGACY_CROP_FILTERS_STORAGE_KEY = 'culturesDetailFiltersV1';
export const CROP_ORIGIN_FILTER_OPTIONS = ['manual', 'file_import', 'library_import', 'unknown'] as const;
export type CropOriginFilter = '' | typeof CROP_ORIGIN_FILTER_OPTIONS[number];

export interface PersistedCropFilters {
  searchQuery: string;
  selectedFamilyFilter: string;
  /** Every selected tag must match; an empty list does not restrict tags. */
  selectedTagFilter: string[];
  selectedPlantHealthFilter: PlantHealthSelection[];
  selectedCultivationFilter: string;
  selectedNutrientFilter: string;
  /** 'open_pollinated', 'f1_hybrid', 'unknown', or '' for all. */
  selectedSeedTypeFilter: string;
  selectedSupplierFilter: string;
  selectedOriginFilter?: CropOriginFilter;
  growthDaysMin: string;
  growthDaysMax: string;
  /** Yield bounds in kg/m², in every unit system. */
  yieldMin: string;
  yieldMax: string;
  /** "Aussaat möglich im Monat": '1'-'12', or '' for any month. */
  sowingMonth: string;
  /** Narrows `sowingMonth` to one growing environment; '' for any environment. */
  sowingEnvironment: CultivationEnvironment | '';
}

/**
 * Formats a number with fallback for null/undefined values
 * Handles floating point precision issues by rounding to 2 decimal places
 */
export function formatNumber(
  value: number | null | undefined,
  t: (key: string) => string,
  locale = getActiveFormattingLocale(),
): string {
  if (value === null || value === undefined) {
    return t('noData');
  }
  
  // Round to 2 decimal places to avoid floating point precision issues
  const rounded = Math.round(value * 100) / 100;
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(rounded);
}

const THREE_DECIMALS: Intl.NumberFormatOptions = { minimumFractionDigits: 0, maximumFractionDigits: 3 };

/** A seed rate (or seeding requirement) in the units of `unit`, without its symbol. */
export function formatSeedRateNumber(
  value: number | null | undefined,
  unit: string | null | undefined,
  t: (key: string) => string,
  measurements: Measurements,
): string {
  if (value === null || value === undefined) {
    return t('noData');
  }
  const kind = unit === 'per_sqm' ? 'countPerArea' : seedRateKind(unit);
  return kind
    ? measurements.number(value, kind, THREE_DECIMALS)
    : formatLocalizedNumber(value, measurements.locale, THREE_DECIMALS);
}

/**
 * Formats a stored expected yield (kg per plant or per m²) with up to three
 * decimal places and without trailing zeros (#2837).
 */
export function formatExpectedYield(
  value: number | string | null | undefined,
  harvestMethod: unknown,
  fallback: string,
  measurements: Measurements,
): string {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return measurements.number(numeric, expectedYieldKind(harvestMethod), THREE_DECIMALS);
}

/** The unit behind an expected yield: "kg/m²", "kg per plant" or plain "kg". */
export function expectedYieldUnitLabel(
  harvestMethod: unknown,
  t: MeasurementTranslation,
  measurements: Measurements,
): string {
  const unit = measurements.unit(expectedYieldKind(harvestMethod));
  return harvestMethod === 'per_plant' ? t('detail.units.kgPerPlant', { unit }) : unit;
}

/**
 * Formats a distance given in centimetres. A metric project shows whole
 * centimetres, since no one measures more precisely than 1 cm.
 */
export function formatDistance(
  value: number | null | undefined,
  t: (key: string) => string,
  measurements: Measurements,
): string {
  if (value === null || value === undefined) {
    return t('noData');
  }
  return measurements.number(
    measurements.system === 'metric' ? Math.round(value) : value, 'smallLength', { maximumFractionDigits: 0 },
  );
}

type RangeUnit = 'celsius' | 'centimeters' | 'days';
type MeasurementTranslation = (key: string, options?: Record<string, unknown>) => string;

const RANGE_KINDS = { celsius: 'temperature', centimeters: 'smallLength', days: null } as const;

/** The inputs are the effective bounds after any variety inheritance, in the metric `unit`. */
export function formatCropDetailRange(
  lower: unknown,
  upper: unknown,
  unit: RangeUnit,
  t: MeasurementTranslation,
  measurements: Measurements,
): string {
  const kind = RANGE_KINDS[unit];
  const shown = (bound: unknown) => {
    if (typeof bound !== 'number' || !Number.isFinite(bound)) return null;
    return kind ? measurements.toDisplay(bound, kind) : bound;
  };
  const from = shown(lower);
  const to = shown(upper);
  const number = from ?? to;
  if (number === null) return '—';

  const different = from !== null && to !== null && from !== to;
  const format = (value: number) => formatLocalizedNumber(value, measurements.locale, { maximumFractionDigits: 6 });
  const unitLabel = kind ? measurements.unit(kind)
    : t('detail.ranges.dayUnit', { count: different ? 2 : number });
  const value = `${different ? `${format(from)}–${format(to)}` : format(number)} ${unitLabel}`;
  if (from === null) return t('detail.ranges.upTo', { value });
  if (to === null) return t('detail.ranges.atLeast', { value });
  return value;
}

/** The label of a seed-rate unit; the stored unit stays metric. */
export function formatSeedUnitLabel(
  unit: string | null | undefined,
  t: MeasurementTranslation,
  measurements: Measurements,
): string {
  const kind = seedRateKind(unit);
  if (measurements.system !== 'metric' && (kind === 'seedWeightPerArea' || kind === 'seedWeightPerRow')) {
    return measurements.unit(kind);
  }
  const area = measurements.unit('area');
  if (unit === 'g_per_m2') return t('detail.seedUnits.gPerSqm', { weight: measurements.unit('smallWeight'), area });
  if (unit === 'g_per_lfm') return t('detail.seedUnits.gPerRunningMeter', { weight: measurements.unit('smallWeight') });
  if (unit === 'seeds_per_m2') return t('detail.seedUnits.seedsPerSqm', { area });
  if (unit === 'seeds_per_lfm') {
    return measurements.system === 'metric' ? t('detail.seedUnits.seedsPerRunningMeter')
      : t('detail.seedUnits.seedsPerRunningFoot', { length: measurements.unit('length') });
  }
  if (unit === 'seeds_per_plant') return t('detail.seedUnits.seedsPerPlant');
  return unit ?? '';
}

/** The default harvest unit as a label; a weight reads in the units of the project. */
export function defaultHarvestUnitLabel(
  unit: string,
  t: MeasurementTranslation,
  measurements: Measurements,
): string {
  if (unit !== 'kg' && unit !== 'g') return t(`form.harvestUnits.${unit}`);
  const kind = unit === 'kg' ? 'weight' : 'smallWeight';
  const usKey = unit === 'kg' ? 'lb' : 'oz';
  return t(`form.harvestUnits.${measurements.system === 'metric' ? unit : usKey}`, { unit: measurements.unit(kind) });
}

/** The thousand kernel weight, in grams in every project. */
export const formatThousandKernelWeight = (
  value: number | null | undefined,
  t: (key: string) => string,
  locale = getActiveFormattingLocale(),
): string => `${formatNumber(value, t, locale)} ${metricUnit('smallWeight', t)}`;

export function formatPackageSizes(
  packageSizes: Array<{ size_value?: number | null; size_unit?: string | null }> | null | undefined,
  t: (key: string) => string,
  measurements: Measurements,
): string {
  if (!Array.isArray(packageSizes) || packageSizes.length === 0) {
    return t('noData');
  }

  const normalized = packageSizes
    .filter((entry) => entry && typeof entry.size_value === 'number' && Number.isFinite(entry.size_value) && entry.size_value > 0)
    .map((entry) => (entry.size_unit === 'seeds'
      ? `${formatNumber(entry.size_value ?? null, t, measurements.locale)} ${t('detail.packageUnits.seeds')}`
      : measurements.text(entry.size_value ?? 0, 'smallWeight', { maximumFractionDigits: 2 })));

  if (normalized.length === 0) {
    return t('noData');
  }

  return normalized.join(', ');
}
