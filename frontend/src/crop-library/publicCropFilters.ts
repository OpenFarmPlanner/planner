import type { PlantHealthSelection, PlantHealthSelections, PublicCrop } from '../api/types';
import { matchesSeedTypeFilter } from '../crops/seedType';
import { findSpeciesCrop } from '../crops/cropHierarchy';
import { matchesPlantHealthFilter, normalizePlantHealthSelections } from '../crops/plantHealth';
import type { Measurements } from '../utils/measurements';
import { matchesYieldBounds } from '../crops/cropMeasurements';
import { GROWTH_DURATION_FIELDS, publicCropGrowthDurationTypes } from '../crops/growthDurations';
import { isEmptyPublicValue } from './components/publicCropLibrary/formatters';

export interface PublicCropFilterState {
  cropFamily: string;
  cultivationType: string;
  nutrientDemand: string;
  variety: string;
  seedType: string;
  growthDaysMin: string;
  growthDaysMax: string;
  yieldMin: string;
  yieldMax: string;
  plantHealth: PlantHealthSelection[];
}

export const EMPTY_PUBLIC_CROP_FILTERS: PublicCropFilterState = {
  cropFamily: '',
  cultivationType: '',
  nutrientDemand: '',
  variety: '',
  seedType: '',
  growthDaysMin: '',
  growthDaysMax: '',
  yieldMin: '',
  yieldMax: '',
  plantHealth: [],
};

export function countActivePublicCropFilters(filters: PublicCropFilterState): number {
  return Object.values(filters).filter(value => Array.isArray(value) ? value.length > 0 : Boolean(value)).length;
}

export interface PublicCropFilterOptions {
  cropFamilyOptions: string[];
  varietyOptions: string[];
  nutrientOptions: string[];
  plantHealthOptions: PlantHealthSelection[];
  plantHealthValues: ReadonlyMap<number, PlantHealthSelections | null>;
  /** The species entry of each variety, whose values it inherits where it has none. */
  generalEntries: ReadonlyMap<number, PublicCrop>;
}

export function getPublicCropFilterOptions(crops: readonly PublicCrop[]): PublicCropFilterOptions {
  const speciesEntries = crops.filter(crop => !(crop.variety || '').trim());
  const generalEntries = new Map(crops.flatMap<[number, PublicCrop]>(crop => {
    const general = findSpeciesCrop(crop, speciesEntries);
    return general ? [[crop.id, general]] : [];
  }));
  const plantHealthValues = new Map(crops.map(crop => [crop.id,
    crop.plant_health ?? generalEntries.get(crop.id)?.plant_health ?? null,
  ]));
  return {
    plantHealthValues,
    generalEntries,
    plantHealthOptions: normalizePlantHealthSelections([...plantHealthValues.values()]
      .flatMap(value => value?.entries ?? []).filter(entry => entry.catalogue_identity)),
    cropFamilyOptions: Array.from(new Set(crops.map((entry) => entry.crop_family?.trim()).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
    varietyOptions: Array.from(new Set(crops.map((entry) => entry.variety?.trim()).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b)),
    nutrientOptions: Array.from(new Set(crops.map((entry) => entry.nutrient_demand || '').filter(Boolean))).sort((a, b) => a.localeCompare(b)),
  };
}

/** Whether a single public crop entry matches the given attribute filters (text search is handled separately by each caller). */
export function matchesPublicCropFilters(crop: PublicCrop, filters: PublicCropFilterState,
  measurements: Measurements, plantHealthValues?: ReadonlyMap<number, PlantHealthSelections | null>,
  generalEntries?: PublicCropFilterOptions['generalEntries']): boolean {
  const general = generalEntries?.get(crop.id);
  // The value the details show: the entry's own, else the inherited one.
  const shown = <K extends keyof PublicCrop>(field: K): PublicCrop[K] | undefined => (
    general && isEmptyPublicValue(crop[field]) ? general[field] : crop[field]
  );
  const parsedGrowthDaysMin = filters.growthDaysMin ? Number(filters.growthDaysMin) : null;
  const parsedGrowthDaysMax = filters.growthDaysMax ? Number(filters.growthDaysMax) : null;

  const familyMatches = !filters.cropFamily || (crop.crop_family || '') === filters.cropFamily;
  const varietyMatches = !filters.variety || (crop.variety || '') === filters.variety;
  const nutrientMatches = !filters.nutrientDemand || (shown('nutrient_demand') || '') === filters.nutrientDemand;

  const listedTypes = shown('cultivation_types');
  const singleType = shown('cultivation_type');
  const cultivationValues = listedTypes && listedTypes.length > 0
    ? listedTypes
    : (singleType ? [singleType] : []);
  const cultivationMatches = (
    !filters.cultivationType
    || (filters.cultivationType === 'both'
      ? cultivationValues.includes('direct_sowing') && cultivationValues.includes('pre_cultivation')
      : cultivationValues.includes(filters.cultivationType as 'direct_sowing' | 'pre_cultivation'))
  );

  // Any duration the entry shows; with one cultivation type chosen, that type's.
  // Without named types, its own durations, else the inherited one of the details.
  const ownDurationTypes = (['pre_cultivation', 'direct_sowing'] as const)
    .filter((type) => typeof crop[GROWTH_DURATION_FIELDS[type]] === 'number');
  const durationTypes = cultivationValues.length > 0 ? cultivationValues
    : ownDurationTypes.length > 0 ? ownDurationTypes : publicCropGrowthDurationTypes(crop, general);
  const growthValues = durationTypes
    .filter((type) => ['', 'both', type].includes(filters.cultivationType))
    .map((type) => shown(GROWTH_DURATION_FIELDS[type]));
  const growthMatches = (parsedGrowthDaysMin === null && parsedGrowthDaysMax === null)
    || growthValues.some((days) => typeof days === 'number'
      && days >= (parsedGrowthDaysMin ?? days) && days <= (parsedGrowthDaysMax ?? days));

  const yieldMatches = matchesYieldBounds(
    shown('expected_yield'), shown('harvest_method'), filters, measurements,
  );

  const seedTypeMatches = matchesSeedTypeFilter(crop, filters.seedType);

  const healthMatches = matchesPlantHealthFilter(plantHealthValues?.get(crop.id) ?? crop.plant_health, filters.plantHealth ?? []);
  return familyMatches && varietyMatches && seedTypeMatches && nutrientMatches && cultivationMatches && growthMatches && yieldMatches && healthMatches;
}
