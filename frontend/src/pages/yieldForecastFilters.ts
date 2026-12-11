import type { YieldForecastQuery, YieldGrowingAreaOptions } from '../api/types';
import { tokenizeSearchQuery } from '../search/searchText';
import type { ForecastCropIndex, ForecastVariety } from './yieldForecastGrouping';
import type { YieldCropMeta } from './yieldOverviewUtils';

/**
 * The forecast calendar's data filters (#2216). Grouping and Week/Month are
 * display settings and live elsewhere. Empty lists and nulls mean "all".
 */
export interface YieldForecastFilters {
  /** General crop IDs (a Kultur and its Sorten). */
  cropIds: number[];
  /** Plan crop IDs: a Sorte, or a Kultur's own plans without a specific variety. */
  varietyIds: number[];
  tags: string[];
  locationId: number | null;
  fieldId: number | null;
  bedId: number | null;
  /** First and last harvest day (ISO date), empty for the season's own bounds. */
  startDate: string;
  endDate: string;
}

export const DEFAULT_YIELD_FORECAST_FILTERS: YieldForecastFilters = {
  cropIds: [],
  varietyIds: [],
  tags: [],
  locationId: null,
  fieldId: null,
  bedId: null,
  startDate: '',
  endDate: '',
};

export type ForecastDateRangeError = 'order' | 'outsideSeason';

export interface ForecastSeasonBounds {
  start_date: string;
  end_date: string;
}

export interface ForecastFilterChoices {
  crops: YieldCropMeta[];
  varieties: ForecastVariety[];
  tags: string[];
}

const tagKey = (tag: string): string => tag.trim().toLocaleLowerCase();

/** Every tag of the forecast's crops, each once (case-insensitive), sorted. */
export function collectForecastTags(varieties: readonly ForecastVariety[], locale: string): string[] {
  const byKey = new Map<string, string>();
  for (const variety of varieties) {
    for (const tag of variety.tags) {
      if (!byKey.has(tagKey(tag))) byKey.set(tagKey(tag), tag);
    }
  }
  return [...byKey.values()].sort((left, right) => left.localeCompare(right, locale));
}

/** Search terms of a general crop: its own names and those of all its varieties. */
export function forecastCropTerms(cropId: number, varieties: readonly ForecastVariety[]): string[] {
  return varieties.filter(variety => variety.generalCrop.id === cropId).flatMap(variety => variety.terms);
}

/** AND across the typed words, each matching one of the option's names (docs/search.md). */
export function matchesForecastSearch(terms: readonly string[], query: string): boolean {
  return tokenizeSearchQuery(query).every(word => terms.some(term => term.includes(word)));
}

/** The varieties offered for the selected crops (all of them without a crop selection). */
export function forecastVarietyChoices(
  varieties: readonly ForecastVariety[], cropIds: readonly number[],
): ForecastVariety[] {
  return cropIds.length === 0
    ? [...varieties]
    : varieties.filter(variety => cropIds.includes(variety.generalCrop.id));
}

/**
 * Drops selections the current choices no longer offer, so no hidden filter
 * stays in effect: crops and tags of another season, varieties of a crop
 * that is no longer selected, and areas outside the offered hierarchy.
 */
export function effectiveForecastFilters(
  filters: YieldForecastFilters,
  choices: ForecastFilterChoices,
  areas: YieldGrowingAreaOptions | undefined,
): YieldForecastFilters {
  const cropIds = filters.cropIds.filter(id => choices.crops.some(crop => crop.id === id));
  const offeredVarieties = forecastVarietyChoices(choices.varieties, cropIds);
  const varietyIds = filters.varietyIds.filter(id => offeredVarieties.some(variety => variety.id === id));
  const tagKeys = new Set(choices.tags.map(tagKey));
  const tags = filters.tags.filter(tag => tagKeys.has(tagKey(tag)));
  return { ...filters, cropIds, varietyIds, tags, ...effectiveAreaSelection(filters, areas) };
}

