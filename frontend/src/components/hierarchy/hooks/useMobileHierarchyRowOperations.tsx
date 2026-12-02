import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { TFunction } from "i18next";
import { useNavigate } from "react-router";
import { getHierarchyDetailPath } from "../details/hierarchyDetailRoutes";
import type { Bed, Field, Location } from "../../../api/api";
import { showGlobalSnackbar } from "../../../utils/globalSnackbar";
import { nextFreeName } from "../utils/bedNaming";
import { useBedOperations } from "./useBedOperations";
import { growingAreaActions, type HierarchyRowAction } from "../growingAreaActions";
import { useHierarchyDelete } from "./useHierarchyDelete";
import type { HierarchyRow } from "../utils/types";
import type { MobileHierarchyRow } from "./useMobileHierarchyRows";
import { individualPlantCreationForRow, type IndividualCreationTarget } from '../../../planting-plans/individualPlantActions';

export type { HierarchyRowAction } from "../growingAreaActions";

export interface MobileCreateSheetRequest {
  nodeType: "field" | "bed";
  parentId: number;
}

interface UseMobileHierarchyRowOperationsParams {
  locations: Location[];
  fields: Field[];
  beds: Bed[];
  expandedRows: Set<string | number>;
  fetchData: (options?: { showLoading?: boolean }) => Promise<void>;
  expandAll: (ids: (string | number)[]) => void;
  setLocations: Dispatch<SetStateAction<Location[]>>;
  setFields: Dispatch<SetStateAction<Field[]>>;
  setBeds: Dispatch<SetStateAction<Bed[]>>;
  setSelectedRowId: Dispatch<SetStateAction<string | number | null>>;
  setError: (error: string) => void;
  onPendingDeletionCountChange?: (count: number) => void;
  onBulkCreateBeds: (fieldId: number) => void;
  onDuplicateField: (fieldId: number) => void;
  onAddIndividualPlants?: (target: IndividualCreationTarget) => void;
  onOpenDetails?: (path: string, rowId: string | number) => void;
  t: TFunction;
}

/**
 * Mobile counterpart to the bed/delete operations + per-row action list
 * `FieldsBedsHierarchy.tsx` builds around `useBedOperations`/`useHierarchyDelete`.
 * The "add field"/"add bed" actions open the create sheet instead of a
 * DataGrid draft row, since the mobile create flow never creates a
 * placeholder negative-id row first.
 */
export function useMobileHierarchyRowOperations({
  locations,
  fields,
  beds,
  expandedRows,
  fetchData,
  expandAll,
  setLocations,
  setFields,
  setBeds,
  setSelectedRowId,
  setError,
  onPendingDeletionCountChange,
  onBulkCreateBeds,
  onDuplicateField,
  onAddIndividualPlants,
  onOpenDetails,
  t,
}: UseMobileHierarchyRowOperationsParams) {
  const navigate = useNavigate();

  const { saveBed, bulkCreateBeds, duplicateBed } = useBedOperations(setBeds, setError, t);

  const {
    pendingDeletions,
    deleteHierarchyRowWithUndo,
    undoPendingDeletion,
    closePendingDeletionSnackbar,
  } = useHierarchyDelete({
    locations,
    fields,
    beds,
    expandedRows,
    fetchData,
    expandAll,
    setLocations,
    setFields,
    setBeds,
    setSelectedRowId,
    setError,
    onPendingDeletionCountChange,
    t,
  });

  const handleCreatePlantingPlan = useCallback(
    (bedId: number): void => {
      navigate(`/app/planting-plans?bedId=${bedId}`);
    },
    [navigate],
  );

  /**
   * Copies a bed at once under the next free name in its field, like the
   * desktop row menu and Ctrl+D: dimensions and structured site conditions
   * only, no notes or planting plans. The snackbar confirms the new name,
   * since the mobile list has no row focus to signal the created bed.
   */
  const handleDuplicateBed = useCallback(
    async (bedId: number): Promise<void> => {
      const source = beds.find((bed) => bed.id === bedId);
      if (!source) return;
      const bedNames = beds.filter((bed) => bed.field === source.field).map((bed) => bed.name);
      try {
        const created = await duplicateBed(source, nextFreeName(source.name, bedNames));
        if (created?.id !== undefined) {
          showGlobalSnackbar({
            message: t("dialogs.duplicateBed.created", { name: created.name }),
            severity: "success",
          });
        }
      } catch {
        // duplicateBed already reported the error on the page.
      }
    },
    [beds, duplicateBed, t],
  );

  const getHierarchyRowActions = useCallback(
    (
      row: HierarchyRow | MobileHierarchyRow,
      openCreateSheet: (request: MobileCreateSheetRequest) => void,
    ): HierarchyRowAction[] => {
      if (row.type === "individualPlan") return [];
      const detailPath = row.isNew ? null : getHierarchyDetailPath(row);
      const addIndividuals = individualPlantCreationForRow(row, t, onAddIndividualPlants);
      const { locationId, fieldId, bedId } = row;
      return growingAreaActions(row.type, {
        openDetails: detailPath ? () => {
          if (onOpenDetails) onOpenDetails(detailPath, row.id);
          else void navigate(detailPath);
        } : undefined,
        detailsCloseSheet: true,
        correctMeasurements: detailPath && row.geometryStatus === 'active' ? () => {
          const path = `${detailPath}?correctMeasurements=1`;
          if (onOpenDetails) onOpenDetails(path, row.id);
          else void navigate(path);
        } : undefined,
        addChild: row.type === "location" && locationId
          ? () => openCreateSheet({ nodeType: "field", parentId: locationId })
          : row.type === "field" && fieldId ? () => openCreateSheet({ nodeType: "bed", parentId: fieldId }) : undefined,
        bulkCreateBeds: row.type === "field" && fieldId ? () => onBulkCreateBeds(fieldId) : undefined,
        addIndividualPlants: addIndividuals?.onClick,
        duplicate: row.type === "field" && fieldId ? () => onDuplicateField(fieldId)
          : row.type === "bed" && bedId && bedId > 0 && !row.isNew ? () => { void handleDuplicateBed(bedId); }
            : undefined,
        createPlantingPlan: row.type === "bed" && bedId ? () => handleCreatePlantingPlan(bedId) : undefined,
        remove: () => { void deleteHierarchyRowWithUndo(row); },
      }, t);
    },
    [deleteHierarchyRowWithUndo, handleCreatePlantingPlan, handleDuplicateBed,
      navigate, onAddIndividualPlants, onBulkCreateBeds, onDuplicateField, onOpenDetails, t],
  );

  return {
    saveBed,
    bulkCreateBeds,
    pendingDeletions,
    deleteHierarchyRowWithUndo,
    undoPendingDeletion,
    closePendingDeletionSnackbar,
    handleCreatePlantingPlan,
    getHierarchyRowActions,
  };
}
