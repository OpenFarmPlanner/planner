import { extractApiErrorCode } from '../api/errors';
import type { SharedScientificNameReview } from '../api/types';

/** Moderation-page deep link that opens the species editor in a new tab, keeping the open dialog. */
export const getSpeciesEditorPath = (speciesId: number): string => (
  `/app/public-library-moderation?speciesId=${speciesId}`
);

/** The 409 `shared_scientific_name` payload (a real duplicate signal), or null for any other error. */
export const getSharedScientificNameConflict = (error: unknown): SharedScientificNameReview | null => {
  if (extractApiErrorCode(error) !== 'shared_scientific_name') return null;
  const data = (error as { response?: { data?: Partial<SharedScientificNameReview> } }).response?.data;
  return {
    species: data?.species ?? [],
    species_total: data?.species_total ?? data?.species?.length ?? 0,
    species_group: data?.species_group ?? null,
    duplicate_signals: data?.duplicate_signals ?? [],
  };
};
