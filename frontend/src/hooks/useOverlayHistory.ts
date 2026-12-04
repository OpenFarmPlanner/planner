import { useCallback, useEffect, useRef } from 'react';

import { createTransientId } from '../utils/transientId';

interface UseOverlayHistoryOptions {
  open: boolean;
  onClose: () => void;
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
  /** The entry's URL, following the page's replaceState calls on it. */
  url: string;
  /** Whether the page replaced the entry's state or URL while it was open. */
  replaced: boolean;
}

const DEFAULT_OVERLAY_HISTORY_KEY = 'openFarmPlannerOverlay';

const openEntries = new Set<OverlayEntry>();
let nextEntryOrder = 0;
let pendingConsumption: OverlayEntry[] | null = null;
let guardedReplaceState: History['replaceState'] | null = null;
let restoreReplaceState: (() => void) | null = null;

function getHistoryState(): HistoryState {
  const state = window.history.state;
  return state && typeof state === 'object' ? state as HistoryState : {};
}

function isCurrentEntry(entry: OverlayEntry): boolean {
  return getHistoryState()[entry.key] === entry.id;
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
    const markers = Object.fromEntries(currentEntries.map((entry) => [entry.key, entry.id]));
    nativeReplaceState.call(history, { ...(data ?? {}) as HistoryState, ...markers }, unused, url);
    const owner = topCurrentEntry(currentEntries);
    if (owner !== null) {
      owner.url = window.location.href;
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
  const entry: OverlayEntry = {
    key,
    id: createTransientId(key),
    order: ++nextEntryOrder,
    url: window.location.href,
    replaced: false,
  };
  window.history.pushState({ ...getHistoryState(), [key]: entry.id }, '', entry.url);
  openEntries.add(entry);
  installReplaceStateGuard();
  return entry;
}

function forgetEntry(entry: OverlayEntry): void {
  openEntries.delete(entry);
  if (openEntries.size === 0) {
    restoreReplaceState?.();
    restoreReplaceState = null;
    guardedReplaceState = null;
  }
}

/**
 * Overlays closing together (a step inside a dialog and the dialog itself)
 * leave in one traversal, but only while their entries are the topmost ones,
 * so this never steps over an entry another overlay or the page added. When
 * the page replaced their state or URL, the entry the traversal lands on gets
 * the latest state and URL, and the router, which already shows that URL,
 * does not see the intermediate history step.
 */
function flushConsumption(): void {
  const consumed = pendingConsumption ?? [];
  pendingConsumption = null;
  if (consumed.length === 0 || !consumed.every(isCurrentEntry)) {
    return;
  }
  const lowestOrder = Math.min(...consumed.map((entry) => entry.order));
  const top = topCurrentEntry([...consumed, ...openEntries]);
  const coversStillOpenEntry = [...openEntries].some((entry) => entry.order > lowestOrder && isCurrentEntry(entry));
  if (top === null || !consumed.includes(top) || coversStillOpenEntry || top.url !== window.location.href) {
    return;
  }

  if (consumed.some((entry) => entry.replaced)) {
    const consumedKeys = new Set(consumed.map((entry) => entry.key));
    const carriedState = Object.fromEntries(
      Object.entries(getHistoryState()).filter(([key]) => !consumedKeys.has(key)),
    );
    const carriedUrl = window.location.href;
    window.addEventListener('popstate', (event) => {
      if (consumed.some(isCurrentEntry)) {
        return;
      }
      event.stopImmediatePropagation();
      window.history.replaceState(carriedState, '', carriedUrl);
    }, { capture: true, once: true });
  }

  if (consumed.length === 1) {
    window.history.back();
  } else {
    window.history.go(-consumed.length);
  }
}

function consumeEntry(entry: OverlayEntry): void {
  if (pendingConsumption === null) {
    pendingConsumption = [];
    queueMicrotask(flushConsumption);
  }
  pendingConsumption.push(entry);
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
    if (entry !== null) {
      forgetEntry(entry);
    }
    return entry;
  }, []);

  const pushOverlayEntry = useCallback((): void => {
    if (typeof window === 'undefined' || entryRef.current !== null) {
      return;
    }
    entryRef.current = openEntry(historyKey);
  }, [historyKey]);

  useEffect(() => {
    if (open && enabled) {
      pushOverlayEntry();
    }
  });

  useEffect(() => {
    if (!open || !enabled || typeof window === 'undefined') {
      releaseEntry();
      return undefined;
    }

    pushOverlayEntry();

    const handlePopState = (): void => {
      const entry = entryRef.current;
      if (entry === null || isCurrentEntry(entry)) {
        return;
      }
      closingFromHistoryRef.current = true;
      releaseEntry();
      onCloseRef.current();
      queueMicrotask(() => {
        closingFromHistoryRef.current = false;
      });
    };

    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      const entry = releaseEntry();
      if (entry !== null && !closingFromHistoryRef.current && isCurrentEntry(entry)) {
        consumeEntry(entry);
      }
    };
  }, [enabled, historyKey, open, pushOverlayEntry, releaseEntry]);

  // A new route would strand the overlay's same-URL history entry behind it.
  return useCallback((action: () => void): void => {
    const entry = entryRef.current;
    if (entry === null || !isCurrentEntry(entry)) {
      action();
      return;
    }
    releaseEntry();
    window.addEventListener('popstate', () => queueMicrotask(action), { once: true });
    window.history.back();
  }, [releaseEntry]);
}
