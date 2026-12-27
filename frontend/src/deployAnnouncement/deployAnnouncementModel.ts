import type { DeployAnnouncementPayload } from '../api/types';

/** What the shell shows: nothing, the warning countdown, the lock period, or the reload offer. */
export type DeployPhase = 'idle' | 'countdown' | 'updating' | 'updated';

/** Default expected update duration (4 min) when an older backend omits the field. */
export const DEFAULT_EXPECTED_DURATION_SECONDS = 240;

export interface DeployState {
  /**
   * When the countdown ends, on the monotonic `performance.now()` clock. The
   * server sends the seconds left, so a wrong device clock or a changed time
   * zone cannot skew it.
   */
  deadline: number | null;
  /** When the answer that set `deadline` or `updateDeadline` arrived, on the same clock. */
  receivedAt: number;
  /** The countdown has run out and the update is under way. */
  over: boolean;
  /** Whether the server currently reports writes locked (`maintenance_locked === true`). */
  maintenanceLocked: boolean;
  /** Expected total duration of the update lock in milliseconds. */
  expectedDurationMs: number;
  /**
   * When the expected update duration runs out, on the monotonic clock.
   * Derived from the server's `update_remaining_seconds` when locked, or from
   * `deadline + expectedDurationMs` when transitioning locally from countdown.
   */
  updateDeadline: number | null;
  /** The server runs another build than this tab AND writes are unlocked. */
  updateAvailable: boolean;
  /** Remembers that a differing server build was seen (including while still locked). */
  versionChanged: boolean;
  /** Remembers that a client with unknown build experienced an active update. */
  sawUpdate: boolean;
  serverVersion: string | null;
}

export const INITIAL_DEPLOY_STATE: DeployState = {
  deadline: null,
  receivedAt: 0,
  over: false,
  maintenanceLocked: false,
  expectedDurationMs: DEFAULT_EXPECTED_DURATION_SECONDS * 1000,
  updateDeadline: null,
  updateAvailable: false,
  versionChanged: false,
  sawUpdate: false,
  serverVersion: null,
};

const UNKNOWN_RELEASE = 'unknown';

export function isDeployAnnouncementPayload(value: unknown): value is DeployAnnouncementPayload {
  if (!value || typeof value !== 'object') return false;
  const {
    announcement,
    version,
    maintenance_locked: locked,
    expected_duration_seconds: duration,
    update_remaining_seconds: updateRemaining,
  } = value as Partial<DeployAnnouncementPayload>;
  if (typeof version !== 'string') return false;
  if (locked !== undefined && typeof locked !== 'boolean') return false;
  if (duration !== undefined && (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)) {
    return false;
  }
  if (
    updateRemaining !== undefined
    && updateRemaining !== null
    && (typeof updateRemaining !== 'number' || !Number.isFinite(updateRemaining) || updateRemaining < 0)
  ) {
    return false;
  }
  if (announcement === null) return true;
  return typeof announcement === 'object'
    && announcement !== undefined
    && typeof announcement.remaining_seconds === 'number'
    && Number.isFinite(announcement.remaining_seconds);
}

/** Whole seconds left until `deadline` (never negative). */
export function secondsUntil(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

/** The minutes the banner names: rounded up, so the last minute reads "1". */
export function countdownMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(seconds / 60));
}

/**
 * Folds one server answer into the state.
 *
 * The update counts as finished only when writes are NOT locked and the
 * server's version differs from this tab's build. While `maintenance_locked`
 * is true the tab stays in `updating` even if the server already answers with
 * the new version, the announcement expired, or there was no announcement. A
 * missing `maintenance_locked` field (older backend after rollback) counts as
 * unlocked. A tab whose own build is unknown (a development checkout) cannot
 * compare, so it takes the end of an active update as the signal instead.
 */
export function applyDeployPayload(
  state: DeployState,
  payload: DeployAnnouncementPayload,
  now: number,
  clientRelease: string,
): DeployState {
  const releaseKnown = clientRelease !== UNKNOWN_RELEASE;
  const locked = payload.maintenance_locked === true;
  const durationSeconds = payload.expected_duration_seconds ?? DEFAULT_EXPECTED_DURATION_SECONDS;
  const expectedDurationMs = Math.max(1000, durationSeconds * 1000);
  const versionDiffers = releaseKnown && payload.version !== clientRelease;
  const versionChanged = state.versionChanged || versionDiffers;
  const remaining = payload.announcement?.remaining_seconds ?? null;
  const over = remaining !== null && remaining <= 0;
  const countdownHadEnded = state.over || (state.deadline !== null && now >= state.deadline);
  const wasUpdating = state.sawUpdate || state.maintenanceLocked || countdownHadEnded;
  const sawUpdate = locked || over || (state.sawUpdate && (locked || over));
  const endedAfterUpdate = !releaseKnown && !locked && payload.announcement === null && wasUpdating;

  let updateDeadline: number | null = null;
  if (locked) {
    const updateRemaining = payload.update_remaining_seconds;
    if (typeof updateRemaining === 'number' && Number.isFinite(updateRemaining)) {
      updateDeadline = now + Math.max(0, updateRemaining) * 1000;
    } else if (state.updateDeadline !== null) {
      updateDeadline = state.updateDeadline;
    } else {
      updateDeadline = now + expectedDurationMs;
    }
  } else if (over) {
    updateDeadline = state.updateDeadline ?? now + expectedDurationMs;
  }

  return {
    deadline: remaining === null ? null : now + remaining * 1000,
    receivedAt: now,
    over,
    maintenanceLocked: locked,
    expectedDurationMs,
    updateDeadline,
    updateAvailable: !locked && (state.updateAvailable || versionChanged || endedAfterUpdate),
    versionChanged,
    sawUpdate: locked || sawUpdate,
    serverVersion: payload.version,
  };
}

export function derivePhase(state: DeployState): DeployPhase {
  if (state.maintenanceLocked) return 'updating';
  if (state.updateAvailable) return 'updated';
  if (state.deadline === null) return 'idle';
  return state.over ? 'updating' : 'countdown';
}

/** The state once the countdown for `deadline` has run out; unchanged if a newer one replaced it. */
export function markCountdownOver(state: DeployState, deadline: number): DeployState {
  if (state.deadline !== deadline || state.over) return state;
  return {
    ...state,
    over: true,
    sawUpdate: true,
    updateDeadline: state.updateDeadline ?? deadline + state.expectedDurationMs,
  };
}
