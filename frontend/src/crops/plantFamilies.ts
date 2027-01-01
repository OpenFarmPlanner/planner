import { useEffect, useMemo, useState } from 'react';

import { plantFamilyAPI } from '../api/api';
import type { PlantFamily } from '../api/types';
import { useTranslation } from '../i18n';
import { normalizeLanguageTag } from '../i18n/languages';
import { buildSearchText, tokenizeSearchQuery } from '../search/searchText';

/**
 * Fallback set of common horticultural families used when mocked/older API
 * payloads omit `is_common`. Mirrors `COMMON_FAMILIES` in the backend.
 */
const FALLBACK_COMMON_PLANT_FAMILY_KEYS: ReadonlySet<string> = new Set([
  'Aizoaceae',
  'Amaranthaceae',
  'Amaryllidaceae',
  'Apiaceae',
  'Asparagaceae',
  'Asteraceae',
  'Boraginaceae',
  'Brassicaceae',
  'Caprifoliaceae',
  'Chenopodiaceae',
  'Convolvulaceae',
  'Cucurbitaceae',
  'Ericaceae',
  'Fabaceae',
  'Grossulariaceae',
  'Lamiaceae',
  'Malvaceae',
  'Montiaceae',
  'Poaceae',
  'Polygonaceae',
  'Portulacaceae',
  'Rosaceae',
  'Solanaceae',
  'Tropaeolaceae',
  'Vitaceae',
]);

/**
 * The global vascular plant-family catalogue (`/plant-families/`). Loaded once
 * per page load and shared across every form, filter and detail view; a failed
 * request is forgotten so the next caller retries.
 */
let plantFamiliesRequest: Promise<PlantFamily[]> | null = null;

export function loadPlantFamilies(): Promise<PlantFamily[]> {
  if (!plantFamiliesRequest) {
    plantFamiliesRequest = Promise.resolve()
      .then(() => plantFamilyAPI.list())
      .then((response) => response.data)
      .catch((error: unknown) => {
        plantFamiliesRequest = null;
        throw error;
      });
  }
  return plantFamiliesRequest;
}

/**
 * Whether `value` has the shape of a botanical family key ("Brassicaceae").
 * Lets stored UI state from before the plant-family list (free text such as
 * "Kreuzblütler" in a persisted filter) be dropped instead of matching nothing.
 */
export function isBotanicalFamilyKey(value: string | null | undefined): boolean {
  return /^[A-Z][a-z]+aceae$/.test(value ?? '');
}

/** Test hook: forget the cached list. */
export function resetPlantFamiliesCache(): void {
  plantFamiliesRequest = null;
}

/** Whether `family` belongs to the initial familiar/common horticultural choices. */
export function isCommonPlantFamily(family: PlantFamily): boolean {
  return family.is_common ?? FALLBACK_COMMON_PLANT_FAMILY_KEYS.has(family.botanical_name);
}

/**
 * The family's attested label in `language`, falling back directly to the
 * scientific `botanical_name` without English or cross-locale fallback clutter.
 */
export function getPlantFamilyName(family: PlantFamily, language: string | null | undefined): string {
  const languageCode = normalizeLanguageTag(language);
  if (languageCode) {
    const localized = family.translations?.[languageCode]?.trim();
    if (localized) {
      return localized;
    }
    return family.botanical_name;
  }
  return family.display_name?.trim() || family.botanical_name;
}

export interface PlantFamilyCatalog {
  /** Every family: common horticultural families first, then all others, sorted by localized name. */
  families: PlantFamily[];
  loaded: boolean;
  /** True when the catalog includes both common and non-common vascular families. */
  hasMixedCommonGroups: boolean;
  isCommon: (botanicalName: string | null | undefined) => boolean;
  getFamily: (botanicalName: string | null | undefined) => PlantFamily | undefined;
  /** Localized name for a botanical-name key; the key itself when no translation exists, '' when unset. */
  getName: (botanicalName: string | null | undefined) => string;
  /** The family's default rotation break, or null when unknown. */
  getDefaultBreakYears: (botanicalName: string | null | undefined) => number | null;
  /** Filter and rank options for a search query in the active UI language. */
  filter: (options: readonly PlantFamily[], inputValue: string) => PlantFamily[];
}

