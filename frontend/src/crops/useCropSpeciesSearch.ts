import { useEffect, useState } from 'react';

import { cropSpeciesAPI } from '../api/api';
import type { CropSpecies } from '../api/types';

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_PAGE_SIZE = 20;
const EMPTY_RESULTS: CropSpecies[] = [];

export interface CropSpeciesSearchResult {
  /** Results for exactly the current query; empty while that query is still pending. */
  results: CropSpecies[];
  /** True from the moment the query changes until its results (or failure) arrive. */
  loading: boolean;
  /** More results exist, so this page alone cannot establish an unambiguous identity. */
  hasMore: boolean;
  /**
   * True once a search for the current query has settled (success, failure,
   * or an empty query) — mirrors `useCropSpeciesOptions`'s `loaded` so
   * callers can tell "no results yet" from "still searching".
   */
  settled: boolean;
}

interface SettledSearch {
  query: string;
  excludeSpeciesGroups: boolean;
  results: CropSpecies[];
  hasMore: boolean;
}

export interface UseCropSpeciesSearchOptions {
  /** Omit flagged species groups (used by publishing dialogs). */
  excludeSpeciesGroups?: boolean;
}

/**
 * Debounced, typo-tolerant server search for the "Offizielle Kulturart"
 * field (`CropSpeciesViewSet.list`'s ranked ``q`` search — official name,
 * then synonym, then similarity; see `crops.services.search_crop_species`
 * and docs/crop-library-architecture.md).
 *
 * Unlike `useCropSpeciesOptions` (which loads the whole species catalogue
 * once for client-side filtering, used by the moderators' "Kulturart
 * korrigieren" relink dialog), this fetches only the current query's top
 * matches — the publishing wizard's species field is the one place that
 * needs server-ranked fuzzy results instead of a fixed local list.
 *
 * Results of a previous query are never returned for the current one: a
 * stale list, swapped for the fresh one while the user is clicking an
 * option, moved a different option under the pointer and the click selected
 * nothing. Until the current query has settled the hook reports `loading`
 * with no results instead.
 */
export function useCropSpeciesSearch(
  query: string,
  enabled: boolean,
  options?: UseCropSpeciesSearchOptions,
): CropSpeciesSearchResult {
  const [settledSearch, setSettledSearch] = useState<SettledSearch | null>(null);
  const trimmedQuery = query.trim();
  const excludeSpeciesGroups = Boolean(options?.excludeSpeciesGroups);
  const active = enabled && Boolean(trimmedQuery);

  useEffect(() => {
    if (!active) return undefined;

    let cancelled = false;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      cropSpeciesAPI.list({
        q: trimmedQuery,
        page_size: SEARCH_PAGE_SIZE,
        ...(excludeSpeciesGroups ? { exclude_species_groups: true } : {}),
      }, abortController.signal)
        .then((response) => {
          if (!cancelled) setSettledSearch({
            query: trimmedQuery,
            excludeSpeciesGroups,
            results: response.data.results,
            hasMore: Boolean(response.data.next) || response.data.count > response.data.results.length,
          });
        })
        .catch(() => {
          if (!cancelled) setSettledSearch({
            query: trimmedQuery,
            excludeSpeciesGroups,
            results: [],
            hasMore: false,
          });
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [active, excludeSpeciesGroups, trimmedQuery]);

  if (!active) {
    return { results: EMPTY_RESULTS, loading: false, settled: true, hasMore: false };
  }
  const settled = settledSearch?.query === trimmedQuery
    && settledSearch?.excludeSpeciesGroups === excludeSpeciesGroups;
  return {
    results: settled ? settledSearch.results : EMPTY_RESULTS,
    loading: !settled,
    hasMore: settled ? settledSearch.hasMore : false,
    settled,
  };
}
