import { extractApiErrorCode } from '../api/errors';

/** The message key for a failed moderator restore of a removed or withdrawn library entry. */
export function publicCropRestoreErrorKey(error: unknown): string {
  const code = extractApiErrorCode(error);
  // An entry on a rejected species cannot be published again until the species is no longer rejected (#3399).
  if (code === 'crop_species_rejected') {
    return 'library.moderation.removed.restoreSpeciesRejected';
  }
  // An entry on a species that a merge or swap retired cannot be published again (#2762).
  if (code === 'crop_species_retired') {
    return 'library.moderation.removed.restoreSpeciesRetired';
  }
  return 'library.moderation.removed.restoreError';
}
