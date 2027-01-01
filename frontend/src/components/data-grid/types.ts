import type { useGridColumnSizing } from './useGridColumnSizing';
import type { MutableRefObject, ReactNode } from 'react';
import type { GridColDef, GridColumnVisibilityModel, GridRowId, GridSortModel } from '@mui/x-data-grid';

/**
 * Row fields a column's editor writes besides the column's own field, keyed by
 * that column. They have no column, so reading a draft or comparing two rows
 * per column alone would lose a change to them.
 */
export type CompanionFields = Readonly<Record<string, readonly string[]>>;

declare module '@mui/x-data-grid' {
  interface PanelPropsOverrides {
    /**
     * Not part of `GridPanelProps`'s public type, but `GridPanel` forwards
     * any extra prop it doesn't recognize straight to the underlying Popper
     * (the `basePopper` slot). Declaring it here lets `slotProps.panel`
     * override the panel's default `placement="bottom-end"` per grid,
     * instead of overriding the `basePopper` slot globally (which would also
     * affect unrelated poppers like column menus).
     */
    placement?: 'bottom-start' | 'bottom-end' | 'bottom';
  }
}

export interface EditableRow {
  id: number;
  isNew?: boolean;
  __draft?: boolean;
  [key: string]: unknown;
}

export interface RowSaveFieldErrors {
  kind: 'fieldErrors';
  fieldErrors: Record<string, string>;
  focusField?: string;
}

export function rejectSaveWithFieldErrors(
  fieldErrors: Record<string, string>,
  focusField?: string,
): RowSaveFieldErrors {
  return { kind: 'fieldErrors', fieldErrors, focusField };
}

export function isRowSaveFieldErrors(value: unknown): value is RowSaveFieldErrors {
  return typeof value === 'object'
    && value !== null
    && (value as { kind?: unknown }).kind === 'fieldErrors'
    && typeof (value as { fieldErrors?: unknown }).fieldErrors === 'object'
    && (value as { fieldErrors?: unknown }).fieldErrors !== null;
}

export interface DataGridAPI<T> {
  list: () => Promise<{ data: { results: Partial<T>[] } }>;
  create: (data: Partial<T>) => Promise<{ data: T }>;
  update: (id: number, data: Partial<T>) => Promise<{ data: T }>;
  delete: (id: number) => Promise<void>;
}

export interface EditableDataGridCommandApi {
  addRow: () => void;
  editSelectedRow: () => void;
  deleteSelectedRow: () => void;
  deleteRow: (rowId: GridRowId) => void;
  getSelectedRowId: () => GridRowId | null;
  setDraftValues: (rowId: GridRowId, values: Partial<EditableRow>) => Promise<void>;
  commitDraftValues: (rowId: GridRowId, values: Partial<EditableRow>) => Promise<void>;
  reload: () => Promise<void>;
  focusTable: () => void;
  openRowById: (rowId: GridRowId, options?: { startEdit?: boolean; field?: string }) => void;
  /**
   * Writes values produced by a `dialogEditFields` cell's own popover/dialog.
   * A row that already has an inline edit session open just receives the
   * values into its draft; a row in view mode is saved right away, because a
   * dialog cell never opens an edit session of its own. Returns whether the
   * values were added to the draft or successfully saved.
   */
  applyDialogEditValues: (rowId: GridRowId, values: Partial<EditableRow>) => Promise<boolean>;
  /**
   * An action of the save error alert settled the rejected save: dismisses the
   * alert and the row's rejected-cell markers, keeps `rowId` in edit mode with
   * the given draft values and returns keyboard focus to `focusField`.
   */
  resolveSaveError?: (rowId: GridRowId, values: Partial<EditableRow>, focusField: string) => Promise<void>;
  /**
   * The user declined a pending change of `focusField` before it was saved: puts `values`
   * back into an editing row, keeps its other input and returns keyboard focus to the cell.
   * Resolves to whether the row is in edit mode.
   */
  restoreDraftValues?: (rowId: GridRowId, values: Partial<EditableRow>, focusField: string) => Promise<boolean>;
  /**
   * Starts the edit session of every editing row that matches again with its
   * current values, so cells that became editable get an editor and locked ones
   * lose theirs. `keepFocus` returns to the row's focused cell; `getValues` adds
   * values that follow from the current ones. `onlyMissingEditors` leaves a row
   * alone while every cell that is editable now already has an editor.
   */
  restartRowEdits?: (
    matches: (row: EditableRow) => boolean,
    options?: {
      keepFocus?: boolean;
      getValues?: (row: EditableRow) => Partial<EditableRow>;
      onlyMissingEditors?: boolean;
    },
  ) => void;
  /** Writes values that follow from the current ones into the open editors of an editing row. */
  setEditCellValues?: (
    rowId: GridRowId, getValues: (row: EditableRow) => Partial<EditableRow>,
  ) => Promise<void>;
  /**
   * Shows `message` and `action` in the grid's error alert for an input the page
   * refuses before saving, such as an actual date in the future (#3205).
   */
  showEditError?: (message: string, action: ReactNode) => void;
  /** Removes that alert again, unless another error has replaced `message`. */
  clearEditError?: (message: string) => void;
  /** Moves keyboard focus to the alert's first action. */
  focusEditErrorAction?: () => void;
  /** Whether any row still holds input that is not saved. */
  hasUnsavedChanges?: () => boolean;
  /** Merge a successfully saved external edit without resetting other rows or drafts. */
  applySavedRowValues?: (rowId: GridRowId, values: Partial<EditableRow>) => void;
}

