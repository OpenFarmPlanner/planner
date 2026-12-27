// The spreadsheet edit model shared by every inline-editing grid (desktop):
// a single click only selects, editing starts by double click, Enter, F2 or
// typing, and a single click on an editable cell brings up the edit hint
// until the user once started an edit. Attempting to edit a locked cell
// always explains why in a bubble (never retired per account). Touch and
// narrow layouts keep tap-to-edit. See docs/datagrid-architecture.md
// ("Spreadsheet edit model").
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type React from 'react';
import { GridRowModes } from '@mui/x-data-grid';
import type { GridCellParams, GridRowId, GridValidRowModel } from '@mui/x-data-grid';
import {
  isSpreadsheetPrintableKey,
  useSpreadsheetEditStarter,
  type SpreadsheetEditTrigger,
} from './keyboardEditing';
import { EDIT_CELL_FOCUS_TARGET_SELECTOR } from './keyboardNavigation';
import { handleEditableCellClick } from './handlers';
import { EDITABLE_CELL_CLASS } from './styles';
import { useEditHint, type EditHintControls } from './useEditHint';
import {
  useLockedCellReason,
  type CellLockReason,
  type LockedCellReasonControls,
} from './useLockedCellReason';
import { shouldCancelActiveRowEditOnEscape } from './domEventTargets';

type SpreadsheetEditStarterParams<Row extends GridValidRowModel> = Parameters<typeof useSpreadsheetEditStarter<Row>>[0];

interface UseSpreadsheetCellEditingParams<Row extends GridValidRowModel>
  extends SpreadsheetEditStarterParams<Row> {
  /**
   * Desktop (fine pointer, wide layout): the spreadsheet model. Otherwise a
   * tap on an editable cell starts editing, unchanged from before.
   */
  spreadsheetMode: boolean;
  /** Cells in rows like hierarchy groups never trigger the edit hint. */
  isHintEligible?: (params: GridCellParams<Row>) => boolean;
  /**
   * Explains why a locked cell cannot be edited when the user tries to edit it
   * (double click, tablet tap, Enter, F2, or typing). Returning null means the
   * cell has no lock bubble.
   */
  getLockedCellReason?: (params: GridCellParams<Row>) => CellLockReason | null;
  /**
   * Cancels an active row edit when Escape is pressed after focus has left the
   * edited row (for example, after clicking blank space following a rejected
   * save). The listener is attached only while at least one row is in edit mode.
   */
  onCancelRowEdit?: (rowId: GridRowId) => void;
  /** Container wrapping this grid, used to distinguish in-row editors from unrelated ones. */
  gridContainerRef?: React.RefObject<HTMLElement | null>;
}

export interface SpreadsheetCellEditing<Row extends GridValidRowModel> {
  /** Returns true when the click started editing (touch mode only). */
  handleCellClick: (params: GridCellParams<Row>, event?: React.MouseEvent) => boolean;
  handleCellDoubleClick: (params: GridCellParams<Row>, event: React.MouseEvent) => void;
  /** Handles F2, Enter and typing on a view-mode cell; returns true when handled. */
  handleCellKeyDown: (params: GridCellParams<Row>, event: React.KeyboardEvent) => boolean;
  getEditableCellClassName: (params: GridCellParams<Row>) => string;
  editHint: EditHintControls;
  lockedCellReason: LockedCellReasonControls;
}

// A double click begins with a lone click; waiting out the usual
// double-click interval keeps the hint from flashing up (and using up one of
// its displays) right before the double click starts the edit.
export const EDIT_HINT_DELAY_MS = 500;

const CONTROL_INSIDE_CELL_SELECTOR = 'a[href], button, input, select, textarea, [role="button"], [role="menuitem"]';

// A press on a control inside the cell (expand toggle, row actions) belongs
// to that control. The cell element itself is excluded: the focused cell
// carries tabindex="0" and must still count as a cell.
export const isOnControlInsideCell = (event: React.SyntheticEvent): boolean => {
  const { target, currentTarget } = event;
  if (!(target instanceof Element) || !(currentTarget instanceof Node)) {
    return false;
  }
  const control = target.closest(CONTROL_INSIDE_CELL_SELECTOR);
  return control !== null && control !== currentTarget && currentTarget.contains(control);
};

