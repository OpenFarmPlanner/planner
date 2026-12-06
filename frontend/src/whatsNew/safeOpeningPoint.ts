import { hasUnsavedWork } from '../hooks/unsavedWorkRegistry';

const OPEN_LAYER_SELECTOR = [
  '.MuiModal-root:not(.MuiModal-hidden)',
  '.MuiPopover-root',
  '[role="dialog"]',
  '[role="alertdialog"]',
].join(',');
const ACTIVE_EDIT_SELECTOR = '.MuiDataGrid-cell--editing, .MuiDataGrid-row--editing';

let pressedPointers = 0;
let trackingPointers = false;

function trackPointers(): void {
  if (trackingPointers || typeof window === 'undefined') return;
  trackingPointers = true;
  window.addEventListener('pointerdown', () => { pressedPointers += 1; }, true);
  const release = () => { pressedPointers = Math.max(0, pressedPointers - 1); };
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  window.addEventListener('blur', () => { pressedPointers = 0; });
}

trackPointers();

function isTyping(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element instanceof HTMLTextAreaElement) return true;
  return element instanceof HTMLInputElement && element.value !== '';
}

export function hasOpenAppLayer(): boolean {
  return Boolean(document.querySelector(OPEN_LAYER_SELECTOR));
}

/**
 * Whether an app-level overview may open now without interrupting the user:
 * no unsaved edits, drag, open dialog/menu or typing, and the tab is visible.
 */
export function isSafeAppOpeningPoint(): boolean {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return false;
  if (hasUnsavedWork() || pressedPointers > 0) return false;
  if (hasOpenAppLayer() || document.querySelector(ACTIVE_EDIT_SELECTOR)) return false;
  return !isTyping(document.activeElement);
}
