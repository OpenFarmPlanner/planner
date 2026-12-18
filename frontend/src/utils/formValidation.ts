export interface InvalidFieldTarget {
  /** Interactive control that receives keyboard focus. */
  focusTarget: HTMLElement | null;
  /** Optional field container scrolled into view (defaults to focusTarget). */
  scrollTarget?: HTMLElement | null;
}

/**
 * Scrolls the first invalid field into view and moves keyboard focus to it (#2711).
 * Pass entries in visual order; falsy entries are skipped so callers can map
 * validation flags directly to field targets.
 */
export function focusFirstInvalidField(
  targets: readonly (InvalidFieldTarget | HTMLElement | null | undefined | false)[],
): boolean {
  for (const entry of targets) {
    if (!entry) continue;
    const focusTarget = entry instanceof HTMLElement ? entry : entry.focusTarget;
    const scrollTarget = (entry instanceof HTMLElement ? entry : entry.scrollTarget) ?? focusTarget;
    if (!focusTarget && !scrollTarget) continue;
    if (scrollTarget && typeof scrollTarget.scrollIntoView === 'function') {
      scrollTarget.scrollIntoView({ block: 'nearest' });
    }
    focusTarget?.focus({ preventScroll: true });
    return true;
  }
  return false;
}