export interface EditableDataGridRowActionHelpers<T extends EditableRow> {
  startEdit: (rowId: GridRowId, field?: string) => void;
  duplicate: (row: T) => void;
  delete: (rowId: GridRowId) => void;
}

export interface EditableDataGridRowAction<T extends EditableRow> {
  id: string;
  label: string;
  icon?: ReactNode;
  color?: 'default' | 'error' | 'primary';
  onClick: (row: T, helpers: EditableDataGridRowActionHelpers<T>, anchor?: HTMLElement | null) => void;
  disabled?: boolean;
  disabledReason?: string;
  separatorBefore?: boolean;
}

export interface DeleteUndoOptions {
  message: string;
  snackbarTestId?: string;
}

export interface EditableDataGridClipboardColumn<T extends EditableRow> {
  field: string;
  headerName: string;
  getValue?: (row: T) => string;
}

export interface NotesFieldConfig {
  field: string;
  labelKey?: string;
  titleKey?: string;
  attachmentNoteIdField?: string;
  attachmentCountField?: string;
  compactIndicator?: boolean;
}

export interface EditableDataGridProps<T extends EditableRow> {
  columns: GridColDef[];
  api: DataGridAPI<T>;
  createNewRow: () => T;
  mapToRow: (item: T) => T;
  mapToApiData: (row: T) => Partial<T> | Promise<Partial<T>>;
  validateRow: (row: T) => string | null;
  loadErrorMessage: string;
  saveErrorMessage: string;
  deleteErrorMessage: string;
  deleteConfirmMessage: string;
  addButtonLabel: string;
  addButtonText?: string;
  showDeleteAction?: boolean;
  initialRow?: Partial<T>;
  tableKey?: string;
  defaultSortModel?: GridSortModel;
  /** Use the displayed values when a view can present a field in different ways. */
  sortProjection?: { mode: string; getValue: (row: T, field: string) => unknown };
  persistSortInUrl?: boolean;
  notes?: {
    fields: NotesFieldConfig[];
    /** Names the edited row in the drawer's title; defaults to the field's title or label. */
    getTitle?: (row: T) => string;
    canEditRow?: (row: T) => boolean;
    onSave?: (options: { row: T; field: string; value: string }) => Promise<T | void>;
    onAttachmentsChanged?: (row: T) => void | Promise<void>;
  };
  /**
   * Fields whose value is only ever picked in a popover/dialog that the
   * column's own `renderCell` owns (e.g. the Standort → Parzelle → Beet
   * picker). These keep the grid's row-edit mode separate from the cell's
   * own editor. Double click, Enter, F2, typing and touch taps open the editor.
   * Tab, arrows and single mouse clicks move focus to the cell.
   * Columns listed here must stay `editable: false` and write their result
   * back through `EditableDataGridCommandApi.applyDialogEditValues`.
   */
  dialogEditFields?: string[];
  /** Cells whose renderer edits and saves a single value independently of the row draft. */
  isStandaloneEditCell?: (row: T, field: string) => boolean;
  /** A locked cell stays focusable and explains why it cannot be edited when someone tries to edit it. `null` marks an explicitly editable cell. */
  getCellReadOnlyReason?: (row: T, field: string) => string | null | undefined;
  /** Optional action button shown inside the locked-cell reason bubble (e.g. open a continued plan in its originating season). */
  getCellReadOnlyAction?: (row: T, field: string) => { label: string; onClick: () => void } | undefined;
  /**
   * A locked cell that another edit of its open row can unlock still gets its editor
   * when the row edit starts; `renderEditCell` shows the locked state itself.
   */
  keepsEditorWhileLocked?: (row: T, field: string) => boolean;
  /** Row fields a column's editor writes besides its own; keep the object stable across renders. */
  companionFields?: CompanionFields;
  /** Read-only summary columns that can receive focus by click, Tab, or arrow keys. */
  focusableReadOnlyFields?: readonly string[];
  commandApiRef?: MutableRefObject<EditableDataGridCommandApi | null>;
  onSelectedRowChange?: (row: T | null) => void;
  /** Let a routed overlay own in-app blocking while the mounted grid retains unload protection. */
  suspendRouteNavigationGuard?: boolean;
  /** Keep the grid visible if saving its rows fails before navigating to this pathname. */
  requireSavedBeforeNavigation?: (pathname: string) => boolean;
  getRowValidationErrors?: (row: T) => Record<string, string>;
  isReadOnlyRow?: (row: T) => boolean;
  showAddAction?: boolean;
  showFooterEditControls?: boolean;
  showRowEditActions?: boolean;
  showPendingRowSaves?: boolean;
  getRowActions?: (row: T, helpers: EditableDataGridRowActionHelpers<T>) => EditableDataGridRowAction<T>[];
  inlineRowActionField?: string;
  getInlineRowActions?: (row: T, helpers: EditableDataGridRowActionHelpers<T>) => EditableDataGridRowAction<T>[];
  showInlineRowActionMenu?: boolean;
  duplicateRow?: (row: T) => T;
  /**
   * Moves a row the user just created to the top, keeps it there (and visible
   * despite an external filter) until the next sort change or reload, scrolls
   * up to it and flashes it briefly. Off by default.
   */
  pinCreatedRowsToTop?: boolean;
  deleteUndoOptions?: DeleteUndoOptions;
  clipboardColumns?: EditableDataGridClipboardColumn<T>[];
  onRowsStateChange?: (rows: T[], orderedRows: readonly T[]) => void;
  onLoadStateChange?: (state: { loading: boolean; dataFetched: boolean; error: string }) => void;
  /** Called when the edits of a row are discarded, with Escape or from the error alert. */
  onRowChangesDiscarded?: (rowId: GridRowId) => void;
  /** Return 'unchanged' to end editing without writing the original row. */
  onBeforeSaveRow?: (row: T, original?: T) =>
    boolean | 'unchanged' | Partial<T> | RowSaveFieldErrors
    | Promise<boolean | 'unchanged' | Partial<T> | RowSaveFieldErrors>;
  /**
   * Determines whether an unsaved new row can be discarded on blur without
   * running save validation.
   */
  isNewRowEmpty?: (row: T) => boolean;
  isSaveErrorHandled?: (error: unknown) => boolean;
  /**
   * Optional action (e.g. a link to fix the cause) shown inside the save
   * error alert for a rejected save of `row`.
   */
  getSaveErrorAction?: (error: unknown, row: T) => ReactNode;
  /**
   * Optional replacement for the message of a rejected save of `row`, for an
   * error that has a more helpful explanation than the generic one.
   */
  getSaveErrorMessage?: (error: unknown, row: T) => string | null;
  /**
   * Maps backend validation field keys to editable/interactive column fields on
   * this grid so rejected saves highlight the exact cell when identifiable.
   */
  resolveSaveErrorFields?: (fieldErrors: Record<string, string>, row: T) => Record<string, string>;
  surfaceSizing?: 'contentFit' | 'fullWorkspace' | 'compact';
  paginationPageSizeOptions?: number[];
  initialPageSize?: number;
  scrollMode?: 'autoHeight' | 'continuous';
  /** Requested MUI header height before density scaling; defaults stay unchanged. */
  columnHeaderHeight?: number;
  columnSizing?: Pick<ReturnType<typeof useGridColumnSizing>, 'onColumnWidthChange' | 'widthReset'>
    & Partial<Pick<ReturnType<typeof useGridColumnSizing>, 'autoFit' | 'defaultsPending'>>;
  /**
   * Column visibility model. Pass `columnVisibilityModel` from
   * `useColumnVisibility`.
   */
  columnVisibilityModel?: GridColumnVisibilityModel;
  /**
   * Called when the user changes column visibility via a column header's
   * own native "Manage columns" menu. Pass `setColumnVisibilityModel` from
   * `useColumnVisibility`.
   */
  onColumnVisibilityModelChange?: (model: GridColumnVisibilityModel) => void;
  /**
   * Controls MUI's built-in "manage columns" panel from outside the grid
   * (e.g. a toolbar "Columns" button), on top of the panel already being
   * reachable through each column header's own menu. The grid opens/closes
   * the panel via `apiRef.showPreferences`/`hidePreferences` as this
   * changes, and calls `onColumnsPanelOpenChange(false)` back when the panel
   * is dismissed some other way (Escape, click-away).
   */
  columnsPanelOpen?: boolean;
  onColumnsPanelOpenChange?: (open: boolean) => void;
  /**
   * Anchors the columns panel to the toolbar button that opens it (left-
   * aligned, directly below), instead of MUI's default fallback anchor at
   * the grid's own top-right corner. Pass the "Columns" button's DOM node,
   * e.g. via a ref forwarded to `ColumnsPanelButton`.
   */
  columnsPanelAnchorEl?: HTMLElement | null;
  /**
   * A page-owned filter that replaces MUI's built-in filter model, so the
   * page's own search/filter state is the only filter state. See
   * `ExternalRowFilter`.
   */
  externalFilter?: ExternalRowFilter<T>;
}

/**
 * Hands filtering to the page. The grid then ignores MUI's (and any stored)
 * filter model, and the column menu's "Filter" entry calls
 * `onOpenFilterPanel` instead of opening MUI's filter panel.
 */
export interface ExternalRowFilter<T extends EditableRow> {
  /**
   * Rows for which this returns false are hidden. Unsaved new rows and rows
   * in edit mode always stay visible, so an edit never makes its own row
   * vanish. `undefined` while no filter is active.
   */
  isRowVisible?: (row: T) => boolean;
  onOpenFilterPanel: () => void;
  /** Rows whose notes cell is marked as a search hit. */
  highlightedNoteRowIds?: ReadonlySet<GridRowId>;
}
