import { useCallback, useRef } from "react";
import { GridRowModes } from "@mui/x-data-grid";
import type {
  GridCellParams,
  GridColDef,
  GridRowId,
  GridRowModesModel,
} from "@mui/x-data-grid";
import {
  focusKeyboardNavigableCell,
  getDatasetEdgeKeyboardNavigationTarget,
  getKeyboardNavigationTarget,
  getPagingKeyboardNavigationTarget,
} from "../../data-grid/keyboardNavigation";
import {
  useSpreadsheetCellEditing,
  type SpreadsheetCellEditing,
} from "../../data-grid/useSpreadsheetCellEditing";
import type { CellLockReason } from "../../data-grid/useLockedCellReason";
import { isComboboxInteractionTarget } from "../../data-grid/domEventTargets";
import { isSelectEditMenuInternalCloseTarget } from "../../data-grid/selectEditMenuClose";
import {
  isRowEditProcessing,
  isRowSaveEnterShortcut,
  runWhenRowEditSettled,
  type EditRowsSnapshot,
} from "../../data-grid/rowSaveShortcut";
import { getTabbableBeyond, getTabbableNeighbour } from "../../../focus/focusableElements";
import type { HierarchyRow } from "../utils/types";

type HierarchyKeyboardEvent = React.KeyboardEvent & {
  defaultMuiPrevented?: boolean;
};

interface HierarchyGridKeyboardApi {
  getAllRowIds?: () => GridRowId[];
  getCellElement?: (id: GridRowId, field: string) => HTMLElement | null;
  getCellParams?: (id: GridRowId, field: string) => GridCellParams<HierarchyRow>;
  getRowIndexRelativeToVisibleRows?: (id: GridRowId) => number;
  getVisibleColumns?: () => GridColDef<HierarchyRow>[];
  isCellEditable?: (params: GridCellParams<HierarchyRow>) => boolean;
  rootElementRef?: { current: HTMLElement | null };
  scrollToIndexes?: (indexes: { rowIndex?: number; colIndex?: number }) => void;
  setCellFocus?: (id: GridRowId, field: string) => void;
  state?: { editRows?: EditRowsSnapshot };
  setEditCellValue?: (params: { id: GridRowId; field: string; value: unknown }) => Promise<boolean> | boolean | void;
  stopRowEditMode?: (params: { id: GridRowId }) => void;
}

interface UseHierarchyGridKeyboardParams {
  columns: GridColDef<HierarchyRow>[];
  discardRowEdit: (rowId: GridRowId) => void;
  deferCrossRowEditOnClick?: boolean;
  gridApiRef: {
    current?: HierarchyGridKeyboardApi | null;
  };
  isCellFocusable: (row: HierarchyRow, field: string) => boolean;
  isCellEditable?: (params: { row: HierarchyRow; field: string }) => boolean;
  getLockedCellReason?: (params: GridCellParams<HierarchyRow>) => CellLockReason | null;
  isHierarchyCellAction: (params: GridCellParams<HierarchyRow>) => boolean;
  /** True while a new row's create request runs; it takes no edit until then. */
  isSavingNewRow?: (rowId: GridRowId) => boolean;
  notesEditor: {
    handleOpen: (rowId: GridRowId, field: string) => void;
  };
  openContextMenuForRow: (
    row: HierarchyRow,
    mouseX: number,
    mouseY: number,
    origin?: HTMLElement | null,
  ) => void;
  rememberFocusedField: (field: string) => void;
  rememberRowSnapshot: (rowId: GridRowId) => void;
  // Ensures the target row's page is loaded (paging the continuous-scroll
  // row window when needed) before running `action` — see
  // FieldsBedsHierarchy.tsx's `runAfterRowVisibleOnPage`. Used for Home/End/
  // PageUp/PageDown, which can jump beyond the hierarchy's currently
  // mounted internal row window.
  runAfterRowVisible: (rowId: GridRowId, action: () => void) => void;
  // How many rows currently fit in the grid's visible scroll viewport —
  // the PageUp/PageDown step size. See
  // `getViewportRowPageSize` in `keyboardNavigation.ts` for why this is
  // measured from the DOM rather than MUI's own apiRef method.
  getViewportRowPageSize: () => number;
  rowModesModel: GridRowModesModel;
  rows: readonly HierarchyRow[];
  rowsById: Map<string, HierarchyRow>;
  selectRow: (rowId: GridRowId) => void;
  setRowModesModel: React.Dispatch<React.SetStateAction<GridRowModesModel>>;
  setTreeActive: (active: boolean) => void;
  /** Desktop spreadsheet edit model; see useSpreadsheetCellEditing. */
  spreadsheetMode: boolean;
  // Ends a row's edit session the same way clicking outside the grid does:
  // MUI's real stopRowEditMode never reaches processRowUpdate for a row with
  // an empty required "name" cell (the column's preProcessEditCellProps
  // marks it errored, and MUI silently refuses to exit edit mode for a row
  // with an errored cell), so this pre-checks for that instead of calling
  // stopRowEditMode directly.
  /**
   * Called when Tab on the last cell or Shift+Tab on the first cell crosses
   * the edge of an editing row. Return true when the edit stays open: focus
   * moved to an active error banner action, without re-sending the save, or
   * to an invalid cell.
   */
  onRejectedRowEdgeTab?: (rowId: GridRowId, field: string) => boolean;
  /**
   * Called on an explicit Enter or Ctrl/Cmd+Enter submit in an edited row.
   * Return true when the row has no name or an invalid value so it stays in
   * edit mode with that error instead of being dropped or blocked silently.
   */
  onInvalidRowSubmit?: (rowId: GridRowId, field: string) => boolean;
  /**
   * Called before Tab or a click moves to another cell of the edited row
   * (`fromField` is unknown for a click). Return true to keep the focus in an
   * invalid cell and report it.
   */
  holdInvalidEditCell?: (rowId: GridRowId, fromField: string | undefined, toField: string) => boolean;
  /** Reports an invalid value of the edited row; true when there is one. */
  reportInvalidEditRow?: (rowId: GridRowId) => boolean;
  /** Returns false when an invalid value keeps the row in edit mode. */
  stopEditingRow: (rowId: GridRowId) => boolean | void;
  tableWrapperRef?: React.RefObject<HTMLElement | null>;
  toggleExpand: (rowId: GridRowId) => void;
}

