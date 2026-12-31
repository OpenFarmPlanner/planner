import { compareTexts, findExcerptStart, MAX_COMPARED_LENGTH, type TextRange } from '../utils/textComparison';
import type { TextChangeKind } from '../components/text/textChangeMarks';
import { readVisibleText } from './noteChangeMarkup';

export interface NoteSideChanges {
  kind: TextChangeKind;
  ranges: TextRange[];
  anchor: number | null;
  /** Where a shortened text starts, from more to less text before the change. */
  excerptStarts: number[];
}

export interface NoteComparison {
  library: NoteSideChanges | null;
  own: NoteSideChanges | null;
  /** Says that the values differ where no words are marked. */
  hint: 'same-words' | 'too-large' | null;
}

function sideChanges(
  text: string, kind: TextChangeKind, ranges: TextRange[], change: number | undefined,
): NoteSideChanges | null {
  if (change === undefined) return null;
  const wordBefore = findExcerptStart(text, change, 0);
  // The last step drops even that word where this side has something to show from the change on.
  const excerptStarts = [findExcerptStart(text, change), wordBefore, ranges.length > 0 ? change : wordBefore];
  return { kind, ranges, anchor: change, excerptStarts };
}

/**
 * Compares the two notes of a library sync as they are read, not their
 * Markdown. Words only the newer side has are "added", the others "removed";
 * the own text is the newer one unless `libraryIsNewer`. `null` where there is
 * nothing to compare: one side is empty or the texts are unrelated.
 */
export function compareNotes(
  libraryValue: unknown, ownValue: unknown, libraryIsNewer: boolean,
): NoteComparison | null {
  if (typeof libraryValue !== 'string' || typeof ownValue !== 'string') return null;
  const library = libraryValue.trim();
  const own = ownValue.trim();
  if (!library || !own || library === own) return null;
  const none = { library: null, own: null };
  if (Math.max(library.length, own.length) > MAX_COMPARED_LENGTH) return { ...none, hint: 'too-large' };

  const libraryText = readVisibleText(library);
  const ownText = readVisibleText(own);
  if (!libraryText.trim() || !ownText.trim()) return null;
  const [beforeText, afterText] = libraryIsNewer ? [ownText, libraryText] : [libraryText, ownText];
  const result = compareTexts(beforeText, afterText);
  if (result.status === 'unrelated') return null;
  if (result.status === 'same-words') return { ...none, hint: 'same-words' };

  const before = sideChanges(beforeText, 'removed', result.removed, result.firstChange?.before);
  const after = sideChanges(afterText, 'added', result.added, result.firstChange?.after);
  return {
    library: libraryIsNewer ? after : before,
    own: libraryIsNewer ? before : after,
    hint: result.status === 'too-large' ? 'too-large' : null,
  };
}
