import { buildMatchExcerpt, normalizeSearchText, textContainsTerm, tokenizeSearchQuery } from '../search/searchText';
import { MANUAL_CHAPTER_IDS, type ManualChapterId } from './manualChapters';
import { splitManualSections, type ManualSection } from './manualMarkdown';

/** A searchable section of the manual in one language. */
export interface ManualSearchEntry extends ManualSection {
  chapter: ManualChapterId;
  chapterTitle: string;
}

export interface ManualSearchHit {
  entry: ManualSearchEntry;
  excerpt: string;
}

export function buildManualSearchIndex(
  chapters: Readonly<Record<ManualChapterId, string>>,
  chapterTitle: (chapter: ManualChapterId) => string,
  expandBlock?: (name: string) => string,
): ManualSearchEntry[] {
  return MANUAL_CHAPTER_IDS.flatMap((chapter) => splitManualSections(chapters[chapter], expandBlock).map((section) => ({
    ...section,
    chapter,
    chapterTitle: chapterTitle(chapter),
  })));
}

const FIELDS = ['chapterTitle', 'heading', 'text'] as const;
const WORD_CHAR = /[\p{L}\p{N}]/u;

function textContainsWordStart(text: string | null | undefined, term: string): boolean {
  if (!text || !term) return false;
  const normalized = normalizeSearchText(text);
  let index = normalized.indexOf(term);
  while (index !== -1) {
    if (index === 0 || !WORD_CHAR.test(normalized[index - 1])) return true;
    index = normalized.indexOf(term, index + 1);
  }
  return false;
}

/**
 * Sections that contain every query term (docs/search.md: normalized, AND, a
 * term never spans two fields). Hits in a heading rank before hits in the
 * text only, and word-start matches rank before incidental mid-word substring
 * matches (e.g. "API" ahead of German "Kapitel"); otherwise the manual's
 * reading order is kept.
 */
export function searchManual(index: readonly ManualSearchEntry[], query: string, limit = 20): ManualSearchHit[] {
  const terms = tokenizeSearchQuery(query);
  if (terms.length === 0) return [];
  const matches = index.filter((entry) => terms.every((term) => FIELDS.some((field) => textContainsTerm(entry[field], term))));
  const rankOf = (entry: ManualSearchEntry): number => {
    const title = entry.heading ?? entry.chapterTitle;
    if (terms.some((term) => textContainsWordStart(title, term))) return 0;
    if (terms.some((term) => textContainsTerm(title, term))) return 1;
    if (terms.some((term) => textContainsWordStart(entry.text, term))) return 2;
    return 3;
  };
  return matches
    .map((entry, order) => ({ entry, order, rank: rankOf(entry) }))
    .sort((left, right) => left.rank - right.rank || left.order - right.order)
    .slice(0, limit)
    .map(({ entry }) => ({ entry, excerpt: buildMatchExcerpt(entry.text, terms, 160) }));
}