interface UseHierarchyGridKeyboardResult {
  handleCellClick: (
    params: GridCellParams<HierarchyRow>,
    event?: React.MouseEvent<HTMLElement> & { defaultMuiPrevented?: boolean },
  ) => void;
  handleCellKeyDown: (
    params: GridCellParams<HierarchyRow>,
    event: React.KeyboardEvent,
  ) => void;
  /** Keydown on the table wrapper: Tab leaving a column header's controls. */
  handleHeaderControlTab: (event: React.KeyboardEvent) => void;
  cellEditing: SpreadsheetCellEditing<HierarchyRow>;
}

const isRowEditing = (rowModesModel: GridRowModesModel, rowId: GridRowId): boolean =>
  rowModesModel[rowId]?.mode === GridRowModes.Edit;

const getEditingRowId = (rowModesModel: GridRowModesModel): string | undefined =>
  Object.entries(rowModesModel).find(([, mode]) => mode.mode === GridRowModes.Edit)?.[0];

const isEditOrDeleteKey = (event: HierarchyKeyboardEvent): boolean => (
  !event.ctrlKey
  && !event.metaKey
  && !event.altKey
  && (event.key.length === 1 || ["Enter", "F2", "Delete", "Backspace"].includes(event.key))
);

const shouldSuppressModifiedPrintableViewEdit = (
  event: HierarchyKeyboardEvent,
  rowModesModel: GridRowModesModel,
  rowId: GridRowId,
): boolean => (
  event.key.length === 1
  && event.altKey
  && !isRowEditing(rowModesModel, rowId)
);

