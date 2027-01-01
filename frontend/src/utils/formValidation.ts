/** Server limit of descriptions and other short free texts (`MAX_FREE_TEXT_LENGTH`, #1252). */
export const MAX_FREE_TEXT_LENGTH = 10_000;

/** Whether a free text exceeds the server limit, counted in code points like the backend. */
export function exceedsFreeTextLimit(value: string | null | undefined): boolean {
  return Array.from(value ?? '').length > MAX_FREE_TEXT_LENGTH;
}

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

export const INVALID_CANDIDATE_SELECTOR = [
  '[aria-invalid="true"]',
  '[data-entry-invalid="true"]',
  '.Mui-error input:not([type="hidden"]):not(:disabled)',
  '.Mui-error textarea:not(:disabled)',
  '.Mui-error select:not(:disabled)',
  '.Mui-error [role="combobox"]',
].join(', ');

const FOCUSABLE_CONTROL_SELECTOR = [
  'input:not([type="hidden"]):not(:disabled)',
  'textarea:not(:disabled)',
  'select:not(:disabled)',
  '[role="combobox"]:not([aria-disabled="true"])',
  'button:not(:disabled)',
  '[tabindex="0"]',
].join(', ');

/**
 * Finds the first invalid control in DOM visual order inside `root` (#2711).
 * When an invalid marker sits on a container (e.g. a chip group or sync row),
 * focus moves to the first interactive control inside that container while the
 * container itself is scrolled into view.
 */
export function findFirstInvalidControl(root: HTMLElement | null): InvalidFieldTarget | null {
  if (!root) return null;
  const candidate = root.querySelector<HTMLElement>(INVALID_CANDIDATE_SELECTOR);
  if (!candidate) return null;
  const focusTarget = candidate.matches(FOCUSABLE_CONTROL_SELECTOR)
    ? candidate
    : candidate.querySelector<HTMLElement>(FOCUSABLE_CONTROL_SELECTOR);
  const scrollTarget = candidate.closest<HTMLElement>(
    '[data-invalid-scroll-target], .MuiFormControl-root, [data-testid="timing-window-row"], [data-entry-focus]',
  ) ?? focusTarget ?? candidate;
  return { focusTarget: focusTarget ?? candidate, scrollTarget };
}

