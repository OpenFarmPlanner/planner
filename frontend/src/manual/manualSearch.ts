import { buildMatchExcerpt, textContainsTerm, tokenizeSearchQuery } from '../search/searchText';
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

/**
 * Sections that contain every query term (docs/search.md: normalized, AND, a
 * term never spans two fields). Hits in a heading rank before hits in the
 * text only; otherwise the manual's reading order is kept.
 */
export function searchManual(index: readonly ManualSearchEntry[], query: string, limit = 20): ManualSearchHit[] {
  const terms = tokenizeSearchQuery(query);
  if (terms.length === 0) return [];
  const matches = index.filter((entry) => terms.every((term) => FIELDS.some((field) => textContainsTerm(entry[field], term))));
  const headingHit = (entry: ManualSearchEntry) => terms.some((term) => textContainsTerm(entry.heading ?? entry.chapterTitle, term));
  return matches
    .map((entry, order) => ({ entry, order, rank: headingHit(entry) ? 0 : 1 }))
    .sort((left, right) => left.rank - right.rank || left.order - right.order)
    .slice(0, limit)
    .map(({ entry }) => ({ entry, excerpt: buildMatchExcerpt(entry.text, terms, 160) }));
}
