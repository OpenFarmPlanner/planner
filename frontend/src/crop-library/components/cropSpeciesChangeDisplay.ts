import type {
  CropSpeciesChangeAction,
  CropSpeciesChangeMapping,
  CropSpeciesChangeSpecies,
} from '../../api/types';

export const SPECIES_CHANGES_PREFIX = 'library.moderation.speciesChanges';

/** One crop species as the moderator reads it: its localized name. */
export function speciesChangeSpeciesLabel(species: CropSpeciesChangeSpecies): string {
  return species.display_name || species.name;
}

export function formatSpeciesChangeSpeciesList(species: CropSpeciesChangeSpecies[]): string {
  return species.map(speciesChangeSpeciesLabel).join(', ');
}

/** "Lettuce → Head lettuce, Romaine": the species a change reads from and writes to. */
export function formatSpeciesChangeSummary(change: {
  input_species: CropSpeciesChangeSpecies[];
  output_species: CropSpeciesChangeSpecies[];
}): string {
  return `${formatSpeciesChangeSpeciesList(change.input_species)} → ${formatSpeciesChangeSpeciesList(change.output_species)}`;
}

/**
 * A mapping row as one select value: `move:<species id>` for each output, or
 * the plain action. The empty string is an entry that is not mapped yet.
 */
export type SpeciesChangeChoice = '' | 'keep' | 'withdraw' | `move:${number}`;

export function encodeSpeciesChangeChoice(
  action: CropSpeciesChangeAction,
  targetSpeciesId: number | null,
): SpeciesChangeChoice {
  if (action === 'move') {
    return targetSpeciesId === null ? '' : `move:${targetSpeciesId}`;
  }
  return action;
}

export function decodeSpeciesChangeChoice(
  publicCropId: number,
  choice: SpeciesChangeChoice,
): CropSpeciesChangeMapping {
  if (choice.startsWith('move:')) {
    return { public_crop: publicCropId, action: 'move', target_species: Number(choice.slice('move:'.length)) };
  }
  return { public_crop: publicCropId, action: choice as CropSpeciesChangeAction, target_species: null };
}
