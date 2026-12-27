/**
 * Custom hook for managing hierarchical data fetching
 */

import { useState, useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import { useOutletContext } from 'react-router';
import { useTranslation } from '../../../i18n';
import { locationAPI, fieldAPI, bedAPI, type Location, type Field, type Bed } from '../../../api/api';
import type { AreaRemovalReceipt, GrowingAreaGeometry, GrowingAreaKind } from '../../../api/types';
import type { RootLayoutOutletContext } from '../../../navigation/topbarTypes';

type HierarchyEntity = {
  id?: number | null;
};

interface FetchDataOptions {
  showLoading?: boolean;
  /** Keep an existing error message when this reload succeeds. */
  preserveError?: boolean;
}

const hasTemporaryEntityId = (entity: HierarchyEntity): boolean =>
  typeof entity.id === 'number' && entity.id < 0;

const mergePersistedWithTemporaryEntities = <T extends HierarchyEntity>(
  persistedEntities: T[],
  currentEntities: T[],
): T[] => {
  const temporaryEntities = currentEntities.filter(hasTemporaryEntityId);
  return [...temporaryEntities, ...persistedEntities];
};

// Stable identities so consumers' memos do not see new arrays on every
// render while the hook is disabled.
const EMPTY_LOCATIONS: Location[] = [];
const EMPTY_FIELDS: Field[] = [];
const EMPTY_BEDS: Bed[] = [];
const EMPTY_UNAVAILABLE = new Map<string, GrowingAreaGeometry>();

function unavailableGeometry(geometry?: GrowingAreaGeometry): GrowingAreaGeometry | undefined {
  return geometry?.status === 'retired' || geometry?.status === 'not_yet_available' ? geometry : undefined;
}

export function seasonHierarchy(locations: Location[], fields: Field[], beds: Bed[], includeUnavailable: boolean) {
  const unavailable = new Map<string, GrowingAreaGeometry>();
  const keep = (kind: GrowingAreaKind, row: HierarchyEntity, blockedBy?: GrowingAreaGeometry) => {
    if (typeof row.id === 'number' && blockedBy) unavailable.set(`${kind}:${row.id}`, blockedBy);
    return includeUnavailable || !blockedBy;
  };
  const visibleLocations = locations.filter(row => keep('location', row, unavailableGeometry(row.geometry)));
  const visibleFields = fields.map(row => {
    const parent = row.geometry?.parent_id;
    return parent != null && parent !== row.location ? { ...row, location: parent } : row;
  }).filter(row => keep('field', row,
    unavailableGeometry(row.geometry) ?? unavailable.get(`location:${row.location}`),
  ));
  const visibleBeds = beds.map(row => {
    const parent = row.geometry?.parent_id;
    return parent != null && parent !== row.field ? { ...row, field: parent } : row;
  }).filter(row => keep('bed', row,
    unavailableGeometry(row.geometry) ?? unavailable.get(`field:${row.field}`),
  ));
  return { locations: visibleLocations, fields: visibleFields, beds: visibleBeds, unavailable };
}

export interface HierarchyDataState {
  loading: boolean;
  hasLoaded: boolean;
  hasCurrentSeasonData: boolean;
  error: string;
  setError: Dispatch<SetStateAction<string>>;
  locations: Location[];
  setLocations: Dispatch<SetStateAction<Location[]>>;
  fields: Field[];
  setFields: Dispatch<SetStateAction<Field[]>>;
  beds: Bed[];
  setBeds: Dispatch<SetStateAction<Bed[]>>;
  /** Reason the area or one of its dated parents is unavailable on the selected view date. */
  unavailable: ReadonlyMap<string, GrowingAreaGeometry>;
  applyRemoval: (receipt: AreaRemovalReceipt) => void;
  fetchData: (options?: FetchDataOptions) => Promise<void>;
  /**
   * Increments only after a foreground fetch (initial load, or a caller
   * explicitly requesting `showLoading: true`) finishes applying its data —
   * unlike the silent `showLoading: false` background refetch after a
   * create/rename. Consumers that need to know "the table was freshly
   * (re)loaded" (e.g. to refresh a stable sort-order snapshot) should watch
   * this instead of `loading`/`hasLoaded`, which don't distinguish the two.
   */
  fetchGeneration: number;
}

export const GROWING_AREA_UNDONE_EVENT = 'ofp:growing-area-undone';

export function useHierarchyData(enabled = true, includeUnavailable = false): HierarchyDataState {
  const { t } = useTranslation('hierarchy');
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const context = useOutletContext<RootLayoutOutletContext | null>();
  const season = context ? context.activeSeason?.id ?? null : undefined;
  const [isFetching, setLoading] = useState<boolean>(enabled);
  const [hasFetched, setHasLoaded] = useState<boolean>(false);
  const [fetchError, setError] = useState<string>('');
  const [loadedLocations, setLocations] = useState<Location[]>([]);
  const [loadedFields, setFields] = useState<Field[]>([]);
  const [loadedBeds, setBeds] = useState<Bed[]>([]);
  // An unscoped query uses undefined as its season and can still fail before any data is available.
  const [loadedSeason, setLoadedSeason] = useState<number | null | undefined | 'unloaded'>('unloaded');
  const [settledSeason, setSettledSeason] = useState<number | null>();
  const view = useMemo(() => seasonHierarchy(loadedLocations, loadedFields, loadedBeds, includeUnavailable),
    [loadedLocations, loadedFields, loadedBeds, includeUnavailable]);

  // While disabled the hook fetches nothing, so it reports an empty, settled
  // result. Derived during render rather than pushed into state from the
  // effect below, which is what react-hooks/set-state-in-effect flags.
  const loading = enabled && (isFetching || settledSeason !== season);
  const hasLoaded = enabled && hasFetched && settledSeason === season;
  const error = enabled && settledSeason === season ? fetchError : '';
  const showData = enabled && loadedSeason === season;
  const [fetchGeneration, setFetchGeneration] = useState(0);
  const latestFetchRequestRef = useRef(0);

  const applyRemoval = useCallback((receipt: AreaRemovalReceipt) => {
    const removed = new Set(receipt.targets.filter(item => item.outcome === 'delete' || receipt.season === season)
      .map(item => item.id));
    if (!removed.size) return;
    const removedFields = new Set(receipt.kind === 'field' ? removed
      : receipt.kind === 'location' ? view.fields.filter(field => removed.has(field.location)).map(field => field.id) : []);
    const removedBeds = new Set(receipt.kind === 'bed' ? removed
      : view.beds.filter(bed => removedFields.has(bed.field)).map(bed => bed.id));
    if (receipt.kind === 'location') setLocations(items => items.filter(item => item.id == null || !removed.has(item.id)));
    if (removedFields.size) setFields(items => items.filter(item => !removedFields.has(item.id)));
    if (removedBeds.size) setBeds(items => items.filter(item => !removedBeds.has(item.id)));
  }, [season, view.beds, view.fields]);

  const fetchData = useCallback(async (options: FetchDataOptions = {}): Promise<void> => {
    if (!enabled) {
      return;
    }
    const { showLoading = true, preserveError = false } = options;
    const fetchRequestId = latestFetchRequestRef.current + 1;
    latestFetchRequestRef.current = fetchRequestId;
    if (showLoading) {
      setLoading(true);
    }
    try {
      // listAll (not list) — list() is capped at the backend's default page
      // size (100), which silently truncated large projects (more than 100
      // fields or beds) to their first page, making the tail of the
      // hierarchy tree unreachable no matter how the table itself scrolled.
      const [locationsRes, fieldsRes, bedsRes] = await Promise.all([
        ...(season === undefined
          ? [locationAPI.listAll(), fieldAPI.listAll(), bedAPI.listAll()] as const
          : [locationAPI.listAll(season), fieldAPI.listAll(season), bedAPI.listAll(season)] as const),
      ]);

      if (fetchRequestId !== latestFetchRequestRef.current) {
        return;
      }
      
      const locs = locationsRes.results.filter(l => l.id !== undefined);
      const flds = fieldsRes.results.filter(f => f.id !== undefined);
      const bds = bedsRes.results.filter(b => b.id !== undefined);
      setLocations((currentLocations) =>
        mergePersistedWithTemporaryEntities(locs, currentLocations),
      );
      setFields((currentFields) =>
        mergePersistedWithTemporaryEntities(flds, currentFields),
      );
      setBeds((currentBeds) =>
        mergePersistedWithTemporaryEntities(bds, currentBeds),
      );
      setLoadedSeason(season);
      if (!preserveError) {
        setError('');
      }
      if (showLoading) {
        setFetchGeneration((generation) => generation + 1);
      }
    } catch (err) {
      if (fetchRequestId !== latestFetchRequestRef.current) {
        return;
      }
      setError(tRef.current('errors.load'));
      console.error('Error fetching data:', err);
    } finally {
      if (fetchRequestId === latestFetchRequestRef.current) {
        setSettledSeason(season);
        setHasLoaded(true);
        setLoading(false);
      }
    }
  }, [enabled, season]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    void fetchData();
    const refreshAfterUndo = () => { void fetchData({ showLoading: false }); };
    window.addEventListener(GROWING_AREA_UNDONE_EVENT, refreshAfterUndo);
    return () => {
      latestFetchRequestRef.current += 1;
      window.removeEventListener(GROWING_AREA_UNDONE_EVENT, refreshAfterUndo);
    };
  }, [enabled, fetchData]);

  return {
    loading,
    hasLoaded,
    hasCurrentSeasonData: showData,
    error,
    setError,
    locations: showData ? view.locations : EMPTY_LOCATIONS,
    setLocations,
    fields: showData ? view.fields : EMPTY_FIELDS,
    beds: showData ? view.beds : EMPTY_BEDS,
    unavailable: showData ? view.unavailable : EMPTY_UNAVAILABLE,
    applyRemoval,
    setBeds,
    setFields,
    fetchData,
    fetchGeneration,
  };
}
