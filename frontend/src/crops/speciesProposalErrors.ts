import axios from 'axios';
import { extractApiErrorCode } from '../api/errors';

type Translator = (key: string, options?: Record<string, unknown>) => string;

/**
 * The message for a proposal that repeats the name of a merged or replaced
 * crop species (#2762): the backend names the species to choose instead.
 * `null` for any other failure, which the caller explains as before.
 */
export function retiredSpeciesNameMessage(error: unknown, t: Translator): string | null {
  if (extractApiErrorCode(error) !== 'crop_species_name_retired' || !axios.isAxiosError(error)) return null;
  const successor: unknown = error.response?.data?.successor;
  const species = successor && typeof successor === 'object' && 'display_name' in successor
    && typeof successor.display_name === 'string' ? successor.display_name : '';
  return species ? t('library.speciesPicker.nameRetired', { species }) : null;
}
