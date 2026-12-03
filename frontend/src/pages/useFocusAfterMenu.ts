import { useEffect, type RefObject } from 'react';

/**
 * Moves the focus to `input` once a deliberate command asked for it. A command
 * from a context menu waits until the menu, whose focus trap holds the focus,
 * has closed. Selection alone never takes the focus (#1776).
 */
export function useFocusAfterMenu(input: RefObject<HTMLElement | null>, active: boolean, fallback?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!active) return;
    const started = performance.now();
    let frame = 0;
    const attempt = () => {
      if (document.querySelector('[role="menu"]') && performance.now() - started < 1000) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      const target = input.current;
      (fallback && !target?.getClientRects().length ? fallback.current : target)?.focus();
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [active, input, fallback]);
}
