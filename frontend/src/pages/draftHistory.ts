/**
 * Undo and redo of an unsaved Graphic draft (#1780): snapshots of the draft value, kept only
 * on the client while the draft lives. A new step clears the redo branch; the history is bounded.
 * Committed changes never go through here; they use the checked server-side undo.
 */
export interface DraftHistory<T> {
  past: readonly T[];
  future: readonly T[];
}

export const DRAFT_HISTORY_LIMIT = 50;

export const emptyDraftHistory = <T>(): DraftHistory<T> => ({ past: [], future: [] });

/** Records the value before a step, as one logical step. */
export function recordDraftStep<T>(history: DraftHistory<T>, before: T, limit = DRAFT_HISTORY_LIMIT): DraftHistory<T> {
  return { past: [...history.past, before].slice(-limit), future: [] };
}

/** The previous value and the history after undoing, or null when there is nothing to undo. */
export function undoDraftStep<T>(history: DraftHistory<T>, current: T): { value: T; history: DraftHistory<T> } | null {
  if (!history.past.length) return null;
  return {
    value: history.past[history.past.length - 1],
    history: { past: history.past.slice(0, -1), future: [...history.future, current] },
  };
}

/** The next value and the history after redoing, or null when there is nothing to redo. */
export function redoDraftStep<T>(history: DraftHistory<T>, current: T): { value: T; history: DraftHistory<T> } | null {
  if (!history.future.length) return null;
  return {
    value: history.future[history.future.length - 1],
    history: { past: [...history.past, current], future: history.future.slice(0, -1) },
  };
}
