import type { DeployAnnouncementPayload } from '../api/types';

/** What the shell shows: nothing, the warning countdown, the lock period, or the reload offer. */
export type DeployPhase = 'idle' | 'countdown' | 'updating' | 'updated';

export interface DeployState {
  /**
   * When the countdown ends, on the monotonic `performance.now()` clock. The
   * server sends the seconds left, so a wrong device clock or a changed time
   * zone cannot skew it.
   */
  deadline: number | null;
  /** When the answer that set `deadline` arrived, on the same clock. */
  receivedAt: number;
  /** The countdown has run out and the update is under way. */
  over: boolean;
  /** The server runs another build than this tab: the update has been installed. */
  updateAvailable: boolean;
  serverVersion: string | null;
}

export const INITIAL_DEPLOY_STATE: DeployState = {
  deadline: null,
  receivedAt: 0,
  over: false,
  updateAvailable: false,
  serverVersion: null,
};

const UNKNOWN_RELEASE = 'unknown';

export function isDeployAnnouncementPayload(value: unknown): value is DeployAnnouncementPayload {
  if (!value || typeof value !== 'object') return false;
  const { announcement, version } = value as Partial<DeployAnnouncementPayload>;
  if (typeof version !== 'string') return false;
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
 * The update counts as installed when the server's version differs from this
 * tab's build. A tab whose own build is unknown (a development checkout)
 * cannot compare, so it takes the end of an announcement whose countdown had
 * run out as the signal instead.
 */
export function applyDeployPayload(
  state: DeployState,
  payload: DeployAnnouncementPayload,
  now: number,
  clientRelease: string,
): DeployState {
  const releaseKnown = clientRelease !== UNKNOWN_RELEASE;
  const versionDiffers = releaseKnown && payload.version !== clientRelease;
  const countdownHadEnded = state.over || (state.deadline !== null && now >= state.deadline);
  const endedAfterCountdown = !releaseKnown && payload.announcement === null && countdownHadEnded;
  const remaining = payload.announcement?.remaining_seconds ?? null;
  return {
    deadline: remaining === null ? null : now + remaining * 1000,
    receivedAt: now,
    over: remaining !== null && remaining <= 0,
    updateAvailable: state.updateAvailable || versionDiffers || endedAfterCountdown,
    serverVersion: payload.version,
  };
}

export function derivePhase(state: DeployState): DeployPhase {
  if (state.updateAvailable) return 'updated';
  if (state.deadline === null) return 'idle';
  return state.over ? 'updating' : 'countdown';
}

/** The state once the countdown for `deadline` has run out; unchanged if a newer one replaced it. */
export function markCountdownOver(state: DeployState, deadline: number): DeployState {
  return state.deadline === deadline && !state.over ? { ...state, over: true } : state;
}
