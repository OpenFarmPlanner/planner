import type { CropSpeciesPatch } from '../api/api';
import type { CropSpecies } from '../api/types';
import { parseSpeciesAliasInput } from '../crops/cropSpeciesMatching';
import { deriveEppoSourceUrl, normalizeEppoCode } from '../crops/eppoCode';

const normalizeScientificName = (value: string): string => value.split(/\s+/).filter(Boolean).join(' ');

/**
 * Only the fields the moderator actually changed: a PATCH that omits a field
 * keeps it as stored, so saving synonyms never rewrites the EPPO code and the
 * other way round. Every stored language is sent when any synonym changed,
 * because the API upserts translations and would otherwise keep a language's
 * old synonyms.
 */
export function buildCropSpeciesPatch(
  species: CropSpecies,
  draft: { scientificName: string; eppoCode: string; synonyms: Record<string, string> },
): CropSpeciesPatch {
  const patch: CropSpeciesPatch = {};
  const translations = species.translations ?? [];
  const synonymsChanged = translations.some(
    (translation) => parseSpeciesAliasInput(draft.synonyms[translation.language_code] ?? '').join('\n')
      !== (translation.synonyms ?? []).join('\n'),
  );
  if (synonymsChanged) {
    patch.translations = translations.map((translation) => ({
      language_code: translation.language_code,
      common_name: translation.common_name,
      synonyms: parseSpeciesAliasInput(draft.synonyms[translation.language_code] ?? ''),
      regional_names: translation.regional_names ?? {},
    }));
  }
  const scientificName = normalizeScientificName(draft.scientificName);
  if (scientificName !== normalizeScientificName(species.scientific_name ?? '')) {
    patch.scientific_name = scientificName;
  }
  const eppoCode = normalizeEppoCode(draft.eppoCode);
  if (eppoCode !== normalizeEppoCode(species.eppo_code)) {
    patch.eppo_code = eppoCode;
    patch.eppo_source_url = deriveEppoSourceUrl(eppoCode);
  }
  return patch;
}
