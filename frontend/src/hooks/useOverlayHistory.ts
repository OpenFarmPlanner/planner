import { useCallback, useEffect, useRef } from 'react';

import { createTransientId } from '../utils/transientId';
import { registerOverlayPopstateInterceptor } from './overlayHistoryPopstate';

interface UseOverlayHistoryOptions {
  open: boolean;
  /** Return false to keep the overlay and its Back entry open. */
  onClose: () => void | false;
  historyKey?: string;
  enabled?: boolean;
}

type HistoryState = Record<string, unknown>;

/** The same-URL history entry an open overlay pushed. */
interface OverlayEntry {
  key: string;
  id: string;
  /** Push order: a later entry sits above an earlier one. */
  order: number;
  /** The URL the entry was pushed over, before any page replaceState calls on it. */
  baseUrl: string;
  /** The entry's URL, following the page's replaceState calls on it. */
  url: string;
  /** The page's latest state written via replaceState without overlay markers. */
  latestState: HistoryState | null;
  /** Whether the page replaced the entry's state or URL while it was open. */
  replaced: boolean;
}

/** A closed overlay entry that may still sit in the browser's Forward stack. */
interface ClosedOverlayEntry {
  key: string;
  id: string;
  url: string;
}

const DEFAULT_OVERLAY_HISTORY_KEY = 'openFarmPlannerOverlay';
const MAX_CLOSED_ENTRIES = 100;

/** Entries leaving together in the next traversal, and what runs once it landed. */
interface PendingConsumption {
  entries: OverlayEntry[];
  afterLeaving: Array<() => void>;
}

const openEntries = new Set<OverlayEntry>();
const closedEntries = new Map<string, ClosedOverlayEntry>();
let nextEntryOrder = 0;
let pendingConsumption: PendingConsumption | null = null;
let guardedReplaceState: History['replaceState'] | null = null;
let restoreReplaceState: (() => void) | null = null;
let staleEntryInterceptorInstalled = false;
let lastStalePopStateEvent: PopStateEvent | null = null;

function getHistoryState(): HistoryState {
  const state = window.history.state;
  return state && typeof state === 'object' ? state as HistoryState : {};
}

function isCurrentEntry(entry: OverlayEntry): boolean {
  return getHistoryState()[entry.key] === entry.id;
}

function recordClosedEntry(entry: OverlayEntry): void {
  closedEntries.delete(entry.id);
  closedEntries.set(entry.id, {
    key: entry.key,
    id: entry.id,
    url: entry.url,
  });
  if (closedEntries.size > MAX_CLOSED_ENTRIES) {
    const oldestId = closedEntries.keys().next().value;
    if (oldestId !== undefined) {
      closedEntries.delete(oldestId);
    }
  }
}

function isStaleHistoryEntry(): boolean {
  const state = getHistoryState();
  const href = window.location.href;
  for (const closed of closedEntries.values()) {
    if (state[closed.key] !== closed.id || closed.url !== href) {
      continue;
    }
    const stillOpen = [...openEntries].some(
      (open) => open.key === closed.key && open.id === closed.id,
    );
    if (!stillOpen) {
      return true;
    }
  }
  return false;
}

/**
 * Browsers cannot drop Forward entries after Back/Cancel/Escape leaves them
 * behind. Bounce immediately back off a known closed overlay entry so Forward
 * never strands the user on a dead history stop (#2190).
 */
function handleStaleEntryPopState(event: PopStateEvent): void {
  if (!isStaleHistoryEntry()) {
    return;
  }
  lastStalePopStateEvent = event;
  event.stopImmediatePropagation();
  queueMicrotask(() => {
    if (lastStalePopStateEvent === event) {
      lastStalePopStateEvent = null;
    }
  });
  window.history.back();
}

function ensureStaleEntryInterceptor(): void {
  if (staleEntryInterceptorInstalled || typeof window === 'undefined') {
    return;
  }
  registerOverlayPopstateInterceptor(handleStaleEntryPopState);
  staleEntryInterceptorInstalled = true;
}

function topCurrentEntry(entries: Iterable<OverlayEntry>): OverlayEntry | null {
  let top: OverlayEntry | null = null;
  for (const entry of entries) {
    if (isCurrentEntry(entry) && (top === null || entry.order > top.order)) {
      top = entry;
    }
  }
  return top;
}

/**
 * Pages replace the current entry for their own URL state, and React Router's
 * `navigate(..., { replace: true })` writes a fresh state object. While an
 * overlay entry is current, the replacement keeps the overlay markers so the
 * overlay still recognises its entry and can consume it when it closes.
 */
