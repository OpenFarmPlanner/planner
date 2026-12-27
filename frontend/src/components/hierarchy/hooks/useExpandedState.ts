/**
 * Custom hook for managing expansion state. Generic over any row/node id
 * (string | number) — not tied to MUI DataGrid, so it can back any
 * expandable tree UI (DataGrid tree, Accordion-based grouping, etc.).
 */

import { useState, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { readStoredViewState, writeStoredViewState } from '../../../utils/viewStateStorage';

export const EXPANDED_STORAGE_PREFIX = 'hierarchyExpanded.';

export interface ExpandOptions {
  /** Temporary expansion (for example from a running search) that is never persisted. */
  transient?: boolean;
}

interface ExpansionState {
  key: string | undefined;
  persisted: Set<string | number>;
  hasPersisted: boolean;
  transient: Set<string | number>;
}

const fullKey = (storageKey: string | undefined): string | undefined => (
  storageKey ? `${EXPANDED_STORAGE_PREFIX}${storageKey}` : undefined
);

const validateExpandedRows = (value: unknown): Array<string | number> | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number');
};

const readStoredExpansionState = (storageKey?: string): ExpansionState => {
  const stored = readStoredViewState(fullKey(storageKey), validateExpandedRows);
  return {
    key: storageKey,
    persisted: new Set(stored ?? []),
    hasPersisted: stored !== undefined,
    transient: new Set(),
  };
};

export function useExpandedState(storageKey?: string) {
  const [state, setState] = useState<ExpansionState>(() => readStoredExpansionState(storageKey));

  // Reset synchronously when the storage key changes (e.g. project switch) so
  // the new key's state is loaded immediately and old rows are never written to it.
  if (state.key !== storageKey) {
    setState(readStoredExpansionState(storageKey));
  }

  const stateRef = useRef(state);
  const storageKeyRef = useRef(storageKey);
  useLayoutEffect(() => {
    stateRef.current = state;
    storageKeyRef.current = storageKey;
  }, [state, storageKey]);

  const getCurrentState = useCallback((): ExpansionState => {
    const key = storageKeyRef.current;
    return stateRef.current.key === key ? stateRef.current : readStoredExpansionState(key);
  }, []);

  const commit = useCallback((next: ExpansionState, persist: boolean): void => {
    if (persist) {
      writeStoredViewState(fullKey(next.key), Array.from(next.persisted));
    }
    stateRef.current = next;
    setState(next);
  }, []);

  const toggleExpand = useCallback((rowId: string | number) => {
    const current = getCurrentState();
    // Collapsing a row that was only opened temporarily (e.g. by search) hides
    // it without creating or mutating persisted state.
    if (current.transient.has(rowId)) {
      const nextTransient = new Set(current.transient);
      nextTransient.delete(rowId);
      let nextPersisted = current.persisted;
      let changedPersisted = false;
      if (current.persisted.has(rowId)) {
        nextPersisted = new Set(current.persisted);
        nextPersisted.delete(rowId);
        changedPersisted = true;
      }
      commit(
        {
          ...current,
          persisted: nextPersisted,
          hasPersisted: changedPersisted ? true : current.hasPersisted,
          transient: nextTransient,
        },
        changedPersisted,
      );
      return;
    }

    const nextPersisted = new Set(current.persisted);
    if (nextPersisted.has(rowId)) {
      nextPersisted.delete(rowId);
    } else {
      nextPersisted.add(rowId);
    }
    commit({ ...current, persisted: nextPersisted, hasPersisted: true }, true);
  }, [commit, getCurrentState]);

  const ensureExpanded = useCallback((rowId: string | number, options?: ExpandOptions) => {
    const current = getCurrentState();
    if (options?.transient) {
      if (current.persisted.has(rowId) || current.transient.has(rowId)) {
        return;
      }
      const nextTransient = new Set(current.transient);
      nextTransient.add(rowId);
      commit({ ...current, transient: nextTransient }, false);
      return;
    }

    const wasInTransient = current.transient.has(rowId);
    if (current.persisted.has(rowId) && !wasInTransient) {
      return;
    }
    const nextPersisted = new Set(current.persisted);
    nextPersisted.add(rowId);
    const nextTransient = wasInTransient ? new Set(current.transient) : current.transient;
    if (wasInTransient) {
      nextTransient.delete(rowId);
    }
    commit({ ...current, persisted: nextPersisted, hasPersisted: true, transient: nextTransient }, true);
  }, [commit, getCurrentState]);

  const collapse = useCallback((rowId: string | number, options?: ExpandOptions) => {
    const current = getCurrentState();
    if (options?.transient) {
      if (!current.transient.has(rowId)) {
        return;
      }
      const nextTransient = new Set(current.transient);
      nextTransient.delete(rowId);
      commit({ ...current, transient: nextTransient }, false);
      return;
    }

    const wasInTransient = current.transient.has(rowId);
    const wasInPersisted = current.persisted.has(rowId);
    if (!wasInTransient && !wasInPersisted) {
      return;
    }
    const nextTransient = wasInTransient ? new Set(current.transient) : current.transient;
    if (wasInTransient) {
      nextTransient.delete(rowId);
    }
    if (!wasInPersisted) {
      commit({ ...current, transient: nextTransient }, false);
      return;
    }
    const nextPersisted = new Set(current.persisted);
    nextPersisted.delete(rowId);
    commit({ ...current, persisted: nextPersisted, hasPersisted: true, transient: nextTransient }, true);
  }, [commit, getCurrentState]);

  const expandAll = useCallback((rowIds: (string | number)[]) => {
    const current = getCurrentState();
    commit(
      {
        key: current.key,
        persisted: new Set(rowIds),
        hasPersisted: true,
        transient: new Set(),
      },
      true,
    );
  }, [commit, getCurrentState]);

  const clearTransientExpanded = useCallback(() => {
    const current = getCurrentState();
    if (current.transient.size === 0) {
      return;
    }
    commit({ ...current, transient: new Set() }, false);
  }, [commit, getCurrentState]);

  const expandedRows = useMemo<Set<string | number>>(() => {
    if (state.transient.size === 0) {
      return state.persisted;
    }
    const merged = new Set(state.persisted);
    state.transient.forEach((id) => merged.add(id));
    return merged;
  }, [state.persisted, state.transient]);

  return {
    expandedRows,
    hasPersistedState: state.hasPersisted,
    toggleExpand,
    ensureExpanded,
    collapse,
    expandAll,
    clearTransientExpanded,
  };
}
