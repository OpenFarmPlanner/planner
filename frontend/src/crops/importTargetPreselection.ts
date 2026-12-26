import { formatCropDisplayName } from './cropDisplay';
import type { Crop } from '../api/api';
import type { PublicCropImportCandidateMatchType, PublicCropSyncFieldChange } from '../api/types';

/** An existing culture offered as the target of a library import. */
export type CropLinkCandidate = Pick<Crop, 'id' | 'name' | 'crop_display_name' | 'variety' | 'source_public_crop'> & {
  species_match?: boolean;
  match_type?: PublicCropImportCandidateMatchType;
};

export type BatchImportReviewReason = 'synonym' | 'ambiguousName' | 'multipleMatches';

export const BATCH_IMPORT_REVIEW_REASON_KEYS: Record<BatchImportReviewReason, string> = {
  synonym: 'library.batchImport.reviewReason.synonym',
  ambiguousName: 'library.batchImport.reviewReason.ambiguousName',
  multipleMatches: 'library.batchImport.reviewReason.multipleMatches',
};

export function isOfficialNameCanonicalization(
  candidate: CropLinkCandidate | undefined,
  change: Pick<PublicCropSyncFieldChange, 'field' | 'pinnable' | 'pin_blocked_reason'>,
): boolean {
  return Boolean(
    candidate?.match_type === 'official_name'
    && change.field === 'name'
    && !change.pinnable
    && change.pin_blocked_reason === 'identity',
  );
}

/** The project crops a review question names: the one match, or all of them. */
export function batchImportReviewReasonValues(candidates: readonly CropLinkCandidate[]): { name: string; names: string } {
  const names = candidates.map(formatCropDisplayName);
  return { name: names[0] ?? '', names: names.join(', ') };
}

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
