import { useEffect, type RefObject } from 'react';

/**
 * Moves the focus to `input` once a deliberate command asked for it. A command
 * from a context menu waits until the menu, whose focus trap holds the focus,
 * has closed. Selection alone never takes the focus (#1776).
 */
export function useFocusAfterMenu(input: RefObject<HTMLInputElement | null>, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const started = performance.now();
    let frame = 0;
    const attempt = () => {
      if (document.querySelector('[role="menu"]') && performance.now() - started < 1000) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      input.current?.focus();
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [active, input]);
}
