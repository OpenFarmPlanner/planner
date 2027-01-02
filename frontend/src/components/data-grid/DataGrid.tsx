/**
 * Reusable Editable Data Grid component.
 * 
 * Provides Excel-like inline editing with validation and API integration.
 * Supports spreadsheet-like autosave on blur.
 * Can be used for any entity type with proper configuration.
 * UI text is in German, code comments remain in English.
 * 
 * @template T The type of data rows
 * @returns A configurable editable data grid component
 * 
 * @remarks
 * Changes are saved through the row save action.
 * Keyboard navigation commits edit values locally without calling the API.
 * Navigation is blocked if there are unsaved changes (row in edit mode).
 *
 * See docs/datagrid-architecture.md for the full picture of what this adds on
 * top of MUI X DataGrid (imperative command API, custom edit cells, row-action
 * menu, notes cells, copy/paste, column visibility) — note that not every grid
 * page uses this component (FieldsBedsHierarchy.tsx renders a raw MUI
 * DataGrid with its own parallel implementation of several of these patterns).
 */

import { useState, useEffect, useLayoutEffect, useCallback, useId, useRef, useMemo, forwardRef, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { isRowSaveEnterShortcut, isRowSaveShortcut } from './rowSaveShortcut';
import { selectEditingRow } from './selectEditingRow';
import {
  DataGrid,
  GridCell,
  GridPagination,
  GridPreferencePanelsValue,
  GridRowEditStopReasons,
  GridRowModes,
  gridFocusCellSelector,
  useGridApiContext,
  useGridApiRef,
  useGridSelector,
} from '@mui/x-data-grid';
import { gridEditRowsStateSelector } from '@mui/x-data-grid/internals';
import { ResizableGridColumnMenu, ResizableGridColumnsManagement } from './ResizableGridColumnControls';
import { columnAutosizeOptions, resizableGridHeaderSx } from './useGridColumnSizing';
import { GridColumnAutoFitContext, useGridColumnAutoFit } from './gridColumnAutoFit';
import {
  dataGridSx,
  dataGridFooterSx,
  dataGridAddRowButtonSx,
  deleteIconButtonSx,
  DIALOG_EDIT_ACTIVE_CELL_CLASS,
  EDITABLE_CELL_CLASS,
  SAVE_ERROR_CELL_CLASS,
} from './styles';
import { handleRowEditStop } from './handlers';
import {
  editModeEditorArrowKeys,
  getRowIdFromElement,
  GRID_VIEW_CONTROL_AND_PORTAL_SELECTOR,
  isDialogInteraction,
  isEnterSaveInputTarget,
} from './domEventTargets';
import type { GridCellProps, GridColDef, GridRowsProp, GridRowModesModel, GridRowId, GridSortModel, GridFilterModel, GridCellParams, GridRenderCellParams, GridRowParams, GridPaginationModel, GridEventListener } from '@mui/x-data-grid';
import { Box, IconButton, Chip, Button, Divider, useMediaQuery } from '@mui/material';
import useEventCallback from '@mui/utils/useEventCallback';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import CheckIcon from '@mui/icons-material/Check';
import DeleteIcon from '@mui/icons-material/Delete';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { CustomContextMenu } from '../contextMenu/CustomContextMenu';
import { ContextMenuActionItem } from '../contextMenu/ContextMenuActionItem';
import { ContextMenuIndicator } from '../contextMenu/ContextMenuIndicator';
import { contextMenuActionsOverlaySx } from '../contextMenu/contextMenuIndicatorStyles';
import { isAnyContextMenuOpen } from '../contextMenu/contextMenuOpenState';
import { useNavigationBlocker } from '../../hooks/autosave';
import { useBeforeUnloadProtection } from '../../hooks/useBeforeUnloadProtection';
import { usePersistentSortModel } from '../../hooks/usePersistentSortModel';
import { useTranslation } from '../../i18n';
import { ExternalFilterColumnMenu, HighlightableNotesCell } from './ExternalFilterColumnMenu';
import { ExternalFilterContext } from './externalFilterContext';
import { NotesDrawer } from './NotesDrawer';
import {
  DeleteUndoSnackbar,
} from './DeleteUndoSnackbar';
import { getPlainExcerpt } from './markdown';
import { useNotesEditor } from './useNotesEditor';
import { useRowEditTracking } from './useRowEditTracking';
import { useNotesPreview } from './useNotesPreview';
import { NotesPreviewPopover } from './NotesPreviewPopover';
import { extractApiErrorMessage, InvalidSaveResponse } from '../../api/errors';
import { getDataGridLocaleText } from './localeText';
import { TableCopyMenuItems } from './TableCopyMenuItems';
import { buildClipboardRowValues, buildClipboardTableRows, type TableClipboardRow } from './tableClipboard';
import { ContextMenuHint } from './ContextMenuHint';
import { useContextMenuHint } from './useContextMenuHint';
import { useDataGridCommandApi } from './hooks/useDataGridCommandApi';
import { useCreatedRowPinning } from './hooks/useCreatedRowPinning';
import { useDataGridDelete } from './hooks/useDataGridDelete';
import { useDataGridRowActionMenu } from './hooks/useDataGridRowActionMenu';
import { useDataGridRowCommands } from './hooks/useDataGridRowCommands';
import { useScrollDrivenRowWindow } from './hooks/useScrollDrivenRowWindow';
import { useStableDataGridScrollbar } from './hooks/useStableDataGridScrollbar';
import { useBoundaryTabExit } from './hooks/useBoundaryTabExit';
import { StableScrollbarTrack } from './StableScrollbarTrack';
import { isContextMenuDismissGestureInProgress, useIsCoarsePointer } from '../../utils/contextMenu';
import {
  EditCellNavigationContext,
  type EditCellKeyboardEvent,
  type EditCellTabNavigationHandler,
} from './EditCellNavigationContext';
import {
  createDialogEditCellRequests,
  DialogEditCellContext,
} from './DialogEditCellContext';
import {
  buildSelectEditCellKey,
  SelectEditCellContext,
  type SelectEditCellContextValue,
  type SelectEditCellOpenRequest,
} from './SelectEditCellContext';
import {
  CONTINUOUS_SCROLL_PAGE_SIZE,
  CONTINUOUS_SCROLL_COMPACT_ROW_HEIGHT_PX,
  DATA_GRID_CONTINUOUS_SCROLL_FOOTER_CLASS,
  CONTINUOUS_SCROLL_REQUESTED_ROW_HEIGHT_PX,
  CONTINUOUS_SCROLL_HEADER_HEIGHT_PX,
  CONTINUOUS_SCROLL_FOOTER_HEIGHT_PX,
  DATA_GRID_VIRTUAL_SCROLLER_SELECTOR,
  cssEscape,
} from './continuousScrollLayout';
import { useContinuousScrollSizing } from './useContinuousScrollSizing';
import {
  buildDefaultClipboardColumns,
  getSortedRowIds,
  isEmptyNewDraftRow,
  isSaveBlockedError,
  isUnsavedDraftRow,
  orderRowsByStableIds,
  prepareDataGridColumn,
  SaveBlockedError,
} from './dataGridUtils';
import { toGridDateValue } from './dateEditCellUtils';
import {
  areEditableRowFieldsUnchanged,
  areRowDraftValuesEqual,
  mergeVisibleDateEditInputValues,
  readDraftRow,
} from './draftRowReaders';
import {
  collectRowValidationErrors,
  hasInvalidRowInEditMode as hasInvalidRowInEditModeState,
} from './rowValidation';
import {
  cancelPendingCellFocus,
  focusFirstGridEditErrorAction,
  focusKeyboardNavigableCell as focusDataGridKeyboardNavigableCell,
  getDatasetEdgeKeyboardNavigationTarget,
  getKeyboardNavigationTarget,
  getPagingKeyboardNavigationTarget,
  getVerticalKeyboardNavigationTarget,
  getViewportRowPageSize,
  getCellLocationFromDomTarget,
  getHorizontalKeyboardNavigationTarget,
  getViewModeNavigationRequest,
  isCellKeyboardNavigable,
  isInteractiveCellTarget,
  preventReadOnlyCellMouseFocus,
  resolveFocusedCellFromEvent,
  scrollCellIntoView,
} from './keyboardNavigation';
import { isSpreadsheetPrintableKey, type SpreadsheetEditTrigger } from './keyboardEditing';
import { isOnControlInsideCell, useSpreadsheetCellEditing } from './useSpreadsheetCellEditing';
import { EditHintPopper, LockedCellReasonPopper } from './EditHintPopper';
import type { ReadOnlyCellReason } from './GridCellWithEditError';
import type {
  EditableDataGridClipboardColumn,
  EditableDataGridProps,
  EditableDataGridRowAction,
  EditableDataGridRowActionHelpers,
  EditableRow,
} from './types';

export type {
  DataGridAPI,
  DeleteUndoOptions,
  EditableDataGridClipboardColumn,
  EditableDataGridCommandApi,
  EditableDataGridProps,
  EditableDataGridRowAction,
  EditableDataGridRowActionHelpers,
  EditableRow,
  NotesFieldConfig,
  RowSaveFieldErrors,
} from './types';
import { isRowSaveFieldErrors, type RowSaveFieldErrors } from './types';
import { AppTooltip } from '../AppTooltip';
import { createGridRowSaveStatus, GridRowSaveStatusContext, gridRowSaveStatusSx } from './GridRowSaveStatus';
import { GridRowWithSaveStatus } from './GridRowWithSaveStatus';
import { GridTooltipScope } from './GridTooltipScope';
import { TruncatedTextWithTooltip } from '../TruncatedTextWithTooltip';
import {
  isSelectEditMenuCloseOutsideElement,
  isSelectEditMenuEscapeClose,
  isSelectEditMenuInternalCloseTarget,
} from './selectEditMenuClose';
import LoadRetryButton from '../LoadRetryButton';
import { GridEditErrorAlert } from './GridEditErrorAlert';
import { GridEditErrorContext, useGridEditCellError } from './GridEditErrorContext';

type DataGridKeyboardEvent = (KeyboardEvent | EditCellKeyboardEvent) & {
  defaultMuiPrevented?: boolean;
};

const EXTERNAL_FILTER_EMPTY_MODEL: GridFilterModel = { items: [] };

const wrapNativeKeyboardEvent = (event: globalThis.KeyboardEvent): DataGridKeyboardEvent => ({
  altKey: event.altKey,
  ctrlKey: event.ctrlKey,
  key: event.key,
  metaKey: event.metaKey,
  nativeEvent: event,
  preventDefault: () => event.preventDefault(),
  shiftKey: event.shiftKey,
  stopPropagation: () => event.stopPropagation(),
} as DataGridKeyboardEvent);

function GridNavigationGuard({ dirty, message, save, requireSavedBeforeNavigation }: {
  dirty: boolean;
  message: string;
  save: () => Promise<boolean>;
  requireSavedBeforeNavigation?: (pathname: string) => boolean;
}) {
  useNavigationBlocker(dirty, message, async destination => {
    const requireSave = requireSavedBeforeNavigation?.(destination.pathname);
    const saved = await save().catch(() => false);
    return !requireSave || saved;
  }, false, { protectBeforeUnload: false });
  return null;
}

declare module '@mui/x-data-grid' {
  interface CellPropsOverrides {
    resolveReadOnlyReason?: ReadOnlyCellReason;
  }
}

const isUnsavedNewRow = <T extends EditableRow>(row: T): boolean =>
  Boolean(row.isNew) || Number(row.id) < 0;

function GridCellErrorTooltip({
  rowId,
  field,
  message,
  children,
}: {
  rowId: GridRowId;
  field: string;
  message: string;
  children: React.ReactElement;
}) {
  const api = useGridApiContext();
  const isFocused = useGridSelector(api, (state) => {
    const focused = gridFocusCellSelector(state);
    return Boolean(focused && focused.id === rowId && focused.field === field);
  });
  return (
    <AppTooltip title={message} describeChild allowedDuringEdit cellHasFocus={isFocused} enterDelay={0}>
      {children}
    </AppTooltip>
  );
}

const GridCellWithReadOnlyReason = forwardRef<HTMLDivElement, GridCellProps & {
  resolveReadOnlyReason?: ReadOnlyCellReason;
}>(function GridCellWithReadOnlyReason({ resolveReadOnlyReason, ...props }, ref) {
  const api = useGridApiContext();
  const editingRow = useGridSelector(api, selectEditingRow, props.rowId);
  const field = props.column.field;
  const row = editingRow ? api.current.getRowWithUpdatedValues(props.rowId, field) : props.row;
  const reason = resolveReadOnlyReason?.(row, field);
  const cellError = useGridEditCellError(props.rowId, field);
  const hasEditError = Boolean(editingRow && cellError.errorMessage);
  const cell = (
    <GridCell
      {...props}
      ref={ref}
      aria-readonly={reason === undefined ? undefined : Boolean(reason)}
      aria-description={
        hasEditError && !cellError.alertId
          ? cellError.errorMessage
          : (typeof reason === 'string' ? reason : undefined)
      }
      aria-invalid={hasEditError ? true : undefined}
      aria-describedby={hasEditError ? cellError.alertId : undefined}
    />
  );
  if (hasEditError && !cellError.alertId && cellError.errorMessage) {
    return (
      <GridCellErrorTooltip rowId={props.rowId} field={field} message={cellError.errorMessage}>
        {cell}
      </GridCellErrorTooltip>
    );
  }
  return cell;
});

export function EditableDataGrid<T extends EditableRow>({
  columns,
  api,
  createNewRow,
  mapToRow,
  mapToApiData,
  validateRow,
  loadErrorMessage,
  saveErrorMessage,
  deleteErrorMessage,
  deleteConfirmMessage,
  addButtonLabel,
  addButtonText,
  showDeleteAction = true,
  initialRow,
  tableKey,
  defaultSortModel = [],
  sortProjection,
  persistSortInUrl = true,
  notes,
  dialogEditFields,
  isStandaloneEditCell,
  getCellReadOnlyReason,
  getCellReadOnlyAction,
  keepsEditorWhileLocked,
  focusableReadOnlyFields,
  companionFields,
  commandApiRef,
  onSelectedRowChange,
  suspendRouteNavigationGuard = false,
  requireSavedBeforeNavigation,
  getRowValidationErrors,
  isReadOnlyRow,
  showAddAction = true,
  showFooterEditControls = true,
  showRowEditActions = false,
  showPendingRowSaves = false,
  getRowActions,
  inlineRowActionField,
  getInlineRowActions,
  showInlineRowActionMenu = false,
  duplicateRow,
  deleteUndoOptions,
  clipboardColumns,
  onRowsStateChange,
  onLoadStateChange,
  onRowChangesDiscarded,
  onBeforeSaveRow,
  isNewRowEmpty = isEmptyNewDraftRow,
  isSaveErrorHandled,
  getSaveErrorAction,
  getSaveErrorMessage,
  resolveSaveErrorFields,
  surfaceSizing,
  paginationPageSizeOptions,
  initialPageSize = 25,
  scrollMode = 'autoHeight',
  columnHeaderHeight,
  columnSizing,
  columnVisibilityModel,
  onColumnVisibilityModelChange,
  columnsPanelOpen,
  onColumnsPanelOpenChange,
  columnsPanelAnchorEl,
  externalFilter,
  pinCreatedRowsToTop = false,
}: EditableDataGridProps<T>) {
  const gridApiRef = useGridApiRef();
  const errorAlertId = useId();
  const errorAlertRef = useRef<HTMLDivElement | null>(null);
  const rejectedSaveRowRef = useRef<{ rowKey: string; row: T } | null>(null);
  useGridColumnAutoFit(gridApiRef, columnSizing?.autoFit);
  const createdRowPinning = useCreatedRowPinning();
  const { pinnedRowKeys: createdRowKeys } = createdRowPinning;

  useEffect(() => {
    const api = gridApiRef.current;
    // columnsPanelOpen is undefined for grids that don't opt into this
    // feature; the preferences-panel API also isn't attached to apiRef yet
    // during the very first render, so both are guarded against.
    if (!api || columnsPanelOpen === undefined) {
      return;
    }
    if (columnsPanelOpen) {
      api.showPreferences?.(GridPreferencePanelsValue.columns);
    } else {
      api.hidePreferences?.();
    }
  }, [gridApiRef, columnsPanelOpen]);

  useEffect(() => {
    const api = gridApiRef.current;
    if (!api || !onColumnsPanelOpenChange || typeof api.subscribeEvent !== 'function') {
      return;
    }
    return api.subscribeEvent('preferencePanelClose', () => onColumnsPanelOpenChange(false));
  }, [gridApiRef, onColumnsPanelOpenChange]);

  const resolvedSurfaceSizing = surfaceSizing ?? 'contentFit';
  const isContentSizedSurface = resolvedSurfaceSizing === 'contentFit' || resolvedSurfaceSizing === 'compact';
  const shouldUseCompactContainer = resolvedSurfaceSizing === 'compact';
  const shouldDisableTrailingFiller = isContentSizedSurface;
  const isContinuousScroll = scrollMode === 'continuous';
  const showPaginationControls = Boolean(paginationPageSizeOptions) && !isContinuousScroll;
  const shouldRenderGridFooter = showAddAction || showFooterEditControls || showPaginationControls;
  const continuousScrollFooterFallbackHeight = shouldRenderGridFooter ? CONTINUOUS_SCROLL_FOOTER_HEIGHT_PX : 0;
  const [rows, setRows] = useState<GridRowsProp<T>>([]);
  const [stableRowOrder, setStableRowOrder] = useState<GridRowId[]>([]);
  const [projectedSortMode, setProjectedSortMode] = useState(sortProjection?.mode);
  const [rowModesModel, setRowModesModel] = useState<GridRowModesModel>({});
  const requestBoundaryTabExit = useBoundaryTabExit({ gridApiRef, rowModesModel });
  const [error, setError] = useState<string>('');
  // Tied to the message it was created for, so any later error (or clearing
  // the error) drops the action without touching every setError call site.
  const [saveErrorAction, setSaveErrorAction] = useState<{ message: string; action: ReactNode } | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [dataFetched, setDataFetched] = useState<boolean>(false);
  const [loadFailed, setLoadFailed] = useState<boolean>(false);
  const showsLoadError = loadFailed && error === loadErrorMessage;
  const [paginationModel, setPaginationModel] = useState<GridPaginationModel>({
    page: 0,
    pageSize: initialPageSize,
  });
  const initialRowProcessedRef = useRef<boolean>(false);
  const initialFetchDoneRef = useRef<boolean>(false);
  const pendingNewRowFocusRef = useRef<GridRowId | null>(null);
  const pendingNewRowScrollRef = useRef<string | null>(null);
  const fetchRequestIdRef = useRef<number>(0);
  const unsavedNewRowIdsRef = useRef<Set<string>>(new Set());
  const scrollDrivenRowWindowRef = useRef<ReturnType<typeof useScrollDrivenRowWindow> | null>(null);
  const [selectedRowIds, setSelectedRowIds] = useState<GridRowId[]>([]);
  const {
    dirtyRowIds,
    activeValidationErrors,
    saveErrorFields,
    markRowDirty,
    forgetRows,
    setRowFieldErrors,
    setRowSaveErrorFields,
  } = useRowEditTracking();
  const identifiableErrorColumnFields = useMemo(
    () => new Set(
      columns
        .filter((column) => column.editable !== false || dialogEditFields?.includes(column.field))
        .map((column) => column.field),
    ),
    [columns, dialogEditFields],
  );
  const rowSnapshotRef = useRef<Map<string, T>>(new Map());
  // Rows whose draft was copied into `rows` (Tab into a cell with its own
  // editor, a dialog edit), mapped to the row as last loaded or saved, so the
  // before-save check never compares a draft with itself.
  const rowBeforeDraftSyncRef = useRef<Map<string, T>>(new Map());
  const rowSavePromisesRef = useRef<Map<string, Promise<T>>>(new Map());
  const [saveStatus] = useState(createGridRowSaveStatus);
  const canceledRowIdsRef = useRef<Set<string>>(new Set());
  const internalEditNavigationRowIdRef = useRef<string | null>(null);
  const restoringEditFocusRef = useRef(false);
  const activeEditCellRef = useRef<{ id: GridRowId; field: string } | null>(null);
  const gridSurfaceRef = useRef<HTMLDivElement | null>(null);
  const pageContentRef = useRef<HTMLDivElement | null>(null);
  const horizontalScrollRef = useRef<HTMLDivElement | null>(null);
  const stableScrollbarTrackRef = useRef<HTMLDivElement | null>(null);
  const stableScrollbarThumbRef = useRef<HTMLDivElement | null>(null);
  const isMobile = useMediaQuery('(max-width:900px)');
  
  const { t, i18n } = useTranslation('common');
  const sortLocale = i18n?.resolvedLanguage ?? i18n?.language;
  const { sortModel, setSortModel, filterModel, setFilterModel } = usePersistentSortModel({
    tableKey: tableKey ?? 'editableDataGrid',
    defaultSortModel,
    allowedFields: columns.map((column) => column.field),
    persistInUrl: persistSortInUrl,
  });
  if (projectedSortMode !== sortProjection?.mode) {
    setProjectedSortMode(sortProjection?.mode);
    setStableRowOrder(getSortedRowIds(rows, sortModel, sortProjection?.getValue, sortLocale));
  }
  const orderedRows = useMemo(
    () => orderRowsByStableIds(rows as T[], stableRowOrder),
    [rows, stableRowOrder],
  );
  const isExternallyVisible = externalFilter?.isRowVisible;
  // Rows being edited stay visible even when they fail the filter, so an
  // edit never makes its own row vanish. Only the ids of such rows feed the
  // memo below: entering edit mode on an already visible row then leaves the
  // array identity alone instead of handing MUI "new" rows mid-edit.
  const editingHiddenRowKey = useMemo(() => {
    if (!isExternallyVisible) {
      return '';
    }
    return orderedRows
      .filter((row) => rowModesModel[row.id]?.mode === GridRowModes.Edit && !isExternallyVisible(row))
      .map((row) => String(row.id))
      .join(',');
  }, [isExternallyVisible, orderedRows, rowModesModel]);
  const rowsForGrid = useMemo(() => {
    if (!isExternallyVisible) {
      return orderedRows;
    }
    const pinnedRowIds = new Set(editingHiddenRowKey ? editingHiddenRowKey.split(',') : []);
    // A just-created row stays visible even when it fails the filter, so the
    // user sees what they saved; the filter itself is left untouched.
    return orderedRows.filter((row) => (
      row.isNew
      || pinnedRowIds.has(String(row.id))
      || createdRowKeys.has(String(row.id))
      || isExternallyVisible(row)
    ));
  }, [createdRowKeys, editingHiddenRowKey, isExternallyVisible, orderedRows]);
  // The hook balances this cap down so the last internal page is never a stub
  // the grid would shrink itself down to.
  const scrollDrivenRowWindow = useScrollDrivenRowWindow(
    rowsForGrid.length,
    CONTINUOUS_SCROLL_PAGE_SIZE,
    DATA_GRID_VIRTUAL_SCROLLER_SELECTOR,
    gridSurfaceRef,
    { preservePageOnRowCountChange: true },
  );
  const activePaginationModel = useMemo(
    () => (
      isContinuousScroll
        ? { page: scrollDrivenRowWindow.page, pageSize: scrollDrivenRowWindow.pageSize }
        : paginationModel
    ),
    [isContinuousScroll, paginationModel, scrollDrivenRowWindow.page, scrollDrivenRowWindow.pageSize],
  );
  const currentWindowRowCount = isContinuousScroll
    ? Math.max(
      0,
      Math.min(
        scrollDrivenRowWindow.pageSize,
        rowsForGrid.length - scrollDrivenRowWindow.page * scrollDrivenRowWindow.pageSize,
      ),
    )
    : rowsForGrid.length;
  const stableScrollbarRowHeights = useMemo(
    () => (isContinuousScroll && !isMobile ? rowsForGrid.map(() => CONTINUOUS_SCROLL_COMPACT_ROW_HEIGHT_PX) : []),
    [isContinuousScroll, isMobile, rowsForGrid],
  );
  const ensureRowVisible = useCallback((rowId: GridRowId): boolean => {
    if (!isContinuousScroll) {
      return false;
    }
    const rowIndex = rowsForGrid.findIndex((row) => String(row.id) === String(rowId));
    return scrollDrivenRowWindow.ensureRowIndexVisible(rowIndex);
  }, [isContinuousScroll, rowsForGrid, scrollDrivenRowWindow]);

  // A focus move that had to page the row window first is parked here and run
  // from the effect below, once React has committed the new page. Timing it by
  // animation frames instead raced MUI's own page-change handler, which resets
  // focus to the first cell of the freshly mounted page: whichever landed last
  // won, and when MUI won the browser was left with no focused cell at all.
  const pendingRowVisibleActionRef = useRef<(() => void) | null>(null);

  const runAfterRowVisible = useCallback((rowId: GridRowId, action: () => void): void => {
    const changedPage = ensureRowVisible(rowId);
    if (!changedPage) {
      action();
      return;
    }
    pendingRowVisibleActionRef.current = action;
  }, [ensureRowVisible]);

  useEffect(() => {
    const pendingAction = pendingRowVisibleActionRef.current;
    if (!pendingAction) {
      return;
    }

    pendingRowVisibleActionRef.current = null;
    const frame = requestAnimationFrame(pendingAction);
    return () => window.cancelAnimationFrame(frame);
  }, [activePaginationModel.page]);

  useEffect(() => cancelPendingCellFocus, []);

  // What the user clicks keeps the focus: a move still on its way to another
  // cell, such as into a new row, would otherwise close the editor just opened (#3560).
  const dropPendingCellFocus = useCallback((): void => {
    pendingNewRowFocusRef.current = null;
    cancelPendingCellFocus();
  }, []);

  useEffect(() => {
    if (!import.meta.env.DEV || (!showPaginationControls && !isContinuousScroll) || loading) {
      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const visibleRowCount = Math.max(
        0,
        Math.min(
          activePaginationModel.pageSize,
          rowsForGrid.length - activePaginationModel.page * activePaginationModel.pageSize,
        ),
      );
      console.debug('[DataGrid diagnostics]', {
        table: tableKey ?? 'editableDataGrid',
        totalRows: rowsForGrid.length,
        visibleRows: visibleRowCount,
        page: activePaginationModel.page + 1,
        pageSize: activePaginationModel.pageSize,
      });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [
    gridApiRef,
    loading,
    activePaginationModel,
    isContinuousScroll,
    rowsForGrid,
    showPaginationControls,
    tableKey,
  ]);
  const hasContextMenuHintRows = useMemo(
    () => rowsForGrid.some((row) => !isUnsavedDraftRow(row)),
    [rowsForGrid],
  );
  const {
    showContextMenuHint,
    closeContextMenuHint,
    markContextMenuHintUsed,
    showTouchContextMenuHint,
    closeTouchContextMenuHint,
    markTouchContextMenuHintUsed,
  } = useContextMenuHint({
    enabled: dataFetched && !error,
    isLoading: loading,
    hasRows: hasContextMenuHintRows,
  });

  const {
    layoutHeights: continuousScrollLayoutHeights,
    resolvedHeight: resolvedContinuousScrollHeight,
    resolvedBodyHeight: resolvedContinuousScrollBodyHeight,
    shouldHideVerticalOverflow: shouldHideContinuousVerticalOverflow,
    shouldCollapseRenderZone: shouldCollapseContinuousRenderZone,
    scrollbarRightOffsetPx,
  } = useContinuousScrollSizing({
    isContinuousScroll,
    isMobile,
    gridSurfaceRef,
    horizontalScrollRef,
    pageContentRef,
    currentWindowRowCount,
    windowPageSize: scrollDrivenRowWindow.pageSize,
    totalRowCount: rowsForGrid.length,
    footerFallbackHeight: continuousScrollFooterFallbackHeight,
    scrollWindowPage: scrollDrivenRowWindow.page,
    hasErrorBanner: Boolean(error),
    hasContextMenuHint: showContextMenuHint,
    hasTouchContextMenuHint: showTouchContextMenuHint,
  });

  // Placed after useContinuousScrollSizing so both this hook and the track it
  // drives use the same measured header height. MUI renders the column
  // headers inside .MuiDataGrid-virtualScroller, so that container's
  // clientHeight covers them too, and the track is drawn below them — without
  // subtracting the header the thumb's travel range is taller than the track
  // and overflows past its bottom edge on the last internal page. The
  // measured height is what counts, not CONTINUOUS_SCROLL_HEADER_HEIGHT_PX:
  // the grid renders at compact density, which scales that requested height
  // down.
  const stableScrollbar = useStableDataGridScrollbar(
    stableScrollbarRowHeights,
    scrollDrivenRowWindow,
    DATA_GRID_VIRTUAL_SCROLLER_SELECTOR,
    gridSurfaceRef,
    stableScrollbarTrackRef,
    stableScrollbarThumbRef,
    continuousScrollLayoutHeights.header,
  );

  const clearCreatedRowPins = createdRowPinning.clear;
  const getSortValue = sortProjection?.getValue;
  const refreshStableRowOrder = useCallback((sourceRows: readonly T[], model: GridSortModel = sortModel): void => {
    clearCreatedRowPins();
    setStableRowOrder(getSortedRowIds(sourceRows, model, getSortValue, sortLocale));
  }, [clearCreatedRowPins, getSortValue, sortLocale, sortModel]);
  // A load outlives the render that started it, so its rows are ordered by the
  // sort, sort values and language of the moment they arrive.
  const orderLoadedRows = useEventCallback(
    (loadedRows: readonly T[]): void => refreshStableRowOrder(loadedRows),
  );

  const saveUpdatedRow = useCallback(async (updatedRow: T): Promise<T> => {
    const numericId = Number(updatedRow.id);
    if (numericId < 0 || updatedRow.isNew) {
      setRows((prevRows) =>
        prevRows.map((row) => (row.id === updatedRow.id ? updatedRow : row))
      );
      return updatedRow;
    }

    const apiData = await mapToApiData(updatedRow);
    const response = await api.update(numericId, apiData);
    if (!response.data.id) {
      throw new InvalidSaveResponse('API response missing ID');
    }

    const savedRow = mapToRow(response.data as T);
    setRows((prevRows) =>
      prevRows.map((row) => (row.id === updatedRow.id ? savedRow : row))
    );
    setError('');
    return savedRow;
  }, [api, mapToApiData, mapToRow]);

  const notesEditor = useNotesEditor({
    rows,
    onSave: async (options) => {
      if (notes?.onSave) {
        const saved = await notes.onSave(options);
        if (saved && saved.id !== undefined) {
          const savedRow = mapToRow(saved);
          setRows((prevRows) =>
            prevRows.map((row) => (row.id === options.row.id ? savedRow : row))
          );
          setError('');
        }
        return;
      }
      const updatedRow = { ...options.row, [options.field]: options.value } as T;
      await saveUpdatedRow(updatedRow);
    },
    onError: (_message, cause) => {
      const extractedError = extractApiErrorMessage(cause, t, saveErrorMessage, 'grid_save');
      setError(extractedError);
      return extractedError;
    },
  });
  const { handleOpen: openNotesEditor, isOpen: isNotesEditorOpen } = notesEditor;
  const notesPreview = useNotesPreview();

  const hasRowsInEditMode = Object.values(rowModesModel).some(
    (mode) => mode.mode === GridRowModes.Edit
  );
  const hasUnsavedChanges = hasRowsInEditMode || dirtyRowIds.size > 0;
  useBeforeUnloadProtection(hasUnsavedChanges, t('messages.unsavedChanges'));
  const notesFieldNames = useMemo(
    () => notes?.fields.map((fieldConfig) => fieldConfig.field) ?? [],
    [notes],
  );
  // Cells whose renderer owns its editor stay keyboard stops and keep their
  // changes separate from the grid's row-edit state.
  const dedicatedEditorFieldNames = useMemo(
    () => [...notesFieldNames, ...(dialogEditFields ?? [])],
    [dialogEditFields, notesFieldNames],
  );
  const getRowForCellEditability = useCallback((row: T, field: string): T => {
    const grid = gridApiRef.current;
    if (getCellReadOnlyReason && grid?.getRowMode?.(row.id) === GridRowModes.Edit) {
      return grid.getRowWithUpdatedValues(row.id, field) as T;
    }
    return row;
  }, [getCellReadOnlyReason, gridApiRef]);

  const hasDedicatedEditor = useCallback(
    (field: string, row?: T): boolean => dedicatedEditorFieldNames.includes(field)
      || Boolean(row && isStandaloneEditCell?.(getRowForCellEditability(row, field), field)),
    [dedicatedEditorFieldNames, getRowForCellEditability, isStandaloneEditCell],
  );
  // Explicit edit commands request the cell's editor. Tab only moves focus.
  const isDialogEditField = useCallback(
    (field: string): boolean => (dialogEditFields ?? []).includes(field),
    [dialogEditFields],
  );
  const canOpenDedicatedEditor = (row: T, field: string) => {
    const current = getRowForCellEditability(row, field);
    return !getCellReadOnlyReason?.(current, field)
      && (isStandaloneEditCell?.(current, field) || (isDialogEditField(field) && !isReadOnlyRow?.(row)));
  };
  const [dialogEditCellContextValue] = useState(createDialogEditCellRequests);
  const requestDialogEditForCell = dialogEditCellContextValue.open;
  useLayoutEffect(() => {
    const editingKeys = new Set<string>();
    for (const [rowKey, mode] of Object.entries(rowModesModel)) {
      if (mode.mode === GridRowModes.Edit) {
        editingKeys.add(rowKey);
      }
    }
    dialogEditCellContextValue.setEditingRows(editingKeys);
  }, [dialogEditCellContextValue, rowModesModel]);
  const [selectEditOpenRequest, setSelectEditOpenRequest] = useState<SelectEditCellOpenRequest | null>(null);
  const selectEditOpenTokenRef = useRef(0);
  const requestSelectEditOpenForCell = useCallback((rowId: GridRowId, field: string): void => {
    selectEditOpenTokenRef.current += 1;
    setSelectEditOpenRequest({
      cellKey: buildSelectEditCellKey(rowId, field),
      token: selectEditOpenTokenRef.current,
    });
  }, []);
  const consumeSelectEditOpenRequest = useCallback((token: number): void => {
    setSelectEditOpenRequest((current) => (current?.token === token ? null : current));
  }, []);

  // Check if there's a validation error (indicating incomplete/invalid data)
  const hasValidationError = Boolean(error);
  
  // Check if any row in edit mode has validation errors
  // This prevents navigation when user has incomplete data even if blur hasn't happened yet
  const rowsById = useMemo(() => {
    return new Map(rows.map((row) => [String(row.id), row]));
  }, [rows]);
  const rememberRowBeforeDraftSync = useCallback((rowKey: string): void => {
    if (rowBeforeDraftSyncRef.current.has(rowKey)) {
      return;
    }
    const row = rowsById.get(rowKey);
    if (row) {
      rowBeforeDraftSyncRef.current.set(rowKey, row as T);
    }
  }, [rowsById]);
  const {
    handleEditSelectedRow,
    handleStartRowEdit,
    focusTable,
    openRowById,
  } = useDataGridRowCommands<T>({
    gridApiRef,
    rowsById,
    columns,
    selectedRowIds,
    setSelectedRowIds,
    setRowModesModel,
    rowSnapshotRef,
    ensureRowVisible,
    isReadOnlyRow,
  });
  const handleSortModelChange = useCallback((nextSortModel: GridSortModel): void => {
    setSortModel(nextSortModel);
    refreshStableRowOrder(rows as T[], nextSortModel);
    if (isContinuousScroll) {
      scrollDrivenRowWindow.ensureRowIndexVisible(0);
    }
  }, [isContinuousScroll, refreshStableRowOrder, rows, scrollDrivenRowWindow, setSortModel]);
  const handleFilterModelChange = useCallback((nextFilterModel: GridFilterModel): void => {
    setFilterModel(nextFilterModel);
    refreshStableRowOrder(rows as T[]);
    if (isContinuousScroll) {
      scrollDrivenRowWindow.ensureRowIndexVisible(0);
    }
  }, [isContinuousScroll, refreshStableRowOrder, rows, scrollDrivenRowWindow, setFilterModel]);

  const clearSavedRowInteractionState = useCallback((
    rowId: GridRowId,
    savedRowId: GridRowId = rowId,
    options: { preserveFocus?: boolean } = {},
  ): void => {
    const rowKey = String(rowId);
    const savedRowKey = String(savedRowId);
    const preserveFocus = options.preserveFocus ?? true;

    forgetRows(rowKey, savedRowKey);
    rowBeforeDraftSyncRef.current.delete(rowKey);
    rowBeforeDraftSyncRef.current.delete(savedRowKey);
    setSelectedRowIds([]);

    const api = gridApiRef.current as typeof gridApiRef.current & {
      state?: { focus?: { cell?: { id?: GridRowId; field?: string } | null } };
    };
    const focusedCell = api?.state?.focus?.cell;
    if (
      focusedCell &&
      (String(focusedCell.id) === rowKey || String(focusedCell.id) === savedRowKey)
    ) {
      if (preserveFocus) {
        api.state.focus.cell = {
          ...focusedCell,
          id: String(focusedCell.id) === rowKey ? savedRowId : focusedCell.id,
        };
      } else {
        api.state.focus.cell = null;
      }
    }

    if (!preserveFocus && document.activeElement instanceof HTMLElement) {
      const gridSurface = gridSurfaceRef.current;
      if (!gridSurface || gridSurface.contains(document.activeElement)) {
        document.activeElement.blur();
      }
    }
  }, [forgetRows, gridApiRef]);

  const getFocusedCellFromEvent = useCallback((event: KeyboardEvent): { id: GridRowId; field: string } | null => (
    resolveFocusedCellFromEvent(gridApiRef.current, event)
  ), [gridApiRef]);

  const isReadOnlyCell = useCallback((params: GridCellParams<T>): boolean => (
    Boolean(getCellReadOnlyReason?.(getRowForCellEditability(params.row, params.field), params.field))
  ), [getCellReadOnlyReason, getRowForCellEditability]);

  const isActionCellKeyboardNavigable = useCallback((params: GridCellParams<T>): boolean => (
    hasDedicatedEditor(params.field, params.row) || isReadOnlyCell(params) || Boolean(focusableReadOnlyFields?.includes(params.field))
  ), [focusableReadOnlyFields, hasDedicatedEditor, isReadOnlyCell]);

  const getKeyboardNavigableFieldsForRow = useCallback((rowId: GridRowId): string[] => {
    const api = gridApiRef.current;
    if (!api) {
      return [];
    }
    return api.getVisibleColumns()
      .filter((column) => {
        const row = rowsById.get(String(rowId)) as T | undefined;
        return isCellKeyboardNavigable<T>({
          api,
          columns,
          field: column.field,
          isActionCell: isActionCellKeyboardNavigable,
          isExcludedCell: isReadOnlyCell,
          row,
          rowId,
        });
      })
      .map((column) => column.field);
  }, [columns, gridApiRef, isActionCellKeyboardNavigable, isReadOnlyCell, rowsById]);

  const focusKeyboardNavigableCell = useCallback((
    rowId: GridRowId,
    field: string,
    options: { startEdit: boolean },
  ): void => {
    const rowKey = String(rowId);
    const row = rowsById.get(rowKey);
    const readOnly = Boolean(row && isReadOnlyRow?.(row));
    if (row && !readOnly && !rowSnapshotRef.current.has(rowKey)) {
      rowSnapshotRef.current.set(rowKey, row as T);
    }

    runAfterRowVisible(rowId, () => {
      const api = gridApiRef.current;
      if (!api) {
        return;
      }

      scrollCellIntoView<T>(api, { id: rowId, field });
      focusDataGridKeyboardNavigableCell<T>({
        api,
        cell: { id: rowId, field },
        focusEditInput: !readOnly && !hasDedicatedEditor(field, row)
          && (rowModesModel[rowId]?.mode === GridRowModes.Edit || options.startEdit),
      });

      if (readOnly || !options.startEdit || hasDedicatedEditor(field, row)) {
        return;
      }

      if (rowModesModel[rowId]?.mode === GridRowModes.Edit) {
        setRowModesModel((oldModel) => ({
          ...oldModel,
          [rowId]: { ...oldModel[rowId], mode: GridRowModes.Edit, fieldToFocus: field },
        }));
        return;
      }

      setRowModesModel((oldModel) => ({
        ...oldModel,
        [rowId]: { mode: GridRowModes.Edit, fieldToFocus: field },
      }));
    });
  }, [
    gridApiRef,
    hasDedicatedEditor,
    isReadOnlyRow,
    rowModesModel,
    rowsById,
    runAfterRowVisible,
  ]);

  const getHorizontalNavigationTarget = useCallback((
    rowId: GridRowId,
    field: string,
    direction: 1 | -1,
  ): { id: GridRowId; field: string } | null => (
    getHorizontalKeyboardNavigationTarget(
      getKeyboardNavigableFieldsForRow(rowId),
      rowId,
      field,
      direction,
    )
  ), [getKeyboardNavigableFieldsForRow]);

  const handleReadOnlyCellMouseDown = useCallback((event: React.MouseEvent<HTMLElement>): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    if (isInteractiveCellTarget(target)) {
      return;
    }

    const cellLocation = getCellLocationFromDomTarget(target);
    if (!cellLocation) {
      return;
    }

    if (isCellKeyboardNavigable<T>({
      api: gridApiRef.current,
      field: cellLocation.field,
      isActionCell: isActionCellKeyboardNavigable,
      rowId: cellLocation.id,
    })) {
      return;
    }

    preventReadOnlyCellMouseFocus(event);
  }, [gridApiRef, isActionCellKeyboardNavigable]);

  const hasInvalidRowInEditMode = useMemo(() => {
    if (!hasRowsInEditMode) return false;
    return hasInvalidRowInEditModeState(rowModesModel, rowsById, validateRow);
  }, [hasRowsInEditMode, rowModesModel, rowsById, validateRow]);

  const rowValidationErrors = useMemo(() => {
    if (!getRowValidationErrors) return {};
    return collectRowValidationErrors(rows as T[], getRowValidationErrors);
  }, [getRowValidationErrors, rows]);

  useEffect(() => {
    scrollDrivenRowWindowRef.current = scrollDrivenRowWindow;
  }, [scrollDrivenRowWindow]);

  useEffect(() => {
    unsavedNewRowIdsRef.current = new Set(
      (rows as T[]).filter(isUnsavedNewRow).map((row) => String(row.id)),
    );
  }, [rows]);

  /**
   * Fetch data from API and populate grid
   */
  const fetchData = useCallback(async (): Promise<void> => {
    const requestId = ++fetchRequestIdRef.current;
    setLoading(true);
    try {
      const response = await api.list();
      if (requestId !== fetchRequestIdRef.current) {
        return;
      }
      const dataRows: T[] = response.data.results
        .filter((item): item is T & { id: number } => item.id !== undefined)
        .map(mapToRow);
      rowBeforeDraftSyncRef.current.clear();
      rejectedSaveRowRef.current = null;
      setRows((prevRows) => {
        const pendingNewRows = prevRows.filter(isUnsavedNewRow);
        return pendingNewRows.length > 0 ? [...dataRows, ...pendingNewRows] : dataRows;
      });
      const loadedIds = new Set(dataRows.map((row) => String(row.id)));
      setRowModesModel((prevModel) => {
        let changed = false;
        const nextModel: GridRowModesModel = {};
        for (const [id, entry] of Object.entries(prevModel)) {
          if (loadedIds.has(id) || Number(id) < 0 || unsavedNewRowIdsRef.current.has(id)) {
            nextModel[id] = entry;
          } else {
            changed = true;
          }
        }
        return changed ? nextModel : prevModel;
      });
      orderLoadedRows(dataRows);
      const pendingIds = Array.from(unsavedNewRowIdsRef.current);
      const pendingCount = pendingIds.length;
      if (pendingCount > 0) {
        pendingNewRowScrollRef.current = pendingIds[pendingIds.length - 1] ?? null;
        const lastIndex = dataRows.length + pendingCount - 1;
        if (isContinuousScroll) {
          scrollDrivenRowWindowRef.current?.ensureRowIndexVisible(lastIndex, { forRowCount: dataRows.length + pendingCount });
        } else if (showPaginationControls) {
          setPaginationModel((current) => ({
            ...current,
            page: Math.floor(lastIndex / current.pageSize),
          }));
        }
      }
      setError('');
      setLoadFailed(false);
      setDataFetched(true);
    } catch (err) {
      if (requestId !== fetchRequestIdRef.current) {
        return;
      }
      rejectedSaveRowRef.current = null;
      setError(loadErrorMessage);
      setLoadFailed(true);
      console.error('Error fetching data:', err);
      setDataFetched(true);
    } finally {
      if (requestId === fetchRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, [api, isContinuousScroll, loadErrorMessage, mapToRow, orderLoadedRows, showPaginationControls]);

  useEffect(() => {
    // Only fetch on initial mount
    if (!initialFetchDoneRef.current) {
      initialFetchDoneRef.current = true;
      fetchData();
    }
  }, [fetchData]);

  /**
   * Add initial row if provided and not already processed
   * Only runs once when initialRow is provided and data has finished loading
   */
  useEffect(() => {
    if (initialRow && !initialRowProcessedRef.current && dataFetched && !loading) {
      initialRowProcessedRef.current = true;
      const newRow = { ...createNewRow(), ...initialRow };
      unsavedNewRowIdsRef.current.add(String(newRow.id));
      setRows((oldRows) => [...oldRows, newRow]);
      setStableRowOrder((previousOrder) => [...previousOrder, newRow.id]);
      setSelectedRowIds([newRow.id]);
      if (isContinuousScroll) {
        scrollDrivenRowWindow.ensureRowIndexVisible(rows.length, { forRowCount: rows.length + 1 });
      }
      // Set row to edit mode after a small delay to ensure row is added first
      setTimeout(() => {
        const fieldToFocus = columns.find((column) => column.editable !== false)?.field ?? columns[0]?.field;
        pendingNewRowFocusRef.current = newRow.id;
        setRowModesModel((oldModel) => ({
          ...oldModel,
          [newRow.id]: { mode: GridRowModes.Edit, fieldToFocus },
        }));
      }, 0);
    }
  }, [
    columns,
    createNewRow,
    dataFetched,
    initialRow,
    isContinuousScroll,
    loading,
    rows.length,
    scrollDrivenRowWindow,
    setSelectedRowIds,
  ]);

  /**
   * Handle adding a new row to the grid
   */
  const handleAddClick = useCallback((): void => {
    const newRow = createNewRow();
    unsavedNewRowIdsRef.current.add(String(newRow.id));
    pendingNewRowFocusRef.current = newRow.id;
    setRows((oldRows) => [...oldRows, newRow]);
    setStableRowOrder((previousOrder) => [...previousOrder, newRow.id]);
    setRowModesModel((oldModel) => ({
      ...oldModel,
      [newRow.id]: { mode: GridRowModes.Edit, fieldToFocus: columns[0]?.field },
    }));
    if (isContinuousScroll) {
      scrollDrivenRowWindow.ensureRowIndexVisible(rows.length, { forRowCount: rows.length + 1 });
    } else if (showPaginationControls) {
      setPaginationModel((current) => ({
        ...current,
        page: Math.floor(rows.length / current.pageSize),
      }));
    }
  }, [columns, createNewRow, isContinuousScroll, rows.length, scrollDrivenRowWindow, showPaginationControls]);

  useEffect(() => {
    const id = pendingNewRowFocusRef.current;
    if (id === null) return;
    const mode = rowModesModel[id];
    if (mode?.mode !== GridRowModes.Edit || !mode.fieldToFocus) return;
    const field = mode.fieldToFocus;

    // The new row can sit outside the rendered viewport even on the same page.
    const frame = requestAnimationFrame(() => {
      if (pendingNewRowFocusRef.current !== id) return;
      pendingNewRowFocusRef.current = null;
      focusKeyboardNavigableCell(id, field, { startEdit: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusKeyboardNavigableCell, rowModesModel]);

  useEffect(() => {
    if (loading) return;
    const pendingRowKey = pendingNewRowScrollRef.current;
    if (pendingRowKey === null) return;
    if (!unsavedNewRowIdsRef.current.has(pendingRowKey)) {
      pendingNewRowScrollRef.current = null;
      return;
    }
    const targetRowIndex = rowsForGrid.findIndex((row) => String(row.id) === pendingRowKey);
    if (targetRowIndex < 0) {
      pendingNewRowScrollRef.current = null;
      return;
    }
    const targetRow = rowsForGrid[targetRowIndex];
    if (isContinuousScroll || showPaginationControls) {
      const targetPage = Math.floor(targetRowIndex / activePaginationModel.pageSize);
      if (targetPage !== activePaginationModel.page) {
        return;
      }
    }

    // Loaded rows can push an already-focused new row below the visible area
    // without changing the page or re-running new-row focus. Scroll it back
    // into view once layout settles without stealing focus or typed input.
    const frame = requestAnimationFrame(() => {
      pendingNewRowScrollRef.current = null;
      const api = gridApiRef.current;
      if (!api?.scrollToIndexes) {
        return;
      }
      const rowIndex = api.getRowIndexRelativeToVisibleRows?.(targetRow.id);
      if (typeof rowIndex === 'number' && rowIndex >= 0) {
        api.scrollToIndexes({ rowIndex });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [
    activePaginationModel.page,
    activePaginationModel.pageSize,
    gridApiRef,
    isContinuousScroll,
    loading,
    rowsForGrid,
    showPaginationControls,
  ]);

  const clearRejectedSaveForRow = useCallback((rowKey?: string): void => {
    if (!rowKey || rejectedSaveRowRef.current?.rowKey === rowKey) {
      rejectedSaveRowRef.current = null;
    }
  }, []);

  const handleDiscardRowChanges = useCallback((rowId: GridRowId): void => {
    const rowKey = String(rowId);
    const snapshot = rowSnapshotRef.current.get(rowKey);
    const currentRow = rowsById.get(rowKey) ?? snapshot;
    const resolvedRowId = currentRow?.id ?? rowId;
    canceledRowIdsRef.current.add(rowKey);
    onRowChangesDiscarded?.(resolvedRowId);
    clearRejectedSaveForRow(rowKey);
    setError('');
    setSaveErrorAction(null);
    // Escape's default MUI behavior (which normally restores keyboard focus
    // to the cell) is intentionally suppressed above so Escape can cancel
    // instead of just exiting edit mode — so focus has to be restored here,
    // or it's left stranded outside the grid entirely once the edit input
    // unmounts.
    const currentRowMode = rowModesModel[resolvedRowId] ?? rowModesModel[rowKey];
    const fieldToRestoreFocus = (currentRowMode?.mode === GridRowModes.Edit ? currentRowMode.fieldToFocus : undefined)
      ?? (activeEditCellRef.current && String(activeEditCellRef.current.id) === rowKey ? activeEditCellRef.current.field : undefined)
      ?? columns.find((column) => column.editable !== false)?.field;
    const rowWasRemoved = Boolean(currentRow && isUnsavedDraftRow(currentRow));

    if (rowWasRemoved) {
      unsavedNewRowIdsRef.current.delete(rowKey);
      setRows((prevRows) => prevRows.filter((row) => String(row.id) !== rowKey));
      setStableRowOrder((previousOrder) => previousOrder.filter((orderedId) => String(orderedId) !== rowKey));
      rowSnapshotRef.current.delete(rowKey);
    } else if (snapshot) {
      setRows((prevRows) => prevRows.map((row) => (String(row.id) === rowKey ? snapshot : row)));
    }

    forgetRows(rowKey);
    setRowModesModel((oldModel) => {
      const nextModel = { ...oldModel };
      if (rowKey !== String(resolvedRowId)) {
        delete nextModel[rowKey];
      }
      nextModel[resolvedRowId] = { mode: GridRowModes.View, ignoreModifications: true };
      return nextModel;
    });
    clearSavedRowInteractionState(resolvedRowId, resolvedRowId, { preserveFocus: false });
    window.setTimeout(() => {
      canceledRowIdsRef.current.delete(rowKey);
    }, 0);
    if (fieldToRestoreFocus && !rowWasRemoved) {
      requestAnimationFrame(() => {
        gridApiRef.current?.setCellFocus(resolvedRowId, fieldToRestoreFocus);
        gridApiRef.current?.getCellElement?.(resolvedRowId, fieldToRestoreFocus)?.focus({ preventScroll: true });
      });
    }
  }, [clearRejectedSaveForRow, clearSavedRowInteractionState, columns, forgetRows, gridApiRef, onRowChangesDiscarded, rowModesModel, rowsById]);

  const handleDiscardActiveRowEdits = useCallback((): void => {
    const editIds = Object.entries(rowModesModel)
      .filter(([, mode]) => mode.mode === GridRowModes.Edit)
      .map(([id]) => id);
    for (const id of editIds) {
      handleDiscardRowChanges(id);
    }
  }, [handleDiscardRowChanges, rowModesModel]);

  const getDraftRow = useCallback((rowId: GridRowId): T | null => {
    const api = gridApiRef.current;
    if (!api) {
      return null;
    }
    const baseRow = (rowsById.get(String(rowId)) as T | undefined) ?? (api.getRow(rowId) as T | null);
    if (!baseRow) {
      return null;
    }
    return readDraftRow(api, columns, baseRow, rowId, companionFields);
  }, [columns, companionFields, gridApiRef, rowsById]);

  const mergeVisibleEditInputValues = useCallback((rowId: GridRowId, draftRow: T): T => (
    mergeVisibleDateEditInputValues(
      gridApiRef.current?.rootElementRef?.current ?? null,
      columns,
      rowId,
      draftRow,
      sortLocale,
    )
  ), [columns, gridApiRef, sortLocale]);

  /** Whether the grid currently offers an inline editor for this cell. */
  const isEditableCell = useCallback((rowId: GridRowId, field: string): boolean => {
    if (!columns.find((column) => column.field === field)?.editable) {
      return false;
    }
    const api = gridApiRef.current;
    try {
      return api?.isCellEditable(api.getCellParams(rowId, field)) ?? true;
    } catch {
      return true;
    }
  }, [columns, gridApiRef]);

  /**
   * MUI keeps `Date` objects in the edit state of a date column and formats
   * them without passing them through `valueGetter`, so a raw ISO string from
   * row state would throw while the cell renders. Row state stays the string
   * it always was; only the value handed to the edit session is coerced.
   */
  const toEditCellValue = useCallback((field: string, value: unknown): unknown => {
    const columnType = columns.find((column) => column.field === field)?.type;
    return columnType === 'date' || columnType === 'dateTime'
      ? toGridDateValue(value, sortLocale)
      : value;
  }, [columns, sortLocale]);

  const applyDraftValues = useCallback(async (rowId: GridRowId, values: Partial<T>): Promise<void> => {
    const rowKey = String(rowId);
    const isEditing = rowModesModel[rowId]?.mode === GridRowModes.Edit;
    const targetRow = rowsById.get(rowKey) as T | undefined;
    if (targetRow && isReadOnlyRow?.(targetRow)) return;
    const api = gridApiRef.current;

    if (isEditing && api) {
      const session = gridEditRowsStateSelector(gridApiRef)?.[rowId];
      const editUpdates = Object.entries(values).flatMap(([fieldKey, fieldValue]) => {
        // MUI throws for a field that has no editor in the open edit session, so values for
        // read-only or dialog-edited columns, and for ones that became editable after the edit
        // started, are carried by the `setRows` merge below instead.
        if (fieldKey === 'id' || fieldKey === 'isNew' || (session && !session[fieldKey]) || !isEditableCell(rowId, fieldKey)) {
          return [];
        }
        return [
          api.setEditCellValue({
            id: rowId,
            field: fieldKey,
            value: toEditCellValue(fieldKey, fieldValue),
          }),
        ];
      });
      await Promise.allSettled(editUpdates);
    }

    clearRejectedSaveForRow(rowKey);
    rememberRowBeforeDraftSync(rowKey);
    setRows((previousRows) =>
      previousRows.map((row) =>
        String(row.id) === rowKey ? ({ ...row, ...values } as T) : row,
      ),
    );
    if (targetRow) {
      const nextRow = { ...targetRow, ...values } as T;
      const fieldErrors = getRowValidationErrors?.(nextRow) ?? {};
      setRowFieldErrors(rowKey, fieldErrors);
    }
    markRowDirty(rowKey);
  }, [clearRejectedSaveForRow, getRowValidationErrors, gridApiRef, isEditableCell, isReadOnlyRow, markRowDirty, rememberRowBeforeDraftSync, rowModesModel, rowsById, setRowFieldErrors, toEditCellValue]);

  const runBeforeSaveGate = useCallback(async (row: T, original?: T): Promise<T | 'unchanged' | RowSaveFieldErrors | null> => {
    if (!onBeforeSaveRow) {
      return row;
    }
    const saveDecision = await onBeforeSaveRow(row, original);
    if (saveDecision === 'unchanged' || isRowSaveFieldErrors(saveDecision)) return saveDecision;
    if (saveDecision === false) {
      return null;
    }
    if (saveDecision !== true && saveDecision !== null && typeof saveDecision === 'object') {
      return { ...row, ...saveDecision } as T;
    }
    return row;
  }, [onBeforeSaveRow]);

  const waitForPendingEditCellUpdates = useCallback(async (): Promise<void> => {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }, []);

  const prepareRowForSave = useCallback(async (rowId: GridRowId): Promise<T | null> => {
    await waitForPendingEditCellUpdates();
    const draftRow = getDraftRow(rowId);
    if (!draftRow) {
      return rowsById.get(String(rowId)) as T | undefined ?? null;
    }
    return mergeVisibleEditInputValues(rowId, draftRow);
  }, [getDraftRow, mergeVisibleEditInputValues, rowsById, waitForPendingEditCellUpdates]);

  const getCurrentEditableRow = useCallback((rowId: GridRowId): T | null => {
    const draftRow = getDraftRow(rowId);
    if (draftRow) {
      return mergeVisibleEditInputValues(rowId, draftRow);
    }
    return rowsById.get(String(rowId)) as T | undefined ?? null;
  }, [getDraftRow, mergeVisibleEditInputValues, rowsById]);

  const isRejectedRowUnchanged = useCallback((rowId: GridRowId): boolean => {
    const rejected = rejectedSaveRowRef.current;
    if (!rejected || !error || showsLoadError || rejected.rowKey !== String(rowId)) {
      return false;
    }
    const currentRow = getCurrentEditableRow(rowId);
    if (!currentRow) {
      return false;
    }
    return areRowDraftValuesEqual(columns, currentRow, rejected.row, gridApiRef, dialogEditFields, companionFields);
  }, [columns, companionFields, dialogEditFields, error, getCurrentEditableRow, gridApiRef, showsLoadError]);

  const focusEditErrorAlertAction = useCallback((): boolean => {
    notesPreview.close();
    return focusFirstGridEditErrorAction(errorAlertRef.current);
  }, [notesPreview]);

  const hasVisibleEditInputValue = useCallback((rowId: GridRowId): boolean => {
    const root = gridApiRef.current?.rootElementRef?.current;
    if (!root) {
      return false;
    }
    const rowElement = root.querySelector<HTMLElement>(
      `[role="row"][data-id="${cssEscape(String(rowId))}"]`,
    );
    if (!rowElement) {
      return false;
    }

    return Array.from(
      rowElement.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        '.MuiDataGrid-cell--editing input:not([type="hidden"]):not([aria-hidden="true"]), .MuiDataGrid-cell--editing textarea',
      ),
    ).some((input) => input.value.trim().length > 0);
  }, [gridApiRef]);

  const commitEditedRowDraftForKeyboardNavigation = useCallback((
    rowId: GridRowId,
    options: { syncRows: boolean },
  ): boolean => {
    const rowKey = String(rowId);
    if (!isRejectedRowUnchanged(rowId)) {
      clearRejectedSaveForRow(rowKey);
      setError((currentError) => (currentError ? '' : currentError));
      setSaveErrorAction(null);
    }
    markRowDirty(rowKey);

    if (!options.syncRows) {
      return true;
    }

    const draftRow = getDraftRow(rowId);
    if (!draftRow) {
      return true;
    }

    rememberRowBeforeDraftSync(rowKey);
    setRows((prevRows) =>
      prevRows.map((row) => (String(row.id) === rowKey ? draftRow : row)),
    );
    return true;
  }, [clearRejectedSaveForRow, getDraftRow, isRejectedRowUnchanged, markRowDirty, rememberRowBeforeDraftSync]);

  const navigateFromEditedCell = useCallback((
    current: { id: GridRowId; field: string },
    target: { id: GridRowId; field: string },
    options: { startTargetEdit: boolean },
  ): void => {
    if (current.id === target.id && current.field === target.field) {
      return;
    }

    const isSameRow = String(current.id) === String(target.id);
    const targetHasDedicatedEditor = hasDedicatedEditor(target.field, rowsById.get(String(target.id)));
    const canCommitCurrentDraft = commitEditedRowDraftForKeyboardNavigation(current.id, {
      syncRows: !isSameRow || targetHasDedicatedEditor,
    });
    if (!canCommitCurrentDraft) {
      return;
    }

    if (isSameRow) {
      internalEditNavigationRowIdRef.current = String(current.id);
      focusKeyboardNavigableCell(target.id, target.field, {
        startEdit: options.startTargetEdit,
      });
      window.requestAnimationFrame(() => {
        if (internalEditNavigationRowIdRef.current === String(current.id)) {
          internalEditNavigationRowIdRef.current = null;
        }
      });
      return;
    }

    if (rowModesModel[current.id]?.mode === GridRowModes.Edit) {
      setRowModesModel((oldModel) => ({
        ...oldModel,
        [current.id]: { mode: GridRowModes.View, ignoreModifications: true },
      }));
    }

    focusKeyboardNavigableCell(target.id, target.field, {
      startEdit: options.startTargetEdit,
    });
  }, [
    commitEditedRowDraftForKeyboardNavigation,
    focusKeyboardNavigableCell,
    hasDedicatedEditor,
    rowModesModel,
    rowsById,
  ]);

  const recoverSameRowNavigationFromTabEvent = useCallback((
    rowId: GridRowId,
    event: { key?: string; shiftKey?: boolean },
  ): boolean => {
    if (event.key !== 'Tab') {
      return false;
    }

    const current = activeEditCellRef.current;
    if (!current || String(current.id) !== String(rowId)) {
      return false;
    }

    const direction = event.shiftKey ? -1 : 1;
    const sameRowTarget = getHorizontalNavigationTarget(current.id, current.field, direction);
    if (!sameRowTarget) {
      return false;
    }

    navigateFromEditedCell(current, sameRowTarget, {
      startTargetEdit: !hasDedicatedEditor(sameRowTarget.field, rowsById.get(String(rowId))),
    });
    return true;
  }, [
    getHorizontalNavigationTarget,
    hasDedicatedEditor,
    navigateFromEditedCell,
    rowsById,
  ]);

  const handleEditableRowEditStop: GridEventListener<'rowEditStop'> = useCallback((params, event, details): void => {
    if (params.reason === GridRowEditStopReasons.rowFocusOut) {
      if (isAnyContextMenuOpen() || isContextMenuDismissGestureInProgress()
        || document.activeElement?.closest('[data-grid-view-control]')
        || isDialogInteraction(event)) {
        event.defaultMuiPrevented = true;
        return;
      }

      const rowKey = String(params.id);
      if (internalEditNavigationRowIdRef.current === rowKey) {
        internalEditNavigationRowIdRef.current = null;
        event.defaultMuiPrevented = true;
        return;
      }
      internalEditNavigationRowIdRef.current = null;

      if (recoverSameRowNavigationFromTabEvent(params.id, event as unknown as { key?: string; shiftKey?: boolean })) {
        event.defaultMuiPrevented = true;
        return;
      }

      const currentRow = getCurrentEditableRow(params.id);
      if (
        currentRow &&
        isUnsavedDraftRow(currentRow) &&
        isNewRowEmpty(currentRow) &&
        !hasVisibleEditInputValue(params.id)
      ) {
        event.defaultMuiPrevented = true;
        handleDiscardRowChanges(params.id);
        return;
      }
    }

    if (params.reason === GridRowEditStopReasons.escapeKeyDown) {
      handleDiscardRowChanges(params.id);
    }
    activeEditCellRef.current = null;
    handleRowEditStop(params, event, details);
  }, [
    getCurrentEditableRow,
    handleDiscardRowChanges,
    hasVisibleEditInputValue,
    isNewRowEmpty,
    recoverSameRowNavigationFromTabEvent,
  ]);

  const rowModesModelRef = useRef(rowModesModel);
  useEffect(() => {
    rowModesModelRef.current = rowModesModel;
  }, [rowModesModel]);
  /**
   * Brings a row just pinned to the top into view. Skipped when the save was
   * triggered by moving into another row: scrolling away would pull that row
   * out from under the user.
   */
  const scrollToTopUnlessEditingElsewhere = useCallback((savedDraftKey: string): void => {
    window.setTimeout(() => {
      const isEditingElsewhere = Object.entries(rowModesModelRef.current).some(
        ([rowKey, mode]) => mode.mode === GridRowModes.Edit && rowKey !== savedDraftKey,
      );
      if (isEditingElsewhere) {
        return;
      }
      if (isContinuousScroll) {
        scrollDrivenRowWindow.ensureRowIndexVisible(0);
      }
      gridApiRef.current?.scrollToIndexes?.({ rowIndex: 0 });
    }, 0);
  }, [gridApiRef, isContinuousScroll, scrollDrivenRowWindow]);

  const pickIdentifiableFieldErrors = useCallback(
    (fieldErrors: Record<string, string>, row: T): Record<string, string> => {
      const mapped = resolveSaveErrorFields ? resolveSaveErrorFields(fieldErrors, row) : fieldErrors;
      return Object.fromEntries(
        Object.entries(mapped).filter(([field, message]) => Boolean(message) && identifiableErrorColumnFields.has(field)),
      );
    },
    [identifiableErrorColumnFields, resolveSaveErrorFields],
  );

  const saveResolvedRow = useCallback(async (
    rowAfterSaveGate: T,
    draftSnapshotForRejection?: T,
  ): Promise<T> => {
    const rowKey = String(rowAfterSaveGate.id);
    const rejectedSnapshot = draftSnapshotForRejection ?? rowAfterSaveGate;
    // Validate required fields
    const validationError = validateRow(rowAfterSaveGate);
    const fieldErrors = getRowValidationErrors?.(rowAfterSaveGate) ?? {};
    setRowFieldErrors(rowKey, fieldErrors);
    if (validationError) {
      setRowSaveErrorFields(rowKey, pickIdentifiableFieldErrors(fieldErrors, rowAfterSaveGate));
      rejectedSaveRowRef.current = { rowKey, row: rejectedSnapshot };
      if (rowAfterSaveGate.isNew) {
        throw new Error(validationError);
      }
      setError(validationError);
      throw new Error(validationError);
    }

    try {
      if (rowAfterSaveGate.isNew) {
        // Create new item via API
        const apiData = await mapToApiData(rowAfterSaveGate);
        const response = await api.create(apiData);
        clearRejectedSaveForRow(rowKey);
        setError('');
        if (!response.data.id) {
          throw new InvalidSaveResponse('API response missing ID');
        }

        // Remove the temporary row and add the saved row
        const savedRow = mapToRow(response.data as T);
        unsavedNewRowIdsRef.current.delete(rowKey);
        rowSnapshotRef.current.set(String(savedRow.id), savedRow);
        setRows((prevRows) => {
          // Remove the temporary row with negative ID
          const filteredRows = prevRows.filter(row => row.id !== rowAfterSaveGate.id);
          // Add the saved row at the beginning
          return [savedRow, ...filteredRows];
        });
        if (pinCreatedRowsToTop) {
          setStableRowOrder((previousOrder) => [
            savedRow.id,
            ...previousOrder.filter((orderedId) => String(orderedId) !== rowKey),
          ]);
          createdRowPinning.pin(savedRow.id);
          scrollToTopUnlessEditingElsewhere(rowKey);
        } else {
          setStableRowOrder((previousOrder) =>
            previousOrder.map((orderedId) => (String(orderedId) === rowKey ? savedRow.id : orderedId)),
          );
        }
        clearSavedRowInteractionState(rowAfterSaveGate.id, savedRow.id);

        return savedRow;
      } else {
        // Update existing item via API
        const apiData = await mapToApiData(rowAfterSaveGate);
        const response = await api.update(rowAfterSaveGate.id, apiData);
        clearRejectedSaveForRow(rowKey);
        setError('');
        if (!response.data.id) {
          throw new InvalidSaveResponse('API response missing ID');
        }
        // Map the response through mapToRow to ensure all fields are properly formatted
        // This is important for auto-calculated fields like harvest dates
        const mappedRow = mapToRow(response.data as T);
        rowSnapshotRef.current.set(String(mappedRow.id), mappedRow);
        clearSavedRowInteractionState(rowAfterSaveGate.id, mappedRow.id);
        return mappedRow;
      }
    } catch (err) {
      if (isSaveErrorHandled?.(err)) {
        clearRejectedSaveForRow(rowKey);
        throw err;
      }
      // Extract user-friendly error message and any identifiable field errors
      let apiFieldErrors: Record<string, string> = {};
      const extractedMessage = extractApiErrorMessage(err, t, saveErrorMessage, 'grid_save', (fields) => {
        apiFieldErrors = fields;
      });
      const errorMessage = getSaveErrorMessage?.(err, rowAfterSaveGate) ?? extractedMessage;
      rejectedSaveRowRef.current = { rowKey, row: rejectedSnapshot };
      setRowSaveErrorFields(rowKey, pickIdentifiableFieldErrors(apiFieldErrors, rowAfterSaveGate));
      setError(errorMessage);
      setSaveErrorAction({ message: errorMessage, action: getSaveErrorAction?.(err, rowAfterSaveGate) ?? null });
      console.error('Error saving data:', err);
      throw new Error(errorMessage, { cause: err });
    }
  }, [
    api,
    clearRejectedSaveForRow,
    clearSavedRowInteractionState,
    createdRowPinning,
    getRowValidationErrors,
    getSaveErrorAction,
    getSaveErrorMessage,
    isSaveErrorHandled,
    mapToApiData,
    mapToRow,
    pickIdentifiableFieldErrors,
    pinCreatedRowsToTop,
    saveErrorMessage,
    scrollToTopUnlessEditingElsewhere,
    setRowFieldErrors,
    setRowSaveErrorFields,
    t,
    validateRow,
  ]);

  const processRowUpdate = useCallback(async (newRow: T): Promise<T> => {
    const rowKey = String(newRow.id);
    const original = rowsById.get(rowKey);
    if (original && isReadOnlyRow?.(original)) return original;
    if (canceledRowIdsRef.current.has(rowKey)) {
      canceledRowIdsRef.current.delete(rowKey);
      clearRejectedSaveForRow(rowKey);
      setError('');
      forgetRows(rowKey);
      return rowSnapshotRef.current.get(rowKey) ?? newRow;
    }

    const inFlightSave = rowSavePromisesRef.current.get(rowKey);
    if (inFlightSave) {
      return inFlightSave;
    }

    // Clear previous error before validating
    // This ensures dropdown selections and other changes trigger fresh validation
    clearRejectedSaveForRow(rowKey);
    setError('');
    setRowSaveErrorFields(rowKey, {});
    if (showPendingRowSaves) saveStatus.setSaving(rowKey, true);

    const savePromise = (async (): Promise<T> => {
      const rowBeforeEdit = rowBeforeDraftSyncRef.current.get(rowKey) ?? original;
      const rowAfterSaveGate = await runBeforeSaveGate(newRow, rowBeforeEdit);
      if (isRowSaveFieldErrors(rowAfterSaveGate)) {
        const identifiable = pickIdentifiableFieldErrors(rowAfterSaveGate.fieldErrors, newRow);
        setError('');
        setSaveErrorAction(null);
        setRowFieldErrors(rowKey, rowAfterSaveGate.fieldErrors);
        setRowSaveErrorFields(rowKey, identifiable);
        setRowModesModel((oldModel) => ({
          ...oldModel,
          [newRow.id]: { mode: GridRowModes.Edit },
        }));
        const orderedInvalid = columns
          .map((column) => column.field)
          .find((field) => Boolean(rowAfterSaveGate.fieldErrors[field]));
        const targetField = rowAfterSaveGate.focusField
          ?? orderedInvalid
          ?? Object.keys(rowAfterSaveGate.fieldErrors)[0];
        if (targetField) {
          window.setTimeout(() => {
            const cellElement = gridApiRef.current?.getCellElement?.(newRow.id, targetField);
            const hasEditor = Boolean(cellElement?.querySelector('input, textarea, [role="combobox"], [role="textbox"]'));
            focusDataGridKeyboardNavigableCell<T>({
              api: gridApiRef.current,
              cell: { id: newRow.id, field: targetField },
              focusEditInput: hasEditor,
            });
          }, 0);
        }
        throw new SaveBlockedError();
      }
      if (!rowAfterSaveGate) {
        setRowModesModel((oldModel) => ({
          ...oldModel,
          [newRow.id]: { mode: GridRowModes.Edit },
        }));
        throw new SaveBlockedError();
      }

      let savedRow: T;
      if (rowAfterSaveGate === 'unchanged') {
        savedRow = original ?? newRow;
        clearSavedRowInteractionState(newRow.id);
      } else {
        savedRow = await saveResolvedRow(rowAfterSaveGate, newRow);
      }
      setRowModesModel((oldModel) => ({
        ...oldModel,
        [newRow.id]: { mode: GridRowModes.View, ignoreModifications: true },
      }));
      return savedRow;
    })();
    rowSavePromisesRef.current.set(rowKey, savePromise);
    try {
      return await savePromise;
    } finally {
      rowSavePromisesRef.current.delete(rowKey);
      if (showPendingRowSaves) saveStatus.setSaving(rowKey, false);
    }
  }, [
    clearRejectedSaveForRow,
    clearSavedRowInteractionState,
    columns,
    forgetRows,
    gridApiRef,
    isReadOnlyRow,
    pickIdentifiableFieldErrors,
    rowsById,
    runBeforeSaveGate,
    saveResolvedRow,
    saveStatus,
    setRowFieldErrors,
    setRowSaveErrorFields,
    showPendingRowSaves,
  ]);

  const handleProcessRowUpdateError = useCallback((error: unknown): void => {
    if (isSaveBlockedError(error)) {
      return;
    }
    console.error('Row update error:', error);
    if (isSaveErrorHandled?.(error)) {
      return;
    }
    if (error instanceof Error && error.message) {
      setError(error.message);
      return;
    }
    const errorMessage = extractApiErrorMessage(error, t, saveErrorMessage);
    setError(errorMessage);
  }, [isSaveErrorHandled, saveErrorMessage, t]);

  const commitDraftValues = useCallback(async (rowId: GridRowId, values: Partial<T>): Promise<void> => {
    const rowKey = String(rowId);
    await applyDraftValues(rowId, values);

    const draftRow = getDraftRow(rowId);
    const baseRow = draftRow ?? (rowsById.get(rowKey) as T | undefined);
    if (!baseRow || isReadOnlyRow?.(baseRow)) {
      return;
    }

    const rowToSave = { ...baseRow, ...values } as T;
    try {
      const savedRow = await saveResolvedRow(rowToSave);
      setRows((prevRows) =>
        prevRows.map((currentRow) =>
          String(currentRow.id) === rowKey ? savedRow : currentRow,
        ),
      );
      gridApiRef.current?.stopRowEditMode({ id: rowId, ignoreModifications: true });
      setRowModesModel((oldModel) => ({
        ...oldModel,
        [rowId]: { mode: GridRowModes.View, ignoreModifications: true },
      }));
    } catch (error) {
      setRowModesModel((oldModel) => ({
        ...oldModel,
        [rowId]: { mode: GridRowModes.Edit },
      }));
      handleProcessRowUpdateError(error);
    }
  }, [applyDraftValues, getDraftRow, gridApiRef, handleProcessRowUpdateError, isReadOnlyRow, rowsById, saveResolvedRow]);

  const applyDialogEditValues = useCallback(async (
    rowId: GridRowId,
    values: Partial<T>,
  ): Promise<boolean> => {
    const rowKey = String(rowId);
    const baseRow = getDraftRow(rowId) ?? (rowsById.get(rowKey) as T | undefined);
    if (!baseRow || isReadOnlyRow?.(baseRow)) return false;

    try {
      if (rowModesModel[rowId]?.mode === GridRowModes.Edit) {
        // The row's own save cycle persists the picker result with its other edits.
        await applyDraftValues(rowId, values);
        return true;
      }

      const savedRow = await processRowUpdate({ ...baseRow, ...values } as T);
      setRows((previousRows) =>
        previousRows.map((currentRow) =>
          String(currentRow.id) === rowKey ? savedRow : currentRow,
        ),
      );
      return true;
    } catch (error) {
      if (isSaveBlockedError(error)) {
        // Validation opened the row editor. Keep the proposed bed in its draft
        // so adjusting the area can finish saving the same selection.
        await applyDraftValues(rowId, values);
      }
      handleProcessRowUpdateError(error);
      return false;
    }
  }, [
    applyDraftValues,
    getDraftRow,
    handleProcessRowUpdateError,
    isReadOnlyRow,
    processRowUpdate,
    rowModesModel,
    rowsById,
  ]);

  /** Saves the row and resolves to the saved row (a created row carries its
   * server id), or to null when the save was blocked or failed. */
  const saveRow = useCallback(async (rowId: GridRowId): Promise<T | null> => {
    const preparedRow = await prepareRowForSave(rowId);
    if (!preparedRow) {
      return null;
    }

    try {
      const savedRow = await processRowUpdate(preparedRow);
      setRowModesModel((oldModel) => ({
        ...oldModel,
        [rowId]: { mode: GridRowModes.View, ignoreModifications: true },
      }));
      setRows((prevRows) =>
        prevRows.some((currentRow) => String(currentRow.id) === String(rowId))
          ? prevRows.map((currentRow) =>
            String(currentRow.id) === String(rowId) ? savedRow : currentRow,
          )
          : prevRows,
      );
      return savedRow;
    } catch (error) {
      handleProcessRowUpdateError(error);
      return null;
    }
  }, [
    handleProcessRowUpdateError,
    prepareRowForSave,
    processRowUpdate,
  ]);

  const handleSaveRow = useCallback(
    async (rowId: GridRowId): Promise<boolean> => (await saveRow(rowId)) !== null,
    [saveRow],
  );

  const rowShortcutSaveInFlightRef = useRef(new Set<string>());
  const saveRowFromShortcut = useCallback(async (rowId: GridRowId): Promise<void> => {
    const rowKey = String(rowId);
    if (rowShortcutSaveInFlightRef.current.has(rowKey)) {
      return;
    }
    rowShortcutSaveInFlightRef.current.add(rowKey);
    try {
      await handleSaveRow(rowId);
    } finally {
      rowShortcutSaveInFlightRef.current.delete(rowKey);
    }
  }, [handleSaveRow]);

  const handleSelectEditMenuClose = useCallback((rowId: GridRowId, _field: string, event: unknown): void => {
    const rowMode = rowModesModel[rowId] ?? rowModesModel[String(rowId)];
    if (rowMode?.mode !== GridRowModes.Edit || isSelectEditMenuInternalCloseTarget(event)) {
      return;
    }

    if (isSelectEditMenuEscapeClose(event)) {
      const currentRow = getCurrentEditableRow(rowId);
      const originalRow = rowBeforeDraftSyncRef.current.get(String(rowId)) ?? rowsById.get(String(rowId));
      const hasRowSaveError = Boolean(error) || Object.keys(saveErrorFields[String(rowId)] ?? {}).length > 0;
      const isUntouchedNewRow = Boolean(
        currentRow
        && isUnsavedDraftRow(currentRow)
        && isNewRowEmpty(currentRow)
        && !hasVisibleEditInputValue(rowId),
      );
      const isUnchangedExistingRow = Boolean(
        currentRow
        && originalRow
        && !isUnsavedDraftRow(currentRow)
        && areEditableRowFieldsUnchanged(columns, currentRow, originalRow as T, gridApiRef, companionFields),
      );
      if (!hasRowSaveError && (isUntouchedNewRow || isUnchangedExistingRow)) {
        handleDiscardRowChanges(rowId);
      }
      return;
    }

    const rowElement = gridApiRef.current?.rootElementRef?.current?.querySelector<HTMLElement>(
      `[role="row"][data-id="${cssEscape(String(rowId))}"]`,
    );
    if (!rowElement || !isSelectEditMenuCloseOutsideElement(event, rowElement)) {
      return;
    }

    void handleSaveRow(rowId);
  }, [
    columns,
    companionFields,
    error,
    getCurrentEditableRow,
    gridApiRef,
    handleDiscardRowChanges,
    handleSaveRow,
    hasVisibleEditInputValue,
    isNewRowEmpty,
    rowModesModel,
    rowsById,
    saveErrorFields,
  ]);

  const selectEditCellContextValue = useMemo<SelectEditCellContextValue>(() => ({
    request: selectEditOpenRequest,
    consumeRequest: consumeSelectEditOpenRequest,
    onMenuClose: handleSelectEditMenuClose,
    restoringFocusRef: restoringEditFocusRef,
  }), [consumeSelectEditOpenRequest, handleSelectEditMenuClose, selectEditOpenRequest]);

  const saveEditedRowAndFocusTarget = useCallback(async (
    current: { id: GridRowId; field: string },
    target: { id: GridRowId; field: string },
    options: { startTargetEdit?: boolean } = {},
  ): Promise<void> => {
    const preparedRow = await prepareRowForSave(current.id);
    if (!preparedRow) {
      return;
    }

    try {
      const savedRow = await processRowUpdate(preparedRow);
      setRows((prevRows) =>
        prevRows.some((currentRow) => String(currentRow.id) === String(current.id))
          ? prevRows.map((currentRow) =>
            String(currentRow.id) === String(current.id) ? savedRow : currentRow,
          )
          : prevRows,
      );
      focusKeyboardNavigableCell(target.id, target.field, {
        startEdit: options.startTargetEdit ?? !hasDedicatedEditor(target.field, rowsById.get(String(target.id))),
      });
    } catch (error) {
      handleProcessRowUpdateError(error);
    }
  }, [
    focusKeyboardNavigableCell,
    handleProcessRowUpdateError,
    hasDedicatedEditor,
    rowsById,
    prepareRowForSave,
    processRowUpdate,
  ]);

  const saveEditedRowAndFocusNextVerticalCell = useCallback((
    current: { id: GridRowId; field: string },
  ): void => {
    const target = getVerticalKeyboardNavigationTarget<T>({
      api: gridApiRef.current,
      columns,
      current,
      direction: 1,
      isActionCell: isActionCellKeyboardNavigable,
      rows: rowsForGrid,
    }) ?? current;

    void saveEditedRowAndFocusTarget(current, target, {
      startTargetEdit: false,
    });
  }, [
    columns,
    gridApiRef,
    isActionCellKeyboardNavigable,
    rowsForGrid,
    saveEditedRowAndFocusTarget,
  ]);

  const handleEditedCellTabNavigation = useCallback((
    current: { id: GridRowId; field: string },
    event: DataGridKeyboardEvent,
  ): boolean => {
    if (
      event.key !== 'Tab'
      || event.altKey
      || event.ctrlKey
      || event.metaKey
      || event.nativeEvent.isComposing
    ) {
      return false;
    }

    activeEditCellRef.current = current;
    const direction = event.shiftKey ? -1 : 1;
    const sameRowTarget = getHorizontalNavigationTarget(current.id, current.field, direction);

    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopImmediatePropagation?.();
    event.defaultMuiPrevented = true;

    if (!sameRowTarget && isRejectedRowUnchanged(current.id) && focusEditErrorAlertAction()) {
      return true;
    }

    const target = sameRowTarget ?? getKeyboardNavigationTarget<T>({
      api: gridApiRef.current,
      columns,
      current,
      direction,
      isActionCell: isActionCellKeyboardNavigable,
      isExcludedCell: isReadOnlyCell,
      rows: rowsForGrid,
      wrapRows: true,
    });

    if (!target) {
      // The dataset's first/last editable cell: commit the row and, only if
      // that succeeds, let the Tab leave the table.
      void saveRow(current.id).then((savedRow) => {
        if (savedRow) {
          requestBoundaryTabExit({ id: savedRow.id, field: current.field }, direction);
        }
      });
      return true;
    }

    if (String(target.id) === String(current.id)) {
      navigateFromEditedCell(current, target, {
        startTargetEdit: !hasDedicatedEditor(target.field, rowsById.get(String(target.id))),
      });
      return true;
    }

    void saveEditedRowAndFocusTarget(current, target);
    return true;
  }, [
    columns,
    focusEditErrorAlertAction,
    getHorizontalNavigationTarget,
    gridApiRef,
    hasDedicatedEditor,
    isActionCellKeyboardNavigable,
    isReadOnlyCell,
    isRejectedRowUnchanged,
    navigateFromEditedCell,
    requestBoundaryTabExit,
    rowsById,
    rowsForGrid,
    saveEditedRowAndFocusTarget,
    saveRow,
  ]);

  const handleGridEditNavigation = useCallback((event: KeyboardEvent): void => {
    // A dedicated editor that hands Tab to its alert's action handles the key itself (#3276).
    if (event.target instanceof Element && event.target.closest('[data-grid-editor-owns-tab]')) return;
    const focusedCell = getFocusedCellFromEvent(event);
    if (!focusedCell || rowModesModel[focusedCell.id]?.mode !== GridRowModes.Edit) {
      return;
    }

    handleEditedCellTabNavigation(focusedCell, event as DataGridKeyboardEvent);
  }, [
    getFocusedCellFromEvent,
    handleEditedCellTabNavigation,
    rowModesModel,
  ]);

  const handleEditTabNavigationFromEventTarget = useCallback((
    target: EventTarget | null,
    event: DataGridKeyboardEvent,
  ): boolean => {
    const gridSurface = gridSurfaceRef.current;
    if (!(target instanceof HTMLElement) || !gridSurface?.contains(target) || target.closest('[data-grid-dedicated-editor]')) {
      return false;
    }

    const current = getCellLocationFromDomTarget(target);
    const isEditingDomTarget = Boolean(
      target.closest('.MuiDataGrid-cell--editing, .MuiDataGrid-row--editing, .ofp-row-editing'),
    );
    if (!current || (!isEditingDomTarget && rowModesModel[current.id]?.mode !== GridRowModes.Edit)) {
      return false;
    }

    return handleEditedCellTabNavigation(current, event);
  }, [handleEditedCellTabNavigation, rowModesModel]);

  useEffect(() => {
    const handleNativeEditTabNavigation = (event: globalThis.KeyboardEvent): void => {
      if (
        event.key !== 'Tab'
        || event.altKey
        || event.ctrlKey
        || event.metaKey
        || event.isComposing
      ) {
        return;
      }

      handleEditTabNavigationFromEventTarget(event.target, wrapNativeKeyboardEvent(event));
    };

    window.addEventListener('keydown', handleNativeEditTabNavigation, { capture: true });
    return () => {
      window.removeEventListener('keydown', handleNativeEditTabNavigation, { capture: true });
    };
  }, [handleEditTabNavigationFromEventTarget]);

  const handleGridSurfaceKeyDownCapture = useCallback((event: KeyboardEvent<HTMLElement>): void => {
    handleEditTabNavigationFromEventTarget(
      event.target,
      event as unknown as DataGridKeyboardEvent,
    );
  }, [handleEditTabNavigationFromEventTarget]);

  const handleEditCellTabNavigation = useCallback<EditCellTabNavigationHandler>((request) => {
    return handleEditedCellTabNavigation(
      { id: request.id, field: request.field },
      request.event as DataGridKeyboardEvent,
    );
  }, [handleEditedCellTabNavigation]);

  const handleSaveAllDirtyRows = useCallback(async (): Promise<boolean> => {
    // Awaits the real save (including the API call) for every dirty row in
    // turn, rather than just flipping rowModesModel to View and hoping MUI's
    // own async commit catches up later. Callers (e.g. the navigation
    // blocker below) may unmount this component right after this resolves,
    // which would cancel a save that hadn't actually started yet.
    const editingRowIds = Object.entries(rowModesModel)
      .filter(([, mode]) => mode.mode === GridRowModes.Edit)
      .map(([id]) => id);
    const editingRowIdKeys = new Set(editingRowIds.map(String));
    const rowsToSave = [...editingRowIds, ...[...dirtyRowIds].filter(rowId => !editingRowIdKeys.has(rowId))];
    let savedAll = true;
    for (const rowId of rowsToSave) {
      if (!await handleSaveRow(rowId)) savedAll = false;
    }
    return savedAll;
  }, [dirtyRowIds, handleSaveRow, rowModesModel]);

  useEffect(() => {
    if (!hasUnsavedChanges) {
      return;
    }

    const handleDocumentPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }
      if (
        target.closest(GRID_VIEW_CONTROL_AND_PORTAL_SELECTOR)
        || target.closest('a[href]')
      ) {
        return;
      }

      const editingRowElements = Object.entries(rowModesModel)
        .filter(([, mode]) => mode.mode === GridRowModes.Edit)
        .map(([id]) => `[role="row"][data-id="${cssEscape(id)}"]`)
        .join(',');
      if (editingRowElements && target.closest(editingRowElements)) {
        return;
      }

      void handleSaveAllDirtyRows();
    };

    document.addEventListener('pointerdown', handleDocumentPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
    };
  }, [handleSaveAllDirtyRows, hasUnsavedChanges, rowModesModel]);

  const rememberRowSnapshotForCellEdit = useCallback((params: GridCellParams<T>): void => {
    const rowKey = String(params.id);
    if (rowSnapshotRef.current.has(rowKey)) {
      return;
    }
    const row = rowsById.get(rowKey);
    if (row) {
      rowSnapshotRef.current.set(rowKey, row as T);
    }
  }, [rowsById]);

  const isCoarsePointer = useIsCoarsePointer();
  const handleBeforeCellEdit = useCallback((params: GridCellParams<T>, trigger: SpreadsheetEditTrigger): void => {
    rememberRowSnapshotForCellEdit(params);
    if (trigger !== 'doubleClick') {
      return;
    }
    // A double click is the pointer way into a cell, as the single click was
    // before: the row turns dirty and a select opens its dropdown right away.
    markRowDirty(String(params.id));
    if (params.colDef?.type === 'singleSelect') {
      requestSelectEditOpenForCell(params.id, params.field);
    }
  }, [markRowDirty, rememberRowSnapshotForCellEdit, requestSelectEditOpenForCell]);

  const resolveLockedCellReason = useCallback((params: GridCellParams<T>) => {
    const row = getRowForCellEditability(params.row, params.field);
    if (notesFieldNames.includes(params.field)) {
      return null;
    }
    const reason = getCellReadOnlyReason?.(row, params.field);
    if (!reason) {
      return null;
    }
    const action = getCellReadOnlyAction?.(row, params.field);
    return action ? { reason, action } : { reason };
  }, [getCellReadOnlyAction, getCellReadOnlyReason, getRowForCellEditability, notesFieldNames]);

  const cellEditing = useSpreadsheetCellEditing<T>({
    spreadsheetMode: !isMobile && !isCoarsePointer,
    apiRef: gridApiRef,
    rowModesModel,
    setRowModesModel,
    // Notes and dialog cells own their editor, so no entry point may pull
    // them into the inline edit mode they never leave through.
    isCellEditable: ({ id, field }) => {
      const row = rowsById.get(String(id));
      return !hasDedicatedEditor(field, row) && (!row || !isReadOnlyRow?.(row));
    },
    getLockedCellReason: resolveLockedCellReason,
    onBeforeEdit: handleBeforeCellEdit,
    onReplaceValue: (params) => markRowDirty(String(params.id)),
    onCancelRowEdit: handleDiscardRowChanges,
    gridContainerRef: gridSurfaceRef,
  });

  const hasContextualRowActions = true;

  const {
    rowActionMenuState,
    longPressFeedbackRowId,
    rowActionMenuOriginRef,
    rowActionMenuListRef,
    openRowActionMenuAt,
    openRowActionContextMenu,
    openRowActionKeyboardContextMenu,
    closeRowActionMenu,
    isRowActionContextMenuTarget,
    clearRowActionMenuForId,
    handleGridTouchStart,
    handleGridTouchMove,
    handleGridTouchEnd,
  } = useDataGridRowActionMenu({
    rowsById,
    hasContextualRowActions,
    markContextMenuHintUsed,
    markTouchContextMenuHintUsed,
    setSelectedRowIds,
    getRowIdFromElement,
  });

  const clearRowInteractionState = useCallback((rowId: GridRowId): void => {
    const rowKey = String(rowId);
    clearRejectedSaveForRow(rowKey);
    setSelectedRowIds((currentSelectedIds) =>
      currentSelectedIds.filter((selectedId) => String(selectedId) !== rowKey),
    );
    forgetRows(rowKey);
    setRowModesModel((previousModel) => {
      const next = { ...previousModel };
      delete next[rowId];
      delete next[rowKey];
      return next;
    });
    rowSnapshotRef.current.delete(rowKey);
    rowBeforeDraftSyncRef.current.delete(rowKey);
    clearRowActionMenuForId(rowId);
  }, [clearRejectedSaveForRow, clearRowActionMenuForId, forgetRows]);

  const moveFocusAwayFromRemovedRow = useCallback((rowId: GridRowId, remainingRows: readonly T[]): void => {
    const rowKey = String(rowId);
    const api = gridApiRef.current as typeof gridApiRef.current & {
      state?: { focus?: { cell?: { id?: GridRowId } | null } };
    };
    const focusedCell = api?.state?.focus?.cell;
    if (focusedCell && String(focusedCell.id) !== rowKey) {
      return;
    }

    const focusField = columns.find((column) => column.editable !== false)?.field ?? columns[0]?.field;
    const fallbackRow = remainingRows.find((row) => String(row.id) !== rowKey);
    if (fallbackRow && focusField) {
      api?.setCellFocus(fallbackRow.id, focusField);
      return;
    }

    if (api?.state?.focus) {
      api.state.focus.cell = null;
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, [columns, gridApiRef]);

  const {
    pendingDeleteWithUndo,
    handleDeleteClick,
    deleteRowCommandRef,
    closeDeleteWithUndoSnackbar,
    undoDeleteWithUndo,
  } = useDataGridDelete<T>({
    rowsById,
    isReadOnlyRow,
    rows,
    stableRowOrder,
    rowModesModel,
    api,
    deleteConfirmMessage,
    deleteErrorMessage,
    saveErrorMessage,
    deleteUndoOptions,
    t,
    mapToApiData,
    reloadRows: fetchData,
    setRows,
    setStableRowOrder,
    setRowModesModel,
    setError,
    clearRowInteractionState,
    moveFocusAwayFromRemovedRow,
  });

  const handleDeleteSelectedRow = useCallback((): void => {
    const selectedRowId = selectedRowIds[0];
    if (!selectedRowId) {
      return;
    }

    handleDeleteClick(selectedRowId)();
  }, [handleDeleteClick, selectedRowIds]);

  const applySavedRowValues = useCallback((rowId: GridRowId, values: Partial<T>): void => {
    const key = String(rowId);
    const snapshot = rowSnapshotRef.current.get(key);
    if (snapshot) rowSnapshotRef.current.set(key, { ...snapshot, ...values });
    const rowBeforeDraftSync = rowBeforeDraftSyncRef.current.get(key);
    if (rowBeforeDraftSync) rowBeforeDraftSyncRef.current.set(key, { ...rowBeforeDraftSync, ...values });
    setRows(current => current.map(row => String(row.id) === key ? { ...row, ...values } : row));
    const api = gridApiRef.current;
    if (!api || api.getRowMode(rowId) !== GridRowModes.Edit) return;
    const draft = gridEditRowsStateSelector(gridApiRef)[rowId];
    if (!draft) return;
    // A side edit already saved itself. Keep separate grid edits, but avoid
    // autosaving old planned values when the row was only opened for that edit.
    const unchanged = Object.entries(draft).every(([field, cell]) => {
      if (cell.isProcessingProps) return false;
      const original = api.getCellValue(rowId, field);
      return cell.value instanceof Date && original instanceof Date
        ? cell.value.getTime() === original.getTime()
        : Object.is(cell.value, original);
    });
    // A row already holding unsaved values of its own keeps its edit session.
    if (unchanged && !rowBeforeDraftSync) handleDiscardRowChanges(rowId);
  }, [gridApiRef, handleDiscardRowChanges]);

  /** Ends a row's edit session without saving, keeping its values in the row, for a fresh one. */
  const closeRowEditKeepingValues = useCallback((rowId: GridRowId, values: Partial<T>): void => {
    flushSync(() => {
      setRows((previousRows) => previousRows.map((row) =>
        String(row.id) === String(rowId) ? ({ ...row, ...values } as T) : row,
      ));
      setRowModesModel((previousModel) => ({
        ...previousModel,
        [rowId]: { mode: GridRowModes.View, ignoreModifications: true },
      }));
    });
  }, [setRowModesModel]);

  /** MUI adds editors only when a row edit starts: a cell that became editable since has none. */
  const lacksEditor = useCallback((rowId: GridRowId, field: string): boolean => (
    !gridEditRowsStateSelector(gridApiRef)?.[rowId]?.[field] && isEditableCell(rowId, field)
  ), [gridApiRef, isEditableCell]);

  const restartRowEdits = useCallback((
    matches: (row: T) => boolean,
    options: { keepFocus?: boolean; getValues?: (row: T) => Partial<T>; onlyMissingEditors?: boolean } = {},
  ): void => {
    const api = gridApiRef.current;
    if (!api) return;
    Object.entries(rowModesModel).forEach(([rowKey, mode]) => {
      const rowId = rowsById.get(rowKey)?.id;
      if (rowId === undefined || mode.mode !== GridRowModes.Edit || api.getRowMode(rowId) !== GridRowModes.Edit) return;
      if (options.onlyMissingEditors && !columns.some((column) => lacksEditor(rowId, column.field))) return;
      const focused = api.state.focus.cell;
      const focusedField = focused && String(focused.id) === rowKey ? focused.field : undefined;
      const current = api.getRowWithUpdatedValues(rowId, focusedField ?? '') as T;
      if (!matches(current)) return;
      // Only typed values are carried into the row; an untouched one just opens again.
      const touched = Object.entries(gridEditRowsStateSelector(gridApiRef)[rowId] ?? {}).some(([field, cell]) => {
        const original = api.getCellValue(rowId, field);
        return cell.value instanceof Date && original instanceof Date
          ? cell.value.getTime() !== original.getTime()
          : !Object.is(cell.value, original);
      });
      if (touched) {
        rememberRowBeforeDraftSync(rowKey);
        markRowDirty(rowKey);
      }
      closeRowEditKeepingValues(rowId, { ...(touched ? current : {}), ...options.getValues?.(current) } as Partial<T>);
      // Opened again before the next key press, so a Tab cannot fall into the gap and lose its target.
      restoringEditFocusRef.current = true;
      flushSync(() => setRowModesModel((previousModel) => ({
        ...previousModel,
        [rowId]: { mode: GridRowModes.Edit, ...(options.keepFocus ? { fieldToFocus: focusedField } : {}) },
      })));
      restoringEditFocusRef.current = false;
      // A rejected cell's marker moves along if the page now shows that value elsewhere.
      if (saveErrorFields[rowKey]) {
        setRowSaveErrorFields(rowKey, pickIdentifiableFieldErrors(saveErrorFields[rowKey], current));
      }
    });
  }, [closeRowEditKeepingValues, columns, gridApiRef, lacksEditor, markRowDirty, pickIdentifiableFieldErrors, rememberRowBeforeDraftSync, rowModesModel, rowsById, saveErrorFields, setRowModesModel, setRowSaveErrorFields]);

  const setEditCellValues = useCallback(async (
    rowId: GridRowId, getValues: (row: T) => Partial<T>,
  ): Promise<void> => {
    const api = gridApiRef.current;
    if (!api || !rowsById.has(String(rowId)) || api.getRowMode(rowId) !== GridRowModes.Edit) return;
    const values = getValues(api.getRowWithUpdatedValues(rowId, '') as T);
    for (const [field, value] of Object.entries(values)) {
      if (!gridEditRowsStateSelector(gridApiRef)[rowId]?.[field]) continue;
      await api.setEditCellValue({ id: rowId, field, value: toEditCellValue(field, value) });
    }
  }, [gridApiRef, rowsById, toEditCellValue]);

  const resolveSaveError = useCallback(async (
    rowId: GridRowId, values: Partial<T>, focusField: string,
  ): Promise<void> => {
    clearRejectedSaveForRow(String(rowId));
    setError('');
    setSaveErrorAction(null);
    setRowSaveErrorFields(String(rowId), {});
    await applyDraftValues(rowId, values);
    const api = gridApiRef.current;
    // A cell that became editable in an open row, as after a date view change (#3205),
    // needs the session started again with its values.
    if (api?.getRowMode(rowId) === GridRowModes.Edit && lacksEditor(rowId, focusField)) {
      const current = api.getRowWithUpdatedValues(rowId, focusField) as T;
      closeRowEditKeepingValues(rowId, { ...current, ...values });
    }
    setRowModesModel((previousModel) => ({
      ...previousModel,
      [rowId]: { ...(previousModel[rowId] ?? {}), mode: GridRowModes.Edit },
    }));
    // The alert, and its focused action, unmount with the error: focus the cell once the grid has settled.
    window.setTimeout(() => focusDataGridKeyboardNavigableCell<T>({
      api: gridApiRef.current, cell: { id: rowId, field: focusField },
    }), 0);
  }, [applyDraftValues, clearRejectedSaveForRow, closeRowEditKeepingValues, gridApiRef, lacksEditor, setRowModesModel, setRowSaveErrorFields]);

  const restoreDraftValues = useCallback(async (
    rowId: GridRowId, values: Partial<T>, focusField: string,
  ): Promise<boolean> => {
    const editing = gridApiRef.current?.getRowMode(rowId) === GridRowModes.Edit;
    // Without values it only moves the focus.
    if (editing && Object.keys(values).length > 0) await applyDraftValues(rowId, values);
    // Focus once the dialog that declined the change has closed.
    window.setTimeout(() => focusDataGridKeyboardNavigableCell<T>({
      api: gridApiRef.current, cell: { id: rowId, field: focusField },
    }), 0);
    return editing;
  }, [applyDraftValues, gridApiRef]);

  const showEditError = useCallback((message: string, action: ReactNode): void => {
    setError(message);
    setSaveErrorAction({ message, action });
  }, []);
  const clearEditError = useCallback((message: string): void => {
    setError((current) => (current === message ? '' : current));
    setSaveErrorAction((current) => (current?.message === message ? null : current));
  }, []);

  useDataGridCommandApi<T>({
    commandApiRef,
    selectedRowIds,
    deleteRowCommandRef,
    handleAddClick,
    handleEditSelectedRow,
    handleDeleteSelectedRow,
    setRowModesModel,
    applyDraftValues,
    commitDraftValues,
    applyDialogEditValues,
    applySavedRowValues,
    resolveSaveError,
    restoreDraftValues,
    restartRowEdits,
    setEditCellValues,
    showEditError,
    clearEditError,
    focusEditErrorAction: focusEditErrorAlertAction,
    hasUnsavedChanges,
    reload: fetchData,
    focusTable,
    openRowById,
  });

  const handleDuplicateRow = useCallback((row: T): void => {
    if (!duplicateRow || isReadOnlyRow?.(row)) {
      return;
    }

    const duplicatedRow = duplicateRow(row);
    setRows((previousRows) => [duplicatedRow, ...previousRows]);
    setStableRowOrder((previousOrder) => [duplicatedRow.id, ...previousOrder]);
    markRowDirty(String(duplicatedRow.id));
    setRowModesModel((oldModel) => ({
      ...oldModel,
      [duplicatedRow.id]: { mode: GridRowModes.Edit, fieldToFocus: columns[0]?.field },
    }));
  }, [columns, duplicateRow, isReadOnlyRow, markRowDirty]);

  const deleteRowAction = useEventCallback((rowId: GridRowId) => handleDeleteClick(rowId)());
  const rowActionHelpers = useMemo<EditableDataGridRowActionHelpers<T>>(() => ({
    startEdit: handleStartRowEdit,
    duplicate: handleDuplicateRow,
    delete: deleteRowAction,
  }), [deleteRowAction, handleDuplicateRow, handleStartRowEdit]);

  const defaultRowActions = useCallback((row: T): EditableDataGridRowAction<T>[] => {
    const actions: EditableDataGridRowAction<T>[] = [];

    if (duplicateRow) {
      actions.push({
        id: 'duplicate',
        label: t('actions.duplicate'),
        icon: <ContentCopyIcon fontSize="small" />,
        onClick: (targetRow, helpers) => helpers.duplicate(targetRow),
      });
    }

    actions.push({
      id: 'delete',
      label: t('actions.delete'),
      icon: <DeleteIcon fontSize="small" />,
      color: 'error',
      onClick: (_row, helpers) => helpers.delete(row.id),
    });

    return actions;
  }, [duplicateRow, t]);

  const resolveRowActions = useCallback((row: T): EditableDataGridRowAction<T>[] => {
    return getRowActions ? getRowActions(row, rowActionHelpers) : defaultRowActions(row);
  }, [defaultRowActions, getRowActions, rowActionHelpers]);

  const menuRow = rowActionMenuState ? rowsById.get(String(rowActionMenuState.rowId)) as T | undefined : undefined;
  const shouldUseRowActions = Boolean(getRowActions || duplicateRow);
  const menuActions = menuRow && shouldUseRowActions ? resolveRowActions(menuRow) : [];
  const resolvedClipboardColumns = useMemo<EditableDataGridClipboardColumn<T>[]>(() => (
    clipboardColumns ?? buildDefaultClipboardColumns<T>(columns)
  ), [clipboardColumns, columns]);
  const getClipboardRowValues = useCallback((row: T): TableClipboardRow => (
    buildClipboardRowValues(resolvedClipboardColumns, row)
  ), [resolvedClipboardColumns]);
  const getClipboardTableRows = useCallback((): TableClipboardRow[] => (
    buildClipboardTableRows(resolvedClipboardColumns, rowsForGrid as T[])
  ), [resolvedClipboardColumns, rowsForGrid]);

  const renderInlineActionCell = useCallback((
    col: GridColDef,
    params: GridRenderCellParams<T>,
  ) => {
    const row = params.row as T;
    const actions = getInlineRowActions?.(row, rowActionHelpers) ?? [];
    const hasInlineMenuAction = showInlineRowActionMenu && row.id !== undefined;
    const baseContent: ReactNode = col.renderCell
      ? col.renderCell(params)
      : String(params.formattedValue ?? params.value ?? '');
    const hasEmptyTextContent = typeof baseContent === 'string' && baseContent.length === 0;

    if (actions.length === 0 && !hasInlineMenuAction) {
      return baseContent;
    }

    return (
      <Box
        sx={{
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          minHeight: '100%',
          minWidth: 0,
          width: '100%',
          overflow: 'hidden',
        }}
      >
        {/* Only a column without its own renderCell gets the overflow tooltip
            here: a custom renderCell may already render one (the select column
            builders do), and nesting two tooltips on the same text is worse
            than none. Such a column owns its own truncation affordance. */}
        <TruncatedTextWithTooltip
          text={typeof baseContent === 'string' ? baseContent : ''}
          sx={{ flex: '1 1 auto' }}
        >
          {hasEmptyTextContent ? (
            <Box component="span" aria-hidden="true" sx={{ visibility: 'hidden' }}>
              {'\u00a0'}
            </Box>
          ) : baseContent}
        </TruncatedTextWithTooltip>
        <Box
          className="ofp-inline-row-actions"
          sx={{
            ...contextMenuActionsOverlaySx('.MuiDataGrid-row:hover &'),
            '.MuiDataGrid-row--editing:hover &, .ofp-row-editing:hover &': {
              opacity: 0,
              pointerEvents: 'none',
            },
          }}
        >
          {actions.map((action) => (
            <AppTooltip key={action.id} title={action.label} arrow>
              <span>
                <IconButton
                  size="small"
                  color={action.color ?? 'default'}
                  aria-label={action.label}
                  disabled={action.disabled}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    action.onClick(row, rowActionHelpers);
                  }}
                >
                  {action.icon}
                </IconButton>
              </span>
            </AppTooltip>
          ))}
          {hasInlineMenuAction ? (
            <ContextMenuIndicator
              label={t('actions.actions')}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                openRowActionMenuAt(row.id, event.currentTarget, rect.right - 8, rect.top + 12);
              }}
            />
          ) : null}
        </Box>
      </Box>
    );
  }, [getInlineRowActions, openRowActionMenuAt, rowActionHelpers, showInlineRowActionMenu, t]);

  /**
   * Custom footer component with add button. Kept behind useCallback so its
   * component identity is stable: a footer re-created on every render is a
   * different component type to React, which remounts the whole footer
   * subtree (and, through the `slots` object below, invalidates the grid's
   * root props for every rendered row) on each pass.
   */
  const CustomFooter = useCallback(() => {
    if (!shouldRenderGridFooter) {
      return null;
    }

    const hasInvalidCell = hasValidationError || hasInvalidRowInEditMode;

    return (
      <Box
        className={DATA_GRID_CONTINUOUS_SCROLL_FOOTER_CLASS}
        sx={
          showPaginationControls
            ? { ...dataGridFooterSx, justifyContent: 'space-between' }
            : dataGridFooterSx
        }
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          {showAddAction && (
            <AppTooltip title={addButtonLabel}>
              <Button
                onClick={handleAddClick}
                size="small"
                startIcon={<AddIcon fontSize="small" />}
                aria-label={addButtonLabel}
                sx={dataGridAddRowButtonSx}
              >
                {addButtonText ?? addButtonLabel}
              </Button>
            </AppTooltip>
          )}
          {showFooterEditControls && hasUnsavedChanges && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, ml: showAddAction ? 1 : 0 }}>
              <Button size="small" variant="contained" onClick={() => void handleSaveAllDirtyRows()}>
                {t('actions.save')}
              </Button>
              <Button
                size="small"
                onClick={() => {
                  const editIds = Object.entries(rowModesModel)
                    .filter(([, mode]) => mode.mode === GridRowModes.Edit)
                    .map(([id]) => id);
                  for (const id of editIds) {
                    handleDiscardRowChanges(id);
                  }
                }}
              >
                {t('actions.cancel')}
              </Button>
              {hasInvalidCell && <Chip size="small" color="error" label={t('messages.validationErrors')} />}
            </Box>
          )}
        </Box>
        {showPaginationControls && <GridPagination />}
      </Box>
    );
  }, [
    addButtonLabel,
    addButtonText,
    handleAddClick,
    handleDiscardRowChanges,
    handleSaveAllDirtyRows,
    hasInvalidRowInEditMode,
    hasUnsavedChanges,
    hasValidationError,
    rowModesModel,
    shouldRenderGridFooter,
    showAddAction,
    showFooterEditControls,
    showPaginationControls,
    t,
  ]);

  const hasExternalFilter = Boolean(externalFilter);
  const hasColumnSizing = Boolean(columnSizing);
  const gridSlots = useMemo(
    () => ({
      cell: GridCellWithReadOnlyReason,
      ...(showPendingRowSaves ? { row: GridRowWithSaveStatus } : {}),
      ...(shouldRenderGridFooter ? { footer: CustomFooter } : {}),
      ...(hasColumnSizing ? { columnsManagement: ResizableGridColumnsManagement, columnMenu: ResizableGridColumnMenu } : {}),
      ...(hasExternalFilter ? { columnMenu: ExternalFilterColumnMenu } : {}),
    }),
    [CustomFooter, hasColumnSizing, hasExternalFilter, shouldRenderGridFooter, showPendingRowSaves],
  );
  const externalFilterOpenPanel = externalFilter?.onOpenFilterPanel;
  const externalFilterNoteRowIds = externalFilter?.highlightedNoteRowIds;
  const externalFilterContextValue = useMemo(
    () => (externalFilterOpenPanel
      ? { onOpenFilterPanel: externalFilterOpenPanel, highlightedNoteRowIds: externalFilterNoteRowIds }
      : null),
    [externalFilterNoteRowIds, externalFilterOpenPanel],
  );

  // MUI keeps every grid prop in one root-props object handed to all its
  // internal components, so a prop rebuilt on each render (a fresh locale
  // object, a fresh selection Set) re-renders every mounted row and cell even
  // when nothing about it changed.
  // getDataGridLocaleText reads the active language at call time, so the
  // resolved language is what invalidates this — not every render.
  const localeLanguage = i18n?.resolvedLanguage ?? i18n?.language;
  // The language is read inside getDataGridLocaleText, so the linter cannot
  // see it as an input of this memo.
  const gridLocaleText = useMemo(
    () => getDataGridLocaleText(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [localeLanguage],
  );
  const gridSx = useMemo(() => ({
    ...dataGridSx,
    width: isContentSizedSurface ? 'max-content' : '100%',
    minWidth: isContentSizedSurface ? 0 : '100%',
    display: 'block',
    ...(
      isContinuousScroll && !isMobile
        ? {
            height: `${resolvedContinuousScrollHeight}px`,
            '& .MuiDataGrid-main': {
              height: `${resolvedContinuousScrollBodyHeight ?? 0}px !important`,
              maxHeight: `${resolvedContinuousScrollBodyHeight ?? 0}px !important`,
              overflow: 'hidden',
            },
            '& .MuiDataGrid-virtualScroller': {
              height: `${resolvedContinuousScrollBodyHeight ?? 0}px !important`,
              maxHeight: `${resolvedContinuousScrollBodyHeight ?? 0}px !important`,
              overflowY: shouldHideContinuousVerticalOverflow ? 'clip !important' : undefined,
            },
            ...(shouldCollapseContinuousRenderZone ? {
              '& .MuiDataGrid-virtualScrollerContent': {
                height: `${currentWindowRowCount * CONTINUOUS_SCROLL_COMPACT_ROW_HEIGHT_PX}px !important`,
              },
              // MUI's render-zone transform now bakes the header height into
              // its vertical offset (translate3d(0, topContainerHeight +
              // scrollOffset, 0)) rather than just carrying scroll offset like
              // pre-v9. Pinning it to `none` here (to drop any leftover
              // scroll-position offset once every row already fits without
              // scrolling) used to be harmless; in v9 it also zeroes the header
              // offset, so rows render underneath the sticky column headers
              // instead of below them. Pin to the header-height translate
              // instead of `none` so the collapse still drops scroll offset but
              // keeps rows positioned below the header.
              '& .MuiDataGrid-virtualScrollerRenderZone': {
                transform: 'translate3d(0, var(--DataGrid-topContainerHeight, 0px), 0) !important',
              },
            } : {}),
            '& .MuiDataGrid-scrollbar--vertical': {
              display: 'none',
            },
          }
        : {}
    ),
    '& .MuiDataGrid-row.ofp-row-long-press .MuiDataGrid-cell': {
      bgcolor: 'action.selected',
    },
    ...gridRowSaveStatusSx,
    ...(shouldDisableTrailingFiller ? {
      '& .MuiDataGrid-filler': { display: 'none' },
      '& .MuiDataGrid-scrollbarFiller': { display: 'none' },
      '& .MuiDataGrid-scrollbar--horizontal': { display: 'none' },
      '& .MuiDataGrid-main': { width: 'fit-content' },
      '& .MuiDataGrid-virtualScroller': { overflowX: 'hidden !important' },
      '& .MuiDataGrid-virtualScrollerContent': {
        width: 'fit-content !important',
        ...(shouldCollapseContinuousRenderZone ? {
          height: `${currentWindowRowCount * CONTINUOUS_SCROLL_COMPACT_ROW_HEIGHT_PX}px !important`,
        } : {}),
      },
      '& .MuiDataGrid-columnHeaders': { width: 'fit-content !important' },
    } : {}),
  }), [
    currentWindowRowCount,
    isContentSizedSurface,
    isContinuousScroll,
    isMobile,
    resolvedContinuousScrollBodyHeight,
    resolvedContinuousScrollHeight,
    shouldCollapseContinuousRenderZone,
    shouldDisableTrailingFiller,
    shouldHideContinuousVerticalOverflow,
  ]);

  const gridRowSelectionModel = useMemo(
    () => ({ type: "include" as const, ids: new Set(selectedRowIds) }),
    [selectedRowIds],
  );

  /**
   * Process columns to replace notes fields with NotesCell renderer
   */
  const processedColumns: GridColDef[] = useMemo(() => {
    const prepareColumn = (col: GridColDef): GridColDef => {
      const preparedColumn = prepareDataGridColumn(col);
      if (preparedColumn.field !== inlineRowActionField || (!getInlineRowActions && !showInlineRowActionMenu)) {
        return preparedColumn;
      }

      return {
        ...preparedColumn,
        renderCell: (params) => renderInlineActionCell(preparedColumn, params as GridRenderCellParams<T>),
      };
    };

    if (!notes || !notes.fields || notes.fields.length === 0) {
      return columns.map((col) => prepareColumn(col));
    }

    return columns.map((col) => {
      if (!notesFieldNames.includes(col.field)) {
        return prepareColumn(col);
      }

      const fieldConfig = notes.fields.find((f) => f.field === col.field);

      return prepareColumn({
        ...col,
        editable: false,
        renderCell: (params) => {
          const value = (params.value as string) || '';
          const hasValue = value.trim().length > 0;
          const excerpt = hasValue ? getPlainExcerpt(value, 120) : '';

          const row = params.row as T;
          const attachmentCountRaw = fieldConfig?.attachmentCountField
            ? row[fieldConfig.attachmentCountField as keyof T]
            : 0;
          const attachmentCount = typeof attachmentCountRaw === 'number' ? attachmentCountRaw : 0;

          const isPreviewOpen = notesPreview.state?.rowId === params.id && notesPreview.state?.field === col.field;

          return (
            <HighlightableNotesCell
              rowId={params.id}
              hasValue={hasValue}
              excerpt={excerpt}
              rawValue={value}
              attachmentCount={attachmentCount}
              compactIndicator={Boolean(fieldConfig?.compactIndicator)}
              onOpen={() => {
                notesPreview.close();
                openNotesEditor(params.id, col.field);
              }}
              onOpenAttachments={(event) => {
                event.preventDefault();
                event.stopPropagation();
                notesPreview.close();
                openNotesEditor(params.id, col.field, { focusAttachments: true });
              }}
              hasFocus={params.hasFocus}
              isPreviewOpen={isPreviewOpen}
              onPreviewOpen={isNotesEditorOpen ? undefined : (anchorEl, mode) => notesPreview.openPreview(anchorEl, params.id, col.field, mode)}
              onPreviewClose={isNotesEditorOpen ? undefined : notesPreview.scheduleClose}
            />
          );
        },
      });
    });
  }, [columns, getInlineRowActions, inlineRowActionField, isNotesEditorOpen, notes, notesFieldNames, notesPreview, openNotesEditor, renderInlineActionCell, showInlineRowActionMenu]);

  // Row-mode changes do not alter columns on grids with no actions column.
  const columnsWithActions: GridColDef[] = useMemo(() => !showRowEditActions && !showDeleteAction ? processedColumns : [
    ...processedColumns,
    ...(showRowEditActions
      ? [
          {
            field: 'rowEditActions',
            headerName: '',
            sortable: false,
            filterable: false,
            hideable: false,
            width: 128,
            align: 'right' as const,
            renderCell: (params: GridCellParams<T>) => {
              const rowId = params.id;
              const rowKey = String(rowId);
              const isEditing = rowModesModel[rowId]?.mode === GridRowModes.Edit;
              const hasLocalDraft = dirtyRowIds.has(rowKey);

              return (
                <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, width: '100%', justifyContent: 'flex-end' }}>
                  {(isEditing || hasLocalDraft) && (
                    <>
                      <AppTooltip title={t('actions.saveRow')} arrow allowedDuringEdit>
                        <IconButton size="small" color="primary" aria-label={t('actions.save')} onClick={() => void handleSaveRow(rowId)}>
                          <CheckIcon fontSize="small" />
                        </IconButton>
                      </AppTooltip>
                      <AppTooltip title={t('actions.cancelRowEdit')} arrow allowedDuringEdit>
                        <IconButton size="small" aria-label={t('actions.cancel')} onClick={() => handleDiscardRowChanges(rowId)}>
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      </AppTooltip>
                    </>
                  )}
                  <AppTooltip title={t('actions.deleteRow')} arrow>
                    <IconButton
                      size="small"
                      color="error"
                      aria-label={t('actions.delete')}
                      onClick={() => handleDeleteClick(rowId)()}
                    >
                      <DeleteIcon fontSize="small" />
                    </IconButton>
                  </AppTooltip>
                </Box>
              );
            },
          },
        ]
      : []),
    ...(!showRowEditActions && showDeleteAction
      ? [
          {
            field: 'actions',
            type: 'actions' as const,
            headerName: '',
            width: 70,
            cellClassName: 'actions',
            getActions: ({ id }: GridRowParams<T>) => {
              return [
                <IconButton
                  key={`delete-${id}`}
                  onClick={handleDeleteClick(id)}
                  size="small"
                  sx={deleteIconButtonSx}
                  aria-label={t('actions.delete')}
                >
                  <DeleteIcon fontSize="small" />
                </IconButton>,
              ];
            },
          },
        ]
      : []),
  ], [
    dirtyRowIds,
    handleDeleteClick,
    handleDiscardRowChanges,
    handleSaveRow,
    processedColumns,
    rowModesModel,
    showDeleteAction,
    showRowEditActions,
    t,
  ]);

  const isInlineSingleSelectCell = useCallback((params: GridCellParams<T>): boolean => {
    if (!params.isEditable || hasDedicatedEditor(params.field, params.row)) {
      return false;
    }

    return columnsWithActions.some((column) => (
      column.field === params.field && column.type === 'singleSelect'
    ));
  }, [columnsWithActions, hasDedicatedEditor]);

  const handleViewModeCellNavigation = useCallback((params: GridCellParams<T>, event: DataGridKeyboardEvent): boolean => {
    if (
      rowModesModel[params.id]?.mode === GridRowModes.Edit ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return false;
    }

    const navigationRequest = getViewModeNavigationRequest(event.key, Boolean(event.shiftKey));
    if (!navigationRequest) {
      return false;
    }

    const editingStandaloneCell = event.key === 'Tab' && 'target' in event && event.target instanceof Element
      && Boolean(event.target.closest('[data-grid-dedicated-editor]'));
    const navigationOptions = {
      api: gridApiRef.current,
      columns: columnsWithActions,
      current: { id: params.id, field: params.field },
      direction: navigationRequest.direction,
      isActionCell: isActionCellKeyboardNavigable,
      isExcludedCell: editingStandaloneCell ? isReadOnlyCell : undefined,
      rows: rowsForGrid,
    };
    const target = navigationRequest.axis === 'horizontal'
      ? getKeyboardNavigationTarget<T>({ ...navigationOptions, wrapRows: navigationRequest.wrapRows })
      : getVerticalKeyboardNavigationTarget<T>(navigationOptions);

    if (!target) {
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    event.defaultMuiPrevented = true;
    runAfterRowVisible(target.id, () => {
      focusDataGridKeyboardNavigableCell<T>({
        api: gridApiRef.current,
        cell: target,
      });
    });
    return true;
  }, [
    columnsWithActions,
    gridApiRef,
    isActionCellKeyboardNavigable,
    isReadOnlyCell,
    rowModesModel,
    rowsForGrid,
    runAfterRowVisible,
  ]);

  // The PageUp/PageDown step size: how many rows currently fit in the grid's
  // visible scroll viewport. Measured from the DOM rather than MUI's own
  // apiRef.getViewportPageSize() — see getViewportRowPageSize's doc comment
  // for why that internal helper isn't reliable here.
  const getEditableGridViewportRowPageSize = useCallback((): number => (
    getViewportRowPageSize(
      gridSurfaceRef.current?.querySelector<HTMLElement>(DATA_GRID_VIRTUAL_SCROLLER_SELECTOR) ?? null,
      CONTINUOUS_SCROLL_REQUESTED_ROW_HEIGHT_PX,
      continuousScrollLayoutHeights.header,
    ) ?? scrollDrivenRowWindow.pageSize
  ), [continuousScrollLayoutHeights.header, scrollDrivenRowWindow.pageSize]);

  // Ctrl/Shift+Home, Ctrl/Shift+End, and PageUp/PageDown resolved against the
  // complete loaded dataset (`rowsForGrid`), not MUI's currently mounted
  // internal row window — see keyboard-architecture.md, "Continuous-scroll
  // paging". Bare Home/End are left to MUI's default handling: they only
  // move within the current row, which is always already visible.
  const handleEdgeAndPagingCellNavigation = useCallback((params: GridCellParams<T>, event: DataGridKeyboardEvent): boolean => {
    if (rowModesModel[params.id]?.mode === GridRowModes.Edit || event.altKey) {
      return false;
    }

    const isEdgeKey = event.key === 'Home' || event.key === 'End';
    const isPagingKey = event.key === 'PageUp' || event.key === 'PageDown';
    if (!isPagingKey && (!isEdgeKey || !(event.ctrlKey || event.metaKey || event.shiftKey))) {
      return false;
    }

    const target = isEdgeKey
      ? getDatasetEdgeKeyboardNavigationTarget<T>({
        api: gridApiRef.current,
        columns: columnsWithActions,
        edge: event.key === 'Home' ? 'first' : 'last',
        isActionCell: isActionCellKeyboardNavigable,
        rows: rowsForGrid,
      })
      : getPagingKeyboardNavigationTarget<T>({
        api: gridApiRef.current,
        columns: columnsWithActions,
        current: { id: params.id, field: params.field },
        direction: event.key === 'PageDown' ? 1 : -1,
        isActionCell: isActionCellKeyboardNavigable,
        pageSize: getEditableGridViewportRowPageSize(),
        rows: rowsForGrid,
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

    runAfterRowVisible(target.id, () => {
      focusDataGridKeyboardNavigableCell<T>({
        api: gridApiRef.current,
        cell: target,
      });
    });
    return true;
  }, [
    columnsWithActions,
    getEditableGridViewportRowPageSize,
    gridApiRef,
    isActionCellKeyboardNavigable,
    rowModesModel,
    rowsForGrid,
    runAfterRowVisible,
  ]);

  const getNotesDrawerTitle = (): string => {
    if (notes?.getTitle && notesEditor.currentRow) return notes.getTitle(notesEditor.currentRow);
    const config = notes?.fields.find(f => f.field === notesEditor.field);
    return t(config?.titleKey ?? config?.labelKey ?? 'common:fields.notes');
  };

  const previewState = notesPreview.state;
  const previewRow = previewState ? rowsById.get(String(previewState.rowId)) : undefined;
  const previewFieldConfig = previewState && notes
    ? notes.fields.find((f) => f.field === previewState.field)
    : undefined;
  const previewRawValue = previewState && previewRow
    ? ((previewRow[previewState.field as keyof T] as string) || '')
    : '';
  const previewAttachmentCountRaw = previewFieldConfig?.attachmentCountField && previewRow
    ? previewRow[previewFieldConfig.attachmentCountField as keyof T]
    : 0;
  const previewAttachmentCount = typeof previewAttachmentCountRaw === 'number' ? previewAttachmentCountRaw : 0;
  const previewNoteIdRaw = previewFieldConfig?.attachmentNoteIdField && previewRow
    ? previewRow[previewFieldConfig.attachmentNoteIdField as keyof T]
    : undefined;
  const previewNoteId = typeof previewNoteIdRaw === 'number' ? previewNoteIdRaw : undefined;

  useEffect(() => {
    if (!onRowsStateChange) {
      return;
    }
    onRowsStateChange(rows as T[], orderedRows);
  }, [onRowsStateChange, orderedRows, rows]);

  useEffect(() => {
    if (!onLoadStateChange) {
      return;
    }
    onLoadStateChange({ loading, dataFetched, error });
  }, [dataFetched, error, loading, onLoadStateChange]);

  useEffect(() => {
    if (!onSelectedRowChange) {
      return;
    }

    const selectedId = selectedRowIds[0];
    const selectedRow = rows.find((row) => row.id === selectedId) as T | undefined;
    onSelectedRowChange(selectedRow ?? null);
  }, [onSelectedRowChange, selectedRowIds, rows]);

  const gridEditErrorContextValue = useMemo(
    () => ({
      alertId: error ? errorAlertId : undefined,
      fieldErrorsByRow: saveErrorFields,
    }),
    [error, errorAlertId, saveErrorFields],
  );

  return (
    <GridTooltipScope editing={hasRowsInEditMode}>
      {error && (
        <GridEditErrorAlert
          id={errorAlertId}
          alertRef={errorAlertRef}
          message={error}
          action={showsLoadError
            ? <LoadRetryButton disabled={loading} onClick={() => void fetchData()} />
            : saveErrorAction?.message === error ? saveErrorAction.action : undefined}
          onDiscard={hasRowsInEditMode && !showsLoadError ? handleDiscardActiveRowEdits : undefined}
        />
      )}
      {showContextMenuHint ? (
        <ContextMenuHint
          variant="desktop"
          message={t('messages.contextMenuTableHint')}
          onClose={closeContextMenuHint}
          sx={{ mb: 1.25 }}
        />
      ) : null}
      {showTouchContextMenuHint ? (
        <ContextMenuHint
          variant="touch"
          message={t('messages.contextMenuTableHintTouch')}
          onClose={closeTouchContextMenuHint}
          sx={{ mb: 1.25 }}
        />
      ) : null}
      
      <Box
        ref={pageContentRef}
        sx={{
          // An empty table would read as "no data yet" while the rows just failed to load.
          display: showsLoadError && rows.length === 0 ? 'none' : undefined,
          position: 'relative',
          width: '100%',
          maxWidth: '100%',
          minWidth: 0,
          overflow: 'visible',
        }}
      >
        <Box
          ref={horizontalScrollRef}
          onKeyDownCapture={handleGridEditNavigation}
          sx={{
            minWidth: 0,
            maxWidth: '100%',
            overflowX: 'auto',
            overflowY: 'visible',
            display: 'flex',
            justifyContent: shouldUseCompactContainer || isContentSizedSurface ? 'center' : 'flex-start',
          }}
        >
          <Box
            sx={{
              display: 'flex',
              flexDirection: 'column',
              width: isContentSizedSurface ? 'max-content' : '100%',
              minWidth: isContentSizedSurface ? 0 : '100%',
            }}
          >
            <Box
            ref={gridSurfaceRef}
            onContextMenuCapture={hasContextualRowActions ? (event) => {
              if (!isRowActionContextMenuTarget(event.target)) {
                return;
              }
              const rowId = getRowIdFromElement(event.target);
              if (rowId === null) {
                return;
              }
              openRowActionContextMenu(rowId, event);
            } : undefined}
            onTouchStart={hasContextualRowActions ? handleGridTouchStart : undefined}
            onTouchMove={hasContextualRowActions ? handleGridTouchMove : undefined}
            onTouchEnd={hasContextualRowActions ? handleGridTouchEnd : undefined}
            onTouchCancel={hasContextualRowActions ? handleGridTouchEnd : undefined}
            onKeyDownCapture={handleGridSurfaceKeyDownCapture}
            onPointerDownCapture={dropPendingCellFocus}
            onMouseDownCapture={handleReadOnlyCellMouseDown}
            sx={{
              position: 'relative',
              display: 'block',
              width: isContentSizedSurface ? 'max-content' : '100%',
              minWidth: isContentSizedSurface ? 0 : '100%',
              maxWidth: isContentSizedSurface ? 'none' : '100%',
              '& [role="row"][data-id]': {
                WebkitTouchCallout: 'none',
              },
            }}
          >
            <ExternalFilterContext.Provider value={externalFilterContextValue}>
            <EditCellNavigationContext.Provider value={handleEditCellTabNavigation}>
              <SelectEditCellContext.Provider value={selectEditCellContextValue}>
              <DialogEditCellContext.Provider value={dialogEditCellContextValue}>
              <GridRowSaveStatusContext.Provider value={showPendingRowSaves ? saveStatus : null}>
              <GridColumnAutoFitContext.Provider value={columnSizing?.autoFit}>
              <GridEditErrorContext.Provider value={gridEditErrorContextValue}>
              <DataGrid
          rows={rowsForGrid}
          columns={columnsWithActions}
          onColumnWidthChange={columnSizing?.onColumnWidthChange}
          autosizeOptions={hasColumnSizing ? columnAutosizeOptions : undefined}
          columnVisibilityModel={columnVisibilityModel}
          onColumnVisibilityModelChange={onColumnVisibilityModelChange}
          rowModesModel={rowModesModel}
          onRowModesModelChange={setRowModesModel}
          onRowEditStop={handleEditableRowEditStop}
          processRowUpdate={processRowUpdate}
          onProcessRowUpdateError={handleProcessRowUpdateError}
          isCellEditable={params => !isReadOnlyRow?.(params.row)
            && (!isReadOnlyCell(params) || (rowModesModel[params.id]?.mode === GridRowModes.Edit
              && Boolean(keepsEditorWhileLocked?.(getRowForCellEditability(params.row, params.field), params.field))))
            && !isStandaloneEditCell?.(getRowForCellEditability(params.row, params.field), params.field)}
          loading={loading}
          editMode="row"
          density={isMobile ? 'standard' : 'compact'}
          autoHeight={!isContinuousScroll || isMobile}
          hideFooter={!shouldRenderGridFooter}
          pagination={showPaginationControls || isContinuousScroll ? true : undefined}
          paginationModel={showPaginationControls || isContinuousScroll ? activePaginationModel : undefined}
          onPaginationModelChange={
            isContinuousScroll
              ? () => {}
              : showPaginationControls
                ? setPaginationModel
                : undefined
          }
          pageSizeOptions={showPaginationControls ? paginationPageSizeOptions : undefined}
          rowHeight={isContinuousScroll ? CONTINUOUS_SCROLL_REQUESTED_ROW_HEIGHT_PX : undefined}
          columnHeaderHeight={columnHeaderHeight ?? (isContinuousScroll ? CONTINUOUS_SCROLL_HEADER_HEIGHT_PX : undefined)}
          sortModel={sortModel}
          onSortModelChange={handleSortModelChange}
          sortingMode="server"
          filterModel={hasExternalFilter ? EXTERNAL_FILTER_EMPTY_MODEL : filterModel}
          onFilterModelChange={hasExternalFilter ? undefined : handleFilterModelChange}
          rowSelectionModel={gridRowSelectionModel}
          onRowSelectionModelChange={(nextModel) => setSelectedRowIds(Array.from(nextModel.ids))}
          slots={gridSlots}
          slotProps={{
            root: { 'aria-busy': columnSizing?.defaultsPending },
            ...(getCellReadOnlyReason ? {
              cell: { resolveReadOnlyReason: (row, field) => getCellReadOnlyReason(row as T, field) },
            } : {}),
            columnsManagement: { disableResetButton: true, widthReset: columnSizing?.widthReset },
            // Anchors the columns panel to its triggering button (left-aligned,
            // directly below, auto-flipping if it doesn't fit) instead of
            // GridPanel's fallback anchor at the grid's own top-right corner.
            ...(columnsPanelAnchorEl
              ? { panel: { target: columnsPanelAnchorEl, placement: 'bottom-start' as const } }
              : {}),
          }}
          sx={hasColumnSizing ? [gridSx, resizableGridHeaderSx] : gridSx}
          getRowClassName={(params) => {
            const rowKey = String(params.id);
            const classNames: string[] = [];
            if (rowModesModel[params.id]?.mode === GridRowModes.Edit) {
              classNames.push('ofp-row-editing');
            }
            if (dirtyRowIds.has(rowKey)) {
              classNames.push('ofp-row-dirty');
            }
            if (longPressFeedbackRowId !== null && String(longPressFeedbackRowId) === rowKey) {
              classNames.push('ofp-row-long-press');
            }
            if (createdRowPinning.flashingRowKey === rowKey) {
              classNames.push('ofp-row-created');
            }
            return classNames.join(' ');
          }}
          getCellClassName={(params) => {
            const rowKey = String(params.id);
            const isRowEditing = rowModesModel[params.id]?.mode === GridRowModes.Edit;
            const hasSaveError = isRowEditing && Boolean(saveErrorFields[rowKey]?.[params.field]);
            const isDialogEditActive = isRowEditing
              && isDialogEditField(params.field)
              && canOpenDedicatedEditor(params.row, params.field);
            const errorText = activeValidationErrors[rowKey]?.[params.field] ?? rowValidationErrors[rowKey]?.[params.field];
            const stateClassName = errorText
              ? 'ofp-cell-error'
              : dirtyRowIds.has(rowKey) ? 'ofp-cell-dirty' : '';
            const editableClassName = isStandaloneEditCell?.(getRowForCellEditability(params.row, params.field), params.field)
              ? EDITABLE_CELL_CLASS : cellEditing.getEditableCellClassName(params);
            return [
              stateClassName,
              hasSaveError ? SAVE_ERROR_CELL_CLASS : '',
              isDialogEditActive ? DIALOG_EDIT_ACTIVE_CELL_CLASS : '',
              editableClassName,
            ].filter(Boolean).join(' ');
          }}
          onCellClick={(params, event) => {
            if (isAnyContextMenuOpen() || isContextMenuDismissGestureInProgress()) {
              event?.preventDefault?.();
              event?.stopPropagation?.();
              if (event) {
                event.defaultMuiPrevented = true;
              }
              return;
            }

            if (!isCellKeyboardNavigable<T>({
              api: gridApiRef.current,
              field: params.field,
              isActionCell: isActionCellKeyboardNavigable,
              rowId: params.id,
            })) {
              event.preventDefault();
              event.stopPropagation();
              event.defaultMuiPrevented = true;
              return;
            }

            const rowKey = String(params.id);
            activeEditCellRef.current = { id: params.id, field: params.field };
            if (!rowSnapshotRef.current.has(rowKey)) {
              const row = rowsById.get(rowKey);
              if (row) {
                rowSnapshotRef.current.set(rowKey, row as T);
              }
            }
            if (hasDedicatedEditor(params.field, params.row)) {
              if (notesFieldNames.includes(params.field)) {
                markRowDirty(rowKey);
                return;
              }
              if (canOpenDedicatedEditor(params.row, params.field)) {
                const isRowEditing = rowModesModel[params.id]?.mode === GridRowModes.Edit;
                const isTouchTap = (event.nativeEvent as PointerEvent | undefined)?.pointerType === 'touch';
                if ((isTouchTap || (isRowEditing && isDialogEditField(params.field)))
                  && !isOnControlInsideCell(event)) {
                  requestDialogEditForCell(params.id, params.field);
                }
                return;
              }
            }
            if (cellEditing.handleCellClick(params, event)) {
              // Touch/narrow layouts only: the tap opened the row for editing.
              markRowDirty(rowKey);
              if (isInlineSingleSelectCell(params)) {
                requestSelectEditOpenForCell(params.id, params.field);
              }
            }
          }}
          onCellDoubleClick={(params, event) => {
            if (isAnyContextMenuOpen() || isContextMenuDismissGestureInProgress()) {
              event.defaultMuiPrevented = true;
              return;
            }
            if (canOpenDedicatedEditor(params.row, params.field) && !isOnControlInsideCell(event)) {
              event.defaultMuiPrevented = true;
              requestDialogEditForCell(params.id, params.field);
              return;
            }
            cellEditing.handleCellDoubleClick(params, event);
          }}
          onCellKeyDown={(params: GridCellParams<T>, event) => {
            activeEditCellRef.current = { id: params.id, field: params.field };
            if (
              hasContextualRowActions &&
              (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) &&
              rowsById.has(String(params.id))
            ) {
              event.preventDefault();
              event.stopPropagation();
              event.defaultMuiPrevented = true;
              openRowActionKeyboardContextMenu(params.id, event.currentTarget as HTMLElement);
              return;
            }

            if (
              rowModesModel[params.id]?.mode === GridRowModes.Edit &&
              handleEditedCellTabNavigation(
                { id: params.id, field: params.field },
                event as unknown as DataGridKeyboardEvent,
              )
            ) {
              return;
            }

            if (
              event.key === 'Tab' ||
              event.key === 'ArrowLeft' ||
              event.key === 'ArrowRight' ||
              event.key === 'ArrowUp' ||
              event.key === 'ArrowDown'
            ) {
              const didNavigate = handleViewModeCellNavigation(params, event as unknown as DataGridKeyboardEvent);
              if (didNavigate) {
                return;
              }
            }

            if (
              event.key === 'Home' ||
              event.key === 'End' ||
              event.key === 'PageUp' ||
              event.key === 'PageDown'
            ) {
              const didNavigate = handleEdgeAndPagingCellNavigation(params, event as unknown as DataGridKeyboardEvent);
              if (didNavigate) {
                return;
              }
            }

            const shouldOpenNotes =
              notesFieldNames.includes(params.field) &&
              (event.key === 'Enter' || event.key === ' ') &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey;

            if (shouldOpenNotes) {
              event.preventDefault();
              event.defaultMuiPrevented = true;
              notesEditor.handleOpen(params.id, params.field);
              return;
            }

            const typedSearch = isSpreadsheetPrintableKey(event);
            if (canOpenDedicatedEditor(params.row, params.field) && !isOnControlInsideCell(event)
              && !event.altKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing
              && (typedSearch || event.key === 'Enter' || event.key === 'F2')) {
              event.preventDefault();
              event.stopPropagation();
              event.defaultMuiPrevented = true;
              requestDialogEditForCell(params.id, params.field, typedSearch ? event.key : undefined);
              return;
            }

            if (cellEditing.handleCellKeyDown(params, event)) {
              return;
            }
            if (
              rowModesModel[params.id]?.mode === GridRowModes.Edit &&
              editModeEditorArrowKeys.has(event.key) &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey
            ) {
              event.defaultMuiPrevented = true;
              return;
            }
            const shouldHandleEnterInEditedRow =
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey &&
              rowModesModel[params.id]?.mode === GridRowModes.Edit;
            if (shouldHandleEnterInEditedRow) {
              event.defaultMuiPrevented = true;
              if (isEnterSaveInputTarget(event.target)) {
                event.preventDefault();
                saveEditedRowAndFocusNextVerticalCell({ id: params.id, field: params.field });
              }
              return;
            }
            if (event.key === 'Escape' && rowModesModel[params.id]?.mode === GridRowModes.Edit) {
              // Only intercept Escape for a row actually being edited — MUI's
              // default Escape handling (and its own focus-restoration) is
              // fine for a row that isn't, and this keeps
              // handleDiscardRowChanges' focus-restore fallback from firing
              // on unrelated cells.
              event.preventDefault();
              event.defaultMuiPrevented = true;
              handleDiscardRowChanges(params.id);
              return;
            }
            if (isRowSaveShortcut(event)) {
              const isEnterShortcut = isRowSaveEnterShortcut(event);
              if (isEnterShortcut && rowModesModel[params.id]?.mode !== GridRowModes.Edit) {
                return;
              }
              event.preventDefault();
              // MUI would treat Ctrl+Enter as a plain Enter (save and move down).
              event.defaultMuiPrevented = true;
              if (!event.repeat) {
                void saveRowFromShortcut(params.id);
              }
            }
          }}
          localeText={gridLocaleText}
          apiRef={gridApiRef}
              />
              </GridEditErrorContext.Provider>
              </GridColumnAutoFitContext.Provider>
              </GridRowSaveStatusContext.Provider>
              </DialogEditCellContext.Provider>
              </SelectEditCellContext.Provider>
            </EditCellNavigationContext.Provider>
            </ExternalFilterContext.Provider>
          </Box>
          </Box>
        </Box>
        {!isMobile && isContinuousScroll && (
          // Deliberately a sibling of the overflowX:'auto' horizontal-scroll
          // Box above, not a child of gridSurfaceRef inside it: gridSurfaceRef
          // is sized to the full (possibly viewport-exceeding) table content
          // under surfaceSizing="contentFit", so a `right: 0` anchored there
          // sits at the content's right edge, not the visible viewport's —
          // scrolling the table horizontally carried the track out of view.
          // pageContentRef (this Box's parent) stays at the fixed visible
          // width regardless of the inner horizontal scroll position.
          <StableScrollbarTrack
            trackRef={stableScrollbarTrackRef}
            thumbRef={stableScrollbarThumbRef}
            scrollbar={stableScrollbar}
            top={continuousScrollLayoutHeights.header}
            bottom={continuousScrollLayoutHeights.footer + continuousScrollLayoutHeights.border}
            right={scrollbarRightOffsetPx}
            trackTestId="continuous-scrollbar-track"
            thumbTestId="continuous-scrollbar-thumb"
          />
        )}
      </Box>
      {!suspendRouteNavigationGuard && <GridNavigationGuard dirty={hasUnsavedChanges}
        message={t('messages.unsavedChanges')} save={handleSaveAllDirtyRows}
        requireSavedBeforeNavigation={requireSavedBeforeNavigation} />}
      <CustomContextMenu
        open={Boolean(rowActionMenuState)}
        onClose={closeRowActionMenu}
        keyboardNavigation
        listRef={rowActionMenuListRef}
        anchorEl={rowActionMenuState?.anchorEl}
        mouseX={rowActionMenuState?.mouseX}
        mouseY={rowActionMenuState?.mouseY}
      >
        {menuActions.flatMap(action => [
          ...(action.separatorBefore ? [<Divider key={`${action.id}-separator`} role="separator" />] : []),
          <ContextMenuActionItem
            key={action.id}
            label={action.label}
            icon={action.icon}
            color={action.color === 'error' || action.color === 'primary' ? action.color : undefined}
            disabled={action.disabled}
            disabledReason={action.disabledReason}
            onClick={() => {
              if (!menuRow) return;
              const anchor = rowActionMenuState?.anchorEl ?? rowActionMenuOriginRef.current;
              closeRowActionMenu();
              action.onClick(menuRow, rowActionHelpers, anchor);
            }}
          />,
        ])}
        <TableCopyMenuItems
          rowValues={menuRow ? getClipboardRowValues(menuRow) : null}
          tableRows={getClipboardTableRows()}
          includeDivider={menuActions.length > 0}
          onClose={closeRowActionMenu}
        />
      </CustomContextMenu>

      {deleteUndoOptions ? pendingDeleteWithUndo.map((deletion, index) => (
        <DeleteUndoSnackbar
          key={deletion.id}
          open={deletion.visible}
          message={deleteUndoOptions.message}
          undoLabel={t('actions.undo')}
          offsetIndex={index}
          testId={deleteUndoOptions.snackbarTestId ?? 'data-grid-delete-snackbar'}
          onClose={() => closeDeleteWithUndoSnackbar(deletion.id)}
          onUndo={() => {
            void undoDeleteWithUndo(deletion.id);
          }}
        />
      )) : null}

      <EditHintPopper {...cellEditing.editHint} />
      <LockedCellReasonPopper {...cellEditing.lockedCellReason} />

      {/* Notes Editor Drawer */}
      {notes && notes.fields && notes.fields.length > 0 && (
        <NotesDrawer
          open={notesEditor.isOpen}
          readOnly={Boolean(
            notesEditor.currentRow
            && isReadOnlyRow?.(notesEditor.currentRow)
            && !notes.canEditRow?.(notesEditor.currentRow)
          )}
          title={getNotesDrawerTitle()}
          value={notesEditor.draft}
          onChange={notesEditor.setDraft}
          onSave={notesEditor.handleSave}
          onClose={notesEditor.handleClose}
          hasUnsavedChanges={Boolean(
            notesEditor.currentRow &&
              notesEditor.field &&
              notesEditor.draft !== ((notesEditor.currentRow[notesEditor.field] as string) || ''),
          )}
          loading={notesEditor.isSaving}
          saveError={notesEditor.saveError}
          focusAttachments={notesEditor.focusAttachments}
          focusRequestId={notesEditor.focusRequestId}
          onAttachmentsChanged={notes.onAttachmentsChanged && notesEditor.currentRow
            ? () => { void notes.onAttachmentsChanged?.(notesEditor.currentRow!); }
            : undefined}
          noteId={(() => {
            if (!notesEditor.currentRow || !notesEditor.field || !notes) return undefined;
            const cfg = notes.fields.find((f) => f.field === notesEditor.field);
            if (!cfg?.attachmentNoteIdField) return undefined;
            const val = notesEditor.currentRow[cfg.attachmentNoteIdField as keyof typeof notesEditor.currentRow];
            return typeof val === "number" ? val : undefined;
          })()}
        />
      )}

      {/* Notes preview popover: single shared instance for the whole grid */}
      {notes && notes.fields && notes.fields.length > 0 && (
        <NotesPreviewPopover
          open={Boolean(previewState)}
          anchorEl={previewState?.anchorEl ?? null}
          rawValue={previewRawValue}
          hasValue={previewRawValue.trim().length > 0}
          noteId={previewNoteId}
          attachmentCount={previewAttachmentCount}
          onClose={notesPreview.close}
          onOpenNote={() => {
            if (!previewState) return;
            notesEditor.handleOpen(previewState.rowId, previewState.field);
            notesPreview.close();
          }}
          onOpenAttachment={() => {
            if (!previewState) return;
            notesEditor.handleOpen(previewState.rowId, previewState.field, { focusAttachments: true });
            notesPreview.close();
          }}
          onMouseEnter={notesPreview.cancelScheduledClose}
          onMouseLeave={notesPreview.scheduleClose}
        />
      )}
    </GridTooltipScope>
  );
}
