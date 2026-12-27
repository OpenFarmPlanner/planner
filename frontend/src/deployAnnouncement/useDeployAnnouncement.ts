/**
 * Warns about an announced deploy and brings the tab to the new version
 * afterwards (#2653, #3155, docs/realtime-updates.md#deploy-announcement).
 *
 * The announcement arrives on the notification socket (`deploy.announcement`)
 * and by REST whenever that socket is down, on mount, on reconnect and when the
 * tab becomes visible again. While writes are locked the banner stays in the
 * `updating` state even when the server already answers with the new version.
 * Once the lock is gone AND the server runs another build:
 *
 * - a tab the user is looking at never reloads under them: the next in-app page
 *   change reloads onto the requested page, meanwhile a reload button shows;
 * - a hidden tab reloads at once, but only if it holds no unsaved work, open
 *   dialog or active edit, and only once per server version;
 * - a tab with unsaved work never reloads by itself.
 */

import {
  useCallback, useEffect, useMemo, useRef, useState,
  type Dispatch, type SetStateAction,
} from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { deployAnnouncementAPI } from '../api/api';
import type { DeployAnnouncementPayload } from '../api/types';
import { hasUnsavedWork } from '../hooks/unsavedWorkRegistry';
import type { WebSocketEvent } from '../realtime/useWebSocket';
import { reloadPage } from '../runtime/chunkLoadErrors';
import { isSafeBackgroundReloadPoint } from '../whatsNew/safeOpeningPoint';
import {
  INITIAL_DEPLOY_STATE,
  applyDeployPayload,
  derivePhase,
  isDeployAnnouncementPayload,
  markCountdownOver,
  type DeployPhase,
  type DeployState,
} from './deployAnnouncementModel';
import { claimAutomaticDeployReload } from './deployReloadGuard';
import { publishDeployStatus, subscribeMaintenanceRefusal } from './deployStatusStore';

const UPDATING_POLL_MS = 5_000;
const MIN_REFRESH_GAP_MS = 10_000;

export interface DeployAnnouncementRealtime {
  onEvent: (event: WebSocketEvent) => void;
  onFallbackPoll: () => void;
  onReconnect: () => void;
}

export interface DeployAnnouncementController {
  phase: DeployPhase;
  /** Countdown end on the `performance.now()` clock; `null` outside the countdown. */
  deadline: number | null;
  /** Expected total update lock duration in milliseconds. */
  expectedDurationMs: number;
  /** Expected end of the update lock on `performance.now()`; `null` outside `updating`. */
  updateDeadline: number | null;
  /** When the server's answer behind `deadline` / `updateDeadline` arrived, on the same clock. */
  receivedAt: number;
  reload: () => void;
  /** Handlers for the notification socket, which carries the event. */
  realtime: DeployAnnouncementRealtime;
}

type ApplyPayload = (payload: DeployAnnouncementPayload) => void;

function useRefresh(apply: ApplyPayload, enabled: boolean): (force?: boolean) => void {
  const issued = useRef(0);
  const applied = useRef(0);
  const lastAt = useRef(Number.NEGATIVE_INFINITY);
  return useCallback((force = true): void => {
    const now = performance.now();
    if (!enabled || (!force && now - lastAt.current < MIN_REFRESH_GAP_MS)) return;
    lastAt.current = now;
    issued.current += 1;
    const id = issued.current;
    deployAnnouncementAPI.get().then((response) => {
      // An older answer must not overwrite a newer one.
      if (id < applied.current || !isDeployAnnouncementPayload(response.data)) return;
      applied.current = id;
      apply(response.data);
    }).catch(() => {
      // The socket or the next poll catches up; a refusal during the update is expected.
    });
  }, [apply, enabled]);
}

/** One re-render when the countdown runs out, not one per second in the whole shell. */
function useEndCountdownOnTime(
  deadline: number | null,
  over: boolean,
  setState: Dispatch<SetStateAction<DeployState>>,
): void {
  useEffect(() => {
    if (deadline === null || over) return undefined;
    const timer = window.setTimeout(
      () => setState((previous) => markCountdownOver(previous, deadline)),
      Math.max(0, deadline - performance.now()),
    );
    return () => window.clearTimeout(timer);
  }, [deadline, over, setState]);
}

function useReloadOnceUpdated(state: DeployState, phase: DeployPhase): void {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const previousPath = useRef(pathname);
  const serverVersion = state.serverVersion;
  const updated = phase === 'updated' && !state.maintenanceLocked && serverVersion !== null;

  // A visible tab keeps the page until the user opens another one: a link or
  // navigation (push) or Back/Forward (pop). A redirect (replace) is the app
  // correcting its own address, not the user going somewhere.
  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    if (navigationType === 'REPLACE') return;
    if (updated && !hasUnsavedWork() && claimAutomaticDeployReload(serverVersion)) {
      reloadPage();
    }
  }, [pathname, navigationType, updated, serverVersion]);

  // A hidden tab goes at once, or as soon as the user leaves it.
  useEffect(() => {
    if (!updated) return undefined;
    const reloadIfIdle = (): void => {
      if (isSafeBackgroundReloadPoint() && claimAutomaticDeployReload(serverVersion)) {
        reloadPage();
      }
    };
    reloadIfIdle();
    document.addEventListener('visibilitychange', reloadIfIdle);
    return () => document.removeEventListener('visibilitychange', reloadIfIdle);
  }, [updated, serverVersion]);
}

export function useDeployAnnouncement(
  enabled: boolean,
  clientRelease: string = import.meta.env.CLIENT_RELEASE,
): DeployAnnouncementController {
  const [state, setState] = useState<DeployState>(INITIAL_DEPLOY_STATE);
  const apply = useCallback<ApplyPayload>((payload) => {
    const now = performance.now();
    setState((previous) => applyDeployPayload(previous, payload, now, clientRelease));
  }, [clientRelease]);
  const refresh = useRefresh(apply, enabled);
  useEndCountdownOnTime(state.deadline, state.over, setState);
  const phase = derivePhase(state);
  useReloadOnceUpdated(state, phase);

  // Republish on every server answer: a refused write marks the store locked
  // before any answer, and an answer saying "unlocked" must end that mark even
  // when the hook's own state did not change.
  useEffect(() => {
    publishDeployStatus({ phase, maintenanceLocked: state.maintenanceLocked });
  }, [phase, state.maintenanceLocked, state.receivedAt]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // A refused write means the lock is active even before the next poll or socket tick.
  useEffect(() => subscribeMaintenanceRefusal(() => {
    refresh(true);
  }), [refresh]);

  // The update is running: the socket may be refused meanwhile, so look at the
  // server every few seconds until the lock ends and any new version answers.
  useEffect(() => {
    if (phase !== 'updating') return undefined;
    const timer = window.setInterval(refresh, UPDATING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [phase, refresh]);

  // A woken laptop or a restored tab may have missed the event.
  useEffect(() => {
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const realtime = useMemo<DeployAnnouncementRealtime>(() => ({
    onEvent: (event) => {
      if (event.type === 'deploy.announcement' && isDeployAnnouncementPayload(event)) apply(event);
    },
    onFallbackPoll: refresh,
    onReconnect: refresh,
  }), [apply, refresh]);

  return {
    phase,
    deadline: phase === 'countdown' ? state.deadline : null,
    expectedDurationMs: state.expectedDurationMs,
    updateDeadline: phase === 'updating' ? state.updateDeadline : null,
    receivedAt: state.receivedAt,
    reload: reloadPage,
    realtime,
  };
}
