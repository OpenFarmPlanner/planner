/**
 * Text normalization and term matching for page search.
 *
 * These rules are the binding specification in `docs/search.md`: a later
 * app-wide (backend) search has to normalize and match exactly like this.
 */

/** A half-open `[start, end)` slice of the original (un-normalized) text. */
export interface MatchRange {
  start: number;
  end: number;
}

const COMBINING_MARKS = /[̀-ͯ]/g;
const WHITESPACE = /\s+/;
// eslint-disable-next-line no-control-regex
const ASCII = /^[\x00-\x7f]*$/;
const DIAERESIS = '\u0308';
/** An a, o or u followed by the combining diaeresis, as NFD writes ä, ö and ü. */
const DECOMPOSED_UMLAUT = /([aou])\u0308/gi;

/**
 * Normalizes one code point: lower case, `ß` → `ss`, the ligatures `œ`/`æ`
 * (which NFD leaves intact) → `oe`/`ae`, diacritics removed.
 */
const normalizeCodePoint = (codePoint: string): string =>
  codePoint
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(COMBINING_MARKS, '');

/**
 * Case-, diacritic-, ligature- and `ß`/`ss`-insensitive form of `text`, so
 * "Rübe", "RUBE" and "rube" compare equal, "Straße" equals "strasse" and
 * "Cœur de bœuf" equals "coeur de boeuf".
 */
export function normalizeSearchText(text: string): string {
  // Lists fold thousands of texts on each keystroke, most of them plain ASCII.
  if (ASCII.test(text)) {
    return text.toLowerCase();
  }
  let normalized = '';
  for (const codePoint of text) {
    normalized += normalizeCodePoint(codePoint);
  }
  return normalized;
}

/**
 * The form of a record text that query terms are looked up in. A text with
 * umlauts holds a second line with each spelled out ("Möhre" → "mohre" and
 * "moehre"), so all three spellings find it; other texts are only normalized,
 * so "coeur" never matches "cour". Not for identity comparisons.
 */
export function buildSearchText(text: string): string {
  const normalized = normalizeSearchText(text);
  const decomposed = text.normalize('NFD');
  // Most texts have no umlaut; lists fold thousands of them on each keystroke.
  if (!decomposed.includes(DIAERESIS)) {
    return normalized;
  }
  const spelledOut = normalizeSearchText(decomposed.replace(DECOMPOSED_UMLAUT, '$1e'));
  return spelledOut === normalized ? normalized : `${normalized}\n${spelledOut}`;
}

/**
 * Splits a raw query into normalized terms. Every term has to match
 * somewhere in a record (AND); duplicates are dropped.
 */
export function tokenizeSearchQuery(query: string): string[] {
  const terms = normalizeSearchText(query)
    .split(WHITESPACE)
    .filter((term) => term.length > 0);
  return Array.from(new Set(terms));
}

/** Whether a normalized term occurs inside `text` (folded on the fly by `buildSearchText`). */
export function textContainsTerm(text: string | null | undefined, term: string): boolean {
  return Boolean(text) && buildSearchText(text as string).includes(term);
}

/**
 * `text` normalized, each normalized character pointing back to the slice of
 * `text` it came from. With `spellOutUmlauts`, ä, ö and ü gain an "e" that
 * points to the same slice.
 */
function foldWithSources(text: string, spellOutUmlauts: boolean): {
  folded: string;
  sourceStart: number[];
  sourceEnd: number[];
} {
  let folded = '';
  const sourceStart: number[] = [];
  const sourceEnd: number[] = [];
  let offset = 0;
  for (const codePoint of text) {
    let part = normalizeCodePoint(codePoint);
    const codePointEnd = offset + codePoint.length;
    let start = offset;
    if (part.length === 0 && sourceEnd.length > 0) {
      // A standalone combining mark belongs to the preceding character.
      sourceEnd[sourceEnd.length - 1] = codePointEnd;
      if (spellOutUmlauts && codePoint === DIAERESIS && /[aou]$/.test(folded)) {
        part = 'e';
        start = sourceStart[sourceStart.length - 1];
      }
    } else if (spellOutUmlauts && /^[aou]\u0308/i.test(codePoint.normalize('NFD'))) {
      part += 'e';
    }
    for (let index = 0; index < part.length; index += 1) {
      sourceStart.push(start);
      sourceEnd.push(codePointEnd);
    }
    folded += part;
    offset = codePointEnd;
  }
  return { folded, sourceStart, sourceEnd };
}

/**
 * Where the normalized `terms` occur in `text`, as ranges of the original
 * string, in either spelling of its umlauts. Normalization can change the
 * length (`ß` → `ss`, `ü` → `ue`, a decomposed umlaut losing its combining
 * mark), so the ranges follow the per-character pointers of `foldWithSources`.
 * Overlapping and adjacent ranges are merged, which keeps a `<mark>` from
 * being split mid-match.
 */
export function findMatchRanges(text: string, terms: readonly string[]): MatchRange[] {
  if (!text || terms.length === 0) {
    return [];
  }

  const ranges: MatchRange[] = [];
  const spellings = text.normalize('NFD').includes(DIAERESIS) ? [false, true] : [false];
  for (const spellOutUmlauts of spellings) {
    const { folded, sourceStart, sourceEnd } = foldWithSources(text, spellOutUmlauts);
    for (const term of terms) {
      if (!term) {
        continue;
      }
      let matchIndex = folded.indexOf(term);
      while (matchIndex !== -1) {
        ranges.push({
          start: sourceStart[matchIndex],
          end: sourceEnd[matchIndex + term.length - 1],
        });
        matchIndex = folded.indexOf(term, matchIndex + 1);
      }
    }
  }

  ranges.sort((left, right) => left.start - right.start);
  const merged: MatchRange[] = [];
  for (const range of ranges) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= previous.end) {
      previous.end = Math.max(previous.end, range.end);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * A window of `text` around the first hit, so a hit deep inside a long note
 * is still on screen. Returns the text unchanged when it is short enough or
 * has no hit; cut ends are marked with an ellipsis.
 */
export function buildMatchExcerpt(text: string, terms: readonly string[], maxLength = 120): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  const [firstHit] = findMatchRanges(singleLine, terms);
  const hitStart = firstHit?.start ?? 0;
  const start = Math.max(0, Math.min(hitStart - Math.floor(maxLength / 3), singleLine.length - maxLength));
  const end = Math.min(singleLine.length, start + maxLength);
  return `${start > 0 ? '…' : ''}${singleLine.slice(start, end).trim()}${end < singleLine.length ? '…' : ''}`;
}
