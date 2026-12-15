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

interface EditCellState {
  isProcessingProps?: boolean;
}

/** The part of MUI's edit-row state the shortcut save needs: `apiRef.current.state.editRows`. */
export type EditRowsSnapshot = Record<string, Record<string, EditCellState> | undefined> | undefined;

/**
 * True while MUI still pre-processes a changed cell of the row. MUI's
 * stopRowEditMode ignores a row in that state, so a save triggered in the same
 * keystroke that committed an option (an open dropdown list accepts it first)
 * would be lost.
 */
export const isRowEditProcessing = (editRows: EditRowsSnapshot, rowId: string | number): boolean =>
  Object.values(editRows?.[String(rowId)] ?? {}).some((cell) => cell.isProcessingProps);

const SETTLE_POLL_LIMIT_MS = 1000;

/**
 * Runs `save` right away, or, while the row's pending cell edit is still being
 * processed, as soon as it has settled (bounded, so a stuck edit cannot hold
 * the save back for good).
 */
export const runWhenRowEditSettled = (
  isProcessing: () => boolean,
  save: () => void | Promise<void>,
): Promise<void> => {
  if (!isProcessing()) {
    return Promise.resolve(save());
  }
  const deadline = Date.now() + SETTLE_POLL_LIMIT_MS;
  return new Promise<void>((resolve, reject) => {
    const poll = (): void => {
      if (isProcessing() && Date.now() < deadline) {
        setTimeout(poll, 0);
        return;
      }
      Promise.resolve().then(save).then(resolve, reject);
    };
    setTimeout(poll, 0);
  });
};
