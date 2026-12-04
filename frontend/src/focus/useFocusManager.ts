import { useContext, useEffect } from 'react';
import type { RefObject } from 'react';
import { FocusManagerContext, type FocusManagerContextValue } from './focusManagerContext';

export function useFocusManager(): FocusManagerContextValue {
  const context = useContext(FocusManagerContext);
  if (!context) {
    throw new Error('useFocusManager must be used within a FocusManagerProvider');
  }
  return context;
}

interface UseFocusRegionOptions {
  label: string;
  order: number;
}

/** Registers `containerRef`'s element as an F6-reachable focus region for
 * as long as the calling component is mounted. Regions do not trap Tab:
 * Tab/Shift+Tab follow the page's native focus order across region
 * boundaries, and F6/Shift+F6 remain the explicit jump between regions. */
export function useFocusRegion(
  regionId: string,
  containerRef: RefObject<HTMLElement | null>,
  { label, order }: UseFocusRegionOptions,
): void {
  const { registerRegion } = useFocusManager();

  useEffect(() => {
    const container = containerRef.current;
    // Regions need to be focusable as a fallback landing target (e.g. one
    // with no focusable descendants yet). The visible region focus marker is
    // opt-in and only applied by FocusManager when it focuses the container.
    if (container && !container.hasAttribute('tabindex')) {
      container.tabIndex = -1;
    }
    container?.classList.add('ofp-focus-region');

    const clearVisibleFocusMarker = (): void => {
      if (container) {
        delete container.dataset.ofpFocusRegionVisible;
      }
    };
    container?.addEventListener('blur', clearVisibleFocusMarker);
    container?.addEventListener('pointerdown', clearVisibleFocusMarker);

    const unregisterRegion = registerRegion({ id: regionId, label, order, containerRef });
    return () => {
      clearVisibleFocusMarker();
      container?.removeEventListener('blur', clearVisibleFocusMarker);
      container?.removeEventListener('pointerdown', clearVisibleFocusMarker);
      unregisterRegion();
    };
    // containerRef is a stable ref object; re-registering on every render
    // would thrash the region map for no benefit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regionId, label, order, registerRegion]);
}
