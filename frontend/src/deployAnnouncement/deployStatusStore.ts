import { useSyncExternalStore } from 'react';
import type { DeployPhase } from './deployAnnouncementModel';

/**
 * Shared live snapshot of the deploy/write-lock status (#3155).
 *
 * Bridges the shell's deploy banner controller with:
 * - `httpClient` / `unavailableRetry` / `errors` (extending safe-read retries
 *   and showing the waiting text while an update is known to run), and
 * - refused-save alerts/dialogs (switching to "you can save now" once unlocked).
 */
export interface DeployStatusSnapshot {
  phase: DeployPhase;
  maintenanceLocked: boolean;
  /** Incremented each time a known lock ends (true -> false). */
  unlockSeq: number;
  /** True while the tab knows a deploy update is actively running. */
  updateInProgress: boolean;
  /** Number of safe reads currently waiting out a 502/503/504 during a known update. */
  waitingReadCount: number;
}

const INITIAL_SNAPSHOT: DeployStatusSnapshot = {
  phase: 'idle',
  maintenanceLocked: false,
  unlockSeq: 0,
  updateInProgress: false,
  waitingReadCount: 0,
};

let snapshot: DeployStatusSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();
const refusalListeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((listener) => listener());
}

export function getDeployStatus(): DeployStatusSnapshot {
  return snapshot;
}

/** Whether the shell or deploy announcement currently knows an update is running. */
export function isKnownUpdateInProgress(): boolean {
  return snapshot.updateInProgress;
}

export function subscribeDeployStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDeployStatus(): DeployStatusSnapshot {
  return useSyncExternalStore(subscribeDeployStatus, getDeployStatus, getDeployStatus);
}

/**
 * Publishes the deploy banner's current phase and lock state.
 * Increments `unlockSeq` whenever a known lock ends (`true -> false`).
 */
export function publishDeployStatus(next: {
  phase: DeployPhase;
  maintenanceLocked: boolean;
}): void {
  const unlocked = snapshot.maintenanceLocked && !next.maintenanceLocked;
  const updateInProgress = next.phase === 'updating' || next.maintenanceLocked;
  const unlockSeq = unlocked ? snapshot.unlockSeq + 1 : snapshot.unlockSeq;
  if (
    snapshot.phase === next.phase
    && snapshot.maintenanceLocked === next.maintenanceLocked
    && snapshot.updateInProgress === updateInProgress
    && snapshot.unlockSeq === unlockSeq
  ) {
    return;
  }
  snapshot = {
    ...snapshot,
    phase: next.phase,
    maintenanceLocked: next.maintenanceLocked,
    updateInProgress,
    unlockSeq,
  };
  emit();
}

/**
 * Records that an HTTP request just received a 503 `write_locked` or
 * `maintenance` refusal from the deploy gate.
 *
 * Marks `maintenanceLocked` so a subsequent unlock advances `unlockSeq` and
 * wakes listeners (the deploy banner refreshes immediately). Does NOT set
 * `updateInProgress` by itself when the shell has not announced an update,
 * keeping standalone HTTP retry behavior bounded when no update is tracked.
 */
export function noteMaintenanceRefusal(): void {
  if (!snapshot.maintenanceLocked) {
    snapshot = {
      ...snapshot,
      maintenanceLocked: true,
    };
    emit();
  }
  refusalListeners.forEach((listener) => listener());
}

/** Subscribes to immediate 503 gate refusal notifications (used by `useDeployAnnouncement`). */
export function subscribeMaintenanceRefusal(listener: () => void): () => void {
  refusalListeners.add(listener);
  return () => {
    refusalListeners.delete(listener);
  };
}

/** Tracks a safe read that is currently waiting for the backend to answer after an update. */
export function beginWaitingRead(): void {
  snapshot = { ...snapshot, waitingReadCount: snapshot.waitingReadCount + 1 };
  emit();
}

export function endWaitingRead(): void {
  if (snapshot.waitingReadCount <= 0) return;
  snapshot = { ...snapshot, waitingReadCount: snapshot.waitingReadCount - 1 };
  emit();
}

/** Clears all state and listeners (for unit tests). */
export function resetDeployStatusStore(): void {
  snapshot = INITIAL_SNAPSHOT;
  listeners.clear();
  refusalListeners.clear();
}
