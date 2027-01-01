import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * For a detail pane with its own scroll area: starts it at the top when another
 * item is selected. The same item keeps the position, also when its object is
 * replaced or it is missing for a moment during a refetch.
 */
export function useScrollTopOnSelection(
  selectedId: number | null | undefined,
): RefObject<HTMLDivElement | null> {
  const paneRef = useRef<HTMLDivElement>(null);
  const shownIdRef = useRef(selectedId);

  useLayoutEffect(() => {
    if (selectedId === null || selectedId === undefined || selectedId === shownIdRef.current) return;
    shownIdRef.current = selectedId;
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [selectedId]);

  return paneRef;
}
