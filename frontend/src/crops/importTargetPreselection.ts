import type { Crop } from '../api/api';
import type { PublicCropImportCandidateMatchType } from '../api/types';

/** An existing culture offered as the target of a library import. */
export type CropLinkCandidate = Pick<Crop, 'id' | 'name' | 'crop_display_name' | 'variety' | 'source_public_crop'> & {
  species_match?: boolean;
  match_type?: PublicCropImportCandidateMatchType;
};

/**
 * The existing culture to preselect for a library import (#2308): the only
 * selectable candidate, or the only stable species match among name-only
 * suggestions. Any tie, including one with an already linked culture, stays
 * unselected; the preselection is a default that still needs confirmation.
 */
export function preselectedImportTarget(candidates: readonly CropLinkCandidate[]): number | undefined {
  const stable = candidates.filter(candidate => candidate.species_match);
  if (stable.length > 1) return undefined;
  const [decisive] = stable.length ? stable : candidates.length === 1 ? candidates : [];
  return decisive && !decisive.source_public_crop ? decisive.id : undefined;
}