export function buildPlantFamilyCatalog(
  families: PlantFamily[],
  language: string | null | undefined,
  loaded = true,
): PlantFamilyCatalog {
  const byKey = new Map(families.map((family) => [family.botanical_name, family]));
  const getName = (botanicalName: string | null | undefined): string => {
    if (!botanicalName) return '';
    const family = byKey.get(botanicalName);
    return family ? getPlantFamilyName(family, language) : botanicalName;
  };
  const compareNames = (left: PlantFamily, right: PlantFamily): number => (
    getPlantFamilyName(left, language).localeCompare(getPlantFamilyName(right, language), language ?? undefined)
  );
  const common = families.filter(isCommonPlantFamily).sort(compareNames);
  const other = families.filter((family) => !isCommonPlantFamily(family)).sort(compareNames);
  const sorted = [...common, ...other];
  const isCommon = (botanicalName: string | null | undefined): boolean => {
    if (!botanicalName) return false;
    const family = byKey.get(botanicalName);
    return family ? isCommonPlantFamily(family) : FALLBACK_COMMON_PLANT_FAMILY_KEYS.has(botanicalName);
  };
  const catalogRef = { getName };
  return {
    families: sorted,
    loaded,
    hasMixedCommonGroups: common.length > 0 && other.length > 0,
    isCommon,
    getFamily: (botanicalName) => (botanicalName ? byKey.get(botanicalName) : undefined),
    getName,
    getDefaultBreakYears: (botanicalName) => (
      botanicalName ? byKey.get(botanicalName)?.default_rotation_break_years ?? null : null
    ),
    filter: (options, inputValue) => filterPlantFamilyOptions(options, inputValue, catalogRef, language),
  };
}

/**
 * Filter and rank plant families by normalized search terms against the active
 * locale label, the scientific botanical name, and any attested vernacular
 * translations. Preserves common-first catalog order when `inputValue` is empty.
 */
export function filterPlantFamilyOptions(
  options: readonly PlantFamily[],
  inputValue: string,
  catalog: Pick<PlantFamilyCatalog, 'getName'>,
  language: string | null | undefined,
): PlantFamily[] {
  const terms = tokenizeSearchQuery(inputValue);
  if (terms.length === 0) {
    return [...options];
  }

  const scored: Array<{ family: PlantFamily; tier: number; commonRank: number; label: string }> = [];
  for (const family of options) {
    const activeLabel = catalog.getName(family.botanical_name);
    const normalizedActive = buildSearchText(activeLabel);
    const normalizedBotanical = buildSearchText(family.botanical_name);
    const otherTranslations = Object.values(family.translations ?? {})
      .map((name) => buildSearchText(name))
      .filter(Boolean);

    const primaryTexts = [normalizedActive, normalizedBotanical];
    const allTexts = [...primaryTexts, ...otherTranslations];
    const matchesAll = terms.every((term) => allTexts.some((text) => text.includes(term)));
    if (!matchesAll) {
      continue;
    }

    const matchesPrimary = terms.every((term) => primaryTexts.some((text) => text.includes(term)));
    const startsPrimary = terms.every((term) => primaryTexts.some((text) => text.split('\n').some((line) => line.startsWith(term))));
    const tier = startsPrimary ? 0 : matchesPrimary ? 1 : 2;
    scored.push({
      family,
      tier,
      commonRank: isCommonPlantFamily(family) ? 0 : 1,
      label: activeLabel,
    });
  }

  scored.sort((left, right) => (
    left.tier - right.tier
    || left.commonRank - right.commonRank
    || left.label.localeCompare(right.label, language ?? undefined)
  ));
  return scored.map((entry) => entry.family);
}

/** The plant-family list in the current UI language; empty until it has loaded. */
export function usePlantFamilies(): PlantFamilyCatalog {
  const { i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const [families, setFamilies] = useState<PlantFamily[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadPlantFamilies()
      .then((result) => {
        if (cancelled) return;
        setFamilies(Array.isArray(result) ? result : []);
        setLoaded(true);
      })
      .catch((error: unknown) => {
        console.error('Error loading plant families:', error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return useMemo(() => buildPlantFamilyCatalog(families, language, loaded), [families, language, loaded]);
}

/** Filter options for the given family keys: botanical-name value, localized label, sorted by label. */
export function buildPlantFamilyFilterOptions(
  familyKeys: readonly string[],
  catalog: Pick<PlantFamilyCatalog, 'getName'>,
  language: string | null | undefined,
): Array<{ value: string; label: string }> {
  return familyKeys
    .map((family) => ({ value: family, label: catalog.getName(family) }))
    .sort((left, right) => left.label.localeCompare(right.label, language ?? undefined));
}

/**
 * The rotation break a crop rotation check uses: the crop's own (effective)
 * `rotation_break_years`, otherwise its family's default, otherwise null.
 * Counts calendar years without the family on the same bed in between, so a
 * family grown last in year Y may return from year Y + break + 1. Mirrors
 * `resolve_effective_rotation_break_years` in the backend.
 */
export function resolveEffectiveRotationBreakYears(
  ownBreakYears: number | null | undefined,
  familyKey: string | null | undefined,
  catalog: Pick<PlantFamilyCatalog, 'getDefaultBreakYears'>,
): number | null {
  if (ownBreakYears !== null && ownBreakYears !== undefined) {
    return ownBreakYears;
  }
  return catalog.getDefaultBreakYears(familyKey);
}
