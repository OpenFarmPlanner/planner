interface RowSaveShortcutEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Ctrl/Cmd+Enter: saves the edited row from whichever cell has focus, selects included. */
export const isRowSaveEnterShortcut = (event: RowSaveShortcutEvent): boolean => (
  (event.ctrlKey || event.metaKey)
  && !event.altKey
  && !event.shiftKey
  && event.key === 'Enter'
);

/** The keys that save the edited row of an editable grid: Ctrl/Cmd+S and Ctrl/Cmd+Enter. */
export const isRowSaveShortcut = (event: RowSaveShortcutEvent): boolean => (
  ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's')
  || isRowSaveEnterShortcut(event)
);
