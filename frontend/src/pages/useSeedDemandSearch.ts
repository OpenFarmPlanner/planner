import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SeedDemand } from '../api/types';
import { tokenizeSearchQuery } from '../search/searchText';
import {
  clearSeasonSwitchState,
  peekSeasonSwitchState,
  registerSeasonSwitchState,
} from '../seasons/seasonSwitchState';
import {
  DEFAULT_SEED_DEMAND_SORT,
  EMPTY_SEED_DEMAND_FILTERS,
  SEED_DEMAND_SORT_OPTIONS,
  getActiveSeedDemandFilterGroups,
  getSeedDemandSortKey,
  getSeedDemandSupplierOptions,
  matchSeedDemandSearch,
  matchesSeedDemandFilters,
  pickSeedDemandRows,
  sortSeedDemandRows,
  type SeedDemandFilterGroup,
  type SeedDemandFilters,
  type SeedDemandSort,
  type SeedDemandSupplierRef,
} from './seedDemandSearch';

const SEARCH_DEBOUNCE_MS = 150;
const SEASON_SWITCH_STATE_KEY = 'seedDemandSearch';

interface SearchSnapshot {
  query: string;
  filters: SeedDemandFilters;
  sort: SeedDemandSort;
}

interface SearchState extends SearchSnapshot {
  projectId: number | null;
  appliedQuery: string;
  /** The shown rows, kept in place after an edit until search, filter or sorting change. */
  pinnedIds: number[] | null;
}

const isSupplierRef = (value: unknown): value is SeedDemandSupplierRef => (
  typeof (value as SeedDemandSupplierRef)?.id === 'number'
  && typeof (value as SeedDemandSupplierRef)?.name === 'string'
);

const parseSnapshot = (value: unknown): SearchSnapshot | null => {
  const { query, filters, sort } = (value ?? {}) as Partial<SearchSnapshot>;
  if (typeof query !== 'string' || !filters || !Array.isArray(filters.suppliers) || !sort) {
    return null;
  }
  return {
    query,
    filters: {
      suppliers: filters.suppliers.filter(isSupplierRef),
      withoutSupplier: filters.withoutSupplier === true,
      incompleteOnly: filters.incompleteOnly === true,
    },
    sort: SEED_DEMAND_SORT_OPTIONS[getSeedDemandSortKey(sort)] ?? DEFAULT_SEED_DEMAND_SORT,
  };
};

const createInitialState = (projectId: number | null): SearchState => {
  const snapshot = projectId === null
    ? null
    : parseSnapshot(peekSeasonSwitchState(projectId, SEASON_SWITCH_STATE_KEY));
  return {
    projectId,
    query: snapshot?.query ?? '',
    appliedQuery: snapshot?.query ?? '',
    filters: snapshot?.filters ?? EMPTY_SEED_DEMAND_FILTERS,
    sort: snapshot?.sort ?? DEFAULT_SEED_DEMAND_SORT,
    pinnedIds: null,
  };
};

interface UseSeedDemandSearchOptions {
  rows: readonly SeedDemand[];
  /** Species names per crop, from the crop list the page loads. */
  speciesNamesByCropId: ReadonlyMap<number, readonly string[]>;
  projectId: number | null;
  locale: string;
}

/**
 * The one search, filter and sort state of Seed demand. It is session UI state:
 * a project switch resets it, a season switch hands it over (docs/search.md).
 */
