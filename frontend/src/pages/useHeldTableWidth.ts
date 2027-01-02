import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * Keeps a content-sized table at its full-list width while rows are hidden, so
 * it and the controls above it do not move with every typed letter.
 */
export function useHeldTableWidth(isHolding: boolean) {
  const [width, setWidth] = useState(0);
  const isHoldingRef = useRef(isHolding);
  useLayoutEffect(() => {
    isHoldingRef.current = isHolding;
  }, [isHolding]);

  const tableRef = useCallback((table: HTMLTableElement | null) => {
    if (!table || typeof ResizeObserver === 'undefined') return undefined;
    const remember = () => {
      if (!isHoldingRef.current) setWidth(table.getBoundingClientRect().width);
    };
    const observer = new ResizeObserver(remember);
    observer.observe(table);
    // The held width belongs to the old window size, so a resize drops it.
    const release = () => setWidth(isHoldingRef.current ? 0 : table.getBoundingClientRect().width);
    window.addEventListener('resize', release);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', release);
    };
  }, []);

  // A pixel value: a percentage would not count towards the fit-content width.
  return { tableRef, heldSx: isHolding && width ? { minWidth: width } : null };
}
