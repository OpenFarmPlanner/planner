import { extractApiErrorCode } from '../api/errors';

/** The message key for a failed moderator restore of a removed or withdrawn library entry. */
export function publicCropRestoreErrorKey(error: unknown): string {
  // An entry on a species that a merge or swap retired cannot be published again (#2762).
  return extractApiErrorCode(error) === 'crop_species_retired'
    ? 'library.moderation.removed.restoreSpeciesRetired'
    : 'library.moderation.removed.restoreError';
}
