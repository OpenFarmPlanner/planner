import FileUploadOutlinedIcon from '@mui/icons-material/FileUploadOutlined';
import { PlantingPlanExportAction } from '../planting-plans/PlantingPlanExportAction';
import { PlantingPlanImportDialog } from '../planting-plans/PlantingPlanImportDialog';
/**
 * Planting Plans (Anbaupläne) page component.
 *
 * Manages planting schedules with Excel-like editable data grid.
 * UI text is in German, code comments remain in English.
 *
 * @returns The Planting Plans page component
 */

import { GerminationInfo } from "../components/planting-plans/GerminationInfo";
import { useCallback, useState, useEffect, useId, useMemo, useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { isTypingInEditableElement } from "../hooks/useKeyboardShortcuts";
import { useLocation, useNavigate, useOutletContext, useSearchParams } from "react-router";
import type {
  GridCellParams,
  GridColDef,
  GridRenderCellParams,
  GridRenderEditCellParams,
  GridRowId,
  GridSortModel,
  GridValueOptionsParams,
} from "@mui/x-data-grid";
import { GridEditSingleSelectCell } from "@mui/x-data-grid";
import {
  Box,
  Button,
  CircularProgress,
  IconButton,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteIcon from "@mui/icons-material/Delete";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import NotesIcon from "@mui/icons-material/Notes";
import PhotoCameraOutlinedIcon from "@mui/icons-material/PhotoCameraOutlined";
import ArticleOutlinedIcon from "@mui/icons-material/ArticleOutlined";
import GrassOutlinedIcon from "@mui/icons-material/GrassOutlined";
import GridViewOutlinedIcon from "@mui/icons-material/GridViewOutlined";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import ShoppingBasketOutlinedIcon from "@mui/icons-material/ShoppingBasketOutlined";
import { useGridColumnSizing } from "../components/data-grid/useGridColumnSizing";
import type { ColumnMeasurement, GridSizingContents } from "../components/data-grid/gridContentWidths";
import { useMeasurements } from "../hooks/useMeasurements";
import { useTranslation } from "../i18n";
import {
  normalizeCultivationType,
  toNumericValue,
  formatPlanArea,
  formatBedMetres,
  buildBedDisplayLabel,
  getAllowedCultivationTypesForCrop,
  isEmptyNewPlantingPlanRow,
} from "./plantingPlansUtils";
import { plantingPlanTableHeaderSx } from "./plantingPlanHeaderStyles";
import { usePlantingPlanHierarchy } from "./usePlantingPlanHierarchy";
import { CultivationTypeEditCell } from "./CultivationTypeEditCell";
import PageContainer from "../components/layout/PageContainer";
import PageSurface from "../components/layout/PageSurface";
import { AlertSnackbar } from "../components/feedback/AlertSnackbar";
import { CONTEXT_MENU_INDICATOR_CLASS } from "../components/contextMenu/contextMenuIndicatorStyles";
import {
  plantingPlanAPI,
  seasonAPI,
  type PlantingPlan,
} from "../api/api";
import type { Crop, PlacementMoveRefusal, PlanActualHarvest, PlanCultivationType, PlanExpectedHarvest, TimingWindowFinding } from "../api/types";
import { extractApiErrorMessage, isAreaInputSpacingMissingError, isPlantingDateOutsideSeasonError, translateApiWarningCode } from "../api/errors";
import { HarvestDialog, type HarvestPlanContext } from "../harvests/HarvestDialog";
import {
  formatExpectedHarvest,
  formatExpectedHarvestBlockers,
  formatHarvestQuantity,
  formatHarvestTotals,
  getExpectedHarvestSortValue,
} from "../harvests/harvestDisplay";
import { CropLossDialog } from "../planting-plans/CropLossDialog";
import {
  buildCropLossPlanContext,
  buildPlanAreaHierarchyLabel,
  buildPlanRecordDetailsLabel,
  getPlanHarvestUnavailableReason,
  hasPersistedPlanId,
  resolvePlanHarvestInitialDate,
  resolvePlanLossInitialDate,
  type CropLossPlanContext,
} from "../planting-plans/planRecordContext";
import { showGlobalSnackbar } from "../utils/globalSnackbar";
import { formatDateToAPI } from "../utils/isoDate";
import { capacityArea } from "../utils/measurementConversion";
import {
  formatLocalizedNumber,
  formatLocalizedNumberForInput,
  parseLocalizedNumber,
} from "../utils/numberLocalization";
import { AreaM2EditCell } from "../components/data-grid/AreaM2EditCell";
import { PlantsCountEditCell } from "../components/data-grid/PlantsCountEditCell";
import {
  EditableDataGrid,
  createSearchableSelectColumn,
  type EditableDataGridRowAction,
  type EditableDataGridRowActionHelpers,
  type EditableDataGridCommandApi,
  copyRowsToClipboard,
  formatClipboardValue,
  getPlainExcerpt,
  toIsoDateString,
  toGridDateValue,
  parseEditableDateText,
  formatEditableDate,
  FullCellTooltip,
  FULL_CELL_TOOLTIP_CELL_CLASS,
  stripMarkdown,
  rejectSaveWithFieldErrors,
  isRowSaveFieldErrors,
  type EditableDataGridProps,
  type ExternalRowFilter,
} from "../components/data-grid";
import { getCoupledFieldHeaderClassName } from "../components/data-grid/coupledFieldHeader";
import { DateEditCell } from "../components/data-grid/DateEditCell";
import { ACTUAL_DATE_EDITOR_CHROME_WIDTH, DATE_EDITOR_CHROME_WIDTH, getDatePlaceholder } from "../components/data-grid/dateEditCellUtils";
import { GridTooltipScope } from "../components/data-grid/GridTooltipScope";
import { CellHint } from "../components/data-grid/CellHint";
import { cellHintUnderlineSx } from "../components/data-grid/styles";
import { formatCalendarDate } from "../utils/dateFormat";
import { useDateLanguage } from "../i18n/englishVariant";
import { usePlantingPlanGridAPI, type PlantingPlanWriteHandlers } from "../planting-plans/usePlantingPlanGridAPI";
import { useRecordedStartSeasonChoice } from "../planting-plans/RecordedStartSeasonDialog";
import { findPlannedStartSeason } from "../planting-plans/plannedStartSeason";
import { useHarvestDateRelease } from "../planting-plans/useHarvestDateRelease";
import { FixedDateIcon } from "../components/planting-plans/FixedDateIcon";
import { isRecordedStartSeasonCanceled } from "../planting-plans/recordedStartSeason";
import { usePlacementMoveDialog } from "../planting-plans/usePlacementMoveDialog";
import type { RootLayoutOutletContext } from "../navigation/topbarTypes";
import { MobileCardList } from "../components/mobile/MobileCardList";
import { NotesDrawer } from "../components/data-grid/NotesDrawer";
import { useNotesEditor } from "../components/data-grid/useNotesEditor";
import ProjectRequiredState from "../components/project/ProjectRequiredState";
import {
  useCommandContextTag,
  useRegisterCommands,
  useRegisterCreateActions,
} from "../commands/useCommandContext";
import type { CommandSpec } from "../commands/types";
import { keywordList } from "../commands/keywordList";
import { useProjectRequirement } from "../hooks/useProjectRequirement";
import { useColumnVisibility } from "../hooks/useColumnVisibility";
import { effectiveCropPlanningType } from "../crops/planningType";
import { PLANNING_TYPES, isPlanningType, type PlanningType } from "../crops/siteHealth";
import {
  getFirstMissingCultivationPlanRequirement,
  getTranslatedProjectSetupAction,
  getTranslatedProjectSetupActions,
} from "./requirementFlow";
import { PlantingPlanBedCell } from "../components/planting-plans/PlantingPlanBedCell";
import {
  BED_PATH_SEPARATOR,
  buildBedPickerResults,
  buildHistoricalAreaOption,
  type HistoricalAreaKind,
} from "../components/planting-plans/bedPickerOptions";
import EmptyStateCard from "../components/project/EmptyStateCard";
import { formatCropDisplayName, getCropDisplayName } from "../crops/cropDisplay";
import { usePlantingPlanSearch, type PlantingPlanSearchSnapshot } from "./usePlantingPlanSearch";
import { useCreatedPlanPin, withPinnedRowFirst } from "./useCreatedPlanPin";
import type { PlantingPlanSearchRecordInput } from "./plantingPlanSearch";
import { SearchHighlightContext } from "../search/SearchHighlightContext";
import { SearchHighlightedText } from "../search/SearchHighlightedText";
import { buildMatchExcerpt } from "../search/searchText";
import { PlantingPlanSearchMatchContext } from "../components/planting-plans/search/plantingPlanSearchMatchContext";
import { PlantingPlanCropLabel } from "../components/planting-plans/search/PlantingPlanCropLabel";
import { CarriedOverPlanIndicator } from "../components/planting-plans/CarriedOverPlanIndicator";
import { ClearingDateReviewIndicator } from "../components/planting-plans/ClearingDateReviewIndicator";
import { PlantingPlanSearchToolbar } from "../components/planting-plans/search/PlantingPlanSearchToolbar";
import { PlantingPlanMobileSearchBar } from "../components/planting-plans/search/PlantingPlanMobileSearchBar";
import { PlantingPlanMobileListHeader } from "../components/planting-plans/search/PlantingPlanMobileListHeader";
import { PlantingPlanFilterSheet } from "../components/planting-plans/search/PlantingPlanFilterSheet";
import { PlantingPlanSearchEmptyState } from "../components/planting-plans/search/PlantingPlanSearchEmptyState";
import { resolveSpacingEditCropId } from "../crops/varietyValueSource";
import {
  getExplicitPropagationStart,
  getPlanSowingSchedule,
  getPlantingDateFromHarvestStart,
  getPlantingDateFromSowingDate,
  isDirectSowingPlan,
  PURCHASED_TRANSPLANT,
} from "./planSowingDate";
import {
  areaPlanInput,
  findPlanCrop,
  planFormAreaAndPlants,
  planFormAllocationChanged,
  planFormAreaIntent,
  planFormHarvestStart,
  planFormMissingGrowthDurationType,
  planFormSavedPlanningType,
  planFormStartDates,
  plantingDateFromHarvestStart,
  plantingDateFromSowingDate,
  propagationChange,
  sowingDateDisabledReason,
  sowingDateFromPlantingDate,
  validatePlanForm,
  type PlanFormField,
  type PlanFormFieldErrors,
} from "./planFormRules";

import {
  areaCapacityFromResponse,
  areaValidationAcceptedArea,
  areaValidationMode,
  matchingFreeArea,
  useAreaValidationDialog,
  type AreaCapacity,
  type AreaValidationDialogState,
} from "./useAreaValidationDialog";
import { AreaValidationDialog } from "../components/planting-plans/AreaValidationDialog";
import { MobilePlanFormDialog } from "../components/planting-plans/MobilePlanFormDialog";
import {
  keptGrowingMethodId,
  methodAllowsCultivation,
  parsePlanCultivationValue,
  planCultivationOptions,
  planCultivationValue,
  planGrowingMethod,
  type PlanCultivationOption,
  type PlanGrowingMethodValue,
  toGrowingMethodId,
} from "../planting-plans/planGrowingMethod";
import { CropSpacingEditAction } from "../components/planting-plans/CropSpacingEditAction";
import { RecordPlannedStartAction, UseAsPlannedDateAction } from "../components/planting-plans/RecordPlannedStartAction";
import { MobilePlanActionsMenu, type PlanMenuNavigationAction } from "../components/planting-plans/MobilePlanActionsMenu";
import { getEntityDetailPath } from "../components/hierarchy/details/hierarchyDetailRoutes";
import { isPlantingPlanDetailPath, plantingPlanDependencyPath, plantingPlanDetailPath, PLANTING_PLANS_PATH } from "../planting-plans/plantingPlanDetailRoutes";
import {
  individualPlacementChoice, isIndividualPlacement, parcelMeters, placementLabelKey, placementParentFields,
  planPlacementParent, readIndividualPlacementChoice,
  type PlacementParent,
} from "./individualPlantGeometry";
import { individualPlantGraphicPath } from "../planting-plans/individualPlantRoutes";
import { explicitRowFields, hasExplicitRows, type ExplicitRowFields } from "../planting-plans/explicitRows";
import {
  derivePlanAreaSqm, enteredPlanArea, fittingPlanArea, getLinkedAreaOrPlants, PLAN_AREA_INPUT_FORMAT, planAreaInput,
  type AreaPlantsField,
} from "../planting-plans/planAreaPlants";
import { planPlantDensity, type PlantDensity } from "../planting-plans/plantDensity";
import { isDirectAreaPlacement } from "../planting-plans/cropLayoutPlacement";
import { getRowCountLockReason, harvestStartLockText, resolvePlantingPlanCellLock, type PlantingPlanLockRow } from "../planting-plans/plantingPlanLockedCells";
import { createPlantingPlanSortValueReader } from "../planting-plans/plantingPlanSortValue";
import { getPlantingPattern, PLANTING_PATTERN_LABELS, type PlantingPattern } from "../planting-plans/plantingPattern";
import { useIndividualPlanGeneration } from '../planting-plans/useIndividualPlanGeneration';
import { IndividualPlanGenerationRequest } from '../planting-plans/IndividualPlanGenerationRequest';
import {
  ACTUAL_DATE_FIELDS, displayedPlanDate, displayedPlanDates, getMissingPlannedHarvestReason, getPlanColumnDates, PLANTING_PLAN_DATE_COLUMNS,
  actualFieldStartPayload, isFutureActualDate, isHarvestStartLinked, isRecordablePlannedStart, missingGrowthDurationType, plannedDatesFromColumn, plantingDateActivity, getPlanDateReadOnlyReason, hasInformativeDateComparison, hasOnlyActualDate, showsActualOnlyHint, planDateDeviation, withLinkedHarvestDates, type PlantingPlanDateColumn, type PlantingPlanDateComparison,
  isFixedHarvestDate, type PlannedHarvestField,
  isActualOnlyPlan, readPendingActualStart, type ActualPlanDateDrafts,
} from "../planting-plans/plantingPlanActualDates";
import { usePlantingPlanDateMode } from "../planting-plans/usePlantingPlanDateMode";
import { ActualOnlyPlanDateCell, ActualPlanDateCell, DateComparisonTooltipText, PlannedHarvestTooltipText, PlantingPlanDateModeSelect, RecordedPlanDateCell, type FutureActualDateAlert } from "../planting-plans/PlantingPlanDateCells";
import { buildDialogEditCellKey } from "../components/data-grid/DialogEditCellContext";
import { ReadOnlyRotationWarning, RotationStatusIcon } from "../components/planting-plans/rotation/RotationStatusIcon";
import { CompanionWarningIcon } from "../components/planting-plans/rotation/CompanionCheckAlert";
import { SiteSuitabilityHints } from "../components/planting-plans/rotation/SiteSuitabilityHints";
import { GrowthDurationAlert } from "../components/planting-plans/GrowthDurationAlert";
import { HarvestOverlapDateCell, HarvestOverlapIcon } from "../components/planting-plans/HarvestOverlapInfo";
import { TimingWindowAlert, TimingWindowDateCell, TimingWindowIcon } from "../components/planting-plans/TimingWindowInfo";
import { TIMING_WINDOW_KINDS_BY_DATE_FIELD } from "../components/planting-plans/useTimingWindowLines";
import type { TimingWindowCheckTarget } from "../components/planting-plans/rotation/useRotationQueries";
import {
  formatRecommendedPeriod, getPlanEnvironment, getRecommendedPeriods, type RecommendedPeriods,
} from "../planting-plans/recommendedPeriod";
import {
  getTableRotationStatus,
  isFlaggedRotationStatus,
} from "../components/planting-plans/rotation/rotationCopy";
import {
  buildRotationKey,
  useRotationAcceptanceDraft,
} from "../components/planting-plans/rotation/useRotationAcceptanceDraft";
import {
  areRowsSemanticallyEqual,
  buildMobileCreateForm,
  clearSupplementalPlannedDates,
  createEmptyMobileCreateForm,
  getPlanOccupancyEndIso,
  getSeasonOccupancyStatus,
  hasEarlyRecordedOccupancy,
  getSupplementalPlannedDates,
  toPlanIsoDate,
  getVisibleMobileRows,
  isAutoAreaRequest,
  mobilePlanningTypeChange,
  normalizeSelectionAfterBedChange,
  resolveBedCellValue,
  toAreaNumericValue,
  toOptionalNumber,
  toOptionalString,
  type MobileCreateFormState,
  type PlantingPlanRow,
  type SeasonOccupancyStatus,
} from './plantingPlansUtils';
import { AppTooltip } from '../components/AppTooltip';
import { areaFromBedMetres, bedMetresFromArea, resolveBedMetresWidth, type BedMetresWidth } from '../planting-plans/bedMetres';
import { BedMetresEditCell, BedMetresHint } from '../planting-plans/BedMetresCell';
import { useAreaSuggestion } from '../planting-plans/useAreaSuggestion';
import { TruncatedTextWithTooltip } from "../components/TruncatedTextWithTooltip";
import { dataGridHeaderLabelSx } from "../components/data-grid/dataGridHeaderLabelSx";
import { GridHeaderHelp } from "../components/data-grid/GridHeaderHelp";


/**
 * Row data type for Data Grid
 */

/** Columns whose editor is a dialog the cell opens on a single click. */
const PLANTING_PLAN_DIALOG_EDIT_FIELDS = ["bed"];

/**
 * Hoisted so `useColumnVisibility` gets a referentially stable array: an
 * inline literal here would recreate `defaultHiddenFieldsOnSmallScreen` on
 * every render, which (since that hook's `defaultModel` depends on it)
 * handed back a new `columnVisibilityModel` object every render whenever the
 * user has no saved visibility choice yet. The `columns` useMemo below reads
 * that model to tint/untint coupled headers, so that instability recomputed
 * the entire column array (and the grid's column layout with it) on every
 * render — visible as the header/toolbar jitter this constant fixes.
 */
const DEFAULT_HIDDEN_FIELDS_ON_SMALL_SCREEN = ["harvest_date", "harvest_end_date"];
const DEFAULT_HIDDEN_FIELDS = [
  "season_status", "expected_harvest", "actual_harvest", "crop_loss_count", "planting_pattern", "bed_metres", "row_count",
  "planning_type",
];
// The cultivation-type column chooses the growing method too (#2912).
const PLAN_COMPANION_FIELDS = {
  crop: ["planned_propagation_start_date"],
  cultivation_type: ["growing_method", "planned_propagation_start_date"],
};
const FOCUSABLE_SUMMARY_FIELDS = ["expected_harvest", "actual_harvest", "crop_loss_count", "row_count"];
const DEFAULT_PLAN_SORT: GridSortModel = [{ field: "planting_date", sort: "asc" }];
const PLAN_NOTES_FIELDS = [{
  field: "notes",
  labelKey: "common:fields.notes",
  attachmentNoteIdField: "id",
  attachmentCountField: "note_attachment_count",
  compactIndicator: true,
}];

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const PLANNED_HARVEST_API_FIELDS = {
  harvest_date: "planned_harvest_start_date",
  harvest_end_date: "planned_harvest_end_date",
} as const satisfies Record<PlannedHarvestField, keyof PlantingPlan>;

/** What a saved harvest date changes in its row. */
const pickHarvestValues = (plan: PlantingPlan): Partial<PlantingPlanRow> => ({
  harvest_date: plan.harvest_date,
  harvest_end_date: plan.harvest_end_date,
  harvest_date_is_explicit: plan.harvest_date_is_explicit,
  harvest_end_date_is_explicit: plan.harvest_end_date_is_explicit,
  occupancy_end_date: plan.occupancy_end_date,
  operational_harvest_start_date: plan.operational_harvest_start_date,
  operational_harvest_end_date: plan.operational_harvest_end_date,
  expected_harvest: plan.expected_harvest,
});

/** A typed date that is not one (yet), as `DateEditCell` leaves it in the row. */
const hasInvalidDateText = (value: unknown, language?: string): boolean => (
  Boolean(value) && toGridDateValue(value, language) === null
);
type LinkedDateField = "sowing_date" | "planting_date" | "harvest_date";

/** What a crop, cultivation or planning type change can recalculate in an open row. */
const RECALCULATED_FIELDS = [
  "sowing_date", "planting_date", "harvest_date", "harvest_end_date", "area_m2", "plants_count",
] as const;
type PlanValueChange = "crop" | "cultivation" | "planningType";

const toShownValue = (row: PlantingPlanRow, field: typeof RECALCULATED_FIELDS[number], locale: string) => (
  field === "area_m2" || field === "plants_count"
    ? toAreaNumericValue(row[field], locale) : toIsoDateString(row[field])
);

/**
 * The row with the crop and cultivation choice of its open edit session, for a cell
 * validation: the grid hands it the row as it was before those were changed (#3227).
 */
const withEditedCultivation = (
  row: PlantingPlanRow, edited: Record<string, { value?: unknown }> | undefined,
): PlantingPlanRow => {
  if (!edited) return row;
  const choice = edited.cultivation_type ? parsePlanCultivationValue(edited.cultivation_type.value) : null;
  return {
    ...row,
    crop: (edited.crop?.value ?? row.crop) as PlantingPlanRow["crop"],
    ...(choice && {
      cultivation_type: choice.cultivationType as PlantingPlanRow["cultivation_type"],
      growing_method: choice.methodId,
    }),
  };
};

const isCarriedOverPlan = (row: PlantingPlanRow): boolean => Boolean(row.carried_over);
const canDocumentPlan = (row: PlantingPlanRow): boolean => (
  !row.carried_over || Boolean(row.can_edit_documentation)
);
const duplicatePlanRow = (row: PlantingPlanRow): PlantingPlanRow => ({
  ...row,
  ...(isDirectAreaPlacement(row) && {
    parcel: null, site: null, layout: null, bed: 0,
    location_name: undefined, field_name: undefined, site_name: undefined,
  }),
  ...Object.fromEntries(Object.values(ACTUAL_DATE_FIELDS).map(field => [field, null])),
  id: -Date.now(),
  isNew: true,
  __draft: true,
  note_attachment_count: 0,
});
const DIRECT_PLAN_EDIT_FIELDS = [
  "crop", "bed", "cultivation_type", "growing_method", "quantity", "notes", "area_m2", "plants_count", "planning_type",
] as const;

type BeforeSavePlanRow = NonNullable<EditableDataGridProps<PlantingPlanRow>["onBeforeSaveRow"]>;

function createPlanColumnDateReader(cropById: ReadonlyMap<Crop["id"], Crop>) {
  const byRow = new WeakMap<PlantingPlanRow, Partial<Record<PlantingPlanDateColumn, PlantingPlanDateComparison>>>();
  return (row: PlantingPlanRow, field: PlantingPlanDateColumn): PlantingPlanDateComparison => {
    const cached = byRow.get(row);
    if (cached?.[field]) return cached[field];
    const planDates = getPlanColumnDates(row, field, cropById.get(row.crop ?? undefined));
    // A direct sowing's field start is its sowing, which either column can hold (#3208).
    const holdsFieldStart = field === 'planting_date' || (field === 'sowing_date' && isDirectSowingPlan(row));
    const dates = holdsFieldStart && (row.isNew || row.actual_field_start_draft)
      ? { ...planDates, actual: row.actual_field_start_draft ?? planDates.actual } : planDates;
    byRow.set(row, { ...cached, [field]: dates });
    return dates;
  };
}

function PlantingPlans({ onOpenDetails, detailOpen = false, detailRevision = 0, restoredView }: {
  onOpenDetails?: (id: number, view: PlantingPlanSearchSnapshot, anchor?: HTMLElement | null) => void;
  detailOpen?: boolean;
  detailRevision?: number;
  restoredView?: PlantingPlanSearchSnapshot;
} = {}) {
  const { t } = useTranslation(["plantingPlans", "common", "fields"]);
  const measurements = useMeasurements();
  const bedMetresLabel = t(measurements.system === "metric"
    ? "plantingPlans:columns.bedMetres" : "plantingPlans:columns.bedFeet");
  const { t: tHarvest } = useTranslation("harvests");
  const { t: tYieldOverview } = useTranslation("yieldOverview");
  const uiLanguage = useDateLanguage();
  const formatGridDate = useCallback(
    (date: Date | string | null | undefined) => {
      if (!date) return "";
      if (date instanceof Date) {
        return formatCalendarDate(date, { language: uiLanguage });
      }
      const parsed = toGridDateValue(date, uiLanguage);
      return parsed ? formatCalendarDate(parsed, { language: uiLanguage }) : String(date);
    },
    [uiLanguage],
  );
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const activeSeason = outletContext?.activeSeason ?? null;
  const activeSeasonId = activeSeason?.id;
  const activeSeasonLoaded = outletContext?.activeSeasonLoaded ?? true;
  const isMissingActiveSeason = Boolean(outletContext) && activeSeasonLoaded && !activeSeason;
  const seasonBounds = useMemo(() => {
    if (!activeSeason) {
      return null;
    }
    return {
      minDate: activeSeason.start_date,
      maxDate: activeSeason.end_date,
      startLabel: formatCalendarDate(activeSeason.start_date, { language: uiLanguage }),
      endLabel: formatCalendarDate(activeSeason.end_date, { language: uiLanguage }),
    };
  }, [activeSeason, uiLanguage]);
  const isPlantingDateWithinSeason = useCallback(
    (isoDate: string | null | undefined): boolean => {
      if (!seasonBounds || !isoDate) {
        return true;
      }
      return isoDate >= seasonBounds.minDate && isoDate <= seasonBounds.maxDate;
    },
    [seasonBounds],
  );
  const { shouldShowProjectRequiredState, missingProjectReason, activeProjectId, activeProjectMembership, userId } = useProjectRequirement();
  const [dateMode, setDateMode] = usePlantingPlanDateMode(userId);
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isSmallScreen = useMediaQuery(theme.breakpoints.down("lg"));
  const hasCoarsePointer = useMediaQuery('(pointer: coarse)');
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const {
    crops,
    locations,
    fields,
    beds,
    isHierarchyLoading,
    numberLocale,
    cropOptions,
    locationById,
    fieldById,
    bedById,
    bedOptions,
    bedLabelById,
    cultivationTypeOptions,
    hasMultipleLocationsWithBeds,
    bedColumnLabel,
    getCultivationTypeOptionsForRow,
    dynamicWidths,
  } = usePlantingPlanHierarchy(shouldShowProjectRequiredState);
  const cropById = useMemo(() => new Map(crops.map((crop) => [crop.id, crop])), [crops]);
  const { columnVisibilityModel, setColumnVisibilityModel } = useColumnVisibility({
    tableKey: "plantingPlans",
    defaultHiddenFieldsOnSmallScreen: DEFAULT_HIDDEN_FIELDS_ON_SMALL_SCREEN,
    defaultHiddenFields: DEFAULT_HIDDEN_FIELDS,
    isSmallScreen,
  });
  const gridCommandApiRef = useRef<EditableDataGridCommandApi | null>(null);
  // Read as a primitive so the columns do not depend on the model's reference.
  const isSowingColumnVisible = columnVisibilityModel.sowing_date !== false;
  const isRowCountColumnVisible = columnVisibilityModel.row_count === true;
  const isSowingColumnVisibleRef = useRef(isSowingColumnVisible);
  useEffect(() => {
    if (isSowingColumnVisibleRef.current === isSowingColumnVisible) return;
    isSowingColumnVisibleRef.current = isSowingColumnVisible;
    // The other date column now holds a direct sowing's date, also in an open row (#3208).
    // Deferred: the restart renders synchronously, which an effect must not do.
    window.setTimeout(() => gridCommandApiRef.current?.restartRowEdits?.(
      (row) => isDirectSowingPlan(row as PlantingPlanRow),
    ), 0);
  }, [isSowingColumnVisible]);
  // Errors and recorded starts belong to the column that shows a direct sowing's date (#3208).
  const toVisibleDateErrors = useCallback((
    row: PlantingPlanRow, errors: Record<string, string>,
  ): Record<string, string> => {
    const [hidden, shown] = isSowingColumnVisibleRef.current
      ? ['planting_date', 'sowing_date'] : ['sowing_date', 'planting_date'];
    if (!isDirectSowingPlan(row) || !errors[hidden]) return errors;
    const { [hidden]: moved, ...rest } = errors;
    return { ...rest, [shown]: rest[shown] ?? moved };
  }, []);
  const bedPickerOptions = useMemo(() => buildBedPickerResults(beds, fields, locations, numberLocale), [beds, fields, locations, numberLocale]);
  const bedPickerOptionsById = useMemo(() => new Map(
    bedPickerOptions.filter((option) => option.kind === "bed").map((option) => [option.id, option]),
  ), [bedPickerOptions]);
  const mobilePlacementOptions = useMemo(() => [...bedOptions, ...bedPickerOptions.flatMap(area => {
    const label = t(placementLabelKey(area.kind));
    const path = [area.locationName, area.fieldName, area.kind === 'bed' ? area.name : ''].filter(Boolean).join(BED_PATH_SEPARATOR);
    return [{ value: individualPlacementChoice({ kind: area.kind, id: area.id }), label: `${label} · ${path}` }];
  })], [bedOptions, bedPickerOptions, t]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  // State (not a ref) because it feeds EditableDataGrid's slotProps during
  // render, where reading a ref's `.current` is disallowed.
  const [columnsAnchorEl, setColumnsAnchorEl] = useState<HTMLButtonElement | null>(null);
  const filterSheetId = useId();
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
  const [isColumnsPanelOpen, setIsColumnsPanelOpen] = useState(false);
  const [areaNotice, setAreaNotice] = useState<{
    message: string;
    severity: "info" | "warning" | "error";
  } | null>(null);
  const urlParamProcessedRef = useRef<boolean>(false);
  const { chooseSeason, confirmPlannedSeason, dialog: recordedStartSeasonDialog } =
    useRecordedStartSeasonChoice(activeSeason?.label);
  /** The other season a planned start can be saved in (#3322), if there is one to offer. */
  const findSeasonForPlannedStart = useCallback(async (date: string) => {
    // A start that may already have happened is offered as the actual one instead (#2772).
    if (!activeSeason || (date >= activeSeason.start_date && date <= activeSeason.end_date)
      || isRecordablePlannedStart(date, activeSeason.start_date, formatDateToAPI(new Date()))) {
      return null;
    }
    return findPlannedStartSeason(date, outletContext?.projectSeasons ?? []);
  }, [activeSeason, outletContext?.projectSeasons]);
  const choosePlannedSeason = useCallback(async (date: string) => {
    const season = await findSeasonForPlannedStart(date);
    if (!season) return undefined;
    if (!await confirmPlannedSeason(season)) return null;
    if (season.id !== null) return { id: season.id, label: season.label };
    const { data } = await seasonAPI.create({ start_date: season.startDate, end_date: season.endDate });
    outletContext?.reloadActiveSeason();
    return { id: data.id, label: data.label };
  }, [confirmPlannedSeason, findSeasonForPlannedStart, outletContext]);
  const plantingPlanWriteHandlers = useMemo<PlantingPlanWriteHandlers>(() => ({
    chooseSeason,
    choosePlannedSeason,
    onSavedInPlannedSeason: (season, planId) => {
      // Switching reloads the page, so it waits for the saved row to close and stays away from other input.
      const switchWhenSaved = (attempts: number): void => {
        window.setTimeout(() => {
          if (!gridCommandApiRef.current?.hasUnsavedChanges?.()) {
            outletContext?.switchActiveSeason?.(season.id, `${PLANTING_PLANS_PATH}?planId=${planId}`);
          } else if (attempts > 1) {
            switchWhenSaved(attempts - 1);
          } else {
            setAreaNotice({ severity: 'info', message: t('plantingPlans:seasonChoice.saved', { season: season.label }) });
            void gridCommandApiRef.current?.reload();
          }
        }, 100);
      };
      switchWhenSaved(10);
    },
    onCapacityWarning: (warning) => setAreaNotice({
      severity: 'warning',
      message: t('plantingPlans:recordedStart.capacityWarning', {
        reason: translateApiWarningCode(warning.code, t, t('plantingPlans:recordedStart.capacityFallback')),
      }),
    }),
    onSavedInSeason: (season) => {
      setAreaNotice({ severity: 'info', message: t('plantingPlans:seasonChoice.saved', { season: season.label }) });
      // The saved row belongs to the other season: drop it from this season's table once the grid settles.
      window.setTimeout(() => void gridCommandApiRef.current?.reload(), 0);
    },
  }), [chooseSeason, choosePlannedSeason, outletContext, t]);
  const { confirmRemoval, dialog: placementMoveDialog } = usePlacementMoveDialog();
  /** The bed change whose placement removal the user confirmed for the save in progress (#3505). */
  const placementRemovalRef = useRef<{ rowId: GridRowId; bedId: number } | null>(null);
  const confirmedPlacementRemoval = (rowId: GridRowId, bedId: number | null | undefined) => (
    placementRemovalRef.current?.rowId === rowId && placementRemovalRef.current.bedId === bedId
      ? { allow_placement_removal: true } : null
  );
  const { api: plantingPlanGridAPI, getRowHarvestOverlaps } = usePlantingPlanGridAPI(
    `${userId}:${activeProjectId}:${activeSeasonId}`,
    plantingPlanWriteHandlers,
  );
  const { confirmGeneration, input: individualGenerationInput, completeGeneration } = useIndividualPlanGeneration(
    `${userId}:${activeProjectId}:${activeSeasonId}:${detailOpen}`,
  );
  const getRowTimingWindowFindings = useCallback(
    (row: PlantingPlanRow | undefined): TimingWindowFinding[] | undefined => (
      !row || row.isNew ? undefined : row.timing_window_findings
    ),
    [],
  );
  const hasTimingWindowFinding = useCallback(
    (row: PlantingPlanRow | undefined, field: keyof typeof TIMING_WINDOW_KINDS_BY_DATE_FIELD): boolean => (
      (getRowTimingWindowFindings(row) ?? []).some((finding) => (
        TIMING_WINDOW_KINDS_BY_DATE_FIELD[field].includes(finding.kind)
      ))
    ),
    [getRowTimingWindowFindings],
  );
  const reloadPlans = useCallback(async (): Promise<void> => {
    await gridCommandApiRef.current?.reload();
  }, []);
  const harvestDateRelease = useHarvestDateRelease({
    save: async (planId, field, value) => {
      const { data } = await plantingPlanGridAPI.patch(planId, { [PLANNED_HARVEST_API_FIELDS[field]]: value });
      const saved = pickHarvestValues(data);
      gridCommandApiRef.current?.applySavedRowValues?.(planId, saved);
      // Once rendered: a row with unsaved input keeps its editors, which need the new dates.
      window.setTimeout(() => gridCommandApiRef.current?.restartRowEdits?.(
        (row) => row.id === planId,
        {
          getValues: (current) => {
            const row = current as PlantingPlanRow;
            const linked = withLinkedHarvestDates({ ...row, ...saved }, cropById.get(row.crop ?? undefined));
            return { ...saved, harvest_date: linked.harvest_date, harvest_end_date: linked.harvest_end_date };
          },
        },
      ), 0);
    },
    onError: (message) => setAreaNotice({ severity: 'error', message }),
    focusCell: (planId, field) => {
      window.setTimeout(() => void gridCommandApiRef.current?.restoreDraftValues?.(planId, {}, field), 0);
    },
  });
  const planNotes = useMemo(() => ({
    fields: PLAN_NOTES_FIELDS,
    canEditRow: canDocumentPlan,
    onSave: async ({ row, value }: { row: PlantingPlanRow; value: string }) => {
      const { data } = await plantingPlanGridAPI.patch(row.id, { notes: value });
      return data as PlantingPlanRow;
    },
    onAttachmentsChanged: async () => {
      await reloadPlans();
    },
  }), [plantingPlanGridAPI, reloadPlans]);
  const loadedDetailRevision = useRef(detailRevision);
  useEffect(() => {
    if (detailRevision === loadedDetailRevision.current) return;
    loadedDetailRevision.current = detailRevision;
    void reloadPlans();
  }, [detailRevision, reloadPlans]);
  const [selectedPlan, setSelectedPlan] = useState<PlantingPlanRow | null>(
    null,
  );
  const [mobileRows, setMobileRows] = useState<PlantingPlanRow[]>([]);
  const desktopOrder = useRef<readonly PlantingPlanRow[]>([]);
  const syncGridRows = useCallback((rows: PlantingPlanRow[], orderedRows: readonly PlantingPlanRow[] = rows) => {
    desktopOrder.current = orderedRows;
    setMobileRows(previous => areRowsSemanticallyEqual(previous, rows) ? previous : rows);
  }, []);
  const getInlinePlanActions = useCallback((row: PlantingPlanRow): EditableDataGridRowAction<PlantingPlanRow>[] => row.carried_over ? [] : [{
    id: "delete",
    label: t("common:actions.delete"),
    icon: <DeleteIcon fontSize="small" />,
    color: "error",
    onClick: (target, helpers) => helpers.delete(target.id),
  }], [t]);
  const [isPlansLoading, setIsPlansLoading] = useState(true);
  // Refreshes after the first load (e.g. after a quick harvest or loss) keep the
  // list in place instead of pushing it down behind the loading placeholder.
  const [hasLoadedPlans, setHasLoadedPlans] = useState(false);
  const [expandedCardIds, setExpandedCardIds] = useState<Set<number | string>>(
    new Set(),
  );
  const [isMobileCreateOpen, setIsMobileCreateOpen] = useState(false);
  const [mobileCreateForm, setMobileCreateForm] = useState<MobileCreateFormState>(
    () => createEmptyMobileCreateForm(),
  );
  const [mobileCreateError, setMobileCreateError] = useState("");
  const [mobileFieldErrors, setMobileFieldErrors] = useState<PlanFormFieldErrors>({});
  /** The phone form as it was when its free area turned out to be unknown (#3468). */
  const [mobileUnknownAreaForm, setMobileUnknownAreaForm] = useState<MobileCreateFormState | null>(null);
  const [mobileInvalidFocusSeq, setMobileInvalidFocusSeq] = useState(0);
  const [mobileBedFocusSeq, setMobileBedFocusSeq] = useState(0);
  const [savingMobile, setSavingMobile] = useState(false);
  const mobileSaveRef = useRef(false);
  const [mobileCreateErrorAction, setMobileCreateErrorAction] = useState<{
    message: string;
    action: ReactNode;
    /** The alert explains a field error and offers to move that date; it goes once the date is fine. */
    isDateMove?: boolean;
  } | null>(null);
  const [mobileDateFocusSeq, setMobileDateFocusSeq] = useState(0);
  const [demandFocusField, setDemandFocusField] = useState<'area_m2' | 'cultivation_type'>();
  const [mobileEditId, setMobileEditId] = useState<number | null>(null);
  const [mobileLastEditedField, setMobileLastEditedField] = useState<
    "area_m2" | "plants_count" | null
  >(null);
  // Explicit rows of the plan being edited or duplicated: they decide its count.
  const [mobileFormRows, setMobileFormRows] = useState<ExplicitRowFields | null>(null);
  // The edit form as opened, to tell which values the user changed.
  const [mobileOpenedForm, setMobileOpenedForm] = useState<MobileCreateFormState | null>(null);
  const [mobileActionMenuAnchor, setMobileActionMenuAnchor] = useState<HTMLElement | null>(null);
  const [mobileActionMenuRow, setMobileActionMenuRow] = useState<PlantingPlanRow | null>(null);
  const [quickHarvest, setQuickHarvest] = useState<{
    plan: HarvestPlanContext;
    initialDate: string;
    returnFocusAnchor: HTMLElement | null;
  } | null>(null);
  const [quickLoss, setQuickLoss] = useState<{
    planId: number;
    initialDate: string;
    planContext: CropLossPlanContext;
    returnFocusAnchor: HTMLElement | null;
  } | null>(null);
  const restoreQuickRecordFocus = useCallback((planId: number, anchor: HTMLElement | null): void => {
    window.requestAnimationFrame(() => {
      if (anchor?.isConnected && anchor.getClientRects().length) {
        anchor.focus({ preventScroll: true });
        return;
      }
      const fallback = document.querySelector<HTMLElement>(
        `[data-id="${planId}"] .${CONTEXT_MENU_INDICATOR_CLASS}`,
      ) ?? document.querySelector<HTMLElement>(`[role="row"][data-id="${planId}"]`);
      fallback?.focus({ preventScroll: true });
    });
  }, []);
  const mobilePrefillHandledRef = useRef(false);
  const {
    resetFromPlan: resetRotationAcceptance,
    getControls: getRotationAcceptanceControls,
    getPayload: getRotationAcceptancePayload,
  } = useRotationAcceptanceDraft();
  const createIntentHandledRef = useRef(false);
  const planIdParamProcessedRef = useRef(false);
  const openMobileEditDialogRef = useRef<((row: PlantingPlanRow) => void) | null>(null);

  // The mobile card list edits notes through the same drawer the desktop grid
  // uses, so it shares the grid's notes editor rather than repeating its state.
  const mobileNotesEditor = useNotesEditor<PlantingPlanRow>({
    rows: mobileRows,
    onSave: async ({ row, value }) => {
      try {
        await plantingPlanAPI.patch(row.id, { notes: value } as PlantingPlan);
        await reloadPlans();
      } catch (error) {
        throw new Error(extractApiErrorMessage(error, t, t("plantingPlans:errors.save"), 'plan_save'), { cause: error });
      }
    },
    onError: setMobileCreateError,
  });

  // Desktop grid and mobile dialog share this so both offer the same fix
  // when a plant-count area cannot be derived for lack of crop spacing.
  const getCropSpacingErrorAction = useCallback((error: unknown, cropId: unknown): ReactNode => {
    if (!isAreaInputSpacingMissingError(error)) {
      return null;
    }
    const crop = crops.find((item) => item.id === Number(cropId));
    const targetCropId = crop ? resolveSpacingEditCropId(crop) : undefined;
    return targetCropId ? <CropSpacingEditAction cropId={targetCropId} /> : null;
  }, [crops]);

  // The planned start of the row saved last, whatever column it was typed in (#2772).
  const lastSubmittedPlantingDateRef = useRef<{ rowId: number; date: string | null } | null>(null);
  // Rows whose rejected planned start gives way to the actual start entered next to it (#2772).
  const rejectedPlannedStartRowsRef = useRef(new Set<GridRowId>());
  const getRecordablePlannedStart = useCallback((error: unknown, row: PlantingPlanRow): string | null => {
    const submitted = lastSubmittedPlantingDateRef.current;
    if (!activeSeason || submitted?.rowId !== row.id || isIndividualPlacement(row)
      || !isPlantingDateOutsideSeasonError(error)) {
      return null;
    }
    return isRecordablePlannedStart(submitted.date, activeSeason.start_date, formatDateToAPI(new Date()))
      ? submitted.date : null;
  }, [activeSeason]);

  // Takes a planned start the season rejected over as the actual one (#2772).
  const recordPlannedStartAsActual = useCallback((row: PlantingPlanRow, date: string): void => {
    setDateMode('combined');
    void gridCommandApiRef.current?.resolveSaveError?.(
      row.id, { actual_field_start_draft: date, planting_date: null },
      isDirectSowingPlan(row) && isSowingColumnVisibleRef.current ? 'sowing_date' : 'planting_date',
    );
  }, [setDateMode]);

  const getGridSaveErrorMessage = useCallback((error: unknown, row: PlantingPlanRow): string | null => {
    if (!activeSeason) return null;
    if (!getRecordablePlannedStart(error, row)) {
      // The rejected value stands under Sowing, so the alert names it that way (#3208).
      return isSowingColumnVisible && isDirectSowingPlan(row) && isPlantingDateOutsideSeasonError(error)
        ? t('plantingPlans:validation.sowingDateOutsideSeason', {
          start: seasonBounds?.startLabel, end: seasonBounds?.endLabel,
        })
        : null;
    }
    const activity = plantingDateActivity(row, crops.find((item) => item.id === row.crop));
    return t(`plantingPlans:validation.plannedStartBeforeSeason.${activity}`, { season: activeSeason.label });
  }, [activeSeason, crops, getRecordablePlannedStart, isSowingColumnVisible, seasonBounds, t]);

  const getGridSaveErrorAction = useCallback(
    (error: unknown, row: PlantingPlanRow): ReactNode => {
      const date = getRecordablePlannedStart(error, row);
      return date
        ? <RecordPlannedStartAction onClick={() => recordPlannedStartAsActual(row, date)} />
        : getCropSpacingErrorAction(error, row.crop);
    },
    [getCropSpacingErrorAction, getRecordablePlannedStart, recordPlannedStartAsActual],
  );

  const showMobileSaveError = (error: unknown): void => {
    const message = extractApiErrorMessage(error, t, t("plantingPlans:errors.save"), 'plan_save');
    setMobileCreateError(message);
    setMobileCreateErrorAction({ message, action: getCropSpacingErrorAction(error, mobileCreateForm.crop) });
  };

  const replacePlantingPlanSearchParams = useCallback((nextParams: URLSearchParams): void => {
    const browserPathname = window.location.pathname;
    if (browserPathname.includes("/app/") && !browserPathname.endsWith(location.pathname)) {
      return;
    }

    const nextSearch = nextParams.toString();
    const currentSearch = location.search.startsWith("?") ? location.search.slice(1) : location.search;
    if (nextSearch === currentSearch) {
      return;
    }

    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : "",
        hash: location.hash,
      },
      { replace: true },
    );
  }, [location.hash, location.pathname, location.search, navigate]);

  useEffect(() => {
    if (isMobile) {
      document.body.classList.add("hide-version-footer");
      // The search row sticks under the app bar, so the app bar has to stick too.
      document.body.classList.add("sticky-app-bar");
    } else {
      document.body.classList.remove("hide-version-footer");
      document.body.classList.remove("sticky-app-bar");
    }
    return () => {
      document.body.classList.remove("hide-version-footer");
      document.body.classList.remove("sticky-app-bar");
    };
  }, [isMobile]);

  useCommandContextTag("plans");

  useEffect(() => {
    if (detailOpen) return;
    const handleAltT = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== "t" && event.key !== "T") return;
      if (isMobile) return;
      if (isTypingInEditableElement(document.activeElement)) return;
      event.preventDefault();
      gridCommandApiRef.current?.focusTable();
    };
    window.addEventListener("keydown", handleAltT);
    return () => window.removeEventListener("keydown", handleAltT);
  }, [detailOpen, isMobile]);

  // Track which field was last edited (for determining API payload)
  const lastEditedFieldRef = useRef<"area_m2" | "plants_count" | null>(null);
  const lastSubmittedAreaFieldRef = useRef<"area_m2" | "plants_count">("area_m2");
  // Same idea for the linked Aussaattermin/Pflanztermin/Erntebeginn: only planting_date
  // is persisted, so mapToApiData recomputes it from the edited date itself rather
  // than trusting the grid's own row assembly for the edited field — MUI's
  // internal row-edit-state replay doesn't reliably keep a derived sibling
  // field in sync when both columns carry their own preProcessEditCellProps
  // (confirmed via trace: the sibling revalidation pass it triggers on every
  // keystroke re-asserts a stale snapshot of the other field's value).
  const lastEditedDateFieldRef = useRef<{ rowId: GridRowId; field: LinkedDateField } | null>(null);
  const forgetEditedValues = useCallback((): void => {
    lastEditedDateFieldRef.current = null;
    lastEditedFieldRef.current = null;
    pickedPlanningTypeRowRef.current = null;
    setLinkedPartnerHighlight(null);
  }, []);
  /** The row whose planning type was chosen since its crop last changed (#3227). */
  const pickedPlanningTypeRowRef = useRef<GridRowId | null>(null);
  // Set for the duration of a programmatic setEditCellValue call that
  // live-carries a coupled partner field (see applyLinkedAreaPlantsValue /
  // applyLinkedDateValue below). setEditCellValue re-runs that field's own
  // preProcessEditCellProps exactly like a real keystroke would, so without
  // this guard the carried-along update would itself look like the user
  // edited the partner and incorrectly steal lastEditedFieldRef /
  // lastEditedDateFieldRef from the field the user actually typed into.
  const linkedPartnerUpdateInProgressRef = useRef(false);
  // Which coupled-field cell currently shows the "just carried along live"
  // highlight (components/data-grid/styles.ts's ofp-cell-linked-highlight).
  // Cleared on every real edit to a coupled field (see the preProcessEditCellProps
  // below) and implicitly hidden once the row leaves edit mode, since the
  // cellClassName checks below also require api.getCellMode === 'edit'.
  const [linkedPartnerHighlight, setLinkedPartnerHighlight] = useState<
    { rowId: GridRowId; fields: readonly string[] } | null
  >(null);
  const areaSuggestion = useAreaSuggestion(measurements.system);
  // Assigned below, where the bed's capacity can be asked for.
  const followAreaSuggestionRef = useRef<(rowId: GridRowId) => void>(() => {});
  const {
    areaValidationDialog,
    setAreaValidationDialog,
    areaValidationDialogRef,
    suppressAreaValidationSaveRef,
    clearAreaValidationCloseTimer,
    openAreaValidationDialog,
    closeAreaValidationDialog,
  } = useAreaValidationDialog();

  // The server marks a kept assignment to an area removed in the selected
  // season; a draft that has since picked an offered bed is no longer
  // historical (#2130).
  const getHistoricalAreaKind = useCallback((row: PlantingPlanRow): HistoricalAreaKind | null => {
    if (!row.historical_area) return null;
    const bedId = resolveBedCellValue(row.bed, row);
    if (bedId) return bedPickerOptionsById.has(bedId) ? null : "bed";
    return row.parcel ? "field" : row.site ? "location" : null;
  }, [bedPickerOptionsById]);

  const markHistoricalArea = useCallback((label: string, row: PlantingPlanRow): string => {
    const kind = getHistoricalAreaKind(row);
    return kind && label !== "—" ? `${label} ${t(`plantingPlans:historicalAreaSuffix.${kind}`)}` : label;
  }, [getHistoricalAreaKind, t]);

  // The area's label without the removal suffix; getBedLabelForRow adds it.
  const getBedAreaLabel = useCallback(
    (row: PlantingPlanRow): string => {
      const bedId = resolveBedCellValue(row.bed, row);
      const linkedBed = bedById.get(bedId);
      const linkedField = linkedBed ? fieldById.get(linkedBed.field) : undefined;
      const locationName = linkedField
        ? locationById.get(linkedField.location)?.name
        : toOptionalString(row.location_name);
      // A removed area offers no capacity in this season, so its size is left out.
      const historical = getHistoricalAreaKind(row) !== null;

      if (linkedBed) {
        return buildBedDisplayLabel(
          locationName,
          linkedBed.field_name ?? linkedField?.name ?? toOptionalString(row.field_name),
          linkedBed.name,
          historical ? null : toNumericValue(linkedBed.area_sqm),
          hasMultipleLocationsWithBeds,
          measurements,
        );
      }

      return buildBedDisplayLabel(
        toOptionalString(row.location_name),
        toOptionalString(row.field_name),
        toOptionalString(row.bed_name),
        null,
        hasMultipleLocationsWithBeds,
        measurements,
      );
    },
    [
      bedById,
      fieldById,
      getHistoricalAreaKind,
      hasMultipleLocationsWithBeds,
      locationById,
      measurements,
    ],
  );

  const getBedLabelForRow = useCallback(
    (row: PlantingPlanRow | null | undefined): string => (
      row ? markHistoricalArea(getBedAreaLabel(row), row) : "—"
    ),
    [getBedAreaLabel, markHistoricalArea],
  );

  const getBedPath = useCallback((row: PlantingPlanRow) => ({
    ...(bedPickerOptionsById.get(resolveBedCellValue(row.bed, row)) ?? {
      locationName: toOptionalString(row.location_name) ?? toOptionalString(row.site_name) ?? "",
      fieldName: toOptionalString(row.field_name) ?? "",
      name: toOptionalString(row.bed_name) ?? "",
    }),
    historical: getHistoricalAreaKind(row),
  }), [bedPickerOptionsById, getHistoricalAreaKind]);

  const getGridBedLabel = useCallback((row: PlantingPlanRow | null | undefined): string => {
    if (!row) return "—";
    if (row.site) return locationById.get(row.site)?.name ?? row.site_name ?? '—';
    const { locationName, fieldName, name } = getBedPath(row);
    return [locationName, fieldName, name].filter(Boolean).join(BED_PATH_SEPARATOR) || "—";
  }, [getBedPath, locationById]);

  // A copy is a new plan, so it starts unassigned instead of reusing a removed bed.
  const duplicateWithoutRemovedArea = useCallback((row: PlantingPlanRow): PlantingPlanRow => {
    // Only the planting date is copied, so a fixed harvest date gives way to the calculated one (#3212).
    const copy = withLinkedHarvestDates(
      { ...duplicatePlanRow(row), historical_area: false }, cropById.get(row.crop ?? undefined),
    );
    return getHistoricalAreaKind(row) ? {
      ...copy, bed: 0, bed_name: "", field_id: undefined, field_name: undefined,
      location_id: undefined, location_name: undefined,
    } : copy;
  }, [cropById, getHistoricalAreaKind]);

  /** The stored planting date: from the linked date entered last in this row, else as it stands. */
  const getPlantingDateToSave = useCallback((row: PlantingPlanRow, crop: Crop | undefined): string | null => {
    const planting = toIsoDateString(row.planting_date);
    const source = lastEditedDateFieldRef.current?.rowId === row.id ? lastEditedDateFieldRef.current.field : null;
    if (source === 'harvest_date') {
      const harvestStart = toIsoDateString(toGridDateValue(row.harvest_date, uiLanguage));
      return harvestStart && isHarvestStartLinked(row, crop)
        ? getPlantingDateFromHarvestStart(harvestStart, row, crop) : planting;
    }
    const sowing = toIsoDateString(row.sowing_date);
    return sowing && !getExplicitPropagationStart(row, crop) && source === 'sowing_date'
      && row.cultivation_type !== PURCHASED_TRANSPLANT
      ? getPlantingDateFromSowingDate(sowing, row, crop) : planting;
  }, [uiLanguage]);

  /** The planting date a row held before its editor's text became unreadable. */
  const readablePlantingDateRef = useRef(new Map<GridRowId, string | null>());
  /** The planting date the row is saved with, on which its bed's width is read (#2362). */
  const getBedMetresPlanDate = useCallback((row: PlantingPlanRow): string | null => {
    // While a typed date is not readable, the last readable one stays (#3376).
    const unreadable = (value: unknown) => hasInvalidDateText(value, uiLanguage);
    const date = unreadable(row.planting_date)
      ? readablePlantingDateRef.current.get(row.id) ?? null
      : unreadable(row.sowing_date) || unreadable(row.harvest_date)
        ? toIsoDateString(row.planting_date)
        : getPlantingDateToSave(row, cropById.get(row.crop ?? undefined));
    // A planned start the season rejects is dropped on save (#2772); a half-typed one is no date.
    const dropped = rejectedPlannedStartRowsRef.current.has(row.id) && !isPlantingDateWithinSeason(date);
    return date && ISO_DATE_RE.test(date) && !dropped ? date : null;
  }, [cropById, getPlantingDateToSave, isPlantingDateWithinSeason, uiLanguage]);

  const projectDefaultBedWidthM = activeProjectMembership?.project_default_bed_width_m;
  const getBedMetresWidth = useCallback((row: PlantingPlanRow): BedMetresWidth => resolveBedMetresWidth(
    {
      bedId: resolveBedCellValue(row.bed, row) || null,
      planDate: getBedMetresPlanDate(row),
      savedBedId: row.bed_width_bed_id,
      savedPlanDate: row.bed_width_date,
      savedBedWidthM: row.bed_width_m,
    },
    (bedId) => {
      const bed = bedById.get(bedId);
      return bed && {
        widthM: toNumericValue(bed.width_m),
        viewDate: bed.geometry?.as_of,
        history: bed.geometry?.width_history,
      };
    },
    projectDefaultBedWidthM,
  ), [bedById, getBedMetresPlanDate, projectDefaultBedWidthM]);
  const getRowBedMetres = useCallback((row: PlantingPlanRow): number | null => {
    const width = getBedMetresWidth(row);
    if (width.kind === "unavailable") return null;
    // The area as typed in an open row; "max" is only resolved on save.
    const area = derivePlanAreaSqm(
      { ...row, area_m2: toAreaNumericValue(row.area_m2, numberLocale) ?? undefined },
      planPlantDensity(findPlanCrop(crops, String(row.crop ?? "")), row.growing_method),
    );
    return bedMetresFromArea(area, width.widthM);
  }, [crops, getBedMetresWidth, numberLocale]);

  const applyBedSelection = useCallback(
    async (
      rowId: GridRowId,
      row: PlantingPlanRow,
      nextBedId: number,
      freeAreaSqm: number | null,
    ): Promise<boolean> => {
      // The cell's row lacks what was entered since it rendered.
      let draft = row;
      if (row.isNew) {
        await gridCommandApiRef.current?.setEditCellValues?.(rowId, (current) => {
          draft = current as PlantingPlanRow;
          return {};
        });
      }
      const suggestsArea = Boolean(draft.isNew)
        && (draft.area_m2 === undefined || draft.area_m2 === null || areaSuggestion.isSuggestion(draft));
      const changingFromIndividual = Boolean(draft.isNew && isIndividualPlacement(draft));
      if (changingFromIndividual) lastEditedFieldRef.current = null;
      // A recalculation still under way belongs to the previous bed.
      areaSuggestion.startRequest(rowId);
      // Only the hierarchy fields the selection actually changes are written
      // back. `normalizeSelectionAfterBedChange` returns a whole row, and
      // handing that to the grid would push every other field of a
      // render-time snapshot back into the row — overwriting newer draft
      // edits, and feeding raw ISO date strings into the edit session of the
      // date columns, which MUI only accepts as `Date` objects.
      const { location_id, field_id, bed } = normalizeSelectionAfterBedChange(
        draft,
        nextBedId,
        fields,
        beds,
      );
      // A new row takes the area that is still free in its period, so the
      // save check accepts the picked bed; with nothing free,
      // the area stays empty.
      const suggestion = suggestsArea ? areaSuggestion.suggest(
        draft,
        freeAreaSqm ?? bedById.get(nextBedId)?.area_sqm,
        planPlantDensity(cropById.get(draft.crop ?? undefined), draft.growing_method),
      ) : undefined;
      if (suggestion?.area_m2 !== undefined) lastEditedFieldRef.current = "area_m2";

      // The suggestion is not an entry of the user's.
      linkedPartnerUpdateInProgressRef.current = Boolean(draft.isNew);
      try {
        const applied = await gridCommandApiRef.current?.applyDialogEditValues(rowId, {
          location_id,
          field_id,
          bed,
          ...(draft.isNew ? { placement_mode: 'area', parcel: null, site: null } : {}),
          ...(changingFromIndividual ? { plants_count: undefined } : {}),
          // The stored assessment belongs to the saved bed. The save response
          // supplies a new assessment, and a draft has none until it is saved.
          rotation_status: undefined,
          rotation_findings: undefined,
          ...suggestion,
        }) ?? false;
        // Written again one by one: the editors can lose one of two values set at once.
        if (suggestion) await gridCommandApiRef.current?.setEditCellValues?.(rowId, () => suggestion);
        return applied;
      } finally {
        linkedPartnerUpdateInProgressRef.current = false;
      }
    },
    [areaSuggestion, bedById, beds, cropById, fields],
  );

  const applyIndividualSelection = useCallback(async (rowId: GridRowId, parent: PlacementParent): Promise<boolean> => {
    const bed = parent.kind === 'bed' ? bedById.get(parent.id) : undefined;
    const field = parent.kind === 'location' ? undefined : fieldById.get(parent.kind === 'bed' ? bed?.field ?? -1 : parent.id);
    const locationId = parent.kind === 'location' ? parent.id : field?.location;
    if (locationId === undefined) return false;
    lastEditedFieldRef.current = null;
    return gridCommandApiRef.current?.applyDialogEditValues(rowId, {
      ...placementParentFields(parent), field_id: field?.id, location_id: locationId,
      field_name: field?.name, location_name: locationById.get(locationId)?.name, bed_name: bed?.name ?? '',
      area_m2: undefined, area_usage_sqm: undefined, plants_count: undefined,
      rotation_status: undefined, rotation_findings: undefined,
    }) ?? false;
  }, [bedById, fieldById, locationById]);

  const exactIndividualCount = (value: unknown) => {
    const count = toAreaNumericValue(value, numberLocale);
    return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : null;
  };

  // A change of crop, cultivation or planning type can lock or unlock a date cell, for a direct
  // sowing (#3208) or the harvest start (#3212), and brings its own durations and, with the crop
  // or growing method, its own spacing (#3227). What was entered last stays and the calculated
  // values follow; only a changed lock starts the edit session again.
  const syncDependentEditCells = useCallback((before: PlantingPlanRow, change: PlanValueChange): void => {
    const cropOf = (row: PlantingPlanRow) => cropById.get(row.crop ?? undefined);
    const linkedDatesOf = (row: PlantingPlanRow): Partial<PlantingPlanRow> => {
      const planting = getPlantingDateToSave(row, cropOf(row));
      if (!isHarvestStartLinked(row, cropOf(row))) {
        return isHarvestStartLinked(before, cropOf(before)) ? { harvest_date: null, harvest_end_date: null } : {};
      }
      const { harvest_date, harvest_end_date } = withLinkedHarvestDates({ ...row, planting_date: planting }, cropOf(row));
      return { planting_date: planting, harvest_date, harvest_end_date };
    };
    const movedDatesOf = (row: PlantingPlanRow): Partial<PlantingPlanRow> => {
      const dates = linkedDatesOf(row);
      const sowing = getExplicitPropagationStart(row, cropOf(row))
        ? null : getPlanSowingSchedule({ ...row, ...dates }, cropOf(row))?.sowingDate;
      return Object.fromEntries(Object.entries(sowing ? { ...dates, sowing_date: sowing } : dates)
        .filter(([field, value]) => toIsoDateString(value) !== toIsoDateString(row[field as LinkedDateField])));
    };
    // Individual plants and explicit rows count for themselves, a direct area layout too.
    const movedAreaOf = (row: PlantingPlanRow): Partial<PlantingPlanRow> => {
      if (change === "planningType" || isIndividualPlacement(row) || hasExplicitRows(row)
        || (isDirectAreaPlacement(row) && row.layout)) return {};
      const linked = getLinkedAreaOrPlants(row, cropOf(row), lastEditedFieldRef.current ?? "area_m2", numberLocale);
      const moved = Object.fromEntries(Object.entries(linked).filter(([field, value]) => (
        value !== toAreaNumericValue(row[field as AreaPlantsField], numberLocale)
      ))) as Partial<PlantingPlanRow>;
      return moved;
    };
    if (change === "crop") pickedPlanningTypeRowRef.current = null;
    window.setTimeout(async () => {
      let shown = before;
      linkedPartnerUpdateInProgressRef.current = true;
      try {
        // Another crop brings its own default planning type, so a picked one goes (#2395).
        if (change === "crop") {
          await gridCommandApiRef.current?.setEditCellValues?.(before.id, () => ({ planning_type: "" as PlanningType }));
        }
        const grid = gridCommandApiRef.current;
        grid?.restartRowEdits?.(
          (current) => {
            const row = current as PlantingPlanRow;
            if (row.id !== before.id) return false;
            // The cells still show what they held before this change.
            shown = row;
            const lockedDatesOf = (plan: PlantingPlanRow): string => [
              isHarvestStartLinked(plan, cropOf(plan)), isDirectSowingPlan(plan),
              getPlanDateReadOnlyReason(plan, 'sowing_date', 'planned', true, cropOf(plan)) === null,
            ].join();
            return lockedDatesOf(row) !== lockedDatesOf(before)
              // Its planting date has no editor to write into.
              || (isDirectSowingPlan(row) && 'planting_date' in movedDatesOf(row));
          },
          { keepFocus: true, getValues: (row) => linkedDatesOf(row as PlantingPlanRow) },
        );
        let next = shown;
        await grid?.setEditCellValues?.(before.id, (current) => {
          const row = current as PlantingPlanRow;
          const moved = { ...movedDatesOf(row), ...movedAreaOf(row) };
          next = { ...row, ...linkedDatesOf(row), ...moved };
          return moved;
        });
        const shownEnd = withLinkedHarvestDates({ ...before, planting_date: shown.planting_date }, cropOf(before));
        const shownRow = { ...shown, harvest_end_date: shownEnd.harvest_end_date };
        const fields = RECALCULATED_FIELDS.filter((field) => {
          const value = toShownValue(next, field, numberLocale);
          return value !== null && value !== toShownValue(shownRow, field, numberLocale);
        });
        setLinkedPartnerHighlight(fields.length > 0
          ? { rowId: before.id, fields: fields.includes("area_m2") ? [...fields, "bed_metres"] : fields } : null);
      } finally {
        linkedPartnerUpdateInProgressRef.current = false;
      }
      // Another crop or method can bring another growing period.
      followAreaSuggestionRef.current(before.id);
    }, 0);
  }, [cropById, getPlantingDateToSave, numberLocale]);

  const generateIndividualPositions = (
    parent: PlacementParent, crop: Crop, date: string, countValue: unknown,
    growingMethod: PlanGrowingMethodValue, cultivationType: PlanCultivationType | '' | null | undefined,
  ) => {
    const bed = parent.kind === 'bed' ? bedById.get(parent.id) : undefined;
    const field = parent.kind === 'location' ? undefined : fieldById.get(parent.kind === 'bed' ? bed?.field ?? -1 : parent.id);
    const location = locationById.get(parent.kind === 'location' ? parent.id : field?.location ?? -1);
    const dimensions = parcelMeters((parent.kind === 'bed' ? bed : parent.kind === 'location' ? location : field) ?? {});
    if (location?.id === undefined || !dimensions) {
      setAreaNotice({ severity: 'warning', message: t('fields:individualPlants.dimensionsRequired') });
      return Promise.resolve(null);
    }
    const text = typeof countValue === 'string' ? countValue.trim() : '';
    const count = text && (text.toLowerCase() === 'max' || isAutoAreaRequest(text, t('plantingPlans:placeholders.maxKeyword')))
      ? 'max' : toAreaNumericValue(countValue, numberLocale);
    return confirmGeneration({ parent, location: { ...location, id: location.id }, fields: fields.filter(field => field.location === location.id),
      beds, crop, growingMethod, cultivationType, date, dimensions, count });
  };

  const saveRotationAcceptance = useCallback(async (id: number, accepted: boolean): Promise<void> => {
    const { data } = await plantingPlanAPI.patch(id, { rotation_conflict_accepted: accepted });
    gridCommandApiRef.current?.applySavedRowValues?.(id, {
      rotation_conflict_accepted: data.rotation_conflict_accepted,
      rotation_conflict_accepted_at: data.rotation_conflict_accepted_at,
      rotation_conflict_accepted_by_user: data.rotation_conflict_accepted_by_user,
      rotation_status: data.rotation_status,
      rotation_findings: data.rotation_findings,
    });
  }, []);

  /**
   * Check for cropId or bedId parameter in URL and set as initial values
   */
  const [initialSelection] = useState(() => {
    const cropIdParam = searchParams.get("cropId");
    const bedIdParam = searchParams.get("bedId");
    let cropId: number | null = null;
    let bedId: number | null = null;

    if (cropIdParam) {
      const parsedCropId = parseInt(cropIdParam, 10);
      if (!isNaN(parsedCropId)) {
        cropId = parsedCropId;
      }
    }

    if (bedIdParam) {
      const parsedBedId = parseInt(bedIdParam, 10);
      if (!isNaN(parsedBedId)) {
        bedId = parsedBedId;
      }
    }

    return { cropId, bedId };
  });

  useEffect(() => {
    if (urlParamProcessedRef.current) {
      return;
    }

    const newParams = new URLSearchParams(searchParams);
    let hasChanges = false;

    if (initialSelection.cropId !== null) {
      newParams.delete("cropId");
      hasChanges = true;
    }

    if (initialSelection.bedId !== null) {
      newParams.delete("bedId");
      hasChanges = true;
    }

    if (hasChanges) {
      replacePlantingPlanSearchParams(newParams);
    }

    urlParamProcessedRef.current = true;
  }, [initialSelection, replacePlantingPlanSearchParams, searchParams]);

  /**
   * Define columns for the Data Grid with inline editing
   * Recalculates when crops or beds change to update dropdown options
   */
  const commands = useMemo<CommandSpec[]>(
    () => detailOpen ? [] : [
      {
        id: "plans.focusSearch",
        label: t("plantingPlans:commands.focusSearch"),
        group: 'navigation',
        keywords: keywordList(t, "plantingPlans:commands.keywords.search"),
        shortcutHint: "/",
        keys: { key: "/" },
        contextTags: ["plans"],
        isEnabled: () => searchInputRef.current !== null,
        action: () => searchInputRef.current?.focus(),
      },
      {
        id: "plans.edit",
        label: t("plantingPlans:commands.edit"),
        group: 'navigation',
        keywords: keywordList(t, "plantingPlans:commands.keywords.edit"),
        shortcutHint: "Alt+E",
        keys: { alt: true, key: "e" },
        contextTags: ["plans"],
        isEnabled: () => selectedPlan !== null,
        action: () => gridCommandApiRef.current?.editSelectedRow(),
      },
      {
        id: "plans.delete",
        label: t("plantingPlans:commands.delete"),
        group: 'navigation',
        keywords: keywordList(t, "plantingPlans:commands.keywords.delete"),
        shortcutHint: "Entf",
        keys: { key: "Delete" },
        contextTags: ["plans"],
        isEnabled: () => selectedPlan !== null,
        action: () => gridCommandApiRef.current?.deleteSelectedRow(),
      },
    ],
    [detailOpen, selectedPlan, t],
  );

  useRegisterCommands("plans-page", commands);

  const formatDateForDisplay = useCallback((value?: string | null): string => {
    if (!value) {
      return "—";
    }
    return formatCalendarDate(value, { language: uiLanguage });
  }, [uiLanguage]);

  /** Why bed metres are assumed or missing; empty for a recorded bed width. */
  const getBedMetresHint = useCallback((width: BedMetresWidth): string => {
    if (width.kind !== "unavailable") {
      return width.kind === "bed" ? "" : t("plantingPlans:bedMetres.width.assumed", {
        width: measurements.number(width.widthM, "length", { maximumFractionDigits: 2 }),
        unit: measurements.unit("length"),
      });
    }
    return width.reason === "widthRecordedLater"
      ? t("plantingPlans:bedMetres.unavailable.widthRecordedLater", { date: formatDateForDisplay(width.recordedFrom) })
      : t(`plantingPlans:bedMetres.unavailable.${width.reason}`);
  }, [formatDateForDisplay, measurements, t]);

  const getRowSowingSchedule = useCallback(
    (row: PlantingPlanRow) => getPlanSowingSchedule(row, cropById.get(row.crop ?? undefined)),
    [cropById],
  );

  const getColumnDates = useMemo(() => createPlanColumnDateReader(cropById), [cropById]);
  const displayDateMode = isMobile ? 'planned' : dateMode;
  const previousDateModeRef = useRef(displayDateMode);
  useEffect(() => {
    if (previousDateModeRef.current === displayDateMode) return;
    previousDateModeRef.current = displayDateMode;
    // Another view can make cells of an open row editable (#3251). Deferred, as for the columns above.
    window.setTimeout(() => gridCommandApiRef.current?.restartRowEdits?.(
      () => true, { onlyMissingEditors: true },
    ), 0);
  }, [displayDateMode]);
  // A date-mode change can move a row out of the grid's rendered window or
  // replace its cell renderer while a planned row draft is open.
  const actualDateDraftState = useMemo<{
    key: string; drafts: ActualPlanDateDrafts; fieldStartColumns: Map<GridRowId, PlantingPlanDateColumn>;
  }>(() => ({
    key: `${userId}:${activeProjectId}:${activeSeasonId}`,
    drafts: new Map(),
    fieldStartColumns: new Map(),
  }), [userId, activeProjectId, activeSeasonId]);
  // A typed actual start follows its date when another column takes it over (#3208).
  const moveFieldStartDraft = useCallback((id: GridRowId, row: PlantingPlanRow): void => {
    const { drafts, fieldStartColumns } = actualDateDraftState;
    const column = isSowingColumnVisible && isDirectSowingPlan(row) ? 'sowing_date' : 'planting_date';
    const previous = fieldStartColumns.get(id);
    fieldStartColumns.set(id, column);
    if (!previous || previous === column) return;
    const draft = drafts.get(buildDialogEditCellKey(id, previous));
    if (!draft) return;
    drafts.delete(buildDialogEditCellKey(id, previous));
    drafts.set(buildDialogEditCellKey(id, column), draft);
  }, [actualDateDraftState, isSowingColumnVisible]);
  const getDisplayedDate = useCallback((row: PlantingPlanRow, field: PlantingPlanDateColumn) => (
    displayedPlanDate(getColumnDates(row, field), displayDateMode)
  ), [displayDateMode, getColumnDates]);
  const applySavedActualDates = useCallback((id: number, dates: Partial<PlantingPlan>) => {
    gridCommandApiRef.current?.applySavedRowValues?.(id, dates);
  }, []);
  const saveActualDate = useCallback(async (id: number, dates: PlantingPlanDateComparison, value: string | null) => {
    const { activity, occurrenceYear } = dates;
    if (occurrenceYear !== undefined && activeSeasonId) {
      const field = activity === 'harvestStart' ? 'start_date' : 'end_date';
      const { data } = await plantingPlanAPI.saveHarvestActualDates(id, activeSeasonId, {
        year: occurrenceYear, [field]: value,
      });
      applySavedActualDates(id, data);
      if (data.harvest_actual_occurrences?.length === 0) await reloadPlans();
      return;
    }
    const field = ACTUAL_DATE_FIELDS[activity];
    const { data } = await plantingPlanGridAPI.patch(id, { [field]: value });
    applySavedActualDates(id, {
      [field]: data[field], seasonal_harvest: data.seasonal_harvest,
      harvest_actual_occurrences: data.harvest_actual_occurrences,
    });
  }, [activeSeasonId, applySavedActualDates, plantingPlanGridAPI, reloadPlans]);

  // "Use as planned date" for a date no one has reached yet (#3205). Null where the Planned
  // view has no date of its own to edit: the harvest follows the planting date there.
  const getUseAsPlannedDate = useCallback((
    row: PlantingPlanRow, field: PlantingPlanDateColumn, dates: PlantingPlanDateComparison, value: string,
  ): (() => void) | null => {
    const crop = cropById.get(row.crop ?? undefined);
    if ((field !== 'sowing_date' && field !== 'planting_date')
      || getPlanDateReadOnlyReason(row, field, 'planned', Boolean(activeSeasonId), crop, isSowingColumnVisible)) {
      return null;
    }
    const planned = plannedDatesFromColumn(row, field, value, crop);
    // A stored actual date that is itself still ahead moves over too; a past one stays.
    const storedFuture = isFutureActualDate(dates.actual, formatDateToAPI(new Date()));
    const cleared = !storedFuture ? {} : row.isNew
      ? { actual_field_start_draft: null }
      : { actual_date_clear_draft: ACTUAL_DATE_FIELDS[dates.activity] };
    const applyPlanned = async () => {
      // Rendered first, so the grid applies the values under the Planned view's rules.
      flushSync(() => setDateMode('planned'));
      const moved = 'planned_propagation_start_date' in planned ? { propagation_start_moved_draft: true } : {};
      // The columns may have changed while the offer stood.
      const focusField = field === 'planting_date' && isDirectSowingPlan(row) && isSowingColumnVisibleRef.current
        ? 'sowing_date' : field;
      // The calculated harvest end has no editor, so its cell only follows a changed row value.
      const { harvest_end_date } = withLinkedHarvestDates({ ...row, ...planned }, crop);
      await gridCommandApiRef.current?.resolveSaveError?.(
        row.id, { ...planned, ...moved, ...cleared, harvest_end_date }, focusField,
      );
    };
    return () => { void applyPlanned(); };
  }, [activeSeasonId, cropById, isSowingColumnVisible, setDateMode]);
  const futureActualDateAlert = useMemo<FutureActualDateAlert>(() => ({
    show: (message, action) => gridCommandApiRef.current?.showEditError?.(message, action),
    clear: message => gridCommandApiRef.current?.clearEditError?.(message),
    focusAction: () => gridCommandApiRef.current?.focusEditErrorAction?.(),
  }), []);

  const getMissingHarvestTooltipText = useCallback((row: PlantingPlanRow, field: 'harvest_date' | 'harvest_end_date') => {
    const crop = cropById.get(row.crop ?? undefined);
    const key = getMissingPlannedHarvestReason(row, field, crop);
    return t(`plantingPlans:tooltips.${key}`);
  }, [cropById, t]);

  const getRowMissingGrowthDurationType = useCallback((row: PlantingPlanRow) => {
    const crop = cropById.get(row.crop ?? undefined);
    return missingGrowthDurationType(row, crop);
  }, [cropById]);
  /** The note on a harvest start calculated with the other cultivation type's growth duration (#3500). */
  const getGrowthDurationNote = useCallback((row: PlantingPlanRow): string | undefined => {
    const missingType = getRowMissingGrowthDurationType(row);
    return missingType ? t(`plantingPlans:growthDurationNote.${missingType}`) : undefined;
  }, [getRowMissingGrowthDurationType, t]);

  const getExpectedHarvestBlockerReason = useCallback(
    (row: PlantingPlanLockRow) => formatExpectedHarvestBlockers(row.expected_harvest, tYieldOverview),
    [tYieldOverview],
  );

  const getDateReadOnlyReason = useCallback((row: PlantingPlanRow, field: string): string | null | undefined => {
    if (!PLANTING_PLAN_DATE_COLUMNS.includes(field as PlantingPlanDateColumn)) return undefined;
    const dateField = field as PlantingPlanDateColumn;
    const crop = cropById.get(row.crop ?? undefined);
    const detail = resolvePlantingPlanCellLock({
      row,
      field: dateField,
      t,
      dateMode: displayDateMode,
      hasActiveSeason: Boolean(activeSeasonId),
      crop,
      sowingColumnVisible: isSowingColumnVisible,
      hasPlannedHarvestDate: (targetRow, harvestField) => Boolean(getColumnDates(targetRow as PlantingPlanRow, harvestField).planned),
      hasActualHarvestDate: (targetRow, harvestField) => Boolean(getColumnDates(targetRow as PlantingPlanRow, harvestField).actual),
      getPlannedHarvestDatesCount: (targetRow, harvestField) => {
        const list = getColumnDates(targetRow as PlantingPlanRow, harvestField).plannedDates;
        return list ? list.length : null;
      },
      getMissingHarvestReasonText: (targetRow, harvestField) => getMissingHarvestTooltipText(targetRow as PlantingPlanRow, harvestField),
      getBedMetresReadOnlyReason: () => null,
      getExpectedHarvestReasonText: () => null,
    });
    return detail?.reason ?? null;
  }, [activeSeasonId, cropById, displayDateMode, getColumnDates, getMissingHarvestTooltipText, isSowingColumnVisible, t]);
  const isActualDateEditor = useCallback((row: PlantingPlanRow, field: string) =>
    displayDateMode !== 'planned' && getDateReadOnlyReason(row, field) === null,
  [displayDateMode, getDateReadOnlyReason]);

  const renderDateCell = useCallback((
    params: GridRenderCellParams<PlantingPlanRow>,
    renderPlanned: (comparison: ReactNode, row: PlantingPlanRow, markComparison: boolean) => ReactNode,
  ) => {
    const field = params.field as PlantingPlanDateColumn;
    const isEditing = params.api?.getRowMode?.(params.id) === 'edit';
    const getCurrentRow = () => isEditing
      ? params.api.getRowWithUpdatedValues(params.id, field) as PlantingPlanRow : params.row;
    // The calculated harvest end follows the dates being edited (#3212).
    const row = isEditing && field === 'harvest_end_date' && (displayDateMode === 'planned' || params.row.isNew)
      ? withLinkedHarvestDates(getCurrentRow(), cropById.get(getCurrentRow().crop ?? undefined)) : getCurrentRow();
    if (field === 'sowing_date' || field === 'planting_date') moveFieldStartDraft(params.id, row);
    const dates = getColumnDates(row, field);
    const crop = cropById.get(row.crop ?? undefined);
    // A direct sowing has one date, shown under Sowing while that column is visible (#3208).
    if (field === 'planting_date' && isSowingColumnVisible && isDirectSowingPlan(row)) {
      const explanation = t('plantingPlans:tooltips.directSowingUnderSowing');
      const lockReason = getDateReadOnlyReason(row, field);
      return (
        <FullCellTooltip describeChild cellHasFocus={params.hasFocus} title={
          <Stack component="span" spacing={0.5}>
            <Typography component="span" variant="inherit">{explanation}</Typography>
            {lockReason && lockReason !== explanation
              && <Typography component="span" variant="inherit">{lockReason}</Typography>}
          </Stack>
        }>
          <CellHint marked>—</CellHint>
        </FullCellTooltip>
      );
    }
    const reasonCode = getPlanDateReadOnlyReason(
      row, field, displayDateMode, Boolean(activeSeasonId), crop, isSowingColumnVisible,
    );
    const readOnlyReason = getDateReadOnlyReason(row, field);
    const tooltipReadOnlyReason = reasonCode === 'noPlannedHarvest' || typeof readOnlyReason !== 'string'
      ? null : readOnlyReason;
    const editable = isActualDateEditor(row, field);
    const showsActual = displayDateMode === 'actual' || (displayDateMode === 'combined' && Boolean(dates.actual));
    // Only facts the shown date does not already tell get a tooltip (#2373);
    // a locked cell keeps its reason, marked by its grey background.
    const informative = !showsActual && hasInformativeDateComparison(dates, 'planned');
    const comparison = informative || tooltipReadOnlyReason
      ? <DateComparisonTooltipText dates={dates} readOnlyReason={tooltipReadOnlyReason} /> : null;
    const cell = showsActual
      ? <RecordedPlanDateCell dates={dates} hasFocus={params.hasFocus} readOnlyReason={tooltipReadOnlyReason} />
      : displayDateMode === 'planned' && showsActualOnlyHint(dates, reasonCode)
        ? <ActualOnlyPlanDateCell dates={dates} hasFocus={params.hasFocus} readOnlyReason={tooltipReadOnlyReason} />
        : renderPlanned(comparison, row, informative && !readOnlyReason);
    return editable ? <ActualPlanDateCell key={actualDateDraftState.key}
      params={params} drafts={actualDateDraftState.drafts}
      getEditDates={() => getColumnDates(getCurrentRow(), field)}
      getUseAsPlanned={(editedDates, value) => getUseAsPlannedDate(getCurrentRow(), field, editedDates, value)}
      futureAlert={futureActualDateAlert}
      onSaveActual={async (editedDates, value) => {
        // A planned start the season rejects is dropped once the actual start is entered (#2772);
        // a valid planned date stays independent of it (#2371). The typed value still sits in the
        // row's edit state, so the drop is applied when the row is saved.
        const holdsFieldStart = field === 'planting_date'
          || (field === 'sowing_date' && isDirectSowingPlan(getCurrentRow()));
        const dropsPlannedStart = holdsFieldStart && value !== null
          && !isPlantingDateWithinSeason(toIsoDateString(getCurrentRow().planting_date));
        if (dropsPlannedStart) rejectedPlannedStartRowsRef.current.add(params.id);
        if (row.isNew) {
          await gridCommandApiRef.current?.setDraftValues(params.id, { actual_field_start_draft: value });
        } else {
          await saveActualDate(params.row.id, editedDates, value);
        }
        // Once the editor has closed: the season error of the rejected date no longer applies.
        if (dropsPlannedStart) {
          window.setTimeout(() => void gridCommandApiRef.current?.resolveSaveError?.(params.id, {}, field), 0);
        }
      }}>{cell}</ActualPlanDateCell> : cell;
  }, [actualDateDraftState, displayDateMode, getColumnDates, getDateReadOnlyReason, isActualDateEditor, isPlantingDateWithinSeason, saveActualDate, activeSeasonId, cropById, getUseAsPlannedDate, futureActualDateAlert, isSowingColumnVisible, moveFieldStartDraft, t]);

  const plannedDateLabel = useCallback((row: PlantingPlanRow, field: PlantingPlanDateColumn) => {
    const { activity } = getColumnDates(row, field);
    return `${t('plantingPlans:actualDates.modes.planned')} ${t(`plantingPlans:actualDates.activities.${activity}`)}`;
  }, [getColumnDates, t]);

  /** Whether the cell shows an entered harvest date, which carries the lock icon (#3371). */
  const showsFixedDateLock = useCallback((row: PlantingPlanRow, field: PlannedHarvestField): boolean => {
    const dates = getColumnDates(row, field);
    const showsPlanned = displayDateMode === 'planned'
      || (displayDateMode === 'combined' && !dates.actual && !dates.estimate);
    return showsPlanned && Boolean(dates.planned)
      && isFixedHarvestDate(row, field, cropById.get(row.crop ?? undefined));
  }, [cropById, displayDateMode, getColumnDates]);

  const renderHarvestDateCell = useCallback((
    params: GridRenderCellParams<PlantingPlanRow, Date | null>,
  ) => renderDateCell(params, (comparison, row, markComparison) => {
    const field = params.field as 'harvest_date' | 'harvest_end_date';
    const dates = getColumnDates(row, field);
    const compactPlannedTooltip = displayDateMode === 'planned' && !dates.actual;
    const hasPlannedHarvest = Boolean(dates.planned) || (dates.plannedDates?.length ?? 0) > 0;
    // Null for a harvest start that can be entered (#3212).
    const lockReason = displayDateMode === 'planned' ? getDateReadOnlyReason(row, field) ?? null : null;
    const plannedReason = hasPlannedHarvest ? lockReason : null;

    if (dates.plannedDates) {
      const labels = dates.plannedDates.map(formatDateForDisplay);
      const hidesDates = labels.length > 1;
      const text = <SearchHighlightedText text={labels[0] ?? '—'} />;
      const tooltip = compactPlannedTooltip
        ? (hasPlannedHarvest ? <PlannedHarvestTooltipText dates={dates} readOnlyReason={plannedReason} /> : null)
        : (comparison ?? (hidesDates ? labels.join(' · ') : null));
      return tooltip
        ? <FullCellTooltip describeChild touchPreview={compactPlannedTooltip || Boolean(comparison)} title={tooltip} cellHasFocus={params.hasFocus}>
          <CellHint marked={markComparison || hidesDates}>{text}</CellHint>
        </FullCellTooltip>
        : <span>{text}</span>;
    }
    // Combined mode shows the harvest expected from a recorded start (#2371).
    const plannedValue = field === "harvest_end_date" ? row.harvest_end_date : row.harvest_date;
    const value = (displayDateMode === 'combined' ? dates.estimate : null) ?? plannedValue;

    if (!value) {
      const missingDurationTooltip = lockReason ?? getMissingHarvestTooltipText(row, field);
      const tooltip = compactPlannedTooltip
        ? <PlannedHarvestTooltipText dates={dates} missingReason={missingDurationTooltip} />
        : <>{comparison}{missingDurationTooltip}</>;
      return (
        <FullCellTooltip describeChild touchPreview={compactPlannedTooltip || Boolean(comparison)} title={tooltip} cellHasFocus={params.hasFocus}>
          <CellHint marked>—</CellHint>
        </FullCellTooltip>
      );
    }

    const overlaps = field === "harvest_end_date" ? getRowHarvestOverlaps(row) : null;
    const note = field === "harvest_date" ? getGrowthDurationNote(row) : undefined;
    const plannedTooltip = plannedReason || dates.estimate || note
      ? <PlannedHarvestTooltipText dates={dates} note={note} readOnlyReason={plannedReason} /> : null;
    const comparisonTooltip = note ? <>{comparison}{note}</> : comparison;
    const tooltipContent = compactPlannedTooltip ? plannedTooltip : comparisonTooltip;
    return (
      <HarvestOverlapDateCell overlaps={overlaps} cellHasFocus={params.hasFocus} tooltipContent={tooltipContent} markTooltipContent={markComparison || Boolean(note)}>
        <SearchHighlightedText text={formatDateForDisplay(value)} />
        {showsFixedDateLock(row, field) && <FixedDateIcon />}
      </HarvestOverlapDateCell>
    );
  }), [displayDateMode, formatDateForDisplay, getColumnDates, getDateReadOnlyReason, getGrowthDurationNote, getMissingHarvestTooltipText, getRowHarvestOverlaps, renderDateCell, showsFixedDateLock]);

  // Read as primitive booleans, not the `columnVisibilityModel` object
  // itself, in the columns useMemo's dependency array below: the model's
  // reference can change without these actual flags changing (see
  // DEFAULT_HIDDEN_FIELDS_ON_SMALL_SCREEN's comment), and depending on the
  // object directly would recompute every column on every render.
  const isSowingDatePartnerVisible = columnVisibilityModel.planting_date !== false;
  const isAreaPartnerVisible = columnVisibilityModel.plants_count !== false;
  const isPlantsPartnerVisible = columnVisibilityModel.area_m2 !== false;

  const planningTypeOptions = useMemo(() => PLANNING_TYPES.map((value) => ({
    value, label: t(`plantingPlans:planningTypes.${value}`),
  })), [t]);
  const getCropPlanningType = useCallback((cropId: string): PlanningType | "" => {
    const crop = cropById.get(Number(cropId));
    return crop ? effectiveCropPlanningType(crop) : "";
  }, [cropById]);
  // A saved plan shows its stored type; a draft the type its crop would give it.
  const getRowPlanningType = useCallback((row: PlantingPlanRow): PlanningType | "" => {
    if (isPlanningType(row.planning_type)) return row.planning_type;
    const crop = typeof row.crop === "number" ? cropById.get(row.crop) : undefined;
    return crop ? effectiveCropPlanningType(crop) : "";
  }, [cropById]);

  const getRowSeasonStatus = useCallback((row: PlantingPlanRow): SeasonOccupancyStatus | null => {
    const start = row.seasonal_harvest?.occupancy_start_date ?? toPlanIsoDate(row.planting_date);
    const end = row.occupancy_end_date ?? getPlanOccupancyEndIso(row) ?? start;
    return seasonBounds && (row.bed || row.parcel || row.site) && start && end
      ? getSeasonOccupancyStatus(start, end, seasonBounds) : null;
  }, [seasonBounds]);

  const getGrowingMethodLabel = useCallback((row: PlantingPlanRow): string => (
    planGrowingMethod(cropById.get(Number(row.crop)), row.growing_method)?.name ?? ""
  ), [cropById]);
  // A crop's methods are part of its cultivation-type choice (#2912).
  const getPlanCultivationOptions = useCallback((row: PlantingPlanRow | undefined): PlanCultivationOption[] => (
    row ? planCultivationOptions(
      cropById.get(Number(row.crop)), getCultivationTypeOptionsForRow(row), cultivationTypeOptions, t("plantingPlans:growingMethod.without"),
    ) : cultivationTypeOptions
  ), [cropById, cultivationTypeOptions, getCultivationTypeOptionsForRow, t]);
  const getPlanCultivationLabel = useCallback((row: PlantingPlanRow): string => (
    [cultivationTypeOptions.find((option) => option.value === row.cultivation_type)?.shortLabel, getGrowingMethodLabel(row)]
      .filter(Boolean).join(" · ")
  ), [cultivationTypeOptions, getGrowingMethodLabel]);

  // The recommended period at each planned date (#3209), for the values as entered.
  const getRecommendedPeriodHints = useCallback((
    plan: Parameters<typeof getRecommendedPeriods>[0],
    cropId: number | null,
    area: TimingWindowCheckTarget,
  ): Partial<Record<keyof RecommendedPeriods, string>> => {
    const environment = getPlanEnvironment(area, bedById, fieldById);
    if (environment === undefined) return {};
    const periods = getRecommendedPeriods(plan, cropById.get(cropId ?? undefined), environment);
    return { sowing: formatRecommendedPeriod(periods.sowing, t), planting: formatRecommendedPeriod(periods.planting, t) };
  }, [bedById, cropById, fieldById, t]);
  const getRowPeriodHint = useCallback((row: PlantingPlanRow, date: keyof RecommendedPeriods): string | undefined => (
    getRecommendedPeriodHints(row, Number(row.crop) || null, { bedId: Number(row.bed) || null, parcelId: row.parcel })[date]
  ), [getRecommendedPeriodHints]);

  const columns: GridColDef[] = useMemo(() => {
    const formatPlannedGridDate = (params: GridRenderCellParams<PlantingPlanRow>, row: PlantingPlanRow) => {
      const value = row === params.row
        ? params.formattedValue
        : params.api?.getRowFormattedValue?.(row, params.colDef) ?? params.formattedValue;
      return typeof value === "string" ? value : "";
    };
    const renderSowingDate = (params: GridRenderCellParams<PlantingPlanRow>) => renderDateCell(params, (comparison, row, markComparison) => {
      const schedule = getRowSowingSchedule(row);
      if (!schedule?.sowingDate) {
        const tooltip = schedule?.isPurchasedTransplant
          ? t("plantingPlans:tooltips.noOwnPropagation")
          : t("plantingPlans:tooltips.missingPropagationDuration");
        return (
          <FullCellTooltip describeChild touchPreview={Boolean(comparison)} title={comparison ?? tooltip} cellHasFocus={params.hasFocus}>
            <CellHint marked>—</CellHint>
          </FullCellTooltip>
        );
      }
      return (
        <TimingWindowDateCell
          findings={getRowTimingWindowFindings(row)}
          kinds={TIMING_WINDOW_KINDS_BY_DATE_FIELD.sowing_date}
          tooltipContent={comparison}
          markTooltipContent={markComparison}
          germinationFindings={row.germination_findings}
          cellHasFocus={params.hasFocus}
        >
          <SearchHighlightedText text={formatPlannedGridDate(params, row)} />
        </TimingWindowDateCell>
      );
    });
    const renderPlantingDate = (params: GridRenderCellParams<PlantingPlanRow>) => renderDateCell(params, (comparison, row, markComparison) => (
      <TimingWindowDateCell
        findings={getRowTimingWindowFindings(row)}
        kinds={TIMING_WINDOW_KINDS_BY_DATE_FIELD.planting_date}
        tooltipContent={comparison}
        markTooltipContent={markComparison}
        cellHasFocus={params.hasFocus}
      >
        <SearchHighlightedText text={formatPlannedGridDate(params, row)} />
      </TimingWindowDateCell>
    ));

    const cropColumn = createSearchableSelectColumn<PlantingPlanRow>({
      field: "crop",
      headerName: t("plantingPlans:columns.crop"),
      flex: 0,
      minWidth: 128,
      truncateCellText: true,
      options: cropOptions,
      placeholder: t("plantingPlans:placeholders.selectCrop"),
    });

    return [
      {
        ...cropColumn,
        // Another crop can end a direct sowing: it clears a type it does not offer.
        preProcessEditCellProps: (params) => {
          if (params.hasChanged) syncDependentEditCells(params.row as PlantingPlanRow, "crop");
          return cropColumn.preProcessEditCellProps!(params);
        },
        width: dynamicWidths.crop,
        hideable: false,
        renderCell: (params) => (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            <PlantingPlanCropLabel planId={Number(params.id)} text={String(params.formattedValue ?? "")} truncate />
            {params.row.carried_over && (
              <CarriedOverPlanIndicator
                season={params.row.origin_season_label}
                early={hasEarlyRecordedOccupancy(params.row)}
                canDocument={Boolean(params.row.can_edit_documentation)}
                tabIndex={params.hasFocus ? 0 : -1}
                compact
              />
            )}
            <ClearingDateReviewIndicator review={params.row.clearing_date_review}
              tabIndex={params.hasFocus ? 0 : -1} compact />
          </Box>
        ),
        valueSetter: (value, row) => {
          const nextRow = row as PlantingPlanRow;
          const numericValue =
            typeof value === "number" ? value : Number(value);
          const selectedCrop = crops.find(
            (crop) => crop.id === numericValue,
          );
          const availableTypes =
            getAllowedCultivationTypesForCrop(selectedCrop);
          const currentCultivationType = normalizeCultivationType(nextRow.cultivation_type);

          const cropChanged = numericValue !== nextRow.crop;
          const cultivationType = currentCultivationType && availableTypes.includes(currentCultivationType)
            ? currentCultivationType
            : "";
          return {
            ...nextRow,
            ...(cropChanged ? clearSupplementalPlannedDates : {}),
            // Another crop brings its own default planning type, resolved on save (#2395). The saved
            // plan's crop keeps the saved type, as the server does, also after another one (#3227).
            ...(numericValue === nextRow.saved_crop ? { planning_type: nextRow.saved_planning_type }
              : cropChanged ? { planning_type: undefined } : {}),
            crop: numericValue,
            cultivation_type: cultivationType,
            // A method the new crop does not offer is cleared, as the API does (#2912).
            growing_method: keptGrowingMethodId(selectedCrop, nextRow.growing_method, cultivationType),
          } as PlantingPlanRow;
        },
      },
      {
        field: "cultivation_type",
        headerName: t("plantingPlans:columns.cultivationType"),
        flex: 0,
        minWidth: 88,
        width: dynamicWidths.cultivationType,
        editable: true,
        type: "singleSelect",
        // One choice of cultivation type and growing method; the row keeps both fields (#2912).
        valueOptions: (params: GridValueOptionsParams<PlantingPlanRow>) => (
          getPlanCultivationOptions(params.row as PlantingPlanRow | undefined)
        ),
        valueGetter: (_value, row: PlantingPlanRow) => planCultivationValue(
          normalizeCultivationType(row.cultivation_type),
          planGrowingMethod(cropById.get(Number(row.crop)), row.growing_method)?.id ?? null,
        ),
        valueFormatter: (_value, row: PlantingPlanRow) => getPlanCultivationLabel(row),
        renderCell: (params) => {
          const formattedValue =
            typeof params.formattedValue === "string" ? params.formattedValue : "";
          return <SearchHighlightedText text={formattedValue} />;
        },
        renderEditCell: (params) => (
          <CultivationTypeEditCell
            {...params}
            getOptions={getPlanCultivationOptions}
            placeholder={t("plantingPlans:placeholders.selectCultivationType")}
          />
        ),
        valueSetter: (value, row) => {
          const nextRow = row as PlantingPlanRow;
          const selectedCrop = crops.find(
            (crop) => crop.id === nextRow.crop,
          );
          const chosen = parsePlanCultivationValue(value);
          const nextType = normalizeCultivationType(chosen.cultivationType);
          const method = planGrowingMethod(selectedCrop, chosen.methodId);
          const acceptedType = nextType && (
            getAllowedCultivationTypesForCrop(selectedCrop).includes(nextType)
            || (method && methodAllowsCultivation(method, nextType))
          ) ? nextType : "";

          return {
            ...row,
            ...(acceptedType !== nextRow.cultivation_type ? clearSupplementalPlannedDates : {}),
            cultivation_type: acceptedType,
            // Null once the crop chosen in the same edit does not offer the method.
            growing_method: acceptedType ? keptGrowingMethodId(selectedCrop, chosen.methodId, acceptedType) : null,
          };
        },
        preProcessEditCellProps: (params) => {
          if (params.hasChanged) syncDependentEditCells(params.row as PlantingPlanRow, "cultivation");
          return { ...params.props, error: !params.props.value };
        },
      },
      {
        // The plan's own planning type (#2395); a new plan starts with the crop's default.
        field: "planning_type",
        headerName: t("plantingPlans:columns.planningType"),
        width: 152,
        editable: true,
        type: "singleSelect",
        valueOptions: planningTypeOptions,
        valueGetter: (_value, row: PlantingPlanRow) => getRowPlanningType(row),
        valueSetter: (value, row, _column, apiRef) => {
          const original = apiRef.current.getRow(row.id) as PlantingPlanRow | null;
          // An untouched cell leaves the row alone, so a crop change can reset the type.
          if (!isPlanningType(value) || (original && pickedPlanningTypeRowRef.current !== row.id
            && value === getRowPlanningType(original))) return row;
          return { ...row, planning_type: value };
        },
        // Shows the chosen crop's default while the row names no type of its own (#3227).
        renderEditCell: (params) => (
          <GridEditSingleSelectCell {...params}
            value={getRowPlanningType(params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow)} />
        ),
        preProcessEditCellProps: (params) => {
          if (params.hasChanged && !linkedPartnerUpdateInProgressRef.current) {
            pickedPlanningTypeRowRef.current = params.id;
            syncDependentEditCells(params.row as PlantingPlanRow, "planningType");
          }
          return params.props;
        },
      },
      {
        field: "bed",
        headerName: bedColumnLabel,
        flex: 0,
        minWidth: 152,
        width: dynamicWidths.bed,
        // The inline picker owns its edit lifecycle within the view cell.
        editable: false,
        type: "singleSelect",
        valueOptions: bedOptions,
        valueFormatter: (_value, row) => getGridBedLabel(row as PlantingPlanRow),
        renderCell: (params) => {
          const row = params.row as PlantingPlanRow;
          const bedId = resolveBedCellValue(params.value, row);
          const isEditing = params.api?.getRowMode?.(params.id) === "edit";
          const draft = isEditing
            ? params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow
            : row;
          const hasStaleRotation = row.isNew || (
            isEditing
            && (
              draft.crop !== row.crop
              || draft.bed !== row.bed
              || draft.cultivation_type !== row.cultivation_type
              || toGrowingMethodId(draft.growing_method) !== toGrowingMethodId(row.growing_method)
              || toPlanIsoDate(draft.planting_date) !== toPlanIsoDate(row.planting_date)
            )
          );
          const parent = planPlacementParent(row);
          const placement = isIndividualPlacement(row) ? parent : null;
          const path = getBedPath(row);
          return (
            <PlantingPlanBedCell
              path={path}
              options={bedPickerOptions}
              selected={placement ? undefined : bedPickerOptionsById.get(bedId)}
              historical={path.historical && !row.isNew ? buildHistoricalAreaOption(
                { kind: path.historical, id: { bed: bedId, field: row.parcel, location: row.site }[path.historical] ?? 0 },
                bedById, fieldById, locationById,
              ) : undefined}
              individualChoices={row.isNew && draft.crop ? {
                selected: placement,
                canChoose: () => true,
                onSelect: parent => applyIndividualSelection(params.id, parent),
              } : undefined}
              hasFocus={params.hasFocus}
              readOnly={Boolean(row.carried_over || (!row.isNew && parent))}
              rotationReadOnly={Boolean(row.carried_over || (!row.isNew && parent))}
              editing={isEditing}
              rowId={params.id}
              field={params.field}
              onSelect={(nextBedId, freeAreaSqm) => applyBedSelection(params.id, row, nextBedId, freeAreaSqm)}
              onAccept={(accepted) => saveRotationAcceptance(row.id, accepted)}
              rotation={{
                bedId: bedId || null,
                cropId: typeof draft.crop === "number" && draft.crop > 0 ? draft.crop : null,
                plantingDate: toPlanIsoDate(draft.planting_date),
                endDate: getPlanOccupancyEndIso(
                  isEditing ? withLinkedHarvestDates(draft, cropById.get(draft.crop ?? undefined)) : draft,
                ),
                // A suggested area follows the chosen bed, so it rules none out (#3353).
                areaSqm: areaSuggestion.isSuggestion(draft)
                  ? null : toAreaNumericValue(draft.area_m2 ?? draft.area_usage_sqm, numberLocale),
                planId: row.isNew ? null : row.id,
                cultivationType: draft.cultivation_type,
                growingMethodId: toGrowingMethodId(draft.growing_method),
                cultureLabel: row.crop_display_name ?? row.crop_name ?? "",
                status: hasStaleRotation ? null : row.rotation_status ?? null,
                findings: hasStaleRotation ? null : row.rotation_findings ?? null,
              }}
              endAdornment={(
                <>
                  {row.carried_over && <HarvestOverlapIcon overlaps={getRowHarvestOverlaps(row)} fontSize="inherit" />}
                  <CompanionWarningIcon findings={row.companion_findings} fontSize="inherit" />
                </>
              )}
            />
          );
        },
      },
      {
        field: 'planting_pattern',
        headerName: t('plantingPlans:columns.plantingPattern'),
        type: 'singleSelect',
        valueOptions: Object.entries(PLANTING_PATTERN_LABELS).map(([value, key]) => ({ value, label: t(key) })),
        valueGetter: (_value, row) => getPlantingPattern(row),
        valueFormatter: (value: PlantingPattern | null) => value ? t(PLANTING_PATTERN_LABELS[value]) : '—',
        width: 154,
        minWidth: 126,
        editable: false,
        disableExport: true,
      },
      {
        field: "sowing_date",
        headerName: t("plantingPlans:columns.sowingDate"),
        flex: 0,
        minWidth: 80,
        width: dynamicWidths.sowingDate,
        type: "date",
        editable: true,
        headerClassName: getCoupledFieldHeaderClassName("start", isSowingDatePartnerVisible),
        renderHeader: () => (
          <TruncatedTextWithTooltip text={t("plantingPlans:tableHeaders.sowingDate")}
            sx={dataGridHeaderLabelSx} focusWithinColumnHeader />
        ),
        valueGetter: (_value, row) => toGridDateValue(getRowSowingSchedule(row as PlantingPlanRow)?.sowingDate ?? null, uiLanguage),
        valueFormatter: formatGridDate,
        cellClassName: (params) => [
          (displayDateMode !== 'planned' || getDateReadOnlyReason(params.row, 'sowing_date') || getColumnDates(params.row, 'sowing_date').actual)
            ? FULL_CELL_TOOLTIP_CELL_CLASS : '',
          getRowSowingSchedule(params.row as PlantingPlanRow)?.sowingDate
            && !hasTimingWindowFinding(params.row as PlantingPlanRow, "sowing_date")
            && !(params.row as PlantingPlanRow).germination_findings?.length
            ? ""
            : FULL_CELL_TOOLTIP_CELL_CLASS,
          getLinkedPartnerHighlightClassName(params),
        ].filter(Boolean).join(" "),
        renderCell: renderSowingDate,
        renderEditCell: (params) => {
          const editedRow = params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow;
          if (isActualDateEditor(editedRow, params.field) || getDateReadOnlyReason(editedRow, params.field)) {
            return renderSowingDate(params);
          }
          return <DateEditCell {...params} ariaLabel={plannedDateLabel(editedRow, 'sowing_date')}
            hint={getRowPeriodHint(editedRow, 'sowing')}
            onCommitted={value => applyLinkedDateValue(params, "sowing_date", value)} />;
        },
        preProcessEditCellProps: (params) => {
          const row = withEditedCultivation(params.row as PlantingPlanRow, params.otherFieldsProps);
          if (row.cultivation_type === PURCHASED_TRANSPLANT) {
            return { ...params.props, error: false };
          }
          if (params.hasChanged && !linkedPartnerUpdateInProgressRef.current) {
            lastEditedDateFieldRef.current = { rowId: params.row.id, field: "sowing_date" };
            followAreaSuggestionRef.current(params.id);
          }
          const isoValue = toIsoDateString(toGridDateValue(params.props.value, uiLanguage));
          if (!isoValue || !ISO_DATE_RE.test(isoValue)) {
            return { ...params.props, error: true };
          }
          const crop = crops.find((item) => item.id === row.crop);
          if (getExplicitPropagationStart(row, crop)) {
            return { ...params.props, error: false };
          }
          const resultingPlantingDate = getPlantingDateFromSowingDate(isoValue, row, crop);
          return { ...params.props, error: !isPlantingDateWithinSeason(resultingPlantingDate) };
        },
      },
      {
        field: "planting_date",
        headerName: t("plantingPlans:columns.plantingDate"),
        flex: 0,
        minWidth: 80,
        width: dynamicWidths.plantingDate,
        type: "date",
        editable: true,
        headerClassName: getCoupledFieldHeaderClassName("end", isSowingColumnVisible),
        renderHeader: () => (
          <TruncatedTextWithTooltip text={t("plantingPlans:tableHeaders.plantingDate")}
            sx={dataGridHeaderLabelSx} focusWithinColumnHeader />
        ),
        valueGetter: (value) => toGridDateValue(value, uiLanguage),
        valueFormatter: formatGridDate,
        cellClassName: (params) => [
          (displayDateMode !== 'planned' || getDateReadOnlyReason(params.row, 'planting_date') || getColumnDates(params.row, 'planting_date').actual)
            ? FULL_CELL_TOOLTIP_CELL_CLASS : '',
          hasTimingWindowFinding(params.row as PlantingPlanRow, "planting_date") ? FULL_CELL_TOOLTIP_CELL_CLASS : "",
          getLinkedPartnerHighlightClassName(params),
        ].filter(Boolean).join(" "),
        renderCell: renderPlantingDate,
        renderEditCell: (params) => {
          const editedRow = params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow;
          if (isActualDateEditor(editedRow, params.field) || getDateReadOnlyReason(editedRow, params.field)) {
            return renderPlantingDate(params);
          }
          return <DateEditCell
            {...params}
            ariaLabel={plannedDateLabel(editedRow, 'planting_date')}
            hint={getRowPeriodHint(editedRow, 'planting')}
            minDate={seasonBounds?.minDate}
            maxDate={seasonBounds?.maxDate}
            onCommitted={(value) => applyLinkedDateValue(params, "planting_date", value)}
            onUnreadable={(previous) => readablePlantingDateRef.current.set(params.id, toIsoDateString(previous))}
          />;
        },
        preProcessEditCellProps: (params) => {
          if (params.hasChanged && !linkedPartnerUpdateInProgressRef.current) {
            lastEditedDateFieldRef.current = { rowId: params.row.id, field: "planting_date" };
            followAreaSuggestionRef.current(params.id);
          }
          const isoValue = toIsoDateString(toGridDateValue(params.props.value, uiLanguage));
          const hasError =
            !isoValue || !ISO_DATE_RE.test(isoValue) || !isPlantingDateWithinSeason(isoValue);
          return { ...params.props, error: hasError };
        },
      },
      {
        field: "harvest_date",
        headerName: t("plantingPlans:columns.harvestStartDate"),
        flex: 0,
        minWidth: 80,
        width: dynamicWidths.harvestDate,
        renderHeader: () => <GridHeaderHelp label={t("plantingPlans:tableHeaders.harvestStartDate")}
          description={t("plantingPlans:tooltips.calculatedHarvestStartDate")} />,
        editable: true,
        type: "date",
        valueGetter: (_value, row) => toGridDateValue(getColumnDates(row, 'harvest_date').planned, uiLanguage),
        valueFormatter: formatGridDate,
        cellClassName: (params) => [
          FULL_CELL_TOOLTIP_CELL_CLASS, getLinkedPartnerHighlightClassName(params),
        ].filter(Boolean).join(" "),
        renderCell: renderHarvestDateCell,
        renderEditCell: (params) => {
          const editedRow = params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow;
          if (isActualDateEditor(editedRow, params.field) || getDateReadOnlyReason(editedRow, params.field)) {
            return renderHarvestDateCell(params);
          }
          return <DateEditCell {...params} ariaLabel={plannedDateLabel(editedRow, 'harvest_date')}
            hint={getGrowthDurationNote(editedRow)} markHint
            onCommitted={value => applyLinkedDateValue(params, "harvest_date", value)} />;
        },
        // Moves the planting date (#3212), whose own cell reports a date outside the season.
        preProcessEditCellProps: (params) => {
          if (params.hasChanged && !linkedPartnerUpdateInProgressRef.current) {
            lastEditedDateFieldRef.current = { rowId: params.row.id, field: "harvest_date" };
            followAreaSuggestionRef.current(params.id);
          }
          return { ...params.props, error: hasInvalidDateText(params.props.value, uiLanguage) };
        },
      },
      {
        field: "harvest_end_date",
        headerName: t("plantingPlans:columns.harvestEndDate"),
        flex: 0,
        minWidth: 80,
        width: dynamicWidths.harvestEndDate,
        renderHeader: () => <GridHeaderHelp label={t("plantingPlans:tableHeaders.harvestEndDate")}
          description={t("plantingPlans:tooltips.calculatedHarvestEndDate")} />,
        editable: false,
        type: "date",
        valueGetter: (_value, row) => toGridDateValue(getColumnDates(row, 'harvest_end_date').planned, uiLanguage),
        valueFormatter: formatGridDate,
        // No editor, so the highlight follows the row's edit mode.
        cellClassName: (params) => [
          FULL_CELL_TOOLTIP_CELL_CLASS,
          linkedPartnerHighlight?.rowId === params.id && linkedPartnerHighlight.fields.includes(params.field)
            && params.api.getRowMode(params.id) === "edit" ? "ofp-cell-linked-highlight" : "",
        ].filter(Boolean).join(" "),
        renderCell: renderHarvestDateCell,
      },
      {
        field: "area_m2",
        headerName: t("plantingPlans:columns.areaM2", { unit: measurements.unit("area") }),
        flex: 0,
        minWidth: 72,
        width: dynamicWidths.area,
        editable: true,
        renderHeader: () => (
          <GridHeaderHelp label={t("plantingPlans:columns.areaM2", { unit: measurements.unit("area") })}
            description={t("plantingPlans:tooltips.areaAutoMax")} />
        ),
        preProcessEditCellProps: (params) => {
          if (params.hasChanged && !linkedPartnerUpdateInProgressRef.current) {
            lastEditedFieldRef.current = "area_m2";
            areaSuggestion.keepEntry(params.id, "area_m2");
          }
          return params.props;
        },
        renderEditCell: (params) => {
          if (isIndividualPlacement(params.row as PlantingPlanRow)) return null;
          // Of the edited values, so a count the new spacing cannot convert shows no area.
          const derivedArea = getDerivedAreaFromRow(
            params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow,
          );

          return (
            <AreaM2EditCell
              key={areaSuggestion.revision(params.id)}
              {...params}
              fallbackValue={derivedArea}
              locale={numberLocale}
              system={measurements.system}
              maxKeyword={t("plantingPlans:placeholders.maxKeyword")}
              maxPlaceholder={t("plantingPlans:placeholders.maxKeyword")}
              onLastEditedFieldChange={(field, value) => {
                lastEditedFieldRef.current = field;
                setAreaNotice(null);
                void applyLinkedAreaPlantsValue(params, field, value);
              }}
            />
          );
        },
        valueFormatter: (value, row) => {
          if (isIndividualPlacement(row as PlantingPlanRow)) return '—';
          const numericValue = Number(value);
          if (!Number.isNaN(numericValue)) {
            return formatPlanArea(numericValue, measurements);
          }
          return "";
        },
        cellClassName: (params) => getLinkedPartnerHighlightClassName(params),
        headerClassName: getCoupledFieldHeaderClassName("start", isAreaPartnerVisible),
      },
      {
        field: "plants_count",
        headerName: t("plantingPlans:tableHeaders.plantsCount"),
        flex: 0,
        minWidth: 72,
        width: dynamicWidths.plants,
        editable: true,
        type: "number",
        // The grid also parses the values it is handed: a count nothing can calculate stays empty.
        valueParser: (value, row) => row && isIndividualPlacement(row)
          ? value : value === '' || value === null ? null : Number(value),
        renderHeader: () => (
          <GridHeaderHelp label={t("plantingPlans:tableHeaders.plantsCount")}
            description={t("plantingPlans:tooltips.estimatedPlantCount")} />
        ),
        preProcessEditCellProps: (params) => {
          if (params.hasChanged && !linkedPartnerUpdateInProgressRef.current) {
            lastEditedFieldRef.current = "plants_count";
            areaSuggestion.keepEntry(params.id, "plants_count");
            setAreaNotice(null);
          }
          return params.props;
        },
        renderEditCell: (params) => {
          const individual = isIndividualPlacement(params.row);
          return <PlantsCountEditCell
            key={areaSuggestion.revision(params.id)}
            {...params}
            crops={crops}
            placeholder={t(individual ? 'fields:individualPlants.countOrMax' : 'plantingPlans:placeholders.plantsCount')}
            allowText={individual && Boolean(params.row.isNew)}
            onLastEditedFieldChange={(field, value) => {
              lastEditedFieldRef.current = field;
              setAreaNotice(null);
              if (!individual) void applyLinkedAreaPlantsValue(params, field, value);
            }}
          />;
        },
        valueFormatter: (value, row) => {
          if (typeof value === "number" && !isNaN(value)) {
            if (isIndividualPlacement(row as PlantingPlanRow) || hasExplicitRows(row as PlantingPlanRow)) {
              return formatLocalizedNumber(value, numberLocale);
            }
            return `≈ ${Math.round(value)}`;
          }
          if (typeof value === 'string' && row?.isNew && isIndividualPlacement(row)) return value;
          return "—";
        },
        cellClassName: (params) => getLinkedPartnerHighlightClassName(params),
        headerClassName: getCoupledFieldHeaderClassName("end", isPlantsPartnerVisible),
      },
      {
        field: "bed_metres",
        headerName: bedMetresLabel,
        flex: 0,
        minWidth: 80,
        width: 104,
        editable: true,
        disableExport: true,
        renderHeader: () => (
          <GridHeaderHelp label={bedMetresLabel}
            description={t("plantingPlans:tooltips.bedMetres")} />
        ),
        valueGetter: (_value, row: PlantingPlanRow) => getRowBedMetres(row),
        // Bed metres are never stored: an edit is carried by the area.
        valueSetter: (_value, row: PlantingPlanRow) => row,
        valueFormatter: (value: number | null, row: PlantingPlanRow) => {
          if (isIndividualPlacement(row)) return "";
          return typeof value === "number"
            ? formatBedMetres(value, measurements, getBedMetresWidth(row).kind === "assumed") : "—";
        },
        renderCell: ({ row, formattedValue, hasFocus }) => {
          if (isIndividualPlacement(row)) return null;
          const width = getBedMetresWidth(row);
          return width.kind === "bed" ? formattedValue
            : <BedMetresHint title={getBedMetresHint(width)} value={formattedValue ?? ""} hasFocus={hasFocus} />;
        },
        renderEditCell: (params) => (
          <BedMetresEditCell
            {...params}
            getWidth={getBedMetresWidth}
            getMetres={getRowBedMetres}
            getHint={getBedMetresHint}
            locale={numberLocale}
            system={measurements.system}
            onTyped={(value) => {
              void applyBedMetresValue(params, value);
            }}
          />
        ),
        cellClassName: (params) => getLinkedPartnerHighlightClassName(params),
      },
      {
        field: "row_count",
        headerName: t("plantingPlans:rows.layout"),
        flex: 0,
        minWidth: 72,
        width: 88,
        type: "number",
        editable: false,
        disableExport: true,
        cellClassName: ({ row }) => (row.row_count ? "" : FULL_CELL_TOOLTIP_CELL_CLASS),
        valueGetter: (_value, row: PlantingPlanRow) => row.row_count || null,
        valueFormatter: (value: number | null) => (
          value === null ? "—" : formatLocalizedNumber(value, numberLocale)
        ),
        renderCell: ({ row, value, formattedValue, hasFocus }) => value === null ? (
          <FullCellTooltip describeChild touchPreview title={getRowCountLockReason(row, t)} cellHasFocus={hasFocus}
            triggerSx={{ justifyContent: "flex-end" }}>
            <CellHint marked>—</CellHint>
          </FullCellTooltip>
        ) : formattedValue,
      },
      {
        field: "season_status",
        headerName: t("plantingPlans:seasonStatus.column"),
        width: 156,
        editable: false,
        valueGetter: (_value, row: PlantingPlanRow) => getRowSeasonStatus(row),
        valueFormatter: (value: SeasonOccupancyStatus | null) => (
          value ? t(`plantingPlans:seasonStatus.labels.${value}`) : "—"
        ),
        renderCell: ({ value, formattedValue, hasFocus }) => value && (
          <AppTooltip title={t(`plantingPlans:seasonStatus.descriptions.${value as SeasonOccupancyStatus}`)} describeChild explanatory>
            <Typography component="span" variant="inherit" noWrap tabIndex={hasFocus ? 0 : -1}
              data-testid="cell-hint" sx={cellHintUnderlineSx}>
              {formattedValue}
            </Typography>
          </AppTooltip>
        ),
      },
      {
        field: "expected_harvest",
        headerName: tHarvest("expectedColumn"),
        width: 178,
        editable: false,
        cellClassName: (params) => (
          getExpectedHarvestBlockerReason(params.row as PlantingPlanRow)
            ? FULL_CELL_TOOLTIP_CELL_CLASS
            : ""
        ),
        renderHeader: () => (
          <GridHeaderHelp label={tHarvest("expectedColumn")}
            description={tHarvest("expectedColumnHelp", { unit: measurements.unit("weight") })} />
        ),
        valueGetter: (_value, row: PlantingPlanRow) => row.expected_harvest ?? null,
        valueFormatter: (value: PlanExpectedHarvest | null | undefined) => (
          formatExpectedHarvest(value, numberLocale, tHarvest, measurements) ?? "—"
        ),
        renderCell: ({ value, formattedValue, hasFocus }) => {
          const expected = value as PlanExpectedHarvest | null | undefined;
          const blockerReason = formatExpectedHarvestBlockers(expected, tYieldOverview);
          if (blockerReason) {
            return (
              <FullCellTooltip describeChild touchPreview title={blockerReason} cellHasFocus={hasFocus}>
                <CellHint marked>—</CellHint>
              </FullCellTooltip>
            );
          }
          return (
            <Typography component="span" variant="inherit" noWrap>
              {formattedValue ?? "—"}
            </Typography>
          );
        },
      },
      {
        field: "actual_harvest",
        headerName: tHarvest("tableColumn"),
        width: 178,
        editable: false,
        sortable: false,
        valueFormatter: (value: PlanActualHarvest | null | undefined) => value
          ? formatHarvestTotals(value.quantities, numberLocale, tHarvest, measurements) : "—",
        renderCell: ({ value, formattedValue, hasFocus }) => {
          const actual = value as PlanActualHarvest | null | undefined;
          const comparable = actual?.forecast_kg && actual.forecast_percentage && actual.quantities.length === 1
            && actual.quantities[0].unit === 'kg';
          const text = <Typography component="span" variant="inherit" noWrap tabIndex={comparable && hasFocus ? 0 : -1}
            data-testid={comparable ? "cell-hint" : undefined} sx={comparable ? cellHintUnderlineSx : undefined}>
            {formattedValue ?? "—"}
          </Typography>;
          return comparable ? <AppTooltip describeChild explanatory title={tHarvest('forecastComparison', {
            forecast: formatHarvestQuantity(actual.forecast_kg!, 'kg', numberLocale, tHarvest, measurements),
            percent: formatLocalizedNumber(Number(actual.forecast_percentage) / 100, numberLocale, {
              style: 'percent', maximumFractionDigits: 1,
            }),
          })}>{text}</AppTooltip> : text;
        },
      },
      {
        field: "crop_loss_count",
        headerName: t("plantingPlans:cropLosses.title"),
        width: 150,
        editable: false,
        valueFormatter: (count: number | undefined) => count
          ? t("plantingPlans:cropLosses.incidentCount", { count }) : "—",
      },
      {
        field: "notes",
        headerName: t("common:fields.notes"),
        width: 72,
        minWidth: 56,
        align: "center",
        headerAlign: "center",
        // Notes field will be overridden by NotesCell in EditableDataGrid
      },
    ];
  },
    [
      applyBedSelection,
      applyIndividualSelection,
      areaSuggestion,
      bedById,
      fieldById,
      locationById,
      getBedMetresWidth,
      getBedMetresHint,
      getRowBedMetres,
      bedColumnLabel,
      bedLabelById,
      bedOptions,
      bedPickerOptions,
      bedPickerOptionsById,
      getPlanCultivationLabel,
      getPlanCultivationOptions,
      cropById,
      cropOptions,
      crops,
      dynamicWidths,
      getBedPath,
      getGridBedLabel,
      getRowHarvestOverlaps,
      getRowPlanningType,
      planningTypeOptions,
      renderHarvestDateCell,
      getRowSowingSchedule,
      isActualDateEditor,
      measurements,
      displayDateMode,
      getColumnDates,
      getDateReadOnlyReason,
      renderDateCell,
      plannedDateLabel,
      numberLocale,
      saveRotationAcceptance,
      seasonBounds,
      getRowSeasonStatus,
      isPlantingDateWithinSeason,
      isSowingDatePartnerVisible,
      isSowingColumnVisible,
      syncDependentEditCells,
      getRowPeriodHint,
      getGrowthDurationNote,
      isAreaPartnerVisible,
      isPlantsPartnerVisible,
      linkedPartnerHighlight,
      formatGridDate,
      uiLanguage,
      t,
      tHarvest,
      tYieldOverview,
      getExpectedHarvestBlockerReason,
    ],
  );

  const getCropLabel = useCallback((row: PlantingPlanRow): string => {
    const linkedCrop = crops.find((crop) => crop.id === row.crop);
    const cropLabel = formatCropDisplayName({
      name: linkedCrop?.name,
      crop_name: row.crop_name,
      crop_display_name: row.crop_display_name ?? linkedCrop?.crop_display_name,
      variety: linkedCrop?.variety,
      crop_variety: row.crop_variety,
    });
    if (cropLabel) {
      return cropLabel;
    }
    const fallback = cropOptions.find((option) => option.value === row.crop);
    return fallback?.label ?? "—";
  }, [cropOptions, crops]);

  /** The notes dialog names its plan, as the drawer covers the table and the list (#3449). */
  const getPlanNotesTitle = useCallback((row: PlantingPlanRow): string => {
    const cropLabel = getCropLabel(row);
    const title = t("plantingPlans:details.notesAndPhotos");
    return cropLabel === "—" ? title : `${title} – ${cropLabel}`;
  }, [getCropLabel, t]);
  const gridNotes = useMemo(() => ({ ...planNotes, getTitle: getPlanNotesTitle }), [getPlanNotesTitle, planNotes]);

  // The plan's growing method's spacing wins over the crop's (#2912).
  const getPlantDensityForCrop = (cropId: string, growingMethod?: PlanGrowingMethodValue): PlantDensity | null => (
    planPlantDensity(findPlanCrop(crops, cropId), growingMethod)
  );

  /**
   * Whether the given cell currently shows the "live-carried coupled
   * partner" highlight — requires both the state match *and* the cell to
   * still be in edit mode, so the highlight disappears by itself once the
   * row is saved or the edit is cancelled, without a separate cleanup effect.
   */
  const getLinkedPartnerHighlightClassName = (params: GridCellParams<PlantingPlanRow>): string =>
    linkedPartnerHighlight !== null
      && linkedPartnerHighlight.rowId === params.id
      && linkedPartnerHighlight.fields.includes(params.field)
      && params.api.getCellMode(params.id, params.field) === "edit"
      ? "ofp-cell-linked-highlight"
      : "";

  /**
   * Live-carries the Fläche/Pflanzen pair while either is being typed, using
   * the same plants-per-m² math `buildAreaAndPlantsDraft`/`getDerivedAreaFromRow`
   * use at save time (see docs/datagrid-architecture.md#coupled-field-pairs).
   * Skips silently — leaving the partner and the highlight untouched — for
   * anything not resolvable to a concrete number right now: the "max" keyword
   * (resolved only at save), an empty/unparsable value, or a crop with no
   * plant spacing.
   */
  const applyLinkedAreaPlantsValue = async (
    params: GridRenderEditCellParams<PlantingPlanRow>,
    source: "area_m2" | "plants_count",
    entered: string | number,
  ): Promise<void> => {
    setLinkedPartnerHighlight(null);
    // As chosen in this edit: another crop or method brings another spacing.
    const row = params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow;
    // Explicit rows decide the count; the area stays the plan's allocation only.
    if (!getPlantDensityForCrop(String(row.crop ?? ""), row.growing_method) || hasExplicitRows(row)) {
      return;
    }

    let partnerField: "area_m2" | "plants_count";
    let partnerValue: number | null;
    if (source === "area_m2") {
      const numericArea = enteredNumber(entered);
      // A suggested plant count goes with its area (#3348); any other one stays.
      if (numericArea === null && (entered !== "" || !areaSuggestion.hasSuggestedCount(params.id))) {
        return;
      }
      partnerField = "plants_count";
      partnerValue = numericArea === null
        ? null : buildAreaAndPlantsDraft(row, enteredPlanArea(numericArea, measurements.system)).plants_count as number;
    } else {
      const numericPlants = enteredNumber(entered);
      if (numericPlants === null) {
        return;
      }
      partnerField = "area_m2";
      const derivedArea = getDerivedAreaFromRow({ ...row, plants_count: numericPlants, area_m2: undefined });
      if (derivedArea === null) {
        return;
      }
      partnerValue = derivedArea;
    }

    linkedPartnerUpdateInProgressRef.current = true;
    try {
      await params.api.setEditCellValue({ id: params.id, field: partnerField, value: partnerValue });
    } finally {
      linkedPartnerUpdateInProgressRef.current = false;
    }
    setLinkedPartnerHighlight({ rowId: params.id, fields: [partnerField] });
  };

  /** The number an editor reports: metric already, or the text typed in a metric project; null for "max". */
  const enteredNumber = (entered: string | number): number | null => (
    typeof entered === "number" ? entered : parseLocalizedNumber(entered, numberLocale)
  );

  /** Width of the bed the edited row is assigned to right now (#2362). */
  const getEditedBedMetresWidth = (params: GridRenderEditCellParams<PlantingPlanRow>): BedMetresWidth => (
    getBedMetresWidth(params.api.getRowWithUpdatedValues(params.id, "bed") as PlantingPlanRow)
  );

  /**
   * A typed bed length becomes an area edit (length × width), so the plant
   * count, the capacity check and the save all run exactly as for Fläche.
   * Unparsable input leaves the area alone; any number is passed through so
   * the area's own validation reports it.
   */
  const applyBedMetresValue = async (
    params: GridRenderEditCellParams<PlantingPlanRow>,
    entered: string | number,
  ): Promise<void> => {
    setAreaNotice(null);
    const metres = enteredNumber(entered);
    const width = getEditedBedMetresWidth(params);
    if (metres === null || width.kind === "unavailable" || params.api.getCellMode(params.id, "area_m2") !== "edit") {
      return;
    }
    const areaInput = areaFromBedMetres(metres, width.widthM, measurements.system);
    lastEditedFieldRef.current = "area_m2";
    areaSuggestion.keepEntry(params.id, "area_m2");
    linkedPartnerUpdateInProgressRef.current = true;
    try {
      await params.api.setEditCellValue({ id: params.id, field: "area_m2", value: areaInput });
    } finally {
      linkedPartnerUpdateInProgressRef.current = false;
    }
    await applyLinkedAreaPlantsValue(params, "area_m2", areaInput);
    setLinkedPartnerHighlight({ rowId: params.id, fields: ["area_m2"] });
  };

  const getBedMetresReadOnlyReason = (row: PlantingPlanRow): string | null => {
    const width = getBedMetresWidth(row);
    return width.kind === "unavailable" ? getBedMetresHint(width) : null;
  };

  /** Why a table cell is locked for a row, saved or as currently edited. */
  const resolveCellLock = (
    row: PlantingPlanRow, field: string, getRowBedMetresReason: (row: PlantingPlanRow) => string | null,
  ) => resolvePlantingPlanCellLock({
    row,
    field,
    t,
    dateMode: displayDateMode,
    hasActiveSeason: Boolean(activeSeasonId),
    unitSystem: measurements.system,
    crop: cropById.get(row.crop ?? undefined),
    sowingColumnVisible: isSowingColumnVisible,
    hasPlannedHarvestDate: (targetRow, harvestField) => Boolean(getColumnDates(targetRow as PlantingPlanRow, harvestField).planned),
    hasActualHarvestDate: (targetRow, harvestField) => Boolean(getColumnDates(targetRow as PlantingPlanRow, harvestField).actual),
    getPlannedHarvestDatesCount: (targetRow, harvestField) => {
      const list = getColumnDates(targetRow as PlantingPlanRow, harvestField).plannedDates;
      return list ? list.length : null;
    },
    getMissingHarvestReasonText: (targetRow, harvestField) => getMissingHarvestTooltipText(targetRow as PlantingPlanRow, harvestField),
    getBedMetresReadOnlyReason: (targetRow) => getRowBedMetresReason(targetRow as PlantingPlanRow),
    getExpectedHarvestReasonText: getExpectedHarvestBlockerReason,
  });

  /**
   * Live-carries the linked Aussaattermin, Pflanztermin and Erntebeginn (#3212), using
   * the same helpers the save path and the Anbaukalender use (see planSowingDate.ts).
   * Skips silently what cannot be computed: a sowing date without a propagation
   * duration, a harvest start without a growth duration. Those cells have no editor.
   */
  const applyLinkedDateValue = async (
    params: GridRenderEditCellParams<PlantingPlanRow>,
    source: LinkedDateField,
    value: Date | null,
  ): Promise<void> => {
    setLinkedPartnerHighlight(null);
    const isoValue = toIsoDateString(value);
    if (!isoValue) {
      return;
    }
    const row = params.api.getRowWithUpdatedValues(params.id, params.field) as PlantingPlanRow;
    const linkedDates = plannedDatesFromColumn(row, source, isoValue, cropById.get(row.crop ?? undefined));
    if (linkedDates.planting_date && source !== "planting_date" && isDirectSowingPlan(row) && isSowingColumnVisible) {
      // Planting shows "—" and has no editor, so the row itself takes the date (#3208).
      await gridCommandApiRef.current?.setDraftValues(params.id, { planting_date: linkedDates.planting_date });
    }
    const carriedFields: string[] = [];
    linkedPartnerUpdateInProgressRef.current = true;
    try {
      for (const [field, partnerValue] of Object.entries(linkedDates)) {
        if (field === source || params.api.getCellMode(params.id, field) !== "edit") continue;
        await params.api.setEditCellValue({ id: params.id, field, value: toGridDateValue(partnerValue, uiLanguage) });
        carriedFields.push(field);
      }
    } finally {
      linkedPartnerUpdateInProgressRef.current = false;
    }
    if (carriedFields.length > 0) setLinkedPartnerHighlight({ rowId: params.id, fields: carriedFields });
  };

  const getMobileSowingDateDisabledReason = (form: MobileCreateFormState): string | null =>
    sowingDateDisabledReason(form, findPlanCrop(crops, form.crop), t);
  const getMobileSowingDateFromPlantingDate = (form: MobileCreateFormState): string =>
    sowingDateFromPlantingDate(form, findPlanCrop(crops, form.crop), uiLanguage);
  const getMobilePlantingDateFromSowingDate = (form: MobileCreateFormState): string =>
    plantingDateFromSowingDate(form, findPlanCrop(crops, form.crop), uiLanguage);
  const getMobileRecalculatedValues = (form: MobileCreateFormState) => ({
    ...planFormSavedPlanningType(form, mobileEditRow),
    ...(readIndividualPlacementChoice(form.bed) || mobileFormRows || mobileDirectArea?.layout ? {}
      : planFormAreaAndPlants(form, findPlanCrop(crops, form.crop), mobileEditRow, mobileLastEditedField, measurements)),
  });
  const getMobileHarvestStart = (form: MobileCreateFormState) => {
    const harvest = planFormHarvestStart(form, findPlanCrop(crops, form.crop), mobileEditRow, uiLanguage);
    const fixed = Boolean(mobileEditRow?.harvest_date_is_explicit && !mobileEditRow.carried_over);
    return harvest && {
      value: harvest.value,
      disabledReason: harvest.lock && harvestStartLockText(harvest.lock, t),
      ...(fixed ? { released: Boolean(form.releases_harvest_date) } : {}),
    };
  };
  const getMobilePropagationChange = (form: MobileCreateFormState): Partial<PlantingPlan> =>
    propagationChange(form, findPlanCrop(crops, form.crop), uiLanguage);
  // A recorded start has no planned dates to send along (#2772).
  const getMobilePlannedSchedule = (form: MobileCreateFormState): Partial<PlantingPlan> =>
    form.records_actual_start ? {} : { ...getSupplementalPlannedDates(form), ...getMobilePropagationChange(form) };

  const getDisplayArea = (row: PlantingPlanRow): string => {
    if (isIndividualPlacement(row)) return "—";
    const explicitArea = toNumericValue(row.area_m2);
    if (explicitArea !== null) {
      return formatPlanArea(explicitArea, measurements);
    }
    if (typeof row.plants_count === "number" && !hasExplicitRows(row)) {
      const density = getPlantDensityForCrop(String(row.crop), row.growing_method);
      if (density) {
        return formatPlanArea(density.areaFor(row.plants_count), measurements);
      }
    }
    return "—";
  };

  const getCultivationTypeLabel = useCallback((row: PlantingPlanRow): string => (
    cultivationTypeOptions.find((item) => item.value === row.cultivation_type)?.label ?? ""
  ), [cultivationTypeOptions]);

  const sortProjection = useMemo(() => ({
    mode: `${displayDateMode}:${numberLocale}:${crops.length}:${locationById.size}:${seasonBounds?.minDate ?? ""}:${seasonBounds?.maxDate ?? ""}`,
    getValue: createPlantingPlanSortValueReader<PlantingPlanRow>({
      getPlantingPatternLabel: (row) => {
        const pattern = getPlantingPattern(row);
        return pattern ? t(PLANTING_PATTERN_LABELS[pattern]) : null;
      },
      getBedMetres: getRowBedMetres,
      getDisplayedDate,
      getBedLabel: getGridBedLabel,
      getCropLabel,
      getCultivationLabel: getPlanCultivationLabel,
      getPlanningTypeLabel: (row) => planningTypeOptions.find((option) => option.value === getRowPlanningType(row))?.label ?? "",
      getSeasonStatusLabel: (row) => {
        const status = getRowSeasonStatus(row);
        return status ? t(`plantingPlans:seasonStatus.labels.${status}`) : "";
      },
      getExpectedHarvestKg: (row) => getExpectedHarvestSortValue(row.expected_harvest),
    }),
  }), [displayDateMode, getCropLabel, getPlanCultivationLabel, getDisplayedDate, getGridBedLabel, getRowBedMetres, getRowPlanningType, getRowSeasonStatus, planningTypeOptions, t, numberLocale, crops.length, locationById.size, seasonBounds?.minDate, seasonBounds?.maxDate]);

  const toSearchRecordInput = useCallback((row: PlantingPlanRow): PlantingPlanSearchRecordInput => {
    const linkedCrop = typeof row.crop === "number" ? cropById.get(row.crop) : undefined;
    const bedId = resolveBedCellValue(row.bed, row);
    const linkedBed = bedById.get(bedId);
    const linkedField = linkedBed ? fieldById.get(linkedBed.field) : undefined;
    const linkedLocation = linkedField ? locationById.get(linkedField.location) : undefined;
    const cropLabel = formatCropDisplayName({
      name: linkedCrop?.name,
      crop_name: row.crop_name,
      crop_display_name: row.crop_display_name ?? linkedCrop?.crop_display_name,
      variety: linkedCrop?.variety,
      crop_variety: row.crop_variety,
    }) || (cropOptions.find((option) => option.value === row.crop)?.label ?? "");
    return {
      id: row.id,
      cropLabel,
      cropName: getCropDisplayName({
        name: linkedCrop?.name,
        crop_name: row.crop_name,
        crop_display_name: row.crop_display_name ?? linkedCrop?.crop_display_name,
      }),
      cropSynonyms: linkedCrop?.crop_species_search_names ?? [],
      cultivationType: row.cultivation_type ?? "",
      cultivationTypeLabel: cultivationTypeOptions.find((item) => item.value === row.cultivation_type)?.label ?? "",
      cultivationTypeShortLabel: getPlanCultivationLabel(row),
      locationId: linkedLocation?.id ?? row.location_id ?? null,
      locationName: linkedLocation?.name ?? toOptionalString(row.location_name) ?? "",
      fieldId: linkedField?.id ?? row.field_id ?? null,
      fieldName: linkedBed?.field_name ?? linkedField?.name ?? toOptionalString(row.field_name) ?? "",
      bedName: linkedBed?.name ?? toOptionalString(row.bed_name) ?? "",
      plantingPattern: getPlantingPattern(row),
      notesText: stripMarkdown(row.notes ?? ""),
      dateLanguage: uiLanguage,
      plantingDate: getDisplayedDate(row, 'planting_date'),
      sowingDate: getDisplayedDate(row, 'sowing_date'),
      harvestDate: getDisplayedDate(row, 'harvest_date'),
      harvestEndDate: getDisplayedDate(row, 'harvest_end_date'),
      rotationStatus: row.isNew ? null : getTableRotationStatus(row.rotation_status, row.rotation_findings),
      hasHarvestOverlap: (getRowHarvestOverlaps(row)?.length ?? 0) > 0,
      carriedOver: row.carried_over,
      hasTimingWindowFinding: (getRowTimingWindowFindings(row)?.length ?? 0) > 0,
    };
  }, [bedById, cropById, cropOptions, cultivationTypeOptions, fieldById, locationById, getPlanCultivationLabel, getDisplayedDate, getRowHarvestOverlaps, getRowTimingWindowFindings, uiLanguage]);
  const persistedRows = useMemo(() => getVisibleMobileRows(mobileRows), [mobileRows]);
  const search = usePlantingPlanSearch({
    rows: persistedRows,
    toRecordInput: toSearchRecordInput,
    projectId: activeProjectId ?? null,
    restoredView,
  });
  // The column menu closes itself on click; open the panel once it is gone
  // so the menu's focus restore does not fight the panel for focus.
  const openFilterPanel = useCallback((): void => {
    window.setTimeout(() => setIsFilterPanelOpen(true), 0);
  }, []);
  const isRowVisible = search.isRowVisible;
  const { pinnedPlanId, flashingPlanId, pinCreatedPlan } = useCreatedPlanPin(search.sortKey);
  const mobileListRows = useMemo(
    () => withPinnedRowFirst(search.sortedRows, persistedRows, pinnedPlanId),
    [persistedRows, pinnedPlanId, search.sortedRows],
  );
  const gridExternalFilter = useMemo<ExternalRowFilter<PlantingPlanRow>>(() => ({
    isRowVisible,
    onOpenFilterPanel: openFilterPanel,
    highlightedNoteRowIds: search.noteMatchIds,
  }), [isRowVisible, openFilterPanel, search.noteMatchIds]);
  const hasDraftRows = mobileRows.some((row) => row.isNew);
  const showDesktopSearchEmptyState = search.isActive && search.shownCount === 0 && !hasDraftRows;

  const getPlantsCountLabel = (row: PlantingPlanRow): string => (
    typeof row.plants_count === "number" && !Number.isNaN(row.plants_count)
      ? isIndividualPlacement(row) || hasExplicitRows(row)
        ? formatLocalizedNumber(row.plants_count, numberLocale) : `≈ ${Math.round(row.plants_count)}`
      : "—"
  );

  const clipboardColumns = useMemo(() => [
    {
      field: "crop",
      headerName: t("plantingPlans:columns.crop"),
      getValue: getCropLabel,
    },
    {
      field: "cultivation_type",
      headerName: t("plantingPlans:columns.cultivationType"),
      getValue: getCultivationTypeLabel,
    },
    {
      field: "growing_method",
      headerName: t("plantingPlans:columns.growingMethod"),
      getValue: getGrowingMethodLabel,
    },
    {
      field: "bed",
      headerName: bedColumnLabel,
      getValue: getGridBedLabel,
    },
    {
      field: "sowing_date",
      headerName: t("plantingPlans:columns.sowingDate"),
      getValue: (row: PlantingPlanRow) => formatDateForDisplay(getDisplayedDate(row, 'sowing_date')),
    },
    {
      field: "planting_date",
      headerName: t("plantingPlans:columns.plantingDate"),
      getValue: (row: PlantingPlanRow) => formatDateForDisplay(getDisplayedDate(row, 'planting_date')),
    },
    {
      field: "harvest_date",
      headerName: t("plantingPlans:columns.harvestStartDate"),
      getValue: (row: PlantingPlanRow) => displayedPlanDates(getColumnDates(row, 'harvest_date'), displayDateMode)
        .map(formatDateForDisplay).join(' · ') || '—',
    },
    {
      field: "harvest_end_date",
      headerName: t("plantingPlans:columns.harvestEndDate"),
      getValue: (row: PlantingPlanRow) => displayedPlanDates(getColumnDates(row, 'harvest_end_date'), displayDateMode)
        .map(formatDateForDisplay).join(' · ') || '—',
    },
    {
      field: "area_m2",
      headerName: t("plantingPlans:columns.areaM2", { unit: measurements.unit("area") }),
      getValue: getDisplayArea,
    },
    {
      field: "plants_count",
      headerName: t("plantingPlans:columns.plantsCount"),
      getValue: getPlantsCountLabel,
    },
    ...(isRowCountColumnVisible ? [{
      field: "row_count",
      headerName: t("plantingPlans:rows.layout"),
      getValue: (row: PlantingPlanRow) => row.row_count ? formatLocalizedNumber(row.row_count, numberLocale) : "—",
    }] : []),
    {
      field: "notes",
      headerName: t("common:fields.notes"),
      getValue: (row: PlantingPlanRow) => getPlainExcerpt(row.notes ?? "", 120),
    },
  ], [
    bedColumnLabel,
    getGridBedLabel,
    getCropLabel,
    getCultivationTypeLabel,
    getGrowingMethodLabel,
    getDisplayArea,
    getPlantsCountLabel,
    getDisplayedDate,
    getColumnDates,
    displayDateMode,
    formatDateForDisplay,
    isRowCountColumnVisible,
    measurements,
    numberLocale,
    t,
  ]);

  const mapPlanToRow = (plan: PlantingPlan): PlantingPlanRow => {
    const areaFromApi = toNumericValue(plan.area_usage_sqm);
    const linkedBed = plan.bed ? bedById.get(plan.bed) : undefined;
    const linkedFieldId = linkedBed?.field ?? plan.parcel ?? undefined;
    const linkedField = linkedFieldId === undefined ? undefined : fieldById.get(linkedFieldId);
    const locationId = linkedField?.location ?? plan.site ?? plan.parcel_location_id ?? undefined;
    const linkedLocation = locationId === undefined ? undefined : locationById.get(locationId);
    return {
      ...plan,
      saved_crop: plan.crop,
      saved_planning_type: plan.planning_type,
      id: plan.id!,
      crop: plan.crop,
      cultivation_type: plan.cultivation_type ?? "",
      crop_name: plan.crop_name || "",
      bed: plan.bed,
      bed_width_bed_id: plan.bed ?? null,
      bed_width_date: plan.planting_date ?? null,
      bed_name: plan.bed_name || "",
      field_id: linkedFieldId,
      field_name: linkedField?.name ?? plan.parcel_name ?? undefined,
      location_id: locationId,
      location_name: linkedLocation?.name ?? plan.site_name ?? undefined,
      planting_date: plan.planting_date,
      harvest_date: plan.harvest_date,
      harvest_end_date: plan.harvest_end_date,
      quantity: plan.quantity,
      // Backend field name is area_usage_sqm, map to area_m2 for grid
      area_m2: areaFromApi ?? undefined,
      // plants_count computed by backend serializer
      plants_count: plan.plants_count ?? null,
      notes: plan.notes || "",
      note_attachment_count: plan.note_attachment_count ?? 0,
    };
  };
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const openImportDialog = () => setImportDialogOpen(true);
  const importActionLabel = t('plantingPlans:import.action');
  const importAction = (
    <AppTooltip title={importActionLabel}>
      <IconButton
        aria-label={importActionLabel}
        aria-haspopup="dialog"
        onClick={openImportDialog}
        sx={{ width: 44, height: 44, flexShrink: 0 }}
      >
        <FileUploadOutlinedIcon />
      </IconButton>
    </AppTooltip>
  );
  const exportAction = (
    <>
      {importAction}
      <PlantingPlanExportAction
        projectId={activeProjectId}
        filterVisible={(plan) => !search.isRowVisible || search.isRowVisible(mapPlanToRow(plan))}
        sortOrderIds={() => (isMobile ? search.sortedRows : desktopOrder.current).map(row => row.id)}
      />
    </>
  );
  const sizingContents = useMemo<GridSizingContents<PlantingPlanRow>>(() => {
    const columnMeasurements: Record<string, ColumnMeasurement<PlantingPlanRow>> = Object.fromEntries(clipboardColumns.map(column => [
      column.field, { cell: (row: PlantingPlanRow) => ({ text: column.getValue(row) }) },
    ]));
    columnMeasurements.crop = { cell: row => ({ text: getCropLabel(row), extra: row.carried_over ? 24 : 0 }), defaultMax: 280 };
    columnMeasurements.cultivation_type = { cell: row => ({ text: getPlanCultivationLabel(row) }) };
    columnMeasurements.bed = {
      cell: row => {
        const status = getTableRotationStatus(row.rotation_status, row.rotation_findings);
        const individual = isIndividualPlacement(row);
        const readOnly = individual || Boolean(row.carried_over);
        const { name } = getBedPath(row);
        const label = getGridBedLabel(row);
        const showRotation = status === 'conflict' || status === 'info' || (!readOnly && status === 'accepted');
        const rotationWidth = showRotation ? (readOnly ? 16 : hasCoarsePointer ? 46 : 34) : 0;
        return {
          text: label === '—' ? t('plantingPlans:placeholders.selectArea') : label,
          fontWeight: name ? 500 : 400,
          extra: (individual ? 24 : 0) + rotationWidth
            + (row.carried_over && getRowHarvestOverlaps(row)?.length ? 16 : 0)
            + (row.companion_findings?.some(finding => finding.kind === 'bad') ? 16 : 0),
        };
      },
      defaultMax: 320,
    };
    columnMeasurements.notes = {
      cell: row => {
        const iconCount = Number(Boolean(row.notes?.trim())) + Number((row.note_attachment_count ?? 0) > 0);
        return { text: iconCount ? '' : '—', extra: iconCount * 22 };
      },
      defaultMax: 90,
    };
    const dateHeaders = {
      sowing_date: t('plantingPlans:tableHeaders.sowingDate'),
      planting_date: t('plantingPlans:tableHeaders.plantingDate'),
      harvest_date: t('plantingPlans:tableHeaders.harvestStartDate'),
      harvest_end_date: t('plantingPlans:tableHeaders.harvestEndDate'),
    };
    // The placeholder is at least as wide as any date, so a column that shows it shows both (#3259).
    const dateEditor = {
      text: getDatePlaceholder(t('common:dateFormatPlaceholder'), uiLanguage),
      extra: displayDateMode === 'planned' ? DATE_EDITOR_CHROME_WIDTH : ACTUAL_DATE_EDITOR_CHROME_WIDTH,
    };
    for (const field of PLANTING_PLAN_DATE_COLUMNS) {
      columnMeasurements[field] = {
        header: { text: dateHeaders[field] },
        editor: dateEditor,
        cell: row => {
          const dates = getColumnDates(row, field);
          const hasTimingWarning = (field === 'sowing_date' || field === 'planting_date')
            && hasTimingWindowFinding(row, field);
          return {
            text: formatDateForDisplay(getDisplayedDate(row, field)),
            fontWeight: displayDateMode !== 'planned' && planDateDeviation(dates) ? 700 : 400,
            extra: (hasTimingWarning ? 20 : 0)
              + ((field === 'harvest_date' || field === 'harvest_end_date') && showsFixedDateLock(row, field) ? 20 : 0),
          };
        },
      };
    }
    return { rows: persistedRows, ready: !isPlansLoading && !isHierarchyLoading,
      scope: `${numberLocale}:${uiLanguage}:${activeSeasonId ?? ''}:${displayDateMode}:${hasCoarsePointer}:${measurements.system}`,
      measurements: columnMeasurements };
  }, [activeSeasonId, clipboardColumns, displayDateMode, formatDateForDisplay, getBedPath, getColumnDates, getCropLabel,
    getDisplayedDate, getGridBedLabel, getPlanCultivationLabel, getRowHarvestOverlaps, hasCoarsePointer, hasTimingWindowFinding, isHierarchyLoading,
    isPlansLoading, measurements.system, numberLocale, persistedRows, showsFixedDateLock, t, uiLanguage]);
  const columnSizing = useGridColumnSizing<PlantingPlanRow>(columns, "plantingPlans", userId, activeProjectId, sizingContents);

  const getClipboardRowValues = useCallback((row: PlantingPlanRow): string[] => (
    clipboardColumns.map((column) => (
      column.getValue
        ? column.getValue(row)
        : formatClipboardValue(row[column.field as keyof PlantingPlanRow])
    ))
  ), [clipboardColumns]);

  const copyClipboardRows = useCallback(async (
    rows: readonly string[][],
    successMessage: string,
  ): Promise<void> => {
    await copyRowsToClipboard({
      rows,
      successMessage,
      errorMessage: t("common:messages.copyError"),
      errorLogMessage: "Error copying planting plan data",
    });
  }, [t]);

  const handleCopyPlantingPlan = useCallback((row: PlantingPlanRow): void => {
    void copyClipboardRows(
      [getClipboardRowValues(row)],
      t("plantingPlans:messages.plantingPlanCopied"),
    );
  }, [copyClipboardRows, getClipboardRowValues, t]);

  const toggleCardExpanded = (id: string | number): void => {
    setExpandedCardIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const openMobileCreateDialog = useCallback((
    prefill?: { cropId?: number | null; bedId?: number | null },
  ): void => {
    setMobileCreateError("");
    setMobileCreateErrorAction(null);
    setMobileFieldErrors({});
    setMobileInvalidFocusSeq(0);
    setMobileEditId(null);
    setMobileFormRows(null);
    setMobileCreateForm(buildMobileCreateForm(prefill, findPlanCrop(crops, String(prefill?.cropId))));
    setMobileLastEditedField(null);
    resetRotationAcceptance(null, "");
    setIsMobileCreateOpen(true);
  }, [crops, resetRotationAcceptance]);

  // The form keeps its state while it fades out (#3576); every opening sets it anew.
  const closeMobileCreateDialog = (): void => {
    setIsMobileCreateOpen(false);
  };

  const handleMobileLinkedFieldEdited = (field: "area_m2" | "plants_count"): void => {
    setMobileLastEditedField(field);
    setAreaNotice(null);
  };

  useEffect(() => {
    if (!isMobile || mobilePrefillHandledRef.current) {
      return;
    }
    if (initialSelection.cropId === null && initialSelection.bedId === null) {
      return;
    }
    if ((initialSelection.bedId !== null && beds.length === 0)
      || (initialSelection.cropId !== null && crops.length === 0)) {
      return;
    }
    openMobileCreateDialog({
      cropId: initialSelection.cropId,
      bedId: initialSelection.bedId,
    });
    mobilePrefillHandledRef.current = true;
  }, [isMobile, initialSelection.cropId, initialSelection.bedId, beds.length, crops.length, openMobileCreateDialog]);

  const openMobileActionMenu = (
    event: ReactMouseEvent<HTMLElement>,
    row: PlantingPlanRow,
  ): void => {
    event.stopPropagation();
    setMobileActionMenuAnchor(event.currentTarget);
    setMobileActionMenuRow(row);
  };

  const closeMobileActionMenu = (): void => {
    setMobileActionMenuAnchor(null);
    setMobileActionMenuRow(null);
  };

  const openDetailsForPlan = (planId: number, anchor?: HTMLElement | null): void => {
    if (onOpenDetails) onOpenDetails(planId, { query: search.query, filters: search.filters, sortKey: search.sortKey }, anchor);
    else void navigate(plantingPlanDetailPath(planId));
  };

  const getPlanNavigationActions = (row: PlantingPlanRow): PlanMenuNavigationAction[] => {
    const planId = typeof row.id === 'number' && row.id > 0 && !row.isNew ? row.id : null;
    const cropId = crops.some(crop => crop.id === row.crop) ? row.crop : null;
    const bedId = row.bed && bedById.has(row.bed) ? row.bed : null;
    const originSeasonId = row.carried_over ? row.season : null;
    return [
      {
        id: 'plan-details', label: t('plantingPlans:details.title'), icon: <ArticleOutlinedIcon fontSize="small" />,
        disabledReason: planId ? undefined : t('plantingPlans:details.saveFirst'),
        activate: anchor => {
          if (planId) openDetailsForPlan(planId, anchor);
        },
      },
      {
        id: 'plan-crop', label: t('plantingPlans:details.openCrop'), icon: <GrassOutlinedIcon fontSize="small" />,
        disabledReason: cropId ? undefined : t('plantingPlans:details.missingCrop'),
        activate: () => { if (cropId) void navigate(`/app/crops?cropId=${cropId}`); },
      },
      ...(planId && isIndividualPlacement(row) && row.parcel_location_id ? [{
        id: 'plan-placement', label: t(activeProjectMembership ? 'fields:individualPlants.editPlants' : 'fields:individualPlants.openGraphic'),
        icon: <GridViewOutlinedIcon fontSize="small" />,
        activate: () => {
          if (row.parcel_location_id) void navigate(individualPlantGraphicPath(planId, row.parcel_location_id, Boolean(activeProjectMembership)));
        },
      }] : [{
        id: 'plan-bed', label: t('plantingPlans:details.openBed'), icon: <GridViewOutlinedIcon fontSize="small" />,
        disabledReason: bedId ? undefined : t('plantingPlans:details.missingBed'),
        activate: () => { if (bedId) void navigate(getEntityDetailPath('bed', bedId)); },
      }]),
      ...(planId && originSeasonId && outletContext?.switchActiveSeason ? [{
        id: 'plan-origin-season', label: t('plantingPlans:carriedOver.openOrigin'),
        icon: <ArticleOutlinedIcon fontSize="small" />,
        activate: () => outletContext.switchActiveSeason?.(
          originSeasonId, `${PLANTING_PLANS_PATH}?planId=${planId}`,
        ),
      }] : []),
    ];
  };

  const getPlanRecordActions = (row: PlantingPlanRow): PlanMenuNavigationAction[] => {
    const planId = hasPersistedPlanId(row) ? row.id : null;
    const cropAvailable = row.crop !== null && cropById.has(row.crop);
    const harvestUnavailable = getPlanHarvestUnavailableReason(row, activeSeason, cropAvailable);
    const harvestDisabledReason = harvestUnavailable === 'saveFirst'
      ? t('plantingPlans:details.saveFirst')
      : harvestUnavailable === 'missingCrop'
        ? t('plantingPlans:details.missingCrop')
        : harvestUnavailable === 'unavailableInSeason'
          ? t('plantingPlans:actions.harvestUnavailableInSeason')
          : undefined;
    const lossDisabledReason = planId ? undefined : t('plantingPlans:details.saveFirst');
    const areaLabel = buildPlanAreaHierarchyLabel(row, {
      includeLocation: hasMultipleLocationsWithBeds,
    });
    const planSeasonLabel = row.origin_season_label
      ?? outletContext?.projectSeasons?.find(item => item.id === row.season)?.label
      ?? activeSeason?.label;
    const cropLabel = getCropLabel(row);

    return [
      {
        id: 'record-harvest',
        label: t('plantingPlans:actions.recordHarvest'),
        icon: <ShoppingBasketOutlinedIcon fontSize="small" />,
        disabledReason: harvestDisabledReason,
        activate: anchor => {
          if (!planId || row.crop === null || harvestUnavailable !== null) return;
          setQuickHarvest({
            plan: {
              id: planId,
              crop: row.crop,
              cropLabel,
              label: buildPlanRecordDetailsLabel({
                areaLabel,
                seasonLabel: planSeasonLabel,
                plantingDate: row.planting_date,
              }),
            },
            initialDate: resolvePlanHarvestInitialDate(row, activeSeason),
            returnFocusAnchor: anchor ?? null,
          });
        },
      },
      {
        id: 'record-loss',
        label: t('plantingPlans:cropLosses.add'),
        icon: <ReportProblemOutlinedIcon fontSize="small" />,
        disabledReason: lossDisabledReason,
        activate: anchor => {
          if (!planId) return;
          setQuickLoss({
            planId,
            initialDate: resolvePlanLossInitialDate(row, activeSeason),
            planContext: buildCropLossPlanContext(row, {
              cropLabel: cropLabel === '—' ? '' : cropLabel,
              fallbackCropLabel: tHarvest('planNumber', { id: planId }),
              areaLabel,
              seasonLabel: planSeasonLabel,
            }),
            returnFocusAnchor: anchor ?? null,
          });
        },
      },
    ];
  };

  const getDerivedAreaFromRow = (row: PlantingPlanRow): number | null => (
    derivePlanAreaSqm(row, getPlantDensityForCrop(String(row.crop ?? ""), row.growing_method))
  );

  const getRequestedAreaForValidation = (row: PlantingPlanRow): number | null => {
    if (lastEditedFieldRef.current === "plants_count") {
      const plantsCount = toAreaNumericValue(row.plants_count, numberLocale);
      const density = getPlantDensityForCrop(String(row.crop ?? ""), row.growing_method);
      if (plantsCount !== null && density) {
        return density.areaFor(plantsCount);
      }
    }

    return toAreaNumericValue(row.area_m2, numberLocale);
  };

  const getPlanBedId = (row: PlantingPlanRow): number | null => {
    const rowRecord = row as PlantingPlanRow & {
      bed_id?: unknown;
    };
    const bedValue: unknown = (row as { bed?: unknown }).bed;
    const directBedId = toOptionalNumber(bedValue);
    if (directBedId !== undefined) {
      return directBedId;
    }
    const apiBedId = toOptionalNumber(rowRecord.bed_id);
    if (apiBedId !== undefined) {
      return apiBedId;
    }
    if (
      bedValue &&
      typeof bedValue === "object" &&
      "id" in bedValue
    ) {
      return toOptionalNumber((bedValue as { id?: unknown }).id) ?? null;
    }
    return null;
  };

  /**
   * The bed's capacity in the row's period, from the backend's shared
   * capacity rule (farm/services/bed_capacity.py) — the same rule the bed
   * options in the inline bed picker use, so a bed offered there is never
   * rejected here. Null skips the check (no bed, no bed area, or the check
   * failed: a failed check never blocks a save).
   */
  const fetchCapacityForRow = async (editedRow: PlantingPlanRow): Promise<AreaCapacity | null> => {
    // The bed is asked about the period the edited dates lead to (#3212).
    const row = withLinkedHarvestDates(editedRow, cropById.get(editedRow.crop ?? undefined));
    const rowBedId = getPlanBedId(row);
    if (rowBedId === null) {
      return null;
    }
    const plantingDate = toPlanIsoDate(row.planting_date);
    if (!plantingDate) {
      // Without a period only the bed's own size limits the area.
      const linkedBed = bedById.get(rowBedId);
      const bedArea = capacityArea(linkedBed?.area_sqm, linkedBed?.length_m, linkedBed?.width_m);
      return bedArea === null ? null : { bedArea, occupiedArea: 0, availableArea: bedArea, areaCapacityKnown: true };
    }
    const endDate = getPlanOccupancyEndIso(row);
    const harvestStartDate = toPlanIsoDate(row.harvest_date);
    const cropId = typeof row.crop === "number" && row.crop > 0 ? row.crop : null;
    try {
      const { data } = await plantingPlanAPI.remainingArea({
        bed_id: rowBedId,
        start_date: plantingDate,
        ...(endDate ? { end_date: endDate } : {}),
        ...(endDate && harvestStartDate && harvestStartDate >= plantingDate ? { harvest_start_date: harvestStartDate } : {}),
        ...(cropId ? { crop_id: cropId } : {}),
        ...(!row.isNew && typeof row.id === "number" ? {
          exclude_plan_id: row.id,
          ...(row.cultivation_type === undefined ? {} : { cultivation_type: row.cultivation_type }),
        } : {}),
        // A row that knows its method sends it, blank for none (#2912).
        ...(cropId && row.growing_method !== undefined
          ? { growing_method_id: toGrowingMethodId(row.growing_method) ?? "" } : {}),
      });
      return areaCapacityFromResponse(data);
    } catch (error) {
      console.error("Error checking the remaining bed area:", error);
      return null;
    }
  };

  const buildAreaAndPlantsDraft = (
    row: Pick<PlantingPlanRow, "crop" | "plants_count" | "growing_method" | "quantity"> | undefined,
    nextArea: number,
    fallbackCropId?: number,
    fallbackPlantsCount?: number | null,
  ): Pick<PlantingPlanRow, "area_m2" | "plants_count"> => {
    const cropId = row?.crop ?? fallbackCropId;
    const crop = crops.find((item) => item.id === cropId);
    const density = planPlantDensity(crop, row?.growing_method);
    return {
      area_m2: nextArea,
      plants_count: density ? density.plantsFor(nextArea, row?.quantity) : row?.plants_count ?? fallbackPlantsCount,
    };
  };

  const buildAvailableAreaDraft = async (
    row: PlantingPlanRow,
  ): Promise<Pick<PlantingPlanRow, "area_m2" | "plants_count"> | null> => {
    const capacity = await fetchCapacityForRow(row);
    if (!capacity?.areaCapacityKnown || capacity.availableArea <= 0) {
      return null;
    }

    return buildAreaAndPlantsDraft(row, fittingPlanArea(capacity.availableArea, measurements.system));
  };

  /** Asks the bed again for a row whose area is still the suggested one (#3353). */
  const followAreaSuggestion = async (rowId: GridRowId): Promise<void> => {
    const isLatest = areaSuggestion.startRequest(rowId);
    const readRow = async (): Promise<PlantingPlanRow | undefined> => {
      let row: PlantingPlanRow | undefined;
      await gridCommandApiRef.current?.setEditCellValues?.(rowId, (current) => {
        row = current as PlantingPlanRow;
        return {};
      });
      return row;
    };
    const row = await readRow();
    if (!row || !getPlanBedId(row) || !areaSuggestion.isSuggestion(row)) return;
    // A half-typed date leads to no period yet.
    if ([row.planting_date, row.sowing_date, row.harvest_date].some((date) => hasInvalidDateText(date, uiLanguage))) return;
    const plantingDate = getPlantingDateToSave(row, cropById.get(row.crop ?? undefined));
    if (plantingDate && !isPlantingDateWithinSeason(plantingDate)) return;
    const capacity = await fetchCapacityForRow({ ...row, planting_date: plantingDate ?? "" });
    if (!capacity?.areaCapacityKnown || !isLatest()) return;
    const current = await readRow();
    if (!current || !isLatest() || getPlanBedId(current) !== getPlanBedId(row)
      || !areaSuggestion.isSuggestion(current)) return;
    const suggestion = areaSuggestion.suggest(
      current, capacity.availableArea, getPlantDensityForCrop(String(current.crop ?? ""), current.growing_method),
    );
    linkedPartnerUpdateInProgressRef.current = true;
    try {
      await gridCommandApiRef.current?.setEditCellValues?.(rowId, () => suggestion);
    } finally {
      linkedPartnerUpdateInProgressRef.current = false;
    }
  };
  // After the change that asked for it has reached the row.
  followAreaSuggestionRef.current = (rowId) => {
    window.setTimeout(() => void followAreaSuggestion(rowId), 0);
  };

  // The edited plan's own removed bed stays its current value, shown but not selectable.
  const mobileEditRow = mobileEditId === null ? undefined : mobileRows.find((row) => row.id === mobileEditId);
  const mobileKnownAreasSqm = [
    mobileEditRow && getDerivedAreaFromRow(mobileEditRow),
    // The size of a bed measured in metres has no exact text in ft².
    measurements.system === "metric" ? null : toNumericValue(bedById.get(Number(mobileCreateForm.bed))?.area_sqm),
  ].filter((area): area is number => typeof area === "number");
  const mobileDirectArea = mobileEditRow && isDirectAreaPlacement(mobileEditRow) ? mobileEditRow : null;
  const mobileEditBedOptions = mobileEditRow && getHistoricalAreaKind(mobileEditRow) === "bed"
    ? [{
      value: Number(mobileEditRow.bed), label: getBedAreaLabel(mobileEditRow),
      historicalSuffix: t("plantingPlans:historicalAreaSuffix.bed"),
    }, ...bedOptions]
    : bedOptions;

  const mobileRotationKey = buildRotationKey(
    mobileCreateForm.crop,
    mobileCreateForm.bed,
    mobileCreateForm.planting_date,
  );

  // Takes the typed planned start over as the actual one: the form then saves it without a planned date (#2772).
  const recordMobilePlannedStart = (): void => {
    setMobileCreateError("");
    setMobileCreateErrorAction(null);
    setMobileFieldErrors((previous) => {
      if (!previous.planting_date && !previous.sowing_date) return previous;
      const next = { ...previous };
      delete next.planting_date;
      delete next.sowing_date;
      return next;
    });
    setMobileCreateForm((previous) => ({
      ...previous, records_actual_start: true, sowing_date: "", harvest_date: undefined, ...clearSupplementalPlannedDates,
    }));
    setMobileDateFocusSeq((seq) => seq + 1);
  };

  // The reverse (#3205): a date the calendar has not reached yet is planned, not recorded.
  const planMobileActualDate = (): void => {
    setMobileCreateError("");
    setMobileCreateErrorAction(null);
    setMobileFieldErrors((previous) => {
      const next = { ...previous };
      delete next.planting_date;
      return next;
    });
    setMobileCreateForm((previous) => {
      const next = { ...previous, records_actual_start: false };
      return { ...next, sowing_date: getMobileSowingDateFromPlantingDate(next) };
    });
    setMobileDateFocusSeq((seq) => seq + 1);
  };

  const validateMobileFormState = (
    form: MobileCreateFormState, freeAreaUnknown = false, otherSeasonOffered = false,
  ) => {
    const individual = Boolean(readIndividualPlacementChoice(form.bed));
    return validatePlanForm(
      form,
      findPlanCrop(crops, form.crop),
      {
        bounds: seasonBounds,
        contains: otherSeasonOffered ? () => true : isPlantingDateWithinSeason,
        recordable: activeSeason ? {
          label: activeSeason.label,
          isRecordable: (isoDate) => isRecordablePlannedStart(isoDate, activeSeason.start_date, formatDateToAPI(new Date())),
        } : undefined,
      },
      numberLocale,
      t,
      {
        individual,
        requiresBed: !mobileDirectArea,
        hideAreaAndPlants: Boolean(mobileDirectArea?.layout),
        plantsFromRows: mobileFormRows !== null,
        plannedDateOptional: mobileEditRow ? isActualOnlyPlan(mobileEditRow) : false,
        freeAreaUnknown,
        language: uiLanguage,
      },
    );
  };

  // Derive live visibility of already flagged field errors and recordable-start
  // alerts directly from the latest form state so multiple functional updates in
  // one event never clobber each other and no effect-driven setState is needed.
  const liveMobileValidation = Object.keys(mobileFieldErrors).length > 0
    ? validateMobileFormState(mobileCreateForm, mobileUnknownAreaForm !== null && !planFormAllocationChanged(
      mobileUnknownAreaForm, mobileCreateForm, mobileLastEditedField, measurements, mobileKnownAreasSqm, uiLanguage,
    ))
    : null;
  const visibleMobileFieldErrors: PlanFormFieldErrors = liveMobileValidation
    ? Object.fromEntries(
      (Object.keys(mobileFieldErrors) as PlanFormField[])
        .flatMap((field) => (
          liveMobileValidation.fieldErrors[field] ? [[field, liveMobileValidation.fieldErrors[field]]] : []
        )),
    )
    : mobileFieldErrors;
  const hideResolvedRecordableError = Boolean(
    mobileCreateErrorAction?.isDateMove
      && !(liveMobileValidation?.recordableStartMessage || liveMobileValidation?.futureActualMessage),
  );
  const displayedMobileCreateError = hideResolvedRecordableError ? "" : mobileCreateError;
  const displayedMobileErrorAction = !hideResolvedRecordableError
    && mobileCreateErrorAction?.message === mobileCreateError
    ? mobileCreateErrorAction.action
    : undefined;

  const validateMobileForm = (otherSeasonOffered = false): boolean => {
    // A new attempt asks for the free area again.
    setMobileUnknownAreaForm(null);
    const { fieldErrors, recordableStartMessage, futureActualMessage } = validateMobileFormState(
      mobileCreateForm, false, otherSeasonOffered,
    );
    const hasFieldErrors = Object.keys(fieldErrors).length > 0;
    setMobileFieldErrors(fieldErrors);
    if (hasFieldErrors) {
      const dateMoveMessage = recordableStartMessage ?? futureActualMessage;
      if (dateMoveMessage) {
        setMobileCreateError(dateMoveMessage);
        setMobileCreateErrorAction({
          message: dateMoveMessage,
          action: recordableStartMessage
            ? <RecordPlannedStartAction onClick={recordMobilePlannedStart} />
            : <UseAsPlannedDateAction onClick={planMobileActualDate} />,
          isDateMove: true,
        });
      } else {
        setMobileCreateError("");
        setMobileCreateErrorAction(null);
      }
      setMobileInvalidFocusSeq((seq) => seq + 1);
      return false;
    }
    setMobileCreateError("");
    setMobileCreateErrorAction(null);
    return true;
  };

  // Once the plan just created is in the list (first, see useCreatedPlanPin),
  // bring its card into view and move focus to its actions, so it can be
  // edited right away — also when the list was scrolled far down before.
  const revealMobilePlanIdRef = useRef<number | null>(null);
  const revealCreatedMobileCard = (planId: number): void => {
    revealMobilePlanIdRef.current = planId;
  };
  useEffect(() => {
    const planId = revealMobilePlanIdRef.current;
    if (planId === null || !mobileListRows.some((row) => row.id === planId)) {
      return;
    }
    revealMobilePlanIdRef.current = null;
    const card = document.querySelector<HTMLElement>(`[data-mobile-card-id="${planId}"]`);
    card?.scrollIntoView({ block: "center", behavior: "smooth" });
    card?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus({ preventScroll: true });
  }, [mobileListRows]);

  type MobileAreaResolution =
    | { proceed: true; areaPayload: Partial<PlantingPlan>; appliedAutoArea?: number }
    | { proceed: false };

  /**
   * Resolves the phone form's area/plants input against the bed's capacity,
   * reusing the table's shared capacity check (`fetchCapacityForRow`,
   * `areaValidationMode`, `AreaValidationDialog`).
   */
  const resolveMobileAreaForSave = async (
    isEdit: boolean,
    acceptedAreaSqm?: number,
  ): Promise<MobileAreaResolution> => {
    if (mobileDirectArea?.layout) {
      return { proceed: true, areaPayload: {} };
    }
    const extraRows = !isEdit && mobileFormRows ? mobileFormRows : {};
    if (acceptedAreaSqm !== undefined) {
      return { proceed: true, areaPayload: { ...planAreaInput(acceptedAreaSqm, true), ...extraRows } };
    }

    const areaForm = mobileFormRows ? { ...mobileCreateForm, plants_count: "" } : mobileCreateForm;
    const areaLastEdited = mobileFormRows ? "area_m2" : mobileLastEditedField;
    if (isEdit && mobileOpenedForm && !planFormAllocationChanged(
      mobileOpenedForm, mobileCreateForm, areaLastEdited, measurements, mobileKnownAreasSqm, uiLanguage,
    )) {
      return { proceed: true, areaPayload: {} };
    }
    const intent = planFormAreaIntent(
      areaForm,
      areaLastEdited,
      measurements,
      t,
      mobileKnownAreasSqm,
      { plantsFromRows: mobileFormRows !== null },
    );
    if (intent.kind === "none") {
      return { proceed: true, areaPayload: extraRows };
    }

    const density = intent.kind === "plants"
      ? getPlantDensityForCrop(mobileCreateForm.crop, mobileCreateForm.growing_method)
      : null;
    if (intent.kind === "plants" && !density) {
      // Plant-count-only for a crop without spacing keeps its meaning without taking free bed area.
      return {
        proceed: true,
        areaPayload: { area_input_value: intent.plantsCount, area_input_unit: "PLANTS" },
      };
    }

    const capacity = await fetchCapacityForRow({
      ...(isEdit && mobileEditRow ? mobileEditRow : { id: 0, isNew: true }),
      crop: Number(mobileCreateForm.crop) || null,
      bed: mobileDirectArea ? null : (Number(mobileCreateForm.bed) || null),
      planting_date: toIsoDateString(parseEditableDateText(mobileCreateForm.planting_date, uiLanguage)),
      cultivation_type: mobileCreateForm.cultivation_type,
      growing_method: toGrowingMethodId(mobileCreateForm.growing_method),
      ...(mobileCreateForm.planning_type ? { planning_type: mobileCreateForm.planning_type } : {}),
    } as PlantingPlanRow);

    if (!capacity) {
      return {
        proceed: true,
        areaPayload: {
          ...areaPlanInput(areaForm, areaLastEdited, measurements, t, mobileKnownAreasSqm),
          ...extraRows,
        },
      };
    }

    if (intent.kind === "auto") {
      if (!capacity.areaCapacityKnown) {
        setMobileUnknownAreaForm(mobileCreateForm);
        setMobileFieldErrors({ area_m2: t("plantingPlans:areaValidation.maxAreaUnknown") });
        setMobileInvalidFocusSeq((seq) => seq + 1);
        return { proceed: false };
      }
      const appliedArea = fittingPlanArea(capacity.availableArea, measurements.system);
      if (appliedArea > 0) {
        return {
          proceed: true,
          areaPayload: {
            ...areaPlanInput(areaForm, areaLastEdited, measurements, t, mobileKnownAreasSqm, appliedArea),
            ...extraRows,
          },
          appliedAutoArea: capacity.availableArea,
        };
      }
      openAreaValidationDialog({
        rowId: isEdit && mobileEditId !== null ? mobileEditId : 0,
        source: "mobile",
        requestedArea: 0,
        availableArea: capacity.availableArea,
        bedArea: capacity.bedArea,
        occupiedArea: capacity.occupiedArea,
        areaCapacityKnown: capacity.areaCapacityKnown,
        cropId: Number(mobileCreateForm.crop) || undefined,
        plantsCount: parseLocalizedNumber(mobileCreateForm.plants_count, numberLocale),
        mode: "noRemainingArea",
        successionLimit: capacity.successionLimit,
        occupyingPlans: capacity.occupyingPlans,
      });
      return { proceed: false };
    }

    const requestedArea = intent.kind === "area" ? intent.areaSqm : density!.areaFor(intent.plantsCount);
    const mode = areaValidationMode(capacity, requestedArea);
    if (mode === null) {
      return {
        proceed: true,
        areaPayload: {
          ...areaPlanInput(areaForm, areaLastEdited, measurements, t, mobileKnownAreasSqm),
          ...extraRows,
        },
      };
    }
    const freeArea = matchingFreeArea(capacity, requestedArea, measurements.system);
    if (freeArea !== null) {
      return {
        proceed: true,
        areaPayload: { ...planAreaInput(freeArea, true), ...extraRows },
      };
    }
    openAreaValidationDialog({
      rowId: isEdit && mobileEditId !== null ? mobileEditId : 0,
      source: "mobile",
      requestedArea,
      availableArea: capacity.availableArea,
      bedArea: capacity.bedArea,
      occupiedArea: capacity.occupiedArea,
      areaCapacityKnown: capacity.areaCapacityKnown,
      cropId: Number(mobileCreateForm.crop) || undefined,
      plantsCount: parseLocalizedNumber(mobileCreateForm.plants_count, numberLocale),
      mode,
      ...(mode === "bedLimit" ? {} : {
        successionLimit: capacity.successionLimit, occupyingPlans: capacity.occupyingPlans,
      }),
    });
    return { proceed: false };
  };

  const handleMobileCreate = async (acceptedAreaSqm?: number): Promise<void> => {
    if (mobileSaveRef.current || areaValidationDialogRef.current) {
      return;
    }
    const typedDate = mobileCreateForm.records_actual_start
      ? null : toIsoDateString(parseEditableDateText(mobileCreateForm.planting_date, uiLanguage));
    let otherSeasonOffered = false;
    if (typedDate && !isPlantingDateWithinSeason(typedDate)) {
      mobileSaveRef.current = true;
      otherSeasonOffered = Boolean(await findSeasonForPlannedStart(typedDate));
      mobileSaveRef.current = false;
    }
    if (!validateMobileForm(otherSeasonOffered)) {
      return;
    }
    const parent = readIndividualPlacementChoice(mobileCreateForm.bed);
    if (parent) {
      const cropId = Number(mobileCreateForm.crop);
      const crop = cropById.get(cropId);
      const date = toIsoDateString(parseEditableDateText(mobileCreateForm.planting_date, uiLanguage));
      if (!date || !crop || !mobileCreateForm.cultivation_type || !activeSeasonId) {
        if (!activeSeasonId) {
          setMobileCreateError(t('plantingPlans:emptyStates.states.seasons.description'));
          return;
        }
        validateMobileForm();
        return;
      }
      mobileSaveRef.current = true;
      setSavingMobile(true);
      let createdIndividualId: number | undefined;
      try {
        const wantsGeneration = isAutoAreaRequest(mobileCreateForm.plants_count, t('plantingPlans:placeholders.maxKeyword'));
        const count = exactIndividualCount(mobileCreateForm.plants_count);
        const positions = wantsGeneration ? await generateIndividualPositions(
          parent, crop, date, mobileCreateForm.plants_count, mobileCreateForm.growing_method,
          mobileCreateForm.cultivation_type,
        ) : [];
        if (positions === null) return;
        if (!wantsGeneration && count === null) {
          setMobileFieldErrors({ plants_count: t('fields:individualPlants.exactCountRequired') });
          setMobileInvalidFocusSeq((seq) => seq + 1);
          return;
        }
        const { data } = await plantingPlanGridAPI.create({
          crop: cropId, ...placementParentFields(parent),
          ...planFormStartDates(mobileCreateForm, crop, uiLanguage),
          cultivation_type: mobileCreateForm.cultivation_type, notes: mobileCreateForm.notes,
          growing_method: toGrowingMethodId(mobileCreateForm.growing_method),
          ...mobilePlanningTypeChange(mobileCreateForm),
          ...getSupplementalPlannedDates(mobileCreateForm), ...getMobilePropagationChange(mobileCreateForm),
          ...(positions.length ? { generatedPositions: positions } : { individual_count: count ?? undefined }),
        } as PlantingPlanRow);
        createdIndividualId = data.id;
        closeMobileCreateDialog();
      } catch (error) {
        if (!isRecordedStartSeasonCanceled(error)) showMobileSaveError(error);
        return;
      } finally {
        mobileSaveRef.current = false;
        setSavingMobile(false);
      }
      await reloadPlans();
      if (createdIndividualId) {
        pinCreatedPlan(createdIndividualId);
        revealCreatedMobileCard(createdIndividualId);
      }
      return;
    }

    mobileSaveRef.current = true;
    setSavingMobile(true);
    let createdPlanId: number | undefined;
    try {
      const areaResolution = await resolveMobileAreaForSave(false, acceptedAreaSqm);
      if (!areaResolution.proceed) {
        return;
      }
      // The grid's write handlers also offer the season of a recorded start (#2371).
      const response = await plantingPlanGridAPI.create({
        crop: Number(mobileCreateForm.crop),
        bed: Number(mobileCreateForm.bed),
        ...planFormStartDates(mobileCreateForm, findPlanCrop(crops, mobileCreateForm.crop), uiLanguage),
        ...getMobilePlannedSchedule(mobileCreateForm),
        cultivation_type: mobileCreateForm.cultivation_type,
        growing_method: toGrowingMethodId(mobileCreateForm.growing_method),
        ...mobilePlanningTypeChange(mobileCreateForm),
        notes: mobileCreateForm.notes || "",
        ...areaResolution.areaPayload,
        ...getRotationAcceptancePayload(mobileRotationKey),
      } as PlantingPlanRow);
      if (typeof response.data.id === "number") {
        createdPlanId = response.data.id;
      }
      if (areaResolution.appliedAutoArea !== undefined) {
        setAreaNotice({
          severity: "info",
          message: t("plantingPlans:areaValidation.maxAreaApplied", {
            area: formatPlanArea(areaResolution.appliedAutoArea, measurements),
          }),
        });
      }
      closeMobileCreateDialog();
    } catch (error) {
      if (!isRecordedStartSeasonCanceled(error)) showMobileSaveError(error);
      return;
    } finally {
      mobileSaveRef.current = false;
      setSavingMobile(false);
    }
    await reloadPlans();
    if (createdPlanId !== undefined) {
      pinCreatedPlan(createdPlanId);
      revealCreatedMobileCard(createdPlanId);
    }
  };

  const openMobileEditDialog = (row: PlantingPlanRow): void => {
    if (row.carried_over || isIndividualPlacement(row)) return;
    const derivedArea = getDerivedAreaFromRow(row);
    setMobileCreateError("");
    setMobileCreateErrorAction(null);
    setMobileFieldErrors({});
    setMobileInvalidFocusSeq(0);
    setDemandFocusField(undefined);
    setMobileEditId(row.id);
    setMobileFormRows(explicitRowFields(row));
    resetRotationAcceptance(
      row,
      buildRotationKey(String(row.crop ?? ""), String(row.bed ?? ""), formatEditableDate(row.planting_date, uiLanguage)),
    );
    const openedForm: MobileCreateFormState = {
      crop: String(row.crop ?? ""),
      bed: String(row.bed ?? ""),
      cultivation_type: (row.cultivation_type as PlanCultivationType) || "",
      growing_method: String(toGrowingMethodId(row.growing_method) ?? ""),
      planning_type: isPlanningType(row.planning_type) ? row.planning_type : "",
      sowing_date: formatEditableDate(getRowSowingSchedule(row)?.sowingDate ?? null, uiLanguage),
      ...getSupplementalPlannedDates(row),
      planting_date: formatEditableDate(row.planting_date, uiLanguage),
      area_m2:
        derivedArea !== null
          ? measurements.input(derivedArea, "area", PLAN_AREA_INPUT_FORMAT)
          : "",
      plants_count:
        typeof row.plants_count === "number"
          ? formatLocalizedNumberForInput(Math.round(row.plants_count), numberLocale, {
              maximumFractionDigits: 0,
            })
          : "",
      notes: row.notes || "",
    };
    setMobileCreateForm(openedForm);
    setMobileOpenedForm(openedForm);
    setMobileLastEditedField(null);
    setIsMobileCreateOpen(true);
  };
  // Assigned from an effect rather than during render. The effect is declared
  // before the deep-link effect below, which is the one that reads the ref, so
  // effect ordering still guarantees the callback is in place on first mount.
  useEffect(() => {
    openMobileEditDialogRef.current = openMobileEditDialog;
  });

  // Consumes a `?planId=<id>` deep link (e.g. "Anbauplan öffnen"/"bearbeiten"
  // or a double-click from the Gantt calendar's context menu): opens the
  // existing plan row/card instead of the `bedId`/`cropId` path above,
  // which always prefills a brand-new draft row. An additional `edit=true`
  // also opens it in edit mode straight away.
  useEffect(() => {
    if (planIdParamProcessedRef.current || isPlansLoading) {
      return;
    }

    const planIdParam = searchParams.get("planId");
    if (!planIdParam) {
      return;
    }

    const planId = parseInt(planIdParam, 10);
    const shouldStartEdit = searchParams.get("edit") === "true";
    const requestedField = searchParams.get('demandField');
    const demandField = requestedField === 'area_m2' || requestedField === 'cultivation_type' ? requestedField : undefined;
    const sourceSeason = Number(searchParams.get('sourceSeason')) || undefined;
    if (demandField && !activeSeasonLoaded) return;
    if (demandField && sourceSeason !== undefined && sourceSeason !== activeSeasonId) {
      planIdParamProcessedRef.current = true;
      void navigate(plantingPlanDependencyPath(planId, sourceSeason), { replace: true });
      return;
    }
    planIdParamProcessedRef.current = true;

    if (!isNaN(planId)) {
      if (isMobile) {
        const targetRow = mobileRows.find((row) => row.id === planId);
        if (targetRow) {
          setSelectedPlan(targetRow);
          setExpandedCardIds((previous) => new Set(previous).add(planId));
          window.setTimeout(() => {
            document
              .querySelector(`[data-mobile-card-id="${planId}"]`)
              ?.scrollIntoView({ block: "center", behavior: "smooth" });
          }, 0);

          if (shouldStartEdit) {
            openMobileEditDialogRef.current?.(targetRow);
            setDemandFocusField(demandField);
          }
        }
      } else {
        gridCommandApiRef.current?.openRowById(planId, { startEdit: shouldStartEdit, field: demandField });
      }
    }

    const newParams = new URLSearchParams(searchParams);
    newParams.delete("edit");
    newParams.delete("planId");
    if (demandField) {
      newParams.delete('demandField');
      newParams.delete('sourceSeason');
    }
    replacePlantingPlanSearchParams(newParams);
  }, [activeSeasonId, activeSeasonLoaded, isMobile, isPlansLoading, mobileRows, navigate, replacePlantingPlanSearchParams, searchParams]);

  const openMobileDuplicateDialog = (row: PlantingPlanRow): void => {
    if (row.carried_over || isIndividualPlacement(row)) return;
    const derivedArea = getDerivedAreaFromRow(row);
    setMobileCreateError("");
    setMobileCreateErrorAction(null);
    setMobileFieldErrors({});
    setMobileInvalidFocusSeq(0);
    setMobileEditId(null);
    setMobileFormRows(explicitRowFields(row));
    resetRotationAcceptance(null, "");
    setMobileCreateForm({
      crop: String(row.crop ?? ""),
      bed: getHistoricalAreaKind(row) ? "" : String(row.bed ?? ""),
      cultivation_type: (row.cultivation_type as PlanCultivationType) || "",
      picked_cultivation_type: normalizeCultivationType(row.cultivation_type),
      growing_method: String(toGrowingMethodId(row.growing_method) ?? ""),
      planning_type: isPlanningType(row.planning_type) ? row.planning_type : "",
      sowing_date: formatEditableDate(getRowSowingSchedule(row)?.sowingDate ?? null, uiLanguage),
      ...getSupplementalPlannedDates(row),
      planting_date: formatEditableDate(row.planting_date, uiLanguage),
      area_m2:
        derivedArea !== null
          ? measurements.input(derivedArea, "area", PLAN_AREA_INPUT_FORMAT)
          : "",
      plants_count:
        typeof row.plants_count === "number"
          ? formatLocalizedNumberForInput(Math.round(row.plants_count), numberLocale, {
              maximumFractionDigits: 0,
            })
          : "",
      notes: row.notes || "",
    });
    setMobileLastEditedField(null);
    setIsMobileCreateOpen(true);
  };

  /**
   * Whether the crop layout of `plan` moves along with the bed change in `values`, and if not,
   * whether the user moves without it (#3505). `unchecked` leaves the answer to the save.
   */
  const decidePlacementMove = async (
    plan: PlantingPlanRow, values: Partial<PlantingPlan> & { bed: number },
  ): Promise<"kept" | "remove" | "canceled" | "unchecked"> => {
    let code: PlacementMoveRefusal | null;
    try {
      ({ data: { code } } = await plantingPlanAPI.checkBedChange(plan.id, values));
    } catch {
      return "unchecked";
    }
    if (!code) return "kept";
    const confirmed = await confirmRemoval({
      code,
      fromBed: bedById.get(plan.bed ?? -1)?.name ?? "",
      toBed: bedById.get(values.bed)?.name ?? "",
    });
    return confirmed ? "remove" : "canceled";
  };
  const movesPlacement = (plan: PlantingPlanRow, bedId: number | null | undefined): bedId is number => (
    Boolean(plan.layout) && !isDirectAreaPlacement(plan) && Boolean(bedId) && bedId !== plan.bed
  );

  const handleMobileUpdate = async (acceptedAreaSqm?: number): Promise<void> => {
    if (!mobileEditId || mobileSaveRef.current || areaValidationDialogRef.current || !validateMobileForm()) {
      return;
    }

    mobileSaveRef.current = true;
    setSavingMobile(true);
    try {
      const nextBedId = Number(mobileCreateForm.bed);
      let placementMove: "kept" | "remove" | "unchecked" | null = null;
      if (mobileEditRow && movesPlacement(mobileEditRow, nextBedId)) {
        // A retry from the area dialog keeps the answer already given.
        const confirmed = acceptedAreaSqm !== undefined && confirmedPlacementRemoval(mobileEditId, nextBedId);
        placementRemovalRef.current = null;
        const decision = confirmed ? "remove" : await decidePlacementMove(mobileEditRow, {
          ...planFormStartDates(mobileCreateForm, findPlanCrop(crops, mobileCreateForm.crop), uiLanguage),
          crop: Number(mobileCreateForm.crop),
          bed: nextBedId,
          cultivation_type: mobileCreateForm.cultivation_type,
          growing_method: toGrowingMethodId(mobileCreateForm.growing_method),
        });
        if (decision === "canceled") {
          setMobileCreateForm((previous) => ({ ...previous, bed: String(mobileEditRow.bed) }));
          setMobileBedFocusSeq((seq) => seq + 1);
          return;
        }
        placementMove = decision;
        if (decision === "remove") placementRemovalRef.current = { rowId: mobileEditId, bedId: nextBedId };
      }
      // A layout that moves along keeps its area; an untouched area field is not re-checked.
      const areaResolution: MobileAreaResolution = placementMove === "kept" && mobileLastEditedField === null
        ? { proceed: true, areaPayload: {} }
        : await resolveMobileAreaForSave(true, acceptedAreaSqm);
      if (!areaResolution.proceed) {
        return;
      }
      const { data: savedPlan } = await plantingPlanGridAPI.update(mobileEditId, {
        crop: Number(mobileCreateForm.crop),
        bed: mobileDirectArea ? undefined : Number(mobileCreateForm.bed),
        ...planFormStartDates(mobileCreateForm, findPlanCrop(crops, mobileCreateForm.crop), uiLanguage),
        ...(mobileCreateForm.records_actual_start ? {} : getMobilePropagationChange(mobileCreateForm)),
        ...(mobileCreateForm.releases_harvest_date && mobileEditRow?.harvest_date_is_explicit
          ? { planned_harvest_start_date: null } : {}),
        cultivation_type: mobileCreateForm.cultivation_type,
        growing_method: toGrowingMethodId(mobileCreateForm.growing_method),
        ...mobilePlanningTypeChange(mobileCreateForm),
        notes: mobileCreateForm.notes || "",
        ...areaResolution.areaPayload,
        ...getRotationAcceptancePayload(mobileRotationKey),
        ...confirmedPlacementRemoval(mobileEditId, nextBedId),
      } as PlantingPlanRow);
      // Reopening the plan before the refresh arrives must show the saved values.
      gridCommandApiRef.current?.applySavedRowValues?.(mobileEditId, mapPlanToRow({ ...savedPlan, id: mobileEditId }));
      if (areaResolution.appliedAutoArea !== undefined) {
        setAreaNotice({
          severity: "info",
          message: t("plantingPlans:areaValidation.maxAreaApplied", {
            area: formatPlanArea(areaResolution.appliedAutoArea, measurements),
          }),
        });
      }
      closeMobileCreateDialog();
    } catch (error) {
      showMobileSaveError(error);
      return;
    } finally {
      mobileSaveRef.current = false;
      setSavingMobile(false);
    }
    await reloadPlans();
  };

  const cancelAreaValidationDialog = (): void => {
    const dialog = areaValidationDialogRef.current;
    closeAreaValidationDialog();
    if (dialog?.cancelFocusField) {
      void gridCommandApiRef.current?.restoreDraftValues?.(dialog.rowId, {}, dialog.cancelFocusField);
    }
  };

  const commitAreaValidationDialogValue = async (dialog: AreaValidationDialogState): Promise<void> => {
    const nextArea = fittingPlanArea(areaValidationAcceptedArea(dialog), measurements.system);
    areaValidationDialogRef.current = null;
    clearAreaValidationCloseTimer();
    suppressAreaValidationSaveRef.current = false;

    if (dialog.source === "mobile") {
      const density = getPlantDensityForCrop(mobileCreateForm.crop, mobileCreateForm.growing_method);
      setAreaValidationDialog(null);
      setMobileCreateForm((previous) => ({
        ...previous,
        area_m2: measurements.input(nextArea, "area", PLAN_AREA_INPUT_FORMAT),
        plants_count:
          mobileFormRows === null && density
            ? formatLocalizedNumberForInput(density.plantsFor(nextArea), numberLocale, { maximumFractionDigits: 0 })
            : previous.plants_count,
      }));
      setMobileLastEditedField("area_m2");
      if (mobileEditId !== null) {
        await handleMobileUpdate(nextArea);
      } else {
        await handleMobileCreate(nextArea);
      }
      return;
    }

    const row = mobileRows.find((item) => item.id === dialog.rowId);
    const draftValues = buildAreaAndPlantsDraft(row, nextArea, dialog.cropId, dialog.plantsCount);

    lastEditedFieldRef.current = "area_m2";
    await gridCommandApiRef.current?.commitDraftValues(dialog.rowId, draftValues);
    setMobileRows((previousRows) => previousRows.map((item) =>
      item.id === dialog.rowId
        ? {
          ...item,
          ...draftValues,
        }
        : item,
    ));
    setAreaValidationDialog(null);
  };
  const hasFields = fields.length > 0;
  const hasCrops = crops.length > 0;
  const hasBeds = beds.length > 0;
  // The menu keeps the row it was opened with; resolve it at use time so Edit and
  // the other actions see rows acknowledged or refreshed since.
  const mobileMenuRow = mobileActionMenuRow
    ? mobileRows.find((item) => item.id === mobileActionMenuRow.id) ?? mobileActionMenuRow
    : null;
  const hasPlans = mobileRows.length > 0;
  const firstMissingRequirement = getFirstMissingCultivationPlanRequirement({
    hasFields,
    hasBeds: hasBeds || fields.some(field => parcelMeters(field)),
    hasCrops,
  });
  const canCreatePlan = firstMissingRequirement === null && !isMissingActiveSeason;
  const shouldShowNoSeasonState = isMissingActiveSeason;
  const shouldShowPrerequisiteState = !canCreatePlan && !shouldShowNoSeasonState;
  const shouldShowNoPlansState = canCreatePlan && !hasPlans;
  const isInitialLoading = !shouldShowProjectRequiredState && (isHierarchyLoading || (!shouldShowPrerequisiteState && !hasLoadedPlans));
  const prerequisiteActions = firstMissingRequirement
    ? getTranslatedProjectSetupActions(firstMissingRequirement, t)
    : [];
  const createPlanAction = getTranslatedProjectSetupAction("plans", t);

  const handleCreatePlan = useCallback((): void => {
    if (isMissingActiveSeason) {
      return;
    }
    if (isMobile) {
      openMobileCreateDialog();
      return;
    }
    gridCommandApiRef.current?.addRow();
  }, [isMissingActiveSeason, isMobile, openMobileCreateDialog]);

  const createActions = useMemo(() => detailOpen ? [] : [
    {
      id: "create-planting-plan",
      label: t("plantingPlans:addButton"),
      shortcut: "Alt+Shift+N",
      tooltipOnIconOnly: true,
      disabled: !canCreatePlan || shouldShowProjectRequiredState,
      handler: handleCreatePlan,
    },
  ], [canCreatePlan, detailOpen, handleCreatePlan, shouldShowProjectRequiredState, t]);

  useRegisterCreateActions("plans-page", createActions);

  useEffect(() => {
    if (
      detailOpen
      || createIntentHandledRef.current
      || !canCreatePlan
      || shouldShowProjectRequiredState
      || (!isMobile && isPlansLoading)
    ) {
      return;
    }
    if (searchParams.get("create") !== "true") {
      return;
    }

    // Prefilled crop/bed intents open via the grid's initialRow on desktop
    // and via the mobile prefill effect on mobile; calling handleCreatePlan
    // here would open a duplicate empty row once fetchData preserves new rows.
    if (initialSelection.cropId === null && initialSelection.bedId === null) {
      handleCreatePlan();
    }
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("create");
    replacePlantingPlanSearchParams(nextParams);
    createIntentHandledRef.current = true;
  }, [canCreatePlan, detailOpen, handleCreatePlan, initialSelection, isMobile, isPlansLoading, replacePlantingPlanSearchParams, searchParams, shouldShowProjectRequiredState]);

  if (shouldShowProjectRequiredState && missingProjectReason) {
    return (
      <PageContainer>
        <ProjectRequiredState reason={missingProjectReason} />
      </PageContainer>
    );
  }

  const getRowDateValidationErrors = (row: PlantingPlanRow): Record<string, string> => {
    const namesSowing = isSowingColumnVisible && isDirectSowingPlan(row);
    const plantingDateRequired = () => t(namesSowing
      ? "plantingPlans:validation.sowingDateRequired" : "plantingPlans:validation.plantingDateRequired");
    const outsideSeason = () => t(namesSowing
      ? "plantingPlans:validation.sowingDateOutsideSeason" : "plantingPlans:validation.plantingDateOutsideSeason", {
      start: seasonBounds?.startLabel,
      end: seasonBounds?.endLabel,
    });
    const errors: Record<string, string> = {};
    const plantingDateIso = toIsoDateString(toGridDateValue(row.planting_date, uiLanguage));
    const isValidPlantingDate = Boolean(plantingDateIso && ISO_DATE_RE.test(plantingDateIso));
    // A recorded field start makes a row complete without a planned date (#2371, #2772, #3105).
    const hasRecordedStart = Boolean(getColumnDates(row, "planting_date").actual);
    if (!row.planting_date) {
      if (!hasRecordedStart) errors.planting_date = plantingDateRequired();
    } else if (!isValidPlantingDate) {
      errors.planting_date = t("plantingPlans:actualDates.invalidDate");
    } else if (seasonBounds && !isPlantingDateWithinSeason(plantingDateIso)
      && !rejectedPlannedStartRowsRef.current.has(row.id)) {
      errors.planting_date = outsideSeason();
    }
    const sowingDateIso = toIsoDateString(toGridDateValue(row.sowing_date, uiLanguage));
    if (row.sowing_date && row.cultivation_type !== PURCHASED_TRANSPLANT
      && (!sowingDateIso || !ISO_DATE_RE.test(sowingDateIso))) {
      errors.sowing_date = t("plantingPlans:validation.sowingDateRequired");
    }
    if (hasInvalidDateText(row.harvest_date, uiLanguage)) {
      errors.harvest_date = t("plantingPlans:actualDates.invalidDate");
    }
    if (!row.crop || row.crop === 0) {
      errors.crop = t("plantingPlans:validation.cropRequired");
    }
    if (!row.bed && !row.parcel && !row.site) {
      errors.bed = t("plantingPlans:validation.bedRequired");
    }
    if (!row.cultivation_type) {
      errors.cultivation_type = t("plantingPlans:validation.cultivationTypeRequired");
    }
    if (row.isNew && isIndividualPlacement(row)) {
      const wantsGeneration = isAutoAreaRequest(row.plants_count, t('plantingPlans:placeholders.maxKeyword'));
      if (!wantsGeneration && exactIndividualCount(row.plants_count) === null) {
        errors.plants_count = t('fields:individualPlants.exactCountRequired');
      }
    }
    return errors;
  };
  const getRowValidationErrorsForRow = (row: PlantingPlanRow): Record<string, string> => (
    toVisibleDateErrors(row, getRowDateValidationErrors(row))
  );

  /** Saves a new plan with the actual date still standing in its editor, or says why not (#3252). */
  const withPendingActualStart = (beforeSave: BeforeSavePlanRow): BeforeSavePlanRow => async (row, original) => {
    const pending = row.isNew ? readPendingActualStart(actualDateDraftState.drafts, row.id, uiLanguage) : null;
    if (!pending) return beforeSave(row, original);
    if (pending.refusal) {
      const { activity } = getColumnDates(row, pending.field);
      const reason = t(`plantingPlans:actualDates.${pending.refusal === "invalid" ? "invalidDate" : "futureDate"}`);
      return rejectSaveWithFieldErrors(
        { [pending.field]: `${t(`plantingPlans:actualDates.actualLabels.${activity}`)}: ${reason}` },
      );
    }
    // As when the editor confirms it: an actual start replaces a planned one the season rejects (#2772).
    if (pending.value !== null && !isPlantingDateWithinSeason(toIsoDateString(row.planting_date))) {
      rejectedPlannedStartRowsRef.current.add(row.id);
    }
    const started = { actual_field_start_draft: pending.value };
    const decision = await beforeSave({ ...row, ...started }, original);
    if (decision === true) return started;
    return typeof decision === "object" && !isRowSaveFieldErrors(decision) ? { ...started, ...decision } : decision;
  };

  return (
    <SearchHighlightContext.Provider value={search.terms}>
    <PlantingPlanSearchMatchContext.Provider value={search.matchById}>
    <PageContainer variant="workspacePage">

      <AlertSnackbar
        open={areaNotice !== null}
        onClose={() => setAreaNotice(null)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
        message={areaNotice?.message}
        severity={areaNotice?.severity ?? "info"}
        variant="filled"
      />
      {recordedStartSeasonDialog}
      {placementMoveDialog}
      {harvestDateRelease.snackbar}

      <Box sx={{ width: "100%" }}>
        {isInitialLoading ? (
          <Box
            sx={{
              minHeight: 280,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              border: "1px dashed",
              borderColor: "surface.surfaceSoftBorder",
              borderRadius: 2,
              bgcolor: "surface.surfaceBackground",
            }}
          >
            <Stack spacing={1.25} sx={{ alignItems: "center", }} >
              <CircularProgress size={24} />
              <Typography variant="body2" color="text.secondary">
                {t('plantingPlans:loadingPlans')}
              </Typography>
            </Stack>
          </Box>
        ) : shouldShowNoSeasonState ? (
          <EmptyStateCard
            title={t("plantingPlans:emptyStates.states.seasons.title")}
            description={t("plantingPlans:emptyStates.states.seasons.description")}
            actions={[
              {
                label: t("plantingPlans:emptyStates.actions.createSeason"),
                onClick: outletContext?.requestSeasonCreation,
              },
              {
                label: importActionLabel,
                onClick: openImportDialog,
                icon: <FileUploadOutlinedIcon fontSize="small" />,
              },
            ]}
          />
        ) : shouldShowPrerequisiteState ? (
          <EmptyStateCard
            title={t(`plantingPlans:emptyStates.states.${firstMissingRequirement}.title`)}
            description={t(`plantingPlans:emptyStates.states.${firstMissingRequirement}.description`)}
            actions={prerequisiteActions}
          />
        ) : shouldShowNoPlansState ? (
          <EmptyStateCard
            title={t("plantingPlans:emptyStates.states.plans.title")}
            description={t("plantingPlans:emptyStates.states.plans.description")}
            actions={[
              { label: createPlanAction.label, onClick: handleCreatePlan },
              {
                label: importActionLabel,
                onClick: openImportDialog,
                icon: <FileUploadOutlinedIcon fontSize="small" />,
              },
            ]}
          />
        ) : null}

        {isMobile && hasPlans ? (
          <Box sx={{ pb: 10 }}>
            <PlantingPlanMobileSearchBar
              search={search}
              searchInputRef={searchInputRef}
              isFilterSheetOpen={isFilterPanelOpen}
              onOpenFilterSheet={() => setIsFilterPanelOpen(true)}
              exportAction={exportAction}
              filterSheetId={filterSheetId}
            />
            <PlantingPlanMobileListHeader
              search={search}
              onOpenFilterSheet={() => setIsFilterPanelOpen(true)}
            />
            <MobileCardList
              items={mobileListRows}
              flashingId={flashingPlanId}
              expandedIds={expandedCardIds}
              onToggleExpanded={toggleCardExpanded}
              onOpenItem={(item, anchor) => { if (item.id > 0 && !item.isNew) openDetailsForPlan(item.id, anchor); }}
              renderPrimary={(item) => <PlantingPlanCropLabel planId={item.id} text={getCropLabel(item)} />}
              renderSecondary={(item) => {
                const rotationStatus = getTableRotationStatus(item.rotation_status, item.rotation_findings);
                const dates = getColumnDates(item, 'planting_date');
                const pattern = columnVisibilityModel.planting_pattern === true ? getPlantingPattern(item) : null;
                const bedMetres = columnVisibilityModel.bed_metres === true && !isIndividualPlacement(item)
                  ? getRowBedMetres(item) : null;
                const rowCount = isRowCountColumnVisible ? item.row_count : null;
                return (
                  <>
                    {dates.planned && <span>
                      {t(`plantingPlans:actualDates.plannedCardLabels.${dates.activity === 'sowing' ? 'sowing' : 'transplanting'}`)}{' '}
                      <SearchHighlightedText text={formatDateForDisplay(dates.planned)} />
                      {" · "}
                    </span>}
                    {hasOnlyActualDate(dates) && <span>
                      {t(`plantingPlans:actualDates.actualLabels.${dates.activity}`)}{' '}
                      <SearchHighlightedText text={formatDateForDisplay(dates.actual)} />
                      {" · "}
                    </span>}
                    <SearchHighlightedText text={getBedLabelForRow(item)} />
                    {isFlaggedRotationStatus(rotationStatus) && (
                      item.carried_over ? (
                        <ReadOnlyRotationWarning
                          status={rotationStatus}
                          findings={item.rotation_findings}
                          cultureLabel={getCropLabel(item)}
                        />
                      ) : (
                        <RotationStatusIcon
                          status={rotationStatus}
                          fontSize="inherit"
                          titleAccess={t(`plantingPlans:rotation.status.${rotationStatus}`)}
                          sx={{ ml: 0.5, verticalAlign: "middle" }}
                        />
                      )
                    )}
                    <HarvestOverlapIcon
                      overlaps={getRowHarvestOverlaps(item)}
                      fontSize="inherit"
                      sx={{ ml: 0.5, verticalAlign: "middle" }}
                    />
                    <CompanionWarningIcon
                      findings={item.companion_findings}
                      fontSize="inherit"
                      sx={{ ml: 0.5, verticalAlign: "middle" }}
                    />
                    <TimingWindowIcon
                      findings={getRowTimingWindowFindings(item)}
                      germinationFindings={item.germination_findings}
                      fontSize="inherit"
                      sx={{ ml: 0.5, verticalAlign: "middle" }}
                    />
                    {pattern && (
                      <Box component="span" sx={{ display: 'block' }}>
                        <strong>{t('plantingPlans:columns.plantingPattern')}</strong>{' '}
                        {t(PLANTING_PATTERN_LABELS[pattern])}
                      </Box>
                    )}
                    {bedMetres !== null && (
                      <Box component="span" sx={{ display: 'block' }}>
                        <strong>{bedMetresLabel}</strong>{' '}
                        {formatBedMetres(bedMetres, measurements, getBedMetresWidth(item).kind === 'assumed')}
                      </Box>
                    )}
                    {rowCount ? (
                      <Box component="span" sx={{ display: 'block' }}>
                        <strong>{t('plantingPlans:rows.layout')}</strong>{' '}
                        {formatLocalizedNumber(rowCount, numberLocale)}
                      </Box>
                    ) : null}
                  </>
                );
              }}
              renderHeaderAction={(item) => (
                <Stack direction="row">
                  {item.carried_over && (
                    <CarriedOverPlanIndicator
                      season={item.origin_season_label}
                      early={hasEarlyRecordedOccupancy(item)}
                      canDocument={Boolean(item.can_edit_documentation)}
                    />
                  )}
                  <ClearingDateReviewIndicator review={item.clearing_date_review} />
                  <AppTooltip title={t("common:actions.actions")}>
                    <IconButton
                      size="small"
                      aria-label={t("plantingPlans:mobile.actionsAria", {
                        plan: getCropLabel(item),
                      })}
                      aria-controls={mobileActionMenuAnchor ? "planting-plan-mobile-actions-menu" : undefined}
                      aria-haspopup="menu"
                      aria-expanded={Boolean(mobileActionMenuAnchor && mobileActionMenuRow?.id === item.id)}
                      onClick={(event) => openMobileActionMenu(event, item)}
                      sx={{ width: 44, height: 44 }}
                    >
                      <MoreVertIcon fontSize="small" />
                    </IconButton>
                  </AppTooltip>
                </Stack>
              )}
              renderDetails={(item) => (
                <Stack spacing={0.75}>
                  <SiteSuitabilityHints findings={item.site_suitability_findings} scope={item.parcel ? 'field' : 'bed'} />
                  <GerminationInfo
                    {...item}
                    sowingDate={item.planned_sowing_date ?? getRowSowingSchedule(item)?.sowingDate}
                  />
                  <GrowthDurationAlert missingType={getRowMissingGrowthDurationType(item)} />
                  <TimingWindowAlert findings={getRowTimingWindowFindings(item)} />
                  <Typography variant="body2"><strong>{t("plantingPlans:columns.cultivationType")}:</strong> <SearchHighlightedText text={getCultivationTypeLabel(item) || "—"} /></Typography>
                  <Typography variant="body2"><strong>{t(item.site ? 'fields:individualPlants.atLocation' : item.parcel ? 'fields:individualPlants.onParcel'
                    : isIndividualPlacement(item) ? 'fields:individualPlants.inBed' : 'plantingPlans:columns.bed')}:</strong>{' '}
                    <SearchHighlightedText text={item.parcel || item.site || isIndividualPlacement(item)
                      ? markHistoricalArea(getGridBedLabel(item), item) : getBedLabelForRow(item)} />
                  </Typography>
                  {PLANTING_PLAN_DATE_COLUMNS.map(field => {
                    // A direct sowing has one date, listed once (#3208).
                    if (field === 'planting_date' && isDirectSowingPlan(item)) return null;
                    const dates = getColumnDates(item, field);
                    const displayed = displayedPlanDates(dates, 'planned');
                    if (!displayed.length) return null;
                    return <Typography key={field} variant="body2">
                      {t(`plantingPlans:actualDates.activities.${dates.activity}`)}{' '}
                      <SearchHighlightedText text={displayed.map(formatDateForDisplay).join(' · ')} />
                    </Typography>;
                  })}
                  {!isIndividualPlacement(item) && <Typography variant="body2"><strong>{t("plantingPlans:columns.areaM2", { unit: measurements.unit("area") })}:</strong> {getDisplayArea(item)}</Typography>}
                  <Typography variant="body2">
                    <strong>{t("plantingPlans:columns.plantsCount")}:</strong>{' '}
                    {typeof item.plants_count === "number"
                      ? `${isIndividualPlacement(item) ? '' : '≈ '}${formatLocalizedNumber(Math.round(item.plants_count), numberLocale)}`
                      : "—"}
                  </Typography>
                  {item.actual_harvest && (
                    <Typography variant="body2">
                      <strong>{tHarvest("tableColumn")}:</strong>{' '}
                      {formatHarvestTotals(item.actual_harvest.quantities, numberLocale, tHarvest, measurements)}
                    </Typography>
                  )}
                  {Boolean(item.crop_loss_count) && (
                    <Typography variant="body2">
                      <strong>{t("plantingPlans:cropLosses.title")}:</strong>{' '}
                      {t("plantingPlans:cropLosses.incidentCount", { count: item.crop_loss_count })}
                    </Typography>
                  )}
                  <Typography variant="body2"><strong>{t("common:fields.notes")}:</strong> {item.notes?.trim() ? item.notes : "—"}</Typography>
                </Stack>
              )}
              renderActions={(item) => (
                <Stack direction="row" spacing={1} sx={{ flexWrap: "wrap", }} >
                  <Button
                    variant="outlined"
                    startIcon={<PhotoCameraOutlinedIcon />}
                    size="small"
                    onClick={() => mobileNotesEditor.handleOpen(item.id, "notes", { focusAttachments: true })}
                    aria-label={t("plantingPlans:mobile.notesPhotosAria")}
                    sx={{ minWidth: "auto" }}
                  >
                    {t("plantingPlans:mobile.notesPhotos")}
                  </Button>
                </Stack>
              )}
              renderFooter={(item) => (
                <>
                  {search.noteMatchIds.has(item.id) && (
                    <Box
                      data-testid="planting-plan-notes-match"
                      sx={{ display: "flex", alignItems: "flex-start", gap: 0.75, pt: 0.75, borderTop: "1px solid", borderColor: "divider" }}
                    >
                      <NotesIcon
                        fontSize="small"
                        color="action"
                        titleAccess={t("plantingPlans:search.notesMatchAria")}
                        sx={{ mt: 0.125, flexShrink: 0 }}
                      />
                      <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                        <SearchHighlightedText text={buildMatchExcerpt(stripMarkdown(item.notes ?? ""), search.terms)} />
                      </Typography>
                    </Box>
                  )}
                </>
              )}
              detailsShowLabel={t("plantingPlans:mobile.showDetails")}
              detailsHideLabel={t("plantingPlans:mobile.hideDetails")}
              emptyState={search.isActive ? <PlantingPlanSearchEmptyState search={search} /> : (
                <Box sx={{ p: 2, border: "1px dashed", borderColor: "divider", borderRadius: 2 }}>
                  <Stack spacing={1.5}>
                    <Typography variant="subtitle1">{t("plantingPlans:mobile.emptyTitle")}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {t("plantingPlans:mobile.emptyDescription")}
                    </Typography>
                    <Button variant="contained" onClick={() => openMobileCreateDialog()}>
                      {t("plantingPlans:mobile.emptyCta")}
                    </Button>
                  </Stack>
                </Box>
              )}
            />
            <MobilePlanActionsMenu
              anchorEl={mobileActionMenuAnchor}
              row={mobileMenuRow}
              navigationActions={mobileMenuRow ? getPlanNavigationActions(mobileMenuRow) : undefined}
              recordActions={mobileMenuRow ? getPlanRecordActions(mobileMenuRow) : undefined}
              onClose={closeMobileActionMenu}
              onEdit={openMobileEditDialog}
              onDuplicate={openMobileDuplicateDialog}
              onCopy={handleCopyPlantingPlan}
              onDelete={(row) => gridCommandApiRef.current?.deleteRow(row.id)}
            />
          </Box>
        ) : null}

        {!shouldShowPrerequisiteState && <PageSurface
          variant={isMobile ? "fullWorkspace" : "contentFit"}
          sx={isMobile ? { position: 'fixed', top: '-9999px', left: 0, width: '100vw', height: 1, overflow: 'hidden', pointerEvents: 'none', visibility: 'hidden' } : undefined}
        >
          {!isMobile && hasPlans ? (
            <GridTooltipScope editing={false}>
            <PlantingPlanSearchToolbar
              search={search}
              searchInputRef={searchInputRef}
              filterButtonRef={filterButtonRef}
              isFilterPanelOpen={isFilterPanelOpen}
              onFilterPanelOpenChange={setIsFilterPanelOpen}
              columnsPanelOpen={isColumnsPanelOpen}
              onColumnsPanelOpenChange={setIsColumnsPanelOpen}
              columnsButtonRef={setColumnsAnchorEl}
              viewControls={<><PlantingPlanDateModeSelect mode={dateMode} onChange={setDateMode} />{exportAction}</>}
            />
            </GridTooltipScope>
          ) : null}
          {!isMobile && showDesktopSearchEmptyState ? <PlantingPlanSearchEmptyState search={search} /> : null}
          {/* Collapsed rather than unmounted while nothing matches, so the grid
              keeps its rows and scroll state, and still sizes the card: the
              toolbar does not jump when the last hit disappears. */}
          <Box
            aria-hidden={!isMobile && showDesktopSearchEmptyState ? true : undefined}
            sx={[plantingPlanTableHeaderSx, !isMobile && showDesktopSearchEmptyState
              ? { height: 0, overflow: 'hidden', visibility: 'hidden' } : {}]}
          >
          <EditableDataGrid<PlantingPlanRow>
            surfaceSizing={isMobile ? "fullWorkspace" : "contentFit"}
            scrollMode="continuous"
            pinCreatedRowsToTop
            columns={columnSizing.columns}
            columnSizing={columnSizing}
            api={plantingPlanGridAPI}
            dialogEditFields={PLANTING_PLAN_DIALOG_EDIT_FIELDS}
            isStandaloneEditCell={isActualDateEditor}
            getCellReadOnlyReason={(row, field) => resolveCellLock(row, field, getBedMetresReadOnlyReason)?.reason ?? null}
            // Only the bed width, which the open row's own edits change, leaves bed metres an editor.
            keepsEditorWhileLocked={(row, field) => field === 'bed_metres' && !resolveCellLock(row, field, () => null)}
            getCellReadOnlyAction={(row, field) => {
              const lock = resolveCellLock(row, field, getBedMetresReadOnlyReason);
              const planId = hasPersistedPlanId(row) ? row.id : null;
              const { releaseField } = lock ?? {};
              const fixedDate = releaseField ? toIsoDateString(row[releaseField]) : null;
              if (releaseField && planId && fixedDate) {
                return {
                  label: t('plantingPlans:plannedHarvest.recalculate'),
                  onClick: () => void harvestDateRelease.release(planId, releaseField, fixedDate),
                };
              }
              const originSeasonId = row.carried_over ? row.season : null;
              if (!lock?.originSeasonAction || !planId || !originSeasonId || !outletContext?.switchActiveSeason) {
                return undefined;
              }
              return {
                label: t('plantingPlans:carriedOver.openOrigin'),
                onClick: () => outletContext.switchActiveSeason?.(
                  originSeasonId,
                  `${PLANTING_PLANS_PATH}?planId=${planId}`,
                ),
              };
            }}
            focusableReadOnlyFields={FOCUSABLE_SUMMARY_FIELDS}
            companionFields={PLAN_COMPANION_FIELDS}
            commandApiRef={gridCommandApiRef}
            onSelectedRowChange={setSelectedPlan}
            onRowsStateChange={syncGridRows}
            onRowChangesDiscarded={forgetEditedValues}
            onLoadStateChange={({ loading, dataFetched }) => {
              setIsPlansLoading(loading || !dataFetched);
              if (dataFetched) setHasLoadedPlans(true);
            }}
            createNewRow={() => ({
              id: -Date.now(),
              crop: 0,
              cultivation_type: "",
              location_id: undefined,
              field_id: undefined,
              bed: 0,
              planting_date: "",
              quantity: undefined,
              area_m2: undefined,
              plants_count: undefined,
              notes: "",
              note_attachment_count: 0,
              isNew: true,
            })}
          getSaveErrorAction={getGridSaveErrorAction}
          getSaveErrorMessage={getGridSaveErrorMessage}
          resolveSaveErrorFields={(fieldErrors, row) => {
            const resolved: Record<string, string> = {};
            const areaField = lastSubmittedAreaFieldRef.current;
            for (const [field, message] of Object.entries(fieldErrors)) {
              if (!message) continue;
              if (field === "area_input_value" || field === "area_usage_sqm" || field === "area_input_unit") {
                resolved[areaField] = message;
              } else if (field === "quantity") {
                resolved.plants_count = message;
              } else {
                resolved[field] = message;
              }
            }
            return toVisibleDateErrors(row, resolved);
          }}
          isSaveErrorHandled={isRecordedStartSeasonCanceled}
          isNewRowEmpty={isEmptyNewPlantingPlanRow}
          isReadOnlyRow={isCarriedOverPlan}
          initialRow={
            !isMobile && (initialSelection.cropId || initialSelection.bedId)
              ? {
                  ...(initialSelection.cropId
                    ? { crop: initialSelection.cropId }
                    : {}),
                  ...(initialSelection.bedId
                    ? { bed: initialSelection.bedId }
                    : {}),
                }
              : undefined
          }
          mapToRow={mapPlanToRow}
          mapToApiData={async (row) => {
            // Bed and planting date may still be unset — the row can be
            // saved as a draft, so send null rather than blocking on them.
            // Ensure crop and bed are numeric IDs, not label strings
            // DataGrid singleSelect can sometimes provide the label instead of value
            let cropId: number | null;
            let bedId: number | null;

            if (typeof row.crop === "number" && row.crop !== 0) {
              cropId = row.crop;
            } else if (row.crop && typeof row.crop !== "number") {
              // If it's a string, it's the label - should not happen but handle gracefully
              console.warn(
                "Crop field contains non-numeric value:",
                row.crop,
              );
              cropId = null;
            } else {
              // Not selected yet — allowed as long as a bed is chosen instead.
              cropId = null;
            }

            // Aussaattermin isn't a persisted field, so editing it never
            // reliably ends up in row.planting_date by the time this runs —
            // MUI's row-edit commit doesn't keep a derived sibling field in
            // sync here (see lastEditedDateFieldRef above). Recompute it
            // from row.sowing_date instead, the same way the area/plants
            // pair below picks its payload from lastEditedFieldRef rather
            // than trusting the grid's own row assembly.
            const crop = crops.find((item) => item.id === row.crop);
            const typedPlantingDate = row.generatedPositions ? toIsoDateString(row.planting_date) : getPlantingDateToSave(row, crop);
            const dropsRejectedPlannedStart = rejectedPlannedStartRowsRef.current.delete(row.id)
              && !isPlantingDateWithinSeason(typedPlantingDate);
            const plantingDate = dropsRejectedPlannedStart ? null : typedPlantingDate;
            const explicitPropagationStart = getExplicitPropagationStart(row, crop);
            const propagationStart = explicitPropagationStart ? toIsoDateString(row.sowing_date) : null;
            lastEditedDateFieldRef.current = null;
            lastSubmittedPlantingDateRef.current = { rowId: row.id, date: plantingDate };

            if (typeof row.bed === "number" && row.bed !== 0) {
              bedId = row.bed;
            } else if (row.bed && typeof row.bed !== "number") {
              // If it's a string, it's the label - should not happen but handle gracefully
              console.warn("Bed field contains non-numeric value:", row.bed);
              bedId = null;
            } else {
              // Not selected yet — allowed, the row can be saved as a draft.
              bedId = null;
            }

            // Prepare API data object
            const apiData: Partial<PlantingPlanRow> = {
              crop: cropId,
              bed: bedId,
              planting_date: plantingDate,
              ...(row.isNew ? getSupplementalPlannedDates(row) : {}),
              ...actualFieldStartPayload(row, crop),
              ...(row.actual_date_clear_draft ? { [row.actual_date_clear_draft]: null } : {}),
              ...(propagationStart
                && (propagationStart !== explicitPropagationStart || row.propagation_start_moved_draft)
                ? { planned_propagation_start_date: propagationStart } : {}),
              ...confirmedPlacementRemoval(row.id, bedId),
              quantity: isIndividualPlacement(row) ? undefined : row.quantity,
              notes: row.notes || "",
              cultivation_type: row.cultivation_type ?? "",
              growing_method: toGrowingMethodId(row.growing_method),
              ...(isPlanningType(row.planning_type) ? { planning_type: row.planning_type } : {}),
              // A duplicate keeps the explicit rows of its source plan.
              ...(row.isNew && !isIndividualPlacement(row) ? explicitRowFields(row) : null),
            };
            if (isIndividualPlacement(row)) {
              const countWasEdited = lastEditedFieldRef.current === 'plants_count';
              lastEditedFieldRef.current = null;
              if (row.isNew) {
                return { ...apiData, placement_mode: row.placement_mode, parcel: row.parcel ?? null, site: row.site ?? null,
                  ...(row.generatedPositions?.length ? { generatedPositions: row.generatedPositions }
                    : { individual_count: exactIndividualCount(row.plants_count) }) };
              }
              return countWasEdited ? { ...apiData, individual_count: exactIndividualCount(row.plants_count),
                placement_updated_at: row.updated_at } : apiData;
            }
            if (isDirectAreaPlacement(row) && row.layout) {
              lastEditedFieldRef.current = null;
              return apiData;
            }
            // Determine which field to send based on last edit
            const source = lastEditedFieldRef.current || "area_m2";
            lastSubmittedAreaFieldRef.current = source;
            const autoAreaDraft = source === "area_m2" && isAutoAreaRequest(row.area_m2, t("plantingPlans:placeholders.maxKeyword"))
              ? await buildAvailableAreaDraft(row)
              : null;
            const areaInputValue = autoAreaDraft?.area_m2 ?? toAreaNumericValue(row.area_m2, numberLocale);
            const plantsInputValue = autoAreaDraft?.plants_count ?? toAreaNumericValue(row.plants_count, numberLocale);

            if (source === "area_m2" && typeof areaInputValue === "number") {
              // Persist direct and automatically applied area values through the same m² payload.
              // A typed metric area is still text here.
              Object.assign(apiData, planAreaInput(areaInputValue, autoAreaDraft !== null || typeof row.area_m2 === "number"));
            } else if (
              source === "plants_count" &&
              typeof plantsInputValue === "number"
            ) {
              // User edited plants count - send as PLANTS
              apiData.area_input_value = plantsInputValue;
              apiData.area_input_unit = "PLANTS";
            }

            // Clear last edited field after use; the next edit starts without a highlight.
            lastEditedFieldRef.current = null;
            setLinkedPartnerHighlight(null);

            return apiData;
          }}
          validateRow={(row) => {
            // A row can be saved as a draft and completed later, so nothing
            // is strictly required except enough to identify what the row
            // is about: either a crop or a growing area. Missing fields stay
            // visible via getRowValidationErrors' per-cell markers below.
            const hasCrop = Boolean(row.crop) && row.crop !== 0;
            const hasGrowingArea = Boolean(row.bed || row.parcel || row.site);
            if (!hasCrop && !hasGrowingArea) {
              return t("plantingPlans:validation.cropOrBedRequired");
            }
            const plantingDateIso = toIsoDateString(toGridDateValue(row.planting_date, uiLanguage));
            if (row.planting_date && (!plantingDateIso || !ISO_DATE_RE.test(plantingDateIso))) {
              return t("plantingPlans:actualDates.invalidDate");
            }
            const sowingDateIso = toIsoDateString(toGridDateValue(row.sowing_date, uiLanguage));
            if (row.sowing_date && row.cultivation_type !== PURCHASED_TRANSPLANT
              && (!sowingDateIso || !ISO_DATE_RE.test(sowingDateIso))) {
              return t("plantingPlans:validation.sowingDateRequired");
            }
            if (hasInvalidDateText(row.harvest_date, uiLanguage)) {
              return t("plantingPlans:actualDates.invalidDate");
            }

            return null;
          }}
          getRowValidationErrors={getRowValidationErrorsForRow}
          onBeforeSaveRow={withPendingActualStart(async (row, original) => {
            if (areaValidationDialogRef.current || suppressAreaValidationSaveRef.current) {
              return false;
            }
            if (row.isNew && isIndividualPlacement(row)) {
              const parent = planPlacementParent(row);
              const crop = cropById.get(row.crop ?? undefined);
              const typedPlannedDate = getPlantingDateToSave(row, crop);
              const dropsRejectedPlannedStart = rejectedPlannedStartRowsRef.current.has(row.id)
                && !isPlantingDateWithinSeason(typedPlannedDate);
              const plannedDate = dropsRejectedPlannedStart ? null : typedPlannedDate;
              const actualDate = toIsoDateString(row.actual_field_start_draft)
                ?? getColumnDates(row, "planting_date").actual;
              const fieldErrors = getRowDateValidationErrors(row);
              const namesSowing = isSowingColumnVisible && isDirectSowingPlan(row);
              if (!plannedDate && !actualDate) {
                fieldErrors.planting_date = t(namesSowing
                  ? "plantingPlans:validation.sowingDateRequired" : "plantingPlans:validation.plantingDateRequired");
              } else if (plannedDate) {
                if (!ISO_DATE_RE.test(plannedDate)) {
                  fieldErrors.planting_date = t("plantingPlans:actualDates.invalidDate");
                } else if (seasonBounds && !isPlantingDateWithinSeason(plannedDate)
                  && !await findSeasonForPlannedStart(plannedDate)) {
                  fieldErrors.planting_date = t(namesSowing
                    ? "plantingPlans:validation.sowingDateOutsideSeason"
                    : "plantingPlans:validation.plantingDateOutsideSeason", {
                    start: seasonBounds.startLabel,
                    end: seasonBounds.endLabel,
                  });
                } else {
                  delete fieldErrors.planting_date;
                }
              } else {
                // Actual-only individual plans skip the hard planned-season check;
                // the backend offers the season choice dialog on HTTP 409 (#2371, #3105).
                delete fieldErrors.planting_date;
              }
              if (!parent && !fieldErrors.bed) {
                fieldErrors.bed = t("plantingPlans:validation.bedRequired");
              }
              const wantsGeneration = isAutoAreaRequest(row.plants_count, t('plantingPlans:placeholders.maxKeyword'));
              if (!wantsGeneration && exactIndividualCount(row.plants_count) === null) {
                fieldErrors.plants_count = t('fields:individualPlants.exactCountRequired');
              } else {
                delete fieldErrors.plants_count;
              }
              if (Object.keys(fieldErrors).length > 0) {
                return rejectSaveWithFieldErrors(toVisibleDateErrors(row, fieldErrors));
              }
              const effectiveDate = (plannedDate ?? actualDate)!;
              if (wantsGeneration) {
                const generatedPositions = await generateIndividualPositions(
                  parent!, crop!, effectiveDate, row.plants_count, row.growing_method, row.cultivation_type,
                );
                return generatedPositions
                  ? { generatedPositions, planting_date: plannedDate ?? null }
                  : false;
              }
              return { planting_date: plannedDate ?? null };
            }
            if (isIndividualPlacement(row) && lastEditedFieldRef.current === 'plants_count') {
              const count = exactIndividualCount(row.plants_count);
              if (count !== null && count >= (row.positioned_plants_count ?? 0)) return true;
              return rejectSaveWithFieldErrors(
                { plants_count: t('fields:individualPlants.exactCountRequired') },
                'plants_count',
              );
            }
            if (original && !row.isNew && !row.actual_date_clear_draft && !row.propagation_start_moved_draft &&
              DIRECT_PLAN_EDIT_FIELDS.every(field => row[field] === original[field]) &&
              getPlantingDateToSave(row, cropById.get(row.crop ?? undefined)) === toIsoDateString(original.planting_date) &&
              !hasInvalidDateText(row.harvest_date, uiLanguage) &&
              (row.sowing_date === undefined ||
                toIsoDateString(row.sowing_date) === (getRowSowingSchedule(original)?.sowingDate ?? null))
            ) {
              forgetEditedValues();
              return 'unchanged';
            }
            placementRemovalRef.current = null;
            if (original && !row.isNew && movesPlacement(original, row.bed)) {
              const crop = cropById.get(row.crop ?? undefined);
              const move = await decidePlacementMove(original, {
                crop: row.crop ?? undefined,
                bed: row.bed as number,
                planting_date: getPlantingDateToSave(row, crop),
                ...actualFieldStartPayload(row, crop),
                cultivation_type: row.cultivation_type,
                growing_method: toGrowingMethodId(row.growing_method),
              });
              if (move === "canceled") {
                const { bed, field_id, location_id, rotation_status, rotation_findings } = original;
                const editing = await gridCommandApiRef.current?.restoreDraftValues?.(
                  row.id, { bed, field_id, location_id, rotation_status, rotation_findings }, "bed",
                );
                // An open row keeps its other unsaved input; a picked bed cell has nothing left to save.
                if (editing) return false;
                forgetEditedValues();
                return 'unchanged';
              }
              // The layout keeps its area, which the server checks against the new bed.
              if (move === "kept") return true;
              if (move === "remove") placementRemovalRef.current = { rowId: row.id, bedId: row.bed as number };
            }
            // The count entered for a crop without spacing left no area: the save reports that
            // instead of taking the largest free one (#3227).
            if (lastEditedFieldRef.current === "plants_count" && row.area_m2 === null
              && !getPlantDensityForCrop(String(row.crop ?? ""), row.growing_method)) {
              return true;
            }
            const requestedAreaBeforeCheck = getRequestedAreaForValidation(row);
            const maxKeywordBeforeCheck = t("plantingPlans:placeholders.maxKeyword");
            if (requestedAreaBeforeCheck === null && !isAutoAreaRequest(row.area_m2, maxKeywordBeforeCheck)) {
              // No area to check: skip the request entirely.
              return true;
            }
            const plantingIsoBeforeCapacity = toIsoDateString(toGridDateValue(row.planting_date, uiLanguage));
            const sowingIsoBeforeCapacity = toIsoDateString(toGridDateValue(row.sowing_date, uiLanguage));
            if (
              (row.planting_date && (!plantingIsoBeforeCapacity || !ISO_DATE_RE.test(plantingIsoBeforeCapacity)))
              || (row.sowing_date && row.cultivation_type !== PURCHASED_TRANSPLANT
                && (!sowingIsoBeforeCapacity || !ISO_DATE_RE.test(sowingIsoBeforeCapacity)))
            ) {
              return true;
            }
            if (isIndividualPlacement(row)) return true;
            // Read before waiting: a recalculation replaces the remembered suggestion (#3598).
            const suggestedArea = areaSuggestion.isSuggestion(row);
            const capacity = await fetchCapacityForRow(row);
            if (!capacity) {
              return true;
            }
            const maxKeyword = t("plantingPlans:placeholders.maxKeyword");
            const autoArea = isAutoAreaRequest(row.area_m2, maxKeyword);
            // A suggested area is taken as free now, even if its recalculation is still under way.
            if (autoArea || (capacity.areaCapacityKnown && suggestedArea)) {
              if (!capacity.areaCapacityKnown) {
                setAreaNotice({ severity: "warning", message: t("plantingPlans:areaValidation.maxAreaUnknown") });
                return false;
              }
              if (capacity.availableArea > 0) {
                if (autoArea) {
                  setAreaNotice({
                    severity: "info",
                    message: t("plantingPlans:areaValidation.maxAreaApplied", { area: formatPlanArea(capacity.availableArea, measurements) }),
                  });
                }
                lastEditedFieldRef.current = "area_m2";
                return buildAreaAndPlantsDraft(row, fittingPlanArea(capacity.availableArea, measurements.system));
              }
              openAreaValidationDialog({
                rowId: row.id,
                requestedArea: 0,
                availableArea: capacity.availableArea,
                bedArea: capacity.bedArea,
                occupiedArea: capacity.occupiedArea,
                areaCapacityKnown: capacity.areaCapacityKnown,
                cropId: row.crop ?? undefined,
                mode: "noRemainingArea",
                successionLimit: capacity.successionLimit,
                occupyingPlans: capacity.occupyingPlans,
                cancelFocusField: "area_m2",
              });
              return false;
            }
            const requestedArea = getRequestedAreaForValidation(row);
            if (requestedArea === null) {
              return true;
            }
            const mode = areaValidationMode(capacity, requestedArea);
            if (mode === null) {
              return true;
            }
            const freeArea = matchingFreeArea(capacity, requestedArea, measurements.system);
            if (freeArea !== null) {
              lastEditedFieldRef.current = "area_m2";
              return { area_m2: freeArea };
            }
            openAreaValidationDialog({
              rowId: row.id,
              requestedArea,
              availableArea: capacity.availableArea,
              bedArea: capacity.bedArea,
              occupiedArea: capacity.occupiedArea,
              areaCapacityKnown: capacity.areaCapacityKnown,
              cropId: row.crop ?? undefined,
              plantsCount: row.plants_count,
              mode,
              ...(mode === "bedLimit" ? {} : {
                successionLimit: capacity.successionLimit, occupyingPlans: capacity.occupyingPlans,
              }),
            });
            return false;
          })}
          loadErrorMessage={t("plantingPlans:errors.load")}
          saveErrorMessage={t("plantingPlans:errors.save")}
          deleteErrorMessage={t("plantingPlans:errors.delete")}
          deleteConfirmMessage={t("plantingPlans:confirmDelete")}
          deleteUndoOptions={{
                  message: t("plantingPlans:messages.deleted"),
                  snackbarTestId: "planting-plan-delete-snackbar",
          }}
          clipboardColumns={clipboardColumns}
          addButtonLabel={t("plantingPlans:addButton")}
          addButtonText={t("plantingPlans:addButton")}
          showAddAction={false}
          showDeleteAction={false}
          showFooterEditControls={false}
          showRowEditActions={false}
          showPendingRowSaves
          inlineRowActionField="crop"
          showInlineRowActionMenu
          suspendRouteNavigationGuard={detailOpen}
          requireSavedBeforeNavigation={isPlantingPlanDetailPath}
          getRowActions={row => [
            ...getPlanNavigationActions(row).map(action => ({
              id: action.id,
              label: action.label,
              icon: action.icon,
              disabled: Boolean(action.disabledReason),
              disabledReason: action.disabledReason,
              onClick: (_row: PlantingPlanRow, _helpers: unknown, anchor?: HTMLElement | null) => action.activate(anchor),
            })),
            ...getPlanRecordActions(row).map((action, index) => ({
              id: action.id,
              separatorBefore: index === 0,
              label: action.label,
              icon: action.icon,
              disabled: Boolean(action.disabledReason),
              disabledReason: action.disabledReason,
              onClick: (_row: PlantingPlanRow, _helpers: unknown, anchor?: HTMLElement | null) => action.activate(anchor),
            })),
            {
              id: "create-planting-plan",
              separatorBefore: true,
              label: t("plantingPlans:actions.createPlantingPlan"),
              icon: <AddIcon fontSize="small" />,
              color: "primary",
              onClick: () => handleCreatePlan(),
            },
            ...(!row.carried_over && !isIndividualPlacement(row) ? [{
              id: "duplicate",
              label: t("common:actions.duplicate"),
              icon: <ContentCopyIcon fontSize="small" />,
              onClick: (row: PlantingPlanRow, helpers: EditableDataGridRowActionHelpers<PlantingPlanRow>) => helpers.duplicate(row),
            }] : []),
            ...(!row.carried_over ? [{
              id: "delete",
              label: t("common:actions.delete"),
              icon: <DeleteIcon fontSize="small" />,
              color: "error" as const,
              onClick: (row: PlantingPlanRow, helpers: EditableDataGridRowActionHelpers<PlantingPlanRow>) => helpers.delete(row.id),
            }] : []),
          ]}
          getInlineRowActions={getInlinePlanActions}
          duplicateRow={duplicateWithoutRemovedArea}
          tableKey="plantingPlans"
          defaultSortModel={DEFAULT_PLAN_SORT}
          sortProjection={sortProjection}
          persistSortInUrl={true}
          columnVisibilityModel={columnVisibilityModel}
          onColumnVisibilityModelChange={setColumnVisibilityModel}
          columnsPanelOpen={isColumnsPanelOpen}
          onColumnsPanelOpenChange={setIsColumnsPanelOpen}
          columnsPanelAnchorEl={columnsAnchorEl}
          externalFilter={gridExternalFilter}
            notes={gridNotes}
          />
          </Box>
        </PageSurface>}

      </Box>

      <MobilePlanFormDialog
        open={isMobileCreateOpen}
        isEdit={mobileEditId !== null}
        focusField={mobileEditId !== null ? demandFocusField : undefined}
        form={mobileCreateForm}
        setForm={setMobileCreateForm}
        error={displayedMobileCreateError}
        errorAction={displayedMobileErrorAction}
        fieldErrors={visibleMobileFieldErrors}
        invalidFocusSeq={mobileInvalidFocusSeq}
        plantingDateFocusSeq={mobileDateFocusSeq}
        bedFocusSeq={mobileBedFocusSeq}
        cropOptions={cropOptions}
        findCrop={(cropId) => findPlanCrop(crops, cropId)}
        bedOptions={mobileEditId ? mobileEditBedOptions : mobileCreateForm.crop ? mobilePlacementOptions : bedOptions}
        hideBed={Boolean(mobileDirectArea)}
        placement={mobileDirectArea && <Typography variant="body2">
          {markHistoricalArea(getGridBedLabel(mobileDirectArea), mobileDirectArea)}
        </Typography>}
        placementAreaSqm={mobileDirectArea?.layout ? getDerivedAreaFromRow(mobileDirectArea) : null}
        knownAreasSqm={mobileKnownAreasSqm}
        submitting={savingMobile}
        cultivationTypeOptions={cultivationTypeOptions}
        planningTypeOptions={planningTypeOptions}
        getCropPlanningType={getCropPlanningType}
        numberLocale={numberLocale}
        plantingDateHelperText={
          seasonBounds && !mobileCreateForm.records_actual_start
            ? t("plantingPlans:hints.plantingDateSeasonRange", {
                start: seasonBounds.startLabel,
                end: seasonBounds.endLabel,
              })
            : undefined
        }
        plantingDateLabel={mobileCreateForm.records_actual_start
          ? t(`plantingPlans:actualDates.actualLabels.${plantingDateActivity(
            mobileCreateForm, findPlanCrop(crops, mobileCreateForm.crop),
          )}`)
          : undefined}
        getPlantDensity={getPlantDensityForCrop}
        getSowingDateDisabledReason={getMobileSowingDateDisabledReason}
        getRecommendedPeriodHints={(form, area) => getRecommendedPeriodHints(form, Number(form.crop) || null, area)}
        placementParcelId={mobileDirectArea?.parcel}
        getSowingDateFromPlantingDate={getMobileSowingDateFromPlantingDate}
        getPlantingDateFromSowingDate={getMobilePlantingDateFromSowingDate}
        getHarvestStart={getMobileHarvestStart}
        getMissingGrowthDurationType={(form) => planFormMissingGrowthDurationType(form, crops, mobileEditRow, uiLanguage)}
        getRecalculatedValues={getMobileRecalculatedValues}
        getPlantingDateFromHarvestStart={(form) =>
          plantingDateFromHarvestStart(form, findPlanCrop(crops, form.crop), uiLanguage)}
        onLinkedFieldEdited={handleMobileLinkedFieldEdited}
        plantsFromRows={mobileFormRows !== null}
        rotation={mobileDirectArea ? undefined : {
          planId: mobileEditId,
          cultureLabel: cropOptions.find((option) => String(option.value) === mobileCreateForm.crop)?.label ?? "",
          bedLabel: bedById.get(Number(mobileCreateForm.bed))?.name ?? "",
          acceptance: getRotationAcceptanceControls(mobileRotationKey),
        }}
        onClose={closeMobileCreateDialog}
        onSubmit={() => {
          // The button stays while the form fades out and must not save a second time.
          if (!isMobileCreateOpen) return;
          void (mobileEditId ? handleMobileUpdate() : handleMobileCreate());
        }}
      />
      {areaValidationDialog && (
        <AreaValidationDialog
          dialog={areaValidationDialog}
          onClose={cancelAreaValidationDialog}
          onCommit={commitAreaValidationDialogValue}
        />
      )}
      {individualGenerationInput && <IndividualPlanGenerationRequest input={individualGenerationInput} onComplete={completeGeneration} />}

      <NotesDrawer
        open={mobileNotesEditor.isOpen}
        readOnly={Boolean(mobileNotesEditor.currentRow && !canDocumentPlan(mobileNotesEditor.currentRow))}
        title={mobileNotesEditor.currentRow
          ? getPlanNotesTitle(mobileNotesEditor.currentRow) : t("plantingPlans:details.notesAndPhotos")}
        value={mobileNotesEditor.draft}
        onChange={mobileNotesEditor.setDraft}
        onSave={mobileNotesEditor.handleSave}
        onClose={mobileNotesEditor.handleClose}
        hasUnsavedChanges={Boolean(
          mobileNotesEditor.currentRow
            && mobileNotesEditor.draft !== (mobileNotesEditor.currentRow.notes || ""),
        )}
        loading={mobileNotesEditor.isSaving}
        saveError={mobileNotesEditor.saveError}
        noteId={mobileNotesEditor.currentRow?.id}
        onAttachmentsChanged={() => { void reloadPlans(); }}
        focusAttachments={mobileNotesEditor.focusAttachments}
        focusRequestId={mobileNotesEditor.focusRequestId}
      />
      {isMobile ? (
        <PlantingPlanFilterSheet
          id={filterSheetId}
          open={isFilterPanelOpen}
          onClose={() => setIsFilterPanelOpen(false)}
          search={search}
        />
      ) : null}
      {quickHarvest && (
        <HarvestDialog
          plan={quickHarvest.plan}
          initialCrops={crops}
          initialDate={quickHarvest.initialDate}
          onClose={() => {
            const { plan, returnFocusAnchor } = quickHarvest;
            setQuickHarvest(null);
            restoreQuickRecordFocus(plan.id, returnFocusAnchor);
          }}
          onSaved={() => {
            const { plan, returnFocusAnchor } = quickHarvest;
            setQuickHarvest(null);
            restoreQuickRecordFocus(plan.id, returnFocusAnchor);
            showGlobalSnackbar({ severity: 'success', message: t('plantingPlans:messages.harvestRecorded') });
            void reloadPlans();
          }}
        />
      )}
      {quickLoss && (
        <CropLossDialog
          planId={quickLoss.planId}
          initialDate={quickLoss.initialDate}
          planContext={quickLoss.planContext}
          onClose={() => {
            const { planId, returnFocusAnchor } = quickLoss;
            setQuickLoss(null);
            restoreQuickRecordFocus(planId, returnFocusAnchor);
          }}
          onSaved={() => {
            const { planId, returnFocusAnchor } = quickLoss;
            setQuickLoss(null);
            restoreQuickRecordFocus(planId, returnFocusAnchor);
            showGlobalSnackbar({ severity: 'success', message: t('plantingPlans:messages.lossRecorded') });
            void reloadPlans();
          }}
        />
      )}
      <PlantingPlanImportDialog
        open={importDialogOpen}
        projectId={activeProjectId}
        projectName={outletContext?.activeProject?.project_name}
        season={activeSeason}
        onClose={() => setImportDialogOpen(false)}
        onImported={async () => {
          outletContext?.reloadActiveSeason();
          await gridCommandApiRef.current?.reload();
        }}
      />
    </PageContainer>
    </PlantingPlanSearchMatchContext.Provider>
    </SearchHighlightContext.Provider>
  );
}

export default PlantingPlans;