function effectiveAreaSelection(
  filters: Pick<YieldForecastFilters, 'locationId' | 'fieldId' | 'bedId'>,
  areas: YieldGrowingAreaOptions | undefined,
): Pick<YieldForecastFilters, 'locationId' | 'fieldId' | 'bedId'> {
  if (!areas) return { locationId: filters.locationId, fieldId: filters.fieldId, bedId: filters.bedId };
  const location = areas.locations.find(option => option.id === filters.locationId);
  const field = areas.fields.find(option => option.id === filters.fieldId
    && (!location || option.location_id === location.id));
  const bed = areas.beds.find(option => option.id === filters.bedId
    && (!field || option.field_id === field.id)
    && (!location || areas.fields.some(parcel => parcel.id === option.field_id && parcel.location_id === location.id)));
  return { locationId: location?.id ?? null, fieldId: field?.id ?? null, bedId: bed?.id ?? null };
}

/** Changing the crops keeps every selected variety that still belongs to one of them. */
export function withForecastCrops(
  filters: YieldForecastFilters, cropIds: number[], varieties: readonly ForecastVariety[],
): YieldForecastFilters {
  const offered = forecastVarietyChoices(varieties, cropIds);
  return {
    ...filters,
    cropIds,
    varietyIds: filters.varietyIds.filter(id => offered.some(variety => variety.id === id)),
  };
}

export function forecastDateRangeError(
  filters: Pick<YieldForecastFilters, 'startDate' | 'endDate'>,
  season: ForecastSeasonBounds | null,
): ForecastDateRangeError | null {
  const { startDate, endDate } = filters;
  if (season && [startDate, endDate].some(day => day && (day < season.start_date || day > season.end_date))) {
    return 'outsideSeason';
  }
  return startDate && endDate && startDate > endDate ? 'order' : null;
}

/** The server-side part of the filters; an invalid date range is not sent. */
export function forecastQuery(
  filters: YieldForecastFilters, season: ForecastSeasonBounds | null,
): YieldForecastQuery {
  const validRange = forecastDateRangeError(filters, season) === null;
  return {
    locationId: filters.locationId,
    fieldId: filters.fieldId,
    bedId: filters.bedId,
    startDate: validRange && filters.startDate ? filters.startDate : null,
    endDate: validRange && filters.endDate ? filters.endDate : null,
  };
}

export function hasForecastDateRange(filters: YieldForecastFilters): boolean {
  return Boolean(filters.startDate || filters.endDate);
}

/** One per filter in effect; the date range counts once. */
export function countActiveForecastFilters(filters: YieldForecastFilters): number {
  return [
    filters.cropIds.length > 0,
    filters.varietyIds.length > 0,
    filters.tags.length > 0,
    filters.locationId !== null,
    filters.fieldId !== null,
    filters.bedId !== null,
    hasForecastDateRange(filters),
  ].filter(Boolean).length;
}

/** Clears every data filter. */
export function resetForecastFilters(): YieldForecastFilters {
  return { ...DEFAULT_YIELD_FORECAST_FILTERS };
}

/**
 * Whether a plan crop passes the crop, variety and tag filters.
 *
 * Without a crop selection, selected varieties are the only ones shown. With
 * one, a selected crop is narrowed to its selected varieties only when the
 * user picked some of them, so adding Kohlrabi next to two Salat varieties
 * shows all of Kohlrabi. A crop must carry every selected tag (AND,
 * case-insensitive), as in the crop list. Crops the index does not know
 * (older responses) match only when no crop-level filter is active.
 */
export function forecastCropMatchesFilters(
  cropId: number | null | undefined,
  byId: ForecastCropIndex,
  filters: Pick<YieldForecastFilters, 'cropIds' | 'varietyIds' | 'tags'>,
): boolean {
  const { cropIds, varietyIds } = filters;
  const unfiltered = cropIds.length === 0 && varietyIds.length === 0 && filters.tags.length === 0;
  if (cropId === null || cropId === undefined) return unfiltered;
  const crop = byId.get(cropId);
  if (!crop) return unfiltered;
  const generalId = crop.generalCrop.id;
  if (cropIds.length > 0 && !cropIds.includes(generalId)) return false;
  const narrowed = varietyIds.length > 0 && (cropIds.length === 0
    || varietyIds.some(id => byId.get(id)?.generalCrop.id === generalId));
  if (narrowed && !varietyIds.includes(cropId)) return false;
  const tags = new Set(crop.tags.map(tagKey));
  return filters.tags.every(tag => tags.has(tagKey(tag)));
}
