import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type SetStateAction } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  IconButton,
  Stack,
  Typography,
  useTheme,
  useMediaQuery,
} from "@mui/material";
import { Group, Layer, Rect, Stage, Text, Transformer, type KonvaNodeEvents } from "react-konva";
import CloseIcon from '@mui/icons-material/Close';
import ReportProblemOutlinedIcon from '@mui/icons-material/ReportProblemOutlined';
import type Konva from "konva";
import { alpha } from "@mui/material/styles";
import useEventCallback from '@mui/utils/useEventCallback';
import type { KonvaEventObject } from "konva/lib/Node";
import { CropLossDialog } from "../planting-plans/CropLossDialog";
import {
  buildCropLossPlanContext, buildPlanAreaHierarchyLabel, hasPersistedPlanId,
  resolvePlanLossInitialDate, type CropLossPlanContext,
} from "../planting-plans/planRecordContext";
import { trackGraphicalMouseBox } from './trackGraphicalMouseBox';
import { useGraphicalExplicitPan } from './useGraphicalExplicitPan';
import { createPlantingTools, resolveDrawingTarget, type PlantingTools, type ToolArea } from './graphicalPlantingTools';
import { GraphicalPlantingToolLayer } from './GraphicalPlantingToolLayer';
import type { PlantingTool } from './individualPlantTools';
import { plantsPerSqmOf } from './planFormRules';
import type { Rect as PlacementRectM } from './graphicalLayoutUtils';
import type { CropLayoutMoveInput, GraphicPlacementScene, IndividualMoveReassignment, PlantLayout, StemCoordinates } from '../api/types';
import { GROWING_AREA_UNDONE_EVENT, useHierarchyData } from "../components/hierarchy/hooks/useHierarchyData";
import { useBedOperations } from "../components/hierarchy/hooks/useBedOperations";
import { useFieldDuplication } from "../components/hierarchy/hooks/useFieldDuplication";
import { extractTakenBedNames, nextFreeName } from "../components/hierarchy/utils/bedNaming";
import { BulkBedCreateDialog } from "../components/hierarchy/BulkBedCreateDialog";
import type { HierarchyRowAction } from "../components/hierarchy/growingAreaActions";
import { bedAPI, fieldAPI, growingAreaGeometryAPI, locationAPI, plantingPlanAPI } from "../api/api";
import { normalizeAreaValue, parseAreaValue } from "../components/hierarchy/utils/hierarchyAreaParsing";
import { explainGraphicSaveError, extractApiErrorCode, isAreaNameTakenError } from "../api/errors";
import { graphicConflictMessage, readGraphicConflict } from '../utils/graphicConflicts';
import type { AreaRemovalGraphicLayout, AreaRemovalReceipt, Bed, Field, PlantingPlan } from "../api/types";
import { dismissActionSnackbar, removeGlobalSnackbarAction, showGlobalSnackbar, type GlobalSnackbarAction } from "../utils/globalSnackbar";
import { DELETE_UNDO_DURATION_MS } from "../components/data-grid/DeleteUndoSnackbar";
import { AreaRemovalDialog, MAX_AREA_REMOVAL_TARGETS } from "../components/hierarchy/geometryChange/AreaRemovalDialog";
import { DisabledActionTooltip } from "../components/DisabledActionTooltip";
import { areaRemovalMessage } from "../components/hierarchy/geometryChange/areaRemovalFeedback";
import {
  announceGeometryChange, GEOMETRY_CHANGE_COMMITTED_EVENT, isGeometryChangeOpen, subscribeGeometryChangeOpen, type AreaRemovalRequest, type GeometryChangeCommitted,
} from "../components/hierarchy/geometryChange/geometryChangeBridge";
import { useBedLengthFeedback } from "../components/hierarchy/geometryChange/useBedLengthFeedback";
import { useCommittedGraphicUndo } from "./useCommittedGraphicUndo";
import { useGraphicSaveStatus } from "./graphicalSaveStatus";
import { GraphicalAreaPositionDialog } from './GraphicalAreaPositionDialog';
import {
  DRAFT_AREA_ID, findFreeMetricPlacement, removalShownPositions, resolveDrawnAreaRect,
  unsavedBedPositions, unsavedFieldPositions, withBedDraft, withEditedDimensions, withFieldDraft,
  allowsPartialCorrection, dimensionEditBasis, dimensionEditChanged, dimensionSnapshot, recordDimensionStep, reviewDimensionEdit,
  revertedDimensionEdit, stepDimensionEdit,
  type AreaDraft, type DimensionEdit, type DrawnAreaSnapping, type MetricObstacle,
} from "./graphicalAreaDraft";
import { directParcelCrops, previewParcelBeds, withPreviewedLengths, type ParcelBedPreview } from "./graphicalParcelLength";
import { GraphicalAreaDraftPanel, GraphicalDimensionToolbar } from "./GraphicalAreaDraftPanel";
import { getNewBedDimensions } from "../components/hierarchy/utils/bedDimensions";
import { getLocationPathSpacing } from "../components/hierarchy/utils/locationPathSpacing";
import {
  growingAreaRemovalAPI,
  layoutAPI,
  type BedLayoutEntry,
  type FieldLayoutEntry,
  type LocationBoundaryOrigin,
  type LocationLayoutsResponse,
} from "../api/api";
import type { AreaRemovalConfirmation, GraphicAreaMoveGroup, GraphicPlantingOperation } from "../api/types";
import { isTypingInEditableElement, useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts";
import { useRegisterCommands } from '../commands/useCommandContext';
import type { CommandSpec } from '../commands/types';
import { isAnyContextMenuOpen } from '../components/contextMenu/contextMenuOpenState';
import { useTranslation } from "../i18n";
import { GraphicalCropLayouts, type CropLayoutEntry } from "./GraphicalCropLayouts";
import { displayedCropLayout, markedCropLayout } from './graphicalCropLayoutGeometry';
import { GraphicalSelectionLayer, type GraphicalSelectionTarget } from './GraphicalSelectionLayer';
import { GraphicalCropLayoutToolbar } from "./GraphicalCropLayoutToolbar";
import { withSpreadRows } from "./cropLayoutRowCount";
import OpenWithIcon from "@mui/icons-material/OpenWith";
import ZoomInMapIcon from '@mui/icons-material/ZoomInMapOutlined';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { formatCropDisplayName, getCropDisplayName } from '../crops/cropDisplay';
import { formatCalendarDate } from '../utils/dateFormat';
import {
  layoutExceedsBed, layoutIntersectsRect, layoutRect, layoutRowPattern, MAX_LAYOUT_PARTS, plantLayoutPieces, preferredRowDirection, rowFootprint,
  type LayoutRect,
} from '../planting-plans/plantLayouts';
import {
  cropLayoutSnapFits, cropLayoutSnapFrame, snapCropLayout, type CropLayoutSnapGesture, type SnapLayout,
} from './cropLayoutSnapping';
import AutorenewIcon from "@mui/icons-material/Autorenew";
import ParkOutlinedIcon from "@mui/icons-material/ParkOutlined";
import { isPrimaryModifierOnly, undoRedoShortcut } from "../utils/platform";
import {
  clampDelta, groupMoveTargets, moveDeltaToStored, moveDeltaToView, moveFits, pickBoxedAreas, selectionGroups,
  storedDelta, useGraphicalMoveSelection,
  type BoxableArea, type MoveKind, type MoveSelection, type MoveSelectionGroup, type MoveSelectionItem, type MoveTarget,
} from "./useGraphicalMoveSelection";
import { GraphicalContextToolbar } from "./GraphicalContextToolbar";
import { GRAPHICAL_SIDEBAR_RAIL_WIDTH, GRAPHICAL_SIDEBAR_WIDTH, GraphicalSidebar, type GraphicalSidebarAction } from "./GraphicalSidebar";
import { AppTooltip } from "../components/AppTooltip";
import AddIcon from "@mui/icons-material/Add";
import ControlPointDuplicateIcon from "@mui/icons-material/ControlPointDuplicate";
import SpaceDashboardOutlinedIcon from "@mui/icons-material/SpaceDashboardOutlined";
import {
  activeCropLayout, cropLayoutChanged, cropLayoutFromEdit, cropLayoutRect, cropLayoutSiblings, cropLayoutSpacing, invalidCropLayoutOptions,
  isMultiPartCropLayout, showsPlanVersion, useCropLayoutEdit, type CropLayoutEdit, type DrawnLayoutHandlers,
} from "./useCropLayoutEdit";
import { AGGREGATE_MIN_STEMS, AGGREGATE_MIN_TASK_STEMS } from "./individualPlantAggregation";
import { planTaskMarkers, taskMarkerBounds } from "./graphicalTaskMarkers";
import { automaticBedLayouts } from '../planting-plans/automaticBedLayouts';
import { canModifyCropLayout, canPlaceCropLayout, cropLayoutParent, type EditableCropLayoutPlan } from '../planting-plans/cropLayoutPlacement';
import { CropLayoutRemovalDialog } from '../planting-plans/CropLayoutRemovalDialog';
import {
  removeCropLayoutPlacement, type CropLayoutRemovalFailure, type CropLayoutRemovalResult,
} from '../planting-plans/cropLayoutRemoval';
import { CropLayoutConversionDialog } from '../planting-plans/CropLayoutConversionDialog';
import {
  GraphicalObjectHint, GraphicalObjectOverlays, GraphicalOptionalPlanningHint, type GraphicalAreaObject, type GraphicalObject,
} from "./GraphicalObjectOverlays";
import {
  GRAPHICAL_DRAG_DISTANCE, GRAPHICAL_HANDLE_NAME, graphicalObjectAt, graphicalObjectKey,
  graphicalOverlayTarget, isAdditiveClick, isSelectionHandle, useGraphicalObjectInteraction,
} from "./useGraphicalObjectInteraction";
import { moveSelectionObjects, resolveGraphicalSelectionInspector } from './graphicalSelectionInspector';
import { useContextMenuHint, useFirstUseHint } from "../components/data-grid/useContextMenuHint";
import { useAfterCommit } from '../hooks/useAfterCommit';
import { useTouchOnly } from '../hooks/useTouchOnly';
import { GraphicalFreeRectangles } from "./GraphicalFreeAreas";
import { GraphicalDisplayLegend } from "./GraphicalDisplayLegend";
import { GraphicalBedLabels } from "./GraphicalBedLabels";
import { GraphicalBedCapacityMarker } from "./GraphicalBedCapacityMarker";
import {
  bedCropDisplayName, bedCropPhaseLabel, cropReferenceDate, includesCrops, includesTasks,
  cultivationPlan, indexBedCultivations, indexCultivations, plantingLabels, projectBedCultivation, usesCropTime, type BedCultivationEntry,
} from "./graphicalCultivation";
import {
  getPlaceholderHatchTile, graphicalBedCropFill, graphicalCropPhaseColor, graphicalGeometryOutline,
  graphicalPlaceholderParcelStyle,
} from './graphicalDisplayStyle';
import { GraphicalParcelPlaceholderNotice } from './GraphicalParcelPlaceholderNotice';
import { GraphicalCanvasTools } from "./GraphicalCanvasTools";
import { GraphicalLayersControl } from './GraphicalDisplayControls';
import { bedTaskColors } from "./graphicalBedTaskStyle";
import { useBedTaskDateBounds } from "../components/tasks/useBedTaskDateBounds";
import { orderBedTasks, summarizeBedTasks } from "../components/tasks/bedTaskUrgency";
import { useAreaPlantingPlans, useBedTasks } from "../components/tasks/useBedTasks";
import { isOpenTask } from "../components/tasks/taskBoard";
import { explainIndividualPlantError, readyForPlacement, useIndividualPlants, type IndividualPlacementAction, type ToolNotice } from "./useIndividualPlants";
import { displayedStemPoint, matchesPlacementParent, parcelMeters, planPlacementParent, stemToCanvas, type IndividualRemovalMode, type PlacementDimensions, type PlacementParent } from "./individualPlantGeometry";
import { individualCropSpacings, individualPlacementPeriod, individualPositionLimit, intersectsPlantingPeriod, type PlantingPeriod } from './individualPlantGeneration';
import { snapIndividualStem, type PlantDistanceGuide, type PlantSnapResult } from './individualPlantSnapping';
import { usePlacementCrops } from './usePlacementCrops';
import { proposeStemGroupMove, proposeStemMove, reassignmentNoticeKeys, reparentPoints, type StemMoveProposal } from './graphicalStemMoves';
import { GraphicalIndividualPlantsLayer, type CanvasStem } from "./GraphicalIndividualPlantsLayer";
import { getIndividualPlantLabels, groupPlantsByPlan, individualPlantObjectKey, placeIndividualPlantObjects, projectIndividualPlants,
  type GraphicalIndividualPlant } from "./graphicalIndividualPlants";
import { GraphicalIndividualPlantsPanel } from "./GraphicalIndividualPlantsPanel";
import { IndividualMoveDialog } from "./IndividualMoveDialog";
import { IndividualPlantRemovalDialog } from "./IndividualPlantRemovalDialog";
import { GraphicalSelectionBar } from "./GraphicalSelectionBar";
import { GraphicalFreePlantPlacement } from "./GraphicalFreePlantPlacement";
import { toolNoticeMessage } from './toolNoticeMessage';
import { drawMoreFor } from './cropLayoutDrawMore';
import { GraphicalSaveStatus } from './GraphicalSaveStatus';
import { GraphicalAreaAnnotations } from './GraphicalAreaAnnotations';
import { useGraphicalAnnotationOverlays } from './useGraphicalAnnotationOverlays';
import {
  ANNOTATION_TEXT_INSET, layoutAreaAnnotations, type AreaAnnotationObstacle, type AreaAnnotationSubject,
} from './graphicalAnnotationLayout';
import {
  AREA_ANNOTATION_FONTS, createCachedCanvasTextMeasurer, createCanvasTextMeasurer,
  layoutLabelFont, plantLabelFont, TASK_MARKER_FONT,
} from './graphicalLabelFonts';
import { bedCropRowEntries, getBedLabelGeometry } from './graphicalBedLabelLayout';
import {
  bedNameHitRect, hitAreaNameTarget, parcelNameTouchRect, stagePointerFromEvent, trackGraphicalAreaNameDrag,
  type AreaNameTarget,
} from './graphicalNameTargets';
import { createGraphicPlacementContext, createParentLocalPlacement, parcelLayoutScene, type GraphicPlacementContext, type GraphicPlacementResolution } from "./graphicalPlantPlacement";
import { GraphicalGeometryWarnings } from "./GraphicalGeometryWarnings";
import { GraphicalScaleIndicator, SCALE_INDICATOR_CLEARANCE, SCALE_INDICATOR_MIN_CANVAS_HEIGHT } from './GraphicalScaleIndicator';
import { GraphicalPlantDistanceGuide, GraphicalSnapGuides } from "./GraphicalSnapGuides";
import { analyzeGraphicalGeometry, getBedWorldRect, getGeometryOutlines, getGraphicalBedLayout, getGraphicalFreeRects, getParcelPlaceholderState, getSchematicLocationLayout, previewPosition, readParcelPackingSize, type GeometryPreview, type GraphicalParcel, type OutlineKind } from "./graphicalAreaGeometry";
import ModeToggle from "../components/ModeToggle";
import {
  clampInsideBoundary,
  clampInsideParent,
  isRectOutsideBoundary,
  rectsOverlap,
  DEFAULT_GRAPHICAL_ROTATION,
  isGraphicalLengthHorizontal,
  rotateRect,
  rotateRectBetweenSizes,
  projectRectInParent,
  turnRotation,
  type GraphicalRotation,
  type Rect as PlacementRect,
  type RectSize,
} from "./graphicalLayoutUtils";
import {
  clampViewportToStage,
  fitBoundsToStage,
  fitTargetToStage,
  getBoundsSize,
  getContentBoundsFromRects,
  getVisibleElements,
  getZoomLimits,
  GRAPHICAL_APPROXIMATE_MAX_SCALE,
  GRAPHICAL_MAX_SCALE,
  isValidViewport,
  panViewport,
  projectViewportRect,
  rotateViewport,
  shouldFitTarget,
  startPanSession,
  toContentBounds,
  type ContentBounds,
  type PanSession,
  type TargetFit,
  type ViewportState,
  type ZoomLimits,
  zoomAroundPoint,
} from "./graphicalViewport";
import {
  FIELD_SNAP_THRESHOLD,
  FIELD_WORLD_PX_PER_METER,
  PAN_FAST_STEP,
  PAN_STEP,
  SNAP_THRESHOLD,
  ZOOM_STEP,
  getFitViewportPadding,
  type BedViewModel,
  type GraphicalFieldsProps,
  type GraphicalCameraState,
  type GuideLine,
  type InteractionMode,
  type Point,
  type RectViewModel,
} from "./graphicalFieldsGeometry";
import { previewMovedParcels, worsensAreaOverlap } from "./graphicalAreaMoves";
import { raiseSelected } from "./graphicalDrawOrder";
import { hasShift, useAreaDrag, type AreaDragOptions, type DragSnapping } from "./graphicalAreaDrag";
import { rememberGraphicParcels } from './graphicalRemovalLayout';
import { getGraphicalPortalContainer, useGraphicControlHeight, useGraphicalStageSize } from "./useGraphicalStageSize";
import { formatLocalizedNumber, getActiveFormattingLocale } from "../utils/numberLocalization";
import { useMetreGrid } from "../hooks/useMetreGrid";
import { bedAreaText } from "./graphicalMeasurementTexts";
import { metresFromSteps } from "../utils/metreGrid";
import { useMeasurements } from "../hooks/useMeasurements";
import { useBedCapacityNotices } from "./useBedCapacityNotices";
import LoadRetryButton from '../components/LoadRetryButton';
import { hasPendingFieldLayout, saveTrackedFieldLayout, waitForLocationLayoutSaves } from './graphicalLayoutRequests';
import { readStoredViewState, writeStoredViewState } from '../utils/viewStateStorage';

/** Space kept between the dimension toolbar and an area selected near the top of the canvas (#1776). */
const TOOLBAR_SELECTION_MARGIN = 8;
/** Screen pixels inside a parcel's edge that grab the parcel itself in Edit areas (#2353). */
const PARCEL_EDGE_GRIP_PX = 12;
const SIDEBAR_STORAGE_KEY = 'graphicalSidebar';

const validateSidebarState = (value: unknown): 'expanded' | 'collapsed' | undefined => (
  value === 'expanded' || value === 'collapsed' ? value : undefined
);

/** Expanded on first use; afterwards the grower's explicit choice for this browser. */
function readSidebarExpanded(): boolean {
  return readStoredViewState(SIDEBAR_STORAGE_KEY, validateSidebarState) !== 'collapsed';
}

type AreaMoveDragOptions = Pick<AreaDragOptions, 'area' | 'neighbors' | 'snapping' | 'offset' | 'onGuides'>;

type AreaMoveSession = {
  selection: MoveSelection;
  previousSelection: MoveSelection | null;
  revision: string;
  groups: {
    selection: MoveSelectionGroup;
    siblings: readonly RectViewModel[];
    request: Omit<GraphicAreaMoveGroup, 'dx' | 'dy'>;
  }[];
};

type AreaPositionDraft = {
  key: string;
  name: string;
  scope: string;
  session: AreaMoveSession;
  scale: Point;
  position: Point;
};

type CameraCommand = 'fit' | 'zoomSelection' | 'rotateLeft' | 'rotateRight' | 'fullscreen' | 'handTool';

type LayoutMoveSession = {
  selection: MoveSelection<'layout'>;
  groups: { selection: MoveSelectionGroup<'layout'>; members: { id: number; updated_at: string }[] }[];
  stems: readonly GraphicalIndividualPlant[];
  scene?: GraphicPlacementScene;
};

type LayoutMoveGesture = LayoutMoveSession & {
  dx: number;
  dy: number;
} & ({ held: Set<string> } | { node: Konva.Node; origin: Point });

const layoutGroupMoves = (
  session: LayoutMoveSession, delta: Point, round: (metres: number) => number,
): CropLayoutMoveInput[] => session.groups.map(group => {
  const { parentId, parentType } = group.selection;
  const parent = parentType === 'field' ? { parcel: parentId }
    : parentType === 'location' ? { site: parentId } : { bed: parentId };
  const shift = moveDeltaToStored(group.selection, delta.x, delta.y);
  return { ...parent, members: group.members, ...(!('bed' in parent) && { graphic_scene: session.scene }),
    dx_m: round(shift.dx), dy_m: round(shift.dy) };
});

const NUDGE_DIRECTIONS = new Map<string, readonly [number, number]>([
  ['ArrowLeft', [-1, 0]], ['ArrowRight', [1, 0]], ['ArrowUp', [0, -1]], ['ArrowDown', [0, 1]],
]);

const RESIZE_ANCHORS = [
  'top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right',
];

/** Snapping ids of the edited plan's other layouts, clear of every saved plan id (#2299). */
const NEW_PART_NEIGHBOR_ID = -1000;

function GraphicalNameTargetsBridge({
  targets, targetsRef, fieldOptions, fieldOptionsRef,
}: {
  targets: readonly AreaNameTarget[];
  targetsRef: { current: readonly AreaNameTarget[] };
  fieldOptions: Map<number, AreaMoveDragOptions>;
  fieldOptionsRef: { current: Map<number, AreaMoveDragOptions> };
}) {
  useLayoutEffect(() => {
    targetsRef.current = targets;
    fieldOptionsRef.current = fieldOptions;
    return () => {
      targetsRef.current = [];
      fieldOptionsRef.current = new Map();
    };
  });
  return null;
}

export default function GraphicalFields({
  projectId,
  showTitle = true,
  interactionMode: controlledInteractionMode,
  onInteractionModeChange,
  showModeToggle = true,
  activeSeasonId,
  displayMode: browsingMode = 'cropsAndTasks',
  onDisplayModeChange,
  cropReference,
  requestedAreaKey, requestedParcelDraft = 0, fullscreenWorkspaceControls,
  historyToolbarTarget,
  onFullscreenChange,
  onCropDraftChange,
  onDimensionDraftChange,
  onTemporaryPlantingDetailsChange,
  individualSeason,
  canEditIndividualPlants = false,
  canEditAreas = false,
  canRevertHistory = false,
  bedDefaults,
  requestedIndividualPlan,
  editRequestedIndividualPlan,
  requestedCropLayout,
  individualCreationTarget,
  onIndividualCreationHandled,
  individualPlantsInWorkspaceToolbar = false,
  onOpenDetails,
  onOpenIndividualPlan,
  onEditPlantingPlan,
  onOpenIndividualCrop,
  canCompleteTasks = false,
  hierarchyData,
  selectedLocationId,
  onLocationRemovedWithHistory,
  cameraState: controlledCameraState,
  onCameraStateChange,
  onSaveStatusChange,
}: GraphicalFieldsProps) {
  const { t } = useTranslation(["fields", "common", "ganttChart", "plantingPlans", "harvests"]);
  const theme = useTheme();
  const getOutlineProps = (kind: OutlineKind | undefined, color: string, width: number, scale: number, approximate: boolean) => {
    const outline = kind ? graphicalGeometryOutline(theme, kind)
      : { stroke: color, strokeWidth: width, dash: approximate ? [6, 4] : undefined };
    return { ...outline, dash: outline.dash?.map(length => length / scale), strokeScaleEnabled: false };
  };
  const internalHierarchyData = useHierarchyData(hierarchyData === undefined);
  const hierarchy = hierarchyData ?? internalHierarchyData;
  const { loading, error, locations, fields, beds } = hierarchy;
  const measurements = useMeasurements();
  const grid = useMetreGrid();
  const { t: tHierarchy } = useTranslation(["hierarchy", "common", "crops"]);
  const activeLocationId = locations.find(location => location.id === selectedLocationId)?.id
    ?? locations.find(location => typeof location.id === 'number' && location.id > 0)?.id ?? null;
  const bedOperationErrorScope = `${activeLocationId ?? ''}:${activeSeasonId ?? ''}`;
  const bedOperationErrorScopeRef = useRef(bedOperationErrorScope);
  useLayoutEffect(() => { bedOperationErrorScopeRef.current = bedOperationErrorScope; }, [bedOperationErrorScope]);
  const [bedOperationErrorState, setBedOperationErrorState] = useState({ scope: '', message: '' });
  const bedOperationError = bedOperationErrorState.scope === bedOperationErrorScope ? bedOperationErrorState.message : '';
  const setBedOperationError = useCallback((next: SetStateAction<string>) => {
    setBedOperationErrorState(current => {
      const scope = bedOperationErrorScopeRef.current;
      const previous = current.scope === scope ? current.message : '';
      const message = typeof next === 'function' ? next(previous) : next;
      return current.scope === scope && current.message === message ? current : { scope, message };
    });
  }, []);
  const { bulkCreateBeds, duplicateBed } = useBedOperations(hierarchy.setBeds, setBedOperationError, tHierarchy);
  const [bulkCreateFieldId, setBulkCreateFieldId] = useState<number | null>(null);
  const [areaRemoval, setAreaRemoval] = useState<AreaRemovalRequest | null>(null);
  const [mixedAreaRemoval, setMixedAreaRemoval] = useState<{
    requests: AreaRemovalRequest[];
    checked: AreaRemovalConfirmation[];
    season?: number | null;
  } | null>(null);
  const bulkCreateField = fields.find(field => field.id === bulkCreateFieldId) ?? null;
  // One non-blocking notice when a move split or merged plans or divided harvests (#2126).
  const showMoveNotice = useEventCallback((reassignment: IndividualMoveReassignment) => showGlobalSnackbar({
    severity: 'info', message: reassignmentNoticeKeys(reassignment).map(key => t(key)).join(' '),
  }));
  // Each plant placed in a direct session is one checked write with its own Undo receipt (#2716).
  const directWritten = useRef<(batchId: number | null) => void>(() => undefined);
  const individualPlants = useIndividualPlants(
    activeLocationId, individualSeason, canEditIndividualPlants, requestedIndividualPlan, editRequestedIndividualPlan,
    showMoveNotice, batchId => directWritten.current(batchId),
  );
  const activeDraft = individualPlants.editor.draft;
  const [removingPlants, setRemovingPlants] = useState<readonly GraphicalIndividualPlant[]>([]);
  const [unplacingLayouts, setUnplacingLayouts] = useState<readonly EditableCropLayoutPlan[]>([]);
  const [placementCursor, setPlacementCursor] = useState<{ location: number; point: Point } | null>(null);
  // The first point of a row or area while the second is still open (#2117).
  const [plantingAnchor, setPlantingAnchor] = useState<{
    location: number; requestId: string; tool: PlantingTool; point: Point;
  } | null>(null);
  const [stemKeyPreview, setStemKeyPreview] = useState<{ requestId: string; proposal: StemMoveProposal } | null>(null);
  const stemMoveKeys = useRef<{ requestId: string; held: Set<string>; delta: Point; proposal: StemMoveProposal } | null>(null);
  const [draggedStem, setDraggedStem] = useState<{ location: number; key: string; point: Point; layoutDelta?: { dx: number; dy: number }; proposal?: StemMoveProposal | null } | null>(null);
  const savedStemPress = useRef<{
    plant: GraphicalIndividualPlant; source: { id: string; key: string; x_m: number; y_m: number };
    keys: string[];
    selected?: readonly GraphicalIndividualPlant[];
    layouts?: LayoutMoveSession;
    start: Point; context: GraphicPlacementContext; rotation: GraphicalRotation; touch: boolean;
  } | null>(null);
  const [savedStemPreview, setSavedStemPreview] = useState<{
    plant: GraphicalIndividualPlant; keys: readonly string[]; offset: Point;
  } | null>(null);
  const [graphicEditPlant, setGraphicEditPlant] = useState<{ scope: string; key: string } | null>(null);
  const [plantDistanceGuide, setPlantDistanceGuide] = useState<{ location: number; guide: PlantDistanceGuide } | null>(null);
  const plantDragReapply = useRef<((bypass: boolean) => void) | null>(null);
  const plantPlacementSnap = useRef<{
    requestId: string; raw: Point; target: string | null; preview: (bypass: boolean) => GraphicPlacementResolution | null;
  } | null>(null);
  const focusedPlanId = individualPlants.editor.draft ? individualPlants.editor.draft.planId ?? null : null;
  const measureText = useMemo(() => ({
    forFont: createCachedCanvasTextMeasurer(),
    location: createCanvasTextMeasurer(AREA_ANNOTATION_FONTS.location),
    parcel: createCanvasTextMeasurer(AREA_ANNOTATION_FONTS.field),
    task: createCanvasTextMeasurer(TASK_MARKER_FONT),
    placeholderChip: createCanvasTextMeasurer({
      fontSize: 11, fontStyle: 'bold', fontFamily: AREA_ANNOTATION_FONTS.field.fontFamily,
    }),
  }), []);
  const placeholderStyle = useMemo(() => graphicalPlaceholderParcelStyle(theme), [theme]);
  const placeholderHatchTile = useMemo(
    () => getPlaceholderHatchTile(placeholderStyle.baseFill, placeholderStyle.hatchStroke),
    [placeholderStyle.baseFill, placeholderStyle.hatchStroke],
  );
  const [layoutsByBed, setLayoutsByBed] = useState<
    Record<number, BedLayoutEntry>
  >({});
  const [layoutsByField, setLayoutsByField] = useState<
    Record<number, FieldLayoutEntry>
  >({});
  // A parcel or bed being created in Graphic (#1635), part of the layout until saved.
  const [areaDraft, setAreaDraft] = useState<AreaDraft | null>(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const draftSavingRef = useRef(false);
  // The length and width of an existing area being edited (#1636), previewed until saved.
  const [dimensionEdit, setDimensionEdit] = useState<DimensionEdit | null>(null);
  const [dimensionSaving, setDimensionSaving] = useState(false);
  const [dimensionCommit, setDimensionCommit] = useState<DimensionEdit | null>(null);
  const [committedParcelBeds, setCommittedParcelBeds] = useState<ParcelBedPreview | null>(null);
  /** The message about beds that changed with a parcel, shown once the save is complete (#3364). */
  const bedLengthReport = useRef<{ message: string; undo?: GlobalSnackbarAction } | null>(null);
  const dimensionWrite = useRef(false);
  const dimensionPreview = dimensionCommit ?? dimensionEdit;
  const typingStep = useRef(false);
  const resizeStart = useRef<DimensionEdit | null>(null);
  const resizeResult = useRef<DimensionEdit | null>(null);
  const draftResizeStart = useRef<Pick<AreaDraft, 'lengthM' | 'widthM' | 'position'> | null>(null);
  // Direct drawing inside an active New parcel / New bed form (#2486): live drag or two-corner tap.
  const [draftDraw, setDraftDraw] = useState<{
    locationId: number;
    start: Point;
    current: Point;
    mode: 'drag' | 'tap';
    moved: boolean;
    previous: Pick<AreaDraft, 'lengthM' | 'widthM' | 'position'>;
  } | null>(null);
  const cancelDraftDrawMouse = useRef<(() => void) | null>(null);
  const draftTouchTap = useRef<{ locationId: number; screen: Point; point: Point } | null>(null);
  const lastDraftTouchAt = useRef(0);
  const [boundaryOriginByLocation, setBoundaryOriginByLocation] = useState<
    Record<number, LocationBoundaryOrigin | null>
  >({});
  const [layoutAttempt, setLayoutAttempt] = useState(0);
  const [layoutLoad, setLayoutLoad] = useState({ locationId: null as number | null, attempt: -1, error: false });
  const layoutMoveRevisions = useRef(new Map<number, string>());
  const afterCommit = useAfterCommit();
  const activeLocationRef = useRef(activeLocationId);
  useEffect(() => { activeLocationRef.current = activeLocationId; }, [activeLocationId]);
  const [moveError, setMoveError] = useState<{
    locationId: number; message: string; refresh?: 'areas' | 'layouts';
  } | null>(null);
  const [areaPositionDraft, setAreaPositionDraft] = useState<AreaPositionDraft | null>(null);
  const [moveOverlapping, setMoveOverlapping] = useState(false);
  const [moveSaving, setMoveSaving] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);
  const movePending = useRef(false);
  // The held area whose measurements were closed while a move was still saving (#2468).
  const dismissedHeldArea = useRef<string | null>(null);
  const moveDrag = useRef<{ node: Konva.Node; drag: AreaDragOptions } | null>(null);
  const moveKeys = useRef<{ session: AreaMoveSession; held: Set<string>; dx: number; dy: number } | null>(null);
  const layoutMoveGesture = useRef<LayoutMoveGesture | null>(null);
  const layoutMovePress = useRef<{ node: Konva.Node; origin: Point } | null>(null);
  const cropSnapReplay = useRef<((bypass: boolean) => LayoutRect) | null>(null);
  const cropSnapHeld = useRef<string[]>([]);
  const cropHandleGesture = useRef(false);
  const stopCropHandle = useRef<(() => void) | null>(null);
  const layoutReady = activeLocationId === null || (layoutLoad.locationId === activeLocationId && layoutLoad.attempt === layoutAttempt);
  const layoutFailed = activeLocationId !== null && layoutReady && layoutLoad.error;
  const [activeGuides, setActiveGuides] = useState<GuideLine[]>([]);
  const [cropSnapGuides, setCropSnapGuides] = useState<GuideLine[]>([]);
  const clearCropSnap = useEventCallback(() => {
    cropSnapReplay.current = null;
    cropSnapHeld.current = [];
    setCropSnapGuides(guides => guides.length ? [] : guides);
  });
  const [geometryPreview, setGeometryPreview] = useState<GeometryPreview | null>(null);
  const areaDrag = useAreaDrag();
  const [localInteractionMode, setLocalInteractionMode] =
    useState<InteractionMode>("view");
  const [editableLocationId, setEditableLocationId] = useState<number | null>(null);
  const interactionMode = controlledInteractionMode ?? localInteractionMode;
  const setInteractionMode = (mode: InteractionMode): void => {
    if (controlledInteractionMode === undefined) {
      setLocalInteractionMode(mode);
    }
    onInteractionModeChange?.(mode);
  };
  const globalEditMode = interactionMode === "edit";
  const moveModeRef = useRef(false);
  useEffect(() => {
    moveModeRef.current = globalEditMode || (activeLocationId !== null && editableLocationId === activeLocationId);
  }, [activeLocationId, editableLocationId, globalEditMode]);
  // The location already supplies placed layouts in every layer. Keep its request across
  // a temporary mode switch so the exact layout stays available to the editor.
  const locationPlans = useAreaPlantingPlans('location', activeLocationId, activeSeasonId);
  const cropLayout = useCropLayoutEdit();
  const { cancelGesture: cancelCropHandleGesture } = cropLayout;
  // A selected saved layout is edited in place (#2349); only an explicit edit replaces the inspector.
  const explicitCropEdit = cropLayout.edit && !cropLayout.edit.direct ? cropLayout.edit : null;
  const directCropEdit = cropLayout.edit?.direct ? cropLayout.edit : null;
  const editedCropLayoutId = cropLayout.edit?.plan.id;
  useEffect(() => {
    cropHandleGesture.current = false;
    stopCropHandle.current = null;
    clearCropSnap();
  }, [editedCropLayoutId, clearCropSnap]);
  const editingAreaCrop = cropLayout.edit?.plan.bed && cropLayout.edit.plan.layout && !cropLayout.edit.plan.layout.procedural
    && cropLayout.edit.plan.layout.angle_deg === undefined && !cropLayout.edit.creation
    ? cropLayout.edit.plan.crop : null;
  const cropOptions = usePlacementCrops(activeDraft && !activeDraft.planId ? 'all' : activeDraft?.crop ?? editingAreaCrop);
  const layoutMoveKeys = useRef(new Set<string>());
  // Removing a placement is immediate; only a failure opens the dialog with its reason (#2304).
  const [failedCropLayoutRemoval, setFailedCropLayoutRemoval] = useState<{
    plan: EditableCropLayoutPlan; failure: CropLayoutRemovalFailure;
  } | null>(null);
  const cropLayoutRemovalPending = useRef(false);
  const [cropLayoutRemoving, setCropLayoutRemoving] = useState(false);
  const [convertingCropLayout, setConvertingCropLayout] = useState<EditableCropLayoutPlan | null>(null);
  const [deletingCropLayoutPlan, setDeletingCropLayoutPlan] = useState<EditableCropLayoutPlan | null>(null);
  const [recordingLoss, setRecordingLoss] = useState<{
    planId: number;
    initialDate: string;
    planContext: CropLossPlanContext;
    suggestedAffectedPlants?: number;
    returnFocusTarget: HTMLElement | null;
  } | null>(null);
  const canRecordLoss = canCompleteTasks || canEditIndividualPlants;
  const cropLayoutScope = `${browsingMode}:${interactionMode}:${editableLocationId}:${activeLocationId}:${activeSeasonId}`;
  const [shownCropLayoutScope, setShownCropLayoutScope] = useState(cropLayoutScope);
  const [bedPlanningScope, setBedPlanningScope] = useState<string | null>(null);
  if (shownCropLayoutScope !== cropLayoutScope) {
    setShownCropLayoutScope(cropLayoutScope);
    setBedPlanningScope(null);
    setFailedCropLayoutRemoval(null);
    setRemovingPlants([]);
    setUnplacingLayouts([]);
    setDeletingCropLayoutPlan(null);
    setRecordingLoss(null);
    if (cropLayout.edit) cropLayout.close();
  }
  const planningBed = bedPlanningScope === cropLayoutScope;
  const cropDraftActive = Boolean(activeDraft || explicitCropEdit || (directCropEdit && cropLayoutChanged(directCropEdit)));
  const temporaryPlantingDetails = !globalEditMode && (planningBed || cropDraftActive);
  const displayMode = temporaryPlantingDetails && browsingMode === 'tasks' ? 'crops' : browsingMode;
  const showCrops = includesCrops(displayMode);
  const plantCropReference = usesCropTime(displayMode) ? cropReference : undefined;

  const [localCameraState, setLocalCameraState] = useState<GraphicalCameraState>({ viewports: {}, rotations: {} });
  const cameraState = controlledCameraState ?? localCameraState;
  const setCameraState = onCameraStateChange ?? setLocalCameraState;
  const { viewports: viewportByLocation, rotations: rotationByLocation } = cameraState;
  const setViewportByLocation = (update: (current: Record<number, ViewportState>) => Record<number, ViewportState>): void => {
    setCameraState(current => {
      const viewports = update(current.viewports);
      return viewports === current.viewports ? current : { ...current, viewports };
    });
  };
  const editingAreas = globalEditMode || (activeLocationId !== null && editableLocationId === activeLocationId);
  const canEditPhysicalAreas = canEditAreas && editingAreas;
  const areaInteractionEnabled = Boolean(activeLocationId && !loading && !error && layoutReady && !layoutFailed
    && !individualPlants.editor.placing && !areaDraft);
  const editGraphicStems = areaInteractionEnabled && editingAreas && !cropDraftActive;
  const objectInteractionEnabled = areaInteractionEnabled && !editingAreas;
  const browseIndividualPlants = objectInteractionEnabled && !individualPlants.editor.draft;
  // Multi-selection of individual plants (#1727): Shift+click, or taps while its mode is on.
  const selectionScope = `${activeLocationId ?? ''}:${activeSeasonId ?? ''}`;
  const historyLocationId = selectedLocationId ?? activeLocationId;
  const selectionScopeRef = useRef(selectionScope);
  useLayoutEffect(() => { selectionScopeRef.current = selectionScope; }, [selectionScope]);
  const areaRemovalUndoAction = useRef<GlobalSnackbarAction | undefined>(undefined);
  useLayoutEffect(() => () => {
    if (areaRemovalUndoAction.current) removeGlobalSnackbarAction(areaRemovalUndoAction.current);
    areaRemovalUndoAction.current = undefined;
  }, [canEditPhysicalAreas, historyLocationId, activeSeasonId]);
  const [plantSelection, setPlantSelection] = useState({ scope: selectionScope, keys: [] as string[], mode: false });
  const currentPlantSelection = plantSelection.scope === selectionScope && (browseIndividualPlants || editGraphicStems)
    ? plantSelection : { scope: selectionScope, keys: [] as string[], mode: false };
  const togglePlantSelection = (key: string, previewed: string | null = null) => setPlantSelection(value => {
    const base = value.scope === selectionScope ? value : { scope: selectionScope, keys: [], mode: false };
    const start = !base.keys.length && previewed?.startsWith('plant:') && previewed !== key ? [previewed] : base.keys;
    return { ...base, keys: start.includes(key) ? start.filter(item => item !== key) : [...start, key] };
  });
  const clearPlantSelection = () => setPlantSelection({ scope: selectionScope, keys: [], mode: false });
  const selectAreas = areaInteractionEnabled && canEditPhysicalAreas && !cropDraftActive;
  const [areaSelection, setAreaSelection] = useState({ scope: selectionScope, keys: [] as string[], mode: false });
  const currentAreaSelection = areaSelection.scope === selectionScope && selectAreas
    ? areaSelection : { scope: selectionScope, keys: [] as string[], mode: false };
  const toggleAreaSelection = (key: string, previewed: string | null = null) => setAreaSelection(value => {
    const base = value.scope === selectionScope ? value : { scope: selectionScope, keys: [], mode: false };
    const start = !base.keys.length && previewed && previewed !== key
      ? [previewed] : base.keys;
    return { ...base, keys: start.includes(key) ? start.filter(item => item !== key) : [...start, key] };
  });
  const clearAreaSelection = () => setAreaSelection({ scope: selectionScope, keys: [], mode: false });
  // Selected beds or parcels share one preview and one checked write per gesture.
  const selectionModel = useGraphicalMoveSelection<MoveKind>();
  const activeMoveSelection = selectionModel.selection;
  const layoutMoveSelection = activeMoveSelection?.kind === 'layout'
    ? activeMoveSelection as MoveSelection<'layout'> : null;
  const physicalSelection = activeMoveSelection && activeMoveSelection.kind !== 'layout'
    ? activeMoveSelection as MoveSelection : null;
  const moveSelection = {
    ...selectionModel,
    selection: physicalSelection,
    moved: selectionModel.moved && !layoutMoveSelection,
  };
  const cancelLayoutMoveGesture = useEventCallback((restore = true) => {
    layoutMovePress.current = null;
    const gesture = layoutMoveGesture.current;
    if (!gesture) return false;
    layoutMoveGesture.current = null;
    clearCropSnap();
    if (restore) selectionModel.show(gesture.selection);
    if ('node' in gesture && gesture.node.isDragging()) gesture.node.stopDrag();
    return true;
  });
  const cropDateScope = cropReference?.kind === 'date' ? cropReference.date
    : cropReference?.kind === 'range' ? `${cropReference.start}:${cropReference.end}` : cropReference?.kind;
  const cropLayoutMoveScope = `${cropLayoutScope}:${cropDateScope}`;
  const cropLayoutMoveScopeRef = useRef(cropLayoutMoveScope);
  const clearGroupSelection = useEventCallback(() => {
    selectionModel.clear();
    clearPlantSelection();
    clearAreaSelection();
  });
  useLayoutEffect(() => {
    cropLayoutMoveScopeRef.current = cropLayoutMoveScope;
    cancelLayoutMoveGesture(false);
    queueMicrotask(clearGroupSelection);
  }, [cropLayoutMoveScope, cancelLayoutMoveGesture, clearGroupSelection]);
  // Ctrl/⌘+Z for checked saved changes of this Graphic session (#1780).
  const committedUndo = useCommittedGraphicUndo(canRevertHistory, canEditPhysicalAreas);
  const { describeBeds, reportBeds } = useBedLengthFeedback(canRevertHistory);
  // Every checked write that returns a batch was acknowledged by the server, also those finished by a dialog.
  const [acknowledgedWrites, setAcknowledgedWrites] = useState(0);
  const recordCommittedWrite: typeof committedUndo.record = (...args) => {
    setAcknowledgedWrites(count => count + 1);
    committedUndo.record(...args);
  };
  const resetCommittedHistory = committedUndo.reset;
  useEffect(() => { queueMicrotask(resetCommittedHistory); }, [historyLocationId, activeSeasonId, resetCommittedHistory]);
  // Several stems of the open position-editor draft, moved together by the arrow keys (#1779).
  const [draftStemSelection, setDraftStemSelection] = useState<{ requestId: string; keys: string[] } | null>(null);
  // The selection box (#1779): a mouse drag from free canvas space (#2115), or one box from the touch tool.
  const [boxToolLocation, setBoxToolLocation] = useState<number | null>(null);
  // The hand tool (#2345): a primary mouse or pen drag pans the view instead of selecting.
  const [handTool, setHandTool] = useState(false);
  const consumedBox = useRef(false);
  const cancelMouseBox = useRef<(() => void) | null>(null);
  /** A mouse press that may still become a selection box, so a parcel under it does not drag (#2353). */
  const mouseBoxPress = useRef(false);
  const areaNameTargetsRef = useRef<readonly AreaNameTarget[]>([]);
  const fieldDragOptionsRef = useRef<Map<number, AreaMoveDragOptions>>(new Map());
  const areaNameDragRef = useRef<{ cancel: (() => void) | null; active: boolean; consumed: boolean }>({
    cancel: null, active: false, consumed: false,
  });
  const [selectionBox, setSelectionBox] = useState<{
    locationId: number; start: Point; current: Point; additive: boolean;
    /** In Edit graphic the box feeds the move selection, otherwise the plant or area multi-selection. */
    target: 'move' | 'select';
  } | null>(null);
  const nameTargetsDisabled = Boolean(
    individualPlants.editor.placing || areaDraft || draftDraw || boxToolLocation !== null
    || cropLayout.edit?.drawing || handTool,
  );
  const resolveAreaNameHit = useEventCallback((event: KonvaEventObject<MouseEvent | TouchEvent>): AreaNameTarget | null => {
    if (!areaInteractionEnabled || nameTargetsDisabled || isSelectionHandle(event.target)) return null;
    const point = stagePointerFromEvent(event);
    if (!point) return null;
    const touch = 'touches' in event.evt;
    const rawKey = graphicalObjectAt(event);
    // Individual plant stems are small interactive controls drawn on top of bed text (#2742).
    if (rawKey?.startsWith('plant:')) return null;
    const allowExpandedInside = editingAreas && !rawKey?.startsWith('bed:')
      && !(event.target as Konva.Node).getAttr?.('data-crop-layout-plan');
    return hitAreaNameTarget(point, areaNameTargetsRef.current, { touch, allowExpandedInside });
  });
  const objects = useGraphicalObjectInteraction(areaInteractionEnabled, activeLocationId, editingAreas,
    (key, additive, previewed, touch) => {
      if (key.startsWith('plant:')) {
        if ((additive || (touch && currentAreaSelection.mode)) && currentAreaSelection.keys.length) return true;
        if (!browseIndividualPlants) return false;
        if (!(additive || (touch && (currentPlantSelection.mode || layoutMoveSelection)))) {
          clearPlantSelection();
          return false;
        }
        clearAreaSelection();
        togglePlantSelection(key, previewed);
        return true;
      }
      if ((additive || touch) && layoutMoveSelection) return true;
      if ((additive || (touch && currentPlantSelection.mode)) && currentPlantSelection.keys.length) return true;
      if (!selectAreas || !(additive || (touch && currentAreaSelection.mode))) {
        clearPlantSelection();
        clearAreaSelection();
        return false;
      }
      clearPlantSelection();
      toggleAreaSelection(key, previewed);
      return true;
    },
    event => resolveAreaNameHit(event)?.key ?? null);
  const cancelObjectPress = objects.cancelPress;
  // One rule for the inspector (#2336): exactly one selected object shows what a click on it shows,
  // whether it was clicked, boxed, added with a modifier, by keyboard or by touch, and two or more
  // show the group summary. It is derived from the selections themselves, never stored.
  const selectionInspector = resolveGraphicalSelectionInspector([
    ...moveSelectionObjects(activeMoveSelection),
    ...currentPlantSelection.keys.map(key => ({ key })),
    ...currentAreaSelection.keys.map(key => ({ key })),
  ], objects.selection ? { key: objects.selection, cropLayoutIds: objects.selectedCropLayoutIds } : null);
  const groupSelected = selectionInspector.kind === 'group';
  const inspectedObject = selectionInspector.kind === 'single' && objectInteractionEnabled ? selectionInspector.object : null;
  const inspectedKey = inspectedObject?.key ?? null;
  const inspectedCropLayoutIds = inspectedObject?.cropLayoutIds;
  // In Edit areas one held bed or parcel opens its measurements and actions, as a click does.
  const heldAreaKey = canEditPhysicalAreas && selectionInspector.kind === 'single'
    && !selectionInspector.object.cropLayoutIds?.length && !selectionInspector.object.key.startsWith('plant:')
    ? selectionInspector.object.key : null;
  const dimensionTargetKey = dimensionEdit ? graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id) : null;
  /** Shows exactly one object in the inspector, replacing any held selection. */
  const selectObject = useEventCallback((key: string, cropLayoutIds?: readonly number[]) => {
    if (!movePending.current && !layoutMoveGesture.current) {
      selectionModel.clear();
      setMoveError(null);
    }
    clearPlantSelection();
    clearAreaSelection();
    objects.select(key, cropLayoutIds);
  });
  /** Closing the single inspector ends the whole selection behind it, however it was made. */
  const dismissInspection = useEventCallback(() => {
    if (cancelLayoutMoveGesture()) return;
    objects.close();
    if (!movePending.current) {
      selectionModel.clear();
      setMoveError(null);
    }
    clearPlantSelection();
    clearAreaSelection();
  });
  const inspection = { ...objects, selection: inspectedKey, selectedCropLayoutIds: inspectedCropLayoutIds, select: selectObject };
  const selectedBedId = inspectedKey?.startsWith('bed:') ? Number(inspectedKey.slice(4)) : null;
  const selectedFieldId = inspectedKey?.startsWith('field:') ? Number(inspectedKey.slice(6)) : null;
  const selectedPlantKey = inspectedKey?.startsWith('plant:') ? inspectedKey : null;
  const showTasks = includesTasks(displayMode);
  const loadLocationPlans = showCrops || showTasks;
  const selectedPlans = useAreaPlantingPlans('bed', loadLocationPlans ? null : selectedBedId, activeSeasonId);
  const bedTasks = useBedTasks('location', showTasks || selectedPlantKey || inspectedCropLayoutIds?.length
    || (showCrops && selectedBedId !== null) ? activeLocationId : null,
    activeSeasonId, { sharedPlans: locationPlans });
  // Keep out-of-period task markers mounted while the same scope refreshes.
  const taskPlans = showTasks ? bedTasks.taskTargetPlans : undefined;
  const plansByParent = useMemo(() => projectIndividualPlants(
    individualPlants.plans, plantCropReference, individualSeason, focusedPlanId, taskPlans,
  ), [individualPlants.plans, plantCropReference, individualSeason, focusedPlanId, taskPlans]);
  const selectedBedTasks = useBedTasks('bed', loadLocationPlans ? null : selectedBedId, activeSeasonId, { sharedPlans: selectedPlans });
  const previewTasks = loadLocationPlans ? bedTasks : selectedBedTasks;
  const planRequest = loadLocationPlans ? locationPlans : selectedPlans;
  const plansByBed = useMemo(() => indexBedCultivations(planRequest.plans), [planRequest.plans]);
  const selectedBedPlantings = useMemo(() => selectedBedId === null ? undefined
    : plantingLabels(plansByBed.get(selectedBedId) ?? [], t), [plansByBed, selectedBedId, t]);
  const cropsByBed = useMemo((): ReadonlyMap<number, readonly BedCultivationEntry[]> => {
    if (!cropReference || !individualSeason) return new Map();
    return new Map(Array.from(plansByBed, ([id, plans]) => [id, projectBedCultivation(plans, cropReference, individualSeason)]));
  }, [cropReference, individualSeason, plansByBed]);
  const layoutSourcePlans = locationPlans.previousRows ?? locationPlans.plans;
  const arrangements = useMemo(() => automaticBedLayouts(layoutSourcePlans, beds), [layoutSourcePlans, beds]);
  const bedCapacityNotices = useBedCapacityNotices({
    plans: layoutSourcePlans, beds, shown: cropsByBed, reference: cropReference, season: individualSeason, enabled: showCrops,
  });
  const bedCapacityWarnings = useMemo(() => new Map([...bedCapacityNotices].flatMap(([id, notice]) =>
    notice.kind === 'overAllocated' ? [[id, notice.text] as const] : [])), [bedCapacityNotices]);
  const editedLayoutPlan = cropLayout.edit?.plan;
  const cropLayoutsByParent = useMemo(() => {
    const result = new Map<string, CropLayoutEntry[]>();
    if (!cropReference || !individualSeason) return result;
    const parentKey = (plan: PlantingPlan) => {
      const parent = cropLayoutParent(plan);
      return parent && graphicalObjectKey(parent.kind, parent.id);
    };
    const placed = layoutSourcePlans.flatMap(plan => {
      if (plan.id == null) return [];
      const proposal = arrangements.get(plan.id);
      const layout = plan.layout ?? (proposal && 'layout' in proposal ? proposal.layout : null);
      return layout ? [{ ...plan, id: plan.id, layout }] : [];
    });
    const byId = new Map(placed.map(plan => [plan.id, plan]));
    for (const [key, cultivations] of indexCultivations(placed, parentKey)) {
      result.set(key, projectBedCultivation(cultivations, cropReference, individualSeason)
        .flatMap(entry => {
          const plan = byId.get(entry.plan.id);
          return plan ? [{
            plan, phase: entry.phase, recordedHarvest: entry.recordedHarvest, proposed: arrangements.has(plan.id),
          }] : [];
        }));
    }
    if (editedLayoutPlan) {
      const key = parentKey(editedLayoutPlan);
      const current = key ? result.get(key) ?? [] : [];
      if (key && !current.some(entry => entry.plan.id === editedLayoutPlan.id)) {
        // A saved plan keeps its phase while the plans reload: text and colour must not blink (#3356).
        const [shown] = hasPersistedPlanId(editedLayoutPlan)
          ? projectBedCultivation([cultivationPlan(editedLayoutPlan)], cropReference, individualSeason) : [];
        result.set(key, [...current, {
          plan: editedLayoutPlan, phase: shown?.phase ?? null, recordedHarvest: shown?.recordedHarvest,
        }]);
      }
    }
    if (taskPlans) {
      for (const plan of placed) {
        const key = parentKey(plan);
        if (!key || !taskPlans.get(plan.id)?.some(isOpenTask)) continue;
        const current = result.get(key) ?? [];
        if (!current.some(entry => entry.plan.id === plan.id)) {
          result.set(key, [...current, { plan, phase: null, taskOnly: true, proposed: arrangements.has(plan.id) }]);
        }
      }
    }
    return result;
  }, [arrangements, cropReference, editedLayoutPlan, individualSeason, layoutSourcePlans, taskPlans]);
  const cropLayoutsByBed = useMemo(() => {
    const result = new Map<number, CropLayoutEntry[]>();
    for (const bed of beds) {
      const entries = cropLayoutsByParent.get(graphicalObjectKey('bed', bed.id!));
      if (entries) result.set(bed.id!, entries);
    }
    return result;
  }, [beds, cropLayoutsByParent]);
  const selectedCropLayoutId = inspectedCropLayoutIds?.length === 1 ? inspectedCropLayoutIds[0] : undefined;
  const selectedCropLayout = inspectedKey && selectedCropLayoutId !== undefined
    ? cropLayoutsByParent.get(inspectedKey)?.find(entry => entry.plan.id === selectedCropLayoutId) : undefined;
  const canEditPlacedCropLayout = (entry: CropLayoutEntry) => canEditIndividualPlants
    && canModifyCropLayout(entry.plan, activeSeasonId) && !activeDraft && !editingAreas && !cropLayout.saving
    && (!explicitCropEdit || explicitCropEdit.plan.id === entry.plan.id);
  /** A selected layout is changed directly (#2349); an automatic arrangement too, its first change saves it (#2671). */
  const editsCropLayoutDirectly = (entry: CropLayoutEntry) => Boolean(entry.plan.updated_at)
    && canEditIndividualPlants && canModifyCropLayout(entry.plan, activeSeasonId) && !activeDraft && !editingAreas
    && !explicitCropEdit;
  const openTasksByBed = useMemo(() => new Map(Array.from(bedTasks.tasksByBed,
    ([id, tasks]) => [id, orderBedTasks(tasks.filter(isOpenTask))])), [bedTasks.tasksByBed]);
  const { today, upcomingEnd } = useBedTaskDateBounds();
  const taskSummaries = useMemo(() => new Map(Array.from(bedTasks.tasksByBed,
    ([id, tasks]) => [id, summarizeBedTasks(tasks, { today, upcomingEnd })])), [bedTasks.tasksByBed, today, upcomingEnd]);
  const plantTaskSummaries = useMemo(() => new Map(Array.from(bedTasks.taskTargetPlans,
    ([id, tasks]) => [id, summarizeBedTasks(tasks, { today, upcomingEnd })])), [bedTasks.taskTargetPlans, today, upcomingEnd]);
  const placeableBedPlans = canEditIndividualPlants && !cropDraftActive && !editingAreas && selectedBedId !== null
    ? new Set(planRequest.plans.flatMap(plan => plan.bed === selectedBedId && canPlaceCropLayout(plan, activeSeasonId)
      ? [plan.id] : [])) : undefined;
  const cropPreview = cropReference && selectedBedId !== null ? {
    reference: cropReference,
    entries: (cropsByBed.get(selectedBedId) ?? []).filter(entry => !inspectedCropLayoutIds?.length
      || inspectedCropLayoutIds.includes(entry.plan.id)),
    loading: planRequest.loading,
    failed: planRequest.failed,
    refresh: planRequest.refresh,
    arrangements,
    placePlans: placeableBedPlans,
    onPlacePlan: (id: number) => openExistingCropLayout(id),
    positionedPlans: new Set(cropLayoutsByBed.get(selectedBedId)?.map(({ plan }) => plan.id)),
    outsidePeriodLayouts: cropLayoutsByBed.get(selectedBedId)?.filter(entry => entry.taskOnly
      && (!inspectedCropLayoutIds?.length || inspectedCropLayoutIds.includes(entry.plan.id)))
      .map(({ plan }) => cultivationPlan(plan)),
    onSelectLayout: (id: number) => selectObject(graphicalObjectKey('bed', selectedBedId), [id]),
    labels: selectedBedPlantings,
    capacity: bedCapacityNotices.get(selectedBedId),
  } : undefined;
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  // The box tool is the touch route to a selection box; mice drag one directly (#2115).
  const touchInput = useMediaQuery('(any-pointer: coarse)');
  const finePointer = useMediaQuery('(pointer: fine)');
  // The hand tool pans with a mouse or pen; touch already pans with one finger (#2345).
  const mouseInput = useMediaQuery('(any-pointer: fine)');
  const hoverPointer = useMediaQuery('(any-hover: hover)');
  const touchOnly = useTouchOnly();
  const device = touchOnly ? 'touch' : objects.device ?? (coarsePointer ? 'touch' : finePointer ? 'desktop' : null);
  const {
    showContextMenuHint, showTouchContextMenuHint, closeContextMenuHint, closeTouchContextMenuHint,
    markContextMenuHintUsed, markTouchContextMenuHintUsed,
  } = useContextMenuHint({
    context: 'graphic',
    enabled: objectInteractionEnabled,
    isDesktop: device === 'desktop',
    isTouch: device === 'touch',
  });
  // Shown once, before the context-menu hint, so the two never stack (#1582).
  const plantPlacementHint = useFirstUseHint('graphic-plant-placement', Boolean(activeDraft));
  const optionalPlanningHint = useFirstUseHint('graphic-optional-planning', objectInteractionEnabled && !cropDraftActive);
  const menuGesture = objects.menu?.gesture;
  useEffect(() => {
    if (menuGesture === 'touch') markTouchContextMenuHintUsed();
    if (menuGesture === 'desktop') markContextMenuHintUsed();
  }, [menuGesture, markContextMenuHintUsed, markTouchContextMenuHintUsed]);
  const activeCanvasRef = useRef<HTMLDivElement>(null);
  const graphicWorkspaceRef = useRef<HTMLDivElement>(null);
  const acceptsGraphicKeys = useEventCallback((target: Element | null) => Boolean(target
    && (graphicWorkspaceRef.current?.contains(target) || historyToolbarTarget?.contains(target))
    && !isTypingInEditableElement(target) && !isAnyContextMenuOpen()
    && !target.closest('table, [role="grid"], [role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"]')));
  /** Closing a form returns focus to the area it started from. */
  const focusAreaTarget = (key: string) => {
    window.setTimeout(() => activeCanvasRef.current
      ?.querySelector<HTMLElement>(`[data-graphical-object-target="${key}"]`)?.focus({ preventScroll: true }));
  };
  const annotationOverlays = useGraphicalAnnotationOverlays(activeCanvasRef, activeLocationId, layoutReady && !loading && !layoutFailed);
  const stageRefs = useRef<Record<number, Konva.Stage | null>>({});
  const canvasToolsRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const panSessionRef = useRef<Record<number, PanSession | null>>({});
  const pinchStateRef = useRef<
    Record<number, { distance: number; center: Point } | null>
  >({});
  const activePinches = useRef(new Set<number>());
  // Middle-button drag and Space + drag pan the mouse/trackpad view, also over objects (#2115).
  const explicitPanSession = useRef<PanSession | null>(null);
  const explicitPan = useGraphicalExplicitPan({
    acceptsSpace: target => acceptsGraphicKeys(target),
    canStart: locationId => !activePinches.current.has(locationId),
    handTool: () => handTool,
    onStart: (locationId, pointer) => {
      cancelMouseBox.current?.();
      cancelDraftDrawMouse.current?.();
      draftTouchTap.current = null;
      savedStemPress.current = null;
      objects.cancelPress();
      endPanSession(locationId);
      const overview = fitCanvas(getContentBoundsForLocation(locationId));
      explicitPanSession.current = startPanSession(readViewport(viewportByLocation[locationId], overview), pointer);
    },
    onMove: (locationId, pointer) => {
      const session = explicitPanSession.current;
      if (session) updateViewport(locationId, current => panViewport(session, pointer, current.scale));
    },
    onEnd: () => { explicitPanSession.current = null; },
  });
  useEffect(() => { explicitPan.sync(stageRefs.current); });
  const {
    stageWidth,
    stageHeight: measuredStageHeight,
    stageMeasured,
    fullscreenLocationId,
    containerRef,
    locationCanvasRefs,
    toggleFullscreen,
  } = useGraphicalStageSize(activeLocationId, !loading && layoutReady && !layoutFailed);
  const focusGraphicWorkspace = useEventCallback(() => {
    const canvas = activeLocationId === null ? null : locationCanvasRefs.current[activeLocationId];
    (document.fullscreenElement && canvas ? canvas : graphicWorkspaceRef.current)?.focus({ preventScroll: true });
  });
  // The first-use note sits above the drawing area (#1778): the canvas is that much shorter,
  // for layout and fit alike, until the note is closed.
  const [optionalHintHeight, optionalHintRef, syncOptionalHintHeight] = useGraphicControlHeight();
  const [individualSheetHeight, individualSheetRef, syncIndividualSheetHeight] = useGraphicControlHeight();
  const compactPlanting = useMediaQuery(theme.breakpoints.down('md'));
  // The contextual sidebar (#1993) docks to the right on wide layouts and is a bottom sheet below.
  const wideSidebar = !compactPlanting;
  const shortViewport = useMediaQuery('(max-height: 480px)');
  const stickyCropLayoutSummary = wideSidebar && !shortViewport;
  const [sidebarExpanded, setSidebarExpandedState] = useState(readSidebarExpanded);
  const setSidebarExpanded = useCallback((expanded: boolean) => {
    setSidebarExpandedState(expanded);
    writeStoredViewState(SIDEBAR_STORAGE_KEY, expanded ? 'expanded' : 'collapsed');
  }, []);
  const [sheetExpanded, setSheetExpanded] = useState(false);
  const [inspectorTarget, setInspectorTarget] = useState<HTMLDivElement | null>(null);
  const [sidebarHeaderTarget, setSidebarHeaderTarget] = useState<HTMLDivElement | null>(null);
  const [sidebarSheetHeight, sidebarSheetRef, syncSidebarSheetHeight] = useGraphicControlHeight();
  const stageHeight = Math.max(1, measuredStageHeight - optionalHintHeight
    - (compactPlanting ? individualSheetHeight + sidebarSheetHeight : 0));
  useEffect(() => {
    onFullscreenChange?.(fullscreenLocationId !== null);
  }, [fullscreenLocationId, onFullscreenChange]);
  useEffect(() => {
    onCropDraftChange?.(cropDraftActive);
  }, [cropDraftActive, onCropDraftChange]);
  useEffect(() => () => onCropDraftChange?.(false), [onCropDraftChange]);
  useEffect(() => {
    onTemporaryPlantingDetailsChange?.(temporaryPlantingDetails);
  }, [onTemporaryPlantingDetailsChange, temporaryPlantingDetails]);
  useEffect(() => () => onTemporaryPlantingDetailsChange?.(false), [onTemporaryPlantingDetailsChange]);
  const resetTransientInteractionState = useEventCallback((): void => {
    setAreaPositionDraft(null);
    moveDrag.current = null;
    moveKeys.current = null;
    stemMoveKeys.current = null;
    savedStemPress.current = null;
    setGraphicEditPlant(null);
    setStemKeyPreview(null);
    setDraggedStem(null);
    layoutMoveKeys.current.clear();
    cropLayout.cancelGesture();
    cancelLayoutMoveGesture();
    areaDrag.cancel();
    setMoveOverlapping(false);
    setActiveGuides([]);
    setGeometryPreview(null);
    setPlantDistanceGuide(null);
    plantDragReapply.current = null;
    plantPlacementSnap.current = null;
    Object.keys(panSessionRef.current).forEach((key) => {
      panSessionRef.current[Number(key)] = null;
    });
    Object.keys(pinchStateRef.current).forEach((key) => {
      pinchStateRef.current[Number(key)] = null;
    });
    activePinches.current.clear();
  });

  const stopKonvaDragging = (): void => {
    Object.values(stageRefs.current).forEach((stage) => {
      stage?.stopDrag?.();
      stage?.find?.(".graphical-editable").forEach((node: Konva.Node) => {
        node.stopDrag?.();
      });
      stage?.batchDraw?.();
    });
  };

  const locationLayoutSeq = useRef(0);
  const applyLocationLayouts = useCallback((locationId: number, data: LocationLayoutsResponse) => {
    if (data.move_revision) layoutMoveRevisions.current.set(locationId, data.move_revision);
    setLayoutsByBed(previous => ({
      ...Object.fromEntries(Object.entries(previous).filter(([, layout]) => layout.location !== locationId)),
      ...Object.fromEntries(data.bed_layouts.map(layout => [layout.bed, layout])),
    }));
    setLayoutsByField(previous => ({
      ...Object.fromEntries(Object.entries(previous).filter(([, layout]) => layout.location !== locationId)),
      ...Object.fromEntries(data.field_layouts.map(layout => [layout.field, layout])),
    }));
    setBoundaryOriginByLocation(previous => ({ ...previous, [locationId]: data.location_boundary ?? null }));
  }, []);

  const refreshLocationAfterMove = async (locationId: number) => {
    const refresh = hierarchy.fetchData({ showLoading: false });
    const seq = ++locationLayoutSeq.current;
    try {
      const { data } = await layoutAPI.listByLocation(locationId);
      // Apply positions with the areas they belong to: an area restored by Undo must not
      // appear before its saved position, nor the others repack before it is back (#2128).
      await refresh;
      if (activeLocationRef.current === locationId && locationLayoutSeq.current === seq) {
        applyLocationLayouts(locationId, data);
      }
      return data;
    } catch { return null; }
    finally { await refresh; }
  };

  const refreshAreas = () => {
    void hierarchy.fetchData({ showLoading: false });
    setLayoutAttempt(attempt => attempt + 1);
  };

  useEffect(() => {
    let active = true;
    const loadLayouts = async (): Promise<void> => {
      if (activeLocationId === null) return;

      try {
        await waitForLocationLayoutSaves(activeLocationId);
        if (!active) return;
        const seq = ++locationLayoutSeq.current;
        const { data } = await layoutAPI.listByLocation(activeLocationId);
        if (!active) return;

        if (locationLayoutSeq.current === seq) applyLocationLayouts(activeLocationId, data);
        setLayoutLoad({ locationId: activeLocationId, attempt: layoutAttempt, error: false });
      } catch (layoutError) {
        if (!active) return;
        setLayoutLoad({ locationId: activeLocationId, attempt: layoutAttempt, error: true });
        console.error("Failed to load bed layouts", layoutError);
      }
    };

    void loadLayouts();
    return () => {
      active = false;
    };
  }, [activeLocationId, layoutAttempt, applyLocationLayouts]);

  useEffect(() => {
    queueMicrotask(() => {
      resetTransientInteractionState();
      stopKonvaDragging();
    });
  }, [activeLocationId, editableLocationId, interactionMode, resetTransientInteractionState]);

  const isLocationEditMode = (locationId: number): boolean =>
    globalEditMode || editableLocationId === locationId;

  const handleLocationEditToggle = (locationId: number): void => {
    setInteractionMode("view");
    setEditableLocationId((currentLocationId) =>
      currentLocationId === locationId ? null : locationId,
    );
  };

  useKeyboardShortcuts(
    [
      {
        id: "graphical-fields.toggle-edit-mode",
        title: t("fields:graphical.editMode"),
        keys: { alt: true, key: "e" },
        contexts: [],
        when: () => canEditAreas && !cropDraftActive && !areaRemoval,
        action: () => {
          if (showModeToggle || controlledInteractionMode !== undefined) {
            setInteractionMode(interactionMode === "edit" ? "view" : "edit");
            return;
          }
          const targetLocationId = activeLocationId;
          if (targetLocationId !== null) {
            handleLocationEditToggle(targetLocationId);
          }
        },
      },
    ],
    true,
    { currentContexts: [] },
  );

  // While an area is created or resized, unsaved siblings and boundary keep their place (#1635, #2486).
  const { width: parcelPackingWidth, height: parcelPackingHeight } = readParcelPackingSize();
  const pinFieldLocationId = areaDraft?.kind === 'field' ? areaDraft.locationId
    : dimensionPreview?.kind === 'field' ? dimensionPreview.locationId : null;
  const pinFieldLocation = pinFieldLocationId === null ? undefined
    : locations.find(location => location.id === pinFieldLocationId);
  const preDraftLocationLayout = useMemo(() => (pinFieldLocation ? getSchematicLocationLayout(
    pinFieldLocation, fields.filter(field => field.location === pinFieldLocation.id && field.id !== undefined),
    layoutsByField, boundaryOriginByLocation[pinFieldLocation.id!] ?? null,
    rotationByLocation[pinFieldLocation.id!] ?? DEFAULT_GRAPHICAL_ROTATION, parcelPackingWidth, parcelPackingHeight,
    beds, layoutsByBed,
  ) : null), [
    pinFieldLocation, fields, layoutsByField, boundaryOriginByLocation, rotationByLocation, parcelPackingWidth, parcelPackingHeight, beds, layoutsByBed,
  ]);
  const pinnedFieldPositions = useMemo(
    () => (preDraftLocationLayout ? unsavedFieldPositions(preDraftLocationLayout, layoutsByField) : {}),
    [preDraftLocationLayout, layoutsByField],
  );
  const pinnedBoundaryOrigin = preDraftLocationLayout?.unsavedBoundaryOrigin ?? null;
  const pinBedParcelId = areaDraft?.kind === 'bed' ? areaDraft.parentId
    : dimensionPreview?.kind === 'bed' ? beds.find(bed => bed.id === dimensionPreview.id)?.field ?? null : null;
  const pinBedParcel = pinBedParcelId === null ? undefined : fields.find(field => field.id === pinBedParcelId);
  const preDraftBedLayout = useMemo(() => {
    if (!pinBedParcel) return null;
    const rotation = rotationByLocation[pinBedParcel.location] ?? DEFAULT_GRAPHICAL_ROTATION;
    return getGraphicalBedLayout(pinBedParcel, beds.filter(bed => bed.field === pinBedParcel.id), layoutsByBed, rotation);
  }, [pinBedParcel, beds, layoutsByBed, rotationByLocation]);
  const pinnedBedPositions = useMemo(() => {
    if (!pinBedParcel || !preDraftBedLayout) return {};
    const rotation = rotationByLocation[pinBedParcel.location] ?? DEFAULT_GRAPHICAL_ROTATION;
    return unsavedBedPositions(preDraftBedLayout, rotation, pinBedParcel.location, layoutsByBed);
  }, [pinBedParcel, preDraftBedLayout, layoutsByBed, rotationByLocation]);
  // Automatic in-bounds, non-overlapping placement inside a measured parent (#2486).
  const draftAutoPlacement = useMemo((): { position: Point | null | undefined; noFit: boolean } => {
    if (!areaDraft || !areaDraft.lengthM || !areaDraft.widthM || areaDraft.lengthM <= 0 || areaDraft.widthM <= 0) {
      return { position: undefined, noFit: false };
    }
    const positive = (value: number | null | undefined): value is number =>
      typeof value === 'number' && Number.isFinite(value) && value > 0;
    if (areaDraft.kind === 'field') {
      if (!pinFieldLocation || !preDraftLocationLayout
        || !positive(pinFieldLocation.width_m) || !positive(pinFieldLocation.length_m)) {
        return { position: undefined, noFit: false };
      }
      const exceeds = areaDraft.lengthM > pinFieldLocation.length_m + 1e-7
        || areaDraft.widthM > pinFieldLocation.width_m + 1e-7;
      if (areaDraft.position) return { position: undefined, noFit: exceeds };
      if (exceeds) return { position: null, noFit: true };
      const boundaryOrigin = boundaryOriginByLocation[pinFieldLocation.id!]
        ?? preDraftLocationLayout.unsavedBoundaryOrigin ?? preDraftLocationLayout.sceneOrigin;
      const rotation = preDraftLocationLayout.rotation;
      const inverseRot = ((360 - rotation) % 360) as GraphicalRotation;
      const bounds = { width: preDraftLocationLayout.contentWidth, height: preDraftLocationLayout.contentHeight };
      const obstacles: MetricObstacle[] = preDraftLocationLayout.fieldViewModels.map(rect => {
        const stored = rotateRect(rect, bounds, inverseRot);
        return {
          rect: {
            x: (stored.x - boundaryOrigin.x) / FIELD_WORLD_PX_PER_METER,
            y: (stored.y - boundaryOrigin.y) / FIELD_WORLD_PX_PER_METER,
            width: stored.width / FIELD_WORLD_PX_PER_METER,
            height: stored.height / FIELD_WORLD_PX_PER_METER,
          },
          isSibling: true,
        };
      });
      for (const plan of layoutSourcePlans) {
        const parent = cropLayoutParent(plan);
        if (!parent || parent.kind !== 'location' || parent.id !== pinFieldLocation.id || !plan.layout) continue;
        for (const piece of plantLayoutPieces(plan.layout)) {
          obstacles.push({ rect: layoutRect(piece), isSibling: false });
        }
      }
      const spacingM = getLocationPathSpacing(pinFieldLocation).parcel_path_spacing_cm / 100;
      const found = findFreeMetricPlacement(
        { width: pinFieldLocation.width_m, height: pinFieldLocation.length_m },
        { width: areaDraft.widthM, height: areaDraft.lengthM },
        obstacles, spacingM, rotation,
      );
      if (!found) return { position: null, noFit: true };
      return {
        position: {
          x: boundaryOrigin.x + found.x * FIELD_WORLD_PX_PER_METER,
          y: boundaryOrigin.y + found.y * FIELD_WORLD_PX_PER_METER,
        },
        noFit: false,
      };
    }
    if (!pinBedParcel || !preDraftBedLayout || !preDraftBedLayout.storedPixelsPerMeter
      || !positive(pinBedParcel.width_m) || !positive(pinBedParcel.length_m)) {
      return { position: undefined, noFit: false };
    }
    const exceeds = areaDraft.lengthM > pinBedParcel.length_m + 1e-7
      || areaDraft.widthM > pinBedParcel.width_m + 1e-7;
    if (areaDraft.position) return { position: undefined, noFit: exceeds };
    if (exceeds) return { position: null, noFit: true };
    const rotation = rotationByLocation[pinBedParcel.location] ?? DEFAULT_GRAPHICAL_ROTATION;
    const inverseRot = ((360 - rotation) % 360) as GraphicalRotation;
    const obstacles: MetricObstacle[] = preDraftBedLayout.bedRects.map(bedRect => {
      const stored = rotateRect(bedRect, preDraftBedLayout.usableArea, inverseRot);
      return {
        rect: {
          x: stored.x / FIELD_WORLD_PX_PER_METER,
          y: stored.y / FIELD_WORLD_PX_PER_METER,
          width: stored.width / FIELD_WORLD_PX_PER_METER,
          height: stored.height / FIELD_WORLD_PX_PER_METER,
        },
        isSibling: true,
      };
    });
    for (const plan of layoutSourcePlans) {
      const parent = cropLayoutParent(plan);
      if (!parent || parent.kind !== 'field' || parent.id !== pinBedParcel.id || !plan.layout) continue;
      for (const piece of plantLayoutPieces(plan.layout)) {
        obstacles.push({ rect: layoutRect(piece), isSibling: false });
      }
    }
    const parentLocation = locations.find(location => location.id === pinBedParcel.location);
    const spacingM = getLocationPathSpacing(parentLocation ?? {}).bed_path_spacing_cm / 100;
    const found = findFreeMetricPlacement(
      { width: pinBedParcel.width_m, height: pinBedParcel.length_m },
      { width: areaDraft.widthM, height: areaDraft.lengthM },
      obstacles, spacingM, rotation,
    );
    if (!found) return { position: null, noFit: true };
    return {
      position: {
        x: found.x * preDraftBedLayout.storedPixelsPerMeter.x,
        y: found.y * preDraftBedLayout.storedPixelsPerMeter.y,
      },
      noFit: false,
    };
  }, [areaDraft, boundaryOriginByLocation, layoutSourcePlans, locations, pinBedParcel, pinFieldLocation,
    preDraftBedLayout, preDraftLocationLayout, rotationByLocation]);
  // A resize with the handles also previews where the area moved (#1636).
  const movedArea = useMemo(
    () => (dimensionPreview?.position ? { ...dimensionPreview, position: dimensionPreview.position } : null), [dimensionPreview],
  );
  const [layoutFields, layoutFieldPositions] = useMemo(() => withFieldDraft(
    withEditedDimensions(fields, 'field', dimensionPreview), {
      ...pinnedFieldPositions, ...layoutsByField,
      ...(movedArea?.kind === 'field' ? {
        [movedArea.id]: { field: movedArea.id, location: movedArea.locationId, ...movedArea.position },
      } : {}),
    }, areaDraft, areaDraft?.kind === 'field' ? draftAutoPlacement.position : undefined,
  ), [fields, dimensionPreview, movedArea, pinnedFieldPositions, layoutsByField, areaDraft, draftAutoPlacement.position]);
  // Beds follow the length of their parcel (#3364), always calculated from the saved state.
  const resizedParcel = dimensionPreview?.kind === 'field'
    ? fields.find(field => field.id === dimensionPreview.id) : undefined;
  const resizedParcelCrops = useMemo(() => (resizedParcel?.id === undefined ? null
    : directParcelCrops(resizedParcel.id, layoutSourcePlans)), [resizedParcel, layoutSourcePlans]);
  const resizedLengthM = resizedParcel ? dimensionPreview?.lengthM ?? null : null;
  const resizedWidthM = resizedParcel ? dimensionPreview?.widthM ?? null : null;
  const editedParcelBeds = useMemo(() => (resizedParcel && resizedParcelCrops && resizedLengthM && resizedWidthM
    ? previewParcelBeds(resizedParcel, { lengthM: resizedLengthM, widthM: resizedWidthM }, beds, layoutsByBed, resizedParcelCrops)
    : null), [resizedParcel, resizedParcelCrops, resizedLengthM, resizedWidthM, beds, layoutsByBed]);
  const followingBeds = dimensionCommit ? committedParcelBeds : editedParcelBeds;
  const [layoutBeds, layoutBedPositions] = useMemo(() => withBedDraft(
    withPreviewedLengths(withEditedDimensions(beds, 'bed', dimensionPreview), followingBeds), {
      ...pinnedBedPositions, ...layoutsByBed, ...followingBeds?.layouts,
      ...(movedArea?.kind === 'bed' ? { [movedArea.id]: {
        bed: movedArea.id, location: movedArea.locationId, ...movedArea.position,
        runs_across_parcel: Boolean(movedArea.runsAcross),
      } } : {}),
    }, areaDraft, areaDraft?.kind === 'bed' ? draftAutoPlacement.position : undefined,
  ), [beds, dimensionPreview, followingBeds, movedArea, pinnedBedPositions, layoutsByBed, areaDraft, draftAutoPlacement.position]);
  const layoutLocations = useMemo(
    () => withEditedDimensions(locations, 'location', dimensionPreview), [locations, dimensionPreview],
  );
  const layoutBoundaryOrigins = useMemo(() => (movedArea?.kind === 'location'
    ? { ...boundaryOriginByLocation, [movedArea.id]: movedArea.position }
    : areaDraft?.kind === 'field' && pinnedBoundaryOrigin
      ? { ...boundaryOriginByLocation, [areaDraft.locationId]: pinnedBoundaryOrigin }
      : boundaryOriginByLocation
  ), [boundaryOriginByLocation, movedArea, areaDraft, pinnedBoundaryOrigin]);

  const locationLayouts = useMemo(() => layoutLocations.flatMap(location => {
    if (!location.id) return [];
    return [getSchematicLocationLayout(
      location,
      layoutFields.filter(field => field.location === location.id && field.id !== undefined),
      layoutFieldPositions,
      layoutBoundaryOrigins[location.id] ?? null,
      rotationByLocation[location.id] ?? DEFAULT_GRAPHICAL_ROTATION,
      parcelPackingWidth,
      parcelPackingHeight,
      layoutBeds,
      layoutBedPositions,
    )];
  }), [layoutLocations, layoutFields, layoutFieldPositions, layoutBoundaryOrigins, rotationByLocation, parcelPackingWidth, parcelPackingHeight, layoutBeds, layoutBedPositions]);

  const bedsById = useMemo(() => new Map(beds.map(bed => [bed.id, bed])), [beds]);
  const activeLayout = locationLayouts.find(layout => layout.location.id === activeLocationId);
  const activeScene = useMemo(() => {
    if (!activeLayout) return null;
    const { location, defaultFieldRects, fieldViewModels, boundary, rotation } = activeLayout;
    const fieldRectsById = new Map(fieldViewModels.map(rect => [rect.id, rect]));
    const parcels = defaultFieldRects.flatMap<GraphicalParcel>(stored => {
      const { field } = stored;
      const rect = fieldRectsById.get(field.id!);
      if (!rect) return [];
      return [{ field, rect, layout: getGraphicalBedLayout(
        field, layoutBeds.filter(bed => bed.field === rect.id), layoutBedPositions, rotation,
      ) }];
    });
    const spacing = getLocationPathSpacing(location);
    const savedGeometry = analyzeGraphicalGeometry(location, boundary, parcels, spacing, rotation, null, true);
    const bedBounds = parcels.flatMap(parcel => parcel.layout.bedRects.map(bed => getBedWorldRect(parcel, bed)));
    const contentBounds = getContentBoundsFromRects([...(boundary ? [boundary] : []), ...fieldViewModels, ...bedBounds]);
    return { parcels, fieldRectsById, spacing, savedGeometry, contentBounds };
  }, [activeLayout, layoutBeds, layoutBedPositions]);
  useEffect(() => {
    if (!activeLayout || activeLocationId === null || !layoutReady || loading || layoutFailed
      || areaDraft || dimensionPreview || movedArea || moveSaving || moveSelection.moved) return;
    const revision = layoutMoveRevisions.current.get(activeLocationId);
    if (!revision) return;
    const shown = removalShownPositions('field', [], activeLayout, [], { fields: layoutsByField, beds: layoutsByBed });
    rememberGraphicParcels(activeLocationId, {
      season: activeSeasonId ?? null, revision,
      layout: shown ? { ...shown, scene_revision: revision } : undefined,
    });
  }, [activeLayout, activeLocationId, activeSeasonId, areaDraft, dimensionPreview, layoutReady, layoutsByBed,
    layoutsByField, loading, layoutFailed, movedArea, moveSaving, moveSelection.moved]);
  // Any measured area is drawn at metric scale, including a bed inside an unmeasured parcel (#2372).
  const hasMetricGeometry = Boolean(activeLayout?.boundary || activeScene?.parcels.some(({ layout }) =>
    layout.pixelsPerMeter || layout.bedRects.some(bed => bed.supportsMetricSpacing)));
  const zoomCeiling = hasMetricGeometry ? GRAPHICAL_MAX_SCALE : GRAPHICAL_APPROXIMATE_MAX_SCALE;
  const canvasSize = { width: stageWidth, height: stageHeight };
  const stagePadding = getFitViewportPadding(stageWidth, stageHeight);
  const fitPadding = { ...stagePadding, bottom: Math.max(stagePadding.bottom, SCALE_INDICATOR_CLEARANCE) };
  const fitCanvas = (bounds: ContentBounds) => fitBoundsToStage(bounds, canvasSize, fitPadding, zoomCeiling);
  const readViewport = (saved: ViewportState | undefined, overview: ViewportState) =>
    isValidViewport(saved) && saved.scale <= zoomCeiling ? saved : overview;
  const placementContext = useMemo(() => activeLayout && activeScene ? createGraphicPlacementContext(
    activeLayout.location, activeLayout.boundary,
    boundaryOriginByLocation[activeLayout.location.id!] ?? activeLayout.unsavedBoundaryOrigin,
    activeLayout.rotation, activeScene.parcels,
  ) : null, [activeLayout, activeScene, boundaryOriginByLocation]);
  const fallbackLayoutScene = useMemo(() => !placementContext && activeScene && activeLayout && activeLocationId !== null
    ? parcelLayoutScene(activeLocationId, activeLayout.sceneOrigin, activeLayout.storedContentSize,
      activeLayout.rotation, activeScene.parcels) : undefined, [activeLayout, activeLocationId, activeScene, placementContext]);
  const layoutScene = placementContext?.scene ?? fallbackLayoutScene;
  const { provideScene } = individualPlants;
  useEffect(() => provideScene(placementContext?.scene), [provideScene, placementContext]);
  const stemPlacementContext = (parent: PlacementParent) => placementContext ?? (activeScene && activeLayout
    ? createParentLocalPlacement(parent, activeScene.parcels, activeLayout.rotation, grid) : null);
  const selectedDraftStems = activeDraft && draftStemSelection?.requestId === activeDraft.requestId
    ? draftStemSelection.keys : [];
  /** Shift or Ctrl/⌘+click adds a draft stem to the stems moved together; a plain click selects one. */
  const selectDraftStem = (stem: { key: string; planId: number | null }, parent: PlacementParent, additive: boolean) => {
    if (objects.menu) return;
    objects.cancelPress();
    if (additive && activeDraft) {
      const selectedKey = individualPlants.editor.selectedKey;
      const base = selectedDraftStems.length ? selectedDraftStems : selectedKey ? [selectedKey] : [];
      const keys = base.includes(stem.key) ? base.filter(key => key !== stem.key) : [...base, stem.key];
      setDraftStemSelection({ requestId: activeDraft.requestId, keys });
      individualPlants.select(stem.planId, parent, keys[0] ?? null);
      return;
    }
    setDraftStemSelection(null);
    individualPlants.select(stem.planId, parent, stem.key);
  };
  useEffect(() => {
    if (!activeDraft || !selectedDraftStems.length) return;
    const clearSelection = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !acceptsGraphicKeys(document.activeElement) || stemMoveKeys.current) return;
      event.preventDefault();
      event.stopPropagation();
      setDraftStemSelection(null);
      individualPlants.select(activeDraft.planId ?? null, activeDraft.parent);
    };
    window.addEventListener('keydown', clearSelection, true);
    return () => window.removeEventListener('keydown', clearSelection, true);
  });
  // Ctrl/⌘+Z and Ctrl/⌘+Y or Ctrl/⌘+Shift+Z step through the position draft's placements,
  // moves and removals (#1780); the move and size drafts handle their own steps.
  useEffect(() => {
    if (!activeDraft || activeDraft.direct || (individualPlants.purePositionEdit && !individualPlants.canRedoStems)
      || moveSelection.selection || dimensionEdit || cropLayout.edit) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const shortcut = undoRedoShortcut(event);
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (!shortcut || event.defaultPrevented || isTypingInEditableElement(target)
        || target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      event.preventDefault();
      if (individualPlants.editor.saving) return;
      if (shortcut === 'undo') individualPlants.undoStems();
      else individualPlants.redoStems();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  const stemMoveContext = useMemo(() => placementContext ?? (activeDraft && activeScene && activeLayout
    ? createParentLocalPlacement(activeDraft.parent, activeScene.parcels, activeLayout.rotation, grid) : null),
  [activeDraft, activeLayout, activeScene, grid, placementContext]);
  const draftStemKeys = (key: string) => selectedDraftStems.includes(key) ? selectedDraftStems : [key];
  const translateDraftStems = (keys: readonly string[], delta: Point): StemMoveProposal | null => (
    activeDraft && activeLayout && stemMoveContext
      ? proposeStemMove(activeDraft.stems, keys, activeDraft.parent, stemMoveContext, delta, activeLayout.rotation, grid) : null
  );
  const finishCheckedPlantMove = useEventCallback((batchId: number | null, scope: string) => {
    if (batchId === null || scope !== selectionScope) return;
    recordCommittedWrite(batchId, true);
    locationPlans.invalidate();
    selectedPlans.refresh();
  });
  useEffect(() => {
    directWritten.current = batchId => {
      if (batchId === null) {
        locationPlans.invalidate();
        selectedPlans.refresh();
      } else finishCheckedPlantMove(batchId, selectionScope);
    };
  });
  const finishStemTranslation = useEventCallback((proposal: StemMoveProposal | null) => {
    if (!proposal) return;
    if ('error' in proposal) {
      individualPlants.update({ error: proposal.error });
      return;
    }
    const { changes, dx_m, dy_m } = proposal;
    if (activeDraft && individualPlants.purePositionEdit && placementContext) {
      const points = reparentPoints(changes, activeDraft.parent, placementContext);
      const plan = individualPlants.plans.find(item => item.id === activeDraft.planId);
      if (points && plan) {
        const move = individualPlants.moveSavedStems(plan, [...changes.keys()], { dx_m, dy_m }, points, placementContext.scene);
        if (move) void move.then(batchId => finishCheckedPlantMove(batchId, selectionScope));
        return;
      }
    }
    const pending = individualPlants.translate(changes, { dx_m, dy_m }, placementContext?.scene);
    if (!pending) {
      individualPlants.changeStems(changes);
      return;
    }
    void pending.then(batchId => finishCheckedPlantMove(batchId, selectionScope));
  });
  const planStemDrag = (key: string, point: Point) => {
    const stem = activeDraft?.stems.find(candidate => candidate.key === key);
    const start = stem && stemMoveContext?.projectToWorld(stem.graphic?.parent ?? activeDraft!.parent, stem);
    return start ? translateDraftStems(draftStemKeys(key), { x: point.x - start.x, y: point.y - start.y }) : null;
  };
  const finishStemDrag = useEventCallback((key: string, point: Point) => finishStemTranslation(planStemDrag(key, point)));
  const liveStemProposal = stemKeyPreview?.requestId === activeDraft?.requestId ? stemKeyPreview?.proposal
    : draggedStem && draggedStem.location === activeLocationId ? planStemDrag(draggedStem.key, draggedStem.point) : null;
  const liveStemPositions = liveStemProposal && 'changes' in liveStemProposal
    && [...liveStemProposal.changes.values()].every(point => !point.graphic) ? liveStemProposal.changes : null;

  const plantSnapPlans = useMemo(() => individualPlants.plans.flatMap(plan => {
    const parent = planPlacementParent(plan);
    const period = individualPlacementPeriod(plan.planting_date ?? '', undefined, plan);
    if (!parent || !period || plan.id === undefined) return [];
    const stems = plan.individual_positions ?? [];
    return [{ plan, parent, period, stems,
      neighbors: placementContext ? stems.flatMap(stem => {
        const point = placementContext.projectToWorld(parent, stem);
        return point ? [{ key: stem.id, point }] : [];
      }) : null }];
  }), [individualPlants.plans, placementContext]);
  const layoutsForSnap = useMemo(() => {
    const parents = new Map<string, PlantingPlan[]>();
    for (const plan of layoutSourcePlans) {
      const parent = cropLayoutParent(plan);
      if (!parent || !plan.layout || plan.id === undefined) continue;
      const key = graphicalObjectKey(parent.kind, parent.id);
      const entries = parents.get(key);
      if (entries) entries.push(plan);
      else parents.set(key, [plan]);
    }
    return parents;
  }, [layoutSourcePlans]);
  const cropSnapScene = (parent: PlacementParent, skip: ReadonlySet<number>, screenPixelsPerMetre: Point,
    period: PlantingPeriod | null, excludedStems?: ReadonlySet<string>) => {
    const context = placementContext ?? (activeScene && activeLayout
      ? createParentLocalPlacement(parent, activeScene.parcels, activeLayout.rotation, grid) : null);
    const geometry = context?.generationGeometry(parent);
    if (!geometry) return null;
    const key = graphicalObjectKey(parent.kind, parent.id);
    const shown = new Set((cropLayoutsByParent.get(key) ?? []).filter(entry => !entry.taskOnly).map(entry => entry.plan.id));
    const neighbors = (layoutsForSnap.get(key) ?? [])
      .flatMap(plan => {
        if (!plan.layout || plan.id === undefined || skip.has(plan.id)) return [];
        const peer = individualPlacementPeriod(plan.planting_date ?? '', undefined, plan);
        // Each layout of a plan drawn as several is a neighbour of its own (#2299).
        return period && peer && !intersectsPlantingPeriod(period, peer) ? [] : plantLayoutPieces(plan.layout).map(layout => (
          { id: plan.id!, layout, spacing: plan.layout_spacing, reference: shown.has(plan.id!) }));
      });
    const stems = plantSnapPlans.flatMap(entry => {
      if (!matchesPlacementParent(entry.parent, parent) || period && !intersectsPlantingPeriod(period, entry.period)) return [];
      return entry.stems.flatMap(stem => excludedStems?.has(stem.id)
        ? [] : [{ key: stem.id, point: { x: stem.x_m, y: stem.y_m } }]);
    });
    // A selected bed already fixes the parent. Its siblings only matter when routing free stems.
    const excluded = parent.kind === 'bed' ? [] : geometry.excluded;
    return { ...geometry, excluded, neighbors, stems, screenPixelsPerMetre };
  };
  const setCropSnapPreview = (raw: LayoutRect, bypass: boolean, frame: ReturnType<typeof cropLayoutSnapFrame>,
    resolve: (held: readonly string[]) => ReturnType<typeof snapCropLayout>, apply: (rect: LayoutRect) => void,
  ) => {
    const preview = (skip: boolean) => {
      const { rect, guides } = skip ? { rect: raw, guides: [] } : resolve(cropSnapHeld.current);
      cropSnapHeld.current = guides.map(guide => guide.target);
      setCropSnapGuides(current => guides.length ? frame.projectGuides(guides) : current.length ? [] : current);
      apply(rect);
      return rect;
    };
    cropSnapReplay.current = preview;
    return preview(bypass);
  };
  const physicalPreview = physicalSelection?.locationId === activeLocationId
    && (physicalSelection.dx || physicalSelection.dy) ? physicalSelection : null;
  const previewParcels = useMemo(() => activeScene && physicalPreview
    ? previewMovedParcels(activeScene.parcels, physicalPreview) : activeScene?.parcels, [activeScene, physicalPreview]);
  const geometry = useMemo(() => {
    if (!activeLayout || !activeScene || !previewParcels) return null;
    if (!geometryPreview && !physicalPreview) return activeScene.savedGeometry;
    const saved = { ...activeScene.savedGeometry };
    if (physicalPreview) {
      const groups = selectionGroups(physicalPreview);
      const movedFields = new Set(groups.filter(group => group.kind === 'field').flatMap(group => group.items.map(item => item.id)));
      const independentBedParents = groups.filter(group => group.kind === 'bed' && !movedFields.has(group.parentId));
      if (!independentBedParents.length) {
        return analyzeGraphicalGeometry(activeLayout.location, activeLayout.boundary, previewParcels, activeScene.spacing,
          activeLayout.rotation, null, true, { parcelReports: saved.parcelReports });
      }
      saved.parcelReports = new Map(saved.parcelReports);
      for (const group of independentBedParents) saved.parcelReports.delete(group.parentId);
    }
    return analyzeGraphicalGeometry(activeLayout.location, activeLayout.boundary, previewParcels, activeScene.spacing,
      activeLayout.rotation, geometryPreview, true, saved);
  }, [activeLayout, activeScene, geometryPreview, physicalPreview, previewParcels]);

  const areaObjects = useMemo(() => {
    if (!activeLayout || !previewParcels || !geometry || activeLocationId === null) return new Map<string, GraphicalAreaObject>();
    const { location, boundary } = activeLayout;
    const locationId = activeLocationId;
    const livePreview = geometryPreview?.locationId === locationId ? geometryPreview : null;
    const locationKey = graphicalObjectKey('location', locationId);
    const model = new Map<string, GraphicalAreaObject>([[locationKey, {
      key: locationKey, type: 'location', id: locationId, name: location.name,
      metrics: location, rect: boundary, coverage: geometry.locationReport.coverage,
    }]]);
    for (const parcel of previewParcels) {
      const { field, rect, layout } = parcel;
      // A parcel being created is no object yet: no preview, menu or target.
      if (rect.id === DRAFT_AREA_ID) continue;
      const fieldKey = graphicalObjectKey('field', rect.id);
      model.set(fieldKey, { key: fieldKey, id: rect.id, type: 'field', name: field.name,
        parent: location.name, metrics: field, rect: { ...rect, ...previewPosition(rect, livePreview, 'field') },
        coverage: geometry.parcelReports.get(rect.id)?.coverage });
      for (const bed of layout.bedRects) {
        const key = graphicalObjectKey('bed', bed.id);
        const entity = bedsById.get(bed.id);
        if (entity) model.set(key, { key, id: bed.id, type: 'bed', name: bed.name, parent: field.name,
          parentKey: fieldKey, metrics: entity, rect: getBedWorldRect(parcel, bed, livePreview) });
      }
    }
    return model;
  }, [activeLayout, previewParcels, activeLocationId, bedsById, geometry, geometryPreview]);

  /** Opens a placed layout in the active crop view, outside Edit areas. */
  const openCropLayout = useEventCallback((entry: CropLayoutEntry, locationId: number,
    { focusInputs = false, switchDirection = false } = {}) => {
    const parent = cropLayoutParent(entry.plan);
    if (!parent || !canEditPlacedCropLayout(entry)) return;
    const dimensions = areaObjects.get(graphicalObjectKey(parent.kind, parent.id))?.metrics;
    if (!dimensions?.width_m || !dimensions.length_m) return;
    objects.close();
    cropLayout.start(entry.plan, { widthM: Number(dimensions.width_m), lengthM: Number(dimensions.length_m) },
      locationId, focusInputs, false, undefined, parent.kind !== 'bed' ? layoutScene : undefined, entry.proposed);
    if (switchDirection) cropLayout.changeDirection(previous => previous === 'along_length' ? 'across_width' : 'along_length');
  });
  // Exactly one selected saved layout shows its handles and editable values (#2349). The edit
  // follows the selection and newer saved versions, but never drops a value that is being saved.
  const focusDirectCropLayout = useRef<number | null>(null);
  const directCropCandidate = selectedCropLayout && activeLocationId !== null && editsCropLayoutDirectly(selectedCropLayout)
    ? selectedCropLayout : null;
  const directCropParent = directCropCandidate && cropLayoutParent(directCropCandidate.plan);
  const directCropMetrics = directCropParent && areaObjects.get(graphicalObjectKey(directCropParent.kind, directCropParent.id))?.metrics;
  const directCropSize = directCropMetrics ? parcelMeters(directCropMetrics) : null;
  // A layout opened from its plan link is framed the same way while its inspector is open, so the
  // selected plan stays visible above the sheet whatever the sheet's height (#2671).
  const [linkedLayoutFit, setLinkedLayoutFit] = useState<{ planId: number; parent: PlacementParent; requestKey: string } | null>(null);
  const linkedLayoutFitActive = Boolean(linkedLayoutFit && directCropEdit?.plan.id === linkedLayoutFit.planId);
  const linkedLayoutFitSeen = useRef(false);
  useEffect(() => {
    if (linkedLayoutFitActive) linkedLayoutFitSeen.current = true;
    else if (linkedLayoutFit && linkedLayoutFitSeen.current) {
      linkedLayoutFitSeen.current = false;
      setLinkedLayoutFit(null);
    }
  }, [linkedLayoutFit, linkedLayoutFitActive]);
  /** The area menu's per-layout edit command selects the layout with its fields focused (#2349). */
  const selectCropLayoutForEditing = useEventCallback((key: string, planId: number) => {
    focusDirectCropLayout.current = planId;
    selectObject(key, [planId]);
  });
  const planChoice = (plan: CropLayoutEntry['plan']) => {
    const date = plan.planting_date ? formatCalendarDate(plan.planting_date) : null;
    return [formatCropDisplayName(plan), date, t('fields:graphical.cropLayout.planNumber', { id: plan.id })].filter(Boolean).join(' · ');
  };
  const cropLayoutAreaActions = (key: string): HierarchyRowAction[] => {
    const locationId = activeLocationId;
    if (locationId === null || cropDraftActive) return [];
    const entries = cropLayoutsByParent.get(key) ?? [];
    return entries.filter(canEditPlacedCropLayout).map(entry => ({
      id: `crop-layout-${entry.plan.id}`, group: 'details',
      label: t('fields:graphical.cropLayout.edit', { name: entries.length === 1 ? formatCropDisplayName(entry.plan) : planChoice(entry.plan) }),
      icon: <OpenWithIcon fontSize="small" />,
      onClick: () => editsCropLayoutDirectly(entry) ? selectCropLayoutForEditing(key, entry.plan.id)
        : openCropLayout(entry, locationId, { focusInputs: true }),
    }));
  };

  const plantObjects = useMemo(() => {
    const result = new Map<string, GraphicalIndividualPlant>();
    if (!activeLayout || !activeScene) return result;
    const add = (parent: PlacementParent, dimensions: PlacementDimensions, surface: PlacementRect, rotation: GraphicalRotation) => {
      const parentPlans = plansByParent.get(graphicalObjectKey(parent.kind, parent.id)) ?? [];
      for (const projection of parentPlans) {
        const name = bedCropDisplayName(projection.crop.plan, t);
        const phase = bedCropPhaseLabel(projection.crop, t);
        const shortName = bedCropDisplayName(projection.crop.plan, t, false);
        for (const plant of placeIndividualPlantObjects(projection, dimensions, surface, rotation, name, phase, shortName)) {
          result.set(plant.key, plant);
        }
      }
    };
    if (activeLayout.boundary && activeLayout.location.id !== undefined) add({ kind: 'location', id: activeLayout.location.id },
      activeLayout.location, activeLayout.boundary, activeLayout.rotation);
    for (const { field, rect, layout } of activeScene.parcels) {
      const { usableArea, bedRects } = layout;
      const footprint = areaObjects.get(graphicalObjectKey('field', rect.id))?.rect;
      if (layout.pixelsPerMeter && footprint) add({ kind: 'field', id: rect.id }, field,
        { ...usableArea, x: footprint.x + usableArea.x, y: footprint.y + usableArea.y }, activeLayout.rotation);
      for (const bed of bedRects) {
        const area = areaObjects.get(graphicalObjectKey('bed', bed.id));
        const entity = bedsById.get(bed.id);
        if (area?.rect && entity) add({ kind: 'bed', id: bed.id }, entity, area.rect, bed.placementRotation);
      }
    }
    return result;
  }, [activeLayout, activeScene, areaObjects, bedsById, plansByParent, t]);
  const objectModel = useMemo(() => new Map<string, GraphicalObject>([
    ...areaObjects, ...(browseIndividualPlants || editGraphicStems ? [...plantObjects]
      : [...plantObjects].filter(([, plant]) => activeDraft?.planId === plant.id)),
  ]), [areaObjects, browseIndividualPlants, editGraphicStems, plantObjects, activeDraft?.planId]);
  const graphicEditPlantKey = editGraphicStems && graphicEditPlant?.scope === selectionScope ? graphicEditPlant.key : null;
  const selectedPlants = currentPlantSelection.keys.flatMap(key => plantObjects.get(key) ?? []);
  const compatibleStemGroup = selectedPlants.length && selectedPlants.length === currentPlantSelection.keys.length
    && selectedPlants.every(plant => plant.id === selectedPlants[0].id) ? selectedPlants : [];
  const canMoveGraphicStem = (plant: GraphicalIndividualPlant) => !cropDraftActive && individualPlants.canEdit
    && (editGraphicStems || browseIndividualPlants)
    && (!currentPlantSelection.keys.includes(plant.key) || compatibleStemGroup.length > 0 || browseIndividualPlants)
    && Boolean(plant.plan.updated_at) && !individualPlants.movingPlans.has(plant.id)
    && !areaDraft && boxToolLocation !== activeLocationId && !moveSaving && !dimensionSaving
    && !individualPlants.editor.saving
    && !(dimensionEdit && dimensionEditChanged(dimensionEdit));
  /** In Planning a touch drag pans across plants unless it starts on the selected plant (#2126). */
  const pressDragsSavedStem = (plant: GraphicalIndividualPlant | undefined, touch: boolean) => Boolean(plant
    && canMoveGraphicStem(plant) && (editGraphicStems || !touch || selectedPlantKey === plant.key
      || selectedPlants.some(member => member.key === plant.key)));
  const layoutMoveTarget = (key: string): MoveTarget<'layout'> | null => {
    const area = areaObjects.get(key);
    const size = area && parcelMeters(area.metrics);
    if (!area?.rect || !size || activeLocationId === null || !activeLayout) return null;
    const bed = area.type === 'bed' ? activeScene?.parcels.flatMap(parcel => parcel.layout.bedRects)
      .find(item => item.id === area.id) : undefined;
    return {
      locationId: activeLocationId, kind: 'layout', parentId: area.id, parentType: area.type,
      bounds: size, viewSize: { width: area.rect.width, height: area.rect.height },
      rotation: bed?.placementRotation ?? activeLayout.rotation,
    };
  };
  const isLayoutMoveBlocked = () => !objectInteractionEnabled || cropDraftActive || movePending.current
    || committedUndo.isPending();
  const layoutMoveEntry = (key: string, planId: number, allowProposal = false) => {
    const entry = cropLayoutsByParent.get(key)?.find(item => item.plan.id === planId);
    if (!entry || (entry.proposed && !allowProposal) || !entry.plan.layout || !canEditPlacedCropLayout(entry)
      || !canModifyCropLayout(entry.plan, activeSeasonId)) return null;
    const angle = entry.plan.layout.angle_deg;
    const bounds = rowFootprint(layoutRect(entry.plan.layout), angle === undefined ? undefined : Number(angle)).bounds;
    return { item: { id: planId, ...bounds }, updated_at: entry.plan.updated_at };
  };
  const startLayoutMove = (grabbedParent?: string, selection = layoutMoveSelection, singleDrag = false): LayoutMoveSession | null => {
    if (!selection || isLayoutMoveBlocked()) return null;
    const groups: LayoutMoveSession['groups'] = [];
    const allowProposal = singleDrag || (!selectedPlants.length && selection.items.length === 1 && !selection.peers?.length);
    for (const { parentType, parentId, items } of selectionGroups(selection)) {
      const key = graphicalObjectKey(parentType ?? 'bed', parentId);
      const target = layoutMoveTarget(key);
      const entries = items.flatMap(item => layoutMoveEntry(key, item.id, allowProposal) ?? []);
      if (!target || entries.length !== items.length) return null;
      groups.push({
        selection: { ...target, items: entries.map(entry => entry.item) },
        members: entries.map(entry => ({ id: entry.item.id, updated_at: entry.updated_at })),
      });
    }
    const primary = groups.find(({ selection }) => graphicalObjectKey(selection.parentType ?? 'bed', selection.parentId)
      === grabbedParent) ?? groups[0];
    return {
      selection: { ...primary.selection, group: selection.group && !singleDrag, dx: 0, dy: 0,
        peers: groups.filter(group => group !== primary).map(group => group.selection),
      },
      groups, stems: singleDrag ? [] : selectedPlants, scene: layoutScene,
    };
  };
  /** Commits Graphic group operations; a removal's caller records its history step. */
  const commitGroupedPlanting = useEventCallback(async (
    operations: readonly GraphicPlantingOperation[], move: boolean,
  ): Promise<{ batchId: number | null } | null> => {
    if (!operations.length || activeLocationId === null || isLayoutMoveBlocked()) return null;
    const scope = cropLayoutMoveScope;
    const locationId = activeLocationId;
    const groupLimitMessage = () => t('fields:graphical.moveSelection.groupLimit', {
      max: formatLocalizedNumber(200, getActiveFormattingLocale(), { maximumFractionDigits: 0 }),
    });
    if (operations.length > 200) {
      setMoveError({ locationId, message: groupLimitMessage() });
      return null;
    }
    movePending.current = true;
    setMoveSaving(true);
    setMoveError(null);
    try {
      const { data } = await plantingPlanAPI.applyGraphicGroup(operations);
      if (cropLayoutMoveScopeRef.current !== scope) return null;
      const updated = new Map(data.plans.map(plan => [plan.id, plan]));
      const retired = new Set(data.retired_plans);
      locationPlans.updateRows(rows => rows.filter(plan => !retired.has(plan.id!)).map(plan => updated.get(plan.id) ?? plan));
      individualPlants.applyConfirmedGroupPlans(data.plans, data.retired_plans);
      if (data.batch_id !== null && move) recordCommittedWrite(data.batch_id, true);
      if (reassignmentNoticeKeys(data.reassignment).length) showMoveNotice(data.reassignment);
      individualPlants.refresh();
      locationPlans.refresh();
      selectedPlans.refresh();
      return { batchId: data.batch_id };
    } catch (failure) {
      if (cropLayoutMoveScopeRef.current !== scope) return null;
      const code = extractApiErrorCode(failure);
      if (code === 'graphic_group_limit') {
        setMoveError({ locationId, message: groupLimitMessage() });
        return null;
      }
      const conflict = readGraphicConflict(failure);
      const reason = code === 'crop_layout_move_outside' ? 'outside'
        : code === 'crop_layout_move_overlap' ? 'overlap' : code === 'crop_layout_move_changed' ? 'changed'
          : code === 'crop_layout_move_multi_part' ? 'multiPart' : null;
      // A removal now commits without a dialog, so its failure names the removal (#2304).
      setMoveError(conflict ? { locationId, refresh: 'layouts', message: graphicConflictMessage(t, conflict, move ? 'move' : 'remove') }
        : { locationId, message: move && reason ? t(`fields:graphical.moveSelection.layouts.${reason}`)
          : explainGraphicSaveError(failure, t, {
            fallback: t('fields:graphical.moveSelection.saveError'),
            unconfirmedFallback: t('fields:graphical.moveSelection.saveUnconfirmed'),
            operation: 'plan_save',
          }).message });
      individualPlants.refresh();
      locationPlans.refresh();
      return null;
    } finally {
      movePending.current = false;
      setMoveSaving(false);
    }
  });
  const captureSavedStemPress = (key: string | null | undefined, touch = false) => {
    savedStemPress.current = null;
    const plant = key && plantObjects.get(key);
    if (!plant || !activeLayout || !activeScene || !canMoveGraphicStem(plant)
      || committedUndo.isPending()) return;
    const stem = plant.plan.individual_positions?.find(item => item.id === plant.stemId);
    const context = stemPlacementContext(plant.parent);
    const start = stem && context?.projectToWorld(plant.parent, stem);
    if (!stem || !context || !start) return;
    const keys = compatibleStemGroup.some(member => member.key === key)
      ? compatibleStemGroup.map(member => member.stemId) : [stem.id];
    const isMixed = browseIndividualPlants && selectedPlants.some(member => member.key === key)
      && (Boolean(layoutMoveSelection) || !compatibleStemGroup.length);
    const layouts = isMixed && layoutMoveSelection ? startLayoutMove() : undefined;
    if (isMixed && layoutMoveSelection && !layouts) return;
    savedStemPress.current = {
      plant, source: { ...stem, key: stem.id }, keys, start, context, rotation: activeLayout.rotation, touch,
      ...(isMixed && { selected: selectedPlants, layouts: layouts ?? undefined }),
    };
  };
  const planSavedStemDrag = useEventCallback((point: Point) => {
    const press = savedStemPress.current;
    if (!press) return null;
    const { plant, keys, context, start, rotation } = press;
    const delta = { x: point.x - start.x, y: point.y - start.y };
    if (press.selected) {
      const stems = proposeStemGroupMove(press.selected, stemPlacementContext, delta, rotation, grid);
      if ('error' in stems) return stems;
      const moves = press.layouts ? layoutGroupMoves(press.layouts, delta, grid.round) : [];
      if (moves.some((move, index) => !moveFits(press.layouts!.groups[index].selection, move.dx_m, move.dy_m))) {
        return { error: 'geometryChanged' } as const;
      }
      const layouts = moves.filter(move => move.dx_m || move.dy_m)
        .map<GraphicPlantingOperation>(data => ({ type: 'layout_move', data }));
      return { changes: stems.changes, dx_m: 0, dy_m: 0, operations: [...layouts, ...stems.operations] };
    }
    const stems = plant.plan.individual_positions?.map(stem => ({ ...stem, key: stem.id })) ?? [];
    return proposeStemMove(stems, keys, plant.parent, context, delta, rotation, grid);
  });
  const savedStemDragContext = useEventCallback(() => savedStemPress.current?.context ?? null);
  const finishSavedStemDrag = useEventCallback((key: string, point: Point) => {
    const press = savedStemPress.current;
    const proposal = planSavedStemDrag(point);
    savedStemPress.current = null;
    if (!press || !proposal || key !== press.source.key || press.rotation !== activeLayout?.rotation
      || !canMoveGraphicStem(press.plant) || committedUndo.isPending()) return;
    if ('error' in proposal) {
      individualPlants.showMoveError(proposal.error);
      return;
    }
    if (proposal.operations) {
      void commitGroupedPlanting(proposal.operations, true);
      return;
    }
    const { plant, start, context } = press;
    const local = proposal.changes.get(key);
    if (!local) return;
    const end = context.projectToWorld(local.graphic?.parent ?? plant.parent, local);
    if (!end) return;
    const pending = individualPlants.moveSavedStems(plant.plan, press.keys,
      { dx_m: proposal.dx_m, dy_m: proposal.dy_m }, reparentPoints(proposal.changes, plant.parent, context), context.scene);
    if (!pending) return;
    setSavedStemPreview({ plant, keys: press.keys, offset: { x: end.x - start.x, y: end.y - start.y } });
    void pending.then(batchId => {
      setSavedStemPreview(current => current?.plant === plant ? null : current);
      finishCheckedPlantMove(batchId, selectionScope);
    });
  });
  const previewStemDrag = useEventCallback((key: string, point: Point | null) => {
    if (activeLocationId === null) return;
    const press = savedStemPress.current;
    const layoutDelta = point && press?.layouts
      ? { dx: point.x - press.start.x, dy: point.y - press.start.y } : undefined;
    setDraggedStem(point && { location: activeLocationId, key, point, layoutDelta, proposal: planSavedStemDrag(point) });
    if (!point) setPlantDistanceGuide(null);
  });
  const clickDraftStem = useEventCallback((stem: CanvasStem, parent: PlacementParent, additive: boolean, touch: boolean) => {
    if (!consumedBox.current) selectDraftStem(stem, parent, additive || (touch && selectedDraftStems.length > 0));
  });
  const layoutMotion = layoutMoveSelection && (layoutMoveSelection.dx || layoutMoveSelection.dy)
    && moveDeltaToView(layoutMoveSelection, layoutMoveSelection.dx, layoutMoveSelection.dy);
  const stemPreviewFromLayout = layoutMotion && selectedPlants.length && activeLayout
    ? proposeStemGroupMove(selectedPlants, stemPlacementContext, { x: layoutMotion.dx, y: layoutMotion.dy }, activeLayout.rotation, grid)
    : null;
  const savedProposal = !activeDraft && (stemKeyPreview?.proposal ?? draggedStem?.proposal ?? stemPreviewFromLayout);
  const savedStemPositions = savedProposal && 'changes' in savedProposal ? savedProposal.changes : undefined;
  const finishRenderedStemDrag = useEventCallback((key: string, point: Point) => {
    if (savedStemPress.current?.source.key === key) finishSavedStemDrag(key, point);
    else if (activeDraft && !editingAreas) finishStemDrag(key, point);
  });
  // The held-key transaction belongs to the exact selected stems. Keep its listeners
  // through preview renders, and cancel it if selection or editing eligibility changes.
  const selectedSavedStem = layoutMoveSelection ? undefined : selectedPlants[0];
  const stemNudgeRequest = individualPlants.editor.placing || individualPlants.editor.saving || moveSaving ? null
    : activeDraft?.requestId ?? (selectedSavedStem && canMoveGraphicStem(selectedSavedStem)
      ? `saved:${selectionScope}:${selectedSavedStem.id}` : null);
  const stemNudgeMembers = activeDraft ? draftStemSelection?.keys : plantSelection.keys;
  const focusedDraftStem = activeDraft ? individualPlants.editor.selectedKey : null;
  const cancelStemNudge = useEventCallback(() => {
    if (!stemMoveKeys.current) return false;
    stemMoveKeys.current = null;
    savedStemPress.current = null;
    setStemKeyPreview(null);
    return true;
  });
  const onStemKeyDown = useEventCallback((event: KeyboardEvent) => {
    const requestId = stemNudgeRequest;
    if (!requestId || event.defaultPrevented) return;
    if (event.key === 'Escape' && cancelStemNudge()) { event.preventDefault(); return; }
    const direction = NUDGE_DIRECTIONS.get(event.key);
    const target = event.target instanceof Element ? event.target : document.activeElement;
    const selected = activeDraft ? individualPlants.editor.selectedKey : selectedSavedStem?.stemId;
    if (!direction || !selected || event.altKey || event.ctrlKey || event.metaKey || draggedStem
      || !acceptsGraphicKeys(target) || event.isComposing
      || committedUndo.isPending()) return;
    const old = stemMoveKeys.current;
    const step = (event.shiftKey ? grid.nudge.large : grid.nudge.small) * FIELD_WORLD_PX_PER_METER;
    const base = old?.requestId === requestId ? old.delta : { x: 0, y: 0 };
    const delta = { x: base.x + direction[0] * step, y: base.y + direction[1] * step };
    const keys = selectedDraftStems.length ? selectedDraftStems : [selected];
    if (!activeDraft && !old) captureSavedStemPress(selectedSavedStem?.key);
    const press = savedStemPress.current;
    const proposal = activeDraft ? translateDraftStems(keys, delta)
      : press && planSavedStemDrag({ x: press.start.x + delta.x, y: press.start.y + delta.y });
    event.preventDefault();
    if (!proposal) return;
    if ('error' in proposal) {
      if (activeDraft) individualPlants.update({ error: proposal.error });
      else individualPlants.showMoveError(proposal.error);
      return;
    }
    const held = old?.requestId === requestId ? old.held : new Set<string>();
    held.add(event.key);
    stemMoveKeys.current = { requestId, held, delta, proposal };
    setStemKeyPreview({ requestId, proposal });
  });
  const onStemKeyUp = useEventCallback((event: KeyboardEvent) => {
    const requestId = stemNudgeRequest;
    const active = stemMoveKeys.current;
    if (!active || active.requestId !== requestId || !active.held.delete(event.key) || active.held.size) return;
    const press = savedStemPress.current;
    stemMoveKeys.current = null;
    setStemKeyPreview(null);
    if (activeDraft) finishStemTranslation(active.proposal);
    else if (press) finishSavedStemDrag(press.source.key, {
      x: press.start.x + active.delta.x, y: press.start.y + active.delta.y,
    });
  });
  useLayoutEffect(() => {
    if (!stemNudgeRequest) return;
    window.addEventListener('keydown', onStemKeyDown);
    window.addEventListener('keyup', onStemKeyUp);
    window.addEventListener('blur', cancelStemNudge);
    return () => {
      window.removeEventListener('keydown', onStemKeyDown);
      window.removeEventListener('keyup', onStemKeyUp);
      window.removeEventListener('blur', cancelStemNudge);
      cancelStemNudge();
    };
  }, [stemNudgeRequest, stemNudgeMembers, focusedDraftStem, onStemKeyDown, onStemKeyUp, cancelStemNudge]);
  // Selected plants that are no longer shown (other date, location or display mode) drop out.
  const selectedPlantKeys = useMemo(() => new Set(currentPlantSelection.keys.filter(key => plantObjects.has(key))),
    [currentPlantSelection.keys, plantObjects]);
  const selectedAreaKeys = useMemo(() => new Set(currentAreaSelection.keys.filter(key => areaObjects.has(key))),
    [currentAreaSelection.keys, areaObjects]);
  useEffect(() => {
    if (!currentPlantSelection.keys.length && !currentPlantSelection.mode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || removingPlants.length) return;
      setPlantSelection({ scope: selectionScope, keys: [], mode: false });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentPlantSelection.keys.length, currentPlantSelection.mode, removingPlants.length, selectionScope]);
  useEffect(() => {
    if (!currentAreaSelection.keys.length && !currentAreaSelection.mode) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || areaRemoval) return;
      setAreaSelection({ scope: selectionScope, keys: [], mode: false });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [areaRemoval, currentAreaSelection.keys.length, currentAreaSelection.mode, selectionScope]);
  /** The draft offset of a moved area in the rendered frame, or null when it is not moved independently. */
  const moveOffsetFor = (kind: 'bed' | 'field', id: number) => {
    const current = moveSelection.selection;
    if (!current) return null;
    const groups = selectionGroups(current);
    const match = groups.find(group => group.kind === kind && group.items.some(item => item.id === id));
    if (!match) return null;
    // A bed whose parent parcel is moving rides along inside its parcel group (#2742).
    if (kind === 'bed' && groups.some(group => group.kind === 'field' && group.items.some(item => item.id === match.parentId))) {
      return null;
    }
    return moveDeltaToView(current, current.dx, current.dy);
  };
  const cancelAreaGesture = useEventCallback(() => {
    const keys = moveKeys.current;
    const hadNameDrag = areaNameDragRef.current.active || Boolean(areaNameDragRef.current.cancel);
    if (areaNameDragRef.current.cancel) {
      const stop = areaNameDragRef.current.cancel;
      areaNameDragRef.current.cancel = null;
      areaNameDragRef.current.active = false;
      stop();
    }
    if (!moveDrag.current && !keys) return hadNameDrag;
    moveDrag.current = null;
    moveKeys.current = null;
    areaDrag.cancel();
    if (keys) moveSelection.show(keys.session.previousSelection);
    setMoveOverlapping(false);
    return true;
  });
  const areaMoveOverlap = (session: AreaMoveSession, dx: number, dy: number) => {
    const view = moveDeltaToView(session.selection, dx, dy);
    return session.groups.some(group => worsensAreaOverlap(group.siblings, group.request.ids, { x: view.dx, y: view.dy }));
  };
  const areaMoveFits = (session: AreaMoveSession, dx: number, dy: number) => {
    const view = moveDeltaToView(session.selection, dx, dy);
    return session.groups.every(group => {
      const local = moveDeltaToStored(group.selection, view.dx, view.dy);
      return moveFits(group.selection, local.dx, local.dy);
    });
  };
  const areaMovePosition = (session: AreaMoveSession, area: RectViewModel) => {
    const { selection } = session;
    const toStoredDelta = (position: Point) => moveDeltaToStored(selection, position.x - area.x, position.y - area.y);
    return {
      toStoredDelta,
      constrain: (point: Point) => {
        if (selection.group) return point;
        const wanted = toStoredDelta(point);
        const delta = clampDelta(selection, wanted.dx, wanted.dy);
        const view = moveDeltaToView(selection, delta.dx, delta.dy);
        return { x: area.x + view.dx, y: area.y + view.dy };
      },
      acceptSnap: (point: Point) => {
        const delta = toStoredDelta(point);
        return areaMoveFits(session, delta.dx, delta.dy) && !areaMoveOverlap(session, delta.dx, delta.dy);
      },
    };
  };
  const previewAreaMove = (session: AreaMoveSession, dx: number, dy: number) => {
    moveSelection.show({ ...session.selection, dx, dy });
    setMoveOverlapping(!areaMoveFits(session, dx, dy) || areaMoveOverlap(session, dx, dy));
  };
  const commitAreaMove = async (session: AreaMoveSession, dx: number, dy: number) => {
    const { selection, revision } = session;
    const { locationId } = selection;
    setMoveOverlapping(false);
    if (!canEditPhysicalAreas || movePending.current) return false;
    if (Math.abs(dx) <= 1e-6 && Math.abs(dy) <= 1e-6) {
      moveSelection.show(session.previousSelection);
      return true;
    }
    const fits = areaMoveFits(session, dx, dy);
    if (!fits || areaMoveOverlap(session, dx, dy)) {
      moveSelection.show(session.previousSelection);
      setMoveError({ locationId, message: t(fits
        ? 'fields:graphical.moveSelection.overlap' : 'fields:graphical.moveSelection.outside') });
      return false;
    }
    const areaMoveLimitMessage = () => t('fields:graphical.moveSelection.areaMoveLimit', {
      max: formatLocalizedNumber(1000, getActiveFormattingLocale(), { maximumFractionDigits: 0 }),
    });
    if (session.groups.length > 200 || session.groups.some(group => group.request.ids.length > 1000)) {
      setMoveError({ locationId, message: areaMoveLimitMessage() });
      return false;
    }
    moveSelection.show({ ...selection, dx, dy });
    movePending.current = true;
    setMoveSaving(true);
    setMoveError(null);
    try {
      await saveTrackedFieldLayout(locationId, async () => {
        const view = moveDeltaToView(selection, dx, dy);
        const groups = session.groups.map(group => ({
          ...group.request, ...moveDeltaToStored(group.selection, view.dx, view.dy),
        }));
        const payload = groups.length === 1 ? { ...groups[0], revision } : { revision, groups };
        const { data } = await layoutAPI.moveByLocation(locationId, payload);
        locationLayoutSeq.current += 1;
        applyLocationLayouts(locationId, data);
        if (activeLocationRef.current === locationId) {
          recordCommittedWrite(data.batch_id, true, true);
          if (moveModeRef.current) moveSelection.show(session.previousSelection ?? { ...selection, dx: 0, dy: 0 });
        }
      });
      return true;
    } catch (failure) {
      if (activeLocationRef.current === locationId) {
        const code = extractApiErrorCode(failure);
        if (code === 'graphic_area_move_limit') {
          setMoveError({ locationId, message: areaMoveLimitMessage() });
          if (moveModeRef.current) moveSelection.show(session.previousSelection);
          return false;
        }
        const messages = {
          graphic_area_move_overlap: 'overlap',
          graphic_area_move_layout_overlap: 'layoutOverlap',
          graphic_area_move_changed: 'changed',
          graphic_area_move_busy: 'busy',
          graphic_area_move_outside: 'outside',
        } as const;
        const specificKey = code && code in messages ? messages[code as keyof typeof messages] : null;
        const conflict = readGraphicConflict(failure);
        setMoveError(conflict ? { locationId, refresh: 'areas', message: graphicConflictMessage(t, conflict, 'move') }
          : { locationId, message: code === 'graphic_area_move_layout_unmeasured'
            ? t('fields:individualPlants.geometryUnknown')
            : specificKey
              ? t(`fields:graphical.moveSelection.${specificKey}`)
              : explainGraphicSaveError(failure, t, {
                fallback: t('fields:graphical.moveSelection.saveError'),
                unconfirmedFallback: t('fields:graphical.moveSelection.saveUnconfirmed'),
                operation: 'area_save',
              }).message,
          refresh: code === 'graphic_area_move_changed' ? 'areas' : undefined });
        if (moveModeRef.current) moveSelection.show(session.previousSelection);
        await refreshLocationAfterMove(locationId);
      }
      return false;
    } finally {
      movePending.current = false;
      setMoveSaving(false);
    }
  };

  type DescribedMoveTarget = { target: MoveTarget; item: MoveSelectionItem };
  const moveTargets = useMemo(() => {
    const targets = new Map<string, DescribedMoveTarget>();
    if (!activeLayout || !activeScene || activeLocationId === null) return targets;
    const { rotation, contentWidth, contentHeight, boundary } = activeLayout;
    const inverse = ((360 - rotation) % 360) as GraphicalRotation;
    const content = { width: contentWidth, height: contentHeight };
    const siteBounds = rotateRect(boundary ?? { x: 0, y: 0, ...content }, content, inverse);
    for (const { rect, layout } of activeScene.parcels) {
      if (rect.id === DRAFT_AREA_ID) continue;
      targets.set(graphicalObjectKey('field', rect.id), {
        target: { locationId: activeLocationId, kind: 'field', parentId: activeLocationId, bounds: siteBounds, rotation },
        item: { ...rotateRect(rect, content, inverse), id: rect.id },
      });
      const { width, height } = layout.storedUsableArea;
      for (const bed of layout.bedRects) {
        if (bed.id === DRAFT_AREA_ID) continue;
        targets.set(graphicalObjectKey('bed', bed.id), {
          target: { locationId: activeLocationId, kind: 'bed', parentId: rect.id, rotation,
            bounds: { width, height }, viewSize: layout.usableArea },
          item: { ...rotateRectBetweenSizes(bed, layout.usableArea, layout.storedUsableArea, inverse), id: bed.id },
        });
      }
    }
    return targets;
  }, [activeLayout, activeLocationId, activeScene]);
  const startAreaMove = ({ target, item }: DescribedMoveTarget, single = false): AreaMoveSession | null => {
    const { locationId, kind } = target;
    const revision = layoutMoveRevisions.current.get(locationId);
    if (!activeLayout || !activeScene || !revision || activeLocationId !== locationId
      || !isLocationEditMode(locationId) || !canEditAreas || !layoutReady || layoutFailed
      || movePending.current || committedUndo.isPending() || hasPendingFieldLayout(locationId) || areaDraft || cropDraftActive
      || individualPlants.editor.saving || dimensionSaving || (dimensionEdit && dimensionEditChanged(dimensionEdit))) return null;
    const current = moveSelection.selection;
    const selected = !single && current?.group ? selectionGroups(current) : [];
    const isMember = selected.some(group => group.kind === kind && group.items.some(area => area.id === item.id));
    const entries = isMember ? selected.flatMap(group => group.items.map(area => (
      moveTargets.get(graphicalObjectKey(group.kind, area.id))
    ))) : [{ target, item }];
    if (entries.some(entry => !entry)) return null;
    const allGroups = groupMoveTargets(entries.filter(entry => entry !== undefined));
    const movedFields = new Set(allGroups.filter(group => group.kind === 'field').flatMap(group => group.items.map(area => area.id)));
    const groups = allGroups.filter(group => group.kind !== 'bed' || !movedFields.has(group.parentId));
    const primary = groups.find(group => group.kind === kind && group.parentId === target.parentId) ?? groups[0];
    if (!primary) return null;
    // Keep descendant beds in the visual selection so their outlines stay visible during the drag (#2742),
    // while `groups` (used for checks and the move request) moves only the containing parcel.
    const selection = { ...primary, peers: allGroups.filter(group => group !== primary), group: isMember, dx: 0, dy: 0 };
    const bases: AreaMoveSession['groups'] = [];
    for (const group of groups) {
      const { kind: groupKind, parentId, rotation } = group;
      const parcel = activeScene.parcels.find(entry => entry.field.id === parentId);
      const siblings = groupKind === 'field' ? activeLayout.fieldViewModels : parcel?.layout.bedRects;
      if (!siblings) return null;
      const inferred = groupKind === 'field'
        ? Object.values(unsavedFieldPositions(activeLayout, layoutsByField)).map(({ field, x, y }) => ({ id: field, x, y }))
        : Object.values(unsavedBedPositions(parcel!.layout, rotation, locationId, layoutsByBed))
          .map(({ bed, x, y }) => ({ id: bed, x, y }));
      bases.push({ selection: group, siblings,
        request: { kind: groupKind, parent: parentId, ids: group.items.map(area => area.id), inferred },
      });
    }
    if (dimensionEdit && (dimensionEdit.kind !== kind || dimensionEdit.id !== item.id)) setDimensionEdit(null);
    setMoveError(null);
    // Retain the actual viewport, including the space occupied by its toolbar.
    const stage = stageRefs.current[locationId];
    if (stage) {
      const camera = { x: stage.x(), y: stage.y(), scale: stage.scaleX() };
      setViewportByLocation(previous => isValidViewport(previous[locationId]) ? previous
        : { ...previous, [locationId]: camera });
    }
    return { selection, previousSelection: current, revision, groups: bases };
  };

  const areaPositionBasis = (key: string) => {
    const described = moveTargets.get(key);
    const object = areaObjects.get(key);
    if (!described || !object || !parcelMeters(object.metrics) || !canEditAreas
      || !isLocationEditMode(described.target.locationId)
      || areaDraft || cropDraftActive || moveSaving || dimensionSaving
      || (dimensionEdit && dimensionEditChanged(dimensionEdit))) return null;
    const { target, item } = described;
    const scale = target.kind === 'field'
      ? activeLayout?.boundary && { x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER }
      : activeScene?.parcels.find(parcel => parcel.rect.id === target.parentId)?.layout.storedPixelsPerMeter;
    if (!scale) return null;
    // Both the offset and its scale are in the same unrotated frame as the checked move.
    const position = {
      x: grid.round((item.x - (target.bounds.x ?? 0)) / scale.x),
      y: grid.round((item.y - (target.bounds.y ?? 0)) / scale.y),
    };
    return { described, name: object.name, scale, position };
  };
  const openAreaPosition = (key: string) => {
    const basis = areaPositionBasis(key);
    if (!basis) return;
    const { described, ...metrics } = basis;
    const session = startAreaMove(described, true);
    if (session) setAreaPositionDraft({ key, session, scope: selectionScope, ...metrics });
  };
  const closeAreaPosition = () => {
    if (areaPositionDraft) focusAreaTarget(areaPositionDraft.key);
    setAreaPositionDraft(null);
    setMoveError(null);
  };
  const saveAreaPosition = async (draft: AreaPositionDraft, position: Point) => {
    const { selection } = draft.session;
    const { bounds, locationId, items: [area] } = selection;
    if (movePending.current || draft.scope !== selectionScope) return;
    if (!areaPositionBasis(draft.key)) {
      setMoveError({ locationId, message: t('fields:graphical.position.unavailable') });
      return;
    }
    // Keep an untouched axis at its precise stored coordinate, even after a drag.
    const dx = position.x === draft.position.x ? 0 : (bounds.x ?? 0) + position.x * draft.scale.x - area.x;
    const dy = position.y === draft.position.y ? 0 : (bounds.y ?? 0) + position.y * draft.scale.y - area.y;
    if (!dx && !dy) {
      closeAreaPosition();
      return;
    }
    if (!moveFits(selection, dx, dy)) {
      setMoveError({ locationId, message: t('fields:graphical.moveSelection.outside') });
      return;
    }
    if (await commitAreaMove(draft.session, dx, dy)) closeAreaPosition();
  };

  const selectAtStage = (locationId: number, event: KonvaEventObject<MouseEvent | TouchEvent>) => {
    if (consumedBox.current || areaNameDragRef.current.consumed) return;
    const nameTarget = resolveAreaNameHit(event);
    if (layoutMoveSelection && !movePending.current && !isAdditiveClick(event.evt)
      && (nameTarget || !(event.target as Konva.Node).getAttr('data-crop-layout-plan')) && 'button' in event.evt) {
      selectionModel.clear();
      setMoveError(null);
    }
    // A click on empty space closes one shown plant like a clicked one; a group or touch selection stays (#2336).
    if (!nameTarget && selectionInspector.kind === 'single' && currentPlantSelection.keys.length && event.target === event.target.getStage()
      && 'button' in event.evt && !isAdditiveClick(event.evt)) clearPlantSelection();
    if (!nameTarget && 'button' in event.evt && isAdditiveClick(event.evt) && graphicalObjectAt(event)?.startsWith('plant:')) keepClickedLayout();
    const clicked = objects.releaseStage(event, selectGraphicEditTarget);
    if (!nameTarget && isLocationEditMode(locationId) && event.target === event.target.getStage() && leaveDimensions()) {
      setDimensionEdit(null);
      // A selection ends with a click or tap; panning and zooming keep it (#2180, #3287).
      if (clicked) {
        moveSelection.clear();
        if (!currentAreaSelection.mode) clearAreaSelection();
      }
      setGraphicEditPlant(null);
    }
  };

  const selectLayoutMove = useEventCallback((key: string, planId: number, includePreview: boolean, start: boolean = false) => {
    if (isLayoutMoveBlocked() || layoutMoveGesture.current) return false;
    const target = layoutMoveTarget(key);
    const entry = layoutMoveEntry(key, planId, start);
    if (!target || !entry) return false;
    setMoveError(null);
    if (layoutMoveSelection && !start) {
      selectionModel.toggle(target, entry.item);
    } else {
      const entries = [{ target, item: entry.item }];
      const selectedLayoutId = selectedCropLayout?.plan.id;
      if (includePreview && objects.selection && selectedLayoutId && selectedLayoutId !== planId) {
        const previous = layoutMoveEntry(objects.selection, selectedLayoutId);
        const parent = layoutMoveTarget(objects.selection);
        if (previous && parent) entries.unshift({ target: parent, item: previous.item });
      }
      selectionModel.selectGroups(groupMoveTargets(entries), false);
      if (includePreview && selectedPlantKey && !currentPlantSelection.keys.length) {
        setPlantSelection({ scope: selectionScope, keys: [selectedPlantKey], mode: true });
      }
    }
    objects.close();
    if (start) clearPlantSelection();
    clearAreaSelection();
    return true;
  });
  /** Adding a plant keeps a clicked crop layout beside it, as adding a layout keeps a clicked plant (#2336). */
  const keepClickedLayout = () => {
    if (browseIndividualPlants && !layoutMoveSelection && !currentAreaSelection.keys.length && objects.selection
      && selectedCropLayout) selectLayoutMove(objects.selection, selectedCropLayout.plan.id, false);
  };
  const layoutSelectionForParent = (parent: PlacementParent): MoveSelection<'layout'> | null => {
    if (!layoutMoveSelection) return null;
    const group = selectionGroups(layoutMoveSelection).find(entry => entry.parentId === parent.id && (entry.parentType ?? 'bed') === parent.kind);
    if (!group) return null;
    const delta = draggedStem?.layoutDelta
      ?? moveDeltaToView(layoutMoveSelection, layoutMoveSelection.dx, layoutMoveSelection.dy);
    return { ...group, ...moveDeltaToStored(group, delta.dx, delta.dy), group: true };
  };
  const cancelPlanningRemoval = () => {
    setRemovingPlants([]);
    setUnplacingLayouts([]);
  };
  const confirmPlanningRemoval = (mode: IndividualRemovalMode) => commitPlanningRemoval(removingPlants, unplacingLayouts, mode);
  const destinationForLayout = (group: MoveSelectionGroup<'layout'>, dx: number, dy: number, scale = 1, snapping = false) => {
    if (group.parentType !== 'bed' || group.items.length !== 1 || !layoutScene) return;
    const source = areaObjects.get(graphicalObjectKey('bed', group.parentId))?.rect;
    if (!source) return;
    const [item] = group.items;
    const plan = cropLayoutsByParent.get(graphicalObjectKey('bed', group.parentId))
      ?.find(entry => entry.plan.id === item.id)?.plan;
    if (!plan?.layout) return;
    const footprint = projectRectInParent({ ...item, x: item.x + dx, y: item.y + dy }, group.bounds, source, group.rotation);
    const original = layoutRect(plan.layout);
    const raw = { ...original, x: original.x + dx, y: original.y + dy };
    const sourceAngle = plan.layout.angle_deg;
    const touched = [...areaObjects.values()].filter(area => {
      if (area.type !== 'bed' || !area.rect || !rectsOverlap(footprint, area.rect, -0.00001)) return false;
      if (sourceAngle === undefined) return true;
      const local = rotateRectBetweenSizes({ ...area.rect, x: area.rect.x - source.x, y: area.rect.y - source.y },
        source, group.bounds, ((360 - group.rotation) % 360) as GraphicalRotation);
      return layoutIntersectsRect(raw, local, Number(sourceAngle));
    });
    if (touched.length !== 1) return;
    const [bed] = touched;
    const box = bed.rect!;
    const target = layoutMoveTarget(bed.key);
    if (!target) return;
    const local = rotateRectBetweenSizes({ ...footprint, x: footprint.x - box.x, y: footprint.y - box.y },
      box, target.bounds, ((360 - target.rotation) % 360) as GraphicalRotation);
    const maxX = target.bounds.width - local.width;
    const maxY = target.bounds.height - local.height;
    if (maxX < -0.000001 || maxY < -0.000001) return;
    // The checked displacement is stored in centimetres. Resolve rounding at a bed edge
    // without changing the footprint. A live snap may first approach from outside.
    if (!snapping) {
      if (local.x < -0.005001 || local.x > maxX + 0.005001 || local.y < -0.005001 || local.y > maxY + 0.005001) return;
      local.x = Math.max(0, Math.min(local.x, maxX));
      local.y = Math.max(0, Math.min(local.y, maxY));
    }
    const angle = plan.layout.angle_deg === undefined ? undefined
      : (Number(plan.layout.angle_deg) + target.rotation - group.rotation + 540) % 360 - 180;
    const rect = angle === undefined ? local : { ...layoutRect(plan.layout), x: local.x, y: local.y };
    const rotated = (target.rotation - group.rotation) % 180 !== 0;
    const layout: PlantLayout = { ...plan.layout, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
      ...(angle !== undefined ? { angle_deg: angle } : (rotated && plan.layout.kind === 'rows'
        ? { direction: plan.layout.direction === 'across_width' ? 'along_length' : 'across_width' } : {})) };
    const frame = cropLayoutSnapFrame(target.bounds, box, target.rotation, scale);
    const period = individualPlacementPeriod(plan.planting_date ?? '', undefined, plan);
    const scene = cropSnapScene({ kind: 'bed', id: bed.id }, new Set([plan.id]), frame.screenPixelsPerMetre, period);
    return { id: bed.id, target, rect, angle, frame, scene,
      subject: { id: plan.id, layout, spacing: plan.layout_spacing },
      clear: !scene || cropLayoutSnapFits(rect, angle, scene) };
  };
  const previewLayoutMove = (gesture: LayoutMoveGesture, dx: number, dy: number) => {
    gesture.dx = grid.trim(dx);
    gesture.dy = grid.trim(dy);
    selectionModel.show({ ...gesture.selection, dx: gesture.dx, dy: gesture.dy });
  };
  const commitLayoutMove = useEventCallback(async (gesture: LayoutMoveGesture) => {
    if (isLayoutMoveBlocked()) {
      selectionModel.show(gesture.selection);
      return;
    }
    const { selection, dx, dy, groups, stems } = gesture;
    const { locationId } = selection;
    if (!dx && !dy) return;
    const delta = moveDeltaToView(selection, dx, dy);
    const moves = layoutGroupMoves(gesture, { x: delta.dx, y: delta.dy }, grid.trim);
    const single = groups.length === 1 && !stems.length && selection.items.length === 1;
    const sourceKey = graphicalObjectKey(selection.parentType ?? 'bed', selection.parentId);
    const entry = single ? cropLayoutsByParent.get(sourceKey)?.find(item => item.plan.id === selection.items[0].id) : undefined;
    if (entry?.proposed && entry.plan.layout) moves[0].proposed_y_m = Number(entry.plan.layout.y_m);
    if (moves.some((move, index) => !moveFits(groups[index].selection, move.dx_m, move.dy_m))) {
      const bed = single && destinationForLayout(groups[0].selection, moves[0].dx_m, moves[0].dy_m);
      if (!bed) {
        selectionModel.show(selection);
        setMoveError({ locationId, message: t(single && selection.parentType === 'bed'
          ? 'fields:graphical.moveSelection.layouts.destination' : 'fields:graphical.moveSelection.layouts.outside') });
        return;
      }
      moves[0].destination_bed = bed.id;
      moves[0].graphic_scene = gesture.scene;
    }
    if (stems.length || moves.length > 1) {
      const proposal = stems.length && activeLayout
        ? proposeStemGroupMove(stems, stemPlacementContext, { x: delta.dx, y: delta.dy }, activeLayout.rotation, grid)
        : null;
      selectionModel.show(selection);
      if (stems.length && (!proposal || 'error' in proposal)) {
        individualPlants.showMoveError(proposal && 'error' in proposal ? proposal.error : 'geometryUnknown');
        return;
      }
      const operations = moves.filter(move => move.dx_m || move.dy_m)
        .map<GraphicPlantingOperation>(data => ({ type: 'layout_move', data }));
      if (proposal && 'operations' in proposal) operations.push(...proposal.operations);
      await commitGroupedPlanting(operations, true);
      return;
    }
    const scope = cropLayoutMoveScope;
    movePending.current = true;
    setMoveSaving(true);
    setMoveError(null);
    try {
      const { data } = await plantingPlanAPI.moveCropLayouts(moves[0]);
      if (cropLayoutMoveScopeRef.current !== scope) return;
      const updated = new Map(data.members.map(member => [member.id, member]));
      locationPlans.updateRows(rows => rows.map(plan => {
        const member = plan.id === undefined ? undefined : updated.get(plan.id);
        return member ? { ...plan, ...member } : plan;
      }));
      const moved = data.members[0];
      if (single && moved.bed && (moves[0].destination_bed || entry?.proposed)) {
        const key = graphicalObjectKey('bed', moved.bed);
        const target = layoutMoveTarget(key);
        const angle = moved.layout.angle_deg;
        const bounds = rowFootprint(layoutRect(moved.layout), angle === undefined ? undefined : Number(angle)).bounds;
        if (target) selectionModel.show({ ...target, items: [{ id: moved.id, ...bounds }], group: selection.group, dx: 0, dy: 0 });
        objects.select(key, [moved.id]);
      } else selectionModel.show(selection);
      recordCommittedWrite(data.batch_id, true);
      locationPlans.refresh();
      selectedPlans.refresh();
    } catch (failure) {
      if (cropLayoutMoveScopeRef.current !== scope) return;
      selectionModel.show(selection);
      const code = extractApiErrorCode(failure);
      const reason = code === 'crop_layout_move_changed' ? 'changed' : code === 'crop_layout_move_overlap' ? 'overlap'
        : code === 'crop_layout_move_multi_part' ? 'multiPart'
        : code === 'crop_layout_move_outside' ? (single && selection.parentType === 'bed' ? 'destination' : 'outside') : undefined;
      const conflict = readGraphicConflict(failure);
      const specificMessage = reason ? t(`fields:graphical.moveSelection.layouts.${reason}`)
        : code === 'crop_layout_move_capacity' ? t('fields:graphical.cropLayout.capacity')
        : code === 'crop_layout_move_unavailable' ? t('fields:individualPlants.parentUnavailable')
        : code === 'crop_layout_move_geometry' ? t('fields:graphical.cropLayout.conversion.geometry')
        : code === 'individual_geometry_changed' ? t('fields:graphical.moveSelection.layouts.changed')
        : code === 'layout_allocation_busy' ? t('fields:graphical.moveSelection.busy')
        : null;
      setMoveError(conflict ? { locationId, refresh: 'layouts', message: graphicConflictMessage(t, conflict, 'move') }
        : { locationId, message: specificMessage ?? explainGraphicSaveError(failure, t, {
          fallback: t('fields:graphical.moveSelection.saveError'),
          unconfirmedFallback: t('fields:graphical.moveSelection.saveUnconfirmed'),
          operation: 'plan_save',
        }).message });
      locationPlans.refresh();
    } finally {
      movePending.current = false;
      setMoveSaving(false);
    }
  });

  // One arrow-key gesture can contain multiple keys and repeated keydown events.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      const hasOwnKeys = isTypingInEditableElement(target)
        || Boolean(target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]'));
      if (event.key === 'Escape') {
        if (layoutMoveSelection) {
          if (hasOwnKeys) return;
          if (!cancelLayoutMoveGesture() && !movePending.current) {
            selectionModel.clear();
            setMoveError(null);
          }
          event.preventDefault();
          return;
        }
        if (cancelAreaGesture()) {
          event.preventDefault();
          stopKonvaDragging();
        } else if (moveSelection.selection && !movePending.current
          // The measurements of one selected area handle Escape as after a click (#2336).
          && !(heldAreaKey && heldAreaKey === dimensionTargetKey)) {
          moveSelection.clear();
          setMoveError(null);
          event.preventDefault();
        }
        return;
      }
      const direction = NUDGE_DIRECTIONS.get(event.key);
      if (!direction || !acceptsGraphicKeys(target) || event.isComposing
        || event.altKey || event.ctrlKey || event.metaKey || moveDrag.current || movePending.current) return;
      if (layoutMoveSelection) {
        event.preventDefault();
        const current = layoutMoveGesture.current;
        if (current && 'node' in current) return;
        const session = current ?? startLayoutMove();
        if (!session) return;
        const gesture = current ?? { ...session, held: new Set<string>(), dx: 0, dy: 0 };
        const amount = event.shiftKey ? grid.nudge.large : grid.nudge.small;
        const delta = storedDelta(direction[0] * amount, direction[1] * amount, gesture.selection.rotation);
        gesture.held.add(event.key);
        layoutMoveGesture.current = gesture;
        setMoveError(null);
        previewLayoutMove(gesture, gesture.dx + delta.dx, gesture.dy + delta.dy);
        return;
      }
      const selected = moveSelection.selection;
      const described = selected ? moveTargets.get(graphicalObjectKey(selected.kind, selected.items[0].id))
        : dimensionEdit && moveTargets.get(graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id));
      if (!described) return;
      event.preventDefault();
      const session = moveKeys.current?.session ?? startAreaMove(described);
      if (!session) return;
      const gesture = moveKeys.current ?? { session, held: new Set<string>(), dx: 0, dy: 0 };
      gesture.held.add(event.key);
      const step = (event.shiftKey ? grid.nudge.large : grid.nudge.small) * FIELD_WORLD_PX_PER_METER;
      const delta = moveDeltaToStored(session.selection, direction[0] * step, direction[1] * step);
      const dx = gesture.dx + delta.dx;
      const dy = gesture.dy + delta.dy;
      Object.assign(gesture, session.selection.group ? { dx, dy } : clampDelta(session.selection, dx, dy));
      moveKeys.current = gesture;
      previewAreaMove(session, gesture.dx, gesture.dy);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const layout = layoutMoveGesture.current;
      if (layout && 'held' in layout && layout.held.delete(event.key) && !layout.held.size) {
        layoutMoveGesture.current = null;
        void commitLayoutMove(layout);
        return;
      }
      const gesture = moveKeys.current;
      if (!gesture?.held.delete(event.key) || gesture.held.size) return;
      moveKeys.current = null;
      void commitAreaMove(gesture.session, gesture.dx, gesture.dy);
    };
    const onBlur = () => {
      const stemPressed = Boolean(savedStemPress.current);
      savedStemPress.current = null;
      cancelObjectPress();
      cancelLayoutMoveGesture();
      if (cancelAreaGesture() || stemPressed) stopKonvaDragging();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });
  // Leaving Edit graphic or the location drops an unsaved move.
  const moveScope = `${cropLayoutMoveScope}:${canEditPhysicalAreas}`;
  const [shownMoveScope, setShownMoveScope] = useState(moveScope);
  if (shownMoveScope !== moveScope) {
    setShownMoveScope(moveScope);
    if (selectionModel.selection) selectionModel.clear();
    if (plantSelection.keys.length || plantSelection.mode) clearPlantSelection();
    if (areaSelection.keys.length || areaSelection.mode) clearAreaSelection();
    setBoxToolLocation(null);
    setSelectionBox(null);
  }
  const closeObjectOverlays = objects.close;
  // A duplicate is placed beside the existing areas, never over them; selecting
  // it once the layout has reloaded shows where it went (#1637).
  const revealedDuplicate = useRef<string | null>(null);
  // After a save, focus returns to the edited area once the reload has replaced its target.
  const focusAfterReload = useRef<string | null>(null);
  // Tracks bed names rejected as taken before the background hierarchy reload completes (#3028).
  const rejectedTakenBedNamesRef = useRef<Map<number, Set<string>>>(new Map());
  const knownTakenBedNames = (fieldId: number): string[] => {
    const names = beds.filter(bed => bed.field === fieldId).map(bed => bed.name);
    const rejected = rejectedTakenBedNamesRef.current.get(fieldId);
    if (rejected) names.push(...rejected);
    return names;
  };
  const rememberTakenBedNames = (
    fieldId: number,
    failure: unknown,
    attemptedNames: readonly string[],
  ): void => {
    const taken = extractTakenBedNames(failure, attemptedNames);
    if (!taken) return;
    let bucket = rejectedTakenBedNamesRef.current.get(fieldId);
    if (!bucket) {
      bucket = new Set();
      rejectedTakenBedNamesRef.current.set(fieldId, bucket);
    }
    taken.forEach(name => bucket.add(name));
    void Promise.resolve(hierarchy.fetchData({ showLoading: false, preserveError: true }))
      .then(() => {
        rejectedTakenBedNamesRef.current.delete(fieldId);
      })
      .catch(() => {});
  };
  useEffect(() => {
    const key = focusAfterReload.current;
    if (!key || !layoutReady || !areaObjects.has(key)) return;
    const timer = window.setTimeout(() => {
      const target = activeCanvasRef.current?.querySelector<HTMLElement>(`[data-graphical-object-target="${key}"]`);
      if (focusAfterReload.current !== key || !target) return;
      focusAfterReload.current = null;
      target.focus({ preventScroll: true });
    });
    return () => window.clearTimeout(timer);
  }, [areaObjects, layoutReady]);
  const { openDuplicateField, dialog: duplicateFieldDialog } = useFieldDuplication({
    fields, setFields: hierarchy.setFields, setBeds: hierarchy.setBeds,
    getFieldBeds: fieldId => beds.filter(bed => bed.field === fieldId), ensureExpanded: () => undefined,
    container: getGraphicalPortalContainer,
    onDuplicated: (_sourceId, field) => {
      revealedDuplicate.current = `field:${field.id}`;
      setLayoutAttempt(attempt => attempt + 1);
    },
    t: tHierarchy,
  });
  const duplicateBedInPlace = async (bedId: number) => {
    const source = beds.find(bed => bed.id === bedId);
    if (!source) return;
    const attemptedName = nextFreeName(source.name, knownTakenBedNames(source.field));
    try {
      const created = await duplicateBed(source, attemptedName);
      if (created?.id === undefined) return;
      revealedDuplicate.current = `bed:${created.id}`;
      setLayoutAttempt(attempt => attempt + 1);
      showGlobalSnackbar({ severity: 'success', message: t('fields:graphical.duplicated', { name: created.name }) });
    } catch (failure) {
      rememberTakenBedNames(source.field, failure, [attemptedName]);
      setBedOperationError(explainGraphicSaveError(failure, tHierarchy, {
        fallback: tHierarchy('errors.saveBed'),
        unconfirmedFallback: t('fields:graphical.draft.saveUnconfirmed'),
        operation: 'area_save',
      }).message);
    }
  };
  /**
   * Ctrl/⌘+D duplicates the selected areas with the existing operations (#1779): one bed in place,
   * one parcel through its dialog, several beds of one parcel in one undoable batch whose copies
   * become the selection. Combinations those operations cannot copy faithfully are refused.
   */
  const duplicateSelectedAreas = async (keys: readonly string[]) => {
    const kinds = new Set(keys.map(key => key.split(':')[0]));
    const ids = keys.map(key => Number(key.split(':')[1]));
    if (!ids.length) return;
    if (kinds.size !== 1) {
      showGlobalSnackbar({ severity: 'info', message: t('fields:graphical.selectionKinds.duplicate') });
      return;
    }
    if (kinds.has('field')) {
      if (ids.length === 1) openDuplicateField(ids[0]);
      else showGlobalSnackbar({ severity: 'info', message: t('fields:graphical.duplicateSelection.parcelsOneByOne') });
      return;
    }
    if (!kinds.has('bed')) return;
    if (ids.length === 1) {
      await duplicateBedInPlace(ids[0]);
      return;
    }
    const sources = ids.map(id => beds.find(bed => bed.id === id)).filter((bed): bed is Bed => Boolean(bed));
    const fieldIds = new Set(sources.map(bed => bed.field));
    if (fieldIds.size !== 1) {
      showGlobalSnackbar({ severity: 'info', message: t('fields:graphical.duplicateSelection.mixedParents') });
      return;
    }
    if (sources.some(bed => !bed.length_m || !bed.width_m)) {
      showGlobalSnackbar({ severity: 'info', message: t('fields:graphical.duplicateSelection.unmeasured') });
      return;
    }
    const taken = knownTakenBedNames(sources[0].field);
    const copies = sources.map(source => {
      const name = nextFreeName(source.name, taken);
      taken.push(name);
      return {
        name, length_m: source.length_m!, width_m: source.width_m!,
        light_condition: source.light_condition ?? null, soil_moisture: source.soil_moisture ?? null,
        irrigation: source.irrigation ?? null, soil_type: source.soil_type ?? null,
      };
    });
    const attemptedNames = copies.map(copy => copy.name);
    try {
      const created = await bulkCreateBeds({ field: sources[0].field, beds: copies });
      if (moveSelection.selection && !moveSelection.moved) moveSelection.clear();
      setAreaSelection({ scope: selectionScope, keys: created.map(bed => graphicalObjectKey('bed', bed.id!)), mode: false });
      setLayoutAttempt(attempt => attempt + 1);
    } catch (failure) {
      rememberTakenBedNames(sources[0].field, failure, attemptedNames);
      showGlobalSnackbar({
        severity: 'error',
        message: explainGraphicSaveError(failure, tHierarchy, {
          fallback: tHierarchy('errors.saveBed'),
          unconfirmedFallback: t('fields:graphical.draft.saveUnconfirmed'),
          operation: 'area_save',
        }).message,
      });
    }
  };
  // The keys Ctrl/⌘+D acts on: the move selection, else the multi-selection, else the selected area.
  const duplicationKeys = (target: Element): string[] => {
    const focused = target.closest('[data-graphical-object-target]')?.getAttribute('data-graphical-object-target');
    if (focused && !areaObjects.has(focused)) return [];
    const current = moveSelection.selection;
    if (current) return moveSelection.moved ? []
      : selectionGroups(current).flatMap(group => group.items.map(item => graphicalObjectKey(group.kind, item.id)));
    if (currentAreaSelection.keys.length) return currentAreaSelection.keys;
    if (focused) return /^(bed|field):/.test(focused) ? [focused] : [];
    return dimensionEdit?.kind === 'bed' || dimensionEdit?.kind === 'field'
      ? [graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id)] : [];
  };
  useEffect(() => {
    if (!canEditPhysicalAreas || areaRemoval || cropDraftActive || areaDraft || moveSaving || dimensionSaving
      || (dimensionEdit && dimensionEditChanged(dimensionEdit))) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'd' || !isPrimaryModifierOnly(event)) return;
      const target = event.target;
      if (!(target instanceof Element) || !acceptsGraphicKeys(target)) return;
      const keys = duplicationKeys(target);
      if (!keys.length) return;
      event.preventDefault();
      // A held key would duplicate again on every repeat.
      if (event.repeat) return;
      void duplicateSelectedAreas(keys);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  const getContentBoundsForLocation = (locationId: number): ContentBounds => {
    const layout = locationLayouts.find((item) => item.location.id === locationId);
    if (!layout) {
      return toContentBounds({ width: stageWidth, height: stageHeight });
    }

    const areaBounds = locationId === activeLocationId && activeScene ? activeScene.contentBounds
      : getContentBoundsFromRects(layout.boundary ? [layout.boundary, ...layout.fieldViewModels] : layout.fieldViewModels);
    return (
      areaBounds ??
      toContentBounds({
        width: layout.contentWidth,
        height: layout.contentHeight,
      })
    );
  };

  /** While an area is previewed the content bounds change; the camera stays where the user sees it. */
  const holdCamera = (locationId: number): void => {
    const overview = fitCanvas(getContentBoundsForLocation(locationId));
    setViewportByLocation(previous => (isValidViewport(previous[locationId]) && previous[locationId].scale <= zoomCeiling
      ? previous : { ...previous, [locationId]: overview }));
  };

  // Creating a parcel or bed in Graphic (#1635, #2486): a draft placed or drawn directly in the layout, saved explicitly.
  const [draftError, setDraftError] = useState<string | null>(null);
  /** The server's rejection of a taken name; it applies only while the draft still has that name. */
  const [draftNameError, setDraftNameError] = useState<{ name: string; message: string } | null>(null);
  const stopDraftDraw = useEventCallback(() => {
    const cancel = cancelDraftDrawMouse.current;
    cancelDraftDrawMouse.current = null;
    cancel?.();
    draftTouchTap.current = null;
    setDraftDraw(null);
    setActiveGuides([]);
  });
  const startAreaDraft = (kind: AreaDraft['kind'], parentId: number) => {
    if (activeLocationId === null || !canEditPhysicalAreas || !leaveDimensions()) return;
    objects.close();
    clearAreaSelection();
    holdCamera(activeLocationId);
    setDraftError(null);
    setDraftNameError(null);
    stopDraftDraw();
    setDimensionEdit(null);
    if (kind === 'field') {
      setAreaDraft({ kind, locationId: activeLocationId, parentId, name: '', lengthM: null, widthM: null, position: null });
      return;
    }
    const siblings = beds.filter(bed => bed.field === parentId);
    const lastBed = siblings.at(-1);
    const dimensions = getNewBedDimensions(bedDefaults, lastBed);
    setAreaDraft({
      kind, locationId: activeLocationId, parentId, position: null,
      name: lastBed ? nextFreeName(lastBed.name, siblings.map(bed => bed.name)) : '',
      lengthM: dimensions.length_m, widthM: dimensions.width_m,
    });
  };
  const draftParcel = areaDraft?.kind === 'bed'
    ? activeScene?.parcels.find(parcel => parcel.field.id === areaDraft.parentId) : undefined;
  const draftBlockedReason = draftParcel && !draftParcel.layout.pixelsPerMeter
    ? t('fields:graphical.draft.unmeasuredParcel') : null;
  const draftPlacementIssue = areaDraft && !draftBlockedReason && draftAutoPlacement.noFit
    ? t(areaDraft.kind === 'field' ? 'fields:graphical.draft.noSpaceInLocation' : 'fields:graphical.draft.noSpaceInParcel')
    : null;
  /** The draft's rectangle on screen, in canvas content coordinates (beds: within their parcel). */
  const draftViewRect = (): PlacementRect | null => (areaDraft?.kind === 'field'
    ? activeScene?.fieldRectsById.get(DRAFT_AREA_ID)
    : draftParcel?.layout.bedRects.find(item => item.id === DRAFT_AREA_ID)) ?? null;
  /** The stored-frame position of a rectangle on screen, clamped inside the draft's parent. */
  const storedDraftPosition = (view: PlacementRect): Point | null => {
    if (!areaDraft || !activeLayout) return null;
    const inverseRotation = ((360 - activeLayout.rotation) % 360) as GraphicalRotation;
    let stored: PlacementRect;
    if (areaDraft.kind === 'field') {
      const bounds = { width: activeLayout.contentWidth, height: activeLayout.contentHeight };
      const onWorkspace = clampInsideParent(view, view, bounds);
      const clamped = activeLayout.boundary ? clampInsideBoundary(onWorkspace, view, activeLayout.boundary) : onWorkspace;
      stored = rotateRect({ ...view, ...clamped }, bounds, inverseRotation);
    } else {
      if (!draftParcel) return null;
      const { usableArea, storedUsableArea } = draftParcel.layout;
      stored = rotateRectBetweenSizes({ ...view, ...clampInsideParent(view, view, usableArea) },
        usableArea, storedUsableArea, inverseRotation);
    }
    return { x: Math.max(0, stored.x), y: Math.max(0, stored.y) };
  };
  /** The draft's stored-frame position after moving it on screen by the given meters. */
  const draftStoredPosition = (dxM = 0, dyM = 0): Point | null => {
    const view = draftViewRect();
    return view && storedDraftPosition({
      ...view, x: view.x + dxM * FIELD_WORLD_PX_PER_METER, y: view.y + dyM * FIELD_WORLD_PX_PER_METER,
    });
  };
  /** New measurements keep a user-chosen visible top-left corner while automatic drafts stay auto-placed. */
  const resizeAreaDraft = (values: Pick<AreaDraft, 'name' | 'lengthM' | 'widthM'>) => {
    if (draftDraw) stopDraftDraw();
    const view = draftViewRect();
    const { lengthM, widthM } = values;
    let position = areaDraft?.position ?? null;
    const dimensionsChanged = lengthM !== areaDraft?.lengthM || widthM !== areaDraft?.widthM;
    if (dimensionsChanged && position && activeLayout && lengthM && widthM) {
      const parentWidthM = areaDraft?.kind === 'field' ? pinFieldLocation?.width_m : pinBedParcel?.width_m;
      const parentLengthM = areaDraft?.kind === 'field' ? pinFieldLocation?.length_m : pinBedParcel?.length_m;
      const fitsParent = !(typeof parentWidthM === 'number' && parentWidthM > 0 && widthM > parentWidthM + 1e-7)
        && !(typeof parentLengthM === 'number' && parentLengthM > 0 && lengthM > parentLengthM + 1e-7);
      if (fitsParent && view) {
        const across = isGraphicalLengthHorizontal(activeLayout.rotation);
        position = storedDraftPosition({
          x: view.x, y: view.y,
          width: (across ? lengthM : widthM) * FIELD_WORLD_PX_PER_METER,
          height: (across ? widthM : lengthM) * FIELD_WORLD_PX_PER_METER,
        }) ?? position;
      } else if (fitsParent) {
        if (areaDraft?.kind === 'field' && pinFieldLocation?.width_m && pinFieldLocation?.length_m) {
          const origin = boundaryOriginByLocation[pinFieldLocation.id!] ?? pinnedBoundaryOrigin ?? activeLayout.sceneOrigin;
          const storedBoundary = {
            x: origin.x, y: origin.y,
            width: pinFieldLocation.width_m * FIELD_WORLD_PX_PER_METER,
            height: pinFieldLocation.length_m * FIELD_WORLD_PX_PER_METER,
          };
          position = clampInsideBoundary(
            position, { width: widthM * FIELD_WORLD_PX_PER_METER, height: lengthM * FIELD_WORLD_PX_PER_METER }, storedBoundary,
          );
        } else if (areaDraft?.kind === 'bed' && draftParcel?.layout.storedPixelsPerMeter) {
          const ppm = draftParcel.layout.storedPixelsPerMeter;
          position = clampInsideParent(
            position, { width: widthM * ppm.x, height: lengthM * ppm.y }, draftParcel.layout.storedUsableArea,
          );
        }
      }
    }
    setAreaDraft(draft => draft && { ...draft, ...values, position });
  };
  /** Saves the shown positions of unsaved siblings, so the new saved area does not repack them. */
  const keepUnsavedSiblingsInPlace = async (kind: DimensionEdit['kind'], locationId: number, missingOnly = false) => {
    const pin = missingOnly ? { pin_missing_only: true } : {};
    if (kind === 'field') {
      const fieldLayouts = Object.values(pinnedFieldPositions);
      if (!fieldLayouts.length) return;
      await layoutAPI.saveByLocation(locationId, { ...pin, field_layouts: fieldLayouts, bed_layouts: [] });
      setLayoutsByField(previous => ({ ...pinnedFieldPositions, ...previous }));
      return;
    }
    const bedLayouts = Object.values(pinnedBedPositions);
    if (kind !== 'bed' || !bedLayouts.length) return;
    await layoutAPI.saveByLocation(locationId, { ...pin, field_layouts: [], bed_layouts: bedLayouts });
    setLayoutsByBed(previous => ({ ...pinnedBedPositions, ...previous }));
  };
  const saveAreaDraft = async () => {
    const position = draftStoredPosition();
    if (draftSavingRef.current || !canEditPhysicalAreas || !areaDraft || draftBlockedReason || draftPlacementIssue
      || !position || !areaDraft.lengthM || !areaDraft.widthM || !activeLayout) return;
    stopDraftDraw();
    draftSavingRef.current = true;
    setDraftSaving(true);
    setDraftError(null);
    setDraftNameError(null);
    const values = { name: areaDraft.name.trim(), length_m: areaDraft.lengthM, width_m: areaDraft.widthM, layout: position };
    const locationBoundary = activeLayout.unsavedBoundaryOrigin
      ?? (boundaryOriginByLocation[areaDraft.locationId] ? null : pinnedBoundaryOrigin);
    try {
      await keepUnsavedSiblingsInPlace(areaDraft.kind, areaDraft.locationId);
      const created = areaDraft.kind === 'field'
        ? (await fieldAPI.create({
          ...values, location: areaDraft.parentId,
          ...(locationBoundary ? { location_boundary: locationBoundary } : {}),
        } as unknown as Field)).data
        : (await bedAPI.create({ ...values, field: areaDraft.parentId } as unknown as Bed)).data;
      revealedDuplicate.current = graphicalObjectKey(areaDraft.kind, created.id!);
      setAreaDraft(null);
      refreshAreas();
      showGlobalSnackbar({ severity: 'success', message: t('fields:graphical.draft.created', { name: created.name }) });
    } catch (failure) {
      const { message } = explainGraphicSaveError(failure, tHierarchy, {
        fallback: t('fields:graphical.draft.saveError'),
        unconfirmedFallback: t('fields:graphical.draft.saveUnconfirmed'),
        operation: 'area_save',
      });
      if (isAreaNameTakenError(failure)) setDraftNameError({ name: values.name, message });
      else setDraftError(message);
    } finally {
      draftSavingRef.current = false;
      setDraftSaving(false);
    }
  };
  const [dimensionError, setDimensionError] = useState<string | null>(null);
  const [dimensionErrorRetryable, setDimensionErrorRetryable] = useState(true);
  const [dimensionStale, setDimensionStale] = useState(false);
  const [reviewedMeasurements, setReviewedMeasurements] = useState<string | null>(null);
  const dimensionArea = (kind: DimensionEdit['kind'], id: number) => kind === 'location'
    ? locations.find(item => item.id === id)
    : kind === 'field' ? fields.find(item => item.id === id) : beds.find(item => item.id === id);
  /** Selecting an area shows its toolbar. A deliberate command also focuses the inputs. */
  const startDimensionEdit = (
    kind: DimensionEdit['kind'],
    id: number,
    focusInputs = false,
    correction = false,
    allowModeSwitch = false,
  ) => {
    if (activeLocationId === null || !(allowModeSwitch ? canEditAreas : canEditPhysicalAreas)) return;
    const area = dimensionArea(kind, id);
    if (!area || (correction && !area.geometry?.version_id)) return;
    dismissedHeldArea.current = null;
    const basis = dimensionEditBasis(area);
    const declaredArea = correction && area.geometry?.measurement_basis === 'declared_area'
      ? String(area.area_sqm ?? '') : undefined;
    objects.close();
    clearAreaSelection();
    holdCamera(activeLocationId);
    stopDraftDraw();
    setAreaDraft(null);
    setDimensionError(null);
    setDimensionStale(false);
    setReviewedMeasurements(null);
    typingStep.current = false;
    setDimensionEdit({
      kind, id, locationId: activeLocationId, name: area.name, ...basis, ...basis.original, focusInputs, correction,
      automatic: !correction && !focusInputs && isLocationEditMode(activeLocationId),
      original: { ...basis.original, declaredArea }, declaredArea,
      sceneRevision: layoutMoveRevisions.current.get(activeLocationId),
      ...(kind === 'bed' ? { runsAcross: Boolean(layoutsByBed[id]?.runs_across_parcel) } : {}),
    });
  };
  const enterParcelDimensions = (fieldId: number) => {
    if (activeLocationId === null || !canEditAreas) return;
    if (showModeToggle || controlledInteractionMode !== undefined) {
      setInteractionMode('edit');
    } else {
      setEditableLocationId(activeLocationId);
    }
    startDimensionEdit('field', fieldId, true, false, true);
  };
  const cancelDimensionEdit = () => {
    if (dimensionWrite.current) return;
    if (dimensionEdit) focusAreaTarget(graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id));
    setDimensionEdit(null);
    // Closing the measurements of the one selected area ends that selection too (#2336).
    // A move still saving keeps its selection until it settles; openHeldArea ends it then (#2468).
    if (heldAreaKey && heldAreaKey === dimensionTargetKey) {
      if (movePending.current) dismissedHeldArea.current = heldAreaKey;
      else {
        moveSelection.clear();
        clearAreaSelection();
      }
    }
  };
  /** Escape first drops unsaved measurements, then clears the selection. */
  const escapeDimensionEdit = () => {
    if (dimensionWrite.current) return;
    if (dimensionEdit && dimensionEditChanged(dimensionEdit)) {
      typingStep.current = false;
      setDimensionError(null);
      setReviewedMeasurements(null);
      setDimensionStale(false);
      setDimensionEdit(revertedDimensionEdit(dimensionEdit));
    } else cancelDimensionEdit();
  };
  // Leaving Edit graphic clears an unchanged selection; unsaved measurements stay until saved or cancelled.
  const [dimensionMode, setDimensionMode] = useState(interactionMode);
  const [dimensionScope, setDimensionScope] = useState(selectionScope);
  if (dimensionMode !== interactionMode) {
    setDimensionMode(interactionMode);
    if (dimensionMode === 'edit') {
      setDimensionEdit(null);
      setAreaDraft(null);
      setDraftDraw(null);
      setAreaRemoval(null);
      setMixedAreaRemoval(null);
      setBulkCreateFieldId(null);
      clearAreaSelection();
    }
  }
  if (dimensionScope !== selectionScope) {
    setDimensionScope(selectionScope);
    setDimensionEdit(null);
    setAreaDraft(null);
    setDraftDraw(null);
    setAreaRemoval(null);
    setMixedAreaRemoval(null);
    setBulkCreateFieldId(null);
  }
  /** The one message of a save that changed beds; its Undo is the same step as Ctrl/⌘+Z. */
  const showBedLengthReport = () => {
    const report = bedLengthReport.current;
    bedLengthReport.current = null;
    if (report) showGlobalSnackbar({
      severity: 'success', message: report.message, autoHideDuration: DELETE_UNDO_DURATION_MS,
      ...(report.undo && { actionLabel: t('common:actions.undo'), onAction: report.undo }),
    });
  };
  const loadCurrentDimensions = useEventCallback(async () => {
    const edit = dimensionEdit;
    if (!edit || dimensionWrite.current) return;
    dimensionWrite.current = true;
    setDimensionSaving(true);
    try {
      const api = edit.kind === 'location' ? locationAPI : edit.kind === 'field' ? fieldAPI : bedAPI;
      const { data } = await api.get(edit.id);
      const next = reviewDimensionEdit(edit, data);
      if (!next.expectedGeometry) throw new Error('Missing saved geometry.');
      const layout = await refreshLocationAfterMove(edit.locationId);
      if (selectionScopeRef.current !== selectionScope) return;
      next.sceneRevision = layout?.move_revision;
      if (edit.kind === 'bed') {
        next.runsAcross = layout?.bed_layouts.find(item => item.bed === edit.id)?.runs_across_parcel ?? edit.runsAcross;
      }
      typingStep.current = false;
      setDimensionEdit(current => current === edit ? next : current);
      const { lengthM, widthM } = next.original;
      const saved = lengthM !== null && widthM !== null ? t('fields:graphical.dimensions.reviewed', {
        length: measurements.number(lengthM, 'length'), width: measurements.number(widthM, 'length'),
        unit: measurements.unit('length'),
      }) : t('fields:graphical.dimensions.reviewedMissing');
      setReviewedMeasurements(edit.position ? `${saved} ${t('fields:graphical.dimensions.reviewedHandle')}` : saved);
      setDimensionError(null);
      setDimensionStale(false);
    } catch {
      setDimensionError(t('fields:graphical.dimensions.loadFailed'));
    } finally {
      dimensionWrite.current = false;
      setDimensionSaving(false);
    }
  });
  const leaveDimensions = () => {
    if (!dimensionEdit || !dimensionEditChanged(dimensionEdit)) return true;
    if (dimensionWrite.current) return Boolean(dimensionEdit.automatic);
    if (resizeStart.current || !dimensionEdit.automatic || dimensionError) return false;
    void saveDimensions();
    return dimensionWrite.current;
  };
  /** The measurement save uses the same checked workflow as the List. */
  const saveDimensions = useEventCallback(async (edit: DimensionEdit | null = dimensionEdit) => {
    if (!canEditPhysicalAreas || !edit || dimensionWrite.current || dimensionStale || !dimensionEditChanged(edit)) return;
    const declaredArea = normalizeAreaValue(parseAreaValue(edit.declaredArea));
    const { lengthM, widthM } = edit;
    const valid = edit.declaredArea !== undefined
      ? (declaredArea ?? 0) > 0
      : allowsPartialCorrection(edit) ? Boolean(lengthM || widthM) : Boolean(lengthM && widthM);
    if (!valid) {
      if (edit.automatic) setDimensionError(t('fields:graphical.dimensions.invalid'));
      return;
    }
    const inferred = !edit.automatic || edit.kind === 'location' ? [] : (
      edit.kind === 'field' ? Object.values(pinnedFieldPositions).map(({ field, x, y }) => ({ id: field, x, y }))
        : Object.values(pinnedBedPositions).map(({ bed, x, y }) => ({ id: bed, x, y }))
    ).filter(pin => !edit.position || pin.id !== edit.id);
    const needsSceneRevision = Boolean(edit.position || inferred.length);
    const sceneRevision = edit.position ? edit.sceneRevision : layoutMoveRevisions.current.get(edit.locationId);
    if (!edit.expectedGeometry || (needsSceneRevision && !sceneRevision)) {
      setDimensionStale(true);
      setDimensionError(graphicConflictMessage(t, { subject: edit.kind, actor: 'unknown' },
        edit.position ? 'resizeHandle' : 'measurements'));
      return;
    }
    // The area takes the List's one decimal; the server refuses more.
    const area = declaredArea ?? (lengthM && widthM ? normalizeAreaValue(lengthM * widthM) : undefined);
    dimensionWrite.current = true;
    setDimensionCommit(edit);
    const parcel = edit.kind === 'field' ? fields.find(field => field.id === edit.id) : undefined;
    setCommittedParcelBeds(parcel && lengthM && widthM
      ? previewParcelBeds(parcel, { lengthM, widthM }, beds, layoutsByBed, directParcelCrops(edit.id, layoutSourcePlans))
      : null);
    setDimensionSaving(true);
    setDimensionError(null);
    setDimensionErrorRetryable(true);
    try {
      // A resize with the handles saves the moved position in the same request (#1636).
      const { data } = await growingAreaGeometryAPI.updateFromGraphic(edit.kind, edit.id, {
        ...(edit.declaredArea === undefined ? { length_m: lengthM, width_m: widthM } : {}),
        expected_geometry: { ...edit.expectedGeometry,
          ...(needsSceneRevision && { scene_revision: sceneRevision }),
          ...(inferred.length && { inferred_positions: inferred }),
        },
        ...(edit.kind === 'location' ? { location_boundary: edit.position ?? undefined } : {
          area_sqm: area,
          ...(edit.position && { layout: { ...edit.position,
            ...(edit.kind === 'bed' && { runs_across_parcel: Boolean(edit.runsAcross) }),
          } }),
        }),
      }, { correction: edit.correction, automatic: edit.automatic });
      const changedBeds = 'bed_lengths' in data ? data.bed_lengths : undefined;
      if (changedBeds && !announceGeometryChange(
        { batch_id: changedBeds.batch_id }, undefined, describeBeds(changedBeds, 'saved'),
      )) reportBeds(changedBeds, changedBeds.batch_id, undefined, false);
      if (!edit.automatic && !edit.correction && data.length_m === edit.lengthM && data.width_m === edit.widthM) {
        try { await keepUnsavedSiblingsInPlace(edit.kind, edit.locationId, true); } catch { /* Refresh below. */ }
      }
      const layout = await refreshLocationAfterMove(edit.locationId);
      if (selectionScopeRef.current !== selectionScope) return;
      if (!edit.automatic) {
        setDimensionEdit(null);
        focusAreaTarget(graphicalObjectKey(edit.kind, edit.id));
        // The toolbar's save status confirms the write (#1993); no success toast.
        return;
      }
      const basis = dimensionEditBasis(data);
      setDimensionEdit(current => current?.kind === edit.kind && current.id === edit.id && current.locationId === edit.locationId
        ? {
          ...revertedDimensionEdit(current), ...basis, ...basis.original, focusInputs: false,
          sceneRevision: layout?.move_revision,
        } : current);
    } catch (failure) {
      if (selectionScopeRef.current !== selectionScope) return;
      const code = extractApiErrorCode(failure);
      if (code === 'geometry_preview_required' && edit.automatic) {
        typingStep.current = false;
        setDimensionEdit(revertedDimensionEdit(edit));
        setDimensionError(null);
        setDimensionErrorRetryable(true);
      } else {
        setDimensionEdit(edit);
        if (code === 'geometry_edit_stale') {
          setDimensionStale(true);
          setReviewedMeasurements(null);
          const conflict = readGraphicConflict(failure) ?? { subject: edit.kind, actor: 'unknown' } as const;
          setDimensionError(graphicConflictMessage(t, conflict, edit.position ? 'resizeHandle' : 'measurements'));
          setDimensionErrorRetryable(false);
        } else if (code === 'geometry_preview_required') {
          setDimensionError(t('fields:graphical.dimensions.notSaved'));
          setDimensionErrorRetryable(false);
        } else {
          const explained = explainGraphicSaveError(failure, tHierarchy, {
            fallback: t('fields:graphical.dimensions.saveError'),
            unconfirmedFallback: t('fields:graphical.dimensions.saveUnconfirmed'),
            operation: 'area_save',
          });
          setDimensionError(explained.message);
          setDimensionErrorRetryable(explained.retryable);
        }
      }
    } finally {
      dimensionWrite.current = false;
      setDimensionCommit(null);
      setCommittedParcelBeds(null);
      setDimensionSaving(false);
      showBedLengthReport();
    }
  });
  // Resizing with handles in Edit graphic (#1636, #2486): a Konva Transformer on a proxy of the
  // selected area or active creation draft, so children, stems and labels never scale. Its scale
  // becomes metres and, when a left or top edge moves, a new stored position; nothing persists a visual scale.
  const resizeProxyRef = useRef<Konva.Rect | null>(null);
  const resizeTransformerRef = useRef<Konva.Transformer | null>(null);
  const dimensionResizeKey = dimensionEdit ? graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id) : null;
  const dimensionResizeRect = dimensionEdit && !dimensionEdit.correction && dimensionResizeKey && isLocationEditMode(dimensionEdit.locationId)
    && dimensionEdit.lengthM && dimensionEdit.widthM && !dimensionSaving && !moveSaving
    ? areaObjects.get(dimensionResizeKey)?.rect ?? null : null;
  const draftWorldViewRect = (): PlacementRect | null => {
    const view = draftViewRect();
    if (!view || !areaDraft) return null;
    if (areaDraft.kind === 'field') return view;
    if (!draftParcel) return null;
    return {
      ...view,
      x: draftParcel.rect.x + draftParcel.layout.usableArea.x + view.x,
      y: draftParcel.rect.y + draftParcel.layout.usableArea.y + view.y,
    };
  };
  const draftResizeRect = !dimensionResizeRect && areaDraft && !draftBlockedReason && !draftPlacementIssue
    && !draftSaving && !draftDraw && geometryPreview?.id !== DRAFT_AREA_ID
    && areaDraft.lengthM && areaDraft.widthM && isLocationEditMode(areaDraft.locationId)
    ? draftWorldViewRect() : null;
  const resizeKey = dimensionResizeRect ? dimensionResizeKey
    : draftResizeRect && areaDraft ? graphicalObjectKey(areaDraft.kind, DRAFT_AREA_ID) : null;
  const resizeRect = dimensionResizeRect ?? draftResizeRect;
  const resizeIsDraft = Boolean(!dimensionResizeRect && draftResizeRect && areaDraft);
  const resizeParcel = dimensionEdit?.kind === 'bed'
    ? activeScene?.parcels.find(parcel => parcel.layout.bedRects.some(bed => bed.id === dimensionEdit.id))
    : resizeIsDraft ? draftParcel : undefined;
  /** Where the draft rectangle may be drawn or resized, in canvas content coordinates. */
  const draftDrawLimit = (): PlacementRect | null => {
    if (!areaDraft || !activeLayout || draftBlockedReason) return null;
    if (areaDraft.kind === 'field') {
      return activeLayout.boundary ?? { x: 0, y: 0, width: activeLayout.contentWidth, height: activeLayout.contentHeight };
    }
    if (!draftParcel || !draftParcel.layout.pixelsPerMeter) return null;
    const { rect, layout } = draftParcel;
    return { ...layout.usableArea, x: rect.x + layout.usableArea.x, y: rect.y + layout.usableArea.y };
  };
  /** The measurements and stored position of a handle-resized rectangle, in the unit system's drawing steps. */
  const resizeFromView = (view: PlacementRect, anchor: string, kind: DimensionEdit['kind'], id: number, clampToParent: boolean) => {
    if (!activeLayout) return null;
    const step = FIELD_WORLD_PX_PER_METER * grid.drawStep;
    let bounded = view;
    if (clampToParent) {
      const limit = draftDrawLimit();
      if (limit) {
        const left = Math.max(limit.x, Math.min(limit.x + limit.width - step, view.x));
        const top = Math.max(limit.y, Math.min(limit.y + limit.height - step, view.y));
        const right = Math.min(limit.x + limit.width, Math.max(left + step, view.x + view.width));
        const bottom = Math.min(limit.y + limit.height, Math.max(top + step, view.y + view.height));
        bounded = { x: left, y: top, width: right - left, height: bottom - top };
      }
    }
    const width = Math.max(step, Math.round(bounded.width / step) * step);
    const height = Math.max(step, Math.round(bounded.height / step) * step);
    const snapped = {
      x: anchor.includes('left') ? bounded.x + bounded.width - width : bounded.x,
      y: anchor.includes('top') ? bounded.y + bounded.height - height : bounded.y, width, height,
    };
    const across = metresFromSteps(Math.round(width / step), grid.drawStep);
    const down = metresFromSteps(Math.round(height / step), grid.drawStep);
    const inverseRotation = ((360 - activeLayout.rotation) % 360) as GraphicalRotation;
    let stored: PlacementRect;
    let sizeRotation = activeLayout.rotation;
    if (kind === 'bed') {
      if (!resizeParcel) return null;
      const { rect, layout } = resizeParcel;
      sizeRotation = layout.bedRects.find(bed => bed.id === id)?.placementRotation ?? sizeRotation;
      stored = rotateRectBetweenSizes({
        ...snapped, x: snapped.x - rect.x - layout.usableArea.x, y: snapped.y - rect.y - layout.usableArea.y,
      }, layout.usableArea, layout.storedUsableArea, inverseRotation);
    } else {
      stored = rotateRect(snapped, { width: activeLayout.contentWidth, height: activeLayout.contentHeight },
        inverseRotation);
    }
    const lengthAcross = isGraphicalLengthHorizontal(sizeRotation);
    return {
      snapped, lengthM: lengthAcross ? across : down, widthM: lengthAcross ? down : across,
      position: { x: Math.max(0, stored.x), y: Math.max(0, stored.y) },
    };
  };
  const handleResizeTransform = () => {
    const node = resizeProxyRef.current;
    const transformer = resizeTransformerRef.current;
    if (!node || !transformer) return;
    if (draftResizeStart.current && areaDraft) {
      const next = resizeFromView({
        x: node.x(), y: node.y(), width: node.width() * node.scaleX(), height: node.height() * node.scaleY(),
      }, transformer.getActiveAnchor() ?? '', areaDraft.kind, DRAFT_AREA_ID, true);
      node.scale({ x: 1, y: 1 });
      if (!next) return;
      node.setAttrs(next.snapped);
      setAreaDraft(draft => draft && { ...draft, lengthM: next.lengthM, widthM: next.widthM, position: next.position });
      return;
    }
    const start = resizeStart.current;
    if (!start) return;
    const next = resizeFromView({
      x: node.x(), y: node.y(), width: node.width() * node.scaleX(), height: node.height() * node.scaleY(),
    }, transformer.getActiveAnchor() ?? '', start.kind, start.id, false);
    node.scale({ x: 1, y: 1 });
    if (!next) return;
    node.setAttrs(next.snapped);
    const shown = resizeResult.current;
    if (shown?.lengthM === next.lengthM && shown.widthM === next.widthM
      && shown.position?.x === next.position.x && shown.position.y === next.position.y) return;
    const draft = { ...start, lengthM: next.lengthM, widthM: next.widthM, position: next.position };
    resizeResult.current = draft;
    setDimensionEdit(draft);
  };
  const cancelResize = useEventCallback(() => {
    if (draftResizeStart.current) {
      const previous = draftResizeStart.current;
      draftResizeStart.current = null;
      resizeTransformerRef.current?.stopTransform();
      setAreaDraft(draft => draft && { ...draft, ...previous });
      return true;
    }
    const start = resizeStart.current;
    if (!start) return false;
    resizeStart.current = null;
    resizeResult.current = null;
    resizeTransformerRef.current?.stopTransform();
    setDimensionEdit(start);
    return true;
  });
  useEffect(() => {
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !cancelResize()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', cancelOnEscape, true);
    window.addEventListener('pointercancel', cancelResize, true);
    window.addEventListener('touchcancel', cancelResize, true);
    window.addEventListener('blur', cancelResize);
    return () => {
      window.removeEventListener('keydown', cancelOnEscape, true);
      window.removeEventListener('pointercancel', cancelResize, true);
      window.removeEventListener('touchcancel', cancelResize, true);
      window.removeEventListener('blur', cancelResize);
    };
  }, [cancelResize]);
  useEffect(() => {
    const transformer = resizeTransformerRef.current;
    if (!transformer) return;
    transformer.nodes(resizeProxyRef.current ? [resizeProxyRef.current] : []);
    transformer.getLayer()?.batchDraw();
  }, [resizeKey, resizeRect]);
  const dimensionNotice = !dimensionEdit ? null
    : !(dimensionEdit.original.lengthM && dimensionEdit.original.widthM) ? t(dimensionEdit.kind === 'location'
      ? 'fields:graphical.dimensions.locationNotMeasured' : 'fields:graphical.dimensions.notMeasured')
      : null;
  const areaSizeLabel = (lengthM: number, widthM: number) => {
    const format = (value: number, kind: 'length' | 'area') => measurements.number(value, kind, { maximumFractionDigits: 2 });
    return t('fields:graphical.draw.size', {
      length: format(lengthM, 'length'), width: format(widthM, 'length'), area: format(lengthM * widthM, 'area'),
      unit: measurements.unit('length'), areaUnit: measurements.unit('area'),
    });
  };
  const canDrawAreaDraft = (locationId: number) => Boolean(
    canEditPhysicalAreas && areaDraft?.locationId === locationId && !draftBlockedReason && !draftSaving && draftDrawLimit(),
  );
  const isDraftOwnedNode = (target: Konva.Node | null): boolean => {
    for (let node: Konva.Node | null = target; node; node = node.getParent()) {
      if (node.className === 'Transformer') return true;
      const dragKey = node.getAttr('data-graphical-drag-key');
      const objKey = node.getAttr('data-graphical-object-key');
      if (dragKey === `field:${DRAFT_AREA_ID}` || dragKey === `bed:${DRAFT_AREA_ID}`
        || objKey === `field:${DRAFT_AREA_ID}` || objKey === `bed:${DRAFT_AREA_ID}`) return true;
    }
    return false;
  };
  const isAvailableDraftDrawTarget = (event: KonvaEventObject<MouseEvent | TouchEvent>, point: Point): boolean => {
    const limit = draftDrawLimit();
    if (!areaDraft || !limit) return false;
    if (point.x < limit.x - 1e-6 || point.x > limit.x + limit.width + 1e-6
      || point.y < limit.y - 1e-6 || point.y > limit.y + limit.height + 1e-6) return false;
    const target = event.target as Konva.Node;
    if (isDraftOwnedNode(target)) return false;
    const hitKey = graphicalObjectAt(event);
    if (areaDraft.kind === 'field') {
      return !hitKey || hitKey === `location:${areaDraft.locationId}`;
    }
    return hitKey === `field:${areaDraft.parentId}`;
  };
  const draftDrawSnapping = (locationId: number, bypass: boolean): DrawnAreaSnapping | undefined => {
    if (!areaDraft || !activeLayout || !activeScene) return undefined;
    const enabled = (activeLayout.location.snap_to_path_spacing ?? true) && !bypass;
    const zoom = viewportByLocation[locationId]?.scale ?? 1;
    if (areaDraft.kind === 'field') {
      return {
        enabled, thresholdPx: FIELD_SNAP_THRESHOLD, zoom,
        neighbors: activeLayout.fieldViewModels,
        spacing: {
          centimeters: activeScene.spacing.parcel_path_spacing_cm,
          pixelsPerMeter: { x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER },
        },
      };
    }
    if (!draftParcel || !draftParcel.layout.pixelsPerMeter) return undefined;
    const offsetX = draftParcel.rect.x + draftParcel.layout.usableArea.x;
    const offsetY = draftParcel.rect.y + draftParcel.layout.usableArea.y;
    return {
      enabled, thresholdPx: SNAP_THRESHOLD, zoom,
      neighbors: draftParcel.layout.bedRects.map(bed => ({ ...bed, x: bed.x + offsetX, y: bed.y + offsetY })),
      spacing: {
        centimeters: activeScene.spacing.bed_path_spacing_cm,
        pixelsPerMeter: draftParcel.layout.pixelsPerMeter,
      },
    };
  };
  const applyDraftDraw = useEventCallback((locationId: number, start: Point, current: Point, bypass: boolean): boolean => {
    const limit = draftDrawLimit();
    if (!areaDraft || !activeLayout || !limit) return false;
    const resolved = resolveDrawnAreaRect(start, current, limit, activeLayout.rotation, draftDrawSnapping(locationId, bypass), grid);
    setActiveGuides(resolved?.guides ?? []);
    if (!resolved) return false;
    const inverseRotation = ((360 - activeLayout.rotation) % 360) as GraphicalRotation;
    let position: Point;
    if (areaDraft.kind === 'field') {
      const bounds = { width: activeLayout.contentWidth, height: activeLayout.contentHeight };
      const stored = rotateRect(resolved.rect, bounds, inverseRotation);
      position = { x: Math.max(0, stored.x), y: Math.max(0, stored.y) };
    } else {
      if (!draftParcel) return false;
      const { rect, layout } = draftParcel;
      const inside = {
        ...resolved.rect,
        x: resolved.rect.x - rect.x - layout.usableArea.x,
        y: resolved.rect.y - rect.y - layout.usableArea.y,
      };
      const stored = rotateRectBetweenSizes(inside, layout.usableArea, layout.storedUsableArea, inverseRotation);
      position = { x: Math.max(0, stored.x), y: Math.max(0, stored.y) };
    }
    setDraftError(null);
    setAreaDraft(draft => draft && { ...draft, lengthM: resolved.lengthM, widthM: resolved.widthM, position });
    return true;
  });
  const beginDraftMouseDraw = (locationId: number, event: KonvaEventObject<MouseEvent>): boolean => {
    if (event.evt.button !== 0
      || (lastDraftTouchAt.current > 0 && event.evt.timeStamp - lastDraftTouchAt.current < 500)
      || !canDrawAreaDraft(locationId) || !areaDraft) return false;
    const stage = stageRefs.current[locationId];
    const start = stage?.getRelativePointerPosition();
    if (!stage || !start || !isAvailableDraftDrawTarget(event, start)) return false;
    if (draftDraw?.mode === 'tap' && draftDraw.locationId === locationId) {
      applyDraftDraw(locationId, draftDraw.start, start, hasShift(event.evt));
      stopDraftDraw();
      return true;
    }
    const press = event.evt;
    const previous = { lengthM: areaDraft.lengthM, widthM: areaDraft.widthM, position: areaDraft.position };
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    let moved = false;
    let lastPoint = start;
    const pointAt = (mouse: MouseEvent): Point => {
      const rect = stage.getContent().getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (mouse.clientX - rect.left) / rect.width)) * stage.width();
      const y = Math.max(0, Math.min(1, (mouse.clientY - rect.top) / rect.height)) * stage.height();
      return stage.getAbsoluteTransform().copy().invert().point({ x, y });
    };
    const abortGesture = (restore: boolean) => {
      events.abort();
      if (cancelDraftDrawMouse.current === cancelCurrent) cancelDraftDrawMouse.current = null;
      setDraftDraw(null);
      setActiveGuides([]);
      if (restore) setAreaDraft(draft => draft && { ...draft, ...previous });
    };
    const cancelCurrent = () => abortGesture(true);
    cancelDraftDrawMouse.current = cancelCurrent;
    window.addEventListener('mousemove', mouse => {
      if (!(mouse.buttons & 1)) { abortGesture(true); return; }
      const point = pointAt(mouse);
      lastPoint = point;
      if (!moved && Math.hypot(mouse.clientX - press.clientX, mouse.clientY - press.clientY) > GRAPHICAL_DRAG_DISTANCE) {
        moved = true;
      }
      if (moved) {
        mouse.preventDefault();
        setDraftDraw({ locationId, start, current: point, mode: 'drag', moved: true, previous });
        applyDraftDraw(locationId, start, point, mouse.shiftKey);
      }
    }, options);
    window.addEventListener('mouseup', mouse => {
      if (mouse.button !== 0) return;
      const point = pointAt(mouse);
      lastPoint = point;
      if (!moved && Math.hypot(mouse.clientX - press.clientX, mouse.clientY - press.clientY) > GRAPHICAL_DRAG_DISTANCE) {
        moved = true;
      }
      events.abort();
      if (cancelDraftDrawMouse.current === cancelCurrent) cancelDraftDrawMouse.current = null;
      if (moved) {
        mouse.preventDefault();
        mouse.stopPropagation();
        const suppressClick = (click: MouseEvent) => {
          if (click.detail === 0) return;
          click.preventDefault();
          click.stopImmediatePropagation();
        };
        window.addEventListener('click', suppressClick, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
        applyDraftDraw(locationId, start, point, mouse.shiftKey);
        setDraftDraw(null);
        setActiveGuides([]);
      } else {
        setDraftDraw({ locationId, start, current: start, mode: 'tap', moved: false, previous });
      }
    }, options);
    const onShift = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key === 'Shift' && moved) applyDraftDraw(locationId, start, lastPoint, keyEvent.shiftKey);
    };
    window.addEventListener('keydown', keyEvent => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        keyEvent.stopImmediatePropagation();
        abortGesture(true);
        return;
      }
      onShift(keyEvent);
    }, options);
    window.addEventListener('keyup', onShift, options);
    const cancelPointer = (pointerEvent: PointerEvent) => {
      if (pointerEvent.pointerType !== 'touch' && pointerEvent.isPrimary !== false) abortGesture(true);
    };
    window.addEventListener('pointercancel', cancelPointer, options);
    window.addEventListener('lostpointercapture', cancelPointer, options);
    window.addEventListener('blur', () => abortGesture(true), { signal: events.signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) abortGesture(true); }, options);
    return true;
  };
  const moveDraftTapDraw = (locationId: number, event: KonvaEventObject<MouseEvent>): boolean => {
    if (draftDraw?.mode !== 'tap' || draftDraw.locationId !== locationId) return false;
    const point = stageRefs.current[locationId]?.getRelativePointerPosition();
    if (!point) return true;
    setDraftDraw(current => current && { ...current, current: point });
    applyDraftDraw(locationId, draftDraw.start, point, hasShift(event.evt));
    return true;
  };
  useEffect(() => () => {
    const cancel = cancelDraftDrawMouse.current;
    cancelDraftDrawMouse.current = null;
    cancel?.();
  }, [selectionScope, interactionMode]);
  const focusCreationParent = (kind: AreaDraft['kind'], parentId: number) =>
    focusAreaTarget(graphicalObjectKey(kind === 'field' ? 'location' : 'field', parentId));
  const dimensionHasDraftHistory = Boolean(dimensionEdit && !dimensionEdit.automatic && (dimensionEditChanged(dimensionEdit)
    || dimensionEdit.history?.future.length));
  // Undo and redo of the unsaved measurements (#1780): a resize or a typing burst is one step.
  const stepDimension = (direction: 'undo' | 'redo') => {
    typingStep.current = false;
    setDimensionEdit(edit => edit && (stepDimensionEdit(edit, direction) ?? edit));
  };
  const changeDimensionValues = (lengthM: number | null, widthM: number | null) => {
    const edit = dimensionEdit;
    if (!edit) return;
    if (!dimensionStale) setDimensionError(null);
    if (edit.automatic) {
      setDimensionEdit({ ...edit, lengthM, widthM });
      return;
    }
    const startsStep = !typingStep.current && (lengthM !== edit.lengthM || widthM !== edit.widthM);
    if (startsStep) typingStep.current = true;
    const before = dimensionSnapshot(edit);
    setDimensionEdit(current => {
      if (!current) return current;
      const next = { ...current, lengthM, widthM };
      return startsStep ? recordDimensionStep(next, before) : next;
    });
  };
  useEffect(() => {
    if (!dimensionEdit) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : document.activeElement;
      const shortcut = undoRedoShortcut(event);
      if (shortcut) {
        // Text fields keep their own undo; menus and dialogs are not the drawing.
        if (!dimensionHasDraftHistory || event.defaultPrevented || areaRemoval || isTypingInEditableElement(target)
          || target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
        event.preventDefault();
        if (!dimensionSaving) stepDimension(shortcut);
        return;
      }
      if (event.key !== 'Escape' || event.defaultPrevented || areaRemoval
        || target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"], [data-testid="graphical-area-dimensions"]')
        || isTypingInEditableElement(target)) return;
      escapeDimensionEdit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  const cancelAreaDraft = useEventCallback(() => {
    stopDraftDraw();
    if (areaDraft) focusCreationParent(areaDraft.kind, areaDraft.parentId);
    setAreaDraft(null);
  });
  const hasAreaDraft = Boolean(areaDraft);
  const draftTapPrevious = draftDraw?.mode === 'tap' ? draftDraw.previous : null;
  useEffect(() => {
    if (!hasAreaDraft) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || areaRemoval) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      event.preventDefault();
      if (draftTapPrevious) {
        stopDraftDraw();
        setAreaDraft(draft => draft && { ...draft, ...draftTapPrevious });
        return;
      }
      cancelAreaDraft();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hasAreaDraft, areaRemoval, draftTapPrevious, stopDraftDraw, cancelAreaDraft]);
  const refreshPlantPlans = () => {
    individualPlants.refresh();
    locationPlans.invalidate();
    selectedPlans.refresh();
  };
  const showCommittedUndoOutcome = (outcome: Awaited<ReturnType<typeof committedUndo.revert>>, direction: 'undo' | 'redo' = 'undo') => {
    if (outcome !== 'busy') setHistoryFailed(outcome !== 'undone' && outcome !== 'redone' && outcome !== 'alreadyUndone');
    if (outcome === 'busy' || outcome === 'undone' || outcome === 'redone') return;
    const messageKey = direction === 'redo' ? {
      alreadyUndone: 'alreadyRedone', conflict: 'redoConflict', failed: 'redoFailed', recordsChanged: 'recordsChanged',
    }[outcome] : outcome;
    const baseMessage = t(`fields:graphical.committedUndo.${messageKey}`);
    const message = outcome === 'failed'
      ? explainGraphicSaveError(committedUndo.getLastFailure(), t, {
        fallback: baseMessage,
        unconfirmedFallback: t('fields:graphical.committedUndo.unconfirmed'),
      }).message
      : baseMessage;
    showGlobalSnackbar({
      severity: outcome === 'alreadyUndone' ? 'info' : 'error',
      message,
    });
  };
  const finishPlantBatch = useEventCallback((batchId: number, message: string, scope: string, canReapply: boolean = false) => {
    if (scope !== selectionScope) return;
    objects.close();
    clearPlantSelection();
    locationPlans.invalidate();
    selectedPlans.refresh();
    const undo = async () => {
      const outcome = await committedUndo.revert(batchId);
      showCommittedUndoOutcome(outcome);
      if (outcome !== 'busy') refreshPlantPlans();
    };
    recordCommittedWrite(batchId, canReapply, false, () => dismissActionSnackbar(undo));
    showGlobalSnackbar({
      severity: 'success',
      message,
      ...(canRevertHistory || canReapply ? {
        autoHideDuration: DELETE_UNDO_DURATION_MS,
        actionLabel: t('common:actions.undo'),
        onAction: undo,
      } : {}),
    });
  });
  const finishCropLayoutChange = (batchId: number | null, message: string, automatic = false, canReapply = false) => {
    if (automatic) {
      finishCheckedPlantMove(batchId, selectionScope);
      return;
    }
    if (batchId !== null) finishPlantBatch(batchId, message, selectionScope, canReapply);
    else {
      locationPlans.refresh();
      showGlobalSnackbar({ severity: 'success', message });
    }
  };
  // The direct edit follows the selected layout (#2349), see `directCropCandidate`.
  useEffect(() => {
    if (explicitCropEdit || cropLayout.isPending()) return;
    const current = directCropEdit;
    const candidate = directCropParent && directCropSize && activeLocationId !== null ? directCropCandidate : null;
    // Leaving a layout leaves its fields: a valid unsaved value is saved before the edit moves on.
    if (current && current.plan.id !== candidate?.plan.id && cropLayoutChanged(current) && !cropLayout.problem
      && cropLayoutFromEdit(current)) {
      cropLayout.commit(finishCropLayoutChange);
      return;
    }
    if (!candidate || !directCropParent || !directCropSize || activeLocationId === null) {
      if (current) cropLayout.close();
      return;
    }
    const { plan } = candidate;
    if (current?.plan.id === plan.id && (cropLayoutChanged(current) || showsPlanVersion(current, plan, Boolean(candidate.proposed)))) return;
    const focusInputs = focusDirectCropLayout.current === plan.id;
    focusDirectCropLayout.current = null;
    cropLayout.startDirect(plan, { widthM: directCropSize.width, lengthM: directCropSize.height }, activeLocationId,
      directCropParent.kind !== 'bed' ? layoutScene : undefined, focusInputs, Boolean(candidate.proposed));
  });
  /** Turning a saved layout's rows is one checked edit; the layout stays selected (#2349). */
  const switchCropLayoutDirection = useEventCallback((key: string | null, entry: CropLayoutEntry) => {
    const parent = cropLayoutParent(entry.plan);
    const metrics = parent && areaObjects.get(graphicalObjectKey(parent.kind, parent.id))?.metrics;
    const size = metrics ? parcelMeters(metrics) : null;
    if (key === null || !parent || !size || activeLocationId === null || cropLayout.isPending()) return;
    selectObject(key, [entry.plan.id]);
    if (directCropEdit?.plan.id !== entry.plan.id) {
      cropLayout.startDirect(entry.plan, { widthM: size.width, lengthM: size.height }, activeLocationId,
        parent.kind !== 'bed' ? layoutScene : undefined);
    }
    cropLayout.changeDirection(previous => previous === 'along_length' ? 'across_width' : 'along_length');
    cropLayout.commit(finishCropLayoutChange);
  });
  const removeCropLayoutNow = async (layout: EditableCropLayoutPlan) => {
    if (cropLayoutRemovalPending.current) return;
    cropLayoutRemovalPending.current = true;
    setCropLayoutRemoving(true);
    const scope = selectionScope;
    try {
      finishCropLayoutRemoval(scope, layout,
        await removeCropLayoutPlacement(layout, t, layout.bed == null ? layoutScene : undefined));
    } finally {
      cropLayoutRemovalPending.current = false;
      setCropLayoutRemoving(false);
    }
  };
  const finishCropLayoutRemoval = (scope: string, plan: EditableCropLayoutPlan, result: CropLayoutRemovalResult) => {
    if (scope !== selectionScopeRef.current) return;
    if ('failure' in result) setFailedCropLayoutRemoval({ plan, failure: result.failure });
    else completeCropLayoutRemoval(result.batchId, t('fields:graphical.cropLayout.removed', { name: formatCropDisplayName(plan) }));
  };
  const completeCropLayoutRemoval = (batchId: number | null, message: string) => {
    setFailedCropLayoutRemoval(null);
    cropLayout.close();
    setLayoutAttempt(attempt => attempt + 1);
    // The removal returns a checked receipt: members can also undo and redo their own (#2303).
    finishCropLayoutChange(batchId, message, false, true);
  };
  const commitPlanningRemoval = async (
    plants: readonly GraphicalIndividualPlant[], layouts: readonly EditableCropLayoutPlan[], mode: IndividualRemovalMode,
  ) => {
    const groups = groupPlantsByPlan(plants);
    if (groups.some(group => group.plan.id === undefined || !group.plan.updated_at)) return;
    const stems = groups.map(group => ({
      plan: group.plan.id!, placement_updated_at: group.plan.updated_at!, stems: group.plants.map(plant => plant.stemId),
    }));
    const operations: GraphicPlantingOperation[] = layouts.map(layout => ({
      type: 'layout_removal', plan: layout.id, data: { expected_updated_at: layout.updated_at,
        ...(layout.bed == null && { graphic_scene: layoutScene }) },
    }));
    if (stems.length) operations.push({ type: 'stem_removal', data: { request_id: crypto.randomUUID(), mode, plans: stems } });
    cancelPlanningRemoval();
    const scope = selectionScope;
    if (!layouts.length) {
      const batchId = await individualPlants.removeSavedStems(stems.map(stem => ({ planId: stem.plan, stemIds: stem.stems })), mode);
      if (batchId == null) return;
      const message = t(mode === 'position'
        ? 'fields:individualPlants.removal.savedPositions' : 'fields:individualPlants.removal.savedPlants');
      finishPlantBatch(batchId, message, scope);
      return;
    }
    const committed = await commitGroupedPlanting(operations, false);
    if (!committed) return;
    clearPlantSelection();
    selectionModel.clear();
    if (committed.batchId === null) return;
    // Layouts alone unplace without a confirmation, so they offer Undo like a single removal (#2304).
    if (stems.length) recordCommittedWrite(committed.batchId, false);
    else finishPlantBatch(committed.batchId, t('fields:graphical.cropLayout.removedMany', { count: layouts.length }), scope, true);
  };
  const requestPlanningRemoval = useEventCallback((plant?: GraphicalIndividualPlant, layout?: EditableCropLayoutPlan): boolean => {
    const planningDraft = cropDraftActive && !(activeDraft?.direct && !explicitCropEdit && !directCropEdit);
    if (planningDraft || !areaInteractionEnabled || removingPlants.length || unplacingLayouts.length || failedCropLayoutRemoval
      || cropLayoutRemovalPending.current || areaRemoval || movePending.current || committedUndo.isPending()
      || stemMoveKeys.current || draggedStem || layoutMoveGesture.current) return false;
    const groups = selectionGroups(layoutMoveSelection);
    const useGroup = plant ? selectedPlantKeys.has(plant.key)
      : !layout || groups.some(group => group.items.some(item => item.id === layout.id));
    const plants = plant && !useGroup ? [plant] : useGroup
      ? [...selectedPlantKeys].flatMap(key => plantObjects.get(key) ?? []) : [];
    const items = useGroup ? groups.flatMap(group => group.items.map(item => {
      const entry = cropLayoutsByParent.get(graphicalObjectKey(group.parentType ?? 'bed', group.parentId))?.find(candidate => candidate.plan.id === item.id);
      return entry && !entry.proposed && canEditPlacedCropLayout(entry) && canModifyCropLayout(entry.plan, activeSeasonId)
        ? entry.plan : null;
    })) : [];
    if (items.some(item => item === null)) return false;
    const layouts = items.filter(item => item !== null);
    if (layout && !layouts.length) layouts.push(layout);
    if (!(plants.length || layouts.length) || (plants.length && !individualPlants.canEdit)) return false;
    if (layouts.length === 1 && !plants.length) void removeCropLayoutNow(layouts[0]);
    else if (!plants.length) void commitPlanningRemoval([], layouts, 'position');
    else {
      // Removing plants asks whether their plan keeps the plants (a real decision).
      setRemovingPlants(plants);
      setUnplacingLayouts(layouts);
    }
    return true;
  });
  const requestPlantRemoval = (plant?: GraphicalIndividualPlant) => requestPlanningRemoval(plant);
  const finishCropPlanCreation = (plan: PlantingPlan) => {
    locationPlans.invalidate();
    selectedPlans.refresh();
    bedTasks.refresh();
    if (plan.undo_batch_id != null) {
      finishCheckedPlantMove(plan.undo_batch_id, selectionScope);
      return;
    }
    showGlobalSnackbar({
      severity: 'success', message: t('fields:graphical.planCreated', { bed: plan.bed_name }),
      ...(plan.id && onOpenIndividualPlan ? {
        actionLabel: t('fields:graphical.openPlan'), onAction: () => onOpenIndividualPlan(plan.id!),
      } : {}),
    });
  };
  const deleteCropLayoutPlan = async (plan: EditableCropLayoutPlan) => {
    setDeletingCropLayoutPlan(null);
    try {
      await plantingPlanAPI.delete(plan.id);
      objects.close();
      refreshPlantPlans();
      bedTasks.refresh();
      showGlobalSnackbar({ severity: 'success', message: t('fields:graphical.cropLayout.deletedPlan') });
    } catch (failure) {
      showGlobalSnackbar({
        severity: 'error',
        message: explainGraphicSaveError(failure, t, {
          fallback: t('plantingPlans:errors.delete'),
          unconfirmedFallback: t('fields:graphical.cropLayout.deleteUnconfirmed'),
          operation: 'plan_save',
        }).message,
      });
    }
  };
  const pendingAreaRemovalSyncs = useRef(new Set<Promise<void>>());
  const trackAreaRemovalSync = (promise: Promise<unknown>): Promise<void> => {
    const tracked = promise.then(() => undefined, () => undefined).finally(() => {
      pendingAreaRemovalSyncs.current.delete(tracked);
    });
    pendingAreaRemovalSyncs.current.add(tracked);
    return tracked;
  };
  const waitForAreaRemovalSync = async (signal?: AbortSignal): Promise<void> => {
    while (pendingAreaRemovalSyncs.current.size) {
      signal?.throwIfAborted();
      const pending = Promise.all([...pendingAreaRemovalSyncs.current]);
      if (!signal) {
        await pending;
        continue;
      }
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
        void pending.finally(() => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        });
      });
    }
  };
  /** Resolves once the refreshed areas are shown, so a recheck reads their new layout (#2128). */
  const reconcileAreaRemoval = useEventCallback(() => trackAreaRemovalSync((async () => {
    let refreshed: Promise<unknown> | undefined;
    if (activeLocationId === null) refreshAreas();
    else {
      holdCamera(activeLocationId);
      refreshed = refreshLocationAfterMove(activeLocationId);
    }
    refreshPlantPlans();
    bedTasks.refresh();
    await refreshed;
    await afterCommit();
  })()));
  const refreshAfterListUndo = useEventCallback(() => {
    if (activeLocationId !== null) holdCamera(activeLocationId);
    setLayoutAttempt(attempt => attempt + 1);
    refreshPlantPlans();
    bedTasks.refresh();
  });
  useEffect(() => {
    window.addEventListener(GROWING_AREA_UNDONE_EVENT, refreshAfterListUndo);
    return () => window.removeEventListener(GROWING_AREA_UNDONE_EVENT, refreshAfterListUndo);
  }, [refreshAfterListUndo]);
  const restoreRemovalSelection = useEventCallback((scope: string, keys: string[]) => {
    if (scope === selectionScope && canEditPhysicalAreas && !physicalSelection && !selectedAreaKeys.size && !dimensionEdit) {
      setAreaSelection({ scope, keys, mode: false });
    }
  });
  /** The positions the removal saved stay on screen until the refresh confirms them (#2128). */
  const keepRemovalPositions = ({ kind, graphic_layout: saved }: AreaRemovalReceipt) => {
    if (!saved || saved.location !== activeLocationId) return;
    const { location, inferred_positions: positions, location_boundary: boundary } = saved;
    if (kind === 'field') {
      setLayoutsByField(previous => ({
        ...Object.fromEntries(positions.map(({ id, x, y }) => [id, { field: id, location, x, y }])), ...previous,
      }));
    } else {
      setLayoutsByBed(previous => ({
        ...Object.fromEntries(positions.map(({ id, x, y }) => [id, { bed: id, location, x, y }])), ...previous,
      }));
    }
    if (boundary) setBoundaryOriginByLocation(previous => ({ ...previous, [location]: previous[location] ?? boundary }));
  };
  const finishAreaRemovals = (receipts: readonly AreaRemovalReceipt[], batchId: number) => {
    const restoredKeys = receipts.flatMap(receipt => receipt.targets.map(target => graphicalObjectKey(receipt.kind, target.id)));
    const scope = selectionScope;
    closeObjectOverlays();
    clearAreaSelection();
    if (physicalSelection) moveSelection.clear();
    setDimensionEdit(null);
    for (const receipt of receipts) {
      if (canRevertHistory && activeLocationId !== null && receipt.kind === 'location'
        && receipt.targets.some(target => target.id === activeLocationId)) {
        onLocationRemovedWithHistory?.(activeLocationId);
      }
      keepRemovalPositions(receipt);
      hierarchy.applyRemoval(receipt);
    }
    void reconcileAreaRemoval();
    const undo = canRevertHistory ? () => undoPhysicalRemoval(batchId) : undefined;
    recordCommittedWrite(batchId, false, true, () => {
      if (undo) dismissActionSnackbar(undo);
      restoreRemovalSelection(scope, restoredKeys);
    });
    areaRemovalUndoAction.current = undo;
    showGlobalSnackbar({
      severity: 'success',
      message: receipts.map(receipt => areaRemovalMessage(receipt, tHierarchy)).join(' '),
      // Undo reverts a history batch, which the server allows project admins only.
      ...(undo ? { actionLabel: tHierarchy('common:actions.undo'), onAction: undo } : {}),
    });
  };
  const undoPhysicalRemoval = useEventCallback((batchId: number) => {
    areaRemovalUndoAction.current = undefined;
    return trackAreaRemovalSync((async () => {
      // The same checked revert as Ctrl/⌘+Z, so the removal is never undone twice (#1780).
      const outcome = await committedUndo.revert(batchId, true);
      if (outcome === 'busy') return;
      if (outcome === 'conflict') showGlobalSnackbar({ severity: 'error', message: tHierarchy('removal.undoFailed') });
      else showCommittedUndoOutcome(outcome);
      await reconcileAreaRemoval();
    })());
  });
  const stepCommittedHistory = useEventCallback((direction: 'undo' | 'redo', batchId?: number) => {
    if (activeLocationId === null || movePending.current || moveKeys.current || moveDrag.current
      || stemMoveKeys.current || draggedStem || individualPlants.editor.saving || layoutMoveGesture.current
      || layoutMoveKeys.current.size || cropLayout.saving || dimensionWrite.current
      || (dimensionEdit && dimensionEditChanged(dimensionEdit))) return;
    const action = batchId !== undefined ? committedUndo.revert(batchId, true)
      : direction === 'undo' ? committedUndo.undoLast() : committedUndo.redoLast();
    if (!action) return;
    // History buttons become disabled during the checked write. Keep arrow-key focus in Graphic.
    if (acceptsGraphicKeys(document.activeElement)) focusGraphicWorkspace();
    movePending.current = true;
    setMoveSaving(true);
    void action.then(async outcome => {
      if (outcome === 'busy' || activeLocationRef.current !== activeLocationId) return;
      showCommittedUndoOutcome(outcome, direction);
      await Promise.all([
        cropLayout.refreshSaved(undefined, undefined, direction),
        individualPlants.refreshSavedStemDraft(direction),
      ]);
      if (activeLocationRef.current !== activeLocationId) return;
      refreshPlantPlans();
      const layout = await refreshLocationAfterMove(activeLocationId);
      if (dimensionEdit) {
        const edit = dimensionEdit;
        const api = edit.kind === 'location' ? locationAPI : edit.kind === 'field' ? fieldAPI : bedAPI;
        try {
          const { data } = await api.get(edit.id);
          const basis = dimensionEditBasis(data);
          setDimensionEdit(current => current === edit ? {
            ...current, ...basis, ...basis.original, sceneRevision: layout?.move_revision, focusInputs: false,
          } : current);
        } catch { setDimensionEdit(current => current === edit ? null : current); }
      }
    }).finally(() => {
      movePending.current = false;
      setMoveSaving(false);
    });
  });
  const graphicMounted = useRef(false);
  useEffect(() => {
    graphicMounted.current = true;
    return () => { graphicMounted.current = false; };
  }, []);
  /** The message may outlive its location or Graphic itself, for example in the List. */
  const undoBedLengths = async (batchId: number) => {
    if (graphicMounted.current && activeLocationRef.current !== null) {
      stepCommittedHistory('undo', batchId);
      return;
    }
    const outcome = await committedUndo.revert(batchId, true);
    window.dispatchEvent(new Event(GROWING_AREA_UNDONE_EVENT));
    showCommittedUndoOutcome(outcome);
  };
  useEffect(() => {
    const onCommitted = (event: Event) => {
      const { batchId, graphicScope, bedMessage } = (event as CustomEvent<GeometryChangeCommitted>).detail;
      if (graphicScope && (graphicScope.locationId !== activeLocationId
        || graphicScope.season !== (activeSeasonId ?? null))) return;
      const undo = () => undoBedLengths(batchId);
      if (bedMessage && dimensionWrite.current) {
        event.preventDefault();
        bedLengthReport.current = { message: bedMessage, undo: canRevertHistory ? undo : undefined };
      }
      recordCommittedWrite(batchId, false, true, () => dismissActionSnackbar(undo));
    };
    window.addEventListener(GEOMETRY_CHANGE_COMMITTED_EVENT, onCommitted);
    return () => window.removeEventListener(GEOMETRY_CHANGE_COMMITTED_EVENT, onCommitted);
  });
  const committedControls = {
    canUndo: committedUndo.canUndo,
    canRedo: committedUndo.canRedo,
    onUndo: () => stepCommittedHistory('undo'),
    onRedo: () => stepCommittedHistory('redo'),
  };
  const dimensionUnresolved = Boolean(dimensionEdit && dimensionEditChanged(dimensionEdit));
  const canStartPhysicalAreaAction = canEditPhysicalAreas && areaInteractionEnabled && !areaRemoval
    && !dimensionUnresolved && !dimensionSaving && !moveSaving && !moveSelection.moved
    && !areaPositionDraft && !areaDraft && !cropDraftActive && !draftSaving;
  // The empty-location card asks for a parcel together with Edit areas (#2358). The request
  // waits only for the layout; one that cannot start then (another draft, a change in
  // progress, Edit areas left) is dropped, so it never opens a draft later by surprise.
  const handledParcelDraft = useRef(requestedParcelDraft);
  const layoutSettled = Boolean(activeLocationId && !loading && !error && layoutReady && !layoutFailed);
  const startRequestedParcelDraft = useEventCallback((locationId: number) => startAreaDraft('field', locationId));
  useEffect(() => {
    if (handledParcelDraft.current === requestedParcelDraft || (canEditPhysicalAreas && !layoutSettled)) return;
    handledParcelDraft.current = requestedParcelDraft;
    if (canStartPhysicalAreaAction && activeLocationId !== null) startRequestedParcelDraft(activeLocationId);
  }, [activeLocationId, canEditPhysicalAreas, canStartPhysicalAreaAction, layoutSettled, requestedParcelDraft,
    startRequestedParcelDraft]);
  const selectedPhysicalAreaKeys = physicalSelection
    ? selectionGroups(physicalSelection).flatMap(group => group.items.map(item => graphicalObjectKey(group.kind, item.id)))
    : selectedAreaKeys.size ? [...selectedAreaKeys]
      : dimensionEdit ? [graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id)] : [];
  // One held bed or parcel opens its measurements and actions, as a click on it does (#2336). Unsaved
  // measurements, drafts and running moves keep the sidebar until they are resolved; nothing is written here.
  const heldAreaWaits = Boolean(moveSelection.moved || moveSaving || areaDraft || areaPositionDraft
    || areaRemoval || dimensionUnresolved);
  const openHeldArea = useEventCallback(() => {
    const area = heldAreaKey ? areaObjects.get(heldAreaKey) : undefined;
    if (!area || heldAreaKey === dimensionTargetKey || heldAreaWaits || movePending.current || moveKeys.current
      || moveDrag.current) return;
    if (heldAreaKey === dismissedHeldArea.current) {
      // Its measurements were closed while a move was saving: end the selection now instead (#2468).
      dismissedHeldArea.current = null;
      moveSelection.clear();
      clearAreaSelection();
      return;
    }
    startDimensionEdit(area.type, area.id);
  });
  const heldAreaShown = Boolean(heldAreaKey && areaObjects.has(heldAreaKey));
  useLayoutEffect(() => {
    if (heldAreaKey !== dismissedHeldArea.current) dismissedHeldArea.current = null;
  }, [heldAreaKey]);
  useLayoutEffect(() => {
    if (heldAreaShown && heldAreaKey !== dimensionTargetKey && !heldAreaWaits) queueMicrotask(openHeldArea);
  }, [heldAreaShown, heldAreaKey, dimensionTargetKey, heldAreaWaits, openHeldArea]);
  /** The current scene and shown positions, read again for each check of the removal (#2128). */
  const removalGraphicLayout = useEventCallback((kind: AreaRemovalReceipt['kind'], ids: readonly number[]) => {
    if (kind === 'location' || activeLocationId === null || !activeLayout || !activeScene) return undefined;
    const sceneRevision = layoutMoveRevisions.current.get(activeLocationId);
    const shown = sceneRevision && removalShownPositions(
      kind, ids, activeLayout, activeScene.parcels, { fields: layoutsByField, beds: layoutsByBed },
    );
    return shown ? { scene_revision: sceneRevision, ...shown } satisfies AreaRemovalGraphicLayout : undefined;
  });
  const requestAreaRemoval = (keys: readonly string[]): boolean => {
    if (!canStartPhysicalAreaAction || movePending.current || resizeStart.current || committedUndo.isPending()) return false;
    const selected = keys.flatMap(key => areaObjects.get(key) ?? []);
    if (!selected.length || selected.length !== keys.length) return false;
    const fields = new Set(selected.filter(area => area.type === 'field').map(area => area.id));
    const kinds = new Map<AreaRemovalReceipt['kind'], typeof selected>();
    for (const area of selected) {
      if (area.type === 'bed' && fields.has(bedsById.get(area.id)?.field ?? -1)) continue;
      kinds.set(area.type, [...(kinds.get(area.type) ?? []), area]);
    }
    const requests: AreaRemovalRequest[] = [...kinds].map(([kind, areas]) => ({
      kind, targets: areas.map(area => ({ id: area.id, name: area.name })), season: activeSeasonId ?? null, graphicHistory: true,
      onReconcile: reconcileAreaRemoval,
      graphicLayout: async signal => {
        await waitForAreaRemovalSync(signal);
        return removalGraphicLayout(kind, areas.map(area => area.id));
      },
    }));
    setMixedAreaRemoval(requests.length > 1 ? { requests, checked: [] } : null);
    setAreaRemoval(requests[0]);
    return true;
  };
  const confirmMixedArea = useEventCallback(async (confirmation: AreaRemovalConfirmation, season: number | null) => {
    if (!mixedAreaRemoval) return;
    const { requests, checked } = mixedAreaRemoval;
    const first = { ...requests[0], season };
    if (!checked.length) {
      setMixedAreaRemoval({ requests, checked: [confirmation], season });
      setAreaRemoval({ ...requests[1], season });
      return;
    }
    if (season !== mixedAreaRemoval.season) {
      setMixedAreaRemoval({ requests, checked: [] });
      setAreaRemoval(first);
      return;
    }
    try {
      const { data } = await growingAreaRemovalAPI.confirmGroup([...checked, confirmation]);
      setAreaRemoval(null);
      setMixedAreaRemoval(null);
      finishAreaRemovals(data.removals, data.batch_id);
    } catch (failure) {
      if (extractApiErrorCode(failure) !== 'geometry_preview_stale') throw failure;
      await reconcileAreaRemoval();
      setMixedAreaRemoval({ requests, checked: [] });
      setAreaRemoval(first);
    }
  });
  const removeAreaFromMenu = (key: string) => {
    requestAreaRemoval(selectedPhysicalAreaKeys.includes(key) ? selectedPhysicalAreaKeys : [key]);
  };
  const handleGraphicDelete = useEventCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target;
    if (event.key !== 'Delete' || event.repeat || event.defaultPrevented || event.nativeEvent.isComposing
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || !(target instanceof Element) || !acceptsGraphicKeys(target)) return;
    const key = target.closest('[data-graphical-object-target]')?.getAttribute('data-graphical-object-target');
    const plantKey = key ?? selectedPlantKey ?? graphicEditPlantKey;
    const plant = plantKey ? plantObjects.get(plantKey) : undefined;
    if (plant || (!key && selectedPlantKeys.size)) {
      if (requestPlantRemoval(plant)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const focusedLayout = selectedCropLayout && !selectedCropLayout.proposed && canEditPlacedCropLayout(selectedCropLayout)
      && canModifyCropLayout(selectedCropLayout.plan, activeSeasonId) ? selectedCropLayout.plan : undefined;
    if (!key && (layoutMoveSelection || focusedLayout)) {
      if (requestPlanningRemoval(undefined, focusedLayout)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    // A focused stem or an active stem/crop editor cannot fall through to the area underneath.
    if (key ? !areaObjects.has(key) : graphicEditPlantKey || selectedCropLayout) return;
    const hasGroup = groupSelected && Boolean(physicalSelection || selectedAreaKeys.size);
    const requested = key && !hasGroup ? [key] : selectedPhysicalAreaKeys;
    if (requestAreaRemoval(requested)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  // Rows and areas are saved on release (#2670): the drawing session holds the Add plants draft of the
  // new plan, but nothing unsaved, so saved history and leaving the page stay available.
  const regularToolActive = individualPlants.editor.placing === 'row' || individualPlants.editor.placing === 'area';
  // Placed plants are saved as they are placed (#2716): a direct draft holds nothing unsaved either.
  const drawingSession = Boolean(activeDraft && (activeDraft.direct || (!activeDraft.planId && !activeDraft.stems.length
    && (regularToolActive || cropLayout.edit?.drawing))));
  /** Done: ends the drawing session; the saved layouts and plants stay. Refused while something is not saved. */
  const finishDrawing = useEventCallback(() => {
    if (individualPlants.directUnsaved || !cropLayout.endDrawing()) return false;
    individualPlants.update({ open: false, draft: null, placing: null, error: null, toolNotice: null });
    setPlantingAnchor(null);
    if (activeLocationId !== null) canvasToolsRefs.current[activeLocationId]?.focus({ preventScroll: true });
    return true;
  });
  const drawingHandlers: DrawnLayoutHandlers = {
    onCreated: plan => finishCropPlanCreation(plan),
    onSaved: finishCropLayoutChange,
    onRejected: reason => individualPlants.update({ error: null, toolNotice: {
      problem: { overlap: 'drawOverlap', partLimit: 'drawPartLimit', unsaved: 'drawUnsaved', loadFailed: 'drawLoadFailed' }[reason],
      max: MAX_LAYOUT_PARTS, free: 0, cap: 0,
    } }),
  };
  /** The selected plan's "Draw another row/area", with the reason it is unavailable (#2670). */
  const drawMoreOf = (entry: CropLayoutEntry) => entry.proposed ? null
    : drawMoreFor(entry.plan, { canEdit: canEditIndividualPlants, seasonId: activeSeasonId });
  /** Continues drawing into a saved plan with its crop, date and settings (#2670). */
  const resumeCropLayoutDrawing = useEventCallback((entry: CropLayoutEntry) => {
    const more = drawMoreOf(entry);
    const { plan } = entry;
    const parent = cropLayoutParent(plan);
    const metrics = parent && areaObjects.get(graphicalObjectKey(parent.kind, parent.id))?.metrics;
    const size = metrics ? parcelMeters(metrics) : null;
    if (!more || more.reason || !parent || !size || activeLocationId === null || !individualSeason
      || cropDraftActive && !directCropEdit || cropLayout.isPending() || !plan.updated_at) return;
    const spacing = plan.layout_spacing;
    objects.close();
    setPlacementCursor(null);
    individualPlants.startDraft({ kind: 'location', id: activeLocationId });
    individualPlants.update(value => value.draft ? {
      draft: {
        ...value.draft, crop: plan.crop ?? null, date: plan.planting_date ?? value.draft.date,
        cultivation: plan.cultivation_type ?? '', canopy: plan.estimated_canopy_diameter_m,
      },
      tool: { ...value.tool, plantSpacing: spacing?.in_row_m ?? undefined, rowSpacing: spacing?.row_m ?? undefined },
      placing: more.tool, toolNotice: null,
    } : {});
    cropLayout.resumeDrawing({ ...plan, id: plan.id }, {
      areaKey: graphicalObjectKey(parent.kind, parent.id), locationId: activeLocationId,
      scene: parent.kind !== 'bed' ? layoutScene : undefined, bed: { widthM: size.width, lengthM: size.height },
    }, drawingHandlers);
  });
  // A draft closed or switched to another tool or crop ends its Row/Area drawing session too (#2771),
  // so a later unrelated Redo cannot reopen an abandoned session's header.
  const drawnLayoutsOpen = Boolean(cropLayout.edit?.drawing);
  const drawingSessionKey = activeDraft && !activeDraft.planId
    ? `${activeDraft.requestId}:${individualPlants.editor.placing ?? ''}:${activeDraft.crop ?? ''}:${activeDraft.date}:${activeDraft.cultivation}`
    : null;
  const lastDrawingSessionKey = useRef<string | null>(drawingSessionKey);
  useEffect(() => {
    const changed = lastDrawingSessionKey.current !== drawingSessionKey;
    lastDrawingSessionKey.current = drawingSessionKey;
    if (!drawnLayoutsOpen && (!activeDraft || changed)) cropLayout.endDrawing();
  }, [activeDraft, cropLayout, drawnLayoutsOpen, drawingSessionKey]);
  const cropLayoutHasDraft = Boolean(cropLayout.edit && (cropLayout.edit.drawing
    ? cropLayout.edit.creation || cropLayoutChanged(cropLayout.edit)
    : cropLayout.edit.creation || cropLayout.edit.placingExisting || cropLayoutChanged(cropLayout.edit) || cropLayout.canRedo));
  // One stable Undo/Redo pair for the workspace in both modes (#1993). An open draft keeps its own
  // draft history in its editor, so the saved history waits until the draft is finished.
  const savedHistoryBlocked = Boolean(dimensionSaving || dimensionUnresolved || moveSaving || areaDraft
    || areaRemoval || cropLayoutHasDraft || cropLayout.saving
    || (activeDraft && !drawingSession && (!individualPlants.purePositionEdit || individualPlants.canRedoStems || individualPlants.editor.saving)));
  const workspaceHistory = { ...committedControls,
    canUndo: committedControls.canUndo && !savedHistoryBlocked,
    canRedo: committedControls.canRedo && !savedHistoryBlocked,
  };
  // Starting an edit or creation reveals its fields in a collapsed sidebar; afterwards the sidebar
  // returns to the grower's explicit choice (#1993). Selections never expand it.
  const sidebarEditorKey = cropLayout.edit?.drawing ? 'layout:drawing' : cropLayout.edit?.creation ? `layout:${cropLayout.edit.plan.id ?? 'new'}`
    : activeDraft && individualPlants.editor.open ? `plants:${activeDraft.requestId}`
    : explicitCropEdit ? `layout:${explicitCropEdit.plan.id ?? 'new'}`
      : areaDraft ? `area:${areaDraft.kind}:${areaDraft.parentId}`
        : dimensionEdit ? `dimensions:${dimensionEdit.kind}:${dimensionEdit.id}` : null;
  const [sidebarReveal, setSidebarReveal] = useState({ key: sidebarEditorKey, open: false });
  if (sidebarReveal.key !== sidebarEditorKey) {
    setSidebarReveal({ key: sidebarEditorKey, open: Boolean(sidebarEditorKey
      && !(sidebarEditorKey.startsWith('dimensions:') && !dimensionEdit?.focusInputs)) });
  }
  const sidebarOpen = sidebarExpanded || sidebarReveal.open;
  const toggleSidebar = (expanded: boolean) => {
    setSidebarReveal(reveal => ({ ...reveal, open: false }));
    setSidebarExpanded(expanded);
  };
  // A write that waits in the consequence dialog awaits the user's decision, not the server.
  const geometryChangeOpen = useSyncExternalStore(subscribeGeometryChangeOpen, isGeometryChangeOpen);
  const workspaceWriting = !geometryChangeOpen
    && (moveSaving || dimensionSaving || draftSaving || cropLayout.saving || cropLayoutRemoving || individualPlants.editor.saving);
  const [writingTracked, setWritingTracked] = useState(workspaceWriting);
  if (writingTracked !== workspaceWriting) {
    // A new write supersedes the failed undo or redo.
    setWritingTracked(workspaceWriting);
    if (workspaceWriting) setHistoryFailed(false);
  }
  const workspaceDraft = Boolean(areaDraft || dimensionUnresolved || areaPositionDraft || cropLayoutHasDraft
    || (activeDraft && !drawingSession && !individualPlants.purePositionEdit) || individualPlants.canRedoStems
    || individualPlants.directUnsaved);
  const navigationStatus = workspaceWriting || geometryChangeOpen ? 'saving' : workspaceDraft ? 'dirty' : 'clean';
  useEffect(() => { onDimensionDraftChange?.(navigationStatus); }, [navigationStatus, onDimensionDraftChange]);
  useEffect(() => () => onDimensionDraftChange?.('clean'), [onDimensionDraftChange]);
  const saveState = useGraphicSaveStatus({
    acknowledgedWrites,
    writing: workspaceWriting,
    failed: Boolean((moveError?.locationId === activeLocationId && moveError.message) || cropLayout.error || dimensionError
      || draftError || individualPlants.moveError || individualPlants.editor.error || activeDraft?.conflict || historyFailed),
    confirmation: Boolean(geometryChangeOpen || cropLayout.confirmation || individualPlants.blockedMove || areaRemoval || removingPlants.length
      || failedCropLayoutRemoval || deletingCropLayoutPlan || convertingCropLayout),
    draft: workspaceDraft,
    form: activeDraft?.requestId,
    formHoldsPlanting: cropLayout.edit?.drawing ? !cropLayout.edit.creation : activeDraft?.planId !== undefined,
  });
  const showSaveStatus = canEditAreas || individualPlants.canEdit;
  const saveStatus = showSaveStatus ? saveState.session : null;
  const formSaveStatus = showSaveStatus ? saveState.form : null;
  useEffect(() => { onSaveStatusChange?.(saveStatus); }, [onSaveStatusChange, saveStatus]);
  useEffect(() => () => onSaveStatusChange?.(null), [onSaveStatusChange]);
  // Unsaved measurements keep their shortcuts while a clean selection can use saved history.
  useEffect(() => {
    if ((!committedUndo.canUndo && !committedUndo.canRedo) || areaDraft
      || (activeDraft && !drawingSession && (!individualPlants.purePositionEdit || individualPlants.canRedoStems || individualPlants.editor.saving))
      || cropLayoutHasDraft || cropLayout.saving || dimensionUnresolved || dimensionSaving) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = undoRedoShortcut(event);
      if (!direction || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      // Saved history needs no selection: a click on an area, Escape, a removal or a history button
      // leaves the focus on the workspace region, which the Graphic key guard accepts (#2129).
      const inWorkspace = !target || target === document.body || acceptsGraphicKeys(target)
        || Boolean(physicalSelection || dimensionEdit || cropLayout.edit || activeDraft || graphicEditPlantKey)
        || Boolean(historyToolbarTarget?.contains(target))
        || (activeLocationId !== null && Boolean(locationCanvasRefs.current[activeLocationId]?.contains(target)));
      if (!inWorkspace || isTypingInEditableElement(target)
        || target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      event.preventDefault();
      stepCommittedHistory(direction);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  useEffect(() => {
    const edit = cropLayout.edit;
    if (!edit) return;
    const bed = activeScene?.parcels.flatMap(parcel => parcel.layout.bedRects)
      .find(rect => rect.id === edit.plan.bed);
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (event.defaultPrevented || isTypingInEditableElement(target)
        || target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]')) return;
      if (event.key === 'Escape' && layoutMoveKeys.current.size) {
        layoutMoveKeys.current.clear();
        cropLayout.cancelGesture();
        event.preventDefault();
        return;
      }
      const shortcut = undoRedoShortcut(event);
      if (shortcut && cropLayoutHasDraft) {
        event.preventDefault();
        // A direct edit has no draft steps (#2349): Undo drops its unsaved values like Escape.
        if (cropLayout.saving) return;
        if (!edit.direct) cropLayout[shortcut]();
        else if (shortcut === 'undo') cropLayout.escape();
        return;
      }
      const direction = NUDGE_DIRECTIONS.get(event.key);
      if (!direction || !acceptsGraphicKeys(target) || event.isComposing || !bed
        || cropLayout.saving || moveSaving || committedUndo.isPending()
        || event.altKey || event.ctrlKey || event.metaKey) return;
      if (!layoutMoveKeys.current.size && !cropLayout.beginGesture('move')) return;
      const amount = event.shiftKey ? grid.nudge.large : grid.nudge.small;
      const delta = storedDelta(direction[0] * amount, direction[1] * amount, bed.placementRotation);
      if (!cropLayout.nudge(delta.dx, delta.dy)) {
        cropLayout.cancelGesture();
        return;
      }
      layoutMoveKeys.current.add(event.key);
      event.preventDefault();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (layoutMoveKeys.current.delete(event.key) && !layoutMoveKeys.current.size) {
        cropLayout.endGesture(finishCropLayoutChange);
      }
    };
    const onBlur = () => {
      layoutMoveKeys.current.clear();
      cropLayout.cancelGesture();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });
  const activePlantKey = objects.menu?.key.startsWith('plant:') ? objects.menu.key : selectedPlantKey;
  useEffect(() => {
    if (activePlantKey && !objectModel.has(activePlantKey)) queueMicrotask(closeObjectOverlays);
  }, [activePlantKey, objectModel, closeObjectOverlays]);

  const focusIndividualParent = (parent: PlacementParent) => {
    if (activeLocationId === null) return;
    const rect = objectModel.get(graphicalObjectKey(parent.kind, parent.id))?.rect;
    const bounds = rect ? getContentBoundsFromRects([rect]) : null;
    if (!bounds) return;
    const next = fitCanvas(bounds);
    setViewportByLocation(previous => ({ ...previous, [activeLocationId]: next }));
    locationCanvasRefs.current[activeLocationId]?.scrollIntoView({ block: 'nearest' });
  };

  // A plan opened from List, the plan details or a deep link starts in the plant inspector, or
  // in the position editor when the plan still has no positioned plant to inspect.
  const revealRequestedPlan = useEventCallback(() => {
    const { open, draft, planId, parent, selectedKey } = individualPlants.editor;
    if (!open || draft || planId === null) return;
    const key = selectedKey ? individualPlantObjectKey(selectedKey) : null;
    if (key && objectModel.has(key)) {
      if (!areaInteractionEnabled) return;
      if (parent) focusIndividualParent(parent);
      selectObject(key);
      individualPlants.update({ open: false });
      return;
    }
    const plan = individualPlants.plans.find(item => item.id === planId);
    if (!selectedKey && plan && parent && individualPlants.canEdit) {
      individualPlants.startDraft(parent, plan);
      individualPlants.update({ placing: 'add' });
    }
  });
  useEffect(() => {
    // After the interaction's own reset on enabling, which clears any earlier selection.
    if (layoutReady && areaInteractionEnabled) queueMicrotask(revealRequestedPlan);
  }, [individualPlants.editor, objectModel, layoutReady, areaInteractionEnabled, revealRequestedPlan]);

  // An open draft keeps its unsaved positions: a repeated add request only reveals it.
  const keepOpenDraft = () => {
    if (!individualPlants.editor.draft) return false;
    individualPlants.update({ open: true });
    return true;
  };
  const startTargetedIndividualPlan = useEventCallback((parent: PlacementParent) => {
    if (keepOpenDraft()) return;
    objects.close();
    setPlacementCursor(null);
    individualPlants.startDraft(parent, undefined, undefined, true);
    focusIndividualParent(parent);
  });
  const startAutomaticIndividualPlan = useEventCallback((reference?: PlacementParent) => {
    if (activeLocationId === null || explicitCropEdit || keepOpenDraft()) return;
    objects.close();
    setPlacementCursor(null);
    individualPlants.startDraft(reference ?? { kind: 'location', id: activeLocationId });
  });
  /**
   * Add plants opens the planting editor directly (#2117) on the narrowest selected area: the
   * selected bed or parcel, else the location. Nothing is generated until a tool is used.
   */
  const startCropPlan = useEventCallback((reference?: PlacementParent) => {
    if (activeLocationId === null || !individualSeason || !canEditIndividualPlants || cropDraftActive || editingAreas) return;
    const target: PlacementParent = reference ?? (selectedBedId !== null ? { kind: 'bed', id: selectedBedId }
      : selectedFieldId !== null ? { kind: 'field', id: selectedFieldId } : { kind: 'location', id: activeLocationId });
    startAutomaticIndividualPlan(target);
    // A selected bed or parcel comes into view; the whole location keeps the camera, except on
    // compact layouts, where the planting sheet fit shows any target above the sheet (#2145).
    if (target.kind !== 'location') focusIndividualParent(target);
  });
  const focusRequestedIndividualPlan = useEventCallback(focusIndividualParent);
  const openExistingCropLayout = useEventCallback((planId: number) => {
    if (activeLocationId === null || !canEditIndividualPlants || !objectInteractionEnabled || cropDraftActive) return false;
    const plan = locationPlans.plans.find(item => item.id === planId);
    if (!plan || plan.layout_location_id !== activeLocationId || !canModifyCropLayout(plan, activeSeasonId)) return false;
    const parent = cropLayoutParent(plan);
    if (!parent) return false;
    const key = graphicalObjectKey(parent.kind, parent.id);
    const arrangement = arrangements.get(planId);
    const proposed = arrangement && 'layout' in arrangement ? arrangement.layout : undefined;
    if (plan.layout || proposed) {
      const entry = { plan: proposed ? { ...plan, layout: proposed } : plan, phase: null, proposed: Boolean(proposed) };
      if (!canEditPlacedCropLayout(entry)) return false;
      focusIndividualParent(parent);
      // The object interaction drops its selection in a microtask once it is enabled; a link handled
      // in that same commit selects the layout after it.
      // A layout drawn at the shown date is selected and edited there (#2349); one outside it opens its editor.
      const drawn = (cropLayoutsByParent.get(key) ?? []).some(item => item.plan.id === planId);
      if (drawn && editsCropLayoutDirectly(entry)) {
        setLinkedLayoutFit({ planId, parent, requestKey: `link:${activeLocationId}:${planId}:${Date.now()}` });
        queueMicrotask(() => selectCropLayoutForEditing(key, planId));
      } else openCropLayout(entry, activeLocationId, { focusInputs: true });
      return true;
    }
    const metrics = areaObjects.get(key)?.metrics;
    const size = metrics && parcelMeters(metrics);
    if (!size || !canPlaceCropLayout(plan, activeSeasonId)) return false;
    selectObject(key);
    focusIndividualParent(parent);
    cropLayout.start(plan, { widthM: size.width, lengthM: size.height }, activeLocationId, true, true, undefined,
      parent.kind === 'bed' ? undefined : layoutScene);
    return true;
  });
  const handledCropLayout = useRef<string | null>(null);
  useEffect(() => {
    // The shown crop date decides whether the link selects the drawn layout or opens its editor (#2349).
    // Wait until the canvas width is measured and committed so the initial fallback width cannot over-zoom (#2391).
    if (!requestedCropLayout || requestedCropLayout.locationId !== activeLocationId || !objectInteractionEnabled
      || !stageMeasured || activeSeasonId === undefined || !cropReference || !individualSeason
      || locationPlans.loading || locationPlans.failed || cropDraftActive
      // Open tasks keep a layout drawn outside the shown date, so the choice waits for them (#2671).
      || (showTasks && bedTasks.loading)) return;
    if (handledCropLayout.current === requestedCropLayout.requestKey) return;
    handledCropLayout.current = requestedCropLayout.requestKey;
    if (!openExistingCropLayout(requestedCropLayout.planId)) {
      showGlobalSnackbar({ severity: 'info', message: t('fields:graphical.cropLayout.unavailable') });
    }
  }, [requestedCropLayout, activeLocationId, activeSeasonId, cropReference, individualSeason, objectInteractionEnabled,
    stageMeasured, locationPlans.loading, locationPlans.failed, cropDraftActive, showTasks, bedTasks.loading, openExistingCropLayout, t]);
  const focusedRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!individualCreationTarget || !individualSeason || !canEditIndividualPlants || loading || !layoutReady
      || layoutFailed || activeLocationId !== individualCreationTarget.locationId) return;
    if (individualCreationTarget.free) startAutomaticIndividualPlan(individualCreationTarget.parent);
    else startTargetedIndividualPlan(individualCreationTarget.parent);
    onIndividualCreationHandled?.();
  }, [individualCreationTarget, activeLocationId, individualSeason, canEditIndividualPlants, loading, layoutReady,
    layoutFailed, onIndividualCreationHandled, startTargetedIndividualPlan, startAutomaticIndividualPlan]);
  useEffect(() => {
    const { parent, planId, open } = individualPlants.editor;
    if (!requestedIndividualPlan || planId !== requestedIndividualPlan || !parent || !open || !layoutReady || layoutFailed) return;
    const request = `${activeLocationId}:${requestedIndividualPlan}:${editRequestedIndividualPlan}`;
    if (focusedRequest.current === request) return;
    focusedRequest.current = request;
    focusRequestedIndividualPlan(parent);
  }, [activeLocationId, requestedIndividualPlan, editRequestedIndividualPlan, individualPlants.editor, layoutReady, layoutFailed,
    focusRequestedIndividualPlan]);

  const resetViewport = useEventCallback((locationId: number): void => {
    setBedPlanningScope(null);
    // Camera moves keep the selection; only a menu anchored to the old view closes (#2300).
    objects.closeMenu();
    const next = fitCanvas(getContentBoundsForLocation(locationId));
    setViewportByLocation(previous => ({ ...previous, [locationId]: next }));
  });

  const zoomToAreaAtLocation = useEventCallback((locationId: number, rect: PlacementRect): void => {
    const bounds = getContentBoundsFromRects([rect]);
    if (!bounds) return;
    const next = clampViewportToStage(fitCanvas(bounds), getContentBoundsForLocation(locationId), canvasSize, fitPadding);
    setViewportByLocation(previous => ({ ...previous, [locationId]: next }));
  });

  const toggleGraphicFullscreen = useEventCallback(async (locationId: number) => {
    // Fullscreen only changes the view: the selection and its inspector stay, like on zoom (#2300, #2349).
    objects.closeMenu();
    await toggleFullscreen(locationId);
    focusGraphicWorkspace();
  });

  const updateViewport = (
    locationId: number,
    updater: (current: ViewportState, limits: ZoomLimits) => ViewportState,
  ): void => {
    const bounds = getContentBoundsForLocation(locationId);
    const overview = fitCanvas(bounds);
    setViewportByLocation((prev) => {
      const current = readViewport(prev[locationId], overview);
      const next = updater(current, getZoomLimits(overview.scale, zoomCeiling, current.scale));
      if (next === current) return prev;
      const clamped = clampViewportToStage(next, bounds, canvasSize, fitPadding);
      if (clamped.scale === current.scale && Math.abs(clamped.x - current.x) < 1e-8
        && Math.abs(clamped.y - current.y) < 1e-8) return prev;
      return { ...prev, [locationId]: clamped };
    });
  };

  const handleZoom = useEventCallback((locationId: number, factor: number,
    anchor: Point = { x: stageWidth / 2, y: stageHeight / 2 }): void => {
    objects.closeMenu();
    updateViewport(locationId, (current, limits) => zoomAroundPoint(current, current.scale * factor, anchor, limits));
  });

  const handleRotate = (locationId: number, direction: -1 | 1): void => {
    const layout = locationLayouts.find(item => item.location.id === locationId);
    if (!layout) return;
    objects.close();
    resetTransientInteractionState();
    stopKonvaDragging();
    const bounds = getContentBoundsForLocation(locationId);
    const overview = fitCanvas(bounds);
    const turn = turnRotation(0, direction);
    const size = { width: layout.contentWidth, height: layout.contentHeight };
    const rotatedBounds = getContentBoundsFromRects([
      rotateRect({ x: bounds.minX, y: bounds.minY, ...getBoundsSize(bounds) }, size, turn),
    ]);
    setCameraState(previous => {
      const rotations = { ...previous.rotations,
        [locationId]: turnRotation(previous.rotations[locationId] ?? DEFAULT_GRAPHICAL_ROTATION, direction) };
      const viewports = { ...previous.viewports };
      const saved = readViewport(viewports[locationId], overview);
      if (rotatedBounds && (Math.abs(saved.scale - overview.scale) > 1e-8
        || Math.abs(saved.x - overview.x) > 1e-8 || Math.abs(saved.y - overview.y) > 1e-8)) {
        const next = rotateViewport(saved, size, canvasSize, turn, fitPadding);
        viewports[locationId] = clampViewportToStage(next, rotatedBounds, canvasSize, fitPadding);
      } else {
        delete viewports[locationId];
      }
      return { rotations, viewports };
    });
  };

  const handlePanByOffset = useEventCallback((
    locationId: number,
    deltaX: number,
    deltaY: number,
  ): void => {
    updateViewport(locationId, (current) => ({
      ...current,
      x: current.x + deltaX,
      y: current.y + deltaY,
    }));
  });

  // The dimension toolbar (#1776) takes its height from the drawing area, never from the page,
  // so layouts and the fitted overview keep the measured stage size.
  const [measuredToolbarHeight, contextToolbarRef, syncToolbarHeight] = useGraphicControlHeight();
  // On wide layouts the contextual editors sit in the sidebar (#1993) and leave the drawing's height alone.
  const contextToolbarHeight = wideSidebar ? 0 : measuredToolbarHeight;
  const editorToolbarRef = wideSidebar ? undefined : contextToolbarRef;
  // A placement still fits its bed when it opens in the sidebar, as it did when it shortened the drawing.
  const placementSignal = wideSidebar ? (explicitCropEdit || layoutMoveSelection?.group ? 1 : 0) : contextToolbarHeight;
  const drawingHeight = Math.max(1, stageHeight - contextToolbarHeight);
  const scaleBesideLegend = drawingHeight < SCALE_INDICATOR_MIN_CANVAS_HEIGHT;
  // Re-measure control and phone sheet heights synchronously before paint so
  // rotation, keyboard changes, hint dismissal and sheet toggles never paint
  // a frame using the previous ResizeObserver measurement (#3026).
  useLayoutEffect(() => {
    syncOptionalHintHeight();
    if (!compactPlanting) return;
    syncSidebarSheetHeight();
    syncIndividualSheetHeight();
    syncToolbarHeight();
  }, [
    compactPlanting,
    measuredStageHeight,
    stageWidth,
    sheetExpanded,
    optionalPlanningHint.show,
    inspectedKey,
    syncOptionalHintHeight,
    syncSidebarSheetHeight,
    syncIndividualSheetHeight,
    syncToolbarHeight,
  ]);
  // While the toolbar is open the drawing starts lower. The camera follows, so the picture
  // stays where it was, except that a selected area near the top moves down just enough to
  // stay uncovered. Closing the toolbar undoes the same shift.
  const fittedPlacementViewport = useRef<ViewportState | null>(null);
  const toolbarShift = useRef({ height: 0, offset: 0, stageWidth: 0, stageHeight: 0 });
  useLayoutEffect(() => {
    const previous = toolbarShift.current;
    const stageResized = previous.stageWidth !== stageWidth || previous.stageHeight !== stageHeight;
    if ((!stageResized && placementSignal === previous.height) || activeLocationId === null) return;
    const measurement = { height: placementSignal, stageWidth, stageHeight };
    // Fit after the toolbar is measured and when the available canvas changes size.
    const placementBed = explicitCropEdit?.plan.bed ?? layoutMoveSelection?.parentId;
    const fitPlacement = explicitCropEdit?.placingExisting || explicitCropEdit?.creation
      || (compactPlanting && explicitCropEdit) || (objects.device === 'touch' && layoutMoveSelection?.group);
    // The stage and sheet resize independently during rotation. Finish fitting the bed
    // after either measurement settles, until the grower takes control of the camera.
    const stillFitted = fittedPlacementViewport.current === viewportByLocation[activeLocationId];
    if (fitPlacement && placementSignal > 0 && placementBed != null && (stageResized || previous.height === 0 || stillFitted)) {
      const rect = areaObjects.get(graphicalObjectKey('bed', placementBed))?.rect;
      const bounds = rect && getContentBoundsFromRects([rect]);
      if (bounds) {
        const padding = getFitViewportPadding(stageWidth, drawingHeight);
        const next = fitBoundsToStage(bounds, { width: stageWidth, height: drawingHeight }, {
          ...padding, top: Math.min(padding.top, drawingHeight * 0.2),
        }, zoomCeiling);
        fittedPlacementViewport.current = next;
        toolbarShift.current = { ...measurement, offset: 0 };
        setViewportByLocation(viewports => ({ ...viewports, [activeLocationId]: next }));
        return;
      }
    }
    fittedPlacementViewport.current = null;
    const overview = fitCanvas(getContentBoundsForLocation(activeLocationId));
    const current = readViewport(viewportByLocation[activeLocationId], overview);
    let offset = 0;
    if (contextToolbarHeight > 0 && !(compactPlanting && explicitCropEdit)) {
      const key = dimensionEdit ? graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id) : null;
      const rect = key ? areaObjects.get(key)?.rect : undefined;
      const top = rect ? current.y + rect.y * current.scale : Infinity;
      offset = previous.height > 0 ? previous.offset
        : Math.min(contextToolbarHeight, Math.max(0, top - TOOLBAR_SELECTION_MARGIN));
    }
    toolbarShift.current = { ...measurement, offset };
    // Not clamped like a pan: the picture moves by exactly this difference.
    const dy = previous.offset - offset;
    if (dy) setViewportByLocation(viewports => ({ ...viewports, [activeLocationId]: { ...current, y: current.y + dy } }));
  // Runs when the toolbar opens, closes or wraps, or the stage changes size.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placementSignal, stageWidth, stageHeight]);

  // On compact layouts the planting sheet takes its height from the drawing (#2145). The camera
  // fits the editor's target (bed, parcel, else the location) into the canvas left above the
  // sheet once the sheet is measured, and again whenever the sheet changes height, until the
  // grower pans or zooms; a new canvas width (rotation) always fits it again.
  const draftFitRequest = compactPlanting && activeDraft && individualPlants.editor.open
    ? `${activeLocationId}:${activeDraft.requestId}` : null;
  const linkedFitRequest = compactPlanting && linkedLayoutFit && linkedLayoutFitActive ? linkedLayoutFit.requestKey : null;
  const plantingFitRequest = activeLocationId !== null && individualSeason && !isLocationEditMode(activeLocationId)
    ? draftFitRequest ?? linkedFitRequest : null;
  const plantingFitParent = plantingFitRequest ? (draftFitRequest ? activeDraft?.parent : linkedLayoutFit?.parent) : undefined;
  const plantingFitRect = plantingFitParent && plantingFitParent.kind !== 'location'
    ? areaObjects.get(graphicalObjectKey(plantingFitParent.kind, plantingFitParent.id))?.rect : undefined;
  const plantingFitTarget = plantingFitParent?.kind === 'location' ? getContentBoundsForLocation(plantingFitParent.id)
    : plantingFitRect ? getContentBoundsFromRects([plantingFitRect]) : null;
  const plantingFitGeometry = plantingFitTarget
    && [plantingFitTarget.minX, plantingFitTarget.minY, plantingFitTarget.maxX, plantingFitTarget.maxY].join();
  const plantingFit = useRef<TargetFit | null>(null);
  useLayoutEffect(() => {
    if (!plantingFitRequest) plantingFit.current = null;
    if (!plantingFitRequest || !plantingFitTarget || activeLocationId === null
      || !shouldFitTarget(plantingFit.current, plantingFitRequest, stageWidth, viewportByLocation[activeLocationId])) return;
    const next = fitTargetToStage(plantingFitTarget, getContentBoundsForLocation(activeLocationId),
      { width: stageWidth, height: drawingHeight }, fitPadding, zoomCeiling, fitPadding);
    plantingFit.current = { request: plantingFitRequest, stageWidth, viewport: next };
    setViewportByLocation(viewports => ({ ...viewports, [activeLocationId]: next }));
  // Runs when the editor opens, its target's geometry changes, or the canvas changes size.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plantingFitRequest, plantingFitGeometry, stageWidth, drawingHeight]);

  const handleStageWheel = (
    locationId: number,
    event: KonvaEventObject<WheelEvent>,
  ): void => {
    const pointer = stageRefs.current[locationId]?.getPointerPosition();
    if (!pointer || !event.evt.deltaY) return;
    event.evt.preventDefault();
    const direction = event.evt.deltaY > 0 ? 1 / ZOOM_STEP : ZOOM_STEP;
    handleZoom(locationId, direction, pointer);
  };

  const handleStageDoubleTap = (locationId: number): void => {
    // Two quick corner taps of a drawing are not a zoom gesture.
    if (!layoutMoveSelection && !individualPlants.editor.placing && !areaDraft) handleZoom(locationId, ZOOM_STEP);
  };

  const canStartPanSession = (
    event: KonvaEventObject<MouseEvent | TouchEvent>,
  ): boolean => {
    const target = event.target;
    const stage = target?.getStage?.();
    if (!stage || (target !== stage && !target.hasName("individual-placement-surface") && !objects.isObjectTarget(event)
      && !(editingAreas && graphicalObjectAt(event) === `location:${activeLocationId}`))) {
      return false;
    }
    if ("button" in event.evt && event.evt.button !== 0) {
      return false;
    }
    if ("touches" in event.evt && event.evt.touches.length > 1) {
      return false;
    }
    const key = target === stage ? null : graphicalObjectAt(event);
    if (key && pressDragsSavedStem(plantObjects.get(key), 'touches' in event.evt)) return false;
    if (target !== stage && (target as Konva.Node).getAttr('data-draft-stem') && target.getParent()?.draggable()) return false;
    if (target !== stage && selectionGroups(layoutMoveSelection).some(group => group.items.some(
      item => item.id === (target as Konva.Node).getAttr('data-crop-layout-plan'),
    ))) return false;
    return true;
  };

  const beginPanSession = (
    locationId: number,
    viewport: ViewportState,
    event: KonvaEventObject<MouseEvent | TouchEvent>,
  ): void => {
    if (!canStartPanSession(event)) {
      panSessionRef.current[locationId] = null;
      return;
    }
    const pointer = stageRefs.current[locationId]?.getPointerPosition();
    if (!pointer) {
      return;
    }
    panSessionRef.current[locationId] = startPanSession(viewport, pointer);
  };

  const continuePanSession = (
    locationId: number,
    event: KonvaEventObject<MouseEvent | TouchEvent>,
  ): void => {
    const session = panSessionRef.current[locationId];
    if (!session) {
      return;
    }
    const pointer = stageRefs.current[locationId]?.getPointerPosition();
    if (!pointer) {
      return;
    }
    if (Math.hypot(pointer.x - session.startPointerX, pointer.y - session.startPointerY) <= GRAPHICAL_DRAG_DISTANCE) return;
    if ("touches" in event.evt) {
      event.evt.preventDefault();
    }
    updateViewport(locationId, (current) =>
      panViewport(session, pointer, current.scale),
    );
  };

  const endPanSession = (locationId: number): void => {
    panSessionRef.current[locationId] = null;
  };

  const cancelObjectGesturesForPinch = (locationId: number): void => {
    if (activePinches.current.has(locationId)) return;
    activePinches.current.add(locationId);
    setSelectionBox(null);
    draftTouchTap.current = null;
    savedStemPress.current = null;
    cancelAreaGesture();
    cancelLayoutMoveGesture();
    objects.cancelPress();
    objects.closeMenu();
    endPanSession(locationId);
    stopKonvaDragging();
  };

  const handleStageTouchMove = (
    locationId: number,
    event: KonvaEventObject<TouchEvent>,
  ): void => {
    const stage = stageRefs.current[locationId];
    const touches = event.evt.touches;
    if (!stage) {
      return;
    }

    if (touches.length === 1) {
      if (activePinches.current.has(locationId)) return;
      if (draftTouchTap.current?.locationId === locationId) {
        const touch = touches[0];
        if (Math.hypot(touch.clientX - draftTouchTap.current.screen.x, touch.clientY - draftTouchTap.current.screen.y)
          > GRAPHICAL_DRAG_DISTANCE) {
          draftTouchTap.current = null;
        }
      }
      if (boxPointerMove(locationId)) { event.evt.preventDefault(); return; }
      pinchStateRef.current[locationId] = null;
      if (!panSessionRef.current[locationId]) return;
      continuePanSession(locationId, event);
      return;
    }

    if (touches.length !== 2) {
      pinchStateRef.current[locationId] = null;
      endPanSession(locationId);
      return;
    }

    cancelObjectGesturesForPinch(locationId);
    event.evt.preventDefault();
    const first = touches[0];
    const second = touches[1];
    const canvas = stage.getContent().getBoundingClientRect();
    const center = { x: (first.clientX + second.clientX) / 2 - canvas.left,
      y: (first.clientY + second.clientY) / 2 - canvas.top };
    const distance = Math.hypot(
      second.clientX - first.clientX,
      second.clientY - first.clientY,
    );
    const lastPinch = pinchStateRef.current[locationId];

    if (!lastPinch) {
      pinchStateRef.current[locationId] = { center, distance };
      return;
    }

    const scaleFactor = distance / Math.max(lastPinch.distance, 1);
    updateViewport(locationId, (current, limits) =>
      zoomAroundPoint(current, current.scale * scaleFactor, lastPinch.center, limits, center));

    pinchStateRef.current[locationId] = { center, distance };
  };

  const canDragPhysicalArea = canEditAreas && !moveSaving && !areaDraft && !cropDraftActive && !dimensionSaving
    && !individualPlants.editor.saving && !(dimensionEdit && dimensionEditChanged(dimensionEdit));
  const areaNameCursorRef = useRef(false);

  const buildAreaDragOptions = (
    node: Konva.Node,
    session: AreaMoveSession,
    kind: MoveSelection['kind'],
    parentId: number,
    options: AreaMoveDragOptions,
  ): AreaDragOptions => {
    const { selection, groups } = session;
    const { toStoredDelta, ...rules } = areaMovePosition(session, options.area);
    const offset = options.offset ?? { x: 0, y: 0 };
    return {
      ...options,
      ...rules,
      blocked: () => activePinches.current.has(selection.locationId),
      neighbors: options.neighbors.filter(neighbor => !groups.some(group => group.request.kind === kind
        && group.request.parent === parentId && group.request.ids.includes(neighbor.id))),
      onPreview: position => {
        if (position) {
          const delta = toStoredDelta(position);
          previewAreaMove(session, delta.dx, delta.dy);
        } else {
          moveSelection.show(session.previousSelection);
          setMoveOverlapping(false);
        }
      },
      onDrop: position => {
        const delta = toStoredDelta(position);
        void commitAreaMove(session, delta.dx, delta.dy).then(saved => {
          if (!saved && node.getStage?.()) {
            node.position({ x: options.area.x + offset.x, y: options.area.y + offset.y });
            node.getLayer?.()?.batchDraw();
          }
        });
      },
    };
  };

  const beginAreaNameDrag = (
    locationId: number,
    event: KonvaEventObject<MouseEvent | TouchEvent>,
  ): boolean => {
    if (!editingAreas || !canDragPhysicalArea || nameTargetsDisabled || moveKeys.current
      || activePinches.current.has(locationId) || !isLocationEditMode(locationId)) return false;
    if ('button' in event.evt && event.evt.button !== 0) return false;
    if ('touches' in event.evt && event.evt.touches.length !== 1) return false;
    const hit = resolveAreaNameHit(event);
    if (!hit || hit.kind !== 'field') return false;
    const stage = stageRefs.current[locationId];
    const initialOptions = fieldDragOptionsRef.current.get(hit.id);
    if (!stage || !initialOptions) return false;
    areaNameDragRef.current.cancel?.();
    areaNameDragRef.current = { cancel: null, active: true, consumed: false };
    let activeDrag: {
      node: Konva.Node;
      drag: AreaDragOptions;
      startArea: Point;
      worldStart: Point;
    } | null = null;
    const stop = trackGraphicalAreaNameDrag(stage, event.evt, {
      start: (worldStart, worldCurrent, evt) => {
        if (activePinches.current.has(locationId) || moveKeys.current) return false;
        const described = moveTargets.get(hit.key);
        const latestOptions = fieldDragOptionsRef.current.get(hit.id) ?? initialOptions;
        const node = stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === `field-group-${hit.id}`);
        if (!described || !node) return false;
        const session = startAreaMove(described);
        if (!session) return false;
        areaNameDragRef.current.consumed = true;
        objects.cancelPress();
        setGraphicEditPlant(null);
        endPanSession(locationId);
        stopKonvaDragging();
        const drag = buildAreaDragOptions(node, session, 'field', described.target.parentId, latestOptions);
        moveDrag.current = { node, drag };
        activeDrag = { node, drag, startArea: { x: latestOptions.area.x, y: latestOptions.area.y }, worldStart };
        const raw = {
          x: latestOptions.area.x + (worldCurrent.x - worldStart.x),
          y: latestOptions.area.y + (worldCurrent.y - worldStart.y),
        };
        areaDrag.step(node, raw, hasShift(evt), drag);
        return true;
      },
      move: (worldCurrent, evt) => {
        if (!activeDrag) return;
        const raw = {
          x: activeDrag.startArea.x + (worldCurrent.x - activeDrag.worldStart.x),
          y: activeDrag.startArea.y + (worldCurrent.y - activeDrag.worldStart.y),
        };
        areaDrag.step(activeDrag.node, raw, hasShift(evt), activeDrag.drag);
      },
      end: (worldCurrent, evt) => {
        const current = activeDrag;
        activeDrag = null;
        areaNameDragRef.current.cancel = null;
        areaNameDragRef.current.active = false;
        if (!current) return;
        moveDrag.current = null;
        const raw = worldCurrent ? {
          x: current.startArea.x + (worldCurrent.x - current.worldStart.x),
          y: current.startArea.y + (worldCurrent.y - current.worldStart.y),
        } : null;
        areaDrag.finish(current.node, raw, hasShift(evt), current.drag, !worldCurrent);
      },
      cancel: () => {
        const current = activeDrag;
        activeDrag = null;
        areaNameDragRef.current.cancel = null;
        areaNameDragRef.current.active = false;
        if (!current) return;
        areaNameDragRef.current.consumed = true;
        moveDrag.current = null;
        areaDrag.cancel();
        setMoveOverlapping(false);
      },
    });
    areaNameDragRef.current.cancel = stop;
    return true;
  };

  const handleStageMouseDown = (
    locationId: number,
    viewport: ViewportState,
    event: KonvaEventObject<MouseEvent>,
  ): void => {
    cancelMouseBox.current?.();
    consumedBox.current = false;
    areaNameDragRef.current.consumed = false;
    if (beginDraftMouseDraw(locationId, event)) return;
    if (areaDraft) return;
    objects.beginStage(event);
    captureSavedStemPress(graphicalObjectAt(event));
    if (beginAreaNameDrag(locationId, event)) return;
    if (beginMouseBox(locationId, event)) return;
    // An active row or area tool draws with the mouse instead of panning (#2117).
    const tool = individualPlants.editor.placing;
    if ((tool === 'row' || tool === 'area') && (event.target as Konva.Node).hasName?.('individual-placement-surface')) return;
    // Without any selection to make, a plain drag keeps panning the view.
    beginPanSession(locationId, viewport, event);
  };

  const handleStageMouseMove = (
    locationId: number,
    event: KonvaEventObject<MouseEvent>,
  ): void => {
    if (moveDraftTapDraw(locationId, event)) return;
    if (cancelDraftDrawMouse.current || cancelMouseBox.current || areaNameDragRef.current.active) return;
    objects.moveStage(event);
    if (hoverPointer && !event.evt.buttons && !isSelectionHandle(event.target)) {
      const stage = event.target.getStage();
      if (editingAreas) {
        areaNameCursorRef.current = false;
        if (canDrawAreaDraft(locationId)) {
          const point = stage?.getRelativePointerPosition();
          const overDraft = isDraftOwnedNode(event.target as Konva.Node);
          const canDrawHere = Boolean(point && isAvailableDraftDrawTarget(event, point));
          if (stage) stage.container().style.cursor = overDraft ? 'move' : canDrawHere ? 'crosshair' : '';
        } else {
          const nameHit = resolveAreaNameHit(event);
          if (nameHit) {
            if (stage) stage.container().style.cursor = canDragPhysicalArea ? 'move' : 'pointer';
          } else {
            const key = graphicalObjectAt(event);
            const target = key ? event.target.getParent() : null;
            const parentFieldId = key?.startsWith('bed:') ? bedsById.get(Number(key.slice(4)))?.field : undefined;
            const movesParentParcel = parentFieldId !== undefined
              && areaSelectedBeforePress('field', parentFieldId) && canDragPhysicalArea;
            const draggable = Boolean(key && target?.getAttr('data-graphical-drag-key') === key && target.draggable())
              || movesParentParcel;
            const selectable = key && (canEditAreas && areaObjects.has(key) || editGraphicStems && plantObjects.has(key));
            const boxes = !movesParentParcel && draggable && target && boxesInsideParcel(target, event);
            if (stage) stage.container().style.cursor = boxes ? 'crosshair' : draggable ? 'move' : selectable ? 'pointer' : '';
          }
        }
      } else if (stage) {
        const nameHit = resolveAreaNameHit(event);
        if (nameHit) {
          stage.container().style.cursor = 'pointer';
          areaNameCursorRef.current = true;
        } else if (areaNameCursorRef.current) {
          stage.container().style.cursor = '';
          areaNameCursorRef.current = false;
        }
      }
    }
    continuePanSession(locationId, event);
  };

  const handleStageMouseUp = (locationId: number): void => {
    endPanSession(locationId);
  };

  const handleStageTouchStart = (
    locationId: number,
    viewport: ViewportState,
    event: KonvaEventObject<TouchEvent>,
  ): void => {
    const touches = event.evt.touches;
    consumedBox.current = false;
    areaNameDragRef.current.consumed = false;
    if (touches.length === 1) {
      pinchStateRef.current[locationId] = null;
      activePinches.current.delete(locationId);
    }
    if (touches.length === 1 && canDrawAreaDraft(locationId)) {
      const point = stageRefs.current[locationId]?.getRelativePointerPosition();
      if (point && isAvailableDraftDrawTarget(event, point)) {
        draftTouchTap.current = { locationId, screen: { x: touches[0].clientX, y: touches[0].clientY }, point };
      } else {
        draftTouchTap.current = null;
      }
      // Keep one-finger touch pan available while creating an area; a clean tap completes a corner (#2486).
      if (!isDraftOwnedNode(event.target as Konva.Node)) beginPanSession(locationId, viewport, event);
      return;
    }
    if (touches.length === 1 && boxPointerDown(locationId, event)) return;
    if (areaDraft) {
      if (touches.length === 1 && !isDraftOwnedNode(event.target as Konva.Node)) beginPanSession(locationId, viewport, event);
      else if (touches.length > 1) cancelObjectGesturesForPinch(locationId);
      return;
    }
    objects.beginStage(event);
    captureSavedStemPress(graphicalObjectAt(event), true);
    if (touches.length === 1) {
      if (beginAreaNameDrag(locationId, event)) return;
      beginPanSession(locationId, viewport, event);
      return;
    }
    if (touches.length > 1) {
      cancelObjectGesturesForPinch(locationId);
    }
  };

  const boxPoint = (locationId: number) => stageRefs.current[locationId]?.getRelativePointerPosition() ?? null;
  const boxPointerDown = (locationId: number, event: KonvaEventObject<TouchEvent>): boolean => {
    if (areaDraft) return false;
    const editing = isLocationEditMode(locationId);
    if (boxToolLocation !== locationId || !canBoxSelect(locationId)) return false;
    const point = boxPoint(locationId);
    if (!point) return false;
    consumedBox.current = true;
    objects.cancelPress();
    endPanSession(locationId);
    setSelectionBox({
      locationId, start: point, current: point, additive: isAdditiveClick(event.evt), target: editing ? 'move' : 'select',
    });
    return true;
  };
  /** Outside Edit graphic the box selects plants, layouts or areas like Shift+click does. */
  const canBoxSelect = (locationId: number) => !areaDraft && (isLocationEditMode(locationId)
    || browseIndividualPlants || selectAreas || Boolean(activeDraft));
  /**
   * Free space for a mouse selection box (#2115): the canvas, the free location area and areas or
   * objects that do not drag themselves. Placement tools and draggable objects keep their gesture.
   */
  const isFreeBoxSpace = (event: KonvaEventObject<MouseEvent>) => {
    const target = event.target as Konva.Node;
    const stage = target.getStage();
    if (target === stage) return true;
    if (target.hasName('individual-placement-surface')) return false;
    for (let node: Konva.Node | null = target; node && node !== stage; node = node.getParent()) {
      if (node.draggable()) return boxesInsideParcel(node, event);
    }
    return canStartPanSession(event);
  };
  /** Whether an area was selected before the press: open for its measurements or in the move/area selection. */
  const areaSelectedBeforePress = (kind: 'field' | 'bed', id: number) => (dimensionEdit?.kind === kind && dimensionEdit.id === id)
    || selectedAreaKeys.has(graphicalObjectKey(kind, id))
    || selectionGroups(moveSelection.selection).some(group => group.kind === kind && group.items.some(item => item.id === id));
  /**
   * In Edit areas a plain drag from the free interior of an unselected parcel draws the selection box
   * (#2353). Its edge, its name label, a selected parcel and its beds keep dragging themselves.
   */
  const boxesInsideParcel = (group: Konva.Node, event: KonvaEventObject<MouseEvent>) => {
    const key = group.getAttrs()['data-graphical-drag-key'];
    const area = typeof key === 'string' ? areaObjects.get(key) : undefined;
    if (!editingAreas || !area || area.type !== 'field' || area.id === DRAFT_AREA_ID || graphicalObjectAt(event) !== key
      || areaSelectedBeforePress('field', area.id)) return false;
    const surface = event.target.getAttrs()['data-testid'];
    if (surface !== `field-rect-${area.id}` && surface !== `field-usable-area-${area.id}`) return false;
    const outline = (group as Konva.Group).findOne((node: Konva.Node) => node.getAttrs()['data-testid'] === `field-rect-${area.id}`);
    const pointer = group.getStage()?.getPointerPosition();
    if (!outline || !pointer) return false;
    const rect = outline.getClientRect({ skipStroke: true });
    return Math.min(pointer.x - rect.x, rect.x + rect.width - pointer.x,
      pointer.y - rect.y, rect.y + rect.height - pointer.y) > PARCEL_EDGE_GRIP_PX && !onAreaLabel(group, area.id, pointer);
  };
  /** The parcel name is drawn on a layer that does not listen, so a press on it reaches the parcel and moves it. */
  const onAreaLabel = (node: Konva.Node, fieldId: number, pointer: { x: number; y: number }) => {
    const label = node.getStage()?.findOne((item: Konva.Node) => item.getAttrs()['data-testid'] === `field-label-${fieldId}`);
    if (!label) return false;
    const rect = label.getClientRect();
    return pointer.x >= rect.x - ANNOTATION_TEXT_INSET.x && pointer.x <= rect.x + rect.width + ANNOTATION_TEXT_INSET.x
      && pointer.y >= rect.y - ANNOTATION_TEXT_INSET.y && pointer.y <= rect.y + rect.height + ANNOTATION_TEXT_INSET.y;
  };
  const beginMouseBox = (locationId: number, event: KonvaEventObject<MouseEvent>): boolean => {
    const explicit = boxToolLocation === locationId;
    if (event.evt.button !== 0 || !canBoxSelect(locationId)
      || (!explicit && (!areaInteractionEnabled || explicitCropEdit || !isFreeBoxSpace(event)))) return false;
    const stage = stageRefs.current[locationId];
    const start = boxPoint(locationId);
    if (!stage || !start) return false;
    const box = { locationId, start, current: start, additive: isAdditiveClick(event.evt),
      target: isLocationEditMode(locationId) ? 'move' as const : 'select' as const };
    mouseBoxPress.current = true;
    cancelMouseBox.current = trackGraphicalMouseBox(stage, event.evt, explicit, {
      start: () => {
        consumedBox.current = true;
        savedStemPress.current = null;
        objects.cancelPress();
        endPanSession(locationId);
        setSelectionBox(box);
      },
      move: current => setSelectionBox({ ...box, current }),
      end: current => {
        cancelMouseBox.current = null;
        mouseBoxPress.current = false;
        if (current) finishSelectionBox({ ...box, current });
      },
      cancel: () => {
        cancelMouseBox.current = null;
        mouseBoxPress.current = false;
        consumedBox.current = true;
        savedStemPress.current = null;
        objects.cancelPress();
        setSelectionBox(null);
        setBoxToolLocation(null);
      },
    });
    return true;
  };
  useEffect(() => () => {
    cancelMouseBox.current?.();
    areaNameDragRef.current.cancel?.();
    areaNameDragRef.current.cancel = null;
    areaNameDragRef.current.active = false;
  }, [moveScope]);
  const insideBox = (rect: PlacementRect, point: Point) => point.x >= rect.x && point.y >= rect.y
    && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
  const visibleAreaTargets = (rect?: PlacementRect) => {
    const stage = activeLocationId !== null && stageRefs.current[activeLocationId];
    const visible = new Set(stage ? stage.find('.graphical-editable')
      .filter(node => node.isVisible()).map(node => node.getAttr('data-testid')) : []);
    const areas: BoxableArea[] = [];
    for (const area of areaObjects.values()) {
      if (area.type !== 'bed' && area.type !== 'field') continue;
      const target = moveTargets.get(area.key)?.target;
      if (target && area.rect && visible.has(`${area.type}-group-${area.id}`)) {
        areas.push({ kind: area.type, id: area.id, parentId: target.parentId, rect: area.rect });
      }
    }
    const picked = rect ? pickBoxedAreas(rect, areas) : areas;
    return picked.flatMap(({ kind, id }) => moveTargets.get(graphicalObjectKey(kind, id)) ?? []);
  };
  const selectPlanningTargets = (rect: PlacementRect | undefined, additive: boolean) => {
    const stage = activeLocationId !== null && stageRefs.current[activeLocationId];
    if (!stage || !browseIndividualPlants) return false;
    const visibleStems = new Set(stage.find('Circle').flatMap(node => {
      const key = node.getAttr('data-graphical-object-key');
      return typeof key === 'string' && key.startsWith('plant:') && node.isVisible() && node.isListening() ? [key] : [];
    }));
    const keys = [...plantObjects.values()].filter(plant => visibleStems.has(plant.key)
      && (!rect || insideBox(rect, { x: plant.rect.x + plant.rect.width / 2, y: plant.rect.y + plant.rect.height / 2 })))
      .map(plant => plant.key);
    // A plan drawn as several layouts (#2299) has one node per layout and is boxed only as a whole.
    const layoutNodes = new Map<number, Konva.Node[]>();
    if (!isLayoutMoveBlocked()) for (const node of stage.find((item: Konva.Node) =>
      typeof item.getAttr('data-crop-layout-plan') === 'number')) {
      const id = node.getAttr('data-crop-layout-plan') as number;
      if (node.isVisible() && node.isListening()) layoutNodes.set(id, [...layoutNodes.get(id) ?? [], node]);
    }
    const layouts = [...layoutNodes].flatMap(([id, nodes]) => {
      if (rect && !nodes.every(node => {
        const bounds = node.getClientRect({ relativeTo: stage, skipStroke: true });
        return insideBox(rect, bounds) && insideBox(rect, { x: bounds.x + bounds.width, y: bounds.y + bounds.height });
      })) return [];
      const key = String(nodes[0].getAttr('data-graphical-object-key'));
      const entry = layoutMoveEntry(key, id);
      const target = layoutMoveTarget(key);
      return entry && target ? [{ target, item: entry.item }] : [];
    });
    if (!keys.length && !layouts.length) return false;
    // An added box keeps the clicked layout or plant, like Shift+click (#2336).
    const clickedLayout = additive && !layoutMoveSelection && objects.selection && selectedCropLayout
      ? layoutMoveEntry(objects.selection, selectedCropLayout.plan.id) : null;
    const clickedParent = clickedLayout && objects.selection ? layoutMoveTarget(objects.selection) : null;
    if (clickedLayout && clickedParent && !layouts.some(({ item }) => item.id === clickedLayout.item.id)) {
      layouts.unshift({ target: clickedParent, item: clickedLayout.item });
    }
    const clickedPlant = additive && objects.selection?.startsWith('plant:') ? [objects.selection] : [];
    if (layouts.length) selectionModel.selectGroups(groupMoveTargets(layouts), additive);
    else if (!additive) selectionModel.clear();
    setPlantSelection(value => {
      const base = additive && value.scope === selectionScope ? value.keys : [];
      const next = new Set([...base, ...clickedPlant, ...keys]);
      return { scope: selectionScope, keys: [...next], mode: next.size > 0 };
    });
    objects.close();
    setMoveError(null);
    return true;
  };
  // Select all eligible objects in the current Graphic mode, leaving editable controls alone.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'a' || !isPrimaryModifierOnly(event)
        || !(event.target instanceof Element) || !acceptsGraphicKeys(event.target) || cropDraftActive || movePending.current) return;
      if (selectAreas && !dimensionUnresolved) {
        const targets = visibleAreaTargets();
        if (!targets.length || !moveSelection.selectGroups(groupMoveTargets(targets), false)) return;
        clearPlantSelection();
        clearAreaSelection();
        setDimensionEdit(null);
        objects.close();
        event.preventDefault();
      } else if (browseIndividualPlants && selectPlanningTargets(undefined, false)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });
  /** Returns false when the box found nothing to select. */
  const finishSelectBox = (rect: PlacementRect, additive: boolean): boolean => {
    if (activeDraft && stemMoveContext) {
      const keys = activeDraft.stems.filter(stem => {
        const point = stemMoveContext.projectToWorld(stem.graphic?.parent ?? activeDraft.parent, stem);
        return point && insideBox(rect, point);
      }).map(stem => stem.key);
      const selected = additive ? [...new Set([...selectedDraftStems, ...keys])] : keys;
      setDraftStemSelection({ requestId: activeDraft.requestId, keys: selected });
      individualPlants.select(activeDraft.planId ?? null, activeDraft.parent, selected[0] ?? null);
      return true;
    }
    return selectPlanningTargets(rect, additive);
  };
  const boxPointerMove = (locationId: number): boolean => {
    if (selectionBox?.locationId !== locationId) return false;
    const point = boxPoint(locationId);
    if (point) setSelectionBox(current => current && { ...current, current: point });
    return true;
  };
  const boxRect = (box: NonNullable<typeof selectionBox>) => ({
    x: Math.min(box.start.x, box.current.x), y: Math.min(box.start.y, box.current.y),
    width: Math.abs(box.current.x - box.start.x), height: Math.abs(box.current.y - box.start.y),
  });
  /** Selects the fully contained beds of one parcel, or parcels; nothing is written. */
  const finishSelectionBox = useEventCallback((box: typeof selectionBox = selectionBox): boolean => {
    if (!box) return false;
    setSelectionBox(null);
    setBoxToolLocation(null);
    if (box.target === 'select') {
      // Like a click on empty space, an empty plain box clears the selection.
      if (!finishSelectBox(boxRect(box), box.additive) && !box.additive) {
        clearPlantSelection();
        clearAreaSelection();
        if (layoutMoveSelection && !movePending.current) selectionModel.clear();
        objects.close();
      }
      return true;
    }
    const described = visibleAreaTargets(boxRect(box));
    if (!described.length) {
      if (!box.additive && !moveSelection.moved) {
        moveSelection.clear();
        clearPlantSelection();
        objects.close();
        if (leaveDimensions()) {
          setDimensionEdit(null);
          setGraphicEditPlant(null);
        }
      }
      return true;
    }
    if (!leaveDimensions()) return true;
    // An added box keeps the area whose measurements are open, like Shift+click (#2336).
    const previous = box.additive && !physicalSelection && dimensionEdit && dimensionEdit.kind !== 'location'
      ? moveTargets.get(graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id)) : undefined;
    const kept = previous && !described.some(({ target, item }) => target.kind === previous.target.kind
      && item.id === previous.item.id) ? [previous] : [];
    clearPlantSelection();
    setGraphicEditPlant(null);
    setDimensionEdit(null);
    moveSelection.selectGroups(groupMoveTargets([...kept, ...described]), box.additive);
    return true;
  });
  const toggleSelectionBoxTool = (locationId: number) => {
    setSelectionBox(null);
    setHandTool(false);
    setBoxToolLocation(current => (current === locationId ? null : locationId));
  };
  const toggleHandTool = () => {
    cancelMouseBox.current?.();
    setSelectionBox(null);
    setBoxToolLocation(null);
    setHandTool(current => !current);
  };
  // Escape first ends the selection-box tool, before it reaches the move draft.
  useEffect(() => {
    if (cancelMouseBox.current || (boxToolLocation === null && !selectionBox)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as Element | null;
      if (event.key !== 'Escape' || isTypingInEditableElement(target)
        || target?.closest('[data-graphical-navigation-open]')) return;
      event.preventDefault();
      event.stopPropagation();
      setSelectionBox(null);
      setBoxToolLocation(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [boxToolLocation, selectionBox]);

  const selectGraphicEditTarget = useEventCallback((key: string, additive: boolean, touch: boolean) => {
    if (activeLocationId === null || !canEditPhysicalAreas || activePinches.current.has(activeLocationId)
      || movePending.current || moveKeys.current || individualPlants.editor.placing) return;
    if (!leaveDimensions()) return;
    if (editGraphicStems && plantObjects.has(key)) {
      if (additive || (touch && currentPlantSelection.mode)) {
        if (physicalSelection) return;
        togglePlantSelection(key, graphicEditPlantKey);
        setGraphicEditPlant(null);
        setDimensionEdit(null);
        return;
      }
      clearPlantSelection();
      moveSelection.clear();
      clearAreaSelection();
      setDimensionEdit(null);
      setGraphicEditPlant({ scope: selectionScope, key });
      return;
    }
    const area = areaObjects.get(key);
    if (!area || ((additive || touch) && currentPlantSelection.keys.length)) return;
    clearPlantSelection();
    focusGraphicWorkspace();
    setGraphicEditPlant(null);
    if (currentAreaSelection.mode || currentAreaSelection.keys.length) {
      if (additive || (touch && currentAreaSelection.mode)) {
        toggleAreaSelection(key);
        return;
      }
      clearAreaSelection();
    }
    const { type: kind, id } = area;
    const group = moveSelection.selection?.group;
    if (kind !== 'location' && (additive || (touch && group))) {
      const described = moveTargets.get(key);
      if (!described) return;
      const previous = !physicalSelection && dimensionEdit && moveTargets.get(graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id));
      setDimensionEdit(null);
      if (previous && (previous.item.id !== id || previous.target.kind !== kind)) {
        moveSelection.selectGroups(groupMoveTargets([previous, described]), false);
      }
      else moveSelection.toggle(described.target, described.item);
    } else {
      moveSelection.clear();
      if (dimensionEdit?.kind !== kind || dimensionEdit.id !== id) startDimensionEdit(kind, id);
    }
  });
  useEffect(() => {
    const key = revealedDuplicate.current;
    if (!key || !layoutReady || !areaObjects.has(key)) return;
    const timer = window.setTimeout(() => {
      if (revealedDuplicate.current !== key) return;
      revealedDuplicate.current = null;
      if (canEditPhysicalAreas) selectGraphicEditTarget(key, false, false);
    });
    return () => window.clearTimeout(timer);
  }, [areaObjects, canEditPhysicalAreas, layoutReady, selectGraphicEditTarget]);
  const focusedAreaRequest = useRef<string | null>(null);
  useEffect(() => {
    if (!requestedAreaKey || focusedAreaRequest.current === requestedAreaKey || !layoutReady
      || !canEditPhysicalAreas || activeLocationId === null) return;
    const area = areaObjects.get(requestedAreaKey);
    if (!area) return;
    focusedAreaRequest.current = requestedAreaKey;
    selectGraphicEditTarget(area.key, false, false);
    if (area.rect) zoomToAreaAtLocation(activeLocationId, area.rect);
  }, [activeLocationId, areaObjects, canEditPhysicalAreas, layoutReady, requestedAreaKey, selectGraphicEditTarget, zoomToAreaAtLocation]);
  const claimSavedStemDrag = useEventCallback((stem: CanvasStem, event: KonvaEventObject<Event>) => {
    const press = savedStemPress.current;
    if (activeLocationId === null || !press || press.source.key !== stem.key
      || !objects.claimStageDrag(event, press.plant.key)
      || !pressDragsSavedStem(press.plant, press.touch)) return false;
    const grouped = selectedPlants.some(member => member.key === press.plant.key);
    endPanSession(activeLocationId);
    if (!grouped && editGraphicStems) selectGraphicEditTarget(press.plant.key, false, false);
    else if (!grouped && selectedPlantKey !== press.plant.key) selectObject(press.plant.key);
    individualPlants.showMoveError(null);
    return true;
  });
  const captureLayoutMovePress = useEventCallback((event: KonvaEventObject<MouseEvent | TouchEvent>) => {
    const node = event.currentTarget;
    const origin = node.getStage()?.getRelativePointerPosition();
    const id = Number(node.getAttr('data-crop-layout-plan'));
    const touchSelected = selectedCropLayout?.plan.id === id
      || selectionGroups(layoutMoveSelection).some(group => group.items.some(item => item.id === id));
    const primary = 'touches' in event.evt ? event.evt.touches.length === 1 && touchSelected
      : event.evt.button === 0 && !isAdditiveClick(event.evt);
    layoutMovePress.current = origin && primary ? { node, origin } : null;
  });
  const beginLayoutDrag = useEventCallback((event: KonvaEventObject<Event>) => {
    event.cancelBubble = true;
    const pressed = layoutMovePress.current;
    layoutMovePress.current = null;
    const key = String(event.currentTarget.getAttr('data-graphical-object-key'));
    const planId = Number(event.currentTarget.getAttr('data-crop-layout-plan'));
    const grouped = layoutMoveSelection && selectionGroups(layoutMoveSelection)
      .some(group => group.items.some(item => item.id === planId));
    const target = layoutMoveTarget(key);
    const exact = layoutMoveEntry(key, planId, true);
    const selection = grouped ? layoutMoveSelection : target && exact
      ? { ...target, items: [exact.item], group: true, dx: 0, dy: 0 } : null;
    const session = !layoutMoveGesture.current && startLayoutMove(key, selection, !grouped);
    if (!pressed || pressed.node !== event.currentTarget || !session) {
      event.currentTarget.stopDrag();
      return;
    }
    endPanSession(session.selection.locationId);
    if (!grouped) {
      clearPlantSelection();
      clearAreaSelection();
      objects.select(key, [planId]);
      selectionModel.show(session.selection);
    }
    objects.cancelPress();
    setMoveError(null);
    clearCropSnap();
    layoutMoveGesture.current = { ...session, ...pressed, dx: 0, dy: 0 };
  });
  const snapLayoutSelection = (gesture: LayoutMoveGesture & { node: Konva.Node }, delta: Point, bypass: boolean) => {
    const selection = gesture.selection;
    const parent: PlacementParent = { kind: selection.parentType ?? 'bed', id: selection.parentId };
    const key = graphicalObjectKey(parent.kind, parent.id);
    const surface = areaObjects.get(key)?.rect;
    const planId = Number(gesture.node.getAttr('data-crop-layout-plan'));
    const plan = cropLayoutsByParent.get(key)?.find(entry => entry.plan.id === planId)?.plan;
    const applyRaw = () => previewLayoutMove(gesture, grid.round(delta.x), grid.round(delta.y));
    if (!activeScene?.spacing.snap_to_path_spacing || !activeLayout || !surface || !plan?.layout) {
      applyRaw();
      return;
    }
    if (gesture.groups.length === 1 && !gesture.stems.length && !moveFits(selection, delta.x, delta.y)) {
      const transfer = destinationForLayout(selection, delta.x, delta.y, gesture.node.getStage()?.scaleX() ?? 1, !bypass);
      if (!transfer?.scene) {
        clearCropSnap();
        applyRaw();
        return;
      }
      const { rect, subject, frame, target, scene } = transfer;
      setCropSnapPreview(rect, bypass, frame, held => snapCropLayout(rect, subject, { kind: 'move' }, scene, held, undefined, grid),
        snapped => {
          if (snapped === rect) {
            applyRaw();
            return;
          }
          const world = moveDeltaToView(target, snapped.x - rect.x, snapped.y - rect.y);
          const correction = moveDeltaToStored(selection, world.dx, world.dy);
          previewLayoutMove(gesture, delta.x + correction.dx, delta.y + correction.dy);
        });
      return;
    }
    const frame = cropLayoutSnapFrame(selection.bounds, surface, selection.rotation, gesture.node.getStage()?.scaleX() ?? 1);
    const moving = new Set(gesture.groups.flatMap(group => group.members.map(member => member.id)));
    const period = individualPlacementPeriod(plan.planting_date ?? '', undefined, plan);
    const excludedStems = new Set(gesture.stems.map(stem => stem.stemId));
    const scene = cropSnapScene(parent, moving, frame.screenPixelsPerMetre, period, excludedStems);
    if (!scene) {
      applyRaw();
      return;
    }
    const initial = layoutRect(plan.layout);
    const raw = { ...initial, x: grid.round(initial.x + delta.x), y: grid.round(initial.y + delta.y) };
    const stemParentsStay = (worldDelta: Point) => gesture.stems.every(stem => {
      const result = stemPlacementContext(stem.parent)?.resolveWorld({
        x: stem.rect.x + worldDelta.x, y: stem.rect.y + worldDelta.y,
      });
      return result && 'frame' in result && matchesPlacementParent(stem.parent, result.frame.parent);
    });
    const rawWorld = moveDeltaToView(selection, delta.x, delta.y);
    const canSnap = stemParentsStay({ x: rawWorld.dx, y: rawWorld.dy });
    const peers = gesture.groups.map(({ selection: group }) => {
      const target = { kind: group.parentType ?? 'bed', id: group.parentId } as const;
      const entries = cropLayoutsByParent.get(graphicalObjectKey(target.kind, target.id)) ?? [];
      const members = group.items.map(item => {
        const member = entries.find(entry => entry.plan.id === item.id)?.plan;
        const memberPeriod = individualPlacementPeriod(member?.planting_date ?? '', undefined, member);
        return { layout: member?.layout,
          local: cropSnapScene(target, moving, frame.screenPixelsPerMetre, memberPeriod, excludedStems) };
      });
      return { group, members };
    });
    const accepts = (rect: LayoutRect) => {
      const world = moveDeltaToView(selection, rect.x - initial.x, rect.y - initial.y);
      if (!stemParentsStay({ x: world.dx, y: world.dy })) return false;
      return peers.every(({ group, members }) => {
        const shift = moveDeltaToStored(group, world.dx, world.dy);
        if (!moveFits(group, shift.dx, shift.dy)) return false;
        return members.every(({ layout, local }) => {
          if (!layout || !local) return false;
          const from = layoutRect(layout);
          const angle = layout.angle_deg === undefined ? undefined : Number(layout.angle_deg);
          return cropLayoutSnapFits({ ...from, x: from.x + shift.dx, y: from.y + shift.dy }, angle, local);
        });
      });
    };
    const subject: SnapLayout = { id: planId, layout: plan.layout, spacing: plan.layout_spacing };
    setCropSnapPreview(raw, bypass || !canSnap, frame,
      held => snapCropLayout(raw, subject, { kind: 'move' }, scene, held, accepts, grid),
      rect => previewLayoutMove(gesture, rect.x - initial.x, rect.y - initial.y));
  };
  const dragLayoutSelection = useEventCallback((event: KonvaEventObject<Event>, finished = false) => {
    event.cancelBubble = true;
    const gesture = layoutMoveGesture.current;
    if (!gesture || !('node' in gesture) || gesture.node !== event.currentTarget) return;
    if (!event.evt || event.evt.type.endsWith('cancel')) {
      cancelLayoutMoveGesture();
      return;
    }
    const point = gesture.node.getStage()?.getRelativePointerPosition();
    if (point) {
      const delta = moveDeltaToStored(gesture.selection, point.x - gesture.origin.x, point.y - gesture.origin.y);
      snapLayoutSelection(gesture, { x: delta.dx, y: delta.dy }, hasShift(event.evt));
    }
    if (finished) {
      layoutMoveGesture.current = null;
      clearCropSnap();
      void commitLayoutMove(gesture);
    }
  });
  const clickCropLayout = useEventCallback((event: KonvaEventObject<MouseEvent | TouchEvent>,
    key: string, planId: number, touch: boolean) => {
    if (consumedBox.current || areaNameDragRef.current.consumed || objects.menu) return;
    // A click or tap on an area name selects that area, not the planting below it (#2742).
    if (resolveAreaNameHit(event)) return;
    const tapToAdd = layoutMoveSelection?.group && !objects.menu && !activePinches.current.has(layoutMoveSelection.locationId);
    if (touch ? tapToAdd : isAdditiveClick(event.evt)) {
      if (selectLayoutMove(key, planId, !touch) || layoutMoveSelection) {
        event.cancelBubble = true;
        objects.cancelPress();
      }
    } else if (layoutMoveSelection && !touch && !movePending.current) {
      selectionModel.clear();
      setMoveError(null);
    }
  });
  const cropMoveEvents = (key: string, entry: CropLayoutEntry, selected: boolean): KonvaNodeEvents => ({
    onClick: event => clickCropLayout(event, key, entry.plan.id, false),
    onTap: event => clickCropLayout(event, key, entry.plan.id, true),
    ...((selected || canEditPlacedCropLayout(entry)) && !moveSaving && boxToolLocation === null && {
      onMouseDown: captureLayoutMovePress, onTouchStart: captureLayoutMovePress,
      onDragStart: beginLayoutDrag, onDragMove: event => dragLayoutSelection(event),
      onDragEnd: event => dragLayoutSelection(event, true),
    }),
  });
  /** A grip on any group member translates the selected footprints together. */
  const startAreaDrag = useEventCallback((event: KonvaEventObject<Event>,
    kind: MoveSelection['kind'], id: number, options: AreaMoveDragOptions) => {
    if (event.target !== event.currentTarget) return;
    event.cancelBubble = true;
    // A press that draws the selection box from a parcel's interior or drags by parcel name never starts a second drag (#2353, #2742).
    if (mouseBoxPress.current || areaNameDragRef.current.active) {
      event.target.stopDrag();
      return;
    }
    const key = graphicalObjectKey(kind, id);
    const described = moveTargets.get(key);
    const allowDescendantBed = kind === 'field' && areaSelectedBeforePress('field', id);
    const session = described && objects.claimStageDrag(event, key, allowDescendantBed) && !moveKeys.current
      ? startAreaMove(described) : null;
    if (!described || !session) {
      event.target.stopDrag();
      return;
    }
    setGraphicEditPlant(null);
    endPanSession(session.selection.locationId);
    moveDrag.current = {
      node: event.target,
      drag: buildAreaDragOptions(event.target, session, kind, described.target.parentId, options),
    };
  });
  const dragArea = useEventCallback((event: KonvaEventObject<Event>) => {
    const gesture = moveDrag.current;
    if (gesture?.node !== event.target || event.target !== event.currentTarget) return;
    event.cancelBubble = true;
    areaDrag.move(event, gesture.drag);
  });
  const dropArea = useEventCallback((event: KonvaEventObject<Event>) => {
    const gesture = moveDrag.current;
    if (gesture?.node !== event.target || event.target !== event.currentTarget) return;
    event.cancelBubble = true;
    moveDrag.current = null;
    areaDrag.end(event, gesture.drag);
  });
  const areaMoveDrag = (kind: MoveSelection['kind'], id: number, options: AreaMoveDragOptions): KonvaNodeEvents => ({
    onDragStart: event => startAreaDrag(event, kind, id, options),
    onDragMove: dragArea,
    onDragEnd: dropArea,
  });

  const getFieldInteractionProps = (
    fieldId: number,
    currentFieldRect: RectViewModel,
    contentBounds: { width: number; height: number },
    fieldViewModels: RectViewModel[],
    locationId: number,
    rotation: GraphicalRotation,
    boundary: PlacementRect | null,
    snapping: DragSnapping,
  ): KonvaNodeEvents & { draggable: boolean } => {
    const isDraft = fieldId === DRAFT_AREA_ID;
    if (draftDraw || boxToolLocation === locationId || (!isDraft && !isLocationEditMode(locationId))) return { draggable: false };

    // Plots stay on the workspace and, when the location has a boundary,
    // inside it; plots without a boundary keep the workspace-only clamp.
    const constrain = (position: Point): Point => {
      const onWorkspace = clampInsideParent(position, currentFieldRect, contentBounds);
      return boundary ? clampInsideBoundary(onWorkspace, currentFieldRect, boundary) : onWorkspace;
    };

    const options: AreaMoveDragOptions = {
      area: currentFieldRect, neighbors: fieldViewModels, snapping, onGuides: setActiveGuides,
    };
    if (!isDraft) return {
      draggable: canDragPhysicalArea,
      ...areaMoveDrag('field', fieldId, options),
    };
    const drag: AreaDragOptions = {
      ...options, constrain,
      blocked: () => activePinches.current.has(locationId),
      onPreview: position => setGeometryPreview(position && { type: "field", id: fieldId, locationId, position }),
      onDrop: position => {
        const inverseRotation = ((360 - rotation) % 360) as GraphicalRotation;
        const stored = rotateRect({ ...currentFieldRect, ...position }, contentBounds, inverseRotation);
        setAreaDraft(draft => draft && { ...draft, position: { x: stored.x, y: stored.y } });
      },
    };
    return {
      draggable: true,
      onDragMove: event => areaDrag.move(event, drag),
      onDragEnd: event => areaDrag.end(event, drag),
    };
  };

  const getBedInteractionProps = (
    bedVm: BedViewModel,
    currentFieldRect: RectViewModel,
    fieldInnerSize: PlacementRect,
    bedViewModels: BedViewModel[],
    locationId: number,
    storedFieldInnerSize: RectSize,
    rotation: GraphicalRotation,
    snapping: DragSnapping,
  ): KonvaNodeEvents & { draggable: boolean } => {
    const isDraft = bedVm.id === DRAFT_AREA_ID;
    if (draftDraw || boxToolLocation === locationId || (!isDraft && !isLocationEditMode(locationId))) return { draggable: false };

    const options: AreaMoveDragOptions = {
      area: bedVm, neighbors: bedViewModels, snapping, offset: fieldInnerSize,
      onGuides: guides => setActiveGuides(guides.map(guide => {
        const x = currentFieldRect.x + fieldInnerSize.x;
        const y = currentFieldRect.y + fieldInnerSize.y;
        const vertical = guide.orientation === "vertical";
        return {
          ...guide,
          value: guide.value + (vertical ? x : y),
          start: guide.start + (vertical ? y : x),
          end: guide.end + (vertical ? y : x),
        };
      })),
    };
    if (!isDraft) return {
      // While the containing parcel is selected, a drag starting on a bed moves the parcel instead (#2742).
      draggable: canDragPhysicalArea && !areaSelectedBeforePress('field', currentFieldRect.id),
      ...areaMoveDrag('bed', bedVm.id, options),
    };
    const drag: AreaDragOptions = {
      ...options,
      blocked: () => activePinches.current.has(locationId),
      constrain: position => clampInsideParent(position, bedVm, fieldInnerSize),
      onPreview: position => setGeometryPreview(position && { type: "bed", id: bedVm.id, locationId, position }),
      onDrop: position => {
        const inverseRotation = ((360 - rotation) % 360) as GraphicalRotation;
        const stored = rotateRectBetweenSizes({ ...bedVm, ...position }, fieldInnerSize, storedFieldInnerSize, inverseRotation);
        setAreaDraft(draft => draft && { ...draft, position: { x: stored.x, y: stored.y } });
      },
    };
    return {
      draggable: true,
      onDragMove: event => areaDrag.move(event, drag),
      onDragEnd: event => areaDrag.end(event, drag),
    };
  };

  const handleStageTouchEnd = (locationId: number, remainingTouches: number, touchEvent?: TouchEvent): void => {
    if (remainingTouches === 0 && !activePinches.current.has(locationId)
      && draftTouchTap.current?.locationId === locationId && areaDraft) {
      const tap = draftTouchTap.current;
      draftTouchTap.current = null;
      lastDraftTouchAt.current = touchEvent?.timeStamp ?? 0;
      touchEvent?.preventDefault();
      if (draftDraw?.mode === 'tap' && draftDraw.locationId === locationId) {
        applyDraftDraw(locationId, draftDraw.start, tap.point, false);
        stopDraftDraw();
      } else {
        setDraftDraw({
          locationId, start: tap.point, current: tap.point, mode: 'tap', moved: false,
          previous: { lengthM: areaDraft.lengthM, widthM: areaDraft.widthM, position: areaDraft.position },
        });
      }
    } else if (remainingTouches > 0) {
      draftTouchTap.current = null;
    }
    endPanSession(locationId);
    pinchStateRef.current[locationId] = null;
    // Konva can emit tap after touchend in the same event.
    if (remainingTouches === 0) queueMicrotask(() => { activePinches.current.delete(locationId); });
  };

  const cameraGestureActive = useEventCallback(() => Boolean(activeLocationId !== null
    && (moveDrag.current || moveKeys.current || movePending.current || layoutMoveGesture.current
      || stemMoveKeys.current || layoutMoveKeys.current.size || draggedStem || selectionBox || cancelDraftDrawMouse.current
      || resizeStart.current || draftResizeStart.current || activePinches.current.has(activeLocationId)
      || panSessionRef.current[activeLocationId] || explicitPan.isPanning())));
  const objectOwnsArrows = Boolean((selectedSavedStem && canMoveGraphicStem(selectedSavedStem)) || layoutMoveSelection || cropLayout.edit || (activeDraft && individualPlants.editor.selectedKey)
    || editingAreas && (physicalSelection || (dimensionEdit && dimensionEdit.kind !== 'location')));
  // A selected plant the user may edit keeps plain arrows even while its move is refused, so a locked or
  // blocked move never turns into a camera move; Ctrl/⌘ + arrow still pans (#2345). A merely inspected
  // layout is no arrow target, so plain arrows keep panning there.
  const objectHoldsArrows = objectOwnsArrows || Boolean(!editingAreas && canEditIndividualPlants && selectedSavedStem);
  const zoomSelectionKey = (() => {
    if (graphicEditPlantKey || selectedCropLayout) return null;
    if (activeMoveSelection) return activeMoveSelection.kind !== 'layout' && !activeMoveSelection.peers?.length && activeMoveSelection.items.length === 1
      ? graphicalObjectKey(activeMoveSelection.kind, activeMoveSelection.items[0].id) : null;
    if (dimensionEdit) return graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id);
    const keys = currentAreaSelection.keys;
    return keys.length ? (keys.length === 1 ? keys[0] : null) : inspectedKey;
  })();
  const zoomSelectedArea = zoomSelectionKey ? areaObjects.get(zoomSelectionKey) : undefined;
  const zoomRect = zoomSelectedArea?.type === 'location' ? null : zoomSelectedArea?.rect;
  const canNavigateGraphic = Boolean(activeLocationId !== null && layoutReady && !layoutFailed && !loading && !error);
  const canRunCameraShortcut = useEventCallback(() => acceptsGraphicKeys(document.activeElement)
    && !cameraGestureActive() && !areaPositionDraft);
  const runCameraCommand = useEventCallback((id: CameraCommand) => {
    const locationId = activeLocationId;
    if (locationId === null || !canNavigateGraphic || cameraGestureActive() || areaPositionDraft) return;
    if (id === 'fit') resetViewport(locationId);
    else if (id === 'zoomSelection' && zoomRect) zoomToAreaAtLocation(locationId, zoomRect);
    else if (id === 'rotateRight' || id === 'rotateLeft') handleRotate(locationId, id === 'rotateRight' ? 1 : -1);
    else if (id === 'fullscreen') return toggleGraphicFullscreen(locationId);
    else if (id === 'handTool') toggleHandTool();
  });
  const canZoomSelection = Boolean(zoomRect);
  const graphicIsFullscreen = activeLocationId !== null && activeLocationId === fullscreenLocationId;
  const cameraCommands = useMemo<CommandSpec[]>(() => ([
    { id: 'fit', label: t('fields:graphical.fitToView'), keys: { key: '0' }, shortcutHint: '0' },
    { id: 'zoomSelection', label: t('fields:graphical.zoomToArea'), keys: { key: '1' }, shortcutHint: '1',
      isEnabled: () => canZoomSelection },
    { id: 'rotateRight', label: t('fields:graphical.rotateRight'), keys: { key: 'r' }, shortcutHint: 'R' },
    { id: 'rotateLeft', label: t('fields:graphical.rotateLeft'), keys: { key: 'r', shift: true },
      shortcutHint: t('fields:graphical.navigation.rotateLeftShortcut') },
    { id: 'fullscreen', label: t(graphicIsFullscreen ? 'fields:graphical.exitFullscreen' : 'fields:graphical.enterFullscreen'),
      keys: { key: 'f' }, shortcutHint: 'F' },
    { id: 'handTool', label: t(handTool ? 'fields:graphical.handTool.off' : 'fields:graphical.handTool.on'),
      keys: { key: 'h' }, shortcutHint: 'H', isEnabled: () => mouseInput },
  ] satisfies Array<Pick<CommandSpec, 'label' | 'keys' | 'shortcutHint' | 'isEnabled'> & { id: CameraCommand }>).map(command => ({
    ...command, id: `graphic.${command.id}`, keywords: [t('fields:representation.graphical')],
    group: 'navigation', contextTags: ['areas'], isVisible: () => canNavigateGraphic,
    shortcutWhen: canRunCameraShortcut, action: () => runCameraCommand(command.id),
  })), [t, canNavigateGraphic, canZoomSelection, graphicIsFullscreen, handTool, mouseInput, canRunCameraShortcut, runCameraCommand]);
  useRegisterCommands('areas.graphic', cameraCommands);

  useEffect(() => {
    if (!layoutReady || layoutFailed) return;
    const handleKeyDown = (event: KeyboardEvent): void => {
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (event.defaultPrevented || target?.closest('[role="menu"], [role="listbox"], [aria-modal="true"]')
        || isTypingInEditableElement(target) || activeLocationId === null || event.isComposing) {
        return;
      }
      const step = event.shiftKey ? PAN_FAST_STEP : PAN_STEP;
      switch (event.key) {
        case '+':
        case '=':
        case '-':
          if (event.ctrlKey || event.metaKey || event.altKey) break;
          event.preventDefault();
          handleZoom(activeLocationId, event.key === '-' ? 1 / ZOOM_STEP : ZOOM_STEP);
          break;
        case "Shift":
          areaDrag.preview(true);
          plantDragReapply.current?.(true);
          cropSnapReplay.current?.(true);
          if (individualPlants.editor.placing) plantPlacementSnap.current?.preview(true);
          break;
        case "Escape":
          cancelObjectPress();
          savedStemPress.current = null;
          if (cropHandleGesture.current) {
            event.preventDefault();
            cropHandleGesture.current = false;
            const stop = stopCropHandle.current;
            stopCropHandle.current = null;
            clearCropSnap();
            cancelCropHandleGesture();
            stop?.();
            stopKonvaDragging();
            break;
          }
          if (stageRefs.current[activeLocationId]?.find?.(".graphical-editable")
            .some(node => node.isDragging())) {
            event.preventDefault();
            cancelAreaGesture();
            cancelLayoutMoveGesture();
            stopKonvaDragging();
          } else if (plantingAnchor) {
            // The first Escape drops an unfinished row or area; the next one leaves the tool.
            event.preventDefault();
            setPlantingAnchor(null);
          } else if (drawingSession) {
            // The next Escape ends row and area drawing like Done; saved layouts stay (#2670).
            event.preventDefault();
            finishDrawing();
          } else if (individualPlants.editor.placing) {
            event.preventDefault();
            individualPlants.update({ placing: null });
          } else if (planningBed && !cropDraftActive) {
            event.preventDefault();
            resetViewport(activeLocationId);
          }
          break;
        case "ArrowUp":
        case "ArrowDown":
        case "ArrowLeft":
        case "ArrowRight": {
          // Ctrl/⌘ + arrow always moves the view; Ctrl+Shift+↑/↓ stays the global page navigation.
          const cameraArrow = event.ctrlKey || event.metaKey;
          if (!acceptsGraphicKeys(target) || event.altKey || cameraGestureActive() || (cameraArrow && event.shiftKey)) break;
          if (!cameraArrow && objectHoldsArrows) {
            // A refused move of the selected object neither pans nor scrolls the page.
            if (!objectOwnsArrows) event.preventDefault();
            break;
          }
          const direction = NUDGE_DIRECTIONS.get(event.key)!;
          event.preventDefault();
          handlePanByOffset(activeLocationId, -step * direction[0], -step * direction[1]);
          break;
        }
        default:
          break;
      }
    };

    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.key !== "Shift" || event.shiftKey) return;
      areaDrag.preview(false);
      plantDragReapply.current?.(false);
      cropSnapReplay.current?.(false);
      if (individualPlants.editor.placing) plantPlacementSnap.current?.preview(false);
    };
    const captureEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !(event.target instanceof Element
        && event.target.closest('[data-graphical-navigation-open]'))) handleKeyDown(event);
    };
    window.addEventListener("keydown", captureEscape, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", captureEscape, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [acceptsGraphicKeys, activeLocationId, cameraGestureActive, cancelAreaGesture, cancelLayoutMoveGesture, cancelObjectPress, areaDrag, cropDraftActive,
    cancelCropHandleGesture, clearCropSnap, drawingSession, finishDrawing,
    handlePanByOffset, handleZoom, individualPlants, layoutFailed, layoutReady,
    objectHoldsArrows, objectOwnsArrows, planningBed, plantingAnchor, resetViewport]);

  if (loading || !layoutReady) {
    return (
      <Box sx={{ p: { xs: 0, sm: 3 } }}>
        <CircularProgress />
      </Box>
    );
  }

  if (layoutFailed) {
    return <Alert severity="error" action={<LoadRetryButton onClick={() => setLayoutAttempt(attempt => attempt + 1)} />}>
      {t('fields:graphical.layoutLoadError')}
    </Alert>;
  }

  return (
    <Box
      ref={containerRef}
      sx={{ minWidth: 0, '&:fullscreen': { bgcolor: 'background.paper', overflow: 'auto', p: 1 } }}
    >
      {fullscreenLocationId !== null && fullscreenWorkspaceControls}
      {showTitle || showModeToggle ? <Stack
        direction={{ xs: "column", sm: "row" }}
        sx={{ mb: 2,
        justifyContent: "space-between",
        alignItems: { xs: "stretch", sm: "center" }, }}

        spacing={2}
      >
        <Box>
          {showTitle ? (
            <Typography variant="h4" gutterBottom>
              {t("fields:graphical.title")}
            </Typography>
          ) : null}
        </Box>
        {showModeToggle ? (
          <Stack spacing={0.5} sx={{ width: { xs: "100%", sm: "auto" } }}>
            <ModeToggle
              label={t("fields:graphical.viewMode")}
              ariaLabel={t("fields:graphical.modeAriaLabel")}
              viewLabel={t("fields:graphical.viewModeOption")}
              editLabel={t("fields:graphical.editModeOption")}
              value={interactionMode}
              onChange={setInteractionMode}
            />
          </Stack>
        ) : null}
      </Stack> : null}

      {error || bedOperationError ? (
        <Alert severity="error" sx={{ '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 } }}>
          {error || bedOperationError}
        </Alert>
      ) : null}

      {locationLayouts.filter(layout => layout.location.id === activeLocationId).map(
        ({
          location,
          fieldViewModels,
          boundary,
          contentWidth,
          contentHeight,
          rotation,
        }) => {
          if (!location.id || !activeScene || !geometry) return null;
          const locationId = location.id;
          const { parcels, fieldRectsById, spacing: pathSpacing } = activeScene;
          const locationCoverage = geometry.locationReport.coverage;
          const parcelWarnings = getGeometryOutlines(geometry.locationReport.issues);
          const fieldsOutsideBoundary = new Set(geometry.locationReport.issues.flatMap(issue => issue.kind === "outside" ? [issue.id] : []));
          if (boundary) {
            for (const id of geometry.locationReport.uncertainIds) {
              const rect = fieldRectsById.get(id);
              const preview = geometryPreview?.type === "field" && geometryPreview.id === id
                && geometryPreview.locationId === locationId ? geometryPreview.position : null;
              if (rect && isRectOutsideBoundary(preview ? { ...rect, ...preview } : rect, boundary)) {
                fieldsOutsideBoundary.add(id);
                parcelWarnings.set(id, "outside");
              }
            }
          }
          const bedWarnings = new Map<number, OutlineKind>();
          for (const { rect } of parcels) {
            const issues = geometry.parcelReports.get(rect.id)?.issues ?? [];
            if (!parcelWarnings.has(rect.id) && issues.some(issue => issue.kind === 'noPathSpace')) {
              parcelWarnings.set(rect.id, 'shortGap');
            }
            for (const [id, kind] of getGeometryOutlines(issues)) bedWarnings.set(id, kind);
          }
          const contentBounds = getContentBoundsForLocation(locationId);
          const locationIsEditable = isLocationEditMode(locationId);
          const showIndividualPanel = individualSeason && individualPlants.editor.open && individualPlants.editor.draft
            && !locationIsEditable;
          const stemDraft = showIndividualPanel ? individualPlants.editor.draft : null;
          const localPlacement = !placementContext && stemDraft
            ? createParentLocalPlacement(stemDraft.parent, parcels, rotation, grid) : null;
          const draftPlacement = placementContext ?? localPlacement;
          const placingStems = Boolean(stemDraft && individualSeason && draftPlacement && individualPlants.editor.placing
            && readyForPlacement(stemDraft, individualSeason));
          const savedDraftPlan = stemDraft?.planId === undefined ? undefined
            : plantSnapPlans.find(entry => entry.plan.id === stemDraft.planId)?.plan;
          const draftCrop = cropOptions.crops?.find(crop => crop.id === stemDraft?.crop);
          const draftPeriod = stemDraft
            && individualPlacementPeriod(stemDraft.date, draftCrop, savedDraftPlan, undefined, stemDraft.cultivation);
          const draftSpacing = savedDraftPlan ? savedDraftPlan.recommended_within_row_spacing_m
            : individualCropSpacings(draftCrop).plantSpacing;
          const resolvePlantSnap = (raw: Point, context: GraphicPlacementContext | null, period: PlantingPeriod | null,
            spacingMeters: number | null | undefined, excludedStem: string | null, previousKey: string | null,
            bypass: boolean, saved = false): PlantSnapResult => {
            if (!pathSpacing.snap_to_path_spacing || !context || !period || !spacingMeters) {
              setPlantDistanceGuide(null);
              return { point: raw, target: null, guide: null };
            }
            const neighbors = plantSnapPlans.flatMap(entry => {
              if (entry.plan.id === stemDraft?.planId || !intersectsPlantingPeriod(period, entry.period)) return [];
              return entry.neighbors ?? entry.stems.flatMap(stem => {
                const point = context.projectToWorld(entry.parent, stem);
                return point ? [{ key: stem.id, point }] : [];
              });
            });
            if (stemDraft && draftPeriod && intersectsPlantingPeriod(period, draftPeriod)) {
              for (const stem of stemDraft.stems) {
                const point = context.projectToWorld(stem.graphic?.parent ?? stemDraft.parent, stem);
                if (point) neighbors.push({ key: stem.key, point });
              }
            }
            const movingKeys = excludedStem ? new Set(draftStemKeys(excludedStem)) : new Set<string>();
            const result = snapIndividualStem(raw, {
              neighbors: neighbors.filter(neighbor => !movingKeys.has(neighbor.key)), spacingMeters,
              zoom: viewport.scale, previousKey, bypass,
              accepts: candidate => {
                const proposal = saved ? planSavedStemDrag(candidate) : excludedStem ? planStemDrag(excludedStem, candidate) : null;
                return proposal ? 'changes' in proposal : 'local' in context.resolveWorld(candidate);
              },
            });
            setPlantDistanceGuide(result.guide ? { location: locationId, guide: result.guide } : null);
            return result;
          };
          const cursorPoint = placementCursor?.location === locationId ? placementCursor.point : null;
          const placementPreview = placingStems && cursorPoint ? draftPlacement?.resolveWorld(cursorPoint) ?? null : null;
          const previewPlacement = (raw: Point | null, bypass = false) => {
            if (!raw || !stemDraft || !draftPlacement) {
              plantPlacementSnap.current = null;
              setPlantDistanceGuide(null);
              setPlacementCursor(null);
              return null;
            }
            const previous = plantPlacementSnap.current;
            const session = {
              requestId: stemDraft.requestId,
              raw,
              target: previous?.requestId === stemDraft.requestId ? previous.target : null,
              preview: (skip: boolean) => {
                const result = resolvePlantSnap(raw, draftPlacement, draftPeriod, draftSpacing, null, session.target, skip);
                session.target = result.target;
                setPlacementCursor({ location: locationId, point: result.point });
                return draftPlacement.resolveWorld(result.point);
              },
            };
            plantPlacementSnap.current = session;
            return session.preview(bypass);
          };
          const addStemAt = (point: Point, bypass = false) => {
            const resolution = previewPlacement(point, bypass);
            // The preview leaves with the pointer; a refused click keeps naming what is missing (#3304).
            if (resolution && 'error' in resolution && resolution.error === 'locationSizeMissing') {
              individualPlants.update({ error: null, toolNotice: { problem: resolution.error, max: 0, free: 0, cap: 0 } });
            }
            if (resolution && 'local' in resolution) {
              const added = individualPlants.addStem({ ...resolution.local, graphic: resolution.point });
              if (added && stemDraft && stemDraft.stems.length < individualPositionLimit(stemDraft.count)) plantPlacementHint.markUsed();
              // A refused plant leaves no cursor dot behind that reads as a plant.
              if (!added) setPlacementCursor(null);
              plantPlacementSnap.current = null;
              setPlantDistanceGuide(null);
            }
          };
          const keyboardPlacement = (direction: Point | null, bypass = false) => {
            const surface = localPlacement?.surface ?? boundary;
            if (!surface) return;
            const session = plantPlacementSnap.current;
            const raw = session?.requestId === stemDraft?.requestId ? session?.raw : undefined;
            const start = raw ?? cursorPoint ?? { x: surface.x + surface.width / 2, y: surface.y + surface.height / 2 };
            if (direction) previewPlacement({ x: start.x + direction.x * grid.cursorStep * FIELD_WORLD_PX_PER_METER,
              y: start.y + direction.y * grid.cursorStep * FIELD_WORLD_PX_PER_METER }, bypass);
            else if (placingTool === 'row' || placingTool === 'area') {
              // Enter sets the first point of a row or area, then finishes it.
              if (anchor) finishSegment(anchor, start);
              else setAnchor(start);
            } else addStemAt(start, bypass);
          };

          // The row and area tools (#2117) work in the metres of the area they draw into.
          const placingTool = individualPlants.editor.placing;
          const regularTool = placingTool === 'row' || placingTool === 'area';
          const toolsFor = (parent: PlacementParent) => stemDraft && draftPlacement ? createPlantingTools({
            draft: { ...stemDraft, parent }, context: draftPlacement, layoutScene, crops: cropOptions.crops ?? [],
            plans: individualPlants.plans, period: draftPeriod, settings: individualPlants.editor.tool, activeTool: placingTool, grid,
          }) : null;
          // Every row or area joins the growing area it starts in (#2351, #2670).
          const drawingTarget = (start: Point) => !stemDraft || !draftPlacement ? null
            : resolveDrawingTarget(stemDraft, draftPlacement, start);
          const anchor = plantingAnchor?.location === locationId && plantingAnchor.requestId === stemDraft?.requestId
            && plantingAnchor.tool === placingTool ? plantingAnchor.point : null;
          const anchorTarget = anchor && regularTool ? drawingTarget(anchor) : null;
          const toolParent = anchorTarget && 'parent' in anchorTarget ? anchorTarget.parent
            : stemDraft?.parent;
          const plantingTools = toolParent ? toolsFor(toolParent) : null;
          const placementRejectionNotice = (problem: 'layoutOutside' | 'layoutChildArea'): ToolNotice => (
            { problem, max: 0, free: 0, cap: 0 });
          /**
           * The tools of the area a row or area starting here joins, or false after naming why it cannot start:
           * an unmeasured or overlapping area, an excluded child area, or a start outside a chosen or bound area
           * is never drawn into a parent (#2351, #2500).
           */
          const toolsAt = (start: Point): PlantingTools | null | false => {
            const target = drawingTarget(start);
            if (!target) return null;
            if ('error' in target) {
              individualPlants.update({ error: target.error, toolNotice: null });
              return false;
            }
            const tools = plantingTools && matchesPlacementParent(target.parent, plantingTools.target)
              ? plantingTools : toolsFor(target.parent);
            if (tools && target.parent.kind !== 'location' && !tools.startsInside(start)) {
              individualPlants.update({ error: null, toolNotice: placementRejectionNotice('layoutOutside') });
              return false;
            }
            if (tools && tools.startsInExcluded(start)) {
              individualPlants.update({ error: null, toolNotice: placementRejectionNotice('layoutChildArea') });
              return false;
            }
            return tools;
          };
          const setAnchor = (point: Point | null) => {
            if (point && regularTool && toolsAt(point) === false) {
              setPlantingAnchor(null);
              return false;
            }
            const canAnchor = Boolean(point && stemDraft && placingTool
              && (placingTool === 'add' || !plantingTools?.inputProblem(placingTool)));
            if (canAnchor && regularTool) individualPlants.update({ error: null, toolNotice: null });
            setPlantingAnchor(canAnchor && point && stemDraft && placingTool
              ? { location: locationId, requestId: stemDraft.requestId, tool: placingTool, point } : null);
            return canAnchor;
          };
          /** The outline of the area a row or area joins, at the hovered start or while it is drawn. */
          const hoveredTarget = regularTool && !anchor && cursorPoint ? drawingTarget(cursorPoint) : null;
          const outlinedParent = anchor ? toolParent : hoveredTarget && 'parent' in hoveredTarget ? hoveredTarget.parent : null;
          const targetOutline = !regularTool ? undefined
            : outlinedParent ? draftPlacement?.targetFrame(outlinedParent)?.world ?? null : null;
          const boundTargetActive = Boolean(stemDraft && stemDraft.parent.kind !== 'location');
          const cursorStartBlocked = Boolean(regularTool && !anchor && cursorPoint && boundTargetActive && plantingTools
            && (!plantingTools.startsInside(cursorPoint) || plantingTools.startsInExcluded(cursorPoint)));
          const toolSegment = placingStems && plantingTools && anchor && cursorPoint
            && (placingTool === 'row' || placingTool === 'area') ? plantingTools.segment(placingTool, anchor, cursorPoint) : null;
          const meters = (value: number) => measurements.number(value, 'length', { maximumFractionDigits: 2 });
          const formattedCount = (value: number) => formatLocalizedNumber(value, getActiveFormattingLocale(), { maximumFractionDigits: 2 });
          const unit = measurements.unit('length');
          const toolCount = toolSegment?.count ?? toolSegment?.points.length ?? 0;
          const toolLabel = toolSegment && (toolSegment.problem
            ? t(toolSegment.problem === 'layoutChildArea'
              ? 'fields:individualPlants.tools.previewChildArea' : 'fields:individualPlants.tools.previewOutside')
            : toolSegment.tool === 'row'
              ? t('fields:individualPlants.tools.rowLabel', {
                length: meters(Math.hypot(toolSegment.end.x_m - toolSegment.start.x_m, toolSegment.end.y_m - toolSegment.start.y_m)),
                count: toolCount, formatted: formattedCount(toolCount), unit })
              : toolSegment.rect && (toolSegment.layout?.kind === 'area'
                ? t('fields:individualPlants.tools.areaSize', { width: meters(toolSegment.rect.width), length: meters(toolSegment.rect.height), unit })
                : t('fields:individualPlants.tools.areaLabel', {
                  width: meters(toolSegment.rect.width), length: meters(toolSegment.rect.height),
                  count: toolCount, formatted: formattedCount(toolCount), unit })));
          const toolProblem = (fill: { problem?: string; maxAdditional: number; freeSlots: bigint } | null, cap: number,
            clearance?: ToolNotice['clearance']) => {
            individualPlants.update({ toolNotice: { problem: fill?.problem ?? 'noFit', max: fill?.maxAdditional ?? 0,
              free: Number(fill?.freeSlots ?? 0), cap, clearance } });
          };
          const addToolStems = (points: readonly StemCoordinates[], area?: { id: string; rect: PlacementRectM }, replacing?: ToolArea) => {
            if (!plantingTools) return;
            const stems = plantingTools.resolve(points, area);
            if ('error' in stems) {
              individualPlants.update({ error: stems.error });
              return;
            }
            individualPlants.update({ toolNotice: null });
            if (replacing) individualPlants.replaceStems(new Set(replacing.keys), stems);
            else individualPlants.addStems(stems);
          };
          /** A released row or area is saved at once, creating the plan of its growing area or joining it (#2670). */
          const startRegularLayout = (layout: PlantLayout, tools = plantingTools) => {
            if (!tools || !stemDraft) return;
            if (stemDraft.stems.length) {
              toolProblem({ problem: 'saveSingles', maxAdditional: 0, freeSlots: 0n }, 0);
              return;
            }
            const problem = tools.inputProblem(layout.angle_deg !== undefined ? 'row' : 'area');
            if (problem) {
              toolProblem({ problem, maxAdditional: 0, freeSlots: 0n }, 0);
              return;
            }
            const parent = tools.target;
            const localGeometry = tools.geometry;
            const placementIssue = tools.layoutProblem(layout);
            if (!localGeometry || placementIssue) {
              individualPlants.update({
                error: null, toolNotice: placementRejectionNotice(placementIssue?.problem ?? 'layoutOutside'),
              });
              return;
            }
            const creation = tools.layoutCreation(layout, draftCrop ? formatCropDisplayName(draftCrop) : '');
            if (!creation) return;
            setPlantingAnchor(null);
            individualPlants.update({ error: null, toolNotice: null });
            const areaKey = graphicalObjectKey(parent.kind, parent.id);
            if (cropLayout.edit?.drawing?.areaKey !== areaKey) objects.select(areaKey);
            cropLayout.draw({
              areaKey, locationId, layout, scene: parent.kind !== 'bed' ? layoutScene : undefined,
              creation: { ...creation, plantsPerSqm: plantsPerSqmOf(draftCrop), excluded: localGeometry.excluded, period: draftPeriod },
            }, drawingHandlers);
          };
          /** Fills an area with plants, or refills a resized one as one step. */
          const fillToolArea = (rect: PlacementRectM, replacing?: ToolArea, tools = plantingTools) => {
            if (!tools || !plantingTools || !stemDraft) return;
            const problem = tools.inputProblem('area');
            if (problem) {
              toolProblem({ problem, maxAdditional: 0, freeSlots: 0n }, 0);
              return;
            }
            if (tools.regularLayout && !replacing) {
              startRegularLayout(tools.areaLayout(rect), tools);
              return;
            }
            const fill = plantingTools.fillArea(rect, replacing && new Set(replacing.keys));
            if (!fill || fill.problem || !fill.positions.length) {
              toolProblem(fill, individualPositionLimit(stemDraft.count),
                fill?.problem === 'noFit' ? plantingTools.limitingClearance(rect) : undefined);
              return;
            }
            addToolStems(fill.positions, { id: replacing?.id ?? crypto.randomUUID(), rect }, replacing);
            // A drawn area is adjusted next: its handles take over until the tool is chosen again.
            if (!replacing) individualPlants.update({ placing: null });
          };
          function finishSegment(start: Point, end: Point) {
            setPlantingAnchor(null);
            if (placingTool !== 'row' && placingTool !== 'area') return;
            // The start decides the area, also when the release comes before its anchor was drawn.
            const tools = toolsAt(start);
            if (!tools) return;
            const segment = tools.segment(placingTool, start, end);
            if (!segment) return;
            if (tools.regularLayout) {
              if (!segment.problem && segment.tool === 'row' && !segment.count) {
                const clearance = segment.layout && tools.rowClearance(layoutRect(segment.layout));
                toolProblem(null, 0, clearance);
              } else if (segment.layout) startRegularLayout(segment.layout, tools);
              return;
            }
            if (segment.tool === 'area') {
              if (segment.rect) fillToolArea(segment.rect, undefined, tools);
              return;
            }
            if (!segment.points.length) {
              const targetRect = tools.targetRect;
              const clearance = targetRect && tools.limitingClearance(targetRect);
              toolProblem({ problem: clearance ? 'noFit' : 'spacing', maxAdditional: 0, freeSlots: 0n }, 0, clearance ?? undefined);
              return;
            }
            addToolStems(segment.points);
          }
          // A direct session saves a filled area at once: it keeps no handles to resize it (#2716).
          const editableArea = stemDraft?.direct ? null : plantingTools?.areas.at(-1) ?? null;
          const fillTarget = plantingTools?.targetRect ? () => fillToolArea(plantingTools.targetRect!) : undefined;
          const taskTargetsOnly = displayMode === 'tasks' && !locationIsEditable;
          const cropTimeRange = !taskTargetsOnly && cropReference != null && cropReferenceDate(cropReference) === null;
          const renderedPlantPlans = [...plansByParent].flatMap(([key, plans]) => {
            const area = areaObjects.get(key);
            if (!area?.rect || !parcelMeters(area.metrics)) return [];
            return plans.filter(({ plan }) => plan.id !== stemDraft?.planId && plan.individual_positions?.length
              && (!taskTargetsOnly || (typeof plan.id === 'number' && plantTaskSummaries.get(plan.id)?.outstanding)));
          });
          const hasDraftStems = Boolean(stemDraft?.stems.length);
          const hasCanopies = (hasDraftStems && Number(stemDraft?.canopy ?? 0) > 0)
            || renderedPlantPlans.some(({ plan }) => Number(plan.estimated_canopy_diameter_m ?? 0) > 0);
          const hasPotentialStemGroups = renderedPlantPlans.some(({ plan }) => (
            Number(plan.estimated_canopy_diameter_m ?? 0) <= 0
            && (plan.individual_positions?.length ?? 0) >= (displayMode === 'tasks' ? AGGREGATE_MIN_TASK_STEMS : AGGREGATE_MIN_STEMS)
          ));
          const overview = fitCanvas(contentBounds);
          const viewport = readViewport(viewportByLocation[locationId], overview);
          const zoomLimits = getZoomLimits(overview.scale, zoomCeiling, viewport.scale);
          const plantViewport = { x: -viewport.x / viewport.scale, y: -viewport.y / viewport.scale,
            width: stageWidth / viewport.scale, height: drawingHeight / viewport.scale };
          const visibility = getVisibleElements(viewport.scale);
          const locationKey = graphicalObjectKey('location', locationId);
          const details = (object: GraphicalObject) => {
            if (object.type === 'plant') onOpenIndividualPlan?.(object.id);
            else onOpenDetails?.(object.type, object.id);
          };
          const overlay = graphicalOverlayTarget(inspection);
          const overlayKey = overlay.key;
          const selectionTargets: GraphicalSelectionTarget[] = [];
          const placementHoles: Point[][] = [];
          const areaMarkers = new Map<string, { testId: string; invalid?: boolean }>();
          if (overlay.areaKey) areaMarkers.set(overlay.areaKey, { testId: 'graphical-object-highlight' });
          for (const key of selectedAreaKeys) {
            areaMarkers.set(key, { testId: 'graphical-area-selection-highlight' });
          }
          if (moveSelection.selection?.locationId === locationId) {
            for (const key of selectedPhysicalAreaKeys) {
              areaMarkers.set(key, { testId: 'graphical-move-selection-highlight', invalid: moveOverlapping });
            }
          }
          if (dimensionEdit?.locationId === locationId) {
            const key = graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id);
            areaMarkers.set(key, { testId: 'graphical-dimension-preview', invalid: areaMarkers.get(key)?.invalid });
          }
          for (const [key, marker] of areaMarkers) {
            const area = areaObjects.get(key);
            if (!area?.rect) continue;
            const sameDrag = geometryPreview?.locationId === locationId
              && geometryPreview.type === area.type && geometryPreview.id === area.id;
            const warning = sameDrag && (area.type === 'field' ? parcelWarnings.get(area.id) : bedWarnings.get(area.id));
            selectionTargets.push({
              key, kind: area.type, rect: area.rect, ...marker,
              invalid: marker.invalid || warning === 'overlap' || warning === 'outside',
            });
          }
          const cropLayoutDraft = cropLayout.edit && {
            planId: cropLayout.edit.plan.id, rect: cropLayoutRect(cropLayout.edit.values),
            layout: cropLayoutFromEdit(cropLayout.edit),
            direction: cropLayout.edit.values.direction,
            angleDeg: cropLayout.edit.values.angleDeg,
            spacing: invalidCropLayoutOptions(cropLayout.edit.values) ? null : cropLayoutSpacing(cropLayout.edit.values),
            marginM: cropLayout.edit.values.marginM,
            activePart: cropLayout.edit.activePart,
          };
          // Every outlined area, and the area of a selected layout, is drawn above its unselected peers,
          // with its parcel above other parcels (#2127).
          const raisedAreaKeys = new Set([overlayKey, ...selectedAreaKeys,
            ...(moveSelection.selection?.locationId === locationId ? selectedPhysicalAreaKeys : []),
            dimensionEdit?.locationId === locationId ? graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id) : null,
          ].filter((key): key is string => Boolean(key)));
          const isRaisedBed = (bed: { id: number }) => raisedAreaKeys.has(graphicalObjectKey('bed', bed.id));
          const drawnParcels = raiseSelected(parcels, ({ rect, layout }) => (
            raisedAreaKeys.has(graphicalObjectKey('field', rect.id)) || layout.bedRects.some(isRaisedBed)));
          const activePlantLabelFont = plantLabelFont(viewport.scale);
          const activeLayoutLabelFont = layoutLabelFont(viewport.scale);
          const measurePlantLabel = measureText.forFont(activePlantLabelFont);
          const measureLayoutLabel = measureText.forFont(activeLayoutLabelFont);
          const selectedPlantStemIds = new Set<string>();
          for (const plant of plantObjects.values()) {
            if (plant.key === overlayKey || selectedPlantKeys.has(plant.key) || plant.key === graphicEditPlantKey
              || (Boolean(showIndividualPanel) && plant.stemId === individualPlants.editor.selectedKey)) {
              selectedPlantStemIds.add(plant.stemId);
            }
          }
          const taskMarkers = showTasks && !locationIsEditable && plantObjects.size
            ? planTaskMarkers([...plantObjects.values()], {
              tasksOnly: displayMode === 'tasks', zoom: viewport.scale, viewport: plantViewport,
              draftPlanId: stemDraft?.planId, selectedStemIds: selectedPlantStemIds,
              summaries: plantTaskSummaries, measureText: measureText.task,
            }) : [];
          const stemTaskMarkers = new Map(taskMarkers.filter(marker => !marker.aggregate)
            .map(marker => [marker.stemId, marker.size]));
          const plantLabels = browseIndividualPlants && showCrops && plantObjects.size
            ? getIndividualPlantLabels([...plantObjects.values()], [...areaObjects.values()].flatMap(object =>
              object.type === 'bed' && object.rect ? [object.rect] : []), viewport,
              { width: stageWidth, height: stageHeight }, measurePlantLabel, {
                font: activePlantLabelFont,
                selectedStemIds: selectedPlantStemIds,
                markerBounds: stemTaskMarkers,
              }) : null;
          const viewportSize = { width: stageWidth, height: stageHeight };
          const projectedBoundary = boundary && projectViewportRect(boundary, viewport);
          const showFallbackLocationLabel = !projectedBoundary
            || !rectsOverlap(projectedBoundary, { x: 0, y: 0, ...viewportSize });
          const locationLabel = boundary ? t("fields:graphical.locationBoundaryLabel", {
            name: location.name,
            width: measurements.number(location.width_m ?? 0, 'length', { maximumFractionDigits: 2 }),
            length: measurements.number(location.length_m ?? 0, 'length', { maximumFractionDigits: 2 }),
            unit: measurements.unit('length'),
          }) : '';
          const movingStem = draggedStem?.location === locationId ? draggedStem : null;
          const taskMarkerRects = taskMarkers.map(marker => taskMarkerBounds(marker, projectViewportRect({
            ...(!marker.aggregate && movingStem?.key === marker.stemId ? movingStem.point : marker.point), width: 0, height: 0,
          }, viewport)));
          /** The task-count markers a bed label leaves free, in screen pixels from the bed's top left corner (#2665). */
          const bedLabelObstacles = (bedId: number): PlacementRect[] => {
            const bedRect = areaObjects.get(graphicalObjectKey('bed', bedId))?.rect;
            const origin = bedRect && projectViewportRect(bedRect, viewport);
            return origin ? taskMarkerRects.filter(marker => rectsOverlap(marker, origin))
              .map(marker => ({ ...marker, x: marker.x - origin.x, y: marker.y - origin.y })) : [];
          };
          const activePlantGuide = plantDistanceGuide?.location === locationId && (placingStems || movingStem)
            ? plantDistanceGuide.guide : null;
          const parcelPlantingSurfaces = new Map(parcels.map(({ rect, layout: { usableArea } }) => [
            rect.id, { ...usableArea, x: rect.x + usableArea.x, y: rect.y + usableArea.y },
          ]));
          const bedDrawn = (bedId: number) => visibility.showBeds
            || matchesPlacementParent(stemDraft?.parent, { kind: 'bed', id: bedId })
            || plansByParent.has(graphicalObjectKey('bed', bedId));
          /** The crops and tasks a bed lists itself: plans without a layout or plants, and tasks targeting the bed. */
          const bedMarkerContent = (bedId: number) => {
            const bed = bedsById.get(bedId);
            const measured = bed && parcelMeters(bed);
            const cropLayouts = measured ? cropLayoutsByBed.get(bedId) ?? [] : [];
            const positionedIds = new Set(cropLayouts.map(entry => entry.plan.id));
            const entries = showCrops && !locationIsEditable ? (cropsByBed.get(bedId) ?? [])
              .filter(entry => !positionedIds.has(entry.plan.id)) : [];
            const targetIds = new Set(positionedIds);
            for (const { plan } of measured ? plansByParent.get(graphicalObjectKey('bed', bedId)) ?? [] : []) {
              if (plan.individual_positions?.length) targetIds.add(plan.id);
            }
            // The bed marker owns only tasks whose target is the bed.
            const tasks = showTasks && !locationIsEditable ? (openTasksByBed.get(bedId) ?? [])
              .filter(task => !task.planting_plan || !targetIds.has(task.planting_plan)) : [];
            const urgency = tasks.length ? summarizeBedTasks(tasks, { today, upcomingEnd }).urgency : undefined;
            return { entries, tasks, urgency };
          };
          const annotations = (() => {
            if (!annotationOverlays) return [];
            const project = (rect: PlacementRect) => projectViewportRect(rect, viewport);
            const obstacles: AreaAnnotationObstacle[] = annotationOverlays.map(rect => ({ rect }));
            const subjects: AreaAnnotationSubject[] = [];
            const bedRotations = new Map<number, GraphicalRotation>();
            if (boundary && projectedBoundary) {
              const footprint = projectedBoundary;
              const { x, y, width, height } = footprint;
              const siteEdges = [
                { x, y: y - 1, width, height: 2 }, { x, y: y + height - 1, width, height: 2 },
                { x: x - 1, y, width: 2, height }, { x: x + width - 1, y, width: 2, height },
              ];
              obstacles.push(...siteEdges.map(rect => ({ rect, owner: locationKey })));
              subjects.push({
                key: locationKey, testId: `location-boundary-label-${locationId}`, kind: 'location',
                texts: [{ text: locationLabel, width: measureText.location(locationLabel) }], footprint,
                gaps: getGraphicalFreeRects(locationCoverage, boundary,
                  { x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER }).map(project),
              });
            }
            for (const { field, rect, layout } of parcels) {
              const key = graphicalObjectKey('field', rect.id);
              const area = areaObjects.get(key);
              if (!area?.rect) continue;
              const footprint = project(area.rect);
              const { usableArea, pixelsPerMeter } = layout;
              for (const bed of layout.bedRects) bedRotations.set(bed.id, bed.placementRotation);
              obstacles.push({ rect: footprint, owner: key });
              const placeholder = rect.id !== DRAFT_AREA_ID ? getParcelPlaceholderState(field) : null;
              const chipText = placeholder
                ? placeholder.kind === 'areaOnly' && placeholder.declaredAreaSqm !== null
                  ? t('fields:graphical.placeholder.chip.areaOnly', {
                      area: measurements.text(placeholder.declaredAreaSqm, 'area', { maximumFractionDigits: 2 }),
                    })
                  : t(`fields:graphical.placeholder.chip.${placeholder.kind}`)
                : null;
              subjects.push({
                key, testId: `field-label-${rect.id}`, kind: 'field',
                texts: [{ text: field.name, width: measureText.parcel(field.name) }], footprint,
                ...(chipText ? {
                  badge: {
                    text: chipText,
                    width: measureText.placeholderChip(chipText),
                    testId: `field-placeholder-chip-${rect.id}`,
                  },
                } : {}),
                gaps: pixelsPerMeter ? getGraphicalFreeRects(area.coverage,
                  { x: area.rect.x + usableArea.x, y: area.rect.y + usableArea.y }, pixelsPerMeter).map(project) : [],
              });
            }
            for (const { key, type, id, metrics, rect } of areaObjects.values()) {
              // Bed names, crop rows and task indicators are drawn within their bed footprints.
              if (type === 'bed' && rect) {
                const footprint = project(rect);
                obstacles.push({ rect: footprint, owner: key });
                // Crop labels inside a bed leave its name, task badge and own rows readable (#2347).
                if (visibility.showBedLabels && bedDrawn(id)) {
                  const { entries, tasks, urgency } = bedMarkerContent(id);
                  const shownMode = locationIsEditable ? 'geometry' : displayMode;
                  const { reserved } = getBedLabelGeometry(rect, viewport.scale, {
                    cropCount: bedCropRowEntries(entries, shownMode).length, taskCount: tasks.length, urgency,
                    tasksShown: includesTasks(shownMode),
                  }, measureText.task, bedLabelObstacles(id));
                  obstacles.push(...reserved.map(area => ({ rect: { ...area, x: footprint.x + area.x, y: footprint.y + area.y } })));
                }
              }
              if (locationIsEditable || displayMode === 'tasks' || !rect) continue;
              const surface = type === 'field' ? parcelPlantingSurfaces.get(id) : rect;
              if (!surface) continue;
              for (const { plan, taskOnly } of cropLayoutsByParent.get(key) ?? []) {
                if (!plan.layout) continue;
                const size = parcelMeters(metrics);
                if (!size) continue;
                const fieldId = type === 'bed' ? bedsById.get(id)?.field : undefined;
                const parentKeys = fieldId ? [key, graphicalObjectKey('field', fieldId)] : [key];
                const picked = layoutSelectionForParent({ kind: type, id });
                const member = picked?.items.find(item => item.id === plan.id);
                const draft = cropLayoutDraft?.planId === plan.id ? cropLayoutDraft : undefined;
                const current = displayedCropLayout(plan.layout, draft, member, picked);
                const angle = current.angle_deg;
                const bounds = rowFootprint(layoutRect(current), angle === undefined ? undefined : Number(angle)).bounds;
                const orientation = type === 'bed' ? bedRotations.get(id) ?? rotation : rotation;
                const world = projectRectInParent(bounds, size, surface, orientation);
                const footprint = project(world);
                const layoutKey = `layout:${plan.id}`;
                obstacles.push({ rect: footprint, owner: layoutKey });
                if (taskOnly) continue;
                if (draft) {
                  // Keep label backgrounds clear of the active move and resize handles.
                  for (const x of [footprint.x, footprint.x + footprint.width]) {
                    for (const y of [footprint.y, footprint.y + footprint.height]) {
                      obstacles.push({ rect: { x: x - 11, y: y - 11, width: 22, height: 22 } });
                    }
                  }
                }
                // The crop and variety, else the crop alone, else no label (#2347).
                const texts = [...new Set([formatCropDisplayName(plan), getCropDisplayName(plan)])]
                  .map(text => ({ text, width: measureLayoutLabel(text) }));
                subjects.push({
                  key: layoutKey, testId: `crop-layout-label-${plan.id}`, kind: 'layout', footprint, texts,
                  parentKeys, gaps: [], font: activeLayoutLabelFont,
                  selected: Boolean(draft || member || selectedCropLayout?.plan.id === plan.id),
                });
              }
            }
            taskMarkers.forEach((marker, index) => {
              if (marker.aggregate) obstacles.push({ rect: taskMarkerRects[index] });
            });
            const reserveStem = (world: Point, stemId?: string) => {
              const point = project({ ...world, width: 0, height: 0 });
              const taskMarker = stemId ? stemTaskMarkers.get(stemId) : undefined;
              const markerWidth = Math.max(16, taskMarker?.width ?? 0);
              const markerHeight = Math.max(16, taskMarker?.height ?? 0);
              obstacles.push({ rect: {
                x: point.x - markerWidth / 2, y: point.y - markerHeight / 2,
                width: markerWidth, height: markerHeight,
              } });
              const label = stemId ? plantLabels?.get(stemId) : undefined;
              if (label) obstacles.push({ rect: { ...label, x: point.x + label.x, y: point.y + label.y } });
            };
            for (const plant of plantObjects.values()) {
              if (plant.plan.id !== stemDraft?.planId) {
                reserveStem(movingStem?.key === plant.stemId ? movingStem.point : plant.rect, plant.stemId);
              }
            }
            if (stemDraft) for (const stem of stemDraft.stems) {
              const parent = stem.graphic?.parent ?? stemDraft.parent;
              const area = areaObjects.get(graphicalObjectKey(parent.kind, parent.id));
              if (!area?.rect) continue;
              const bedRotation = parent.kind === 'bed' ? bedRotations.get(parent.id) : undefined;
              const point = movingStem?.key === stem.key ? movingStem.point
                : stemToCanvas(stem, area.metrics, area.rect, bedRotation ?? rotation);
              if (point) reserveStem(point);
            }
            return layoutAreaAnnotations(subjects, obstacles, viewportSize);
          })();
          const snapping = { enabled: pathSpacing.snap_to_path_spacing, zoom: viewport.scale };
          const fieldSnapping: DragSnapping = {
            ...snapping,
            thresholdPx: FIELD_SNAP_THRESHOLD,
            spacing: {
              centimeters: pathSpacing.parcel_path_spacing_cm,
              pixelsPerMeter: { x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER },
            },
          };
          const fieldDragOptions = new Map<number, AreaMoveDragOptions>();
          for (const { rect: currentFieldRect } of parcels) {
            if (currentFieldRect.id === DRAFT_AREA_ID) continue;
            fieldDragOptions.set(currentFieldRect.id, {
              area: currentFieldRect,
              neighbors: fieldViewModels,
              snapping: fieldSnapping,
              onGuides: setActiveGuides,
            });
          }
          const areaNameTargets: AreaNameTarget[] = [];
          for (const annotation of annotations) {
            if (annotation.subject.kind !== 'field') continue;
            const id = Number(annotation.subject.key.slice(6));
            if (!Number.isFinite(id) || id === DRAFT_AREA_ID) continue;
            areaNameTargets.push({
              key: annotation.subject.key,
              kind: 'field',
              id,
              rect: annotation.rect,
              touchRect: parcelNameTouchRect(annotation.rect, annotation.leader),
              outside: Boolean(annotation.leader),
            });
          }
          if (visibility.showBedLabels) {
            const shownMode = locationIsEditable ? 'geometry' : displayMode;
            for (const { layout } of parcels) {
              for (const bedVm of layout.bedRects) {
                if (bedVm.id === DRAFT_AREA_ID || !bedDrawn(bedVm.id)) continue;
                const bedKey = graphicalObjectKey('bed', bedVm.id);
                const worldRect = areaObjects.get(bedKey)?.rect;
                if (!worldRect) continue;
                const { entries, tasks, urgency } = bedMarkerContent(bedVm.id);
                const cropList = bedCropRowEntries(entries, shownMode);
                const labelGeometry = getBedLabelGeometry(bedVm, viewport.scale, {
                  cropCount: cropList.length, taskCount: tasks.length, urgency,
                  tasksShown: includesTasks(shownMode),
                }, measureText.task, bedLabelObstacles(bedVm.id));
                if (!labelGeometry.name) continue;
                const hasRows = Boolean(labelGeometry.cropRow) || labelGeometry.taskRows > 0 || labelGeometry.moreTasksRow;
                const showBedTasks = includesTasks(shownMode) && tasks.length > 0 && urgency && urgency !== 'completed';
                const nameText = visibility.showDetailedBedLabels && !hasRows && !cropList.length && !showBedTasks && !labelGeometry.name.compact
                  ? `${bedVm.name} (${bedAreaText(bedVm.area, measurements)})`
                  : bedVm.name;
                const measuredWidth = measureText.forFont({
                  fontSize: labelGeometry.name.fontSize,
                  fontFamily: 'Arial, sans-serif',
                  fontStyle: 'normal',
                })(nameText);
                const hitRect = bedNameHitRect(
                  projectViewportRect(worldRect, viewport),
                  labelGeometry.name,
                  measuredWidth,
                  hasRows,
                  viewport.scale,
                );
                if (hitRect) {
                  areaNameTargets.push({ key: bedKey, kind: 'bed', id: bedVm.id, rect: hitRect });
                }
              }
            }
          }
          const focusArea = (rect: PlacementRect): void => {
            setViewportByLocation(previous => ({ ...previous, [locationId]: {
              scale: viewport.scale,
              x: stageWidth / 2 - (rect.x + rect.width / 2) * viewport.scale,
              y: stageHeight / 2 - (rect.y + rect.height / 2) * viewport.scale,
            } }));
          };
          const zoomToArea = (rect: PlacementRect) => zoomToAreaAtLocation(locationId, rect);
          const cropLayoutBounds = (entry: CropLayoutEntry) => {
            const { plan } = entry;
            const parent = cropLayoutParent(plan);
            if (!plan.layout || !parent) return;
            const area = areaObjects.get(graphicalObjectKey(parent.kind, parent.id));
            const size = area && parcelMeters(area.metrics);
            const surface = parent.kind === 'field' ? parcelPlantingSurfaces.get(parent.id) : area?.rect;
            if (!surface || !size) return;
            const orientation = parent.kind === 'bed' ? parcels.flatMap(parcel => parcel.layout.bedRects)
              .find(item => item.id === parent.id)?.placementRotation ?? rotation : rotation;
            const angle = plan.layout.angle_deg;
            return projectRectInParent(rowFootprint(layoutRect(plan.layout), angle === undefined ? undefined : Number(angle)).bounds,
              size, surface, orientation);
          };
          const cropMenuKey = objects.menu?.cropLayoutIds?.length ? objects.menu.key : null;
          const cropMenuEntries = cropMenuKey === null ? [] : (cropLayoutsByParent.get(cropMenuKey) ?? [])
            .filter(entry => objects.menu?.cropLayoutIds?.includes(entry.plan.id));
          const openPlanLossDialog = (
            plan: PlantingPlan,
            options?: { suggestedAffectedPlants?: number; trigger?: HTMLElement | null },
          ) => {
            if (!canRecordLoss || !hasPersistedPlanId(plan)) return;
            const planBed = plan.bed != null ? beds.find(item => item.id === plan.bed) : undefined;
            const planFieldId = planBed?.field ?? plan.parcel ?? undefined;
            const planField = planFieldId != null ? fields.find(item => item.id === planFieldId) : undefined;
            const planLocationId = planField?.location ?? plan.site ?? plan.parcel_location_id ?? activeLocationId ?? undefined;
            const planLocation = planLocationId != null ? locations.find(item => item.id === planLocationId) : undefined;
            const areaLabel = buildPlanAreaHierarchyLabel(plan, {
              includeLocation: locations.length > 1,
              locationName: planLocation?.name ?? plan.site_name,
              fieldName: planField?.name ?? plan.parcel_name,
              bedName: planBed?.name ?? plan.bed_name,
            });
            const returnFocusTarget = options?.trigger
              ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
            setRecordingLoss({
              planId: plan.id,
              initialDate: resolvePlanLossInitialDate(plan, individualSeason),
              planContext: buildCropLossPlanContext(plan, {
                fallbackCropLabel: t('harvests:planNumber', { id: plan.id }),
                areaLabel,
                seasonLabel: plan.origin_season_label ?? individualSeason?.label,
              }),
              suggestedAffectedPlants: options?.suggestedAffectedPlants,
              returnFocusTarget,
            });
          };
          const closePlanLossDialog = (target: HTMLElement | null) => {
            setRecordingLoss(null);
            if (target) {
              window.requestAnimationFrame(() => {
                if (target.isConnected) target.focus({ preventScroll: true });
              });
            }
          };
          const cropLayoutMenu = (() => {
            if (cropMenuKey === null || !cropMenuEntries.length || editingAreas) return;
            if (cropMenuEntries.length > 1) return {
              name: t('fields:graphical.cropLayout.choosePlan'),
              actions: cropMenuEntries.map<HierarchyRowAction>(({ plan }) => ({
                id: `crop-plan-${plan.id}`, label: planChoice(plan), group: 'details',
                onClick: () => selectObject(cropMenuKey, [plan.id]),
              })),
            };
            const [entry] = cropMenuEntries;
            const { plan } = entry;
            const actions: HierarchyRowAction[] = [];
            const canManage = canEditPlacedCropLayout(entry);
            const switching = canManage && plan.layout?.kind === 'rows';
            if (!cropDraftActive) {
              if (onOpenIndividualPlan) actions.push({ id: 'plan-details', group: 'details',
                label: t('plantingPlans:details.title'), icon: <InfoOutlinedIcon fontSize="small" />,
                onClick: () => onOpenIndividualPlan(plan.id) });
              if (canManage && onEditPlantingPlan) actions.push({ id: 'edit-plan', group: 'details',
                label: t('fields:graphical.cropLayout.editPlan'), icon: <EditOutlinedIcon fontSize="small" />,
                onClick: () => onEditPlantingPlan(plan.id) });
              const rect = cropLayoutBounds(entry);
              if (rect) actions.push({ id: 'zoom-crop', group: 'details',
                label: t('fields:graphical.cropLayout.zoomToCrop'), icon: <ZoomInMapIcon fontSize="small" />,
                onClick: () => zoomToArea(rect) });
              if (canRecordLoss && hasPersistedPlanId(plan)) actions.push({ id: 'record-loss', group: 'records',
                label: t('plantingPlans:cropLosses.add'), icon: <ReportProblemOutlinedIcon fontSize="small" />,
                onClick: () => openPlanLossDialog(plan, { trigger: objects.menu?.trigger ?? null }) });
              // A saved layout is edited in its selection (#2349); only a proposal opens the placement editor.
              if (canManage && !editsCropLayoutDirectly(entry)) actions.push({ id: 'edit-layout', group: 'create',
                label: t('fields:graphical.cropLayout.editAction'), icon: <OpenWithIcon fontSize="small" />,
                onClick: () => openCropLayout(entry, locationId, { focusInputs: true }) });
              if (canManage && (objects.menu?.gesture === 'touch' || objects.menu?.trigger)) actions.push({ id: 'select-layouts', group: 'create',
                label: t('fields:graphical.areaSelection.start'), icon: <OpenWithIcon fontSize="small" />,
                onClick: () => selectLayoutMove(cropMenuKey, plan.id, false, true) });
            }
            const drawMore = !cropDraftActive && canManage ? drawMoreOf(entry) : null;
            if (drawMore && !drawMore.reason) actions.push({ id: 'draw-more', group: 'create',
              label: t(drawMore.tool === 'row' ? 'fields:graphical.cropLayout.parts.drawRow' : 'fields:graphical.cropLayout.parts.drawArea'),
              icon: <AddIcon fontSize="small" />, onClick: () => resumeCropLayoutDrawing(entry) });
            if (switching) actions.push({ id: 'switch-direction', group: 'create',
              label: t('fields:graphical.cropLayout.switchDirection'), icon: <AutorenewIcon fontSize="small" />,
              onClick: () => editsCropLayoutDirectly(entry) ? switchCropLayoutDirection(cropMenuKey, entry)
                : openCropLayout(entry, locationId, { switchDirection: true }) });
            if (!cropDraftActive && switching && canEditPlacedCropLayout(entry) && canModifyCropLayout(plan, activeSeasonId)) {
              actions.push({ id: 'convert-to-individual', group: 'create',
                label: t('fields:graphical.cropLayout.conversion.title'), icon: <ParkOutlinedIcon fontSize="small" />,
                onClick: () => setConvertingCropLayout(plan) });
            }
            if (!cropDraftActive && canManage && canModifyCropLayout(plan, activeSeasonId)) {
              if (!entry.proposed) actions.push({ id: 'unplace-layout', group: 'destructive', label: t('fields:graphical.cropLayout.remove'),
                onClick: () => requestPlanningRemoval(undefined, plan) });
              actions.push({ id: 'delete-plan', group: 'destructive', color: 'error',
                label: t('fields:graphical.cropLayout.deletePlan'), icon: <DeleteOutlineIcon fontSize="small" />,
                onClick: () => setDeletingCropLayoutPlan(plan) });
            }
            return actions.length ? { name: formatCropDisplayName(plan), actions } : undefined;
          })();
          const canEditPlant = (plant: GraphicalIndividualPlant) => individualPlants.canEdit && Boolean(plant.plan.updated_at)
            && !cropDraftActive && !individualPlants.editor.saving && !individualPlants.movingPlans.has(plant.id)
            && !(dimensionEdit && dimensionEditChanged(dimensionEdit));
          const editPlant = (plant: GraphicalIndividualPlant, action: IndividualPlacementAction) => {
            if (!canEditPlant(plant)) return;
            objects.close();
            if (locationIsEditable) {
              setDimensionEdit(null);
              moveSelection.clear();
              setEditableLocationId(null);
              setInteractionMode('view');
            }
            individualPlants.startDraft(plant.parent, plant.plan, { action, stemId: plant.stemId });
            focusIndividualParent(plant.parent);
          };
          const transferPreview = layoutMoveSelection && layoutMoveSelection.locationId === locationId
            && layoutMoveSelection.items.length === 1 && !layoutMoveSelection.peers?.length && !selectedPlants.length
            && !moveFits(layoutMoveSelection, layoutMoveSelection.dx, layoutMoveSelection.dy)
            ? destinationForLayout(layoutMoveSelection, layoutMoveSelection.dx, layoutMoveSelection.dy, viewport.scale) : undefined;
          const renderCropLayouts = (parent: PlacementParent, dimensions: PlacementDimensions, surface: PlacementRect,
            placementRotation: GraphicalRotation, worldRect: PlacementRect) => {
            const size = parcelMeters(dimensions);
            if (!size || locationIsEditable) return null;
            const parentKey = graphicalObjectKey(parent.kind, parent.id);
            const entries = cropLayoutsByParent.get(parentKey) ?? [];
            const selectedMove = layoutSelectionForParent(parent);
            const moving = new Map(selectedMove?.items.map(item => [item.id, item]));
            const activeId = cropLayoutDraft?.planId ?? selectedCropLayout?.plan.id;
            // A context menu on one layout outlines that layout, not its parent area (#2305).
            const menuLayoutId = objects.menu?.key === parentKey && overlay.cropLayoutIds.length === 1
              ? overlay.cropLayoutIds[0] : undefined;
            for (const { plan } of entries) {
              if (!plan.layout || (plan.id !== activeId && plan.id !== menuLayoutId && !moving.has(plan.id))
                || (displayMode === 'tasks' && !plantTaskSummaries.get(plan.id)?.outstanding)) continue;
              const draft = cropLayoutDraft?.planId === plan.id ? cropLayoutDraft : undefined;
              const layout = markedCropLayout(plan.layout, draft, moving.get(plan.id), selectedMove);
              const rect = layoutRect(layout);
              const angle = layout.angle_deg === undefined ? undefined : Number(layout.angle_deg);
              const footprint = rowFootprint(rect, angle);
              const toWorld = (point: Point) => projectRectInParent({ ...point, width: 0, height: 0 }, size, worldRect, placementRotation);
              const outline = angle === undefined ? undefined : footprint.corners.flatMap(point => {
                const world = toWorld(point);
                return [world.x, world.y];
              });
              // The drawing tool stays on over a new plan's layouts; presses on them reach their handles (#2299).
              if (draft && cropLayout.edit?.drawing) {
                const worldPerMetre = projectRectInParent({ x: 0, y: 0, width: 1, height: 1 }, size, worldRect, placementRotation).width;
                const pad = (coarsePointer ? 22 : 12) / viewport.scale / Math.max(1e-9, worldPerMetre);
                plantLayoutPieces(displayedCropLayout(plan.layout, draft)).forEach((piece, index) => {
                  const own = layoutRect(piece);
                  const margin = index === (draft.activePart ?? 0) ? pad : 0;
                  const corners = rowFootprint({ x: own.x - margin, y: own.y - margin,
                    width: own.width + 2 * margin, height: own.height + 2 * margin },
                  piece.angle_deg === undefined ? undefined : Number(piece.angle_deg)).corners;
                  placementHoles.push(corners.map(toWorld));
                });
              }
              selectionTargets.push({
                key: `layout:${plan.id}`, kind: 'layout', testId: `graphical-layout-selection-${plan.id}`,
                rect: projectRectInParent(footprint.bounds, size, worldRect, placementRotation), outline,
                invalid: Boolean(draft?.rect && layoutExceedsBed(footprint.bounds, size)
                  || moving.has(plan.id) && selectedMove && !moveFits(selectedMove, selectedMove.dx, selectedMove.dy)
                    && !transferPreview?.clear),
              });
            }
            const visibleRect = {
              x: plantViewport.x - worldRect.x + surface.x, y: plantViewport.y - worldRect.y + surface.y,
              width: plantViewport.width, height: plantViewport.height,
            };
            const previewHandles = (raw: LayoutRect, motion: CropLayoutSnapGesture, bypass: boolean) => {
              const edit = cropLayout.edit;
              if (!edit || !cropHandleGesture.current) return raw;
              const apply = (rect: LayoutRect) => cropLayout.changeByGesture({
                xM: rect.x, yM: rect.y, widthM: rect.width, lengthM: rect.height,
              });
              const layout = activeCropLayout(edit);
              if (!layout || !pathSpacing.snap_to_path_spacing) {
                apply(raw);
                return raw;
              }
              const frame = cropLayoutSnapFrame(size, worldRect, placementRotation, viewport.scale);
              const period = edit.creation?.period
                ?? individualPlacementPeriod(edit.plan.planting_date ?? '', undefined, edit.plan);
              const scene = cropSnapScene(parent, new Set([edit.plan.id]), frame.screenPixelsPerMetre, period);
              if (!scene) {
                apply(raw);
                return raw;
              }
              const spacing = cropLayoutSpacing(edit.values);
              const subject: SnapLayout = { id: edit.plan.id, layout, spacing };
              // The plan's other layouts align and keep clear like any neighbour (#2299).
              scene.neighbors.push(...cropLayoutSiblings(edit).map((sibling, index) => (
                { id: NEW_PART_NEIGHBOR_ID - index, layout: sibling, spacing, reference: true })));
              const suggested = motion.kind !== 'move' && edit.values.suggestDirection;
              const direction = suggested ? preferredRowDirection(raw.height, raw.width) : layout.direction;
              const accepts = (rect: LayoutRect) => {
                if (suggested && preferredRowDirection(rect.height, rect.width) !== direction) return false;
                // A fixed row count spreads its rows across the candidate rectangle (#2662).
                const spacingAt = withSpreadRows(edit.values, { ...edit.values, widthM: rect.width, lengthM: rect.height, direction }, grid);
                return layout.kind !== 'rows' || !spacing || layoutRowPattern({
                  ...layout, direction, x_m: rect.x, y_m: rect.y, width_m: rect.width, length_m: rect.height,
                }, cropLayoutSpacing(spacingAt) ?? spacing) !== null;
              };
              return setCropSnapPreview(raw, bypass, frame,
                held => snapCropLayout(raw, subject, motion, scene, held, accepts, grid), apply);
            };
            return <GraphicalCropLayouts entries={entries} bed={dimensions} surface={surface}
              rotation={placementRotation} mode={displayMode} timeRange={cropTimeRange}
              taskSummaries={plantTaskSummaries} visibleRect={visibleRect} scale={viewport.scale}
              highlightedPlanId={selectedCropLayout?.plan.id} selected={cropLayoutDraft}
              objectKey={objectInteractionEnabled ? parentKey : undefined} moveSelection={selectedMove}
              moveEvents={objectInteractionEnabled && !cropDraftActive
                ? (entry, selected) => cropMoveEvents(parentKey, entry, selected) : undefined}
              moveWithRegion={Boolean(directCropEdit)} coarse={coarsePointer}
              onDraft={cropLayout.saving || moveSaving ? undefined : previewHandles}
              onSelectPart={cropLayout.saving || moveSaving ? undefined : cropLayout.selectPart}
              onGesture={(phase, kind, cancelled, stop) => {
                clearCropSnap();
                if (phase === 'start') {
                  cropHandleGesture.current = cropLayout.beginGesture(kind);
                  stopCropHandle.current = cropHandleGesture.current ? stop ?? null : null;
                  if (!cropHandleGesture.current) stop?.();
                } else if (cropHandleGesture.current) {
                  cropHandleGesture.current = false;
                  stopCropHandle.current = null;
                  cropLayout.endGesture(finishCropLayoutChange, cancelled);
                }
              }} />;
          };
          const renderPlacement = (parent: PlacementParent, dimensions: PlacementDimensions, surface: PlacementRect,
            placementRotation: GraphicalRotation, worldOrigin?: Point) => {
            if (!parcelMeters(dimensions)) return null;
            const draft = matchesPlacementParent(stemDraft?.parent, parent) ? stemDraft : null;
            const parentKey = graphicalObjectKey(parent.kind, parent.id);
            const parentPlans = plansByParent.get(parentKey) ?? [];
            const stems: CanvasStem[] = parentPlans.flatMap(({ plan, crop, cropProjected }) => {
              if (plan.id === draft?.planId) return [];
              const summary = showTasks && !locationIsEditable ? plantTaskSummaries.get(plan.id) : undefined;
              const urgency = summary?.outstanding ? summary.urgency ?? undefined : undefined;
              if (displayMode === 'tasks' && !urgency && !locationIsEditable) return [];
              const phase = showCrops && !locationIsEditable ? crop.phase : undefined;
              const phaseColor = phase && !showTasks ? graphicalCropPhaseColor(theme, phase, crop.plan.color) : undefined;
              const neutralCrop = showTasks || !locationIsEditable && plantCropReference !== undefined
                && (!cropProjected || (plantCropReference.kind === 'range' && !phase));
              return (plan.individual_positions ?? []).map(stem => {
                const key = individualPlantObjectKey(stem.id);
                const object = plantObjects.get(key);
                const label = plantLabels?.get(stem.id);
                return { ...stem, key: stem.id, planId: plan.id, phase, phaseColor, urgency, neutralCrop, taskCount: summary?.outstanding,
                  objectKey: browseIndividualPlants || editGraphicStems ? object?.key : undefined,
                  movable: Boolean(object && canMoveGraphicStem(object)),
                  ...(draggedStem?.key !== stem.id && savedStemPositions?.get(stem.id)),
                  previewOffset: savedStemPreview?.keys.includes(stem.id) && savedStemPreview.plant.id === plan.id
                    && savedStemPreview.plant.plan.updated_at === plan.updated_at ? savedStemPreview.offset : undefined,
                  canopy: Number(plan.estimated_canopy_diameter_m ?? 0),
                  label: label && object ? { ...label, name: label.text } : undefined,
                  selected: key === overlayKey || selectedPlantKeys.has(key) || key === graphicEditPlantKey
                    || Boolean(showIndividualPanel) && stem.id === individualPlants.editor.selectedKey };
              });
            });
            const added = stemDraft?.stems.filter(stem => matchesPlacementParent(stem.graphic?.parent ?? stemDraft.parent, parent)) ?? [];
            stems.push(...added.map(stem => ({ ...stem,
              ...(draggedStem?.key !== stem.key ? liveStemPositions?.get(stem.key) : undefined),
              planId: stemDraft?.planId ?? null, draft: true, objectKey: stem.id ? individualPlantObjectKey(stem.id) : undefined,
              canopy: Number(stemDraft?.canopy ?? 0),
              selected: stem.key === individualPlants.editor.selectedKey || selectedDraftStems.includes(stem.key) })));
            if (!stems.length) return null;
            for (const stem of stems) {
              if (!stem.selected) continue;
              const drag = movingStem?.key === stem.key ? movingStem : null;
              const point = drag?.point ?? displayedStemPoint(stem, dimensions, surface, placementRotation);
              if (!point) continue;
              selectionTargets.push({
                key: `stem:${stem.key}`, kind: 'stem', testId: `graphical-stem-selection-${stem.key}`,
                rect: { x: point.x + (drag ? 0 : worldOrigin?.x ?? 0),
                  y: point.y + (drag ? 0 : worldOrigin?.y ?? 0), width: 0, height: 0 },
                invalid: Boolean(drag?.proposal && !('changes' in drag.proposal)),
              });
            }
            const footprint = areaObjects.get(parentKey)?.rect;
            const visibleRect = footprint && !geometryPreview ? { ...plantViewport,
              x: plantViewport.x - footprint.x + surface.x, y: plantViewport.y - footprint.y + surface.y } : undefined;
            return <GraphicalIndividualPlantsLayer field={dimensions} surface={surface} onZoomTo={locationIsEditable ? undefined : zoomToArea}
              onOpenPlan={objectInteractionEnabled ? onOpenIndividualPlan : undefined}
              rotation={placementRotation} zoom={viewport.scale} stems={stems} visibleRect={visibleRect}
              mode={locationIsEditable ? 'geometry' : displayMode}
              labelFont={activePlantLabelFont}
              activeDragKey={movingStem?.key}
              shouldCancelDrag={() => activePinches.current.has(locationId)}
              claimDrag={claimSavedStemDrag}
              onDraftDragStart={() => endPanSession(locationId)}
              canDragDraft={boxToolLocation !== locationId && !individualPlants.editor.saving && !placingStems && !moveSaving}
              onDragPreview={previewStemDrag}
              onDragReapply={apply => { plantDragReapply.current = apply; }}
              resolveDragPoint={(stem, raw, previousKey, bypass) => {
                if (stem.draft) return resolvePlantSnap(raw, draftPlacement, draftPeriod, draftSpacing, stem.key, previousKey, bypass);
                const source = plantSnapPlans.find(entry => entry.plan.id === stem.planId);
                return resolvePlantSnap(raw, savedStemDragContext(), source?.period ?? null,
                  source?.plan.recommended_within_row_spacing_m, stem.key, previousKey, bypass, true);
              }}
              onMoveWorld={placementContext || editGraphicStems || browseIndividualPlants ? finishRenderedStemDrag : undefined}
              onMove={(key, position) => {
                if (!added.some(stem => stem.key === key && !stem.graphic)) return;
                const world = stemDraft && stemMoveContext?.projectToWorld(stemDraft.parent, position);
                if (world) finishStemDrag(key, world);
                else individualPlants.changeStem(key, position);
              }}
              onSelect={added.length ? (stem, additive, touch) => clickDraftStem(stem, parent, additive, touch) : undefined} />;
          };

          const plantMoveError = individualPlants.moveError;
          const plantConflict = plantMoveError && typeof plantMoveError === 'object' ? plantMoveError : null;
          const localMoveError = moveError?.locationId === locationId ? moveError : null;
          const refreshConflict = plantConflict ? 'plants' : localMoveError?.refresh;
          const moveMessage = plantConflict ? graphicConflictMessage(t, plantConflict, individualPlants.moveErrorAction ?? 'move')
            : typeof plantMoveError === 'string'
              ? explainIndividualPlantError(plantMoveError, individualPlants.moveErrorCause, t).message
              : localMoveError?.message;
          const selectionCounts = new Map<MoveKind | 'plant', number>();
          for (const group of selectionGroups(activeMoveSelection)) {
            selectionCounts.set(group.kind, (selectionCounts.get(group.kind) ?? 0) + group.items.length);
          }
          if (layoutMoveSelection && selectedPlantKeys.size) selectionCounts.set('plant', selectedPlantKeys.size);
          const selectionTitle = selectionCounts.size > 1 ? [...selectionCounts].map(([kind, count]) => (
            t(`fields:graphical.selectionKinds.${kind}`, { count })
          )).join(' · ') : t(layoutMoveSelection ? 'fields:graphical.moveSelection.layouts.title'
            : activeMoveSelection?.kind === 'field' ? 'fields:graphical.moveSelection.parcels.title'
              : 'fields:graphical.moveSelection.title', { count: [...selectionCounts.values()][0] ?? 0 });

          const areaRemovalExceedsLimit = (keys: readonly string[]) => {
            const selected = keys.flatMap(key => areaObjects.get(key) ?? []);
            const fields = new Set(selected.filter(area => area.type === 'field').map(area => area.id));
            const counts = new Map<AreaRemovalReceipt['kind'], number>();
            for (const area of selected) {
              if (area.type === 'bed' && fields.has(bedsById.get(area.id)?.field ?? -1)) continue;
              counts.set(area.type, (counts.get(area.type) ?? 0) + 1);
            }
            return [...counts.values()].some(count => count > MAX_AREA_REMOVAL_TARGETS);
          };
          const areaRemovalLimitMessage = t('hierarchy:removal.errors.area_removal_limit', {
            max: formatLocalizedNumber(MAX_AREA_REMOVAL_TARGETS, getActiveFormattingLocale(), { maximumFractionDigits: 0 }),
          });
          const moveAreaRemovalDisabledReason = physicalSelection && areaRemovalExceedsLimit(selectedPhysicalAreaKeys)
            ? areaRemovalLimitMessage : '';
          const barAreaRemovalDisabledReason = areaRemovalExceedsLimit([...selectedAreaKeys])
            ? areaRemovalLimitMessage : '';
          const layoutRemovalCount = (layoutMoveSelection
            ? selectionGroups(layoutMoveSelection).reduce((sum, group) => sum + group.items.length, 0) : 0)
            + (selectedPlants.length > 0 ? 1 : 0);
          const planningRemovalDisabledReason = layoutRemovalCount > 200
            ? t('fields:graphical.moveSelection.groupLimit', {
              max: formatLocalizedNumber(200, getActiveFormattingLocale(), { maximumFractionDigits: 0 }),
            }) : '';
          const moveToolbar = activeMoveSelection?.locationId === locationId && !dimensionEdit && !cropDraftActive
                    && groupSelected && (
                    <GraphicalContextToolbar ref={editorToolbarRef} testId="graphical-move-selection"
                      label={t(layoutMoveSelection ? 'fields:graphical.moveSelection.layouts.label'
                        : activeMoveSelection.kind === 'field'
                          ? 'fields:graphical.moveSelection.parcels.label' : 'fields:graphical.moveSelection.label')}
                      title={selectionTitle}
                      actions={<>
                        {physicalSelection && canStartPhysicalAreaAction && (
                          <DisabledActionTooltip title={moveAreaRemovalDisabledReason} disableInteractive placement="top">
                            <IconButton color="error"
                              aria-label={t('fields:graphical.areaSelection.remove')} aria-keyshortcuts="Delete"
                              disabled={Boolean(moveAreaRemovalDisabledReason)}
                              onClick={() => requestAreaRemoval(selectedPhysicalAreaKeys)} sx={{ width: 44, height: 44 }}>
                              <DeleteOutlineIcon fontSize="small" />
                            </IconButton>
                          </DisabledActionTooltip>
                        )}
                        {layoutMoveSelection && (
                          <DisabledActionTooltip title={planningRemovalDisabledReason} disableInteractive placement="top">
                            <IconButton color="error"
                              aria-label={t('fields:graphical.selectionKinds.remove')} aria-keyshortcuts="Delete"
                              disabled={moveSaving || Boolean(planningRemovalDisabledReason)}
                              onClick={() => requestPlanningRemoval()} sx={{ width: 44, height: 44 }}>
                              <DeleteOutlineIcon fontSize="small" />
                            </IconButton>
                          </DisabledActionTooltip>
                        )}
                        <Button onClick={() => {
                          cancelLayoutMoveGesture(); selectionModel.clear(); clearPlantSelection(); setMoveError(null);
                        }}
                          aria-label={t('fields:graphical.moveSelection.clear')} title={t('fields:graphical.moveSelection.clear')}
                          disabled={moveSaving} sx={{ minHeight: 44, minWidth: 44, gap: 0.5 }}>
                          <CloseIcon fontSize="small" />
                          <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                            {t('fields:graphical.moveSelection.clear')}
                          </Box>
                        </Button>
                      </>}>
                    </GraphicalContextToolbar>
                  );
          const editedCropParent = cropLayout.edit && cropLayoutParent(cropLayout.edit.plan);
          // While rows or areas are drawn, the target is the area the next one starts in (#2670).
          const drawingParent = outlinedParent ?? editedCropParent;
          const drawingTargetName = drawingParent
            ? areaObjects.get(graphicalObjectKey(drawingParent.kind, drawingParent.id))?.name : undefined;
          // An explicit edit opens in the sidebar; a direct edit of the selected layout sits in its inspector (#2349).
          const renderCropLayoutToolbar = (
            edit: CropLayoutEdit,
            direct: boolean,
            slots?: { afterFields?: ReactNode; sticky?: boolean },
          ) => (
                    <GraphicalCropLayoutToolbar projectId={projectId} ref={direct ? undefined : editorToolbarRef}
                      key={edit.drawing ? `drawing-${edit.drawing.areaKey}` : `${direct ? 'direct-' : ''}crop-layout-${edit.plan.id}`}
                      targetName={edit.drawing ? drawingTargetName : editedCropParent
                        ? areaObjects.get(graphicalObjectKey(editedCropParent.kind, editedCropParent.id))?.name : undefined}
                      plantsPerSqm={cropOptions.crops?.find(crop => crop.id === editingAreaCrop)?.plants_per_m2}
                      edit={edit} saving={cropLayout.saving || moveSaving} error={cropLayout.error}
                      recovery={cropLayout.recovery ? { draft: cropLayout.recovery === 'draft',
                        onReload: () => {
                          // An automatic arrangement has no saved layout to reload; it is arranged again from the fresh plans (#2671).
                          if (edit.proposed) {
                            cropLayout.close();
                            locationPlans.refresh();
                          } else void cropLayout.reloadConflict();
                        } } : undefined}
                      problem={cropLayout.problem} onChange={cropLayout.change} onChangeDirection={cropLayout.changeDirection} onInputsBlur={cropLayout.endTyping}
                      history={direct ? undefined : { canUndo: cropLayout.canUndo, canRedo: cropLayout.canRedo,
                        onUndo: cropLayout.undo, onRedo: cropLayout.redo }}
                      onSave={() => { void cropLayout.save(finishCropLayoutChange, false, finishCropPlanCreation); }}
                      onCommit={direct || edit.drawing ? () => cropLayout.commit(finishCropLayoutChange) : undefined}
                      stickySummary={slots ? Boolean(slots.sticky) : stickyCropLayoutSummary}
                      afterFields={slots?.afterFields}
                      confirmation={cropLayout.confirmation}
                      onConfirm={() => { void cropLayout.save(finishCropLayoutChange, true); }}
                      onDismissConfirmation={cropLayout.dismissConfirmation}
                      onCancel={cropLayout.close} onEscape={cropLayout.escape}
                      parts={edit.creation || isMultiPartCropLayout(edit)
                        ? { onSelect: cropLayout.selectPart, onRemove: cropLayout.removePart } : undefined}
                      drawing={edit.drawing ? {
                        notice: individualPlants.editor.toolNotice && toolNoticeMessage(t, individualPlants.editor.toolNotice, measurements),
                        status: <GraphicalSaveStatus status={formSaveStatus} labelled />,
                        headerTarget: wideSidebar ? sidebarHeaderTarget : undefined,
                        unsaved: cropLayout.drawnUnsaved,
                        canRetry: cropLayout.errorRetryable,
                        onDone: finishDrawing, onRetry: () => { void cropLayout.retryDrawn(); }, onDiscard: cropLayout.discardDrawn,
                      } : undefined} />
                  );
          const cropLayoutEditor = explicitCropEdit?.locationId === locationId && !dimensionEdit
            && renderCropLayoutToolbar(explicitCropEdit, false);
          const directCropLayoutEditor = directCropEdit?.locationId === locationId
            && selectedCropLayout?.plan.id === directCropEdit.plan.id
            ? (slots: { afterFields: ReactNode; sticky: boolean }) => renderCropLayoutToolbar(directCropEdit, true, slots)
            : undefined;
          // The sidebar shows the selected area's own actions beside its measurements (#1993).
          const dimensionKey = dimensionEdit ? graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id) : null;
          const dimensionExtraActions = wideSidebar && dimensionEdit && dimensionKey && canStartPhysicalAreaAction
            && dimensionEdit.kind !== 'location' ? <>
              <AppTooltip title={tHierarchy(dimensionEdit.kind === 'field' ? 'actions.duplicateField' : 'actions.duplicateBed')}>
                <IconButton aria-label={tHierarchy(dimensionEdit.kind === 'field' ? 'actions.duplicateField' : 'actions.duplicateBed')}
                  onClick={() => {
                    if (dimensionEdit.kind === 'field') openDuplicateField(dimensionEdit.id);
                    else void duplicateBedInPlace(dimensionEdit.id);
                  }} sx={{ width: 44, height: 44 }}><ControlPointDuplicateIcon fontSize="small" /></IconButton>
              </AppTooltip>
              {areaPositionBasis(dimensionKey) && <AppTooltip title={t('fields:graphical.position.title')}>
                <IconButton aria-label={t('fields:graphical.position.title')} onClick={() => openAreaPosition(dimensionKey)}
                  sx={{ width: 44, height: 44 }}><OpenWithIcon fontSize="small" /></IconButton>
              </AppTooltip>}
            </> : undefined;
          const editedParcelPlaceholder = dimensionEdit?.kind === 'field'
            ? (() => {
                const editedField = fields.find(item => item.id === dimensionEdit.id);
                return editedField ? getParcelPlaceholderState(editedField) : null;
              })()
            : null;
          const dimensionParentArea = dimensionEdit?.kind === 'bed'
            ? (() => {
                const parentFieldId = bedsById.get(dimensionEdit.id)?.field;
                const parentField = parentFieldId === undefined ? undefined : fields.find(item => item.id === parentFieldId);
                return parentField?.id != null ? {
                  type: 'field' as const,
                  name: parentField.name,
                  onSelect: () => selectGraphicEditTarget(graphicalObjectKey('field', parentField.id!), false, false),
                } : undefined;
              })()
            : undefined;
          const dimensionEditor = canEditPhysicalAreas && dimensionEdit?.locationId === locationId && (
                    <GraphicalDimensionToolbar ref={editorToolbarRef}
                      key={`dimensions-${dimensionEdit.kind}-${dimensionEdit.id}-${dimensionEdit.correction ? 'correction' : 'regular'}`}
                      name={dimensionEdit.name} parentArea={dimensionParentArea} correction={dimensionEdit.correction} automatic={dimensionEdit.automatic}
                      values={dimensionEdit}
                      allowPartial={allowsPartialCorrection(dimensionEdit)}
                      notice={editedParcelPlaceholder ? reviewedMeasurements : (reviewedMeasurements ?? dimensionNotice)}
                      banner={editedParcelPlaceholder ? (
                        <GraphicalParcelPlaceholderNotice
                          kind={editedParcelPlaceholder.kind}
                          canEditAreas={canEditPhysicalAreas}
                        />
                      ) : undefined}
                      saving={dimensionSaving} blocked={moveSaving} error={dimensionError} errorRetryable={dimensionErrorRetryable} unchanged={!dimensionEditChanged(dimensionEdit)}
                      reviewCurrent={dimensionStale ? () => { void loadCurrentDimensions(); } : undefined}
                      focusInputs={Boolean(dimensionEdit.focusInputs)}
                      onChange={changeDimensionValues}
                      onDeclaredAreaChange={dimensionEdit.declaredArea === undefined ? undefined : value => {
                        const startsStep = !typingStep.current && value !== dimensionEdit.declaredArea;
                        if (startsStep) typingStep.current = true;
                        const before = dimensionSnapshot(dimensionEdit);
                        setDimensionEdit(edit => edit && (startsStep
                          ? recordDimensionStep({ ...edit, declaredArea: value }, before) : { ...edit, declaredArea: value }));
                      }}
                      onInputsBlur={() => { typingStep.current = false; }}
                      history={dimensionHasDraftHistory ? {
                        canUndo: Boolean(dimensionEdit.history?.past.length), canRedo: Boolean(dimensionEdit.history?.future.length),
                        onUndo: () => stepDimension('undo'), onRedo: () => stepDimension('redo'),
                      } : undefined}
                      savedHistory={workspaceHistory}
                      onSave={() => { void saveDimensions(); }} onCancel={cancelDimensionEdit} onEscape={escapeDimensionEdit}
                      onRemove={canStartPhysicalAreaAction ? () => removeAreaFromMenu(graphicalObjectKey(dimensionEdit.kind, dimensionEdit.id)) : undefined}
                      extraActions={dimensionExtraActions}
                      />
                  );
          const areaDraftPanel = canEditPhysicalAreas && areaDraft?.locationId === locationId && (
                    <GraphicalAreaDraftPanel key={`${areaDraft.kind}-${areaDraft.parentId}`} values={areaDraft}
                      title={t(areaDraft.kind === 'field' ? 'fields:graphical.draft.newParcel' : 'fields:graphical.draft.newBed')}
                      blockedReason={draftBlockedReason} placementIssue={draftPlacementIssue}
                      hasPreview={Boolean(draftViewRect())} canDraw={canDrawAreaDraft(locationId)}
                      saving={draftSaving} error={draftError}
                      nameError={draftNameError?.name === areaDraft.name.trim() ? draftNameError.message : null}
                      onChange={resizeAreaDraft}
                      onNudge={(dxM, dyM) => {
                        const position = draftStoredPosition(dxM, dyM);
                        if (position) setAreaDraft(draft => draft && { ...draft, position });
                      }}
                      onSave={() => { void saveAreaDraft(); }} onCancel={cancelAreaDraft} inline={wideSidebar} />
                  );
          // The summary bars stand for two or more objects; one shows its own details instead (#2336).
          // While a touch selection is on, the bar with its hint stays until the first object is tapped.
          const showPlantSelectionBar = !layoutMoveSelection && (browseIndividualPlants || editGraphicStems)
            && (selectedPlantKeys.size > 0 ? groupSelected : currentPlantSelection.mode);
          const showAreaSelectionBar = selectAreas
            && (selectedAreaKeys.size > 0 ? groupSelected : currentAreaSelection.mode);
          const showSelectionBars = selectedDraftStems.length > 0 || showPlantSelectionBar || showAreaSelectionBar;
          const selectionBars = <>
                  {selectedDraftStems.length > 0 && <GraphicalSelectionBar inline={wideSidebar} texts="individualPlants.selection"
                    testId="individual-plant-selection" count={selectedDraftStems.length}
                    onClear={() => { setDraftStemSelection(null); individualPlants.select(activeDraft?.planId ?? null, activeDraft?.parent ?? null); }} />}
                  {showPlantSelectionBar && (
                    <GraphicalSelectionBar inline={wideSidebar} texts="individualPlants.selection" testId="individual-plant-selection"
                      count={selectedPlantKeys.size} onClear={clearPlantSelection}
                      extraAction={canRecordLoss && !cropDraftActive && compatibleStemGroup.length > 0
                        && hasPersistedPlanId(compatibleStemGroup[0].plan) ? (
                        <Button size="small" startIcon={<ReportProblemOutlinedIcon fontSize="small" />}
                          onClick={event => openPlanLossDialog(compatibleStemGroup[0].plan, {
                            suggestedAffectedPlants: compatibleStemGroup.length,
                            trigger: event.currentTarget,
                          })}
                          sx={{ minHeight: 44 }}>
                          {t('plantingPlans:cropLosses.add')}
                        </Button>
                      ) : undefined}
                      onRemove={individualPlants.canEdit ? () => requestPlantRemoval() : undefined} />
                  )}
                  {showAreaSelectionBar && (
                    <GraphicalSelectionBar inline={wideSidebar} texts="graphical.areaSelection" testId="graphical-area-selection"
                      count={selectedAreaKeys.size} onClear={clearAreaSelection}
                      removeDisabledReason={barAreaRemovalDisabledReason}
                      onRemove={canStartPhysicalAreaAction
                        ? () => requestAreaRemoval([...selectedAreaKeys]) : undefined} />
                  )}
          </>;
          // A new plan drawn with Row or Area keeps the tool's draft for further layouts behind its inspector (#2299).
          const individualPanel = showIndividualPanel && !cropLayout.edit?.drawing && (
                  <GraphicalIndividualPlantsPanel sheetRef={individualSheetRef} key={stemDraft?.requestId} location={location} fields={parcels.map(({ field }) => field)} beds={beds}
                    season={individualSeason} controller={individualPlants} cropOptions={cropOptions}
                    lesson={plantPlacementHint} historyPending={moveSaving}
                    onDone={finishDrawing} onCheckedWrite={batchId => directWritten.current(batchId)}
                    onRemoveSaved={stemId => requestPlantRemoval(plantObjects.get(individualPlantObjectKey(stemId)))}
                    placementContext={draftPlacement} preview={placementPreview} onKeyboardPlacement={keyboardPlacement}
                    onRefreshGeometry={() => setLayoutAttempt(attempt => attempt + 1)}
                    onPlacementSaved={batchId => finishPlantBatch(
                      batchId, t('fields:individualPlants.placementSaved'), selectionScope,
                    )}
                    onClose={() => canvasToolsRefs.current[locationId]?.focus({ preventScroll: true })}
                    drawingStatus={<GraphicalSaveStatus status={formSaveStatus} labelled />}
                    headerTarget={wideSidebar ? sidebarHeaderTarget : undefined}
                    onFocusParent={focusIndividualParent}
                    tools={plantingTools ? {
                      previewCount: toolSegment?.problem ? 0 : toolSegment?.count, plantSpacing: plantingTools.plantSpacing, rowSpacing: plantingTools.rowSpacing,
                      marginWidth: plantingTools.marginWidth, marginLength: plantingTools.marginLength,
                      onFill: fillTarget, drawingTarget: outlinedParent,
                      area: editableArea ? { rect: editableArea.rect, count: editableArea.keys.length } : null,
                      onAreaRect: rect => { if (editableArea) fillToolArea(rect, editableArea); },
                    } : undefined} />
          );
          const hasInspector = !locationIsEditable && areaInteractionEnabled && !explicitCropEdit
            && Boolean(inspectedKey && objectModel.has(inspectedKey));
          const sidebarEditor = individualPanel || cropLayoutEditor || dimensionEditor || areaDraftPanel || moveToolbar || null;
          const sidebarHasContent = Boolean(sidebarEditor) || showSelectionBars || hasInspector;
          const parcelForNewBed = dimensionEdit?.kind === 'field' ? dimensionEdit.id
            : dimensionEdit?.kind === 'bed' ? beds.find(bed => bed.id === dimensionEdit.id)?.field ?? null
              : parcels.length === 1 ? parcels[0].field.id ?? null : null;
          // The mode's creation actions (#1993): Add plants in Planning, Add parcel / Add bed in Edit areas.
          const sidebarActions: GraphicalSidebarAction[] = locationIsEditable ? canStartPhysicalAreaAction ? [
            { id: 'add-parcel', label: tHierarchy('actions.addField'), icon: <AddIcon fontSize="small" />,
              onClick: () => startAreaDraft('field', locationId) },
            ...(parcelForNewBed == null ? [] : [{ id: 'add-bed', label: tHierarchy('actions.addBed'),
              icon: <AddIcon fontSize="small" />, onClick: () => startAreaDraft('bed', parcelForNewBed) }]),
          ] : [] : individualSeason && individualPlants.canEdit && canEditIndividualPlants && !cropDraftActive ? [
            { id: 'add-plants', label: t('fields:individualPlants.addTitle'), icon: <AddIcon fontSize="small" />,
              onClick: () => startCropPlan() },
          ] : [];
          const showWideSidebar = wideSidebar && (canEditAreas || individualPlants.canEdit || sidebarHasContent);
          const compactEditorOpen = Boolean(moveToolbar || cropLayoutEditor || dimensionEditor || areaDraftPanel
            || showIndividualPanel);
          const inspectorNode = <Box ref={setInspectorTarget} data-testid="graphical-inspector" />;
          const sidebarColumnWidth = (sidebarOpen ? GRAPHICAL_SIDEBAR_WIDTH : GRAPHICAL_SIDEBAR_RAIL_WIDTH) + 12;
          return (
            <Box key={locationId} ref={graphicWorkspaceRef} role="region" tabIndex={0} className="ofp-focus-region"
              aria-label={t("fields:graphical.locationTitle", { name: location.name })}
              aria-keyshortcuts={((canStartPhysicalAreaAction && selectedPhysicalAreaKeys.length)
                || (!cropDraftActive && (layoutMoveSelection
                  || (individualPlants.canEdit && (selectedPlantKey || selectedPlantKeys.size)))))
                ? 'Delete' : undefined}
              onKeyDown={handleGraphicDelete}
              onPointerDownCapture={event => {
                if (event.target instanceof HTMLCanvasElement) focusGraphicWorkspace();
              }}>
                <Box data-graphical-workspace sx={{
                  '--graphic-available-height': `${measuredStageHeight}px`,
                  display: "grid", alignItems: "start", gap: { xs: 0, md: showWideSidebar ? 1.5 : 0 },
                  gridTemplateColumns: { xs: "minmax(0, 1fr)", md: showWideSidebar
                    ? `minmax(0, 1fr) ${sidebarOpen ? GRAPHICAL_SIDEBAR_WIDTH : GRAPHICAL_SIDEBAR_RAIL_WIDTH}px` : "minmax(0, 1fr)" },
                }}>
                <Box
                  ref={(node: HTMLDivElement | null) => {
                    locationCanvasRefs.current[locationId] = node;
                  }}
                  tabIndex={-1}
                  sx={{
                    width: "100%",
                    display: { xs: 'flex', md: 'block' }, flexDirection: 'column',
                    overflow: "hidden",
                    borderRadius: 2,
                    border: "1px solid",
                    borderColor: "divider",
                    '& .konvajs-content': { touchAction: 'none' },
                    position: "relative",
                    bgcolor: "background.paper",

                  }}
                >
                  {optionalPlanningHint.show && locationId === activeLocationId && (
                    <GraphicalOptionalPlanningHint ref={optionalHintRef} onClose={optionalPlanningHint.close} />
                  )}
                  {!wideSidebar && <>{moveToolbar}{cropLayoutEditor}{dimensionEditor}</>}
                  <Box ref={(node: HTMLDivElement | null) => { activeCanvasRef.current = node; }}
                    sx={{ position: "relative", flexShrink: 0 }}>
                  {!areaPositionDraft && (moveOverlapping || moveMessage) && (
                    <Alert severity={moveOverlapping ? 'warning' : 'error'} role={moveOverlapping ? 'status' : 'alert'}
                      action={!moveOverlapping && refreshConflict ? <Button color="inherit" size="small"
                        onClick={() => {
                          if (refreshConflict === 'plants') individualPlants.refresh();
                          else if (refreshConflict === 'areas') void refreshLocationAfterMove(locationId);
                          else locationPlans.refresh();
                        }} disabled={moveSaving || individualPlants.editor.saving}
                        sx={{ pointerEvents: 'auto', minHeight: 44, whiteSpace: 'nowrap' }}>
                        {t('fields:graphicConflict.refresh')}
                      </Button> : undefined}
                      sx={{ position: 'absolute', zIndex: 2, top: 8, maxWidth: 'calc(100% - 112px)',
                        left: '50%', transform: 'translateX(-50%)', pointerEvents: 'none',
                        '& .MuiAlert-message': { overflowWrap: 'anywhere', whiteSpace: 'pre-line', minWidth: 0 },
                        ...(!moveOverlapping && refreshConflict && {
                          width: 'min(calc(100% - 16px), 560px)', maxWidth: 'none', zIndex: 4,
                          display: { xs: 'grid', sm: 'flex' }, gridTemplateColumns: 'auto minmax(0, 1fr)',
                          '& .MuiAlert-action': { gridColumn: 2, justifySelf: 'end', paddingTop: 0 },
                        }) }}>
                      {moveOverlapping ? t('fields:graphical.moveSelection.overlap') : moveMessage}
                    </Alert>
                  )}
                  <GraphicalCanvasTools key={activeSeasonId ?? 'no-season'}
                    // The docked sidebar does not change the canvas tools' density (#1993).
                    width={showWideSidebar ? stageWidth + sidebarColumnWidth : stageWidth} height={drawingHeight}
                    fullscreen={fullscreenLocationId === locationId}
                    history={canEditAreas || individualPlants.canEdit ? workspaceHistory : undefined}
                    wideHistoryTarget={historyToolbarTarget}
                    layers={onDisplayModeChange && <GraphicalLayersControl mode={displayMode} locked={cropDraftActive}
                      onMode={mode => {
                        if (cropDraftActive) return;
                        setBedPlanningScope(null);
                        onDisplayModeChange(mode);
                      }} />}
                    bottomInset={hasMetricGeometry && !scaleBesideLegend ? SCALE_INDICATOR_CLEARANCE : undefined} atZoomLimit={{ in: viewport.scale >= zoomLimits.max, out: viewport.scale <= zoomLimits.min }}
                    onTriggerChange={button => { canvasToolsRefs.current[locationId] = button; }}
                    onZoom={direction => handleZoom(locationId, direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP)}
                    onFit={() => resetViewport(locationId)}
                    onFullscreen={() => { void toggleGraphicFullscreen(locationId); }}
                    onRotate={direction => handleRotate(locationId, direction)}
                    warnings={<GraphicalGeometryWarnings t={t} parcels={parcels} analysis={geometry}
                      outsideParcels={fieldsOutsideBoundary} focusArea={focusArea} />}
                    handTool={mouseInput ? { active: handTool, toggle: toggleHandTool } : undefined}
                    selectionBox={touchInput ? {
                      active: boxToolLocation === locationId, toggle: () => toggleSelectionBoxTool(locationId),
                      disabled: !areaInteractionEnabled || Boolean(explicitCropEdit),
                    } : undefined}
                    individualPlants={individualSeason && individualPlants.canEdit && !individualPlantsInWorkspaceToolbar
                      && !locationIsEditable && fullscreenLocationId !== locationId ? {
                      active: Boolean(showIndividualPanel),
                      toggle: () => individualPlants.update({ open: true }),
                      add: !cropDraftActive ? () => startCropPlan() : undefined,
                    } : undefined}
                  />
                  {!locationIsEditable && ((showCrops && (locationPlans.loading || locationPlans.failed))
                    || (showTasks && (bedTasks.loading || bedTasks.failed))) && (
                    <Stack data-graphical-annotation-obstacle sx={{ position: 'absolute', zIndex: 2, left: 12, right: 110, top: 54,
                      width: 'fit-content', maxWidth: 'calc(100% - 122px)' }}>
                      {showCrops && locationPlans.failed && <Alert severity="error"
                        action={<LoadRetryButton onClick={locationPlans.refresh} />}>
                        {t('fields:graphical.display.cropLoadError')}
                      </Alert>}
                      {showTasks && bedTasks.failed && (!showCrops || !locationPlans.failed) && <Alert severity="error" action={<LoadRetryButton onClick={bedTasks.refresh} />}>
                        {t('fields:graphical.taskLayer.loadError')}
                      </Alert>}
                      {((showCrops && locationPlans.loading) || (showTasks && bedTasks.loading)) && (
                        <Typography role="status" variant="caption" sx={{ bgcolor: 'background.paper', p: 0.5 }}>
                          {t('common:messages.loading')}
                        </Typography>
                      )}
                    </Stack>
                  )}
                  <Stage
                    key={`stage-${locationId}-${interactionMode}-${locationIsEditable ? "edit" : "view"}`}
                    width={stageWidth}
                    height={drawingHeight}
                    draggable={false}
                    x={viewport.x}
                    y={viewport.y}
                    scaleX={viewport.scale}
                    scaleY={viewport.scale}
                    onMouseDown={(event) =>
                      handleStageMouseDown(locationId, viewport, event)
                    }
                    onMouseMove={(event) =>
                      handleStageMouseMove(locationId, event)
                    }
                    onMouseUp={() => handleStageMouseUp(locationId)}
                    onMouseLeave={() => {
                      if (!cancelMouseBox.current) {
                        handleStageMouseUp(locationId);
                        objects.cancelPress();
                      }
                      const stage = stageRefs.current[locationId];
                      if (stage) stage.container().style.cursor = '';
                    }}
                    onClick={event => selectAtStage(locationId, event)}
                    onTap={event => selectAtStage(locationId, event)}
                    onContextMenu={event => objects.contextStage(event)}
                    onWheel={(event) => handleStageWheel(locationId, event)}
                    onDblTap={({ evt }) => {
                      if (evt.type === 'touchend' && !objects.didLongPress() && !activePinches.current.has(locationId)) {
                        handleStageDoubleTap(locationId);
                      }
                    }}
                    onTouchStart={(event) =>
                      handleStageTouchStart(locationId, viewport, event)
                    }
                    onTouchMove={(event) => {
                      objects.moveStage(event);
                      handleStageTouchMove(locationId, event);
                    }}
                    onTouchEnd={event => {
                      objects.endTouch(event.evt);
                      if (!event.evt.touches.length) finishSelectionBox();
                      handleStageTouchEnd(locationId, event.evt.touches.length, event.evt);
                    }}
                    onTouchCancel={event => {
                      setSelectionBox(null);
                      savedStemPress.current = null;
                      cancelLayoutMoveGesture();
                      objects.endTouch(event.evt);
                      objects.cancelPress();
                      handleStageTouchEnd(locationId, event.evt.touches.length);
                    }}
                    ref={(node) => {
                      stageRefs.current[locationId] = node;
                    }}
                  >
                    <Layer>
                      {boundary ? (
                        <Group>
                          <GraphicalFreeRectangles coverage={locationCoverage} origin={boundary}
                            scale={{ x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER }} kind="site"
                            objectKey={objectInteractionEnabled || locationIsEditable ? locationKey : undefined} />
                          <Rect
                            {...boundary}
                            stroke={theme.palette.text.secondary}
                            strokeWidth={2}
                            strokeScaleEnabled={false}
                            dash={[8 / viewport.scale, 6 / viewport.scale]}
                            listening={objectInteractionEnabled || locationIsEditable}
                            hitStrokeWidth={8 / viewport.scale}
                            data-graphical-object-key={locationKey}
                            data-testid={`location-boundary-${locationId}`}
                          />
                          {renderCropLayouts({ kind: 'location', id: locationId }, location, boundary, rotation, boundary)}
                        </Group>
                      ) : null}
                      {drawnParcels.map(({ field, rect: currentFieldRect, layout }) => {
                        const fieldId = currentFieldRect.id;
                        const plantingSurface = parcelPlantingSurfaces.get(fieldId);
                        const { usableArea: fieldUsableArea, storedUsableArea, pixelsPerMeter, bedRects } = layout;
                        const parcelReport = geometry.parcelReports.get(fieldId);
                        const bedSpacing = pixelsPerMeter
                          ? { centimeters: pathSpacing.bed_path_spacing_cm, pixelsPerMeter }
                          : undefined;
                        const fieldWarning = parcelWarnings.get(fieldId);
                        const fieldDragProps = getFieldInteractionProps(
                          fieldId, currentFieldRect,
                          { width: contentWidth, height: contentHeight },
                          fieldViewModels, locationId, rotation, boundary,
                          { ...snapping, thresholdPx: FIELD_SNAP_THRESHOLD, spacing: {
                            centimeters: pathSpacing.parcel_path_spacing_cm,
                            pixelsPerMeter: { x: FIELD_WORLD_PX_PER_METER, y: FIELD_WORLD_PX_PER_METER },
                          } },
                        );
                        const parcelPlaceholder = fieldId !== DRAFT_AREA_ID ? getParcelPlaceholderState(field) : null;
                        return (
                          <Group
                            key={fieldId}
                            x={currentFieldRect.x + (moveOffsetFor('field', fieldId)?.dx ?? 0)}
                            y={currentFieldRect.y + (moveOffsetFor('field', fieldId)?.dy ?? 0)}
                            name="graphical-editable"
                            data-testid={`field-group-${fieldId}`}
                            data-graphical-drag-key={graphicalObjectKey('field', fieldId)}
                            dragDistance={fieldId === DRAFT_AREA_ID ? undefined : GRAPHICAL_DRAG_DISTANCE}
                            {...fieldDragProps}
                          >
                            <Rect
                              x={fieldUsableArea.x}
                              y={fieldUsableArea.y}
                              width={fieldUsableArea.width}
                              height={fieldUsableArea.height}
                              fill={parcelPlaceholder ? (placeholderHatchTile ? undefined : placeholderStyle.baseFill) : theme.palette.background.paper}
                              fillPatternImage={parcelPlaceholder ? (placeholderHatchTile as unknown as HTMLImageElement | undefined) : undefined}
                              fillPatternRepeat={parcelPlaceholder && placeholderHatchTile ? 'repeat' : undefined}
                              fillPatternScale={parcelPlaceholder && placeholderHatchTile ? { x: 1 / viewport.scale, y: 1 / viewport.scale } : undefined}
                              listening={objectInteractionEnabled || locationIsEditable}
                              data-graphical-object-key={graphicalObjectKey('field', fieldId)}
                              data-placeholder={parcelPlaceholder ? 'true' : undefined}
                              data-placeholder-kind={parcelPlaceholder?.kind}
                              data-testid={`field-usable-area-${fieldId}`}
                            />
                            {pixelsPerMeter ? <GraphicalFreeRectangles coverage={parcelReport?.coverage}
                              origin={fieldUsableArea} scale={pixelsPerMeter} kind="parcel" /> : null}
                            <Rect
                              width={currentFieldRect.width}
                              height={currentFieldRect.height}
                              {...(parcelPlaceholder && !fieldWarning
                                ? {
                                    stroke: placeholderStyle.outlineStroke,
                                    strokeWidth: 2,
                                    dash: placeholderStyle.outlineDash.map(length => length / viewport.scale),
                                    strokeScaleEnabled: false,
                                  }
                                : getOutlineProps(fieldWarning, theme.palette.primary.main, 2, viewport.scale, !pixelsPerMeter))}
                              {...(fieldId === DRAFT_AREA_ID ? { dash: [8 / viewport.scale, 4 / viewport.scale] } : {})}
                              data-geometry-issue={fieldWarning}
                              data-placeholder={parcelPlaceholder ? 'true' : undefined}
                              data-placeholder-kind={parcelPlaceholder?.kind}
                              data-testid={`field-rect-${fieldId}`}
                              data-outside-location={fieldsOutsideBoundary.has(fieldId) || undefined}
                              data-graphical-object-key={graphicalObjectKey('field', fieldId)}
                            />
                            {pixelsPerMeter && plantingSurface &&
                              renderCropLayouts({ kind: 'field', id: fieldId }, field, fieldUsableArea, rotation, plantingSurface)}
                            {raiseSelected(bedRects, isRaisedBed).filter(bedVm => bedDrawn(bedVm.id)).map((bedVm) => {
                                const shownMode = locationIsEditable ? 'geometry' : displayMode;
                                const bedKey = graphicalObjectKey('bed', bedVm.id);
                                const bed = bedsById.get(bedVm.id);
                                const { entries, tasks, urgency } = bedMarkerContent(bedVm.id);
                                const taskColors = urgency ? bedTaskColors(theme, urgency) : null;
                                const phase = entries.length === 1 ? entries[0].phase : null;
                                const cropFill = entries.length ? graphicalBedCropFill(theme, phase, entries[0].plan.color) : undefined;
                                const fill = includesTasks(shownMode) ? taskColors?.fill : cropFill;
                                const worldRect = areaObjects.get(bedKey)?.rect;
                                return (
                                  <Group key={bedVm.id} name="graphical-editable" data-testid={`bed-group-${bedVm.id}`}
                                    data-graphical-drag-key={bedKey}
                                    dragDistance={bedVm.id === DRAFT_AREA_ID ? undefined : GRAPHICAL_DRAG_DISTANCE}
                                    x={fieldUsableArea.x + bedVm.x + (moveOffsetFor('bed', bedVm.id)?.dx ?? 0)}
                                    y={fieldUsableArea.y + bedVm.y + (moveOffsetFor('bed', bedVm.id)?.dy ?? 0)}
                                    {...getBedInteractionProps(
                                      bedVm, currentFieldRect, fieldUsableArea, bedRects, locationId, storedUsableArea,
                                      rotation, { ...snapping, thresholdPx: SNAP_THRESHOLD, spacing: bedSpacing },
                                    )}>
                                    <Rect
                                      width={bedVm.width}
                                      height={bedVm.height}
                                      fill={fill ?? theme.palette.info.light}
                                      {...getOutlineProps(bedWarnings.get(bedVm.id), theme.palette.info.main, 1,
                                        viewport.scale, !bedVm.supportsMetricSpacing)}
                                      {...(bedVm.id === DRAFT_AREA_ID ? { dash: [6 / viewport.scale, 4 / viewport.scale] } : {})}
                                      {...(transferPreview?.id === bedVm.id && {
                                        stroke: transferPreview.clear ? theme.palette.success.main : theme.palette.error.main,
                                        strokeWidth: 3 / viewport.scale, 'data-layout-drop-target': true,
                                      })}
                                      data-geometry-issue={bedWarnings.get(bedVm.id)}
                                      data-task-urgency={urgency}
                                      data-capacity={locationIsEditable ? undefined : bedCapacityNotices.get(bedVm.id)?.kind}
                                      data-crop-phase={phase ?? (entries.length > 1 ? 'mixed' : undefined)}
                                      data-testid={`bed-rect-${bedVm.id}`}
                                      data-graphical-object-key={graphicalObjectKey('bed', bedVm.id)}
                                    />
                                    {bed && worldRect && renderCropLayouts({ kind: 'bed', id: bedVm.id }, bed,
                                      { x: 0, y: 0, width: bedVm.width, height: bedVm.height }, bedVm.placementRotation, worldRect)}
                                    {visibility.showBedLabels && <GraphicalBedLabels bed={bedVm} scale={viewport.scale}
                                      mode={shownMode} detailedArea={visibility.showDetailedBedLabels}
                                      crops={entries} tasks={tasks} urgency={urgency} obstacles={bedLabelObstacles(bedVm.id)} />}
                                    {!locationIsEditable && bedCapacityWarnings.has(bedVm.id) && <GraphicalBedCapacityMarker
                                      bedId={bedVm.id} width={bedVm.width} height={bedVm.height} scale={viewport.scale} />}
                                    {bed && renderPlacement({ kind: 'bed', id: bedVm.id }, bed,
                                      { x: 0, y: 0, width: bedVm.width, height: bedVm.height }, bedVm.placementRotation,
                                      worldRect ?? undefined)}
                                  </Group>
                                );
                              })}
                            {pixelsPerMeter && renderPlacement({ kind: 'field', id: fieldId }, field, fieldUsableArea, rotation,
                              areaObjects.get(graphicalObjectKey('field', fieldId))?.rect ?? undefined)}
                          </Group>
                        );
                      })}
                      {boundary && renderPlacement({ kind: 'location', id: locationId }, location, boundary, rotation)}
                      {placingStems && <GraphicalFreePlantPlacement viewport={viewport} size={{ width: stageWidth, height: drawingHeight }}
                        // Single covers the whole canvas, so a click outside the area is answered too (#3304).
                        surface={placingTool === 'add' ? undefined : localPlacement?.surface} point={cursorPoint} pointInvalid={Boolean(toolSegment?.problem || cursorStartBlocked)}
                        preview={placementPreview} targetOutline={targetOutline}
                        tool={placingTool ?? 'add'} canStart={!placingTool || placingTool === 'add' || !plantingTools?.inputProblem(placingTool)}
                        anchor={anchor} onAnchor={setAnchor} holes={placementHoles}
                        onSegment={(start, end) => { if (!activePinches.current.has(locationId)) finishSegment(start, end); }}
                        onPreview={previewPlacement} onPlace={(point, bypass) => {
                          if (!activePinches.current.has(locationId)) addStemAt(point, bypass);
                        }} />}
                      {plantingTools?.frame && (toolSegment || plantingTools.areas.length > 0) && (
                        <GraphicalPlantingToolLayer frame={plantingTools.frame} scale={viewport.scale} segment={toolSegment}
                          label={toolLabel || null} areas={plantingTools.areas} editableArea={editableArea}
                          disabled={individualPlants.editor.saving || Boolean(placingTool)}
                          onAreaChange={(area, rect) => fillToolArea(rect, area)} />
                      )}

                      <GraphicalSelectionLayer targets={selectionTargets} scale={viewport.scale} />
                      {selectionBox?.locationId === locationId && (
                        <Rect {...boxRect(selectionBox)} listening={false} strokeWidth={1} strokeScaleEnabled={false}
                          stroke={theme.palette.primary.main} dash={[6, 4]} fill={alpha(theme.palette.primary.main, 0.08)}
                          data-testid="graphical-selection-box" />
                      )}
                      {resizeRect && (dimensionEdit?.locationId === locationId || (resizeIsDraft && areaDraft?.locationId === locationId)) && (
                        <>
                          <Rect ref={resizeProxyRef} {...resizeRect} listening={false} data-testid="graphical-resize-proxy" />
                          <Text text={areaSizeLabel(
                            resizeIsDraft ? areaDraft!.lengthM! : dimensionEdit!.lengthM!,
                            resizeIsDraft ? areaDraft!.widthM! : dimensionEdit!.widthM!,
                          )} listening={false}
                            x={resizeRect.x} y={resizeRect.y + resizeRect.height + 6 / viewport.scale}
                            fontSize={12 / viewport.scale} fontStyle="bold" fill={theme.palette.primary.dark}
                            data-testid="graphical-resize-size" />
                          <Transformer ref={resizeTransformerRef} name={GRAPHICAL_HANDLE_NAME} rotateEnabled={false} flipEnabled={false}
                            keepRatio={false} enabledAnchors={RESIZE_ANCHORS} ignoreStroke
                            anchorSize={coarsePointer ? 22 : 11} anchorCornerRadius={2}
                            borderStroke={theme.palette.primary.main} anchorStroke={theme.palette.primary.main}
                            anchorFill={theme.palette.background.paper}
                            boundBoxFunc={(oldBox, newBox) => (newBox.width < 4 || newBox.height < 4 ? oldBox : newBox)}
                            onTransformStart={() => {
                              if (resizeIsDraft && areaDraft) {
                                draftResizeStart.current = {
                                  lengthM: areaDraft.lengthM, widthM: areaDraft.widthM, position: areaDraft.position,
                                };
                                return;
                              }
                              if (!dimensionEdit) return;
                              resizeStart.current = { ...dimensionEdit,
                                sceneRevision: layoutMoveRevisions.current.get(locationId) };
                              resizeResult.current = null;
                            }}
                            onTransform={handleResizeTransform}
                            onTransformEnd={() => {
                              if (draftResizeStart.current) {
                                draftResizeStart.current = null;
                                return;
                              }
                              const before = resizeStart.current;
                              const draft = resizeResult.current;
                              resizeStart.current = null;
                              resizeResult.current = null;
                              if (!before || !draft) return;
                              if (draft.lengthM === before.lengthM && draft.widthM === before.widthM) {
                                setDimensionEdit(before);
                                return;
                              }
                              void saveDimensions(draft);
                            }} />
                        </>
                      )}
                      <GraphicalSnapGuides guides={activeGuides} scale={viewport.scale} />
                      <GraphicalSnapGuides guides={cropSnapGuides} scale={viewport.scale} planting />
                      {activePlantGuide && <GraphicalPlantDistanceGuide guide={activePlantGuide} scale={viewport.scale} />}
                      {draftDraw?.locationId === locationId && (() => {
                        const liveRect = draftWorldViewRect();
                        const anchorSize = 8 / viewport.scale;
                        return (
                          <Group listening={false}>
                            {draftDraw.mode === 'tap' && (
                              <Rect x={draftDraw.start.x - anchorSize / 2} y={draftDraw.start.y - anchorSize / 2}
                                width={anchorSize} height={anchorSize} fill={theme.palette.primary.main}
                                stroke={theme.palette.background.paper} strokeWidth={1.5} strokeScaleEnabled={false}
                                data-testid="graphical-draw-anchor" />
                            )}
                            {liveRect && areaDraft?.lengthM && areaDraft?.widthM && (
                              <Text text={areaSizeLabel(areaDraft.lengthM, areaDraft.widthM)} x={liveRect.x}
                                y={liveRect.y + liveRect.height + 4 / viewport.scale} fontSize={12 / viewport.scale}
                                fontStyle="bold" fill={theme.palette.primary.dark} data-testid="graphical-draw-size" />
                            )}
                          </Group>
                        );
                      })()}
                    </Layer>
                    <GraphicalAreaAnnotations labels={annotations} viewport={viewport} />
                  </Stage>
                  <GraphicalNameTargetsBridge
                    targets={areaNameTargets}
                    targetsRef={areaNameTargetsRef}
                    fieldOptions={fieldDragOptions}
                    fieldOptionsRef={fieldDragOptionsRef}
                  />
                  <GraphicalDisplayLegend
                    mode={locationIsEditable ? 'geometry' : displayMode}
                    geometryOnly={locationIsEditable}
                    compact={stageWidth < theme.breakpoints.values.md}
                    hasBoundary={Boolean(boundary)}
                    hasBeds={parcels.some(({ layout }) => layout.bedRects.length > 0)}
                    hasPlaceholderParcels={parcels.some(({ field, rect }) => rect.id !== DRAFT_AREA_ID && getParcelPlaceholderState(field) !== null)}
                    freeSite={Boolean(boundary && locationCoverage.freeRects?.length)}
                    freeParcel={parcels.some(({ rect, layout }) => layout.pixelsPerMeter
                      && geometry.parcelReports.get(rect.id)?.coverage.freeRects?.length)}
                    geometryOutlines={new Set([...parcelWarnings.values(), ...bedWarnings.values()])}
                    hasStems={hasDraftStems || renderedPlantPlans.length > 0}
                    hasCanopies={hasCanopies}
                    hasStemGroups={hasPotentialStemGroups}
                    hasProposals={[...cropLayoutsByParent.values()].some(entries => entries.some(entry => entry.proposed))}
                    hasCropLayouts={[...cropLayoutsByParent.values()].some(entries => entries.length > 0)}
                    timeRange={cropTimeRange}
                    scaleIndicator={<GraphicalScaleIndicator scale={viewport.scale} compact={stageWidth < 600}
                      visible={hasMetricGeometry} besideLegend={scaleBesideLegend} />}
                    canvasHint={!cropDraftActive && !optionalPlanningHint.show && device && !inspectedKey && (device === 'touch' ? showTouchContextMenuHint : showContextMenuHint) && (
                        <GraphicalObjectHint device={device} onClose={device === 'touch' ? closeTouchContextMenuHint : closeContextMenuHint} />
                      )}
                    boundaryWarning={fieldsOutsideBoundary.size > 0 && (
                      <Typography variant="caption" color="warning.dark" data-graphical-annotation-obstacle data-testid="location-boundary-overflow-hint"
                        sx={{ minWidth: 0, px: 1, py: 0.5, borderRadius: 2, overflowWrap: 'anywhere',
                          bgcolor: (theme) => alpha(theme.palette.common.white, 0.78), backdropFilter: 'blur(2px)' }}>
                        {t('fields:graphical.fieldsOutsideLocation')}
                      </Typography>
                    )}
                  />
                  {!wideSidebar && selectionBars}
                  {!wideSidebar && areaDraftPanel}
                  {areaInteractionEnabled && <GraphicalObjectOverlays interaction={inspection} onDismiss={dismissInspection} objects={objectModel}
                    viewport={viewport} stageWidth={stageWidth} stageHeight={drawingHeight}
                    openDetails={details} onOpenCrop={onOpenIndividualCrop} onFocusObject={focusArea} onZoomObject={zoomToArea}
                    editingAreas={editingAreas} hidePreview={Boolean(explicitCropEdit)} selectedEditPlant={graphicEditPlantKey}
                    canEditAreas={canEditAreas}
                    onEnterParcelDimensions={canEditAreas ? enterParcelDimensions : undefined}
                    canEditPlant={canEditPlant} onEditPlant={editPlant}
                    onRecordPlantLoss={canRecordLoss && !cropDraftActive
                      ? (plant, trigger) => openPlanLossDialog(plant.plan, { suggestedAffectedPlants: 1, trigger })
                      : undefined}
                    editPositionAction={object => areaPositionBasis(object.key) ? {
                      id: 'edit-position', group: 'details', label: t('fields:graphical.position.title'),
                      icon: <OpenWithIcon fontSize="small" />, onClick: () => openAreaPosition(object.key),
                    } : undefined}
                    areaActionHandlers={object => ({
                      ...(canStartPhysicalAreaAction ? {
                        editDimensions: () => startDimensionEdit(object.type, object.id, true),
                        correctMeasurements: dimensionArea(object.type, object.id)?.geometry?.status === 'active'
                          ? () => startDimensionEdit(object.type, object.id, true, true) : undefined,
                        ...(object.type === 'location' ? {
                          addChild: () => startAreaDraft('field', object.id),
                        } : object.type === 'field' ? {
                          addChild: () => startAreaDraft('bed', object.id),
                          bulkCreateBeds: () => setBulkCreateFieldId(object.id),
                          duplicate: () => openDuplicateField(object.id),
                        } : {
                          duplicate: () => { void duplicateBedInPlace(object.id); },
                        }),
                      } : {}),
                      ...(canEditIndividualPlants && !editingAreas ? {
                        extraDetails: [
                          // "Plan bed" (#1582): the planning canvas zoomed to this bed.
                          ...(object.type === 'bed' && !cropDraftActive && object.rect ? [{
                            id: 'plan-bed', group: 'details' as const, label: t('fields:graphical.planBed'),
                            icon: <SpaceDashboardOutlinedIcon fontSize="small" />,
                            onClick: () => {
                              setBedPlanningScope(cropLayoutScope);
                              zoomToArea(object.rect!);
                            },
                          }] : []),
                          ...cropLayoutAreaActions(object.key),
                        ],
                      } : {}),
                    })}
                    areaMultiSelect={selectAreas ? {
                      active: currentAreaSelection.mode, selected: selectedAreaKeys,
                      toggle: key => {
                        if (canEditPhysicalAreas) selectGraphicEditTarget(key, true, false);
                        else { clearPlantSelection(); toggleAreaSelection(key); }
                      },
                      start: key => {
                        clearPlantSelection();
                        if (!canEditPhysicalAreas) {
                          setAreaSelection({ scope: selectionScope, keys: [key], mode: true });
                          return;
                        }
                        const area = moveTargets.get(key);
                        if (!area || !leaveDimensions() || movePending.current) return;
                        clearAreaSelection();
                        setDimensionEdit(null);
                        moveSelection.select(area.target, [area.item], false);
                      },
                    } : undefined}
                    onRemoveArea={canStartPhysicalAreaAction ? object => removeAreaFromMenu(object.key) : undefined}
                    onSelectEditArea={key => selectGraphicEditTarget(key, false, false)}
                    selectedEditAreas={canEditPhysicalAreas ? selectedPhysicalAreaKeys : undefined}
                    onRemovePlant={individualPlants.canEdit ? requestPlantRemoval : undefined}
                    plantMultiSelect={activeDraft ? {
                      active: selectedDraftStems.length > 0, selected: new Set(selectedDraftStems.map(individualPlantObjectKey)),
                      toggle: key => {
                        const plant = plantObjects.get(key);
                        if (plant && plant.id === activeDraft.planId) selectDraftStem({ key: plant.stemId, planId: plant.id }, activeDraft.parent, true);
                      },
                      start: key => {
                        const plant = plantObjects.get(key);
                        if (!plant || plant.id !== activeDraft.planId) return;
                        setDraftStemSelection({ requestId: activeDraft.requestId, keys: [plant.stemId] });
                        individualPlants.select(plant.id, activeDraft.parent, plant.stemId);
                      },
                    } : browseIndividualPlants || editGraphicStems ? {
                      active: currentPlantSelection.mode, selected: selectedPlantKeys,
                      toggle: key => {
                        keepClickedLayout();
                        togglePlantSelection(key, objects.selection);
                      },
                      start: key => {
                        if (dimensionEdit && !leaveDimensions()) return;
                        setDimensionEdit(null);
                        setGraphicEditPlant(null);
                        selectionModel.clear();
                        clearAreaSelection();
                        setPlantSelection({ scope: selectionScope, keys: [key], mode: true });
                      },
                    } : undefined} bedTasks={previewTasks} plantTasks={bedTasks} cropPreview={cropPreview}
                    plantingLabels={selectedBedPlantings}
                    cropLayout={selectedCropLayout} cropLayoutMenu={cropLayoutMenu} cropLayoutEditor={directCropLayoutEditor}
                    stickyCropLayoutInspector={stickyCropLayoutSummary}
                    onOpenCropLayoutPlan={onOpenIndividualPlan}
                    onRecordCropLayoutLoss={canRecordLoss && !cropDraftActive && selectedCropLayout
                      && hasPersistedPlanId(selectedCropLayout.plan)
                      ? trigger => openPlanLossDialog(selectedCropLayout.plan, { trigger })
                      : undefined}
                    cropLayoutDrawMore={selectedCropLayout && !cropDraftActive
                      ? drawMoreOf(selectedCropLayout) ?? undefined : undefined}
                    onDrawMoreCropLayout={selectedCropLayout ? () => resumeCropLayoutDrawing(selectedCropLayout) : undefined}
                    onEditCropLayout={selectedCropLayout && canEditPlacedCropLayout(selectedCropLayout)
                      && !editsCropLayoutDirectly(selectedCropLayout) ? () => {
                        dismissInspection();
                        openCropLayout(selectedCropLayout, locationId, { focusInputs: true });
                      } : undefined}
                    onStartCropPlan={individualSeason && individualPlants.canEdit && !cropDraftActive
                      ? object => startCropPlan({ kind: object.type, id: object.id }) : undefined}
                    cropReference={showCrops ? cropReference : undefined}
                    bedCapacityWarnings={bedCapacityWarnings}
                    taskLayer={showTasks && activeSeasonId !== undefined
                      ? { summaries: taskSummaries, plantSummaries: plantTaskSummaries } : undefined}
                    seasonId={activeSeasonId} canComplete={canCompleteTasks} showLocationLabel={showFallbackLocationLabel}
                    inspectorTarget={inspectorTarget} />}
                  </Box>
                  {!wideSidebar && !compactEditorOpen && (
                    <GraphicalSidebar variant="sheet" sheetRef={sidebarSheetRef} expanded={sheetExpanded}
                      onExpandedChange={setSheetExpanded} actions={sidebarActions}
                      hasContent={hasInspector || showSelectionBars}>
                      {inspectorNode}
                    </GraphicalSidebar>
                  )}
                </Box>
                {showWideSidebar && (
                  <GraphicalSidebar variant="side" expanded={sidebarOpen} onExpandedChange={toggleSidebar}
                    onHeaderTarget={setSidebarHeaderTarget}
                    actions={sidebarActions} hasContent={sidebarHasContent}
                    plantingEditor={Boolean(individualPanel || cropLayoutEditor)}
                    stickyInspector={Boolean(directCropLayoutEditor) && stickyCropLayoutSummary && !sidebarEditor && !showSelectionBars}>
                    {sidebarEditor}
                    {showSelectionBars && selectionBars}
                    {inspectorNode}
                  </GraphicalSidebar>
                )}
                {canEditPhysicalAreas && bulkCreateField?.location === locationId && (
                  // Mounted per opening so its defaults follow the parcel's beds at that moment.
                  <BulkBedCreateDialog key={bulkCreateField.id} open field={bulkCreateField}
                    container={getGraphicalPortalContainer}
                    fieldBeds={beds.filter(bed => bed.field === bulkCreateField.id)} layoutBeds={beds}
                    location={location} rotation={rotationByLocation[locationId] ?? DEFAULT_GRAPHICAL_ROTATION}
                    bedDefaults={bedDefaults} onClose={() => setBulkCreateFieldId(null)}
                    onCreate={async payload => {
                      await bulkCreateBeds(payload);
                      setBulkCreateFieldId(null);
                      // The new beds carry their placements; reload the layouts in place.
                      setLayoutAttempt(attempt => attempt + 1);
                    }} />
                )}
                {canEditPhysicalAreas && duplicateFieldDialog}
                {canEditPhysicalAreas && areaRemoval && (
                  <AreaRemovalDialog key={areaRemoval.kind} request={areaRemoval} container={getGraphicalPortalContainer}
                    onChecked={mixedAreaRemoval ? confirmMixedArea : undefined}
                    groupNames={mixedAreaRemoval?.requests.flatMap(request => request.targets.map(target => target.name)).join(', ')}
                    canUndoRemoval={canRevertHistory} onDone={receipt => {
                    setAreaRemoval(null);
                    setMixedAreaRemoval(null);
                    if (receipt) finishAreaRemovals([receipt], receipt.batch_id);
                  }} />
                )}
                {canEditPhysicalAreas && areaPositionDraft?.scope === selectionScope && (
                  <GraphicalAreaPositionDialog key={areaPositionDraft.session.revision}
                    name={areaPositionDraft.name} kind={areaPositionDraft.session.selection.kind}
                    position={areaPositionDraft.position} saving={moveSaving} error={localMoveError?.message}
                    onClose={closeAreaPosition}
                    onInputChange={() => { if (!localMoveError?.refresh) setMoveError(null); }}
                    onApply={position => { void saveAreaPosition(areaPositionDraft, position); }}
                    onReload={localMoveError?.refresh === 'areas' && areaPositionBasis(areaPositionDraft.key)
                      ? () => openAreaPosition(areaPositionDraft.key) : undefined} />
                )}
                {failedCropLayoutRemoval && <CropLayoutRemovalDialog plan={failedCropLayoutRemoval.plan}
                  failure={failedCropLayoutRemoval.failure}
                  scene={failedCropLayoutRemoval.plan.bed == null ? layoutScene : undefined}
                  container={getGraphicalPortalContainer()}
                  onCancel={() => setFailedCropLayoutRemoval(null)} onRemoved={completeCropLayoutRemoval} />}
                {convertingCropLayout && <CropLayoutConversionDialog plan={convertingCropLayout}
                  scene={convertingCropLayout.bed == null ? layoutScene : undefined}
                  container={getGraphicalPortalContainer()} onClose={() => setConvertingCropLayout(null)}
                  onConverted={(plan, batchId) => {
                    setConvertingCropLayout(null);
                    locationPlans.updateRows(rows => rows.map(row => row.id === plan.id ? plan : row));
                    individualPlants.applyConfirmedGroupPlans([plan], []);
                    refreshPlantPlans();
                    objects.close();
                    finishCheckedPlantMove(batchId, selectionScope);
                  }} />}
                {deletingCropLayoutPlan && <ConfirmationDialog open container={getGraphicalPortalContainer()}
                  title={t('fields:graphical.cropLayout.deletePlan')}
                  message={<>{t('plantingPlans:confirmDelete')}<br />{planChoice(deletingCropLayoutPlan)}</>}
                  cancelLabel={t('common:actions.cancel')} confirmLabel={t('fields:graphical.cropLayout.deletePlan')}
                  confirmButtonProps={{ color: 'error', variant: 'contained' }}
                  onCancel={() => setDeletingCropLayoutPlan(null)}
                  onConfirm={() => { void deleteCropLayoutPlan(deletingCropLayoutPlan); }} />}
                {individualPlants.blockedMove && <IndividualMoveDialog assessment={individualPlants.blockedMove}
                  onClose={individualPlants.closeBlockedMove} />}
                {removingPlants.length > 0 && (
                  <IndividualPlantRemovalDialog plants={removingPlants}
                    layoutNames={unplacingLayouts.map(layout => formatCropDisplayName(layout))}
                    onCancel={cancelPlanningRemoval} onConfirm={mode => { void confirmPlanningRemoval(mode); }} />
                )}
                {recordingLoss && (
                  <CropLossDialog
                    planId={recordingLoss.planId}
                    initialDate={recordingLoss.initialDate}
                    planContext={recordingLoss.planContext}
                    suggestedAffectedPlants={recordingLoss.suggestedAffectedPlants}
                    container={getGraphicalPortalContainer()}
                    onClose={() => closePlanLossDialog(recordingLoss.returnFocusTarget)}
                    onSaved={() => {
                      closePlanLossDialog(recordingLoss.returnFocusTarget);
                      individualPlants.refresh();
                      locationPlans.refresh();
                      selectedPlans.refresh();
                      bedTasks.refresh();
                      selectedBedTasks.refresh();
                      showGlobalSnackbar({ severity: 'success', message: t('plantingPlans:messages.lossRecorded') });
                    }}
                  />
                )}
                {!wideSidebar && individualPanel}
                </Box>
            </Box>
          );
        },
      )}

    </Box>
  );
}
