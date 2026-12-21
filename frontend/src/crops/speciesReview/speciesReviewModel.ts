import type {
  CropSpeciesReviewDecision,
  CropSpeciesReviewItem,
  CropSpeciesReviewOption,
} from '../../api/types';

/** Query parameter that opens the crop species review on the crops page (#2762). */
export const SPECIES_REVIEW_PARAM = 'speciesReview';

/** The decision field's value: undecided (`''`), one of the offered species, another species, or keep. */
export type SpeciesReviewChoiceValue = '' | `species:${number}` | 'other' | 'keep';

export interface SpeciesReviewRowState {
  choice: SpeciesReviewChoiceValue;
  rename: boolean;
  /** Varieties of a general crop that move along with it. */
  varietyIds: number[];
  /** The species picked under "choose another crop species", with what it would change. */
  otherOption: CropSpeciesReviewOption | null;
}

export type SpeciesReviewState = Record<number, SpeciesReviewRowState>;

export function initialRowState(item: CropSpeciesReviewItem): SpeciesReviewRowState {
  return {
    choice: '',
    rename: true,
    varietyIds: item.group_varieties.map((variety) => variety.crop_id),
    otherOption: null,
  };
}

export function initialReviewState(items: CropSpeciesReviewItem[]): SpeciesReviewState {
  return Object.fromEntries(items.map((item) => [item.crop_id, initialRowState(item)]));
}

/** The option a row currently applies, or null when it keeps, waits or has no species yet. */
export function selectedOption(
  item: CropSpeciesReviewItem,
  row: SpeciesReviewRowState,
): CropSpeciesReviewOption | null {
  if (row.choice === 'other') return row.otherOption;
  if (!row.choice.startsWith('species:')) return null;
  const speciesId = Number(row.choice.slice('species:'.length));
  return item.options.find((option) => option.species.id === speciesId) ?? null;
}

/** "Apply all suggestions": every row with an unblocked suggestion takes it. */
export function applyAllSuggestions(
  items: CropSpeciesReviewItem[],
  state: SpeciesReviewState,
): SpeciesReviewState {
  const next = { ...state };
  for (const item of items) {
    const suggested = item.options.find((option) => option.species.id === item.suggested_species_id);
    if (!suggested || suggested.blocked_reason) continue;
    next[item.crop_id] = { ...next[item.crop_id], choice: `species:${suggested.species.id}` };
  }
  return next;
}

export type SpeciesReviewRowError = 'chooseSpecies' | 'blocked' | 'groupUndecided';

/**
 * Why a decided row cannot be applied as it stands, or null. A general crop
 * cannot move while a reviewed variety it would leave behind is still
 * undecided; keeping it or choosing a species for it counts as a decision.
 */
export function rowError(
  item: CropSpeciesReviewItem,
  row: SpeciesReviewRowState,
  state: SpeciesReviewState,
): SpeciesReviewRowError | null {
  if (row.choice === '' || row.choice === 'keep') return null;
  const option = selectedOption(item, row);
  if (!option) return 'chooseSpecies';
  if (option.blocked_reason) return 'blocked';
  const waiting = option.left_behind_varieties.some((variety) => (state[variety.crop_id]?.choice ?? '') === '');
  return waiting ? 'groupUndecided' : null;
}

/** The request decisions for every decided row; undecided rows stay in the review. */
export function buildDecisions(
  items: CropSpeciesReviewItem[],
  state: SpeciesReviewState,
): CropSpeciesReviewDecision[] {
  return items.flatMap((item): CropSpeciesReviewDecision[] => {
    const row = state[item.crop_id];
    if (!row || row.choice === '') return [];
    const expected_entry_species_id = item.library_entry.crop_species_id;
    if (row.choice === 'keep') return [{ crop_id: item.crop_id, action: 'keep', expected_entry_species_id }];
    const option = selectedOption(item, row);
    if (!option) return [];
    return [{
      crop_id: item.crop_id,
      action: 'apply',
      expected_entry_species_id,
      species_id: option.species.id,
      rename: row.rename && !option.rename_conflict,
      variety_ids: item.is_variety ? [] : row.varietyIds,
    }];
  });
}
