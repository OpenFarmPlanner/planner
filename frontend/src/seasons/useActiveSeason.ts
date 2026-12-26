import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { seasonAPI } from '../api/api';
import type {
  ParcelRotationConfirmation, Season, SeasonCopyRotationMode, SeasonCreationOptions,
  SeasonDueSuggestion, SeasonTransitionPeriods,
} from '../api/types';
import { extractApiErrorMessage } from '../api/errors';
import { useTranslation } from '../i18n';
import { useAuth } from '../auth/useAuth';
import { appRouteUrl } from '../utils/appRouteUrl';
import { createTransientId } from '../utils/transientId';
import { DELETE_UNDO_DURATION_MS } from '../components/data-grid/DeleteUndoSnackbar';
import { stashSeasonSwitchState } from './seasonSwitchState';
import {
  clearStoredActiveSeasonId,
  linkedSeasonId as readLinkedSeasonId,
  getStoredActiveSeasonId,
  setStoredActiveSeasonId,
} from './activeSeasonStorage';
import {
  readPendingSeasonDeletions,
  writePendingSeasonDeletions,
} from './pendingSeasonDeletionStorage';

export interface PendingSeasonDeletion {
  id: string;
  seasonId: number;
  message: string;
  visible: boolean;
  /** Epoch ms the undo window closes at — also used to persist across reload. */
  expiresAt: number;
  /** The deleted season was the active one, so undo must switch back to it. */
  restoreAsActive: boolean;
}

/**
 * Points the stored id at the season that resolves as active (the stored one
 * while it still exists, otherwise the usual project fallback), so the `X-Season-Id` header
 * that httpClient reads from localStorage is in place before any page fetches
 * planting plans. Written synchronously while loading rather than from an
 * effect: the routed page's effects run before this hook's would.
 *
 * A season stored while the list was loading (a switch in this or another
 * tab) is newer than the list, which may not contain it yet, so it is kept.
 * An id cleared meanwhile is repaired like a missing one, so the header stays.
 */
function persistResolvedActiveSeasonId(
  projectId: number, seasons: readonly Season[], preferredSeasonId: number | null | undefined,
  storedIdAtRequest: number | null,
): void {
  const storedId = getStoredActiveSeasonId(projectId);
  if (storedId !== null && storedId !== storedIdAtRequest) {
    return;
  }
  const fallback = seasons.find(season => season.id === preferredSeasonId) ?? seasons[0];
  if (fallback && !seasons.some((season) => season.id === storedId)) {
    setStoredActiveSeasonId(projectId, fallback.id);
  }
}

