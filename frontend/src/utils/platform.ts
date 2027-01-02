/** True on macOS/iOS, where app shortcuts use ⌘ instead of Ctrl. */
export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const userAgentData = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData;
  const platform = userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** A click that adds to or drops from a multi-selection: Shift, or Ctrl (⌘ on Apple). */
export function isAdditiveClick(event: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): boolean {
  return Boolean(event.shiftKey || (isApplePlatform() ? event.metaKey : event.ctrlKey));
}

/** Ctrl on Windows/Linux, ⌘ on Apple platforms, with no other modifier pressed. */
export function isPrimaryModifierOnly(event: KeyboardEvent): boolean {
  if (event.altKey || event.shiftKey) {
    return false;
  }
  return isApplePlatform()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/**
 * The drawing-editor history shortcut of a key press (#1780): Ctrl/⌘+Z undoes, Ctrl/⌘+Y and
 * Ctrl/⌘+Shift+Z redo. Null for anything else, including Alt combinations.
 */
export function undoRedoShortcut(event: KeyboardEvent): 'undo' | 'redo' | null {
  const primary = isApplePlatform() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!primary || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && !event.shiftKey) return 'redo';
  return null;
}