export function useSeedDemandSearch({ rows, speciesNamesByCropId, projectId, locale }: UseSeedDemandSearchOptions) {
  const [state, setState] = useState<SearchState>(() => createInitialState(projectId));
  let current = state;
  if (state.projectId !== projectId) {
    current = createInitialState(projectId);
    setState(current);
  }
  const { query, appliedQuery, filters, sort, pinnedIds } = current;

  useEffect(() => {
    if (projectId !== null) clearSeasonSwitchState(projectId, SEASON_SWITCH_STATE_KEY);
  }, [projectId]);

  const snapshotRef = useRef<SearchSnapshot>({ query, filters, sort });
  useEffect(() => {
    snapshotRef.current = { query, filters, sort };
  }, [filters, query, sort]);
  useEffect(() => registerSeasonSwitchState(SEASON_SWITCH_STATE_KEY, () => snapshotRef.current), []);

  useEffect(() => {
    if (query === appliedQuery) return undefined;
    const timer = window.setTimeout(() => {
      setState((previous) => ({ ...previous, appliedQuery: previous.query, pinnedIds: null }));
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [appliedQuery, query]);

  const setQuery = useCallback((next: string): void => {
    setState((previous) => ({ ...previous, query: next }));
  }, []);
  const clearSearch = useCallback((): void => {
    setState((previous) => ({ ...previous, query: '', appliedQuery: '', pinnedIds: null }));
  }, []);
  const setFilters = useCallback((next: SeedDemandFilters): void => {
    setState((previous) => ({ ...previous, filters: next, pinnedIds: null }));
  }, []);
  const clearFilterGroup = useCallback((group: SeedDemandFilterGroup): void => {
    setState((previous) => ({
      ...previous,
      filters: group === 'supplier'
        ? { ...previous.filters, suppliers: [], withoutSupplier: false }
        : { ...previous.filters, incompleteOnly: false },
      pinnedIds: null,
    }));
  }, []);
  const resetFilters = useCallback((): void => setFilters(EMPTY_SEED_DEMAND_FILTERS), [setFilters]);
  const setSort = useCallback((next: SeedDemandSort): void => {
    setState((previous) => ({ ...previous, sort: next, pinnedIds: null }));
  }, []);
  const unpin = useCallback((): void => {
    setState((previous) => (previous.pinnedIds ? { ...previous, pinnedIds: null } : previous));
  }, []);

  const terms = useMemo(() => tokenizeSearchQuery(appliedQuery), [appliedQuery]);
  const matches = useMemo(() => new Map(rows.map((row) => (
    [row.crop_id, matchSeedDemandSearch(row, speciesNamesByCropId.get(row.crop_id) ?? [], terms)]
  ))), [rows, speciesNamesByCropId, terms]);
  const visibleRows = useMemo(() => (
    pinnedIds
      ? pickSeedDemandRows(rows, pinnedIds)
      : sortSeedDemandRows(
        rows.filter((row) => matches.get(row.crop_id)?.matches && matchesSeedDemandFilters(row, filters)),
        sort,
        locale,
      )
  ), [filters, locale, matches, pinnedIds, rows, sort]);

  /** Call before an edit changes a row, so it does not jump or disappear. */
  const pinView = useCallback((): void => {
    const ids = visibleRows.map((row) => row.crop_id);
    setState((previous) => (previous.pinnedIds ? previous : { ...previous, pinnedIds: ids }));
  }, [visibleRows]);

  const supplierOptions = useMemo(
    () => getSeedDemandSupplierOptions(rows, filters.suppliers, locale),
    [filters.suppliers, locale, rows],
  );
  const activeFilterGroups = useMemo(() => getActiveSeedDemandFilterGroups(filters), [filters]);
  const hasSearch = terms.length > 0;
  const hasFilters = activeFilterGroups.length > 0;

  return {
    query,
    setQuery,
    clearSearch,
    terms,
    filters,
    setFilters,
    clearFilterGroup,
    resetFilters,
    sort,
    setSort,
    supplierOptions,
    activeFilterGroups,
    hasSearch,
    hasFilters,
    isActive: hasSearch || hasFilters,
    visibleRows,
    matches,
    totalCount: rows.length,
    shownCount: visibleRows.length,
    pinView,
    unpin,
  };
}

export type SeedDemandSearchControls = ReturnType<typeof useSeedDemandSearch>;
