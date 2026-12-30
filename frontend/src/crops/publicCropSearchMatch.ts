import type { PublicCrop } from '../api/types';
import { normalizeSearchText, tokenizeSearchQuery } from '../search/searchText';
import { normalizeCropGroupSearchQuery } from './cropGroupSearch';
import { getCropSpeciesLabel } from './cropHierarchy';

export interface PublicCropSearchMatchOptions {
  /** Resolves a botanical family key (e.g. `Apiaceae`) to its localized label. */
  getPlantFamilyName?: (family: string | null | undefined) => string;
}

/**
 * The needle used by the public crop-library search, trimmed and lower-cased.
 * An empty result means "no search term" — every entry matches.
 */
export function normalizePublicCropSearchQuery(query: string): string {
  return normalizeCropGroupSearchQuery(query);
}

function publicCropMatchesEppoCode(
  crop: PublicCrop,
  foldedQuery: string,
): boolean {
  const foldedEppo = normalizeSearchText(crop.eppo_code ?? '');
  if (!foldedQuery || !foldedEppo) {
    return false;
  }
  return foldedEppo.includes(foldedQuery)
    || foldedQuery.split(/\s+/).some((token) => Boolean(token) && foldedEppo === token);
}

/**
 * A public crop-library row matches when its species names, synonyms, variety,
 * plant family (botanical or localized), or EPPO code satisfy the search query.
 */
export function publicCropMatchesSearchQuery(
  crop: PublicCrop,
  normalizedQuery: string,
  options?: PublicCropSearchMatchOptions,
): boolean {
  if (!normalizedQuery) {
    return true;
  }
  const foldedQuery = normalizeSearchText(normalizedQuery);
  if (publicCropMatchesEppoCode(crop, foldedQuery)) {
    return true;
  }
  const searchableTexts = [
    getCropSpeciesLabel(crop),
    crop.name,
    crop.variety,
    crop.crop_species_name,
    crop.crop_species_canonical_name,
    crop.crop_species_scientific_name,
    crop.display_name,
    ...Object.values(crop.crop_species_translations ?? {}),
    ...(crop.crop_species_search_names ?? []),
    crop.crop_family,
    crop.crop_family_display_name,
    options?.getPlantFamilyName?.(crop.crop_family),
  ].filter((value): value is string => Boolean(value));

  const terms = tokenizeSearchQuery(normalizedQuery);
  if (terms.length === 0) {
    return searchableTexts.some((value) => value.toLowerCase().includes(normalizedQuery));
  }
  const normalizedTexts = searchableTexts.map((value) => normalizeSearchText(value));
  return terms.every((term) => normalizedTexts.some((text) => text.includes(term)));
}
