import { GrowingAreaExportAction } from '../components/hierarchy/GrowingAreaExportAction';
/**
 * Hierarchical Fields and Beds page component.
 *
 * Displays Locations > Fields > Beds in a tree structure with inline editing.
 * Uses MUI Data Grid with custom row grouping logic.
 * UI text is in German, code comments remain in English.
 *
 * @returns The hierarchical Fields/Beds page component
 */

import { isAxiosError } from 'axios';
import { extractApiErrorMessage } from '../api/errors';
import React, {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { ResizableGridColumnMenu, ResizableGridColumnsManagement } from "../components/data-grid/ResizableGridColumnControls";
import { resizableGridHeaderSx, useGridColumnSizing } from "../components/data-grid/useGridColumnSizing";
import { GridColumnAutoFitContext, useGridColumnAutoFit } from "../components/data-grid/gridColumnAutoFit";
import type { GridSizingContents } from "../components/data-grid/gridContentWidths";
import { useMeasurements } from "../hooks/useMeasurements";
import { useTranslation } from "../i18n";
import {
  DataGrid,
  GridRowEditStopReasons,
  GridRowModes,
  useGridApiRef,
} from "@mui/x-data-grid";
import { getDataGridLocaleText } from "../components/data-grid/localeText";
import { createGridRowSaveStatus, GridRowSaveStatusContext, gridRowSaveStatusSx } from "../components/data-grid/GridRowSaveStatus";
import { GridRowWithSaveStatus } from "../components/data-grid/GridRowWithSaveStatus";
import { GridTooltipScope } from "../components/data-grid/GridTooltipScope";
import useEventCallback from "@mui/utils/useEventCallback";
import type {
  GridCellParams,
  GridEventListener,
  GridRowHeightParams,
  GridRowId,
  GridRowsProp,
  GridRowModesModel,
  GridRowParams,
} from "@mui/x-data-grid";
import { Box, Alert, IconButton, useMediaQuery } from "@mui/material";
import FileUploadOutlinedIcon from "@mui/icons-material/FileUploadOutlined";
import { AppTooltip } from "../components/AppTooltip";
import { GridPreferencePanelsValue } from "@mui/x-data-grid";
import { useColumnVisibility } from "../hooks/useColumnVisibility";
import { useGrowingAreaSearch } from "../components/hierarchy/hooks/useGrowingAreaSearch";
import {
  GrowingAreaSearchEmptyState,
  GrowingAreaSearchToolbar,
} from "../components/hierarchy/search/GrowingAreaSearchToolbar";
import { createSiteConditionColumns } from "../components/hierarchy/SiteConditionColumns";
import { resolveHierarchyCellLockReason } from "../components/hierarchy/utils/hierarchyLockedCells";
import {
  CULTIVATION_ENVIRONMENT_COLUMN_FIELD,
  INLINE_SITE_CONDITION_FIELDS as SITE_CONDITION_COLUMN_FIELDS,
} from "../components/hierarchy/utils/siteConditions";
import { getHierarchyDetailPath } from "../components/hierarchy/details/hierarchyDetailRoutes";
import type { GrowingAreaListPosition } from "../components/hierarchy/details/growingAreaWorkspaceNavigation";
import { ContextMenuActionItem } from "../components/contextMenu/ContextMenuActionItem";
import { CustomContextMenu } from "../components/contextMenu/CustomContextMenu";
import { renderGroupedContextMenuActions } from "../components/contextMenu/contextMenuGroups";
import { ConfirmationDialog } from "../components/feedback/ConfirmationDialog";
import { BulkBedCreateDialog } from "../components/hierarchy/BulkBedCreateDialog";
import { getNewBedDimensions, type BedDimensions } from "../components/hierarchy/utils/bedDimensions";
import { useFieldDuplication } from "../components/hierarchy/hooks/useFieldDuplication";
import { nextFreeName } from "../components/hierarchy/utils/bedNaming";
import { isApplePlatform } from "../utils/platform";
import EmptyStateCard from '../components/project/EmptyStateCard';
import { PAGE_CONTAINER_SX } from '../components/layout/pageContainerStyles';
import {
  getHierarchyGridHeight,
  HIERARCHY_AUTO_EXPAND_ALL_THRESHOLD,
  HIERARCHY_DATA_GRID_SX,
  HIERARCHY_GRID_PAGE_SIZE,
  HIERARCHY_VIRTUAL_SCROLLER_SELECTOR,
} from "./fieldsBedsHierarchyStyles";
import { useAvailableTableHeight } from "./useAvailableTableHeight";
import {
  EditHintPopper,
  LockedCellReasonPopper,
  ContextMenuHint,
  GridCellWithEditError,
  GridEditErrorAlert,
  GridEditErrorContext,
  focusFirstGridEditErrorAction,
  SAVE_ERROR_CELL_CLASS,
  TableCopyMenuItems,
  useNotesEditor,
  NotesDrawer,
  formatNotesCellExcerpt,
  getPlainExcerpt,
  useContextMenuHint,
  StableScrollbarTrack,
} from "../components/data-grid";
import { areRowDraftValuesEqual } from "../components/data-grid/draftRowReaders";
import {
  isDialogInteraction,
  isDialogInteractionTarget,
  isGridViewControlTarget,
} from "../components/data-grid/domEventTargets";
import {
  cancelPendingCellFocus,
  focusKeyboardNavigableCell,
  getViewportRowPageSize,
  isInteractiveCellTarget,
  preventReadOnlyCellMouseFocus,
} from "../components/data-grid/keyboardNavigation";
import { isGeometryChangeOpen } from "../components/hierarchy/geometryChange/geometryChangeBridge";
import { useNavigationBlocker } from "../hooks/autosave";
import { useHierarchyData, type HierarchyDataState } from "../components/hierarchy/hooks/useHierarchyData";
import { useExpandedState } from "../components/hierarchy/hooks/useExpandedState";
import { type TreeRowNode } from "../components/hierarchy/utils/treeRows";
import { useHierarchyLevelToggle, useShownRowsExpansion } from "../components/hierarchy/hooks/useHierarchyLevelToggle";
import { useHierarchyRowWindow } from "../components/hierarchy/hooks/useHierarchyRowWindow";
import { useHierarchyStableScrollbar } from "../components/hierarchy/hooks/useHierarchyStableScrollbar";
import { hasPersistedEntityId } from "../components/hierarchy/utils/hierarchyUtils";
import { useBedOperations } from "../components/hierarchy/hooks/useBedOperations";
import { selectableArea, useHierarchyAreaSelection } from "../components/hierarchy/hooks/useHierarchyAreaSelection";
import { HierarchySelectionBar } from "../components/hierarchy/HierarchySelectionBar";
import { useHierarchyDelete } from "../components/hierarchy/hooks/useHierarchyDelete";
import { isFocusOnOtherRowCell, useHierarchyGridFocus } from "../components/hierarchy/hooks/useHierarchyGridFocus";
import { useHierarchyNavigationState } from "../components/hierarchy/hooks/useHierarchyNavigationState";
import { tagHierarchyRowUpdateError, useHierarchyRowUpdate } from "../components/hierarchy/hooks/useHierarchyRowUpdate";
import { useHierarchyContextMenu } from "../components/hierarchy/hooks/useHierarchyContextMenu";
import { keywordList } from "../commands/keywordList";
import { useHierarchyKeyboard } from "../components/hierarchy/hooks/useHierarchyKeyboard";
import { useHierarchyGridKeyboard } from "../components/hierarchy/hooks/useHierarchyGridKeyboard";
import { usePersistentSortModel } from "../hooks/usePersistentSortModel";
import { projectViewStateKey } from "../utils/viewStateStorage";
import { fieldAPI, bedAPI, locationAPI, type Bed, type BulkBedCreatePayload, type Field } from "../api/api";
import {
  applyHierarchyOrderSnapshot,
  buildHierarchyIndex,
  computeHierarchyOrderSnapshot,
  createHierarchyRowCache,
  createHierarchyRowsProjector,
  placeDuplicatedFieldInSnapshot,
  type HierarchyOrderSnapshot,
  type HierarchySortConfig,
} from "../components/hierarchy/utils/hierarchyUtils";
import {
  createHierarchyColumns,
} from "../components/hierarchy/HierarchyColumns";
import type { HierarchyRow } from "../components/hierarchy/utils/types";
import { calculateAreaValue, parseNumericValue } from "../components/hierarchy/utils/dimensionCellState";
import { measureHierarchyName } from "../components/hierarchy/utils/hierarchyNameColumnWidth";
import {
  isCompletelyEmptyNewHierarchyRow,
  isPartiallyFilledNamelessNewHierarchyRow,
} from "../components/hierarchy/utils/hierarchyRowDraft";
import {
  normalizeAreaValue,
  parseAreaValue,
  parseDimensionValue,
  findInvalidDimension,
} from "../components/hierarchy/utils/hierarchyAreaParsing";
import {
  useRegisterCommands,
} from "../commands/useCommandContext";
import { HIGHLIGHT_FLASH_DURATION_MS } from "../components/feedback/highlightFlashStyles";
import type { CommandSpec } from "../commands/types";
import { ParcelRotationContext } from "../components/hierarchy/rotation/parcelRotationContext";
import { plantingPlanRowActions, individualPlantCreationForRow, type IndividualCreationTarget } from '../planting-plans/individualPlantActions';
import {
  EMPTY_PLANTING_PLAN_HIERARCHY, PLANNED_PLANT_COUNT_FIELD, type indexPlantingPlanHierarchy, projectPlantingPlanHierarchyRows,
} from '../components/hierarchy/utils/plantingPlanHierarchyRows';
import {
  createParcelRotationColumn,
  PARCEL_ROTATION_COLUMN_FIELD,
} from "../components/hierarchy/rotation/parcelRotationColumn";
import { ParcelRotationManageButton } from "../components/hierarchy/rotation/ParcelRotationManageButton";
import { growingAreaActions, type HierarchyRowAction } from "../components/hierarchy/growingAreaActions";
import type { GraphicalRotation } from "./graphicalLayoutUtils";

interface FieldsBedsHierarchyProps {
  showTitle?: boolean;
  createFieldRequest?: number;
  onCreateFieldRequestHandled?: () => void;
  hierarchyData?: HierarchyDataState;
  suppressContextMenuHint?: boolean;
  /** Scopes the session-kept search and filters; null keeps them in memory only. */
  projectId?: number | null;
  userId?: number | null;
  canEdit?: boolean;
  bedDefaults?: BedDimensions;
  graphicalRotation?: GraphicalRotation;
  graphicalRotations?: Readonly<Record<number, GraphicalRotation>>;
  onAddIndividualPlants?: (target: IndividualCreationTarget) => void;
  plantingPlanHierarchy?: ReturnType<typeof indexPlantingPlanHierarchy>;
  plantingPlanHierarchyLoading?: boolean;
  activeSeasonId?: number;
  onOpenDetails?: (path: string, position: GrowingAreaListPosition) => void;
  restoredPosition?: GrowingAreaListPosition;
  listPositionRef?: React.RefObject<(() => GrowingAreaListPosition) | null>;
  onOpenImport?: () => void;
}

const DEFAULT_HIDDEN_COLUMN_FIELDS = [
  PARCEL_ROTATION_COLUMN_FIELD,
  CULTIVATION_ENVIRONMENT_COLUMN_FIELD,
  ...SITE_CONDITION_COLUMN_FIELDS,
  PLANNED_PLANT_COUNT_FIELD,
];

const hierarchyGridSlots = {
  cell: GridCellWithEditError,
  row: GridRowWithSaveStatus,
  columnsManagement: ResizableGridColumnsManagement,
  columnMenu: ResizableGridColumnMenu,
};
const ignoreGridPaginationChange = () => {};

function FieldsBedsHierarchy({
  showTitle = true,
  createFieldRequest = 0,
  onCreateFieldRequestHandled,
  hierarchyData,
  suppressContextMenuHint = false,
  projectId = null,
  userId,
  canEdit = true,
  bedDefaults,
  graphicalRotation,
  graphicalRotations,
  onAddIndividualPlants,
  plantingPlanHierarchy = EMPTY_PLANTING_PLAN_HIERARCHY,
  plantingPlanHierarchyLoading = false,
  activeSeasonId,
  onOpenDetails,
  restoredPosition,
  listPositionRef,
  onOpenImport,
}: FieldsBedsHierarchyProps) {
  const LOCATION_ROW_HEIGHT = 46;
  const FIELD_ROW_HEIGHT = 42;
  const BED_ROW_HEIGHT = 36;
  const HEADER_ROW_HEIGHT = 40;

  const { t, i18n } = useTranslation(["hierarchy", "common"]);
  const measurements = useMeasurements();
  const gridLocale = i18n?.resolvedLanguage ?? i18n?.language;
  const gridLocaleText = useMemo(
    () => getDataGridLocaleText(),
    // getDataGridLocaleText reads the active language from i18next.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [gridLocale],
  );
  const navigate = useNavigate();
  const location = useLocation();
  const gridApiRef = useGridApiRef();
  const isTouchLikePointer = useMediaQuery("(pointer: coarse)");
  const isMobileViewport = useMediaQuery("(max-width:900px)");
  const [rowModesModel, setRowModesModel] = useState<GridRowModesModel>({});
  const [saveStatus] = useState(createGridRowSaveStatus);
  const rowModesModelRef = useRef(rowModesModel);
  useLayoutEffect(() => {
    rowModesModelRef.current = rowModesModel;
  }, [rowModesModel]);

  const [draftValidationWarning, setDraftValidationWarning] = useState("");
  const [unsavedRowDialogId, setUnsavedRowDialogId] = useState<GridRowId | null>(null);
  // Opening the confirm dialog over a row whose edit input still has DOM focus
  // fights MUI Modal's focus trap (it aria-hides the rest of the page while
  // that input remains focused inside the hidden subtree), which can cause the
  // dialog to be torn down again almost immediately. Blurring first avoids
  // that conflict; it doesn't discard the row's in-progress edit, since the
  // row stays in GridRowModes.Edit and MUI keeps its draft values regardless
  // of DOM focus.
  const openUnsavedRowDialog = useCallback((rowId: GridRowId): void => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    setUnsavedRowDialogId(rowId);
  }, []);
  const hasInitiallyExpandedRef = useRef(false);
  const handledCreateFieldRequestRef = useRef(0);
  const rowSnapshotRef = useRef<Map<string, HierarchyRow>>(new Map());
  const pendingSameRowEditTargetRef = useRef<{ rowId: GridRowId; field: string } | null>(null);
  const tableWrapperRef = useRef<HTMLDivElement | null>(null);
  const stableScrollbarTrackRef = useRef<HTMLDivElement | null>(null);
  const stableScrollbarThumbRef = useRef<HTMLDivElement | null>(null);
  const pageContentRef = useRef<HTMLDivElement | null>(null);
  const [highlightedRowId, setHighlightedRowId] = useState<GridRowId | null>(null);
  const highlightClearTimeoutRef = useRef<number | null>(null);

  // Data fetching
  const internalHierarchyData = useHierarchyData(hierarchyData === undefined);
  const {
    loading,
    error,
    setError,
    locations,
    setLocations,
    fields,
    beds,
    setBeds,
    setFields,
    fetchData,
    fetchGeneration,
  } = hierarchyData ?? internalHierarchyData;
  const growingAreaSearch = useGrowingAreaSearch(projectId, { locations, fields, beds, plantingPlanRows: plantingPlanHierarchy.rows });
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const [columnsAnchorEl, setColumnsAnchorEl] = useState<HTMLButtonElement | null>(null);
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
  const [isColumnsPanelOpen, setIsColumnsPanelOpen] = useState(false);
  const { columnVisibilityModel, setColumnVisibilityModel } = useColumnVisibility({
    tableKey: "fieldsBedsHierarchy",
    defaultHiddenFields: DEFAULT_HIDDEN_COLUMN_FIELDS,
  });
  const columnVisibilityModelRef = useRef(columnVisibilityModel);
  useLayoutEffect(() => {
    columnVisibilityModelRef.current = columnVisibilityModel;
  }, [columnVisibilityModel]);

  // Expansion state
  const {
    expandedRows,
    hasPersistedState,
    toggleExpand,
    ensureExpanded,
    collapse,
    expandAll,
    clearTransientExpanded,
  } = useExpandedState(projectViewStateKey("fieldsBedsHierarchy", projectId));
  const { sortModel, setSortModel } = usePersistentSortModel({
    tableKey: "fieldsBedsHierarchy",
    projectId,
    allowedFields: ["name", "area_sqm"],
    persistInUrl: true,
  });
  const hierarchySortConfig = useMemo<HierarchySortConfig | undefined>(() => {
    const [firstSort] = sortModel;
    if (!firstSort || !firstSort.sort) {
      return undefined;
    }

    return {
      field: firstSort.field,
      direction: firstSort.sort,
    };
  }, [sortModel]);

  // Bed operations
  const {
    addBed,
    isUntouchedPrefilledDraft,
    saveBed,
    duplicateBed,
    bulkCreateBeds,
    pendingEditRow,
    setPendingEditRow,
  } =
    useBedOperations(setBeds, setError, t);
  // A bed created outside inline editing (duplicate, bulk create) becomes
  // the active row once it is rendered.
  const [pendingFocusRow, setPendingFocusRow] = useState<{ rowId: GridRowId; field: string } | null>(null);
  // New rows whose create request is still running. Editing one again would create it a second time.
  const savingNewRowKeysRef = useRef(new Set<string>());
  const isSavingNewRow = useCallback((rowId: GridRowId): boolean => (
    savingNewRowKeysRef.current.has(String(rowId))
  ), []);
  const [bulkCreateFieldId, setBulkCreateFieldId] = useState<number | null>(null);
  const [pendingFieldEditRow, setPendingFieldEditRow] = useState<string | number | null>(null);

  // Row order is only recomputed from the current sort field on a fresh
  // load/reload or when the user explicitly changes the sort — not on every
  // locations/fields/beds change. Otherwise creating or renaming a row would
  // immediately re-sort it to its new alphabetical/numeric position instead
  // of leaving it where the user was just working. See
  // applyHierarchyOrderSnapshot/computeHierarchyOrderSnapshot.
  const [hierarchyOrderSnapshot, setHierarchyOrderSnapshot] = useState<HierarchyOrderSnapshot>(
    () => computeHierarchyOrderSnapshot(locations, fields, beds, hierarchySortConfig),
  );
  const lastOrderedFetchGenerationRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (fetchGeneration === lastOrderedFetchGenerationRef.current) {
      return;
    }
    lastOrderedFetchGenerationRef.current = fetchGeneration;
    setHierarchyOrderSnapshot(
      computeHierarchyOrderSnapshot(locations, fields, beds, hierarchySortConfig),
    );
    // Only re-run when a fetch actually completes; locations/fields/beds and
    // hierarchySortConfig are read for their current value at that point,
    // not tracked as re-trigger sources here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchGeneration]);

  const handleHierarchySortModelChange = useCallback(
    (nextSortModel: typeof sortModel): void => {
      setSortModel(nextSortModel);
      const [nextSort] = nextSortModel;
      const nextSortConfig: HierarchySortConfig | undefined = nextSort?.sort
        ? { field: nextSort.field, direction: nextSort.sort }
        : undefined;
      setHierarchyOrderSnapshot(
        computeHierarchyOrderSnapshot(locations, fields, beds, nextSortConfig),
      );
    },
    [beds, fields, locations, setSortModel],
  );

  const orderedHierarchyEntities = useMemo(
    () => applyHierarchyOrderSnapshot(locations, fields, beds, hierarchyOrderSnapshot),
    [locations, fields, beds, hierarchyOrderSnapshot],
  );

  const hierarchyIndex = useMemo(
    () => buildHierarchyIndex(
      orderedHierarchyEntities.locations,
      orderedHierarchyEntities.fields,
      orderedHierarchyEntities.beds,
    ),
    [orderedHierarchyEntities],
  );

  const [hierarchyRowCache] = useState(createHierarchyRowCache);
  const projectRows = useMemo(
    () => createHierarchyRowsProjector(hierarchyIndex, hierarchyRowCache),
    [hierarchyIndex, hierarchyRowCache],
  );

  // Search/filter matches keep their parent rows (docs/search.md); unsaved
  // draft rows always stay so an edit in progress never disappears.
  const { isActive: isSearchActive, visibleRowKeys: searchVisibleRowKeys } = growingAreaSearch;
  const rows = useMemo<GridRowsProp<HierarchyRow>>(() => {
    const projected = projectPlantingPlanHierarchyRows(projectRows(expandedRows), plantingPlanHierarchy, expandedRows, hierarchySortConfig);
    if (!isSearchActive) {
      return projected;
    }
    return projected.filter((row) => row.isNew === true || searchVisibleRowKeys.has(row.id));
  }, [projectRows, plantingPlanHierarchy, expandedRows, hierarchySortConfig, isSearchActive, searchVisibleRowKeys]);

  const { ancestorRowKeys: searchAncestorRowKeys } = growingAreaSearch;
  useEffect(() => {
    if (!isSearchActive) {
      clearTransientExpanded();
      return;
    }
    searchAncestorRowKeys.forEach((key) => {
      ensureExpanded(key, { transient: true });
    });
    // Only when the matches change: a parent the user collapses afterwards
    // stays collapsed.
  }, [clearTransientExpanded, ensureExpanded, isSearchActive, searchAncestorRowKeys]);

  useEffect(() => {
    const api = gridApiRef.current;
    if (!api) {
      return;
    }
    if (isColumnsPanelOpen) {
      api.showPreferences?.(GridPreferencePanelsValue.columns);
    } else {
      api.hidePreferences?.();
    }
  }, [gridApiRef, isColumnsPanelOpen]);

  useEffect(() => {
    const api = gridApiRef.current;
    if (!api || typeof api.subscribeEvent !== "function") {
      return undefined;
    }
    return api.subscribeEvent("preferencePanelClose", () => setIsColumnsPanelOpen(false));
  }, [gridApiRef]);

  const hierarchyRowWindow = useHierarchyRowWindow(
    rows.length,
    // The hook balances this cap down so the last internal page is never a
    // stub: it is the page the user lands on at the end of the list, and a
    // stub there leaves the table (sized via maxPageContentHeight below)
    // mostly empty.
    HIERARCHY_GRID_PAGE_SIZE,
    HIERARCHY_VIRTUAL_SCROLLER_SELECTOR,
    tableWrapperRef,
  );

  // Stable ref so ensureRowVisibleOnPage doesn't change identity on every
  // expand/collapse (rows changes then) — same reasoning as rowsByIdRef
  // below: focusRow depends on this, and an unstable identity there would
  // re-fire the focus-restoring layout effect after every rows update.
  const rowsArrayRef = useRef(rows);
  useLayoutEffect(() => {
    rowsArrayRef.current = rows;
  }, [rows]);

  // Also read through a ref: the deep-link highlight flow below defers this
  // call into a requestAnimationFrame *after* expanding ancestors, so the
  // callback it captured predates the expansion. The page size is derived
  // from the row count, so a captured window would resolve the target page
  // against the collapsed list's size and page somewhere the row isn't.
  const hierarchyRowWindowRef = useRef(hierarchyRowWindow);
  useLayoutEffect(() => {
    hierarchyRowWindowRef.current = hierarchyRowWindow;
  }, [hierarchyRowWindow]);

  const ensureRowVisibleOnPage = useCallback((rowId: GridRowId): boolean => {
    const rowIndex = rowsArrayRef.current.findIndex((row) => String(row.id) === String(rowId));
    return hierarchyRowWindowRef.current.ensureRowIndexVisible(rowIndex);
  }, []);

  // "Page first, focus once the new page is committed", for keyboard
  // navigation (Home/End/PageUp/PageDown): a row on a page that isn't mounted
  // yet doesn't exist in the DataGrid's virtualized viewport. The action is
  // parked and run from the effect below rather than after a fixed number of
  // animation frames, which raced MUI's own page-change handler resetting
  // focus to the first cell of the freshly mounted page — see
  // docs/keyboard-architecture.md, "Continuous-scroll paging".
  const pendingRowVisibleActionRef = useRef<(() => void) | null>(null);

  const runAfterRowVisibleOnPage = useCallback((rowId: GridRowId, action: () => void): void => {
    if (!ensureRowVisibleOnPage(rowId)) {
      action();
      return;
    }
    pendingRowVisibleActionRef.current = action;
  }, [ensureRowVisibleOnPage]);

  useEffect(() => {
    const pendingAction = pendingRowVisibleActionRef.current;
    if (!pendingAction) {
      return;
    }

    pendingRowVisibleActionRef.current = null;
    const frame = requestAnimationFrame(pendingAction);
    return () => window.cancelAnimationFrame(frame);
  }, [hierarchyRowWindow.page]);

  useEffect(() => cancelPendingCellFocus, []);

  // The PageUp/PageDown step size: how many rows currently fit in the grid's
  // visible scroll viewport. Measured from the DOM rather than MUI's own
  // apiRef.getViewportPageSize() — see getViewportRowPageSize's doc comment
  // in keyboardNavigation.ts for why that internal helper isn't reliable
  // here. Rows have different heights by type (location/field/bed); using
  // the shortest (BED_ROW_HEIGHT) underestimates rather than overshoots the
  // visible count, which is the safer direction for a page jump.
  const getHierarchyViewportRowPageSize = useCallback((): number => (
    getViewportRowPageSize(
      tableWrapperRef.current?.querySelector<HTMLElement>(HIERARCHY_VIRTUAL_SCROLLER_SELECTOR) ?? null,
      BED_ROW_HEIGHT,
      HEADER_ROW_HEIGHT,
    ) ?? hierarchyRowWindowRef.current.pageSize
  ), [BED_ROW_HEIGHT, HEADER_ROW_HEIGHT]);

  const {
    expandedRowsRef,
    rowsRef,
    selectRow,
    selectRowTransient,
    selectedRowId,
    selectedRowIdRef,
    setSelectedRowId,
    setTreeActive,
    treeActive,
    treeActiveRef,
  } = useHierarchyNavigationState({
    expandedRows,
    rows,
  });
  useEffect(() => {
    if (!listPositionRef) return;
    listPositionRef.current = () => {
      const { top, left } = gridApiRef.current?.getScrollPosition() ?? { top: 0, left: 0 };
      const { page, pageSize } = hierarchyRowWindowRef.current;
      return { layout: 'grid', rowId: selectedRowIdRef.current, top, left, firstRowIndex: page * pageSize };
    };
    return () => { listPositionRef.current = null; };
  }, [listPositionRef, gridApiRef, hierarchyRowWindowRef, selectedRowIdRef]);
  const restoreListPosition = useRef(restoredPosition?.layout === 'grid' ? restoredPosition : null);
  useEffect(() => {
    const saved = restoreListPosition.current;
    if (!saved || loading || plantingPlanHierarchyLoading || rows.length === 0) return;
    if (hierarchyRowWindow.ensureRowIndexVisible(Math.min(saved.firstRowIndex ?? 0, rows.length - 1))) return;
    const frame = requestAnimationFrame(() => {
      const grid = gridApiRef.current;
      if (!grid) return;
      restoreListPosition.current = null;
      grid.scroll({ top: saved.top, left: saved.left });
      if (saved.rowId !== null && rows.some(row => row.id === saved.rowId)) selectRow(saved.rowId);
    });
    return () => cancelAnimationFrame(frame);
  }, [gridApiRef, hierarchyRowWindow, plantingPlanHierarchyLoading, loading, rows, selectRow]);

  const { deleteHierarchyRowsWithUndo } = useHierarchyDelete({
    fields, beds, fetchData, setLocations, setFields, setBeds, setSelectedRowId, setError,
    rowSnapshotRef, setRowModesModel, setDraftValidationWarning,
  });

  const shouldShowHierarchyTable = locations.length > 0 || fields.length > 0 || createFieldRequest > 0;
  const hasUsableHierarchyRows = shouldShowHierarchyTable && (
    rows.length > 0
    || locations.length > 0
    || fields.length > 0
    || beds.length > 0
  );
  const {
    showContextMenuHint,
    closeContextMenuHint,
    markContextMenuHintUsed,
    showTouchContextMenuHint,
    closeTouchContextMenuHint,
    markTouchContextMenuHintUsed,
  } = useContextMenuHint({
    enabled: !suppressContextMenuHint,
    isLoading: loading,
    hasRows: hasUsableHierarchyRows,
  });

  const {
    contextMenuState,
    openContextMenuForRow,
    handleNameCellContextMenu,
    handleGridContextMenu,
    handleGridTouchStart,
    handleGridTouchMove,
    handleGridTouchEnd,
    closeContextMenu,
    contextMenuListRef,
  } = useHierarchyContextMenu({
    rows: rows as HierarchyRow[],
    markContextMenuHintUsed,
    markTouchContextMenuHintUsed,
    setSelectedRowId,
    setTreeActive,
  });

  const rowsById = useMemo(() => {
    const nextRowsById = new Map<string, HierarchyRow>();
    rows.forEach((row) => nextRowsById.set(String(row.id), row));
    return nextRowsById;
  }, [rows]);

  const rememberRowSnapshot = useCallback((rowId: GridRowId): void => {
    const rowKey = String(rowId);
    if (rowSnapshotRef.current.has(rowKey)) {
      return;
    }

    const row = rowsById.get(rowKey);
    if (row) {
      rowSnapshotRef.current.set(rowKey, row);
    }
  }, [rowsById]);

  const getDraftRow = useCallback((rowId: GridRowId): HierarchyRow | null => {
    const api = gridApiRef.current;
    const draftRow = api?.getRowWithUpdatedValues?.(rowId, "") as HierarchyRow | null | undefined;
    return draftRow ?? rowsById.get(String(rowId)) ?? null;
  }, [gridApiRef, rowsById]);

  const errorAlertId = useId();
  const errorAlertRef = useRef<HTMLDivElement | null>(null);
  // `field` is set for an invalid cell reported before any save was attempted.
  const rejectedSaveRowRef = useRef<{ rowKey: string; row: HierarchyRow; field?: string } | null>(null);
  const [saveErrorFields, setSaveErrorFields] = useState<Record<string, Record<string, string>>>({});
  const setRowSaveErrorFields = useCallback((rowId: GridRowId, fieldErrors: Record<string, string>): void => {
    const key = String(rowId);
    setSaveErrorFields((previous) => {
      if (Object.keys(fieldErrors).length === 0) {
        if (!(key in previous)) return previous;
        const next = { ...previous };
        delete next[key];
        return next;
      }
      return { ...previous, [key]: fieldErrors };
    });
  }, []);
  const clearRowSaveErrorFields = useCallback((rowId: GridRowId): void => {
    const key = String(rowId);
    if (rejectedSaveRowRef.current?.rowKey === key) {
      rejectedSaveRowRef.current = null;
    }
    setSaveErrorFields((previous) => {
      if (!(key in previous)) return previous;
      const next = { ...previous };
      delete next[key];
      return next;
    });
  }, []);
  const activeSaveErrorFields = useMemo(() => {
    const keys = Object.keys(saveErrorFields);
    if (keys.length === 0) return saveErrorFields;
    const editingKeys = new Set(
      Object.entries(rowModesModel)
        .filter(([, mode]) => mode.mode === GridRowModes.Edit)
        .map(([id]) => String(id)),
    );
    if (keys.every((key) => editingKeys.has(key))) return saveErrorFields;
    const next: Record<string, Record<string, string>> = {};
    keys.forEach((key) => {
      if (editingKeys.has(key)) next[key] = saveErrorFields[key];
    });
    return next;
  }, [rowModesModel, saveErrorFields]);

  const clearPostEditFocusRef = useRef<((rowId: GridRowId) => void) | null>(null);
  const handleNewRowDiscarded = useCallback((rowId: GridRowId): void => {
    clearPostEditFocusRef.current?.(rowId);
    if (!isFocusOnOtherRowCell(rowId)) {
      selectedRowIdRef.current = null;
      treeActiveRef.current = false;
      setSelectedRowId(null);
      setTreeActive(false);
    }
  }, [selectedRowIdRef, setSelectedRowId, setTreeActive, treeActiveRef]);

  const {
    discardRowEdit,
    discardActiveRowEdit,
    exitToViewPreservingDraft,
    processRowUpdate,
    handleProcessRowUpdateError,
  } = useHierarchyRowUpdate({
    getDraftRow,
    rowModesModel,
    selectedRowIdRef,
    rowsById,
    beds,
    fields,
    locations,
    setBeds,
    setFields,
    setLocations,
    rowSnapshotRef,
    setRowModesModel,
    onUnsavedMissingName: openUnsavedRowDialog,
    onNewRowDiscarded: handleNewRowDiscarded,
    setError,
    setDraftValidationWarning,
    setRowSaveErrorFields,
    clearRowSaveErrorFields,
    saveBed,
    isUntouchedPrefilledDraft,
    t,
  });

  const isUnsavedOrEditingHierarchyRow = useCallback((row: HierarchyRow): boolean => (
    row.isNew === true
    || rowModesModelRef.current[row.id]?.mode === GridRowModes.Edit
    || rowModesModelRef.current[String(row.id)]?.mode === GridRowModes.Edit
    || (row.type === "bed" && typeof row.bedId === "number" && row.bedId < 0)
    || (row.type === "field" && typeof row.fieldId === "number" && row.fieldId < 0)
  ), []);

  const saveHierarchyRowDraftWithNotes = useCallback(async (
    row: HierarchyRow,
    notesValue: string,
  ): Promise<HierarchyRow> => {
    const draftRow = getDraftRow(row.id) ?? row;
    const savedRow = await processRowUpdate({
      ...draftRow,
      notes: notesValue,
    });

    if (
      rowModesModelRef.current[row.id]?.mode === GridRowModes.Edit
      || rowModesModelRef.current[String(row.id)]?.mode === GridRowModes.Edit
    ) {
      setRowModesModel((previousModel) => ({
        ...previousModel,
        [row.id]: { mode: GridRowModes.View, ignoreModifications: true },
      }));
    }

    return savedRow;
  }, [getDraftRow, processRowUpdate]);

  // Notes editor - must be after rows definition
  const notesEditor = useNotesEditor<HierarchyRow>({
    rows,
    onSave: async ({ row, value }) => {
      if (isUnsavedOrEditingHierarchyRow(row)) {
        await saveHierarchyRowDraftWithNotes(row, value);
        return;
      }

      if (!row.name) {
        throw new Error(t("validation.nameRequired"));
      }

      const parsedArea = parseAreaValue(row.area_sqm);

      if (row.type === "bed" && row.bedId) {
        // Save bed with notes
        await bedAPI.update(row.bedId, {
          name: row.name,
          field: row.field!,
          area_sqm: normalizeAreaValue(parsedArea),
          length_m: parseDimensionValue(row.length_m, measurements.locale),
          width_m: parseDimensionValue(row.width_m, measurements.locale),
          notes: value,
        });

        // Update local state
        setBeds((prev) =>
          prev.map((b) => (b.id === row.bedId ? { ...b, notes: value } : b)),
        );
      } else if (row.type === "field" && row.fieldId) {
        // Save field with notes
        await fieldAPI.update(row.fieldId, {
          name: row.name,
          location: row.locationId!,
          area_sqm: normalizeAreaValue(parsedArea),
          length_m: parseDimensionValue(row.length_m, measurements.locale),
          width_m: parseDimensionValue(row.width_m, measurements.locale),
          notes: value,
        });

        // Update local state
        setFields((prev) =>
          prev.map((f) => (f.id === row.fieldId ? { ...f, notes: value } : f)),
        );
      } else if (row.type === "location" && row.locationId) {
        const locationItem = locations.find((l) => l.id === row.locationId);
        if (!locationItem) return;

        await locationAPI.update(row.locationId, { ...locationItem, notes: value });

        setLocations((prev) =>
          prev.map((l) => (l.id === row.locationId ? { ...l, notes: value } : l)),
        );
      }
    },
    onError: (message, cause) => {
      const shown = isAxiosError(cause) || cause instanceof TypeError
        ? extractApiErrorMessage(cause, t, t('errors.save'), 'area_save') : message;
      setError(shown);
      return shown;
    },
  });

  /**
   * Expand all rows when data is loaded (only once on initial load).
   *
   * Below HIERARCHY_AUTO_EXPAND_ALL_THRESHOLD combined entities, this fully
   * expands the tree (locations and fields, revealing every bed) — the
   * long-standing default. Above it, only locations are expanded, leaving
   * fields (and their beds) collapsed, so opening a very large project shows
   * a scannable top-level overview instead of a wall of thousands of rows.
   * Locations are always expanded, so a single-location project still shows
   * its fields; only their bed children depend on the threshold.
   */
  useEffect(() => {
    if (
      !hasPersistedState &&
      !hasInitiallyExpandedRef.current &&
      locations.length > 0 &&
      fields.length > 0
    ) {
      const canFullyExpand =
        locations.length + fields.length + beds.length <= HIERARCHY_AUTO_EXPAND_ALL_THRESHOLD;
      const allRowIds = new Set<string | number>();

      // Add all location IDs
      locations.forEach((location) => {
        allRowIds.add(`location-${location.id}`);
      });

      if (canFullyExpand) {
        // Add all field IDs
        fields.forEach((field) => {
          allRowIds.add(`field-${field.id}`);
        });
      }

      expandAll(Array.from(allRowIds));
      hasInitiallyExpandedRef.current = true;
    }
  }, [beds.length, expandAll, fields, hasPersistedState, locations]);

  // Flat {id, parentId} view of the tree for the shared expand/collapse-one-
  // level toggle, embedded in the "Name" column header below (see
  // HierarchyLevelButtons / useHierarchyLevelToggle).
  // Every location has its own row, including the only one of a
  // single-location project (#1190), so the control offers all three levels.
  const showsLocationRows = locations.length > 0;
  const hierarchyTreeNodes = useMemo<TreeRowNode[]>(() => {
    const nodes: TreeRowNode[] = [];

    if (showsLocationRows) {
      locations.forEach((location) => {
        if (!hasPersistedEntityId(location.id)) return;
        nodes.push({ id: `location-${location.id}`, parentId: null });
      });
    }

    fields.forEach((field) => {
      if (!hasPersistedEntityId(field.id)) return;
      nodes.push({
        id: `field-${field.id}`,
        parentId: showsLocationRows ? `location-${field.location}` : null,
      });
    });

    beds.forEach((bed) => {
      if (!hasPersistedEntityId(bed.id) || !hasPersistedEntityId(bed.field)) return;
      nodes.push({ id: bed.id, parentId: `field-${bed.field}` });
    });

    return [...nodes, ...plantingPlanHierarchy.rows];
  }, [beds, fields, showsLocationRows, locations, plantingPlanHierarchy.rows]);

  // The level toggle follows the rows that the search and filters show.
  const shownTreeNodes = useMemo(() => (
    isSearchActive
      ? hierarchyTreeNodes.filter((node) => searchVisibleRowKeys.has(node.id))
      : hierarchyTreeNodes
  ), [hierarchyTreeNodes, isSearchActive, searchVisibleRowKeys]);
  const setShownExpansion = useShownRowsExpansion(shownTreeNodes, expandedRows, ensureExpanded, collapse);
  const hierarchyLevelToggle = useHierarchyLevelToggle(
    shownTreeNodes,
    expandedRows,
    shownTreeNodes.length < hierarchyTreeNodes.length ? setShownExpansion : expandAll,
  );

  /**
   * Handle pending edit mode after rows are updated
   */
  useEffect(() => {
    if (pendingEditRow !== null) {
      // Check if the row exists in the current rows
      const rowExists = rows.some((r) => r.id === pendingEditRow);
      if (rowExists) {
        const rowId = pendingEditRow;
        setTimeout(() => {
          setRowModesModel((oldModel) => ({
            ...oldModel,
            [rowId]: { mode: GridRowModes.Edit, fieldToFocus: "name" },
          }));
          setPendingEditRow(null);
        }, 0);
      }
    }
  }, [rows, pendingEditRow, setPendingEditRow]);

  useEffect(() => {
    if (pendingFieldEditRow === null) {
      return;
    }

    const rowExists = rows.some((row) => row.id === pendingFieldEditRow);
    if (!rowExists) {
      return;
    }

    const rowId = pendingFieldEditRow;
    setTimeout(() => {
      setRowModesModel((oldModel) => ({
        ...oldModel,
        [rowId]: { mode: GridRowModes.Edit, fieldToFocus: "name" },
      }));
      setPendingFieldEditRow(null);
    }, 0);
  }, [pendingFieldEditRow, rows]);

  const handleAddField = useCallback(
    (locationId: number): void => {
      const locationItem = locations.find((item) => item.id === locationId);
      if (!locationItem) return;

      const newFieldId = -Date.now();
      const newField: Field = {
        id: newFieldId,
        name: "",
        location: locationId,
        area_sqm: undefined,
        length_m: null,
        width_m: null,
        notes: "",
      };

      ensureExpanded(`location-${locationId}`);
      setFields((previousFields) => [newField, ...previousFields]);
      setPendingFieldEditRow(`field-${newFieldId}`);
    },
    [ensureExpanded, locations, setFields],
  );

  const getFieldBedNames = useCallback(
    (fieldId: number): string[] => beds.filter((bed) => bed.field === fieldId).map((bed) => bed.name),
    [beds],
  );

  const handleAddBed = useCallback(
    (fieldId: number): void => {
      const field = fields.find((f) => f.id === fieldId);
      if (!field) return;

      const fieldKey = `field-${fieldId}`;
      ensureExpanded(fieldKey);

      // The last saved bed supplies a name and dimensions missing from the project defaults.
      const fieldBeds = hierarchyIndex.bedsByField.get(fieldId) ?? [];
      const lastBed = [...fieldBeds].reverse().find((bed) => hasPersistedEntityId(bed.id));
      const dimensions = getNewBedDimensions(bedDefaults, lastBed);
      const newBedId = addBed(fieldId, lastBed || dimensions.length_m !== null || dimensions.width_m !== null ? {
        name: lastBed ? nextFreeName(lastBed.name, getFieldBedNames(fieldId)) : "",
        ...dimensions,
      } : undefined);

      setPendingEditRow(newBedId); //will be applied after re-render
    },
    [addBed, bedDefaults, ensureExpanded, fields, getFieldBedNames, hierarchyIndex, setPendingEditRow],
  );

  const handleDuplicateBed = useCallback(
    async (bedId: number): Promise<void> => {
      const source = beds.find((bed) => bed.id === bedId);
      if (!source) return;

      try {
        const created = await duplicateBed(source, nextFreeName(source.name, getFieldBedNames(source.field)));
        if (created?.id !== undefined) {
          setPendingFocusRow({ rowId: created.id!, field: "name" });
        }
      } catch {
        // duplicateBed already reported the error on the page.
      }
    },
    [beds, duplicateBed, getFieldBedNames],
  );

  const handleBulkCreateBeds = useCallback(
    async (payload: BulkBedCreatePayload): Promise<void> => {
      const created = await bulkCreateBeds(payload);
      ensureExpanded(`field-${payload.field}`);
      setBulkCreateFieldId(null);
      const firstCreatedId = created[0]?.id;
      if (firstCreatedId !== undefined) {
        setPendingFocusRow({ rowId: firstCreatedId, field: "name" });
      }
    },
    [bulkCreateBeds, ensureExpanded],
  );

  const bulkCreateField = useMemo(
    () => fields.find((field) => field.id === bulkCreateFieldId) ?? null,
    [bulkCreateFieldId, fields],
  );
  const bulkCreateFieldBeds = useMemo<Bed[]>(
    () => (bulkCreateFieldId === null ? [] : hierarchyIndex.bedsByField.get(bulkCreateFieldId) ?? []),
    [bulkCreateFieldId, hierarchyIndex],
  );

  const getFieldBedsInTableOrder = useCallback(
    (fieldId: number): Bed[] => hierarchyIndex.bedsByField.get(fieldId) ?? [],
    [hierarchyIndex],
  );
  const placeDuplicatedField = useCallback(
    (sourceFieldId: number, createdField: Field, createdBeds: Bed[]): void => {
      setHierarchyOrderSnapshot((previous) =>
        placeDuplicatedFieldInSnapshot(previous, sourceFieldId, createdField, createdBeds),
      );
    },
    [],
  );
  const { openDuplicateField, dialog: duplicateFieldDialog } = useFieldDuplication({
    fields,
    setFields,
    setBeds,
    getFieldBeds: getFieldBedsInTableOrder,
    ensureExpanded,
    onDuplicated: placeDuplicatedField,
    t,
  });

  useEffect(() => {
    if (!location.pathname.startsWith("/app/fields-beds")) {
      return;
    }

    const searchParams = new URLSearchParams(location.search);
    if (searchParams.get("createBed") !== "true" || loading) {
      return;
    }

    const firstField = fields.find((field) => field.id !== undefined);
    if (firstField?.id !== undefined) {
      handleAddBed(firstField.id);
    }

    searchParams.delete("createBed");
    const nextSearch = searchParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : "",
      },
      { replace: true },
    );
  }, [fields, handleAddBed, loading, location.pathname, location.search, navigate]);

  useEffect(() => () => {
    if (highlightClearTimeoutRef.current !== null) {
      window.clearTimeout(highlightClearTimeoutRef.current);
    }
  }, []);

  useEffect(() => {
    if (
      createFieldRequest <= 0
      || loading
      || createFieldRequest <= handledCreateFieldRequestRef.current
    ) {
      return;
    }

    const hasActiveFieldDraft = fields.some((field) => typeof field.id === "number" && field.id < 0);
    const firstLocation = locations.find((locationItem) => locationItem.id !== undefined);
    const firstLocationId = firstLocation?.id;
    if (!hasActiveFieldDraft && firstLocationId === undefined) {
      return;
    }

    handledCreateFieldRequestRef.current = createFieldRequest;
    if (!hasActiveFieldDraft && firstLocationId !== undefined) {
      handleAddField(firstLocationId);
    }
    onCreateFieldRequestHandled?.();
  }, [createFieldRequest, fields, handleAddField, loading, locations, onCreateFieldRequestHandled]);

  const handleCreatePlantingPlan = useCallback(
    (bedId: number): void => {
      navigate(`/app/planting-plans?bedId=${bedId}`);
    },
    [navigate],
  );

  const isHierarchyCellAction = useCallback((params: GridCellParams<HierarchyRow>): boolean => (
    params.field === "notes" && params.row.type !== 'plantingPlan'
  ), []);

  const isCellEditable = useCallback((params: { row: HierarchyRow; field: string }) => {
    if (!canEdit || params.row.type === 'plantingPlan') return false;
    if (params.field === CULTIVATION_ENVIRONMENT_COLUMN_FIELD) {
      return params.row.type === "field" && !params.row.isNew;
    }
    if ((SITE_CONDITION_COLUMN_FIELDS as readonly string[]).includes(params.field)) {
      return !params.row.isNew;
    }
    if (params.row.type === "location") {
      return (
        params.field === "name" ||
        params.field === "length_m" ||
        params.field === "width_m"
      );
    }
    if (params.row.type === "field" || params.row.type === "bed") {
      return (
        params.field === "name" ||
        params.field === "length_m" ||
        params.field === "width_m"
      );
    }
    return false;
  }, [canEdit]);

  const getHierarchyCellLockReason = useCallback(
    (row: HierarchyRow, field: string): string | null =>
      resolveHierarchyCellLockReason(row, field, canEdit, t),
    [canEdit, t],
  );

  const isHierarchyCellFocusable = useCallback((row: HierarchyRow, field: string): boolean => (
    row.type === 'plantingPlan'
      ? true
      : field === 'notes' || isCellEditable({ row, field }) || Boolean(getHierarchyCellLockReason(row, field))
  ), [getHierarchyCellLockReason, isCellEditable]);

  // Stable ref so getHierarchyFocusableField doesn't change on every expand/collapse.
  // If it did, focusRow → focusSelectedCell → useLayoutEffect would re-fire after each
  // rows update and re-focus selectedRowId STATE instead of the arrow-navigated row.
  const rowsByIdRef = useRef(rowsById);
  useLayoutEffect(() => {
    rowsByIdRef.current = rowsById;
  }, [rowsById]);

  const getHierarchyFocusableField = useCallback((rowId: GridRowId, preferredField: string): string | null => {
    const row = rowsByIdRef.current.get(String(rowId));
    if (!row) {
      return null;
    }
    if (row.type === 'plantingPlan') return 'name';

    const visibleConditionFields = row.isNew || !canEdit
      ? []
      : [
        ...(row.type === "field" ? [CULTIVATION_ENVIRONMENT_COLUMN_FIELD] : []),
        ...SITE_CONDITION_COLUMN_FIELDS,
      ].filter((field) => columnVisibilityModelRef.current[field] !== false);
    const focusableFields = !canEdit
      ? ["notes"]
      : ["name", "length_m", "width_m", ...visibleConditionFields, "notes"];
    return focusableFields.includes(preferredField) ? preferredField : focusableFields[0] ?? null;
  }, [canEdit]);

  const {
    applyOrReapplyPostEditFocus,
    clearPostEditFocus,
    focusRow,
    followSavedRow,
    preFocusEditCell,
    queuePostEditFocus,
    rememberFocusedField,
  } = useHierarchyGridFocus({
    getFocusableField: getHierarchyFocusableField,
    gridApiRef,
    rowModesModel,
    rows,
    selectRow,
    selectedRowId,
    treeActive,
    ensureRowVisible: ensureRowVisibleOnPage,
  });
  useLayoutEffect(() => {
    clearPostEditFocusRef.current = clearPostEditFocus;
  }, [clearPostEditFocus]);

  const getPostEnterSaveFocusTarget = useCallback((rowId: GridRowId): GridRowId => {
    const currentIndex = rows.findIndex((row) => String(row.id) === String(rowId));
    if (currentIndex < 0) {
      return rowId;
    }

    for (let index = currentIndex + 1; index < rows.length; index += 1) {
      const nextRow = rows[index];
      if (getHierarchyFocusableField(nextRow.id, "name")) {
        return nextRow.id;
      }
    }

    return rowId;
  }, [getHierarchyFocusableField, rows]);

  // MUI's useGridFocus publishes `cellFocusOut` synchronously on document
  // `mouseup`, while `useGridRowEditing` schedules `rowEditStop` (`rowFocusOut`)
  // in a 0 ms timeout. Clicking Cancel on a save-triggered dialog such as
  // GeometryChangeDialog fires `mouseup` while the dialog is still open, then
  // `click` closes and unmounts the dialog and rejects the save (keeping the
  // row in Edit mode), and only then does the timeout fire `rowFocusOut`.
  // Recording ignored events synchronously at `cellFocusOut` time ensures the
  // delayed `rowFocusOut` is still ignored even after the dialog has unmounted.
  const ignoredRowFocusOutEventsRef = useRef(new WeakSet<object>());

  useEffect(() => {
    if (!shouldShowHierarchyTable) {
      return undefined;
    }
    const api = gridApiRef.current;
    if (!api || typeof api.subscribeEvent !== "function") {
      return undefined;
    }
    return api.subscribeEvent("cellFocusOut", (_params, event) => {
      const eventTarget = (event as { target?: unknown } | null)?.target;
      if (
        event
        && typeof event === "object"
        && (
          isGeometryChangeOpen()
          || isDialogInteraction(event)
          || isDialogInteractionTarget(document.activeElement)
          || isGridViewControlTarget(eventTarget)
          || isGridViewControlTarget(document.activeElement)
        )
      ) {
        ignoredRowFocusOutEventsRef.current.add(event);
      }
    });
  }, [gridApiRef, shouldShowHierarchyTable]);

  const handleHierarchyRowEditStop = useCallback<GridEventListener<"rowEditStop">>((params, event): void => {
    if (params.reason === GridRowEditStopReasons.rowFocusOut) {
      const eventTarget = (event as { target?: unknown } | null)?.target;
      if (
        isGridViewControlTarget(document.activeElement)
        || isGridViewControlTarget(eventTarget)
        || isGeometryChangeOpen()
        || isDialogInteraction(event)
        || isDialogInteractionTarget(document.activeElement)
        || (event && typeof event === "object" && ignoredRowFocusOutEventsRef.current.has(event))
      ) {
        event.defaultMuiPrevented = true;
        return;
      }
    }

    if (params.reason === GridRowEditStopReasons.escapeKeyDown) {
      event.defaultMuiPrevented = true;
      discardRowEdit(params.id);
      return;
    }

    if (
      params.reason === GridRowEditStopReasons.enterKeyDown ||
      params.reason === GridRowEditStopReasons.tabKeyDown ||
      params.reason === GridRowEditStopReasons.shiftTabKeyDown
    ) {
      preFocusEditCell(params.id);
      // A click on another cell of this row asked to keep editing there; the
      // key press that ends the edit now overrides it.
      pendingSameRowEditTargetRef.current = null;
      // Once the save resolves, MUI moves to the cell next to `params.field`,
      // wherever the focus is by then. A new row's create request leaves time to
      // move elsewhere, so it gets no such move: without a field, MUI's default
      // handler (which receives this same object) only ends the edit.
      if (rowsByIdRef.current.get(String(params.id))?.isNew) {
        params.field = undefined;
      }
    }
  }, [discardRowEdit, preFocusEditCell]);

  const activateFirstRowForKeyboard = useCallback((rowId: GridRowId, field: string = "name"): void => {
    selectedRowIdRef.current = rowId;
    treeActiveRef.current = true;
    setSelectedRowId(rowId);
    setTreeActive(true);
    focusRow(rowId, field);
  }, [focusRow, selectedRowIdRef, setSelectedRowId, setTreeActive, treeActiveRef]);

  const selectRowForKeyboard = useCallback((rowId: GridRowId): void => {
    selectRowTransient(rowId);
    focusRow(rowId);
  }, [focusRow, selectRowTransient]);

  useEffect(() => {
    if (pendingFocusRow === null || !rows.some((row) => row.id === pendingFocusRow.rowId)) {
      return;
    }
    const { rowId, field } = pendingFocusRow;
    // One frame for the grid to render the new row before focusing it.
    const frame = requestAnimationFrame(() => {
      setPendingFocusRow(null);
      runAfterRowVisibleOnPage(rowId, () => {
        activateFirstRowForKeyboard(rowId, field);
        const rowElement = document.querySelector(`[data-id="${String(rowId)}"]`);
        // Optional call: jsdom has no scrollIntoView.
        if (rowElement instanceof HTMLElement && typeof rowElement.scrollIntoView === "function") {
          rowElement.scrollIntoView({ block: "nearest" });
        }
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activateFirstRowForKeyboard, pendingFocusRow, rows, runAfterRowVisibleOnPage]);

  // Consumes a `?highlight=location:<id>|field:<id>|bed:<id>` deep link (e.g.
  // from the Gantt calendar's "Standort/Parzelle/Beet öffnen" context menu
  // actions): expands the ancestor chain so the target row is visible,
  // scrolls it into view, makes it the active row for keyboard nav (reusing
  // activateFirstRowForKeyboard/focusRow above instead of touching the grid
  // API directly), and flashes it briefly so the user can find it.
  useEffect(() => {
    if (!location.pathname.startsWith("/app/fields-beds")) {
      return;
    }

    const searchParams = new URLSearchParams(location.search);
    const highlightParam = searchParams.get("highlight");
    if (!highlightParam || loading) {
      return;
    }

    const [highlightType, highlightIdRaw] = highlightParam.split(":");
    const highlightId = Number(highlightIdRaw);

    let targetRowId: GridRowId | null = null;
    let locationIdToExpand: number | undefined;
    let fieldIdToExpand: number | undefined;

    if (Number.isFinite(highlightId)) {
      if (highlightType === "location") {
        targetRowId = `location-${highlightId}`;
      } else if (highlightType === "field") {
        const field = fields.find((entry) => entry.id === highlightId);
        targetRowId = `field-${highlightId}`;
        locationIdToExpand = field?.location;
      } else if (highlightType === "bed") {
        const bed = beds.find((entry) => entry.id === highlightId);
        const field = bed ? fields.find((entry) => entry.id === bed.field) : undefined;
        targetRowId = highlightId;
        fieldIdToExpand = bed?.field;
        locationIdToExpand = field?.location;
      }
    }

    if (targetRowId !== null) {
      if (locationIdToExpand !== undefined) {
        ensureExpanded(`location-${locationIdToExpand}`);
      }
      if (fieldIdToExpand !== undefined) {
        ensureExpanded(`field-${fieldIdToExpand}`);
      }

      setHighlightedRowId(targetRowId);

      // Expansion needs a render pass before the target row exists in the
      // DataGrid's virtualized viewport.
      requestAnimationFrame(() => {
        const scrollAndFocus = (): void => {
          const api = gridApiRef.current;
          if (!api) return;
          const rowIndex = api.getRowIndexRelativeToVisibleRows(targetRowId!);
          if (typeof rowIndex === "number" && rowIndex >= 0) {
            api.scrollToIndexes({ rowIndex });
          }
          activateFirstRowForKeyboard(targetRowId!);
        };

        // On very large hierarchies (see useHierarchyRowWindow), the target
        // row may be on a page that isn't displayed yet — page there first
        // and wait one more frame before touching the grid API.
        if (ensureRowVisibleOnPage(targetRowId!)) {
          requestAnimationFrame(scrollAndFocus);
        } else {
          scrollAndFocus();
        }
      });

      if (highlightClearTimeoutRef.current !== null) {
        window.clearTimeout(highlightClearTimeoutRef.current);
      }
      highlightClearTimeoutRef.current = window.setTimeout(() => {
        setHighlightedRowId(null);
        highlightClearTimeoutRef.current = null;
      }, HIGHLIGHT_FLASH_DURATION_MS);
    }

    searchParams.delete("highlight");
    const nextSearch = searchParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : "",
      },
      { replace: true },
    );
  }, [activateFirstRowForKeyboard, beds, ensureExpanded, ensureRowVisibleOnPage, fields, gridApiRef, loading, location.pathname, location.search, navigate]);

  const handleHierarchyProcessRowUpdate = useCallback(
    async (newRow: HierarchyRow, originalRow?: HierarchyRow): Promise<HierarchyRow> => {
      const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const preferredField = activeElement
        ?.closest('[role="gridcell"]')
        ?.getAttribute("data-field") ?? undefined;
      if (preferredField) {
        rememberFocusedField(preferredField);
      }

      let savedRow: HierarchyRow;
      const rowKey = String(newRow.id);
      if (rejectedSaveRowRef.current?.rowKey === rowKey) {
        rejectedSaveRowRef.current = null;
      }
      saveStatus.setSaving(rowKey, true);
      if (newRow.isNew) {
        savingNewRowKeysRef.current.add(rowKey);
      }
      try {
        savedRow = await processRowUpdate(newRow, originalRow);
      } catch (err) {
        rejectedSaveRowRef.current = { rowKey, row: newRow };
        throw tagHierarchyRowUpdateError(err, newRow.id);
      } finally {
        saveStatus.setSaving(rowKey, false);
        savingNewRowKeysRef.current.delete(rowKey);
      }
      // The rows prop projects conditions and plant counts from the latest data.
      // MUI merges this result into its current row, so keep the edit snapshot's
      // derived values out of that merge even if the rows prop has already updated.
      const rowUpdate = { ...savedRow };
      delete rowUpdate.effectiveSiteConditions;
      delete rowUpdate.inheritedSiteConditions;
      delete rowUpdate.plannedPlantCount;
      const savedRowIdChanged = String(savedRow.id) !== String(newRow.id);
      const pendingTarget = pendingSameRowEditTargetRef.current;
      if (pendingTarget && String(pendingTarget.rowId) === String(newRow.id)) {
        pendingSameRowEditTargetRef.current = null;
      }

      // A new row gets its permanent id with the save and stays selected; an
      // existing row hands the focus on to the row below.
      if (savedRowIdChanged && newRow.isNew && !pendingTarget) {
        if (followSavedRow(newRow.id, savedRow.id)) {
          setPendingFocusRow({ rowId: savedRow.id, field: preferredField ?? "name" });
        }
        if (rowModesModelRef.current[newRow.id]?.mode === GridRowModes.Edit) {
          setRowModesModel((previousModel) => ({
            ...previousModel,
            [newRow.id]: { mode: GridRowModes.View, ignoreModifications: true },
          }));
        }
        return rowUpdate;
      }
      queuePostEditFocus(getPostEnterSaveFocusTarget(newRow.id), preferredField, newRow.id);

      if (savedRowIdChanged && pendingTarget && String(pendingTarget.rowId) === String(newRow.id)) {
        const fieldToFocus = pendingTarget.field;
        rememberFocusedField(fieldToFocus);
        queuePostEditFocus(savedRow.id, fieldToFocus, newRow.id);
        setRowModesModel((previousModel) => {
          const nextModel = { ...previousModel };
          delete nextModel[newRow.id];
          delete nextModel[String(newRow.id)];
          nextModel[savedRow.id] = { mode: GridRowModes.Edit, fieldToFocus };
          return nextModel;
        });
        selectRow(savedRow.id);
        return rowUpdate;
      }

      // MUI's own onRowModesModelChange usually flips this row to View (and our
      // rowModesModel layout effect already restores focus onto the queued target)
      // well before this async save resolves. Only re-anchor and re-apply View mode
      // here if that hasn't happened yet — otherwise this would yank focus back onto
      // the just-saved row for an instant, causing a visible focus flash/flicker.
      if (rowModesModelRef.current[newRow.id]?.mode === GridRowModes.Edit) {
        if (!isFocusOnOtherRowCell(newRow.id)) {
          preFocusEditCell(newRow.id);
        }
        setRowModesModel((previousModel) => ({
          ...previousModel,
          [newRow.id]: { mode: GridRowModes.View, ignoreModifications: true },
        }));
      }
      window.setTimeout(() => {
        applyOrReapplyPostEditFocus(newRow.id);
      }, 0);
      return rowUpdate;
    },
    [
      applyOrReapplyPostEditFocus,
      followSavedRow,
      getPostEnterSaveFocusTarget,
      preFocusEditCell,
      processRowUpdate,
      queuePostEditFocus,
      rememberFocusedField,
      saveStatus,
      selectRow,
    ],
  );

  const rememberSameRowEditTargetFromElement = useCallback((target: EventTarget | null): void => {
    if (!(target instanceof HTMLElement)) {
      return;
    }

    const cell = target.closest<HTMLElement>('[role="gridcell"][data-field]');
    const row = target.closest<HTMLElement>('[role="row"][data-id]');
    const rowId = row?.dataset.id;
    const field = cell?.dataset.field;
    if (!rowId || !field) {
      return;
    }

    const currentMode = rowModesModelRef.current[rowId];
    const rowData = rowsByIdRef.current.get(rowId);
    const activeCell = document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>('[role="gridcell"][data-field]')
      : null;
    const activeRow = document.activeElement instanceof HTMLElement
      ? document.activeElement.closest<HTMLElement>('[role="row"][data-id]')
      : null;
    if (
      currentMode?.mode !== GridRowModes.Edit
      || !rowData?.isNew
      || activeRow?.dataset.id !== rowId
      || activeCell?.dataset.field === field
    ) {
      return;
    }

    const cellParams = gridApiRef.current?.getCellParams?.(rowId, field);
    if (!cellParams || !gridApiRef.current?.isCellEditable?.(cellParams)) {
      return;
    }

    pendingSameRowEditTargetRef.current = { rowId, field };
  }, [gridApiRef]);

  const rememberSameRowPointerEditTarget = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    if (event.pointerType === "touch" && event.isPrimary === false) {
      return;
    }
    if (event.pointerType !== "touch" && event.button !== 0) {
      return;
    }

    rememberSameRowEditTargetFromElement(event.target);
  }, [rememberSameRowEditTargetFromElement]);

  const rememberSameRowTouchEditTarget = useCallback((event: React.TouchEvent<HTMLElement>): void => {
    if (event.touches.length > 1) {
      return;
    }

    rememberSameRowEditTargetFromElement(event.target);
  }, [rememberSameRowEditTargetFromElement]);

  const handleReadOnlyHierarchyCellMouseDown = useCallback((event: React.MouseEvent<HTMLElement>): void => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) {
      return;
    }
    if (isInteractiveCellTarget(target)) {
      return;
    }

    const cellElement = target.closest<HTMLElement>('[role="gridcell"][data-field]');
    const rowElement = target.closest<HTMLElement>('[role="row"][data-id]');
    const field = cellElement?.dataset.field;
    const rowId = rowElement?.dataset.id;
    if (!field || rowId === undefined) {
      return;
    }

    const row = rowsById.get(String(rowId));
    if (!row || isHierarchyCellFocusable(row, field)) {
      return;
    }

    preventReadOnlyCellMouseFocus(event);
  }, [isHierarchyCellFocusable, rowsById]);

  const getEditingRowId = useCallback(() => Object.entries(rowModesModelRef.current).find(
    ([, mode]) => mode.mode === GridRowModes.Edit,
  )?.[0] ?? null, []);
  const areaSelection = useHierarchyAreaSelection({
    rows: rows as HierarchyRow[],
    fields,
    scope: `${projectId}:${activeSeasonId ?? ""}`,
    currentRowIdRef: selectedRowIdRef,
    editingRowId: getEditingRowId,
  });
  const removeSelectedAreas = useEventCallback(async (): Promise<void> => {
    if (await deleteHierarchyRowsWithUndo(areaSelection.selectedRows)) areaSelection.clear();
  });
  /** Menu and command take the whole selection along when the row is part of it; the row's own icon does not. */
  const removeAreaRow = useEventCallback((row: HierarchyRow): void => {
    if (areaSelection.selectedRowIds.has(row.id)) void removeSelectedAreas();
    else void deleteHierarchyRowsWithUndo([row]);
  });
  const selectedAreaCount = areaSelection.selectedRows.length;

  // Read the current row from refs at call time so these callbacks are stable
  // and don't trigger re-renders of areaCommands on every navigation keypress.
  const handleDeleteSelected = useCallback(() => {
    if (selectedAreaCount) {
      void removeSelectedAreas();
      return;
    }
    const row = rowsRef.current.find((r) => r.id === selectedRowIdRef.current);
    if (row) removeAreaRow(row);
  }, [removeAreaRow, removeSelectedAreas, rowsRef, selectedAreaCount, selectedRowIdRef]);

  const handleCreateBySelection = useCallback(() => {
    const row = rowsRef.current.find((r) => r.id === selectedRowIdRef.current);
    if (!row) return;
    if (row.type === "location" && row.locationId) {
      handleAddField(row.locationId);
      return;
    }
    if (row.type === "field" && row.fieldId) {
      handleAddBed(row.fieldId);
      return;
    }
    if (row.type === "bed" && row.field) {
      handleAddBed(row.field);
    }
  }, [handleAddBed, handleAddField, rowsRef, selectedRowIdRef]);

  // Ctrl+D / ⌘D: only for a saved bed row while no row is being edited.
  // Returns whether it acted, so the browser shortcut (bookmark) is only
  // suppressed when the table really used the key.
  const handleDuplicateShortcut = useCallback((): boolean => {
    const row = rowsRef.current.find((r) => r.id === selectedRowIdRef.current);
    if (row?.type !== "bed" || !hasPersistedEntityId(row.bedId)) return false;
    const isEditingRow = Object.values(rowModesModelRef.current).some(
      (mode) => mode.mode === GridRowModes.Edit,
    );
    if (isEditingRow) return false;
    void handleDuplicateBed(row.bedId);
    return true;
  }, [handleDuplicateBed, rowsRef, selectedRowIdRef]);

  const handleEditSelected = useCallback(() => {
    const row = rowsRef.current.find((r) => r.id === selectedRowIdRef.current);
    if (!row || row.type === 'plantingPlan' || isSavingNewRow(row.id)) return;
    rememberRowSnapshot(row.id);
    setRowModesModel((previous) => ({
      ...previous,
      [row.id]: { mode: GridRowModes.Edit, fieldToFocus: "name" },
    }));
  }, [isSavingNewRow, rememberRowSnapshot, rowsRef, selectedRowIdRef]);

  const openRowDetails = useEventCallback((detailPath: string, rowId: GridRowId) => {
    if (!onOpenDetails) {
      void navigate(detailPath);
      return;
    }
    const { top, left } = gridApiRef.current?.getScrollPosition() ?? { top: 0, left: 0 };
    const { page, pageSize } = hierarchyRowWindowRef.current;
    onOpenDetails(detailPath, { layout: 'grid', rowId: selectedRowIdRef.current ?? rowId,
      top, left, firstRowIndex: page * pageSize });
  });

  const getHierarchyRowActions = useCallback((row: HierarchyRow): HierarchyRowAction[] => {
    if (row.type === "plantingPlan") return plantingPlanRowActions(row, t, navigate, Boolean(onAddIndividualPlants));
    const detailPath = row.isNew ? null : getHierarchyDetailPath(row);
    const addIndividuals = individualPlantCreationForRow(row, t, onAddIndividualPlants);
    const { locationId, fieldId, bedId } = row;
    return growingAreaActions(row.type, {
      openDetails: detailPath ? () => openRowDetails(detailPath, row.id) : undefined,
      correctMeasurements: detailPath && row.geometryStatus === 'active'
        ? () => openRowDetails(`${detailPath}?correctMeasurements=1`, row.id) : undefined,
      addChild: row.type === "location" && locationId ? () => handleAddField(locationId)
        : row.type === "field" && fieldId ? () => handleAddBed(fieldId) : undefined,
      bulkCreateBeds: row.type === "field" && fieldId ? () => setBulkCreateFieldId(fieldId) : undefined,
      addIndividualPlants: addIndividuals?.onClick,
      duplicate: row.type === "field" && fieldId ? () => openDuplicateField(fieldId)
        : row.type === "bed" && bedId ? () => { void handleDuplicateBed(bedId); } : undefined,
      duplicateShortcutHint: row.type === "bed"
        ? t(isApplePlatform() ? "actions.duplicateShortcutHintMac" : "actions.duplicateShortcutHint") : undefined,
      createPlantingPlan: row.type === "bed" && bedId ? () => handleCreatePlantingPlan(bedId) : undefined,
      selectSeveral: selectableArea(row, fields) && !areaSelection.selectedRowIds.has(row.id)
        ? () => areaSelection.selectFromMenu(row) : undefined,
      remove: () => { removeAreaRow(row); },
      removesSelection: areaSelection.selectedRows.length > 1 && areaSelection.selectedRowIds.has(row.id),
    }, t);
  }, [
    navigate,
    openRowDetails,
    areaSelection,
    fields,
    removeAreaRow,
    handleAddBed,
    handleAddField,
    handleCreatePlantingPlan,
    handleDuplicateBed,
    onAddIndividualPlants,
    openDuplicateField,
    t,
  ]);

  const areaCommands = useMemo<CommandSpec[]>(
    () => [
      {
        id: "areas.focusSearch",
        label: t("hierarchy:commands.focusSearch"),
        group: 'navigation',
        keywords: keywordList(t, "hierarchy:commands.keywords.search"),
        shortcutHint: "/",
        keys: { key: "/" },
        contextTags: ["areas"],
        isEnabled: () => searchInputRef.current !== null,
        action: () => searchInputRef.current?.focus(),
      },
      {
        id: "areas.create",
        label: t("hierarchy:commands.create"),
        group: 'navigation',
      keywords: keywordList(t, "hierarchy:commands.keywords.create"),
                        contextTags: ["areas"],
        isEnabled: () => selectedRowIdRef.current !== null,
        action: handleCreateBySelection,
      },
      {
        id: "areas.edit",
        label: t("common:actions.edit"),
        group: 'navigation',
      keywords: keywordList(t, "hierarchy:commands.keywords.edit"),
        contextTags: ["areas"],
        isEnabled: () => {
          const row = rowsRef.current.find((r) => r.id === selectedRowIdRef.current);
          return row !== undefined && row.type !== "location";
        },
        action: handleEditSelected,
      },
      {
        id: "areas.delete",
        label: t("hierarchy:removal.confirm"),
        group: 'navigation',
      keywords: keywordList(t, "hierarchy:commands.keywords.delete"),
                keys: { key: "Delete" },
        contextTags: ["areas"],
        isEnabled: () => selectedRowIdRef.current !== null,
        action: handleDeleteSelected,
      },
    ],
    [handleCreateBySelection, handleDeleteSelected, handleEditSelected, rowsRef, selectedRowIdRef, t],
  );

  useRegisterCommands("areas-page", areaCommands);

  const handleContinueEditingUnsavedRow = useCallback((): void => {
    const rowId = unsavedRowDialogId;
    setUnsavedRowDialogId(null);
    if (rowId === null) return;
    // Only one row can be in edit mode at a time - clicking into a different
    // row while this one had unsaved changes is what triggered the dialog in
    // the first place, so returning to this row means giving up that other
    // row's (never-persisted) in-progress edit.
    setRowModesModel((previousModel) => {
      const nextModel: GridRowModesModel = {};
      Object.entries(previousModel).forEach(([id, mode]) => {
        nextModel[id] = mode.mode === GridRowModes.Edit && String(id) !== String(rowId)
          ? { mode: GridRowModes.View, ignoreModifications: true }
          : mode;
      });
      nextModel[rowId] = { mode: GridRowModes.Edit, fieldToFocus: "name" };
      return nextModel;
    });
    focusRow(rowId, "name");
  }, [focusRow, setRowModesModel, unsavedRowDialogId]);

  const handleDiscardUnsavedRow = useCallback((): void => {
    const rowId = unsavedRowDialogId;
    setUnsavedRowDialogId(null);
    if (rowId === null) return;
    discardRowEdit(rowId, { force: true });
  }, [discardRowEdit, unsavedRowDialogId]);

  const showPersistentContextMenuButton = isTouchLikePointer || isMobileViewport;
  const sizingRows = useMemo(() => {
    const expanded = new Set(hierarchyTreeNodes.map(node => node.id));
    const allRows = createHierarchyRowsProjector(hierarchyIndex)(expanded);
    return projectPlantingPlanHierarchyRows(allRows, plantingPlanHierarchy, expanded).filter(row => !row.isNew);
  }, [hierarchyIndex, hierarchyTreeNodes, plantingPlanHierarchy]);

  const handleContextMenuButtonOpen = useEventCallback((row: HierarchyRow, origin: HTMLElement): void => {
    const rect = origin.getBoundingClientRect();
    window.setTimeout(() => {
      openContextMenuForRow(row, rect.right - 8, rect.top + 12, origin, {
        markHint: false,
      });
    }, 0);
  });

  const deleteVisibleRow = useEventCallback((rowId: GridRowId) => {
    const row = rowsById.get(String(rowId));
    if (row) void deleteHierarchyRowsWithUndo([row]);
  });
  const addBedFromColumn = useEventCallback(handleAddBed);
  const addFieldFromColumn = useEventCallback((locationId?: number) => {
    if (locationId !== undefined) handleAddField(locationId);
  });
  const openNotesFromColumn = useEventCallback(notesEditor.handleOpen);
  const openNameCellMenu = useEventCallback(handleNameCellContextMenu);
  const expandOneLevel = useEventCallback(hierarchyLevelToggle.expandOneLevel);
  const collapseOneLevel = useEventCallback(hierarchyLevelToggle.collapseOneLevel);
  const showInlinePlantCount = columnVisibilityModel[PLANNED_PLANT_COUNT_FIELD] === false;

  /**
   * Create columns with callbacks
   */
  const {
    memberships: rotationMemberships, status: rotationStatus, manage: manageRotationGroups,
  } = useContext(ParcelRotationContext);
  const columns = useMemo(() => {
    const baseColumns = createHierarchyColumns(
      toggleExpand,
      addBedFromColumn,
      deleteVisibleRow,
      addFieldFromColumn,
      (fieldId) => deleteVisibleRow(`field-${fieldId}`),
      (locationId) => deleteVisibleRow(`location-${locationId}`),
      handleCreatePlantingPlan,
      openNameCellMenu,
      openNotesFromColumn,
      t,
      undefined,
      {
        measurements,
        graphicalRotation,
        disableInlineHoverActions: showPersistentContextMenuButton,
        onOpenContextMenuFromButton: handleContextMenuButtonOpen,
        showPersistentContextMenuButton,
        showInlinePlantCount,
        // Embedded directly in the "Name" column header instead of a
        // dedicated row above the table (see HierarchyLevelButtons).
        // Desktop-only, matching the toggle's previous placement.
        levelToggle: isMobileViewport ? undefined : {
          canExpand: hierarchyLevelToggle.canExpand,
          canCollapse: hierarchyLevelToggle.canCollapse,
          onExpandOneLevel: expandOneLevel,
          onCollapseOneLevel: collapseOneLevel,
        },
      },
    );
    // The optional rotation-group (#1576) and site-condition (#1075) columns sit before the notes.
    const notesIndex = baseColumns.findIndex((column) => column.field === "notes");
    const orderedColumns = [
      ...baseColumns.slice(0, notesIndex),
      createParcelRotationColumn(t, rotationMemberships, rotationStatus),
      ...createSiteConditionColumns(t),
      ...baseColumns.slice(notesIndex),
    ];
    return orderedColumns.map(column => column.field === "name"
      ? { ...column, minWidth: 152 }
      : column);
  }, [
    toggleExpand,
    addBedFromColumn,
    addFieldFromColumn,
    deleteVisibleRow,
    handleCreatePlantingPlan,
    openNameCellMenu,
    handleContextMenuButtonOpen,
    openNotesFromColumn,
    t,
    measurements,
    graphicalRotation,
    showPersistentContextMenuButton,
    showInlinePlantCount,
    isMobileViewport,
    hierarchyLevelToggle.canExpand,
    hierarchyLevelToggle.canCollapse,
    expandOneLevel,
    collapseOneLevel,
    rotationMemberships,
    rotationStatus,
  ]);
  const sizingContents = useMemo<GridSizingContents<HierarchyRow>>(() => ({
    rows: sizingRows,
    ready: !loading && !plantingPlanHierarchyLoading && rotationStatus !== 'loading',
    scope: `${gridLocale}:${activeSeasonId ?? ''}:${isMobileViewport}:${showPersistentContextMenuButton}:${showInlinePlantCount}:${measurements.system}`,
    measurements: {
      name: {
        cell: row => measureHierarchyName(row, t, showInlinePlantCount, showPersistentContextMenuButton),
        headerExtra: isMobileViewport ? 0 : 72,
        defaultMax: 420,
      },
      length_m: { headerExtra: 24 },
      width_m: { headerExtra: 24 },
      notes: {
        cell: row => ({
          text: row.type === 'plantingPlan' ? '' : row.notes?.trim()
            ? formatNotesCellExcerpt(getPlainExcerpt(row.notes, 120)) : t('common:notes.empty'),
          extra: row.type === 'plantingPlan' ? 0 : 32,
        }),
      },
    },
  }), [sizingRows, loading, plantingPlanHierarchyLoading, rotationStatus, gridLocale, activeSeasonId,
    showInlinePlantCount, showPersistentContextMenuButton, isMobileViewport, measurements.system, t]);
  const columnSizing = useGridColumnSizing(columns, "fieldsBedsHierarchy", userId, projectId, sizingContents);
  useGridColumnAutoFit(gridApiRef, columnSizing.autoFit);

  // A rejected value keeps the row in edit mode: mark the cell, name the
  // reason and bring the focus back to it.
  const reportInvalidCell = useCallback((
    rowId: GridRowId,
    field: string,
    message: string,
    draftRow: HierarchyRow,
  ): void => {
    setRowSaveErrorFields(rowId, { [field]: message });
    setError(message);
    rejectedSaveRowRef.current = { rowKey: String(rowId), row: draftRow, field };
    pendingSameRowEditTargetRef.current = null;
    const isCellInputFocused = (): boolean => (
      document.activeElement instanceof HTMLInputElement
      && Boolean(gridApiRef.current?.getCellElement?.(rowId, field)?.contains(document.activeElement))
    );
    rememberFocusedField(field);
    // After the current event: a press outside the table only moves the focus
    // once its handlers have run.
    window.setTimeout(() => {
      if (isCellInputFocused() || isDialogInteractionTarget(document.activeElement)) return;
      setRowModesModel((previousModel) => ({
        ...previousModel,
        [rowId]: { mode: GridRowModes.Edit, fieldToFocus: field },
      }));
      focusKeyboardNavigableCell<HierarchyRow>({
        api: gridApiRef.current,
        cell: { id: rowId, field },
        focusEditInput: true,
      });
    }, 0);
  }, [gridApiRef, rememberFocusedField, setError, setRowSaveErrorFields]);

  // The grid never saves a row with an errored cell, so an invalid length or
  // width is looked for before every way out of it.
  const checkDraftDimensions = useCallback((rowId: GridRowId, preferredField?: string) => {
    const draftRow = getDraftRow(rowId);
    if (!draftRow) return null;
    const invalid = findInvalidDimension(draftRow, measurements.locale, preferredField);
    const reported = rejectedSaveRowRef.current;
    if (!invalid && reported?.rowKey === String(rowId) && reported.field && reported.field !== "name") {
      clearRowSaveErrorFields(rowId);
      setError("");
    }
    return invalid ? { ...invalid, draftRow } : null;
  }, [clearRowSaveErrorFields, getDraftRow, measurements.locale, setError]);

  const reportInvalidDimension = useCallback((rowId: GridRowId, preferredField?: string): boolean => {
    const invalid = checkDraftDimensions(rowId, preferredField);
    if (!invalid) return false;
    reportInvalidCell(rowId, invalid.field, t(invalid.error), invalid.draftRow);
    return true;
  }, [checkDraftDimensions, reportInvalidCell, t]);

  // Within the row the focus is held once per rejected value, so the other
  // cells stay reachable.
  const holdInvalidEditCell = useCallback((
    rowId: GridRowId,
    fromField: string | undefined,
    toField: string,
  ): boolean => {
    const invalid = checkDraftDimensions(rowId, fromField);
    if (!invalid || invalid.field === toField) return false;
    const reported = rejectedSaveRowRef.current;
    if (
      reported?.rowKey === String(rowId)
      && reported.field === invalid.field
      && reported.row[invalid.field] === invalid.draftRow[invalid.field]
    ) {
      return false;
    }
    reportInvalidCell(rowId, invalid.field, t(invalid.error), invalid.draftRow);
    return true;
  }, [checkDraftDimensions, reportInvalidCell, t]);

  const handleRejectedRowEdgeTab = useCallback((rowId: GridRowId, field: string): boolean => {
    const rejected = rejectedSaveRowRef.current;
    if (rejected && error && rejected.rowKey === String(rowId)) {
      const currentDraft = getDraftRow(rowId);
      if (currentDraft && areRowDraftValuesEqual(columns, currentDraft, rejected.row, gridApiRef)) {
        return focusFirstGridEditErrorAction(errorAlertRef.current);
      }
    }
    return reportInvalidDimension(rowId, field);
  }, [columns, error, getDraftRow, gridApiRef, reportInvalidDimension]);

  const handleInvalidRowSubmit = useCallback((rowId: GridRowId, field: string): boolean => {
    const draftRow = getDraftRow(rowId);
    if (!draftRow) return false;
    if ((draftRow.name ?? "").trim() === "") {
      reportInvalidCell(rowId, "name", t("validation.nameRequired"), draftRow);
      return true;
    }
    return reportInvalidDimension(rowId, field);
  }, [getDraftRow, reportInvalidCell, reportInvalidDimension, t]);

  // A real save attempt (MUI's stopRowEditMode -> processRowUpdate) never
  // actually reaches processRowUpdate for a row with an empty required
  // "name" cell: the name column's preProcessEditCellProps marks that cell
  // `error: true`, and MUI's own row-editing machinery silently refuses to
  // exit edit mode for a row with an errored cell - it never calls
  // processRowUpdate at all. So any code path that wants to end a row's edit
  // session (clicking outside the grid, clicking into a different row) has
  // to pre-check for this itself instead of just asking MUI to save: a
  // still-blank draft is discarded silently (nothing was entered, nothing to
  // confirm), a nameless-but-partially-filled draft asks the user via a
  // confirm dialog instead of silently discarding or straining the row in
  // edit mode, an invalid length or width is reported at its cell, and
  // anything else goes through MUI's real save (matching normal
  // click-away-to-save UX and avoiding silent data loss).
  const stopRowEditModeSafely = useCallback((rowId: GridRowId): boolean => {
    const draftRow = getDraftRow(rowId);
    if (draftRow && isCompletelyEmptyNewHierarchyRow(draftRow)) {
      discardRowEdit(rowId);
      return true;
    }
    if (draftRow && isPartiallyFilledNamelessNewHierarchyRow(draftRow)) {
      exitToViewPreservingDraft(rowId, draftRow);
      openUnsavedRowDialog(rowId);
      return true;
    }
    if (reportInvalidDimension(rowId)) {
      return false;
    }
    gridApiRef.current?.stopRowEditMode({ id: rowId });
    return true;
  }, [
    discardRowEdit, exitToViewPreservingDraft, getDraftRow, gridApiRef, openUnsavedRowDialog,
    reportInvalidDimension,
  ]);

  // Clicking outside the grid while a row is being edited doesn't go through MUI's
  // own cell-focus-out handling (that only fires when focus moves to another grid
  // cell), so the row is neither saved nor discarded by default without this.
  const handleClickOutsideGrid = useCallback((): void => {
    const editingRowId = Object.entries(rowModesModel).find(
      ([, mode]) => mode.mode === GridRowModes.Edit,
    )?.[0];
    if (editingRowId === undefined) return;
    const rowId = rowsById.get(editingRowId)?.id ?? editingRowId;
    stopRowEditModeSafely(rowId);
  }, [rowModesModel, rowsById, stopRowEditModeSafely]);

  useHierarchyKeyboard({
    contextMenuState,
    treeActiveRef,
    tableWrapperRef,
    rowsRef,
    selectedRowIdRef,
    expandedRowsRef,
    activateFirstRow: activateFirstRowForKeyboard,
    selectRow: selectRowForKeyboard,
    setTreeActive,
    toggleExpand,
    discardActiveRowEdit: handleClickOutsideGrid,
    openContextMenuForRow,
    onInsertShortcut: handleCreateBySelection,
    onDuplicateShortcut: handleDuplicateShortcut,
  });

  const {
    handleCellClick: handleHierarchyCellClick,
    handleCellKeyDown: handleHierarchyCellKeyDown,
    handleHeaderControlTab: handleHierarchyHeaderControlTab,
    cellEditing: hierarchyCellEditing,
  } = useHierarchyGridKeyboard({
    columns,
    deferCrossRowEditOnClick: isTouchLikePointer,
    discardRowEdit,
    gridApiRef,
    isCellFocusable: isHierarchyCellFocusable,
    isCellEditable,
    getLockedCellReason: (params) => {
      const reason = getHierarchyCellLockReason(params.row, params.field);
      return reason ? { reason } : null;
    },
    isHierarchyCellAction,
    isSavingNewRow,
    getViewportRowPageSize: getHierarchyViewportRowPageSize,
    runAfterRowVisible: runAfterRowVisibleOnPage,
    notesEditor,
    openContextMenuForRow,
    rememberFocusedField,
    rememberRowSnapshot,
    rowModesModel,
    rows: rows as HierarchyRow[],
    rowsById,
    selectRow,
    setRowModesModel,
    setTreeActive,
    spreadsheetMode: !isMobileViewport && !isTouchLikePointer,
    onRejectedRowEdgeTab: handleRejectedRowEdgeTab,
    onInvalidRowSubmit: handleInvalidRowSubmit,
    holdInvalidEditCell,
    reportInvalidEditRow: reportInvalidDimension,
    stopEditingRow: stopRowEditModeSafely,
    tableWrapperRef,
    toggleExpand,
  });

  // A double click elsewhere would open a second row for editing while an
  // invalid value keeps the first one open.
  const handleHierarchyCellDoubleClick: typeof hierarchyCellEditing.handleCellDoubleClick = (params, event) => {
    const isOtherRowInvalid = Object.entries(rowModesModel).some(([id, mode]) => {
      if (mode.mode !== GridRowModes.Edit || id === String(params.id)) return false;
      const draftRow = getDraftRow(rowsById.get(id)?.id ?? id);
      return draftRow !== null && findInvalidDimension(draftRow, measurements.locale) !== null;
    });
    if (isOtherRowInvalid) {
      (event as React.MouseEvent & { defaultMuiPrevented?: boolean }).defaultMuiPrevented = true;
      return;
    }
    hierarchyCellEditing.handleCellDoubleClick(params, event);
  };

  const getHierarchyCellClassName = useCallback((params: GridCellParams<HierarchyRow>): string => {
    const classes = [hierarchyCellEditing.getEditableCellClassName(params)];
    if (activeSaveErrorFields[String(params.id)]?.[params.field]) {
      classes.push(SAVE_ERROR_CELL_CLASS);
    }
    return classes.filter(Boolean).join(" ");
  }, [activeSaveErrorFields, hierarchyCellEditing]);

  const gridEditErrorContextValue = useMemo(
    () => ({
      alertId: error ? errorAlertId : undefined,
      fieldErrorsByRow: activeSaveErrorFields,
    }),
    [activeSaveErrorFields, error, errorAlertId],
  );

  const rowHeightForType = useCallback((row: HierarchyRow) => {
    if (row.type === "location") {
      return LOCATION_ROW_HEIGHT;
    }
    if (row.type === "field") {
      return FIELD_ROW_HEIGHT;
    }
    return BED_ROW_HEIGHT;
  }, []);

  const getRowHeight = useCallback((params: GridRowHeightParams) => (
    rowHeightForType(params.model as HierarchyRow)
  ), [rowHeightForType]);

  // Per-row heights for every currently visible row (all pages, not just the
  // one internally loaded via useHierarchyRowWindow) — feeds the exact
  // cumulative offsets useHierarchyStableScrollbar needs to keep the
  // scrollbar's thumb stable across page transitions.
  const rowHeights = useMemo(
    () => rows.map((row) => rowHeightForType(row as HierarchyRow)),
    [rows, rowHeightForType],
  );

  // Exact height the grid would need to show every current row without its
  // own scrollbar. Combined with availableTableHeight (measured below) via
  // Math.min, this lets the table size snugly to its content for small
  // hierarchies while filling the available viewport height (and internally
  // scrolling/virtualizing) for large ones — instead of always reserving a
  // fixed max height regardless of how much screen space is actually there.
  const tableContentHeight = useMemo(
    () => HEADER_ROW_HEIGHT + rowHeights.reduce((sum, height) => sum + height, 0),
    [rowHeights],
  );

  // Height needed for the *tallest* internal page (see useHierarchyRowWindow),
  // not for the page currently loaded. Capping it with availableTableHeight
  // still lets a small hierarchy size snugly to its content, while a large one
  // keeps one height for every page: sizing to the current page collapsed the
  // whole table the moment the user scrolled onto a short last page. Row
  // heights differ per type (Standort/Parzelle/Beet), so the pages are summed
  // rather than derived from the page size.
  const maxPageContentHeight = useMemo(() => {
    const { pageSize } = hierarchyRowWindow;
    let tallestPageRowHeight = 0;
    for (let startIndex = 0; startIndex < rowHeights.length; startIndex += pageSize) {
      const endIndex = Math.min(startIndex + pageSize, rowHeights.length);
      let pageRowHeight = 0;
      for (let i = startIndex; i < endIndex; i += 1) {
        pageRowHeight += rowHeights[i];
      }
      tallestPageRowHeight = Math.max(tallestPageRowHeight, pageRowHeight);
    }
    return HEADER_ROW_HEIGHT + tallestPageRowHeight;
  }, [rowHeights, hierarchyRowWindow]);

  const stableScrollbar = useHierarchyStableScrollbar(
    rowHeights,
    hierarchyRowWindow,
    HIERARCHY_VIRTUAL_SCROLLER_SELECTOR,
    tableWrapperRef,
    stableScrollbarTrackRef,
    stableScrollbarThumbRef,
    HEADER_ROW_HEIGHT,
  );
  const { page: currentPage, pageSize } = hierarchyRowWindow;
  const paginationModel = useMemo(() => ({ page: currentPage, pageSize }), [currentPage, pageSize]);
  const { defaultsPending, widthReset } = columnSizing;
  const gridSlotProps = useMemo(() => ({
    root: { 'aria-busy': defaultsPending },
    columnsManagement: { disableResetButton: true, widthReset },
    ...(columnsAnchorEl
      ? { panel: { target: columnsAnchorEl, placement: "bottom-start" as const } }
      : {}),
  }), [columnsAnchorEl, defaultsPending, widthReset]);
  const { selectedRowIds } = areaSelection;
  const getRowClassName = useCallback((params: GridRowParams<HierarchyRow>) => [
    `ofp-hierarchy-row-${params.row.type}`,
    params.id === highlightedRowId ? "ofp-hierarchy-row-highlighted" : "",
    selectedRowIds.has(params.id) ? "ofp-hierarchy-row-area-selected" : "",
  ].filter(Boolean).join(" "), [highlightedRowId, selectedRowIds]);

  const shouldShowMissingDimensionsHint = useMemo(() => {
    const hasBeds = beds.length > 0;
    const allBedsMissingLengthAndWidth = beds.every((bed) => {
      const length = parseDimensionValue(bed.length_m);
      const width = parseDimensionValue(bed.width_m);
      const hasLength = Number.isFinite(length ?? NaN);
      const hasWidth = Number.isFinite(width ?? NaN);

      return !hasLength && !hasWidth;
    });

    return hasBeds && allBedsMissingLengthAndWidth;
  }, [beds]);

  // How much vertical space is available below the table's own top edge,
  // measured against the real viewport (not a fixed svh/px guess) so the
  // table reaches close to the bottom of the visible app area regardless of
  // how much the title/alerts/hints/toggle above it currently take up.
  // Skipped on mobile, where the table keeps using autoHeight and the page
  // itself scrolls (see the DataGrid props below).
  //
  // Re-measures via a ResizeObserver on the whole page content area (see
  // pageContentRef below) rather than a hand-picked list of "things that
  // might shift the table down" — that list is easy to miss a case for
  // (e.g. an alert/hint whose height changes after an async data load), and
  // missing one leaves availableTableHeight stale, under-sizing the table
  // and making its last rows unreachable by scroll.
  const availableTableHeight = useAvailableTableHeight({
    enabled: !isMobileViewport,
    tableWrapperRef,
    pageContentRef,
  });
  const gridStyles = useMemo(() => ({
    ...HIERARCHY_DATA_GRID_SX,
    ...resizableGridHeaderSx,
    ...gridRowSaveStatusSx,
    ...(isMobileViewport ? {} : {
      height: getHierarchyGridHeight(maxPageContentHeight, tableContentHeight, availableTableHeight),
    }),
  }), [availableTableHeight, isMobileViewport, maxPageContentHeight, tableContentHeight]);

  const hasUnsavedInvalidNewRows = useMemo(() => (
    beds.some((bed) => isPartiallyFilledNamelessNewHierarchyRow({
      id: bed.id ?? "",
      type: "bed",
      level: 0,
      isNew: typeof bed.id === "number" && bed.id < 0,
      name: bed.name,
      field: bed.field,
      bedId: bed.id,
      area_sqm: bed.area_sqm,
      length_m: bed.length_m,
      width_m: bed.width_m,
      notes: bed.notes,
    }))
    // A partially filled new field can now also sit in View mode with its
    // draft persisted (exitToViewPreservingDraft, ahead of the unsaved-row
    // dialog) instead of staying in Edit, so it needs the same navigation
    // warning as an unsaved bed draft - otherwise navigating away before
    // answering the dialog silently drops it.
    || fields.some((field) => isPartiallyFilledNamelessNewHierarchyRow({
      id: field.id ?? "",
      type: "field",
      level: 0,
      isNew: typeof field.id === "number" && field.id < 0,
      name: field.name,
      fieldId: field.id,
      area_sqm: field.area_sqm,
      length_m: field.length_m,
      width_m: field.width_m,
      notes: field.notes,
    }))
  ), [beds, fields]);

  const isAnyRowInEditMode = useMemo(
    () => Object.values(rowModesModel).some((mode) => mode.mode === GridRowModes.Edit),
    [rowModesModel],
  );

  useNavigationBlocker(
    hasUnsavedInvalidNewRows || isAnyRowInEditMode,
    hasUnsavedInvalidNewRows
      ? t("messages.unsavedInvalidRowsNavigationWarning")
      : t("messages.unsavedRowEditNavigationWarning"),
  );

  useEffect(() => {
    if (!hasUnsavedInvalidNewRows) {
      setDraftValidationWarning("");
    }
  }, [hasUnsavedInvalidNewRows]);

  const contextMenuActions = contextMenuState
    ? getHierarchyRowActions(contextMenuState.row)
    : [];
  const formatHierarchyValue = useCallback((value: unknown, kind: "length" | "area"): string => {
    if (value === null || value === undefined || value === "") {
      return "—";
    }
    const metricValue = measurements.system === "metric" ? undefined : parseNumericValue(value, measurements.locale);
    return String(metricValue === undefined ? value : measurements.toDisplay(metricValue, kind));
  }, [measurements]);

  const getHierarchyAreaValue = useCallback((row: HierarchyRow): string => {
    if (row.type === "location") {
      return "—";
    }
    return formatHierarchyValue(calculateAreaValue(row, measurements.system), "area");
  }, [formatHierarchyValue, measurements.system]);

  const getHierarchyRowClipboardValues = useCallback((row: HierarchyRow): string[] => row.type === 'plantingPlan'
    ? [row.name ?? '', '', '', '', ''] : [
    row.name ?? "",
    row.type === "location" ? "—" : formatHierarchyValue(row.length_m, "length"),
    row.type === "location" ? "—" : formatHierarchyValue(row.width_m, "length"),
    getHierarchyAreaValue(row),
    getPlainExcerpt(row.notes ?? "", 120),
  ], [formatHierarchyValue, getHierarchyAreaValue]);

  const getHierarchyTableClipboardRows = useCallback((): string[][] => [
    [
      t("hierarchy:columns.name"),
      t("columns.length", { unit: measurements.unit("length") }),
      t("columns.width", { unit: measurements.unit("length") }),
      t("hierarchy:columns.area", { unit: measurements.unit("area") }),
      t("common:fields.notes"),
    ],
    ...rows.map(getHierarchyRowClipboardValues),
  ], [getHierarchyRowClipboardValues, measurements, rows, t]);

  return (
    <GridTooltipScope editing={Object.values(rowModesModel).some(mode => mode.mode === GridRowModes.Edit)}>
    <Box sx={showTitle ? PAGE_CONTAINER_SX.standardCenteredPage : undefined}>
      <Box ref={pageContentRef} sx={{ width: "100%", minWidth: 0 }}>
        {showTitle && <h1>{t("title")}</h1>}

        {error && (
          <GridEditErrorAlert
            id={errorAlertId}
            alertRef={errorAlertRef}
            message={error}
            onDiscard={isAnyRowInEditMode ? discardActiveRowEdit : undefined}
          />
        )}

        {draftValidationWarning && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            {draftValidationWarning}
          </Alert>
        )}

        {showContextMenuHint && (
          <ContextMenuHint
            variant="desktop"
            message={t("common:messages.contextMenuTableHint")}
            onClose={closeContextMenuHint}
            prominent
            sx={{ mb: 1.5, maxWidth: 560 }}
          />
        )}

        {showTouchContextMenuHint && (
          <ContextMenuHint
            variant="touch"
            message={t("common:messages.contextMenuTableHintTouch")}
            onClose={closeTouchContextMenuHint}
            prominent
            sx={{ mb: 1.5, maxWidth: 560 }}
          />
        )}

        {shouldShowMissingDimensionsHint && (
          <EmptyStateCard
            title={t('messages.missingDimensionsHint')}
            description={t('messages.missingDimensionsHintOptional')}
            containerSx={{ mx: 0 }}
          />
        )}

        {shouldShowHierarchyTable ? (
          <GrowingAreaSearchToolbar
            search={growingAreaSearch}
            locations={locations}
            fields={fields}
            searchInputRef={searchInputRef}
            filterButtonRef={filterButtonRef}
            isFilterPanelOpen={isFilterPanelOpen}
            onFilterPanelOpenChange={setIsFilterPanelOpen}
            columnsPanelOpen={isColumnsPanelOpen}
            onColumnsPanelOpenChange={setIsColumnsPanelOpen}
            columnsButtonRef={setColumnsAnchorEl}
            viewControls={<>{manageRotationGroups && <ParcelRotationManageButton onClick={manageRotationGroups} />}
              {onOpenImport ? (
                <AppTooltip title={t('hierarchy:import.action')}>
                  <IconButton
                    aria-label={t('hierarchy:import.action')}
                    aria-haspopup="dialog"
                    onClick={onOpenImport}
                    sx={{ width: 44, height: 44, flexShrink: 0 }}
                  >
                    <FileUploadOutlinedIcon />
                  </IconButton>
                </AppTooltip>
              ) : null}
              <GrowingAreaExportAction projectId={projectId} sort={hierarchySortConfig} search={growingAreaSearch} /></>}
          />
        ) : null}

        {shouldShowHierarchyTable && isSearchActive && rows.length === 0 ? (
          <GrowingAreaSearchEmptyState search={growingAreaSearch} />
        ) : null}

        {shouldShowHierarchyTable ? (
          <Box
            ref={tableWrapperRef}
            sx={{
              position: "relative",
              width: "100%",
              maxWidth: "100%",
              // Kept mounted (grid state, focus helpers) while nothing matches.
              display: isSearchActive && rows.length === 0 ? "none" : undefined,
              '& [role="row"][data-id]': {
                WebkitTouchCallout: "none",
              },
            }}
            onClick={() => setTreeActive(true)}
            onKeyDown={handleHierarchyHeaderControlTab}
            onPointerDownCapture={(event) => {
              areaSelection.handlePointerDown(event);
              rememberSameRowPointerEditTarget(event);
            }}
            onTouchStartCapture={rememberSameRowTouchEditTarget}
            onContextMenuCapture={handleGridContextMenu}
            onMouseDownCapture={(event) => {
              if (areaSelection.handleMouseDown(event)) handleClickOutsideGrid();
              else handleReadOnlyHierarchyCellMouseDown(event);
            }}
            onClickCapture={areaSelection.handleClick}
            onDoubleClickCapture={areaSelection.handleDoubleClick}
            onTouchStart={handleGridTouchStart}
            onTouchMove={handleGridTouchMove}
            onTouchEnd={handleGridTouchEnd}
            onTouchCancel={handleGridTouchMove}
          >
            <GridEditErrorContext.Provider value={gridEditErrorContextValue}>
            <GridRowSaveStatusContext.Provider value={saveStatus}>
            <GridColumnAutoFitContext.Provider value={columnSizing.autoFit}>
            <DataGrid
              rows={rows}
              columns={columnSizing.columns}
              onColumnWidthChange={columnSizing.onColumnWidthChange}
              slots={hierarchyGridSlots}
              columnVisibilityModel={columnVisibilityModel}
              onColumnVisibilityModelChange={setColumnVisibilityModel}
              slotProps={gridSlotProps}
              columnHeaderHeight={HEADER_ROW_HEIGHT}
              getRowHeight={getRowHeight}
              // Without this, MUI falls back to the density-default row
              // height as its estimate for any row it hasn't rendered yet,
              // which is wrong for our taller location/field rows. At scale
              // (many such rows off-screen), that under-estimate makes the
              // grid's computed total scroll range too short, capping how
              // far down you can actually scroll before ever reaching it —
              // our row height is exact (not a guess), so reuse it here too.
              getEstimatedRowHeight={getRowHeight}
              getRowClassName={getRowClassName}
              rowModesModel={rowModesModel}
              onRowModesModelChange={setRowModesModel}
              onRowEditStop={handleHierarchyRowEditStop}
              processRowUpdate={handleHierarchyProcessRowUpdate}
              onProcessRowUpdateError={handleProcessRowUpdateError}
              loading={loading}
              editMode="row"
              autoHeight={isMobileViewport}
              hideFooter={true}
              // See useHierarchyRowWindow: the free DataGrid always paginates
              // and caps pageSize at 100, so very large hierarchies are paged
              // internally (no pager UI) instead of relying on a single
              // unbounded page. onPaginationModelChange is a no-op — our own
              // scroll-position logic is the only thing that changes pages.
              paginationModel={paginationModel}
              onPaginationModelChange={ignoreGridPaginationChange}
              sortingMode="server"
              sortModel={sortModel}
              onSortModelChange={handleHierarchySortModelChange}
              isCellEditable={isCellEditable}
              sx={gridStyles}
              disableRowSelectionOnClick
              onCellClick={handleHierarchyCellClick}
              onCellDoubleClick={handleHierarchyCellDoubleClick}
              getCellClassName={getHierarchyCellClassName}
              onCellKeyDown={handleHierarchyCellKeyDown}
              localeText={gridLocaleText}
              apiRef={gridApiRef}
            />
            </GridColumnAutoFitContext.Provider>
            </GridRowSaveStatusContext.Provider>
            </GridEditErrorContext.Provider>
            {selectedAreaCount > 0 && (
              <HierarchySelectionBar
                count={selectedAreaCount}
                height={HEADER_ROW_HEIGHT}
                onRemove={() => { void removeSelectedAreas(); }}
                onClear={areaSelection.clear}
              />
            )}
            {!isMobileViewport && (
              <StableScrollbarTrack
                trackRef={stableScrollbarTrackRef}
                thumbRef={stableScrollbarThumbRef}
                scrollbar={stableScrollbar}
                top={HEADER_ROW_HEIGHT}
                bottom={0}
              />
            )}
          </Box>
        ) : null}
      </Box>

      <EditHintPopper {...hierarchyCellEditing.editHint} />
      <LockedCellReasonPopper {...hierarchyCellEditing.lockedCellReason} />

      {/* Notes Editor Drawer */}
      <NotesDrawer
        open={notesEditor.isOpen}
        title={t("columns.notes")}
        value={notesEditor.draft}
        onChange={notesEditor.setDraft}
        onSave={notesEditor.handleSave}
        onClose={notesEditor.handleClose}
        hasUnsavedChanges={Boolean(
          notesEditor.currentRow &&
            notesEditor.field &&
            notesEditor.draft !== ((notesEditor.currentRow[notesEditor.field] as string) || ""),
        )}
        loading={notesEditor.isSaving}
        saveError={notesEditor.saveError}
      />
      <CustomContextMenu
        open={contextMenuState !== null}
        onClose={closeContextMenu}
        keyboardNavigation
        listRef={contextMenuListRef}
        mouseX={contextMenuState?.mouseX}
        mouseY={contextMenuState?.mouseY}
      >
        {renderGroupedContextMenuActions(contextMenuActions, (action) => (
          <ContextMenuActionItem
            key={action.id}
            label={action.label}
            icon={action.icon}
            color={action.color === "error" ? "error" : undefined}
            emphasized={action.emphasized}
            shortcutHint={action.shortcutHint}
            renderPlainWhenUnadorned
            onClick={() => {
              closeContextMenu();
              action.onClick();
            }}
          />
        ))}
        <TableCopyMenuItems
          rowValues={contextMenuState ? getHierarchyRowClipboardValues(contextMenuState.row) : null}
          tableRows={getHierarchyTableClipboardRows()}
          includeDivider={contextMenuActions.length > 0}
          onClose={closeContextMenu}
        />
      </CustomContextMenu>
      {bulkCreateField ? (
        // Mounted per opening so its defaults are derived from the field's
        // beds at that moment.
        <BulkBedCreateDialog
          key={bulkCreateField.id}
          open
          field={bulkCreateField}
          fieldBeds={bulkCreateFieldBeds}
          layoutBeds={beds}
          location={locations.find(location => location.id === bulkCreateField.location)}
          rotation={graphicalRotations?.[bulkCreateField.location]}
          bedDefaults={bedDefaults}
          onClose={() => setBulkCreateFieldId(null)}
          onCreate={handleBulkCreateBeds}
        />
      ) : null}
      {duplicateFieldDialog}
      <ConfirmationDialog
        open={unsavedRowDialogId !== null}
        title={t("dialogs.unsavedRow.title")}
        message={t("dialogs.unsavedRow.message")}
        cancelLabel={t("dialogs.unsavedRow.continueEditing")}
        confirmLabel={t("dialogs.unsavedRow.discard")}
        onCancel={handleContinueEditingUnsavedRow}
        onConfirm={handleDiscardUnsavedRow}
        cancelButtonProps={{ variant: "contained" }}
        confirmButtonProps={{ color: "error" }}
        disableBackdropClose
      />
    </Box>
    </GridTooltipScope>
  );
}

export default FieldsBedsHierarchy;
