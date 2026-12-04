import { useCallback, useEffect, useRef, useState } from 'react';
import { GridRowModes } from '@mui/x-data-grid';
import type { GridApi, GridRowId, GridRowModesModel } from '@mui/x-data-grid';
import type { RefObject } from 'react';
import { getTabbableBeyond } from '../../../focus/focusableElements';
import { focusKeyboardNavigableCell } from '../keyboardNavigation';

interface CellLocation {
  id: GridRowId;
  field: string;
}

interface PendingBoundaryTabExit {
  cell: CellLocation;
  direction: 1 | -1;
}

interface UseBoundaryTabExitParams {
  gridApiRef: RefObject<GridApi | null>;
  rowModesModel: GridRowModesModel;
}

/** Whether the user left focus where the committed row had it: on that row,
 * or nowhere (the edit input unmounted and nothing took focus). A click or
 * keypress elsewhere while the row was saving wins over the Tab. */
function isFocusStillOnRow(root: HTMLElement, rowId: GridRowId): boolean {
  const activeElement = root.ownerDocument.activeElement;
  if (!activeElement || activeElement === root.ownerDocument.body) {
    return true;
  }
  return root.contains(activeElement)
    && activeElement.closest('[role="row"][data-id]')?.getAttribute('data-id') === String(rowId);
}

/**
 * Tab on the dataset's last editable cell (Shift+Tab on its first) has no
 * further cell to move to: the grid commits the row there and, once that
 * commit has rendered, this hook hands focus to the control after (or before)
 * the table — what the browser's own Tab would reach. A failed commit keeps
 * the row in edit mode and never requests the exit. Inside a modal the move
 * stays within it; at the page's edge focus stays on the committed cell.
 * Request the exit with the saved row's id: a created row's save replaces
 * its temporary id with the server's.
 */
export function useBoundaryTabExit({
  gridApiRef,
  rowModesModel,
}: UseBoundaryTabExitParams): (cell: CellLocation, direction: 1 | -1) => void {
  const pendingExitRef = useRef<PendingBoundaryTabExit | null>(null);
  const [exitRequestCount, setExitRequestCount] = useState(0);

  useEffect(() => {
    const pendingExit = pendingExitRef.current;
    if (!pendingExit || rowModesModel[pendingExit.cell.id]?.mode === GridRowModes.Edit) {
      return;
    }
    pendingExitRef.current = null;

    const api = gridApiRef.current;
    const root = api?.rootElementRef?.current;
    if (!root || !isFocusStillOnRow(root, pendingExit.cell.id)) {
      return;
    }

    const target = getTabbableBeyond(root, pendingExit.direction);
    if (target) {
      target.focus();
      return;
    }
    focusKeyboardNavigableCell({ api, cell: pendingExit.cell });
  }, [exitRequestCount, gridApiRef, rowModesModel]);

  return useCallback((cell: CellLocation, direction: 1 | -1): void => {
    pendingExitRef.current = { cell, direction };
    setExitRequestCount((count) => count + 1);
  }, []);
}