export function useHierarchyGridKeyboard({
  columns,
  discardRowEdit,
  deferCrossRowEditOnClick = false,
  gridApiRef,
  isCellFocusable,
  isCellEditable: isCellEditableProp,
  getLockedCellReason,
  isHierarchyCellAction,
  isSavingNewRow,
  notesEditor,
  getViewportRowPageSize,
  openContextMenuForRow,
  rememberFocusedField,
  rememberRowSnapshot,
  runAfterRowVisible,
  rowModesModel,
  rows,
  rowsById,
  selectRow,
  setRowModesModel,
  setTreeActive,
  spreadsheetMode,
  onRejectedRowEdgeTab,
  onInvalidRowSubmit,
  holdInvalidEditCell,
  reportInvalidEditRow,
  stopEditingRow,
  tableWrapperRef,
  toggleExpand,
}: UseHierarchyGridKeyboardParams): UseHierarchyGridKeyboardResult {
  const cellEditing = useSpreadsheetCellEditing<HierarchyRow>({
    spreadsheetMode,
    apiRef: gridApiRef,
    rowModesModel,
    setRowModesModel,
    onCancelRowEdit: discardRowEdit,
    gridContainerRef: tableWrapperRef,
    isCellEditable: (params) => {
      if (!params.isEditable || isSavingNewRow?.(params.id)) {
        return false;
      }
      if (!params.row || !('type' in params.row)) {
        return true;
      }
      if (params.field === "notes") {
        return false;
      }
      return isCellEditableProp
        ? isCellEditableProp(params)
        : isCellFocusable(params.row, params.field);
    },
    getLockedCellReason,
    onBeforeEdit: (params) => {
      rememberFocusedField(params.field);
      rememberRowSnapshot(params.id);
      selectRow(params.id);
      setTreeActive(true);
    },
    // Standort and Parzelle rows group the tree; the hint is for bed-level data entry.
    isHintEligible: (params) => params.row?.type === "bed",
  });

  const rowShortcutSaveInFlightRef = useRef(new Set<string>());
  const saveRowFromShortcut = useCallback((rowId: GridRowId, field: string): void => {
    const rowKey = String(rowId);
    if (rowShortcutSaveInFlightRef.current.has(rowKey)) {
      return;
    }
    rowShortcutSaveInFlightRef.current.add(rowKey);
    gridApiRef.current?.getCellElement?.(rowId, field)?.focus({ preventScroll: true });
    void runWhenRowEditSettled(
      () => isRowEditProcessing(gridApiRef.current?.state?.editRows, rowId),
      () => {
        if (onInvalidRowSubmit?.(rowId, field)) {
          return;
        }
        stopEditingRow(rowId);
      },
    ).finally(() => {
      rowShortcutSaveInFlightRef.current.delete(rowKey);
    });
  }, [gridApiRef, onInvalidRowSubmit, stopEditingRow]);

  const navigateCell = useCallback((
    params: GridCellParams<HierarchyRow>,
    event: HierarchyKeyboardEvent,
  ): boolean => {
    const editMode = isRowEditing(rowModesModel, params.id);
    if (
      (editMode && event.key !== "Tab")
      || event.altKey
      || event.ctrlKey
      || event.metaKey
    ) {
      return false;
    }

    const direction = event.key === "ArrowLeft" || event.shiftKey ? -1 : 1;
    const isExcludedInEdit = editMode && isCellEditableProp
      ? (cellParams: GridCellParams<HierarchyRow>): boolean => (
        cellParams.field !== "notes" && !isCellEditableProp(cellParams)
      )
      : undefined;
    const target = event.key === "Tab" || event.key === "ArrowLeft" || event.key === "ArrowRight"
      ? getKeyboardNavigationTarget<HierarchyRow>({
        api: gridApiRef.current,
        columns,
        current: { id: params.id, field: params.field },
        direction,
        isActionCell: isHierarchyCellAction,
        isExcludedCell: isExcludedInEdit,
        rows,
        wrapRows: event.key === "Tab" && !editMode,
      })
      : null;

    if (editMode && event.key === "Tab" && (target
      ? holdInvalidEditCell?.(params.id, params.field, target.field)
      : onRejectedRowEdgeTab?.(params.id, params.field))) {
      event.preventDefault();
      event.stopPropagation();
      event.defaultMuiPrevented = true;
      return true;
    }
    if (!target) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    event.defaultMuiPrevented = true;
    rememberFocusedField(target.field);
    selectRow(target.id);
    setTreeActive(true);
    if (editMode) {
      setRowModesModel((previousModel) => ({
        ...previousModel,
        [target.id]: { mode: GridRowModes.Edit, fieldToFocus: target.field },
      }));
    }
    focusKeyboardNavigableCell<HierarchyRow>({
      api: gridApiRef.current,
      cell: target,
      focusEditInput: editMode,
    });
    return true;
  }, [
    columns,
    gridApiRef,
    holdInvalidEditCell,
    isCellEditableProp,
    isHierarchyCellAction,
    onRejectedRowEdgeTab,
    rememberFocusedField,
    rowModesModel,
    rows,
    selectRow,
    setRowModesModel,
    setTreeActive,
  ]);

  // Ctrl/Shift+Home, Ctrl/Shift+End, and PageUp/PageDown resolved against the
  // complete loaded hierarchy (`rows`), not the grid's currently mounted
  // internal row window — see docs/keyboard-architecture.md,
  // "Continuous-scroll paging". Bare Home/End are left to MUI's default
  // handling: they only move within the current row, which is always
  // already visible.
  const navigateEdgeOrPage = useCallback((
    params: GridCellParams<HierarchyRow>,
    event: HierarchyKeyboardEvent,
  ): boolean => {
    if (isRowEditing(rowModesModel, params.id) || event.altKey) {
      return false;
    }

    const isEdgeKey = event.key === "Home" || event.key === "End";
    const isPagingKey = event.key === "PageUp" || event.key === "PageDown";
    if (!isPagingKey && (!isEdgeKey || !(event.ctrlKey || event.metaKey || event.shiftKey))) {
      return false;
    }

    const target = isEdgeKey
      ? getDatasetEdgeKeyboardNavigationTarget<HierarchyRow>({
        api: gridApiRef.current,
        columns,
        edge: event.key === "Home" ? "first" : "last",
        isActionCell: isHierarchyCellAction,
        rows,
      })
      : getPagingKeyboardNavigationTarget<HierarchyRow>({
        api: gridApiRef.current,
        columns,
        current: { id: params.id, field: params.field },
        direction: event.key === "PageDown" ? 1 : -1,
        isActionCell: isHierarchyCellAction,
        pageSize: getViewportRowPageSize(),
        rows,
      });

    // Taken over even when there is nowhere left to go: at the dataset edge
    // MUI's own handling would resolve the key against its mounted page and
    // jump focus to a row this grid doesn't have rendered, losing focus
    // entirely. Standing still is also what a spreadsheet does there.
    event.preventDefault();
    event.stopPropagation();
    event.defaultMuiPrevented = true;
    if (!target) {
      return true;
    }

    rememberFocusedField(target.field);
    selectRow(target.id);
    setTreeActive(true);
    runAfterRowVisible(target.id, () => {
      focusKeyboardNavigableCell<HierarchyRow>({
        api: gridApiRef.current,
        cell: target,
      });
    });
    return true;
  }, [
    columns,
    getViewportRowPageSize,
    gridApiRef,
    isHierarchyCellAction,
    rememberFocusedField,
    rowModesModel,
    rows,
    runAfterRowVisible,
    selectRow,
    setTreeActive,
  ]);

  const handleCellClick = useCallback((
    params: GridCellParams<HierarchyRow>,
    event?: React.MouseEvent<HTMLElement> & { defaultMuiPrevented?: boolean },
  ): void => {
    const stayInEditedRow = (): void => {
      event?.preventDefault();
      event?.stopPropagation();
      if (event) {
        event.defaultMuiPrevented = true;
      }
    };
    const editingRowKey = getEditingRowId(rowModesModel);
    const editingRowId = editingRowKey === undefined
      ? undefined
      : rowsById.get(editingRowKey)?.id ?? editingRowKey;
    const isChangingEditedRow = editingRowId !== undefined && String(editingRowId) !== String(params.id);
    const isFocusable = isCellFocusable(params.row, params.field);
    if (editingRowId !== undefined && !isChangingEditedRow
      && holdInvalidEditCell?.(editingRowId, undefined, params.field)) {
      stayInEditedRow();
      return;
    }
    if (!isFocusable) {
      if (isChangingEditedRow) {
        reportInvalidEditRow?.(editingRowId);
      }
      stayInEditedRow();
      return;
    }

    if (isChangingEditedRow && stopEditingRow(editingRowId) === false) {
      stayInEditedRow();
      return;
    }

    rememberFocusedField(params.field);
    rememberRowSnapshot(params.id);
    selectRow(params.id);
    setTreeActive(true);
    if (params.isEditable && (isCellEditableProp?.(params) ?? true) && isRowEditing(rowModesModel, params.id)) {
      setRowModesModel((previousModel) => ({
        ...previousModel,
        [params.id]: { mode: GridRowModes.Edit, fieldToFocus: params.field },
      }));
      focusKeyboardNavigableCell<HierarchyRow>({
        api: gridApiRef.current,
        cell: { id: params.id, field: params.field },
        focusEditInput: true,
      });
      return;
    }
    if (isChangingEditedRow && deferCrossRowEditOnClick && !spreadsheetMode) {
      return;
    }
    cellEditing.handleCellClick(params, event);
  }, [
    cellEditing,
    deferCrossRowEditOnClick,
    gridApiRef,
    holdInvalidEditCell,
    isCellEditableProp,
    isCellFocusable,
    reportInvalidEditRow,
    rememberFocusedField,
    rememberRowSnapshot,
    rowModesModel,
    rowsById,
    selectRow,
    setRowModesModel,
    setTreeActive,
    spreadsheetMode,
    stopEditingRow,
  ]);

  const handleCellKeyDown = useCallback((
    params: GridCellParams<HierarchyRow>,
    event: React.KeyboardEvent,
  ): void => {
    const keyboardEvent = event as HierarchyKeyboardEvent;
    rememberFocusedField(params.field);

    // Keys typed on while a new row is still being created go nowhere: an
    // edit started now would be lost or create the row a second time.
    if (isSavingNewRow?.(params.id) && isEditOrDeleteKey(keyboardEvent)) {
      keyboardEvent.preventDefault();
      keyboardEvent.stopPropagation();
      keyboardEvent.defaultMuiPrevented = true;
      return;
    }

    if (
      keyboardEvent.key === "Tab"
      || keyboardEvent.key === "ArrowLeft"
      || keyboardEvent.key === "ArrowRight"
    ) {
      if (navigateCell(params, keyboardEvent)) {
        return;
      }
    }

    if (
      keyboardEvent.key === "Home"
      || keyboardEvent.key === "End"
      || keyboardEvent.key === "PageUp"
      || keyboardEvent.key === "PageDown"
    ) {
      if (navigateEdgeOrPage(params, keyboardEvent)) {
        return;
      }
    }

    // Pressing Ctrl/Cmd on its own is no focus change, but MUI would move the
    // grid focus to this cell and with it the focus out of an open option list,
    // dropping the highlighted option the shortcut is about to accept.
    if (
      (keyboardEvent.key === "Control" || keyboardEvent.key === "Meta")
      && isRowEditing(rowModesModel, params.id)
      && isSelectEditMenuInternalCloseTarget(keyboardEvent)
    ) {
      keyboardEvent.defaultMuiPrevented = true;
      return;
    }

    if (keyboardEvent.key === "Escape" && isRowEditing(rowModesModel, params.id)) {
      keyboardEvent.preventDefault();
      keyboardEvent.defaultMuiPrevented = true;
      discardRowEdit(params.id);
      return;
    }

    // Ctrl/Cmd+Enter saves the edited row from any editor, selects included,
    // through the same path as clicking outside (incomplete drafts keep their
    // dialog, a rejected save keeps the row in edit mode). MUI would treat it
    // as a plain Enter and move on to the cell below. From an open option
    // list the select has just accepted the highlighted option, so the save
    // waits until MUI has processed that value (see runWhenRowEditSettled).
    if (isRowSaveEnterShortcut(keyboardEvent) && isRowEditing(rowModesModel, params.id)) {
      keyboardEvent.preventDefault();
      keyboardEvent.defaultMuiPrevented = true;
      if (!keyboardEvent.repeat) {
        saveRowFromShortcut(params.id, params.field);
      }
      return;
    }

    // Enter on a closed select editor opens its menu (the Select's own
    // handler); it must not also save the row, as in EditableDataGrid.
    if (
      keyboardEvent.key === "Enter"
      && !keyboardEvent.shiftKey
      && !keyboardEvent.ctrlKey
      && !keyboardEvent.metaKey
      && !keyboardEvent.altKey
      && isRowEditing(rowModesModel, params.id)
      && isComboboxInteractionTarget(keyboardEvent.target)
    ) {
      keyboardEvent.defaultMuiPrevented = true;
      return;
    }

    if (
      params.field === "notes"
      && (keyboardEvent.key === "Enter"
        || keyboardEvent.key === " "
        || keyboardEvent.key === "Spacebar")
    ) {
      keyboardEvent.preventDefault();
      keyboardEvent.stopPropagation();
      keyboardEvent.defaultMuiPrevented = true;
      notesEditor.handleOpen(params.id, "notes");
      return;
    }

    if (
      keyboardEvent.key === "Enter"
      && !keyboardEvent.shiftKey
      && !keyboardEvent.ctrlKey
      && !keyboardEvent.metaKey
      && !keyboardEvent.altKey
      && !keyboardEvent.nativeEvent?.isComposing
      && isRowEditing(rowModesModel, params.id)
      && !isSelectEditMenuInternalCloseTarget(keyboardEvent)
      && onInvalidRowSubmit?.(params.id, params.field)
    ) {
      keyboardEvent.preventDefault();
      keyboardEvent.stopPropagation();
      keyboardEvent.defaultMuiPrevented = true;
      return;
    }

    if (
      (keyboardEvent.key === " " || keyboardEvent.key === "Spacebar")
      && params.field !== "notes"
      && !isRowEditing(rowModesModel, params.id)
    ) {
      keyboardEvent.preventDefault();
      keyboardEvent.defaultMuiPrevented = true;
      const row = params.row as HierarchyRow;
      if ((row.type === "location" || row.type === "field") && row.hasChildren) {
        toggleExpand(params.id);
      }
      return;
    }

    if (
      (keyboardEvent.key === "ArrowDown" || keyboardEvent.key === "ArrowUp")
      && !isRowEditing(rowModesModel, params.id)
    ) {
      keyboardEvent.defaultMuiPrevented = true;
    }

    if (cellEditing.handleCellKeyDown(params, keyboardEvent)) {
      return;
    }

    if (shouldSuppressModifiedPrintableViewEdit(keyboardEvent, rowModesModel, params.id)) {
      keyboardEvent.defaultMuiPrevented = true;
    }

    if (keyboardEvent.key === "ContextMenu" || (keyboardEvent.shiftKey && keyboardEvent.key === "F10")) {
      keyboardEvent.preventDefault();
      keyboardEvent.stopPropagation();
      const targetRow = rows.find((row) => row.id === params.id);
      if (targetRow) {
        const targetElement = keyboardEvent.currentTarget as HTMLElement;
        const rect = targetElement.getBoundingClientRect();
        openContextMenuForRow(
          targetRow,
          rect.left + Math.min(240, rect.width),
          rect.top + 12,
          targetElement,
        );
      }
    }
  }, [
    isSavingNewRow,
    cellEditing,
    discardRowEdit,
    navigateCell,
    navigateEdgeOrPage,
    notesEditor,
    onInvalidRowSubmit,
    openContextMenuForRow,
    rememberFocusedField,
    rowModesModel,
    rows,
    saveRowFromShortcut,
    toggleExpand,
  ]);

  // The "Name" header hosts the level buttons. MUI hands focus that reaches a
  // header on to the header's first focusable control, so a native Shift+Tab
  // from that control onto the header bounced straight back and reverse Tab
  // could never leave the table; forward Tab skipped the rows, which hold no
  // tab stop until a cell has been focused. Leaving the header's controls
  // therefore continues explicitly: Shift+Tab to the control before the
  // table, Tab into its first cell (as Ctrl+Home would place it).
  const handleHeaderControlTab = useCallback((event: React.KeyboardEvent): void => {
    const target = event.target;
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey || !(target instanceof HTMLElement)) {
      return;
    }
    const header = target.closest<HTMLElement>('[role="columnheader"]');
    const direction = event.shiftKey ? -1 : 1;
    if (!header || target === header || getTabbableNeighbour(header, target, direction)) {
      return;
    }

    const root = gridApiRef.current?.rootElementRef?.current ?? null;
    if (direction === -1) {
      event.preventDefault();
      if (root) {
        getTabbableBeyond(root, -1)?.focus();
      }
      return;
    }
    if (root?.querySelector('[role="gridcell"][tabindex="0"]')) {
      return;
    }

    const firstCell = getDatasetEdgeKeyboardNavigationTarget<HierarchyRow>({
      api: gridApiRef.current,
      columns,
      edge: "first",
      isActionCell: isHierarchyCellAction,
      rows,
    });
    if (!firstCell) {
      return;
    }
    event.preventDefault();
    rememberFocusedField(firstCell.field);
    selectRow(firstCell.id);
    setTreeActive(true);
    runAfterRowVisible(firstCell.id, () => {
      focusKeyboardNavigableCell<HierarchyRow>({
        api: gridApiRef.current,
        cell: firstCell,
      });
    });
  }, [
    columns,
    gridApiRef,
    isHierarchyCellAction,
    rememberFocusedField,
    rows,
    runAfterRowVisible,
    selectRow,
    setTreeActive,
  ]);

  return {
    handleCellClick,
    handleCellKeyDown,
    handleHeaderControlTab,
    cellEditing,
  };
}