function installReplaceStateGuard(): void {
  const history = window.history;
  if (guardedReplaceState !== null && history.replaceState === guardedReplaceState) {
    return;
  }
  const hadOwnReplaceState = Object.prototype.hasOwnProperty.call(history, 'replaceState');
  const nativeReplaceState = history.replaceState;
  const guarded: History['replaceState'] = (data, unused, url) => {
    const currentEntries = [...openEntries].filter(isCurrentEntry);
    const canKeepMarkers = data === null || data === undefined || (typeof data === 'object' && !Array.isArray(data));
    if (currentEntries.length === 0 || !canKeepMarkers) {
      nativeReplaceState.call(history, data, unused, url);
      return;
    }
    const cleanState = Object.fromEntries(
      Object.entries((data ?? {}) as HistoryState).filter(([key]) => !currentEntries.some((entry) => entry.key === key)),
    );
    const markers = Object.fromEntries(currentEntries.map((entry) => [entry.key, entry.id]));
    nativeReplaceState.call(history, { ...cleanState, ...markers }, unused, url);
    const owner = topCurrentEntry(currentEntries);
    if (owner !== null) {
      owner.url = window.location.href;
      owner.latestState = cleanState;
      owner.replaced = true;
    }
  };
  history.replaceState = guarded;
  guardedReplaceState = guarded;
  restoreReplaceState = () => {
    if (history.replaceState !== guarded) {
      return;
    }
    if (hadOwnReplaceState) {
      history.replaceState = nativeReplaceState;
    } else {
      Reflect.deleteProperty(history, 'replaceState');
    }
  };
}

function openEntry(key: string): OverlayEntry {
  ensureStaleEntryInterceptor();
  const url = window.location.href;
  const entry: OverlayEntry = {
    key,
    id: createTransientId(key),
    order: ++nextEntryOrder,
    baseUrl: url,
    url,
    latestState: null,
    replaced: false,
  };
  window.history.pushState({ ...getHistoryState(), [key]: entry.id }, '', url);
  openEntries.add(entry);
  installReplaceStateGuard();
  return entry;
}

/** Returns false for an entry that was already forgotten, e.g. taken along by an outer overlay. */
function forgetEntry(entry: OverlayEntry): boolean {
  const wasOpen = openEntries.delete(entry);
  if (openEntries.size === 0) {
    restoreReplaceState?.();
    restoreReplaceState = null;
    guardedReplaceState = null;
  }
  return wasOpen;
}

function canLeaveTogether(consumed: OverlayEntry[]): boolean {
  if (consumed.length === 0 || !consumed.every(isCurrentEntry)) {
    return false;
  }
  const lowestOrder = Math.min(...consumed.map((entry) => entry.order));
  const top = topCurrentEntry([...consumed, ...openEntries]);
  const coversStillOpenEntry = [...openEntries].some((entry) => entry.order > lowestOrder && isCurrentEntry(entry));
  return top !== null && consumed.includes(top) && !coversStillOpenEntry && top.url === window.location.href;
}

/**
 * When the page replaced the entries' state or URL, the entry the traversal
 * lands on gets the latest state and URL, and the router, which already shows
 * that URL, does not see the intermediate history step. `afterLeaving` runs
 * once the traversal landed and the router handled it, so a navigation it
 * starts pushes from the entry below the overlays.
 */
function leaveEntries(consumed: OverlayEntry[], afterLeaving: () => void): void {
  const consumedKeys = new Set(consumed.map((entry) => entry.key));
  const carried = consumed.some((entry) => entry.replaced)
    ? {
      state: Object.fromEntries(Object.entries(getHistoryState()).filter(([key]) => !consumedKeys.has(key))),
      url: window.location.href,
    }
    : null;

  let unregisterCarry = () => {};
  const finishLeaving = (): void => {
    unregisterCarry();
    window.removeEventListener('popstate', finishLeaving);
    queueMicrotask(afterLeaving);
  };
  // `installOverlayHistoryPopstateGuard()` registers its window listener before
  // React Router mounts, so AT_TARGET popstate registration order runs
  // `carryLatestState` first in real browsers (capture alone does not reorder
  // target-phase listeners on `window`).
  const carryLatestState = (event: PopStateEvent): void => {
    if (event === lastStalePopStateEvent || carried === null || consumed.some(isCurrentEntry)) {
      return;
    }
    event.stopImmediatePropagation();
    window.history.replaceState(carried.state, '', carried.url);
    finishLeaving();
  };
  unregisterCarry = registerOverlayPopstateInterceptor(carryLatestState);
  window.addEventListener('popstate', finishLeaving);

  consumed.forEach(recordClosedEntry);
  if (consumed.length === 1) {
    window.history.back();
  } else {
    window.history.go(-consumed.length);
  }
}

