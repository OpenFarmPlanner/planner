import axios from 'axios';

import type { CropSpeciesPatch } from '../api/api';
import type { CropSpecies, CropSpeciesTranslation } from '../api/types';
import { parseSpeciesAliasInput } from '../crops/cropSpeciesMatching';
import { deriveEppoSourceUrl, normalizeEppoCode } from '../crops/eppoCode';
import {
  SUPPORTED_LANGUAGES,
  normalizeLanguageTag,
  type SupportedLanguage,
} from '../i18n/languages';

const normalizeTextValue = (value: string): string => value.split(/\s+/).filter(Boolean).join(' ');

export interface CropSpeciesEditDraft {
  scientificName: string;
  eppoCode: string;
  addedNames?: Record<string, string>;
  synonyms: Record<string, string>;
  isSpeciesGroup?: boolean;
}

export interface SpeciesTranslationDuplicateConflict {
  languageCode: SupportedLanguage;
  speciesName: string;
}

/** Stored translations indexed by language code (ignoring any empty stored common name). */
export function getStoredTranslationsByLanguage(
  species: CropSpecies,
): Map<string, CropSpeciesTranslation> {
  const map = new Map<string, CropSpeciesTranslation>();
  for (const translation of species.translations ?? []) {
    if (normalizeTextValue(translation.common_name)) {
      map.set(translation.language_code, translation);
    }
  }
  return map;
}

/** Missing languages that have synonyms typed while their new common name is empty. */
export function findLanguagesMissingNameForSynonyms(
  species: CropSpecies,
  draft: Pick<CropSpeciesEditDraft, 'addedNames' | 'synonyms'>,
  languageOrder: readonly SupportedLanguage[],
): SupportedLanguage[] {
  const storedByCode = getStoredTranslationsByLanguage(species);
  return languageOrder.filter((code) => {
    if (storedByCode.has(code)) return false;
    const hasName = Boolean(normalizeTextValue(draft.addedNames?.[code] ?? ''));
    const hasSynonyms = parseSpeciesAliasInput(draft.synonyms[code] ?? '').length > 0;
    return !hasName && hasSynonyms;
  });
}

/** Extract per-language duplicate species name conflicts from a 409 API response. */
export function extractSpeciesTranslationConflicts(
  error: unknown,
): SpeciesTranslationDuplicateConflict[] {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) {
    return [];
  }
  const data = error.response.data as {
    code?: unknown;
    conflicts?: Array<{
      language_code?: unknown;
      species_display_name?: unknown;
      species_name?: unknown;
    }>;
  } | undefined;
  if (data?.code !== 'duplicate_species_translation' || !Array.isArray(data.conflicts)) {
    return [];
  }
  const parsed: SpeciesTranslationDuplicateConflict[] = [];
  for (const entry of data.conflicts) {
    const languageCode = typeof entry.language_code === 'string'
      ? normalizeLanguageTag(entry.language_code)
      : null;
    const speciesName = (typeof entry.species_display_name === 'string' && entry.species_display_name.trim())
      || (typeof entry.species_name === 'string' && entry.species_name.trim())
      || '';
    if (languageCode && speciesName) {
      parsed.push({ languageCode, speciesName });
    }
  }
  return parsed;
}

/**
 * Only the fields the moderator actually changed: a PATCH that omits a field
 * keeps it as stored, so saving names or synonyms never rewrites the EPPO code
 * or Latin name and the other way round. Existing stored names and regional
 * names stay untouched; missing languages without a name are omitted so no
 * empty translations are sent.
 */
export function buildCropSpeciesPatch(
  species: CropSpecies,
  draft: CropSpeciesEditDraft,
): CropSpeciesPatch {
  const patch: CropSpeciesPatch = {};
  const translations = species.translations ?? [];
  const storedByCode = getStoredTranslationsByLanguage(species);
  const synonymsChanged = translations.some(
    (translation) => parseSpeciesAliasInput(draft.synonyms[translation.language_code] ?? '').join('\n')
      !== (translation.synonyms ?? []).join('\n'),
  );
  const addedTranslations: CropSpeciesTranslation[] = [];
  for (const { code } of SUPPORTED_LANGUAGES) {
    if (storedByCode.has(code)) continue;
    const commonName = normalizeTextValue(draft.addedNames?.[code] ?? '');
    if (!commonName) continue;
    addedTranslations.push({
      language_code: code,
      common_name: commonName,
      synonyms: parseSpeciesAliasInput(draft.synonyms[code] ?? ''),
      regional_names: {},
    });
  }
  if (synonymsChanged || addedTranslations.length > 0) {
    patch.translations = [
      ...translations.map((translation) => ({
        language_code: translation.language_code,
        common_name: translation.common_name,
        synonyms: parseSpeciesAliasInput(draft.synonyms[translation.language_code] ?? ''),
        regional_names: translation.regional_names ?? {},
      })),
      ...addedTranslations,
    ];
  }
  const scientificName = normalizeTextValue(draft.scientificName);
  if (scientificName !== normalizeTextValue(species.scientific_name ?? '')) {
    patch.scientific_name = scientificName;
  }
  const eppoCode = normalizeEppoCode(draft.eppoCode);
  if (eppoCode !== normalizeEppoCode(species.eppo_code)) {
    patch.eppo_code = eppoCode;
    patch.eppo_source_url = deriveEppoSourceUrl(eppoCode);
  }
  if (draft.isSpeciesGroup === true && !species.is_species_group) {
    patch.is_species_group = true;
  }
  return patch;
}
