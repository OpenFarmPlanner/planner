import { useCallback, useEffect, useState, type MouseEvent, type RefObject } from 'react';
import { readStoredViewState, writeStoredViewState } from '../utils/viewStateStorage';

/**
 * The user's last choice on a large screen, once per browser. The spelling is
 * depended on by tabs that are already open across a deploy - do not rename it.
 */
const SIDEBAR_COLLAPSED_STORAGE_KEY = 'openfarmplanner.sidebarCollapsed';

/** Narrower screens always start collapsed; large ones restore the stored choice. */
function initialCollapsed(collapsedForBreakpoint: boolean): boolean {
  return collapsedForBreakpoint || (readStoredViewState(
    SIDEBAR_COLLAPSED_STORAGE_KEY,
    (value) => (typeof value === 'boolean' ? value : undefined),
  ) ?? false);
}

/** Anything the user could have meant to click, rather than the sidebar itself. */
const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, [role="button"], [role="link"], [tabindex]';

interface UseCollapsibleSidebarOptions {
  /** True below the large breakpoint, where the stored choice is neither read nor written. */
  collapsedForBreakpoint: boolean;
  expandButtonRef: RefObject<HTMLButtonElement | null>;
  collapseButtonRef: RefObject<HTMLButtonElement | null>;
}

export interface CollapsibleSidebar {
  collapsed: boolean;
  toggle: () => void;
  /** Expands again when the user clicks the collapsed rail itself, not an item in it. */
  handleBackgroundClick: (event: MouseEvent<HTMLElement>) => void;
}

/**
 * Whether the navigation sidebar is collapsed, and the one place that writes
 * that preference to browser storage - it used to be written from three.
 */
export function useCollapsibleSidebar({
  collapsedForBreakpoint,
  expandButtonRef,
  collapseButtonRef,
}: UseCollapsibleSidebarOptions): CollapsibleSidebar {
  // Read in the initial state so a stored choice does not flash the other state first.
  const [collapsed, setCollapsed] = useState(() => initialCollapsed(collapsedForBreakpoint));

  useEffect(() => {
    setCollapsed(initialCollapsed(collapsedForBreakpoint));
  }, [collapsedForBreakpoint]);

  const storeChoice = useCallback((next: boolean): void => {
    if (!collapsedForBreakpoint) {
      writeStoredViewState(SIDEBAR_COLLAPSED_STORAGE_KEY, next);
    }
  }, [collapsedForBreakpoint]);

  const toggle = useCallback((): void => {
    setCollapsed((previous) => {
      const next = !previous;
      storeChoice(next);
      // Transfer focus to the counterpart button so keyboard users don't lose their position
      requestAnimationFrame(() => {
        if (next) {
          expandButtonRef.current?.focus();
        } else {
          collapseButtonRef.current?.focus();
        }
      });
      return next;
    });
  }, [collapseButtonRef, expandButtonRef, storeChoice]);

  const handleBackgroundClick = useCallback((event: MouseEvent<HTMLElement>): void => {
    if (!collapsed) {
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    if (target.closest(INTERACTIVE_SELECTOR)) {
      return;
    }
    setCollapsed(false);
    storeChoice(false);
  }, [collapsed, storeChoice]);

  return { collapsed, toggle, handleBackgroundClick };
}
