import { GrowingAreaExportAction } from '../components/hierarchy/GrowingAreaExportAction';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import FileUploadOutlinedIcon from '@mui/icons-material/FileUploadOutlined';
/**
 * Mobile (< sm) counterpart to `FieldsBedsHierarchy.tsx`: the touch-friendly
 * indented list + bottom sheet described in
 * `docs/datagrid-architecture.md` ("Mobile layout (< sm)"). The DataGrid in
 * `FieldsBedsHierarchy.tsx` is never mounted at this breakpoint - this
 * component reuses its data hooks and delete/undo machinery but renders a
 * flat list (`HierarchyMobileList`) and a bottom sheet (`HierarchyEditSheet`)
 * instead.
 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { Box, CircularProgress, ListItemIcon, Menu, MenuItem } from "@mui/material";
import { useMeasurements } from "../hooks/useMeasurements";
import { useTranslation } from "../i18n";
import { ParcelRotationContext } from "../components/hierarchy/rotation/parcelRotationContext";
import AutorenewIcon from '@mui/icons-material/Autorenew';
import { GrowingAreaWorkspaceMenu } from '../components/hierarchy/GrowingAreaWorkspaceMenu';
import { useHierarchyData, type HierarchyDataState } from "../components/hierarchy/hooks/useHierarchyData";
import { useExpandedState } from "../components/hierarchy/hooks/useExpandedState";
import { usePersistentSortModel } from "../hooks/usePersistentSortModel";
import { projectViewStateKey } from "../utils/viewStateStorage";
import { useMobileHierarchyRows, type MobileHierarchyRow } from "../components/hierarchy/hooks/useMobileHierarchyRows";
import {
  useMobileHierarchyRowOperations,
  type MobileCreateSheetRequest,
} from "../components/hierarchy/hooks/useMobileHierarchyRowOperations";
import { HierarchyMobileList } from "../components/hierarchy/mobile/HierarchyMobileList";
import {
  HierarchyEditSheet,
  type HierarchyEditSheetAncestor,
  type HierarchyEditSheetCreateContext,
} from "../components/hierarchy/mobile/HierarchyEditSheet";
import { compareHierarchyNames, type HierarchySortConfig } from "../components/hierarchy/utils/hierarchyUtils";
import type { HierarchyRow } from "../components/hierarchy/utils/types";
import { useFieldDuplication } from "../components/hierarchy/hooks/useFieldDuplication";
import type { Bed, BulkBedCreatePayload } from "../api/api";
import { BulkBedCreateDialog } from "../components/hierarchy/BulkBedCreateDialog";
import type { BedDimensions } from "../components/hierarchy/utils/bedDimensions";
import { useGrowingAreaSearch } from "../components/hierarchy/hooks/useGrowingAreaSearch";
import {
  GrowingAreaSearchEmptyState,
  GrowingAreaSearchToolbar,
} from "../components/hierarchy/search/GrowingAreaSearchToolbar";
import type { GraphicalRotation } from "./graphicalLayoutUtils";
import { plantingPlanRowActions, type IndividualCreationTarget } from '../planting-plans/individualPlantActions';
import { EMPTY_PLANTING_PLAN_HIERARCHY, type indexPlantingPlanHierarchy } from '../components/hierarchy/utils/plantingPlanHierarchyRows';
import type { GrowingAreaListPosition } from '../components/hierarchy/details/growingAreaWorkspaceNavigation';

interface FieldsBedsHierarchyMobileProps {
  showTitle?: boolean;
  createFieldRequest?: number;
  onCreateFieldRequestHandled?: () => void;
  hierarchyData?: HierarchyDataState;
  /** Scopes the session-kept search and filters; null keeps them in memory only. */
  projectId?: number | null;
  bedDefaults?: BedDimensions;
  graphicalRotations?: Readonly<Record<number, GraphicalRotation>>;
  onAddIndividualPlants?: (target: IndividualCreationTarget) => void;
  plantingPlanHierarchy?: ReturnType<typeof indexPlantingPlanHierarchy>;
  plantingPlanHierarchyLoading?: boolean;
  viewSwitch?: ReactNode;
  onOpenDetails?: (path: string, position: GrowingAreaListPosition) => void;
  restoredPosition?: GrowingAreaListPosition;
  listPositionRef?: React.RefObject<(() => GrowingAreaListPosition) | null>;
  onOpenImport?: () => void;
}