/**
 * Overlays closing together (a step inside a dialog and the dialog itself)
 * leave in one traversal, but only while their entries are the topmost ones,
 * so this never steps over an entry another overlay or the page added.
 */
function flushConsumption(): void {
  const { entries, afterLeaving } = pendingConsumption ?? { entries: [], afterLeaving: [] };
  pendingConsumption = null;
  const runAfterLeaving = (): void => afterLeaving.forEach((action) => action());
  if (canLeaveTogether(entries)) {
    leaveEntries(entries, runAfterLeaving);
  } else {
    runAfterLeaving();
  }
}

function consumeEntries(entries: OverlayEntry[], afterLeaving?: () => void): void {
  if (pendingConsumption === null) {
    pendingConsumption = { entries: [], afterLeaving: [] };
    queueMicrotask(flushConsumption);
  }
  pendingConsumption.entries.push(...entries);
  if (afterLeaving !== undefined) {
    pendingConsumption.afterLeaving.push(afterLeaving);
  }
}

export function useOverlayHistory({
  open,
  onClose,
  historyKey = DEFAULT_OVERLAY_HISTORY_KEY,
  enabled = true,
}: UseOverlayHistoryOptions): (action: () => void) => void {
  const entryRef = useRef<OverlayEntry | null>(null);
  const closingFromHistoryRef = useRef(false);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const releaseEntry = useCallback((): OverlayEntry | null => {
    const entry = entryRef.current;
    entryRef.current = null;
    return entry !== null && forgetEntry(entry) ? entry : null;
  }, []);

  const pushOverlayEntry = useCallback((): void => {
    if (typeof window === 'undefined' || entryRef.current !== null) {
      return;
    }
    entryRef.current = openEntry(historyKey);
  }, [historyKey]);

  useEffect(() => {
    // A pending `open=true` passive effect can flush inside React's `popstate`
    // DiscreteEventPriority microtask after `handlePopState` released the entry
    // and before `open=false` commits. Re-pushing here would strand a new entry
    // because the subsequent cleanup skips consumption while closingFromHistoryRef is set.
    if (open && enabled && !closingFromHistoryRef.current) {
      pushOverlayEntry();
    }
  });

  useEffect(() => {
    if (!open || !enabled || typeof window === 'undefined') {
      releaseEntry();
      return undefined;
    }

    pushOverlayEntry();

    const handlePopState = (event: PopStateEvent): void => {
      if (event === lastStalePopStateEvent) {
        return;
      }
      const entry = entryRef.current;
      if (entry === null || isCurrentEntry(entry)) {
        return;
      }
      const shouldCarry = entry.replaced && window.location.href === entry.baseUrl;
      closingFromHistoryRef.current = true;
      const releasedEntry = releaseEntry();
      if (releasedEntry === null) {
        closingFromHistoryRef.current = false;
        return;
      }
      if (shouldCarry) {
        event.stopImmediatePropagation();
        window.history.replaceState(entry.latestState ?? {}, '', entry.url);
      }
      if (onCloseRef.current() === false) {
        pushOverlayEntry();
      } else {
        recordClosedEntry(releasedEntry);
      }
      queueMicrotask(() => {
        closingFromHistoryRef.current = false;
      });
    };

    const unregisterPopState = registerOverlayPopstateInterceptor(handlePopState);

    return () => {
      unregisterPopState();
      const entry = releaseEntry();
      if (entry !== null && !closingFromHistoryRef.current && isCurrentEntry(entry)) {
        consumeEntries([entry]);
      }
    };
  }, [enabled, historyKey, open, pushOverlayEntry, releaseEntry]);

  // A new route would strand the overlay's same-URL history entry behind it,
  // together with the entries of overlays stacked on this one (a step inside
  // a dialog), so they all leave before the action runs.
  return useCallback((action: () => void): void => {
    const entry = entryRef.current !== null && isCurrentEntry(entryRef.current) ? releaseEntry() : null;
    if (entry === null) {
      action();
      return;
    }
    const stackedEntries = [...openEntries].filter((open) => open.order > entry.order && isCurrentEntry(open));
    stackedEntries.forEach(forgetEntry);
    consumeEntries([entry, ...stackedEntries], action);
  }, [releaseEntry]);
}
