import type { CropLibraryContributionOutcome } from '../api/types';

/**
 * A submission split by the contribution policy (#2419): some field groups
 * were published directly, others wait for a moderator.
 */
export function isMixedContributionOutcome(
  contribution: CropLibraryContributionOutcome | null | undefined,
): boolean {
  return Boolean(contribution && contribution.live_groups.length > 0 && contribution.pending_groups.length > 0);
}