type SheetState =
  | { mode: "edit"; row: MobileHierarchyRow }
  | { mode: "create"; nodeType: "field" | "bed"; parentId: number; locationId?: number }
  | null;

function FieldsBedsHierarchyMobile({
  createFieldRequest = 0,
  onCreateFieldRequestHandled,
  hierarchyData,
  projectId = null,
  bedDefaults,
  graphicalRotations,
  onAddIndividualPlants,
  plantingPlanHierarchy = EMPTY_PLANTING_PLAN_HIERARCHY,
  plantingPlanHierarchyLoading = false,
  viewSwitch,
  onOpenDetails,
  restoredPosition,
  listPositionRef,
  onOpenImport,
}: FieldsBedsHierarchyMobileProps) {
  const { manage: manageRotationGroups } = useContext(ParcelRotationContext);
  const { t } = useTranslation(["hierarchy", "common"]);
  const measurements = useMeasurements();
  const navigate = useNavigate();
  const location = useLocation();
  const handledCreateFieldRequestRef = useRef(0);
  // While a sheet opened from the createFieldRequest deep link is open, the
  // field it may create hasn't been saved yet, so `fields` doesn't contain it
  // and `shouldRenderHierarchy` in FieldsBedsPage.tsx would otherwise go back
  // to false the instant createFieldRequest resets to 0 - unmounting this
  // whole component (and its open sheet) back to the "no fields yet" empty
  // state. Deferring the reset to onCreateFieldRequestHandled until the sheet
  // actually closes (cancelled or saved) keeps createFieldRequest > 0, and
  // therefore this component mounted, for as long as the sheet is open.
  const createFieldRequestSheetOpenRef = useRef(false);
  const [selectedRowId, setSelectedRowId] = useState<string | number | null>(restoredPosition?.rowId ?? null);
  useEffect(() => {
    if (!listPositionRef) return;
    listPositionRef.current = () => {
      return { layout: 'mobile', rowId: selectedRowId, top: window.scrollY };
    };
    return () => { listPositionRef.current = null; };
  }, [listPositionRef, selectedRowId]);
  const restoreListPosition = useRef(restoredPosition?.layout === 'mobile' ? restoredPosition : null);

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
  } = hierarchyData ?? internalHierarchyData;
  useEffect(() => {
    const saved = restoreListPosition.current;
    if (loading || plantingPlanHierarchyLoading || !saved) return;
    const frame = requestAnimationFrame(() => {
      restoreListPosition.current = null;
      window.scrollTo({ top: saved.top, behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [plantingPlanHierarchyLoading, loading]);

  const {
    expandedRows,
    toggleExpand,
    ensureExpanded,
    clearTransientExpanded,
  } = useExpandedState(projectViewStateKey("fieldsBedsHierarchy", projectId));
  const { sortModel } = usePersistentSortModel({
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
    return { field: firstSort.field, direction: firstSort.sort };
  }, [sortModel]);

  const growingAreaSearch = useGrowingAreaSearch(projectId, { locations, fields, beds, plantingPlanRows: plantingPlanHierarchy.rows });
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
  const { isActive: isSearchActive, visibleRowKeys, ancestorRowKeys } = growingAreaSearch;
  useEffect(() => {
    if (!isSearchActive) {
      clearTransientExpanded();
      return;
    }
    ancestorRowKeys.forEach((key) => ensureExpanded(key, { transient: true }));
    // Only when the matches change; a parent collapsed afterwards stays collapsed.
  }, [ancestorRowKeys, clearTransientExpanded, ensureExpanded, isSearchActive]);
  const allRows = useMobileHierarchyRows(locations, fields, beds, hierarchySortConfig, expandedRows, plantingPlanHierarchy);
  const rows = useMemo(
    () => (isSearchActive
      ? allRows.filter((row) => row.isNew === true || visibleRowKeys.has(row.id))
      : allRows),
    [allRows, isSearchActive, visibleRowKeys],
  );

  const getFieldBedsByName = useCallback(
    (fieldId: number): Bed[] => beds
      .filter((bed) => bed.field === fieldId)
      .sort((left, right) => compareHierarchyNames(left.name ?? "", right.name ?? "")),
    [beds],
  );
  const { openDuplicateField, dialog: duplicateFieldDialog } = useFieldDuplication({
    fields,
    setFields,
    setBeds,
    getFieldBeds: getFieldBedsByName,
    ensureExpanded,
    t,
  });

  const [bulkCreateFieldId, setBulkCreateFieldId] = useState<number | null>(null);

  const openAreaDetails = useCallback((path: string, rowId: string | number) => {
    if (onOpenDetails) onOpenDetails(path, { layout: 'mobile', rowId, top: window.scrollY });
    else void navigate(path);
  }, [navigate, onOpenDetails]);
  const {
    saveBed,
    bulkCreateBeds,
    getHierarchyRowActions,
  } = useMobileHierarchyRowOperations({
    fields,
    beds,
    fetchData,
    setLocations,
    setFields,
    setBeds,
    setSelectedRowId,
    setError,
    onBulkCreateBeds: setBulkCreateFieldId,
    onDuplicateField: openDuplicateField,
    onAddIndividualPlants,
    onOpenDetails: openAreaDetails,
    t,
  });

  const bulkCreateField = useMemo(
    () => fields.find((field) => field.id === bulkCreateFieldId) ?? null,
    [bulkCreateFieldId, fields],
  );
  const handleBulkCreateBeds = useCallback(
    async (payload: BulkBedCreatePayload): Promise<void> => {
      await bulkCreateBeds(payload);
      ensureExpanded(`field-${payload.field}`);
      setBulkCreateFieldId(null);
    },
    [bulkCreateBeds, ensureExpanded],
  );

  const [sheetState, setSheetState] = useState<SheetState>(null);

  const openCreateSheet = useCallback(({ nodeType, parentId }: MobileCreateSheetRequest): void => {
    setSheetState({ mode: "create", nodeType, parentId });
  }, []);

  const [plantingPlanMenu, setPlantingPlanMenu] = useState<{ row: MobileHierarchyRow; anchor: HTMLButtonElement } | null>(null);
  const onOpenRow = useCallback((row: MobileHierarchyRow, anchor: HTMLButtonElement): void => {
    if (row.type === 'plantingPlan') {
      setPlantingPlanMenu({ row, anchor });
      return;
    }
    setSelectedRowId(row.id);
    setSheetState({ mode: "edit", row });
  }, []);

  // Deep link: the "Parzelle hinzufügen" command / topbar action increments
  // createFieldRequest the same way it drives desktop's inline grid draft row.
  useEffect(() => {
    if (
      createFieldRequest <= 0 ||
      loading ||
      createFieldRequest <= handledCreateFieldRequestRef.current
    ) {
      return;
    }
    const firstLocation = locations.find((locationItem) => locationItem.id !== undefined);
    if (firstLocation?.id === undefined) {
      return;
    }
    handledCreateFieldRequestRef.current = createFieldRequest;
    createFieldRequestSheetOpenRef.current = true;
    openCreateSheet({ nodeType: "field", parentId: firstLocation.id });
  }, [createFieldRequest, loading, locations, openCreateSheet]);

  // ?createBed=true deep link (mirrors the equivalent effect in
  // FieldsBedsHierarchy.tsx): opens the create sheet for a bed on the first
  // field instead of entering DataGrid edit mode.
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
      openCreateSheet({ nodeType: "bed", parentId: firstField.id });
    }
    searchParams.delete("createBed");
    const nextSearch = searchParams.toString();
    navigate(
      { pathname: location.pathname, search: nextSearch ? `?${nextSearch}` : "" },
      { replace: true },
    );
  }, [fields, loading, location.pathname, location.search, navigate, openCreateSheet]);

  const ancestors = useMemo<HierarchyEditSheetAncestor[]>(() => {
    if (sheetState?.mode === "edit") {
      const row = sheetState.row;
      const chain: HierarchyEditSheetAncestor[] = [];
      if (row.type === "bed" || row.type === "field") {
        const locationItem = locations.find((item) => item.id === row.locationId);
        if (locationItem?.id !== undefined && locationItem.name) {
          chain.push({ id: `location-${locationItem.id}`, name: locationItem.name });
        }
      }
      if (row.type === "bed") {
        const field = fields.find((item) => item.id === row.fieldId);
        if (field?.id !== undefined) {
          chain.push({ id: `field-${field.id}`, name: field.name });
        }
      }
      return chain;
    }
    if (sheetState?.mode === "create") {
      const chain: HierarchyEditSheetAncestor[] = [];
      if (sheetState.nodeType === "field") {
        const locationItem = locations.find((item) => item.id === sheetState.parentId);
        if (locationItem?.id !== undefined && locationItem.name) {
          chain.push({ id: `location-${locationItem.id}`, name: locationItem.name });
        }
      } else {
        const field = fields.find((item) => item.id === sheetState.parentId);
        if (field) {
          const locationItem = locations.find((item) => item.id === field.location);
          if (locationItem?.id !== undefined && locationItem.name) {
            chain.push({ id: `location-${locationItem.id}`, name: locationItem.name });
          }
          chain.push({ id: `field-${field.id}`, name: field.name });
        }
      }
      return chain;
    }
    return [];
  }, [sheetState, locations, fields]);

  const createContext: HierarchyEditSheetCreateContext | undefined =
    sheetState?.mode === "create"
      ? {
          nodeType: sheetState.nodeType,
          parentId: sheetState.parentId,
          bedDefaults: sheetState.nodeType === "bed" ? bedDefaults : undefined,
          locationId:
            sheetState.nodeType === "bed"
              ? fields.find((field) => field.id === sheetState.parentId)?.location
              : sheetState.parentId,
        }
      : undefined;

  const handleSheetClose = useCallback((): void => {
    setSheetState(null);
    setSelectedRowId(null);
    if (createFieldRequestSheetOpenRef.current) {
      createFieldRequestSheetOpenRef.current = false;
      onCreateFieldRequestHandled?.();
    }
  }, [onCreateFieldRequestHandled]);

  // Deleting the row being edited must also close its sheet, otherwise the
  // sheet stays open on a row that no longer exists and "Speichern" would
  // update a deleted record.
  const rowActions = useMemo(() => {
    if (sheetState?.mode !== "edit") {
      return [];
    }
    // Actions that take over the view (a dialog, a delete, a created row)
    // set closeSheetBeforeRun: the sheet closes them itself, and asks for the
    // usual discard confirmation first when the form has unsaved edits.
    return getHierarchyRowActions(sheetState.row, openCreateSheet).map((action) =>
      action.group === "destructive" || action.id === "duplicate-bed" || action.id === "duplicate-field"
        || action.id === "bulk-create-beds" || action.id === 'add-individual-plants'
        ? { ...action, closeSheetBeforeRun: true }
        : action,
    );
  }, [sheetState, getHierarchyRowActions, openCreateSheet]);

  const handleSaved = useCallback((savedRow: HierarchyRow): void => {
    setError("");
    if (sheetState?.mode !== "create") {
      return;
    }
    if (savedRow.type === "field" && savedRow.locationId !== undefined) {
      ensureExpanded(`location-${savedRow.locationId}`);
    } else if (savedRow.type === "bed") {
      if (savedRow.locationId !== undefined) {
        ensureExpanded(`location-${savedRow.locationId}`);
      }
      const parentFieldId = savedRow.fieldId ?? savedRow.field;
      if (parentFieldId !== undefined) {
        ensureExpanded(`field-${parentFieldId}`);
      }
    }
  }, [ensureExpanded, setError, sheetState?.mode]);

  return (
    <Box>
      {error ? (
        <Box sx={{ color: "error.main", mb: 2 }}>{error}</Box>
      ) : null}

      <GrowingAreaSearchToolbar
        search={growingAreaSearch}
        locations={locations}
        fields={fields}
        filterButtonRef={filterButtonRef}
        isFilterPanelOpen={isFilterPanelOpen}
        onFilterPanelOpenChange={setIsFilterPanelOpen}
        compact
        leadingControls={viewSwitch}
        viewControls={<GrowingAreaExportAction projectId={projectId} sort={hierarchySortConfig} search={growingAreaSearch}
          renderTrigger={open => <GrowingAreaWorkspaceMenu>{select => [
            manageRotationGroups && <MenuItem key="rotation" aria-haspopup="dialog" onClick={() => select(manageRotationGroups)} sx={{ minHeight: 44 }}>
              <ListItemIcon><AutorenewIcon fontSize="small" /></ListItemIcon>{t('hierarchy:parcelRotation.manage')}
            </MenuItem>,
            onOpenImport && <MenuItem key="import" aria-haspopup="dialog" onClick={() => select(onOpenImport)} sx={{ minHeight: 44 }}>
              <ListItemIcon><FileUploadOutlinedIcon fontSize="small" /></ListItemIcon>{t('hierarchy:import.action')}
            </MenuItem>,
            <MenuItem key="export" aria-haspopup="dialog" onClick={() => select(open)} sx={{ minHeight: 44 }}>
              <ListItemIcon><FileDownloadOutlinedIcon fontSize="small" /></ListItemIcon>{t('common:tableExport.action')}
            </MenuItem>
          ]}</GrowingAreaWorkspaceMenu>} />}
      />
      {!loading && isSearchActive && rows.length === 0 ? (
        <GrowingAreaSearchEmptyState search={growingAreaSearch} />
      ) : null}

      {loading ? (
        <Box sx={{ display: "flex", justifyContent: "center", py: 4 }}>
          <CircularProgress />
        </Box>
      ) : (
        <HierarchyMobileList
          rows={rows}
          expandedRows={expandedRows}
          onToggleExpand={toggleExpand}
          onOpenRow={onOpenRow}
          openRowId={selectedRowId}
        />
      )}
      <Menu open={plantingPlanMenu !== null} anchorEl={plantingPlanMenu?.anchor} onClose={() => setPlantingPlanMenu(null)}
        slotProps={{ list: { 'aria-label': plantingPlanMenu?.row.name } }}>
        {plantingPlanMenu && plantingPlanRowActions(plantingPlanMenu.row, t, navigate, Boolean(onAddIndividualPlants)).map(action => (
          <MenuItem key={action.id} onClick={() => { setPlantingPlanMenu(null); action.onClick(); }} sx={{ minHeight: 44 }}>
            <ListItemIcon>{action.icon}</ListItemIcon>{action.label}
          </MenuItem>
        ))}
      </Menu>

      <HierarchyEditSheet
        open={sheetState !== null}
        onClose={handleSheetClose}
        mode={sheetState?.mode ?? "edit"}
        row={sheetState?.mode === "edit" ? sheetState.row : null}
        createContext={createContext}
        ancestors={ancestors}
        rowActions={rowActions}
        onSaved={handleSaved}
        saveDeps={{
          fields,
          beds,
          locations,
          saveBed,
          setFields,
          setLocations,
          fetchData,
          measurements,
          t,
        }}
      />

      {bulkCreateField?.id !== undefined ? (
        // Mounted per opening so its defaults are derived from the field's
        // beds at that moment.
        <BulkBedCreateDialog
          key={bulkCreateField.id}
          open
          field={bulkCreateField}
          fieldBeds={getFieldBedsByName(bulkCreateField.id)}
          layoutBeds={beds}
          location={locations.find(location => location.id === bulkCreateField.location)}
          rotation={graphicalRotations?.[bulkCreateField.location]}
          bedDefaults={bedDefaults}
          onClose={() => setBulkCreateFieldId(null)}
          onCreate={handleBulkCreateBeds}
        />
      ) : null}
      {duplicateFieldDialog}

    </Box>
  );
}

export default FieldsBedsHierarchyMobile;
