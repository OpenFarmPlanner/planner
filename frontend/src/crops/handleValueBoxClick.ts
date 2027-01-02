import type { MouseEvent } from 'react';

/**
 * Selects the visually hidden radio of a clickable value box, as a native
 * `<label>` would: the focus moves to it, so the arrow keys and Tab continue
 * from the clicked row. Links and buttons inside the value keep their own job.
 */
export function handleValueBoxClick(
  event: MouseEvent<HTMLElement>,
  { disabled, checked, onSelect }: { disabled: boolean; checked: boolean; onSelect: () => void },
): void {
  if (disabled) return;
  if (event.target instanceof Element && event.target.closest('a, input, button')) return;
  event.currentTarget.querySelector<HTMLInputElement>('input[type="radio"]')?.focus({ preventScroll: true });
  if (!checked) onSelect();
}
