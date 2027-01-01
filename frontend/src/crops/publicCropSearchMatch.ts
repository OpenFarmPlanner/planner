import type { PublicCrop } from '../api/types';
import { buildSearchText, normalizeSearchText, textContainsTerm, tokenizeSearchQuery } from '../search/searchText';
import { normalizeCropGroupSearchQuery } from './cropGroupSearch';
import { getCropSpeciesLabel, type CropHierarchyItem } from './cropHierarchy';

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
  const normalizedTexts = searchableTexts.map((value) => buildSearchText(value));
  return terms.every((term) => normalizedTexts.some((text) => text.includes(term)));
}

/**
 * The other species name each crop row of the library tree matched through,
 * keyed by row ID (`docs/search.md` §Synonyms): set when a term occurs neither
 * in the crop name nor in a variety name below it, but in a species name.
 */
export function getPublicCropSynonymHints(
  items: readonly CropHierarchyItem<PublicCrop>[],
  query: string,
): Map<string, string> {
  const terms = tokenizeSearchQuery(query);
  const hints = new Map<string, string>();
  if (terms.length === 0) {
    return hints;
  }
  const groups = new Map<string, CropHierarchyItem<PublicCrop>[]>();
  items.forEach((item) => {
    const group = groups.get(item.speciesKey);
    if (group) group.push(item);
    else groups.set(item.speciesKey, [item]);
  });
  groups.forEach((group) => {
    const visibleNames = group.map((item) => item.label);
    const unexplained = terms.filter((term) => !visibleNames.some((name) => textContainsTerm(name, term)));
    if (unexplained.length === 0) {
      return;
    }
    const speciesNames = group.flatMap((item) => item.crop?.crop_species_search_names ?? []);
    const synonym = unexplained
      .map((term) => speciesNames.find((name) => textContainsTerm(name, term)))
      .find(Boolean);
    if (synonym) {
      group.filter((item) => item.kind === 'species').forEach((item) => hints.set(item.id, synonym));
    }
  });
  return hints;
}
