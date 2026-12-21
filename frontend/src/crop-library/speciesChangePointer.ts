import type { TFunction } from 'i18next';
import type { CropSpeciesChangePointer } from '../api/types';
import { getActiveFormattingLocale } from '../utils/numberLocalization';

/**
 * The sentence naming where a library entry withdrawn by a crop species change
 * went, e.g. "The entry was split into Kopfsalat and Römersalat." (#2762).
 */
export function formatSpeciesChangePointer(
  pointer: CropSpeciesChangePointer,
  t: TFunction<'crops'>,
): string {
  const species = new Intl.ListFormat(getActiveFormattingLocale(), { type: 'conjunction' })
    .format(pointer.successors.map((successor) => successor.display_name));
  return t(`library.replacedBy.${pointer.change_type}`, { species });
}