// `detail` counts the clicks of one gesture: 1 is a lone click, 2 the second
// half of a double click, 0 a click synthesized from the keyboard.
const isLoneMouseClick = (event: React.MouseEvent): boolean => {
  const pointerType = (event.nativeEvent as PointerEvent | undefined)?.pointerType;
  return event.detail === 1 && event.button === 0 && (!pointerType || pointerType === 'mouse');
};

const isEditorTarget = (event: React.KeyboardEvent): boolean => {
  const target = event.target;
  return target instanceof HTMLElement && Boolean(target.closest(EDIT_CELL_FOCUS_TARGET_SELECTOR));
};

const isLockedCellEditKey = (event: React.KeyboardEvent): boolean => {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }
  if (event.key === 'F2') {
    return true;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    return true;
  }
  return isSpreadsheetPrintableKey(event);
};

export function useSpreadsheetCellEditing<Row extends GridValidRowModel>({
  spreadsheetMode,
  isHintEligible,
  getLockedCellReason,
  onEditStarted,
  onCancelRowEdit,
  gridContainerRef,
  ...starterParams
}: UseSpreadsheetCellEditingParams<Row>): SpreadsheetCellEditing<Row> {
  const editHint = useEditHint();
  const lockedCellReason = useLockedCellReason();
  const { markEdited, requestHint, close: closeEditHint } = editHint;
  const { show: showLockedReason, close: closeLockedReason } = lockedCellReason;
  const pendingHintTimerRef = useRef<number | null>(null);
  const { apiRef, rowModesModel, setRowModesModel, isCellEditable } = starterParams;

  const editingRowIds = useMemo<GridRowId[]>(
    () => Object.entries(rowModesModel)
      .filter(([, mode]) => mode.mode === GridRowModes.Edit)
      .map(([rowId]) => rowId),
    [rowModesModel],
  );

  useEffect(() => {
    if (!onCancelRowEdit || editingRowIds.length === 0) {
      return undefined;
    }

    const handleEscape = (event: KeyboardEvent): void => {
      if (!shouldCancelActiveRowEditOnEscape(event, {
        editingRowIds,
        gridContainer: gridContainerRef?.current,
      })) {
        return;
      }

      event.preventDefault();
      for (const rowId of editingRowIds) {
        onCancelRowEdit(rowId);
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [editingRowIds, gridContainerRef, onCancelRowEdit]);

  const cancelPendingHint = useCallback((): void => {
    if (pendingHintTimerRef.current !== null) {
      window.clearTimeout(pendingHintTimerRef.current);
      pendingHintTimerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingHint, [cancelPendingHint]);

  const resolveCellAnchor = useCallback((
    params: GridCellParams<Row>,
    event?: React.SyntheticEvent,
  ): HTMLElement | null => {
    if (event?.currentTarget instanceof HTMLElement) {
      return event.currentTarget;
    }
    return apiRef.current?.getCellElement?.(params.id, params.field) ?? null;
  }, [apiRef]);

  const tryShowLockedReason = useCallback((
    params: GridCellParams<Row>,
    event?: React.SyntheticEvent,
  ): boolean => {
    const detail = getLockedCellReason?.(params);
    if (!detail?.reason) {
      return false;
    }
    const anchor = resolveCellAnchor(params, event);
    if (!anchor) {
      return false;
    }
    cancelPendingHint();
    closeEditHint();
    showLockedReason(anchor, detail);
    return true;
  }, [cancelPendingHint, closeEditHint, getLockedCellReason, resolveCellAnchor, showLockedReason]);

  const handleEditStarted = useCallback((params: GridCellParams<Row>, trigger: SpreadsheetEditTrigger): void => {
    cancelPendingHint();
    closeLockedReason();
    markEdited();
    onEditStarted?.(params, trigger);
  }, [cancelPendingHint, closeLockedReason, markEdited, onEditStarted]);

  const starter = useSpreadsheetEditStarter<Row>({
    ...starterParams,
    onEditStarted: handleEditStarted,
  });
  const { canStartEdit } = starter;

  const handleCellClick = useCallback((params: GridCellParams<Row>, event?: React.MouseEvent): boolean => {
    if (!spreadsheetMode) {
      if (event && isOnControlInsideCell(event)) {
        return false;
      }
      const isRowEditing = rowModesModel[params.id]?.mode === GridRowModes.Edit;
      const isEditableNow = Boolean(params.isEditable) && (isCellEditable?.(params) ?? true)
        && (apiRef.current?.isCellEditable?.(params as GridCellParams) ?? true);
      if (!isEditableNow) {
        tryShowLockedReason(params, event);
        return false;
      }
      closeLockedReason();
      const startsEdit = !isRowEditing;
      handleEditableCellClick(params, rowModesModel, setRowModesModel);
      return startsEdit;
    }

    const isHintCandidate = event !== undefined
      && isLoneMouseClick(event)
      && !isOnControlInsideCell(event)
      && canStartEdit(params)
      && (isHintEligible?.(params) ?? true);
    cancelPendingHint();
    if (isHintCandidate && event.currentTarget instanceof HTMLElement) {
      // Captured now: React clears `currentTarget` once the handler returns.
      const cellElement = event.currentTarget;
      pendingHintTimerRef.current = window.setTimeout(() => {
        pendingHintTimerRef.current = null;
        if (cellElement.isConnected) {
          closeLockedReason();
          requestHint(cellElement);
        }
      }, EDIT_HINT_DELAY_MS);
    }
    return false;
  }, [
    apiRef,
    cancelPendingHint,
    canStartEdit,
    closeLockedReason,
    isCellEditable,
    isHintEligible,
    requestHint,
    rowModesModel,
    setRowModesModel,
    spreadsheetMode,
    tryShowLockedReason,
  ]);

  const handleCellDoubleClick = useCallback((params: GridCellParams<Row>, event: React.MouseEvent): void => {
    if (!spreadsheetMode) {
      return;
    }
    cancelPendingHint();
    // Whatever the double click does not start, MUI must not start either:
    // a double click on a button inside the cell (expand toggle, row
    // actions) belongs to that button.
    (event as React.MouseEvent & { defaultMuiPrevented?: boolean }).defaultMuiPrevented = true;
    if (isOnControlInsideCell(event)) {
      return;
    }
    if (!starter.startEditFromDoubleClick(params, event) && event.button === 0) {
      tryShowLockedReason(params, event);
    }
  }, [cancelPendingHint, spreadsheetMode, starter, tryShowLockedReason]);

  const handleCellKeyDown = useCallback((params: GridCellParams<Row>, event: React.KeyboardEvent): boolean => {
    cancelPendingHint();
    if (
      starter.startEditFromF2(params, event)
      || starter.startEditFromEnter(params, event)
      || starter.startEditFromPrintableKey(params, event)
    ) {
      return true;
    }
    if (isLockedCellEditKey(event) && !isOnControlInsideCell(event) && !isEditorTarget(event)) {
      if (tryShowLockedReason(params, event)) {
        event.preventDefault();
        event.stopPropagation();
        (event as React.KeyboardEvent & { defaultMuiPrevented?: boolean }).defaultMuiPrevented = true;
        return true;
      }
    }
    return false;
  }, [cancelPendingHint, starter, tryShowLockedReason]);

  const getEditableCellClassName = useCallback((params: GridCellParams<Row>): string => (
    spreadsheetMode && params.isEditable && (isCellEditable?.(params) ?? true) ? EDITABLE_CELL_CLASS : ''
  ), [isCellEditable, spreadsheetMode]);

  return {
    handleCellClick,
    handleCellDoubleClick,
    handleCellKeyDown,
    getEditableCellClassName,
    editHint,
    lockedCellReason,
  };
}
