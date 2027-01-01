import { buildSearchText, normalizeSearchText } from './searchText';

export interface SynonymMatch {
  matches: boolean;
  /** The other name a term only matched through, if any (docs/search.md §Synonyms). */
  synonym: string | null;
}

/**
 * Every term has to occur in a visible text or in one of the other names (AND).
 * A name equal to a visible text is not reported as a synonym hit.
 */
export function matchTermsWithSynonyms(
  visibleTexts: readonly string[],
  synonyms: readonly string[],
  terms: readonly string[],
): SynonymMatch {
  if (terms.length === 0) {
    return { matches: true, synonym: null };
  }
  const visible = visibleTexts.map(buildSearchText);
  const shown = new Set(visibleTexts.map((text) => normalizeSearchText(text.trim())));
  const others = synonyms
    .filter((name) => !shown.has(normalizeSearchText(name.trim())))
    .map((name) => ({ name, text: buildSearchText(name) }));
  let synonym: string | null = null;
  for (const term of terms) {
    if (visible.some((text) => text.includes(term))) {
      continue;
    }
    const hit = others.find((entry) => entry.text.includes(term));
    if (!hit) {
      return { matches: false, synonym: null };
    }
    synonym ??= hit.name;
  }
  return { matches: true, synonym };
}
