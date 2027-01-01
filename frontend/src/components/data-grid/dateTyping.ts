/**
 * Segment-wise typing into a date editor (#3376): a complete day, month or year
 * hands the selection on, as if the date were typed into three fields.
 */
import { getDateNotation, type DatePart } from '../../utils/dateFormat';
import { getWrittenDateOrder } from './dateEditCellUtils';

export interface DateTextSelection {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface TypedDate extends DateTextSelection {
  /** A complete segment handed the selection on: a separator typed right now is already done. */
  movedOn: boolean;
}

const SEPARATOR = /[./-]/;
const SEPARATORS = /[./-]/g;

export const isDateSeparator = (character: string | null): boolean => (
  character?.length === 1 && SEPARATOR.test(character)
);

/** How many separators stand before `position`, i.e. which segment it is in. */
export const getDateSegmentIndex = (text: string, position: number): number => (
  text.slice(0, position).match(SEPARATORS)?.length ?? 0
);

/**
 * The one character an input event put in place of the selection, read from the
 * text and caret it left behind: on-screen keyboards report no usable key.
 */
export const findTypedCharacter = (
  previous: string, next: string, caret: number | null,
): { character: string; replaced: DateTextSelection } | null => {
  if (!caret) return null;
  const selectionStart = caret - 1;
  const selectionEnd = previous.length - (next.length - caret);
  const isOneCharacter = selectionEnd >= selectionStart
    && next.slice(0, selectionStart) === previous.slice(0, selectionStart)
    && next.slice(caret) === previous.slice(selectionEnd);
  return isOneCharacter
    ? { character: next[selectionStart], replaced: { text: previous, selectionStart, selectionEnd } }
    : null;
};

interface Segment {
  value: string;
  start: number;
  end: number;
}

const splitSegments = (text: string): Segment[] => {
  let start = 0;
  return text.split(SEPARATOR).map((value) => {
    const segment = { value, start, end: start + value.length };
    start = segment.end + 1;
    return segment;
  });
};

const replaceSegment = (text: string, { start, end }: Segment, value: string): string => (
  text.slice(0, start) + value + text.slice(end)
);

const caretAt = (text: string, position: number, movedOn = false): TypedDate => (
  { text, selectionStart: position, selectionEnd: position, movedOn }
);

/** Selects the segment after `index`, writing its separator if the text ends before it. */
const selectNextSegment = (text: string, index: number, language?: string): TypedDate => {
  const next = splitSegments(text)[index + 1];
  if (next) return { text, selectionStart: next.start, selectionEnd: next.end, movedOn: false };
  const extended = text + (SEPARATOR.exec(text)?.[0] ?? getDateNotation(language).separator);
  return caretAt(extended, extended.length);
};

const typeSeparator = (current: DateTextSelection, language?: string): TypedDate | null => {
  const { text, selectionStart, selectionEnd } = current;
  // A selection across segments is replaced like any other text.
  if (SEPARATOR.test(text.slice(selectionStart, selectionEnd))) return null;
  const segments = splitSegments(text);
  const index = getDateSegmentIndex(text, selectionStart);
  const segment = segments[index];
  // Nothing to leave behind: an empty segment, or the last one.
  if (!segment.value || index >= 2) return { ...current, movedOn: false };
  const isLoneDigit = /^[1-9]$/.test(segment.value);
  return selectNextSegment(
    isLoneDigit ? replaceSegment(text, segment, `0${segment.value}`) : text, index, language,
  );
};

/** Whether the part has all its digits, or no further digit could be valid. */
const isComplete = (part: DatePart, value: string): boolean => {
  if (part === 'year') return value.length === 4;
  return value.length === 2 || Number(value) > (part === 'day' ? 3 : 1);
};

const typeDigit = (typed: TypedDate, language?: string): TypedDate => {
  const { text, selectionStart: caret } = typed;
  const segments = splitSegments(text);
  const index = getDateSegmentIndex(text, caret);
  const segment = segments[index];
  const part = getWrittenDateOrder(segments.map((item) => item.value), language)[index];
  // Digits put in front of others are a correction, not typing through the date.
  if (!part || caret !== segment.end || !/^\d+$/.test(segment.value)) return typed;

  const length = part === 'year' ? 4 : 2;
  if (segment.value.length > length) {
    // The separator behind a full segment was deleted: the digit starts the next one.
    if (segment.value.length > length + 1 || index !== segments.length - 1 || index >= 2) return typed;
    const extended = selectNextSegment(text.slice(0, -1), index, language).text + text.slice(-1);
    return typeDigit(caretAt(extended, extended.length), language);
  }
  if (!isComplete(part, segment.value)) return typed;

  const value = segment.value.padStart(length, '0');
  const completed = replaceSegment(text, segment, value);
  if (index >= 2) return caretAt(completed, segment.start + value.length);
  return { ...selectNextSegment(completed, index, language), movedOn: true };
};

/**
 * The text and selection after `character` is typed into the selection of a date
 * editor. `movedOn` says that the editor itself has just selected this segment.
 */
export const typeDateCharacter = (
  current: DateTextSelection, character: string, language?: string, movedOn = false,
): TypedDate => {
  const { text, selectionStart, selectionEnd } = current;
  const inserted = caretAt(
    text.slice(0, selectionStart) + character + text.slice(selectionEnd),
    selectionStart + character.length,
  );
  if (SEPARATOR.test(character)) {
    if (movedOn) return { ...current, movedOn: false };
    return typeSeparator(current, language) ?? inserted;
  }
  return /^\d$/.test(character) ? typeDigit(inserted, language) : inserted;
};