export function useActiveSeason() {
  const { t } = useTranslation(['navigation', 'common']);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const { activeProjectId } = useAuth();
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  /** A season load for a project has settled (successfully or not). */
  const [hasSettledProjectLoad, setHasSettledProjectLoad] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dueSuggestion, setDueSuggestion] = useState<SeasonDueSuggestion | null>(null);
  const [seasonCreationOptions, setSeasonCreationOptions] = useState<SeasonCreationOptions | null>(null);
  const [pendingDeletions, setPendingDeletions] = useState<PendingSeasonDeletion[]>(
    () => readPendingSeasonDeletions().map((entry) => ({ ...entry, visible: true })),
  );
  const pendingDeleteTimersRef = useRef<Map<string, number>>(new Map());
  const loadRequestIdRef = useRef(0);

  const storedSeasonId = activeProjectId ? getStoredActiveSeasonId(activeProjectId) : null;
  const linkedSeasonId = readLinkedSeasonId();
  // Dependency links open in their own tab. Keep the source tab's persisted selection intact.
  const activeSeasonId = seasons.find(season => season.id === linkedSeasonId)?.id ?? storedSeasonId;

  const activeSeason = useMemo<Season | null>(() => {
    const stored = seasons.find((season) => season.id === activeSeasonId);
    return stored ?? seasons[0] ?? null;
  }, [seasons, activeSeasonId]);

  // Until the first season load settles, a missing stored id means no
  // `X-Season-Id` header yet, so a planting-plan request now would return every
  // season's data. RootLayout holds the routed page back while this is true.
  // Only the first load counts: an in-place project switch is followed by a
  // full reload anyway, and unmounting the page before it would drop the
  // page's unsaved-changes guards.
  const isResolvingActiveSeason = activeProjectId !== null
    && activeSeasonId === null
    && !hasSettledProjectLoad;

  const reload = useCallback(async () => {
    // Only the latest load applies: an earlier, slower response is stale.
    const requestId = ++loadRequestIdRef.current;
    const isLatest = () => requestId === loadRequestIdRef.current;
    if (!activeProjectId) {
      setSeasons([]);
      setDueSuggestion(null);
      setSeasonCreationOptions(null);
      setLoaded(true);
      setLoading(false);
      return;
    }
    const storedIdAtRequest = getStoredActiveSeasonId(activeProjectId);
    setLoading(true);
    setLoaded(false);
    setError(null);
    try {
      const [seasonsResponse, dueResponse, creationOptionsResponse] = await Promise.all([
        seasonAPI.list(),
        seasonAPI.dueSuggestion(),
        seasonAPI.creationOptions(),
      ]);
      if (!isLatest()) return;
      const loadedSeasons = seasonsResponse.data.results;
      persistResolvedActiveSeasonId(
        activeProjectId, loadedSeasons, creationOptionsResponse.data.preferred_active_season_id, storedIdAtRequest,
      );
      setSeasons(loadedSeasons);
      setDueSuggestion(dueResponse.data);
      setSeasonCreationOptions(creationOptionsResponse.data);
    } catch (loadError) {
      if (!isLatest()) return;
      setError(extractApiErrorMessage(loadError, tRef.current, tRef.current('navigation:seasonSwitcher.loadError')));
    } finally {
      if (isLatest()) {
        setHasSettledProjectLoad(true);
        setLoaded(true);
        setLoading(false);
      }
    }
  }, [activeProjectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // A season switch changes what every planting-plan-backed page shows —
  // reload the app the same deliberate way a project switch does (see
  // AuthContext.switchActiveProject) rather than trying to invalidate every
  // page's in-flight state individually.
  const switchSeason = useCallback((seasonId: number, destination?: string) => {
    if (!activeProjectId) {
      return;
    }
    setStoredActiveSeasonId(activeProjectId, seasonId);
    stashSeasonSwitchState(activeProjectId);
    if (destination) window.location.assign(appRouteUrl(destination));
    else if (linkedSeasonId !== undefined) {
      const url = new URL(window.location.href);
      for (const key of ['sourceSeason', 'taskSeason', 'taskId']) url.searchParams.delete(key);
      window.location.assign(url.href);
    } else window.location.reload();
  }, [activeProjectId, linkedSeasonId]);

  const createSeason = useCallback(async (
    startDate: string,
    endDate: string,
    copyFromSeasonId?: number,
    useActualDates = false,
    parcelRotation?: ParcelRotationConfirmation,
  ): Promise<Season> => {
    const period = { start_date: startDate, end_date: endDate };
    const response = copyFromSeasonId === undefined
      ? await seasonAPI.create(period)
      : await seasonAPI.createAndCopy({
        ...period, source_season_id: copyFromSeasonId, ...parcelRotation,
        ...(useActualDates ? { use_actual_dates: true } : {}),
      });
    await reload();
    return response.data;
  }, [reload]);

  const createFirstSeason = useCallback(async (startYear: number, startMonth: number): Promise<Season> => {
    const response = await seasonAPI.createFirst({ start_year: startYear, start_month: startMonth });
    return response.data;
  }, []);

  const createTransitionSeasons = useCallback(async (
    copy: boolean, expectedSourceId?: number, useActualDates = false, expectedPeriods?: SeasonTransitionPeriods,
    parcelRotation?: ParcelRotationConfirmation,
  ) => {
    const response = await seasonAPI.createTransition({
      copy, ...expectedPeriods, ...parcelRotation,
      ...(expectedSourceId === undefined ? {} : { source_season_id: expectedSourceId }),
      ...(copy && useActualDates ? { use_actual_dates: true } : {}),
    });
    await reload();
    return response.data;
  }, [reload]);

  const renameSeason = useCallback(async (seasonId: number, customLabel: string): Promise<void> => {
    await seasonAPI.update(seasonId, { custom_label: customLabel });
    await reload();
  }, [reload]);

  const updateSeasonPeriod = useCallback(async (
    seasonId: number,
    period: { start_date: string; end_date: string },
  ): Promise<void> => {
    await seasonAPI.update(seasonId, period);
    await reload();
  }, [reload]);

  const copyDataInto = useCallback(async (
    targetSeasonId: number,
    sourceSeasonId: number,
    rotationConflicts?: SeasonCopyRotationMode,
    useActualDates?: boolean,
    parcelRotation?: ParcelRotationConfirmation,
  ) => {
    const args = [targetSeasonId, sourceSeasonId, rotationConflicts, useActualDates] as const;
    const response = await (parcelRotation ? seasonAPI.copyFrom(...args, parcelRotation) : seasonAPI.copyFrom(...args));
    await reload();
    return response.data;
  }, [reload]);

  const removePendingDeletion = useCallback((deletionId: string) => {
    setPendingDeletions((current) => current.filter((deletion) => deletion.id !== deletionId));
  }, []);

  const expirePendingDeletion = useCallback((deletionId: string) => {
    pendingDeleteTimersRef.current.delete(deletionId);
    removePendingDeletion(deletionId);
  }, [removePendingDeletion]);

  const deleteSeason = useCallback(async (season: Season): Promise<void> => {
    const wasActive = activeSeason?.id === season.id;
    await seasonAPI.delete(season.id);

    const deletionId = createTransientId('season', season.id);
    const pending: PendingSeasonDeletion = {
      id: deletionId,
      seasonId: season.id,
      message: t('navigation:seasonSwitcher.deleted', { label: season.label }),
      visible: true,
      expiresAt: Date.now() + DELETE_UNDO_DURATION_MS,
      restoreAsActive: wasActive,
    };

    if (wasActive && activeProjectId) {
      // Deleting the active season changes the active-season context, which
      // the app only ever applies through a full reload (see switchSeason).
      // Point the stored id at the best remaining season first so the reloaded
      // app lands there, and stash the pending deletion so the undo snackbar
      // survives the reload.
      const fallback = seasons.find((candidate) => candidate.id !== season.id) ?? null;
      if (fallback) {
        setStoredActiveSeasonId(activeProjectId, fallback.id);
      } else {
        clearStoredActiveSeasonId(activeProjectId);
      }
      writePendingSeasonDeletions([
        ...readPendingSeasonDeletions(),
        {
          id: pending.id,
          seasonId: pending.seasonId,
          message: pending.message,
          expiresAt: pending.expiresAt,
          restoreAsActive: true,
        },
      ]);
      window.location.reload();
      return;
    }

    await reload();
    setPendingDeletions((current) => [...current, pending]);
  }, [activeProjectId, activeSeason, reload, seasons, t]);

  const undoPendingDeletion = useCallback(async (deletionId: string): Promise<void> => {
    const deletion = pendingDeletions.find((pending) => pending.id === deletionId);
    if (!deletion) {
      return;
    }
    const timerId = pendingDeleteTimersRef.current.get(deletionId);
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      pendingDeleteTimersRef.current.delete(deletionId);
    }
    await seasonAPI.undelete(deletion.seasonId);
    removePendingDeletion(deletionId);
    if (deletion.restoreAsActive && activeProjectId) {
      // We bounced off this season when it was deleted — go back to it. Clear
      // the stashed entry synchronously: the effect that mirrors state to
      // sessionStorage won't get to run before the reload, so without this the
      // snackbar would come back for an already-restored season.
      writePendingSeasonDeletions(
        readPendingSeasonDeletions().filter((entry) => entry.id !== deletionId),
      );
      setStoredActiveSeasonId(activeProjectId, deletion.seasonId);
      window.location.reload();
      return;
    }
    await reload();
  }, [activeProjectId, pendingDeletions, removePendingDeletion, reload]);

  const closePendingDeletionSnackbar = useCallback((deletionId: string) => {
    setPendingDeletions((current) => current.map((deletion) => (
      deletion.id === deletionId ? { ...deletion, visible: false } : deletion
    )));
  }, []);

  // Mirror pending deletions to sessionStorage so an in-flight undo survives a
  // reload, and (re)arm each entry's expiry timer — including for entries
  // rehydrated from storage after the reload that active-season deletion does.
  useEffect(() => {
    writePendingSeasonDeletions(pendingDeletions.map((deletion) => ({
      id: deletion.id,
      seasonId: deletion.seasonId,
      message: deletion.message,
      expiresAt: deletion.expiresAt,
      restoreAsActive: deletion.restoreAsActive,
    })));
    pendingDeletions.forEach((deletion) => {
      if (pendingDeleteTimersRef.current.has(deletion.id)) {
        return;
      }
      const remaining = Math.max(0, deletion.expiresAt - Date.now());
      const timerId = window.setTimeout(() => expirePendingDeletion(deletion.id), remaining);
      pendingDeleteTimersRef.current.set(deletion.id, timerId);
    });
  }, [pendingDeletions, expirePendingDeletion]);

  useEffect(() => {
    const timers = pendingDeleteTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  return {
    seasons,
    activeSeason,
    loading,
    loaded,
    isResolvingActiveSeason,
    error,
    dueSuggestion,
    seasonCreationOptions,
    pendingDeletions,
    reload,
    switchSeason,
    createSeason,
    createFirstSeason,
    createTransitionSeasons,
    renameSeason,
    updateSeasonPeriod,
    copyDataInto,
    deleteSeason,
    undoPendingDeletion,
    closePendingDeletionSnackbar,
  };
}

export type UseActiveSeasonReturn = ReturnType<typeof useActiveSeason>;
