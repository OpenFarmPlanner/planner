/**
 * Word-by-word comparison of two free texts, such as two versions of a note.
 * Whitespace is never a difference; punctuation marks are words of their own.
 */

export interface TextRange {
  start: number;
  end: number;
}

export type TextComparisonStatus =
  /** Nothing to compare with, or too little in common (another language, a new text). */
  | 'unrelated'
  | 'same-words'
  | 'changed'
  /** Different, but too much to mark within the work limit. */
  | 'too-large';

export interface TextComparison {
  status: TextComparisonStatus;
  /** Words only `before` has, as character ranges in `before`. */
  removed: TextRange[];
  /** Words only `after` has, as character ranges in `after`. */
  added: TextRange[];
  /** Where the first difference starts in each text. */
  firstChange: { before: number; after: number } | null;
}

/** The server accepts notes up to this length (`MAX_RICH_NOTES_LENGTH`). */
export const MAX_COMPARED_LENGTH = 50_000;
/** Bounds time and memory of the comparison between the common start and end. */
export const MAX_WORD_EDITS = 2000;
const MIN_SHARED_WORD_SHARE = 0.5;
const MIN_SHARED_EDGE_WORDS = 5;
const EXCERPT_CONTEXT_LENGTH = 20;

const TOKEN_PATTERN = /[\p{L}\p{M}\p{N}]+(?:['’\-.,:][\p{L}\p{M}\p{N}]+)*|[^\s\p{L}\p{M}\p{N}]/gu;
const WORD_PATTERN = /[\p{L}\p{N}]/u;
const SENTENCE_END_PATTERN = /[.!?…]$/u;

interface Token extends TextRange {
  value: string;
}

const tokenize = (text: string): Token[] => Array.from(text.matchAll(TOKEN_PATTERN), (match) => ({
  value: match[0].normalize('NFC'),
  start: match.index,
  end: match.index + match[0].length,
}));

/**
 * Whether two token lists are versions of one text rather than two different
 * texts: they start or end alike, or share at least half of the shorter one.
 */
function areRelated(before: Token[], after: Token[], edgeLength: number): boolean {
  const words = (tokens: Token[]) => tokens
    .filter((token) => WORD_PATTERN.test(token.value))
    .map((token) => token.value.toLocaleLowerCase());
  const beforeWords = words(before);
  const afterWords = words(after);
  if (edgeLength >= MIN_SHARED_EDGE_WORDS) return true;
  const remaining = new Map<string, number>();
  afterWords.forEach((word) => remaining.set(word, (remaining.get(word) ?? 0) + 1));
  let shared = 0;
  for (const word of beforeWords) {
    const count = remaining.get(word) ?? 0;
    if (count > 0) {
      shared += 1;
      remaining.set(word, count - 1);
    }
  }
  return shared >= Math.min(beforeWords.length, afterWords.length) * MIN_SHARED_WORD_SHARE;
}

/**
 * Myers' shortest edit script: flags the tokens of each side that are not part
 * of the longest common subsequence, or `null` beyond `MAX_WORD_EDITS`.
 */
function diffTokens(before: string[], after: string[]): { removed: boolean[]; added: boolean[] } | null {
  const removed = new Array<boolean>(before.length).fill(false);
  const added = new Array<boolean>(after.length).fill(false);
  if (before.length === 0 || after.length === 0) {
    return { removed: removed.fill(true), added: added.fill(true) };
  }
  const max = Math.min(before.length + after.length, MAX_WORD_EDITS);
  const furthest = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  for (let edits = 0; edits <= max; edits += 1) {
    trace.push(furthest.slice(max - edits, max + edits + 1));
    for (let diagonal = -edits; diagonal <= edits; diagonal += 2) {
      const insert = diagonal === -edits
        || (diagonal !== edits && furthest[max + diagonal - 1] < furthest[max + diagonal + 1]);
      let x = insert ? furthest[max + diagonal + 1] : furthest[max + diagonal - 1] + 1;
      let y = x - diagonal;
      while (x < before.length && y < after.length && before[x] === after[y]) {
        x += 1;
        y += 1;
      }
      furthest[max + diagonal] = x;
      if (x < before.length || y < after.length) continue;
      for (let step = edits; step > 0; step -= 1) {
        const row = trace[step];
        const k = x - y;
        const fromInsert = k === -step || (k !== step && row[step + k - 1] < row[step + k + 1]);
        const previousK = fromInsert ? k + 1 : k - 1;
        x = row[step + previousK];
        y = x - previousK;
        if (fromInsert) added[y] = true;
        else removed[x] = true;
      }
      return { removed, added };
    }
  }
  return null;
}

/**
 * A run of changed words between repeated words can sit in several places.
 * Prefer the one that reads as a sentence, e.g. "New one." over ". New one".
 */
function alignRuns(values: string[], changed: boolean[]): void {
  let index = 0;
  while (index < values.length) {
    if (!changed[index]) {
      index += 1;
      continue;
    }
    let end = index;
    while (end < values.length && changed[end]) end += 1;
    const length = end - index;
    let first = index;
    while (first > 0 && !changed[first - 1] && values[first - 1] === values[first + length - 1]) first -= 1;
    let last = index;
    while (last + length < values.length && !changed[last + length] && values[last] === values[last + length]) last += 1;
    const score = (start: number) => (SENTENCE_END_PATTERN.test(values[start + length - 1]) ? 2 : 0)
      + (start === 0 || SENTENCE_END_PATTERN.test(values[start - 1]) ? 1 : 0);
    let best = last;
    for (let start = last - 1; start >= first; start -= 1) {
      if (score(start) > score(best)) best = start;
    }
    changed.fill(false, index, end);
    changed.fill(true, best, best + length);
    index = Math.max(end, best + length);
  }
}

function toRanges(tokens: Token[], changed: boolean[]): TextRange[] {
  const ranges: TextRange[] = [];
  tokens.forEach((token, index) => {
    if (!changed[index]) return;
    if (changed[index - 1]) ranges[ranges.length - 1].end = token.end;
    else ranges.push({ start: token.start, end: token.end });
  });
  return ranges;
}

const offsetOfToken = (tokens: Token[], index: number): number => (
  index < tokens.length ? tokens[index].start : tokens[tokens.length - 1]?.end ?? 0
);

const unmarked = (
  status: TextComparisonStatus,
  firstChange: TextComparison['firstChange'] = null,
): TextComparison => ({ status, removed: [], added: [], firstChange });

/**
 * Compares `before` with `after`. A missing `before` is never compared: there
 * is nothing a new text could differ from. An empty `after` removes every word.
 */
export function compareTexts(before: string, after: string): TextComparison {
  if (!before.trim()) return unmarked('unrelated');
  if (before.length > MAX_COMPARED_LENGTH || after.length > MAX_COMPARED_LENGTH) return unmarked('too-large');
  const beforeTokens = tokenize(before);
  const afterTokens = tokenize(after);
  const shorter = Math.min(beforeTokens.length, afterTokens.length);
  let head = 0;
  while (head < shorter && beforeTokens[head].value === afterTokens[head].value) head += 1;
  let tail = 0;
  while (
    tail < shorter - head
    && beforeTokens[beforeTokens.length - 1 - tail].value === afterTokens[afterTokens.length - 1 - tail].value
  ) tail += 1;
  if (head === beforeTokens.length && head === afterTokens.length) return unmarked('same-words');

  const edgeWords = [...beforeTokens.slice(0, head), ...beforeTokens.slice(beforeTokens.length - tail)]
    .filter((token) => WORD_PATTERN.test(token.value)).length;
  if (afterTokens.length > 0 && !areRelated(beforeTokens, afterTokens, edgeWords)) return unmarked('unrelated');

  const diff = diffTokens(
    beforeTokens.slice(head, beforeTokens.length - tail).map((token) => token.value),
    afterTokens.slice(head, afterTokens.length - tail).map((token) => token.value),
  );
  if (!diff) {
    return unmarked('too-large', {
      before: offsetOfToken(beforeTokens, head),
      after: offsetOfToken(afterTokens, head),
    });
  }
  const changedFlags = (tokens: Token[], middle: boolean[]): boolean[] => {
    const flags = new Array<boolean>(tokens.length).fill(false);
    middle.forEach((changed, index) => { flags[head + index] = changed; });
    alignRuns(tokens.map((token) => token.value), flags);
    return flags;
  };
  const removedFlags = changedFlags(beforeTokens, diff.removed);
  const addedFlags = changedFlags(afterTokens, diff.added);
  // The words before the first change are the same on both sides.
  const starts = [removedFlags.indexOf(true), addedFlags.indexOf(true)].filter((index) => index >= 0);
  const first = Math.min(...starts);
  return {
    status: 'changed',
    removed: toRanges(beforeTokens, removedFlags),
    added: toRanges(afterTokens, addedFlags),
    firstChange: { before: offsetOfToken(beforeTokens, first), after: offsetOfToken(afterTokens, first) },
  };
}

/**
 * Where a shortened text should start so that the change at `changeOffset` is
 * visible: a few words before it, preferably at the start of a sentence or
 * line. `0` keeps the whole text. A `contextLength` of `0` leaves only the word
 * before the change, for columns too narrow for more.
 */
export function findExcerptStart(
  text: string, changeOffset: number, contextLength = EXCERPT_CONTEXT_LENGTH,
): number {
  const previous = tokenize(text.slice(0, changeOffset));
  if (previous.length === 0) return 0;
  const startsWord = (token: Token) => token.start === 0 || /\s/u.test(text[token.start - 1]);
  const wordStarts = previous.filter(startsWord);
  const near = wordStarts.filter((token) => token.start >= changeOffset - contextLength);
  const sentenceStart = [...near].reverse().find((token) => (
    text[token.start - 1] === '\n' || SENTENCE_END_PATTERN.test(text.slice(0, token.start).trimEnd())
  ));
  return (sentenceStart ?? near[0] ?? wordStarts[wordStarts.length - 1])?.start ?? 0;
}
