import LocationOnOutlinedIcon from '@mui/icons-material/LocationOnOutlined';
import { useBeforeUnloadProtection } from '../hooks/useBeforeUnloadProtection';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, MenuItem, Stack, TextField, useMediaQuery } from '@mui/material';
import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Navigate, useBlocker, useLocation, useNavigate, useNavigationType, useOutletContext } from 'react-router';
import { GraphicalSettingsControl } from './GraphicalSettingsControl';
import { GraphicalModeSelector } from './GraphicalModeSelector';
import { GraphicalSaveStatus } from './GraphicalSaveStatus';
import type { GraphicSaveStatus } from './graphicalSaveStatus';
import { GraphicalCropDateControl } from './GraphicalDisplayControls';
import {
  GRAPHICAL_DISPLAY_MODES, getCropReference, readCropDateSelection, usesCropTime, type CropDateSelection, type GraphicalDisplayMode,
} from './graphicalCultivation';
import { clearSeasonSwitchState, peekSeasonSwitchState, registerSeasonSwitchState } from '../seasons/seasonSwitchState';
import { AddBedIcon } from '../components/hierarchy/AddBedIcon';
import { HierarchyAddIcon } from '../components/hierarchy/HierarchyAddIcon';
import { useCommandContextTag, useRegisterCommands, useRegisterCreateActions } from '../commands/useCommandContext';
import type { CommandSpec } from '../commands/types';
import { useTranslation } from '../i18n';
import PageContainer from '../components/layout/PageContainer';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { locationAPI } from '../api/api';
import type { GrowingAreaImportApplyResponse, LocationPathSpacing } from '../api/types';
import { useParcelRotationGroups } from '../components/hierarchy/rotation/useParcelRotationGroups';
import { GRAPHIC_PLANNING_PATH, GROWING_AREAS_PATH, graphicAreaEditPath, getEntityDetailPath, getGrowingAreaListPath, type HierarchyEntityType } from '../components/hierarchy/details/hierarchyDetailRoutes';
import {
  beginGrowingAreaDetail, getGrowingAreaWorkspacePosition, type GrowingAreaListPosition,
} from '../components/hierarchy/details/growingAreaWorkspaceNavigation';
import { ParcelRotationContext } from '../components/hierarchy/rotation/parcelRotationContext';
import { getLocationPathSpacing } from '../components/hierarchy/utils/locationPathSpacing';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import { useTopbarContextActions } from '../hooks/useTopbarContextActions';
import { useTopbarTitleActions } from '../hooks/useTopbarTitleActions';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import EmptyStateCard, { type EmptyStateAction } from '../components/project/EmptyStateCard';
import { getProjectSetupAction } from './requirementFlow';
import type { RootLayoutOutletContext, TopbarContextAction } from '../navigation/topbarTypes';
import { useTheme, type SxProps, type Theme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import FileUploadOutlinedIcon from '@mui/icons-material/FileUploadOutlined';
import {
  forgetRemovedLocation,
  graphicalCameraStorageKey,
  graphicalLocationStorageKey,
  graphicalRotationStorageKey,
} from '../components/hierarchy/removedLocationState';
import { readStoredViewState, writeStoredViewState } from '../utils/viewStateStorage';
import { useHierarchyData } from '../components/hierarchy/hooks/useHierarchyData';
import { useIsMobileHierarchyLayout } from '../components/hierarchy/hooks/useIsMobileHierarchyLayout';
import { hasPersistedEntityId } from '../components/hierarchy/utils/hierarchyUtils';
import { keywordList } from '../commands/keywordList';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import LoadRetryButton from '../components/LoadRetryButton';
import type { DimensionDraftStatus, GraphicalCameraState } from './graphicalFieldsGeometry';
import { TruncatedTextWithTooltip } from '../components/TruncatedTextWithTooltip';
import type { IndividualCreationTarget } from '../planting-plans/individualPlantActions';
import { plantingPlanDetailPath } from '../planting-plans/plantingPlanDetailRoutes';
import { useGrowingAreaPlans } from '../components/hierarchy/hooks/useGrowingAreaPlans';
import { indexPlantingPlanHierarchy } from '../components/hierarchy/utils/plantingPlanHierarchyRows';
import { consumeIndividualCreation, getIndividualCreation, requestIndividualCreation } from '../planting-plans/individualPlantRoutes';
import { focusFirstInvalidField } from '../utils/formValidation';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

const FieldsBedsHierarchy = lazy(() => import('./FieldsBedsHierarchy'));
const FieldsBedsHierarchyMobile = lazy(() => import('./FieldsBedsHierarchyMobile'));
const GraphicalFields = lazy(() => import('./GraphicalFields'));
const GrowingAreaImportDialog = lazy(() => import('../components/hierarchy/GrowingAreaImportDialog').then((module) => ({
  default: module.GrowingAreaImportDialog,
})));

const CROP_TIME_SWITCH_KEY = 'growingAreasCropTime';
const ADD_PARCEL_ACTION = 'add-parcel';
const GRAPHIC_PHONE_TOOLBAR_QUERY = '@container growing-areas-toolbar (width < 25rem)';
const GRAPHIC_PHONE_DATE_LABEL_QUERY = '@container growing-areas-toolbar (min-width: 22rem) and (max-width: 24.999rem)';

function savedDisplayMode(key: string): GraphicalDisplayMode {
  try {
    const value = localStorage.getItem(key);
    if (value === 'areas') {
      try { localStorage.setItem(key, 'crops'); } catch { /* The preference can be read-only. */ }
      return 'crops';
    }
    return GRAPHICAL_DISPLAY_MODES.find(mode => mode === value) ?? 'cropsAndTasks';
  } catch {
    return 'cropsAndTasks';
  }
}

const CONTENT_ALIGNED_EMPTY_STATE_SX: SxProps<Theme> = {
  maxWidth: 560,
  my: { xs: 3, md: 5 },
  p: { xs: 2.5, sm: 3 },
  textAlign: 'center',
  '& > .MuiBox-root:first-of-type': {
    justifyContent: 'center',
  },
  '& > .MuiBox-root:last-of-type': {
    justifyContent: 'center',
  },
};

// Above the canvas the card spans the workspace like its toolbar and keeps the canvas close (#2358).
// On short screens (phone landscape) title and actions share one row so the canvas keeps its room.
const GRAPHIC_EMPTY_STATE_SX: SxProps<Theme> = {
  mb: 1,
  maxWidth: 'none',
  '@media (max-height: 500px)': {
    display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 1, py: 1,
    '& > .MuiBox-root:first-of-type': { mb: 0 },
    '& > .MuiTypography-body2': { display: 'none' },
    '& > .MuiBox-root:last-of-type': { flexDirection: 'row' },
  },
};

type ViewMode = 'table' | 'graphical';

export default function FieldsBedsPage() {
  const { activeProjectId } = useProjectRequirement();
  const location = useLocation();
  const graphic = location.pathname.replace(/\/$/, '') === GRAPHIC_PLANNING_PATH;
  const query = new URLSearchParams(location.search);
  const listIntent = query.has('highlight') || query.has('action') || query.has('create');
  const navigationType = useNavigationType();
  const [legacyPreferenceKey] = useState(() => {
    if (navigationType !== 'POP' || location.pathname.replace(/\/$/, '') !== GROWING_AREAS_PATH || listIntent) return null;
    try { return localStorage.getItem('fieldsBedsViewMode') === 'graphical' ? location.key : null; }
    catch { return null; }
  });
  useEffect(() => {
    try { localStorage.removeItem('fieldsBedsViewMode'); } catch { /* Storage may be disabled. */ }
  }, []);
  const savedView = graphic ? undefined : getGrowingAreaWorkspacePosition(activeProjectId, location.key)?.view;
  if (!graphic && !listIntent && (query.has('individualPlan') || query.has('cropLayoutPlan')
    || savedView === 'graphic' || (!savedView && legacyPreferenceKey === location.key))) {
    return <Navigate replace to={{ pathname: GRAPHIC_PLANNING_PATH, search: location.search, hash: location.hash }}
      state={{ ...location.state, legacyGraphicOrigin: { projectId: activeProjectId, key: location.key } }} />;
  }
  return <FieldsBedsWorkspace key={`${activeProjectId}:${graphic ? location.key : 'list'}`}
    projectId={activeProjectId} effectiveViewMode={graphic ? 'graphical' : 'table'} />;
}

function DiscardGraphicDraft({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation('hierarchy');
  return <ConfirmationDialog open={open} container={getGraphicalPortalContainer}
    title={t('mobile.sheet.discardTitle')} message={t('mobile.sheet.discardMessage')}
    cancelLabel={t('mobile.sheet.discardKeep')} confirmLabel={t('mobile.sheet.discardConfirm')}
    cancelButtonProps={{ variant: 'contained' }} confirmButtonProps={{ color: 'error' }}
    disableBackdropClose onCancel={onCancel} onConfirm={onConfirm} />;
}

function GraphicNavigationGuard({ status }: { status: DimensionDraftStatus }) {
  const { t } = useTranslation('hierarchy');
  useBeforeUnloadProtection(status !== 'clean', t('mobile.sheet.discardMessage'));
  const blocker = useBlocker(status !== 'clean');
  useEffect(() => {
    if (blocker.state === 'blocked' && status === 'saving') blocker.reset();
  }, [blocker, status]);
  return blocker.state === 'blocked' && status !== 'saving'
    ? <DiscardGraphicDraft open onCancel={blocker.reset} onConfirm={blocker.proceed} /> : null;
}

function FieldsBedsWorkspace({ projectId, effectiveViewMode }: { projectId: number | null; effectiveViewMode: ViewMode }) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common']);
  const navigate = useNavigate();
  const location = useLocation();
  const [restoredWorkspace] = useState(() => {
    const current = getGrowingAreaWorkspacePosition(projectId, location.key);
    const origin = location.state?.legacyGraphicOrigin;
    if (current || effectiveViewMode !== 'graphical' || origin?.projectId !== projectId || typeof origin?.key !== 'string') {
      return current;
    }
    const previous = getGrowingAreaWorkspacePosition(projectId, origin.key);
    return previous?.view === 'graphic' ? previous : null;
  });
  const previousGraphic = restoredWorkspace?.view === 'graphic' ? restoredWorkspace : null;
  const query = new URLSearchParams(location.search);
  const requestedIndividualPlan = Number(query.get('individualPlan')) || undefined;
  const requestedCropLayoutPlan = Number(query.get('cropLayoutPlan')) || undefined;
  const requestedPlanLocation = requestedIndividualPlan || requestedCropLayoutPlan ? Number(query.get('locationId')) || null : null;
  const editRequestedIndividualPlan = query.get('editIndividualPlan') === 'true';
  const showGraphicalView = useCallback(() => { void navigate(GRAPHIC_PLANNING_PATH); }, [navigate]);
  const listPositionRef = useRef<(() => GrowingAreaListPosition) | null>(null);
  const [globalActionError, setGlobalActionError] = useState<string>('');
  const [globalActionSuccess, setGlobalActionSuccess] = useState<string>('');
  const [createFieldRequest, setCreateFieldRequest] = useState(0);
  const [addLocationDialogOpen, setAddLocationDialogOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [newLocationName, setNewLocationName] = useState('');
  const [newLocationNameError, setNewLocationNameError] = useState(false);
  const [creatingLocation, setCreatingLocation] = useState(false);
  const [invalidLocationFocusSeq, setInvalidLocationFocusSeq] = useState(0);
  const creatingLocationRef = useRef(false);
  const newLocationNameFieldRef = useRef<HTMLDivElement | null>(null);
  const newLocationNameInputRef = useRef<HTMLInputElement | null>(null);
  const isTouchDevice = useMediaQuery('(pointer: coarse)');
  // Below `sm`, or in short-viewport phone landscape, the hierarchy grid is
  // replaced by a touch-friendly indented list + bottom sheet (see
  // docs/datagrid-architecture.md, "Mobile layout (< sm)"); the DataGrid in
  // FieldsBedsHierarchy is never mounted there.
  const isMobileHierarchyLayout = useIsMobileHierarchyLayout();
  const { shouldShowProjectRequiredState, missingProjectReason, userId, activeProjectMembership } = useProjectRequirement();
  const defaultBedLength = activeProjectMembership?.project_default_bed_length_m;
  const defaultBedWidth = activeProjectMembership?.project_default_bed_width_m;
  const bedDefaults = useMemo(() => ({
    length_m: defaultBedLength,
    width_m: defaultBedWidth,
  }), [defaultBedLength, defaultBedWidth]);
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  // An initial unscoped hierarchy would be replaced as soon as the season resolves, dismissing open controls.
  const waitingForSeason = outletContext?.activeSeasonLoaded === false && !outletContext.activeSeason;
  const hierarchyData = useHierarchyData(!shouldShowProjectRequiredState && !waitingForSeason);
  const {
    hasLoaded: hasAreaDataLoaded,
    error: areaDataError,
    locations,
    setLocations,
    fields,
    beds,
  } = hierarchyData;
  const isAreaDataLoading = waitingForSeason || hierarchyData.loading;
  const theme = useTheme();
  const compactGraphicToolbar = useMediaQuery(theme.breakpoints.down('lg'));
  const activeSeason = outletContext?.activeSeason ?? undefined;
  const growingAreaPlans = useGrowingAreaPlans(effectiveViewMode === 'table' ? projectId : null, activeSeason?.id);
  const plantingPlanHierarchy = useMemo(() => indexPlantingPlanHierarchy(growingAreaPlans.plans, locations, fields, beds),
    [growingAreaPlans.plans, locations, fields, beds]);
  const preferenceKey = `growingAreas.graphic.displayMode:user:${userId ?? 'guest'}`;
  const [displayPreference, setDisplayPreference] = useState(() => ({
    key: preferenceKey, mode: savedDisplayMode(preferenceKey),
  }));
  const displayMode = displayPreference.key === preferenceKey ? displayPreference.mode : savedDisplayMode(preferenceKey);
  const setDisplayMode = useCallback((mode: GraphicalDisplayMode) => {
    setDisplayPreference({ key: preferenceKey, mode });
    try { localStorage.setItem(preferenceKey, mode); } catch { /* Storage may be disabled. */ }
  }, [preferenceKey]);
  const [cropDate, setCropDate] = useState<CropDateSelection | null>(() => {
    if (projectId === null) return null;
    const seasonSwitch = readCropDateSelection(peekSeasonSwitchState(projectId, CROP_TIME_SWITCH_KEY));
    return seasonSwitch ?? (restoredWorkspace?.view === 'graphic' ? readCropDateSelection(restoredWorkspace.cropDate) : null);
  });
  const cropDateSnapshot = useRef(cropDate);
  const [temporaryPlantingDetails, setTemporaryPlantingDetails] = useState(false);
  const [planningCropDate, setPlanningCropDate] = useState<CropDateSelection | null>(null);
  const onTemporaryPlantingDetailsChange = useCallback((active: boolean) => {
    if (active) setPlanningCropDate(cropDateSnapshot.current);
    setTemporaryPlantingDetails(active);
  }, []);
  const planningDetails = temporaryPlantingDetails && effectiveViewMode === 'graphical';
  const displayCropDate = planningDetails ? planningCropDate : cropDate;
  const setDisplayCropDate = planningDetails ? setPlanningCropDate : setCropDate;
  useEffect(() => {
    if (projectId !== null) clearSeasonSwitchState(projectId, CROP_TIME_SWITCH_KEY);
  }, [projectId]);
  useEffect(() => { cropDateSnapshot.current = cropDate; }, [cropDate]);
  useEffect(() => registerSeasonSwitchState(CROP_TIME_SWITCH_KEY, () => cropDateSnapshot.current), []);
  const cropReference = useMemo(() => activeSeason ? getCropReference(displayCropDate, activeSeason) : undefined,
    [activeSeason, displayCropDate]);
  const projection = useMemo(() => ({ seasonId: activeSeason?.id, planningDetails, reference: cropReference }),
    [activeSeason?.id, cropReference, planningDetails]);
  const deferredProjection = useDeferredValue(projection);
  const projectedCropReference = deferredProjection.seasonId === projection.seasonId
    && deferredProjection.planningDetails === projection.planningDetails ? deferredProjection.reference : cropReference;
  const [graphicFullscreen, setGraphicFullscreen] = useState(false);
  const cropDateControl = useMemo(() => activeSeason && cropReference && (planningDetails || usesCropTime(displayMode))
    ? { season: activeSeason, reference: cropReference, onDate: setDisplayCropDate }
    : null, [activeSeason, cropReference, displayMode, planningDetails, setDisplayCropDate]);
  const reloadActiveSeason = outletContext?.reloadActiveSeason;
  const rotation = useParcelRotationGroups({
    enabled: projectId != null, fields, beds, onChanged: () => { void reloadActiveSeason?.(); },
  });
  const {
    memberships: rotationMemberships, status: rotationStatus, open: openRotationGroups, dialog: rotationDialog,
  } = rotation;
  const rotationControls = useMemo(() => ({
    memberships: rotationMemberships,
    status: rotationStatus,
    manage: activeProjectMembership ? () => openRotationGroups() : undefined,
  }), [activeProjectMembership, openRotationGroups, rotationMemberships, rotationStatus]);
  const setTopbarContextActions = outletContext?.setTopbarContextActions;
  const setTopbarTitleActions = outletContext?.setTopbarTitleActions;
  const creationKey = location.state?.individualCreationKey;
  const creationTarget = getIndividualCreation(creationKey, projectId, activeSeason?.id);
  const validProjectId = typeof projectId === 'number' && projectId > 0 ? projectId : null;
  const storedLocationKey = validProjectId ? graphicalLocationStorageKey(validProjectId) : null;
  const storedRotationKey = validProjectId ? graphicalRotationStorageKey(validProjectId) : null;
  const [locationSelection, setLocationSelection] = useState(() => {
    let id: number | null = previousGraphic?.locationId ?? (Number(query.get('locationId'))
      || creationTarget?.locationId || null);
    if (id === null) {
      const stored = readStoredViewState(storedLocationKey, value => {
        const parsed = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
      });
      id = stored ?? null;
    }
    return { locations, id };
  });
  const cameraKey = graphicalCameraStorageKey(projectId);
  const [cameraState, setCameraState] = useState<GraphicalCameraState>(() => {
    const rotations = readStoredViewState(storedRotationKey, value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const valid: GraphicalCameraState['rotations'] = {};
      for (const [key, angle] of Object.entries(value)) {
        const locationId = Number(key);
        if (Number.isFinite(locationId) && locationId > 0 && (angle === 0 || angle === 90 || angle === 180 || angle === 270)) {
          valid[locationId] = angle;
        }
      }
      return valid;
    }) ?? {};
    let viewports: GraphicalCameraState['viewports'] = {};
    try {
      const stored = JSON.parse(sessionStorage.getItem(cameraKey) ?? 'null') as
        (GraphicalCameraState & { width?: number; height?: number }) | null;
      if (stored?.viewports) {
        const sameSize = stored.width === window.innerWidth && stored.height === window.innerHeight;
        viewports = sameSize ? stored.viewports : {};
      }
    } catch { /* Storage may be disabled. */ }
    return { viewports, rotations };
  });
  const lastCamera = useRef({ ...cameraState, width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    // Camera offsets use pixels. On another viewport keep the orientation
    // and let the canvas fit the site to its new bounds.
    lastCamera.current = { ...cameraState, width: window.innerWidth, height: window.innerHeight };
  }, [cameraState]);
  const rememberCamera = useCallback(() => {
    const { viewports, rotations, width, height } = lastCamera.current;
    writeStoredViewState(storedRotationKey, rotations);
    try { sessionStorage.setItem(cameraKey, JSON.stringify({ viewports, width, height })); } catch { /* Storage may be disabled. */ }
  }, [cameraKey, storedRotationKey]);
  // The table reads the site's orientation on mount, before Graphic's unmount
  // cleanup runs. Persist turns immediately, without writing on every pan.
  useEffect(() => {
    if (effectiveViewMode === 'graphical') rememberCamera();
  }, [cameraState.rotations, effectiveViewMode, rememberCamera]);
  useEffect(() => {
    if (effectiveViewMode !== 'graphical') return;
    window.addEventListener('pagehide', rememberCamera);
    return () => {
      window.removeEventListener('pagehide', rememberCamera);
      rememberCamera();
    };
  }, [effectiveViewMode, rememberCamera]);
  const openGraphicalDetails = (type: HierarchyEntityType, id: number): void => {
    const state = beginGrowingAreaDetail(projectId, location.key, {
      view: 'graphic', cropDate, locationId: selectedLocation?.id,
      editTarget: graphicEditing ? `${type}:${id}` : undefined,
    });
    void navigate(getEntityDetailPath(type, id), { state });
  };
  const openListDetails = useCallback((path: string, position: GrowingAreaListPosition) => {
    const state = beginGrowingAreaDetail(projectId, location.key, { view: 'list', position });
    void navigate(path, { state });
  }, [location.key, navigate, projectId]);
  const restoredListPosition = restoredWorkspace?.view === 'list' ? restoredWorkspace.position : undefined;
  const [isEditingGraphic, setIsEditingGraphic] = useState(previousGraphic ? Boolean(previousGraphic.editTarget) : query.get('mode') === 'areas');
  const [parcelDraftRequest, setParcelDraftRequest] = useState(0);
  const [removedGraphicLocation, setRemovedGraphicLocation] = useState<{ id: number; season: number | undefined } | null>(null);
  const [cropDraftActive, setCropDraftActive] = useState(false);
  const cropDraftActiveRef = useRef(cropDraftActive);
  const [discardedDrafts, setDiscardedDrafts] = useState(0);
  const [dimensionDraftStatus, setDimensionDraftStatus] = useState<DimensionDraftStatus>('clean');
  const queuedSavingNavigationRef = useRef<(() => void) | null>(null);
  const [historyToolbarTarget, setHistoryToolbarTarget] = useState<HTMLDivElement | null>(null);
  const [saveStatus, setSaveStatus] = useState<GraphicSaveStatus | null>(null);
  const [pendingMeasurementNavigation, setPendingMeasurementNavigation] = useState<(() => void) | null>(null);
  useEffect(() => { cropDraftActiveRef.current = cropDraftActive; }, [cropDraftActive]);
  useEffect(() => () => { queuedSavingNavigationRef.current = null; }, []);
  const handleDimensionDraftChange = useCallback((status: DimensionDraftStatus) => {
    setDimensionDraftStatus(status);
    if (status === 'saving' || !queuedSavingNavigationRef.current) return;
    const nextAction = queuedSavingNavigationRef.current;
    queuedSavingNavigationRef.current = null;
    if (status === 'dirty') setPendingMeasurementNavigation(() => nextAction);
    else nextAction();
  }, [setPendingMeasurementNavigation]);
  const graphicalLocations = useMemo(() => locations.filter(item => typeof item.id === 'number' && item.id > 0), [locations]);
  // A plan link names no project (#3441). Judged once, when the areas have loaded, so that
  // removing the linked location later in this visit does not raise the notice.
  const [linkedPlanNotice, setLinkedPlanNotice] = useState<boolean>();
  if (linkedPlanNotice === undefined && requestedPlanLocation && hierarchyData.hasCurrentSeasonData && !isAreaDataLoading) {
    setLinkedPlanNotice(!graphicalLocations.some(item => item.id === requestedPlanLocation));
  }
  const selectedLocation = graphicalLocations.find(item => item.id === locationSelection.id) ?? graphicalLocations[0];
  // Retain the actual selected ID when new/renamed/removed locations change order.
  if (hierarchyData.hasCurrentSeasonData && locationSelection.locations !== locations) {
    // A checked removal can temporarily hide the edited site. Keep its selection and history
    // while showing a fallback site, so Undo can return to it and Redo can remove it again.
    const keepGraphicLocation = removedGraphicLocation && removedGraphicLocation.id === locationSelection.id
      && removedGraphicLocation.season === activeSeason?.id && selectedLocation;
    const id = keepGraphicLocation ? locationSelection.id : selectedLocation?.id ?? null;
    setLocationSelection({ locations, id });
    if (locationSelection.id != null && id !== locationSelection.id) setIsEditingGraphic(false);
  }
  const keepRemovedGraphicLocation = (id: number) => {
    setRemovedGraphicLocation(current => current && current.season === activeSeason?.id && current.id === locationSelection.id
      ? current : { id, season: activeSeason?.id });
  };
  const selectLocation = useCallback((id: number) => {
    setRemovedGraphicLocation(null);
    setLocationSelection(current => ({ ...current, id }));
    setCameraState(current => {
      const viewports = { ...current.viewports };
      delete viewports[id];
      return { ...current, viewports };
    });
  }, []);
  useEffect(() => {
    if (effectiveViewMode !== 'graphical' || !selectedLocation?.id || !hierarchyData.hasCurrentSeasonData) return;
    writeStoredViewState(storedLocationKey, selectedLocation.id);
  }, [effectiveViewMode, hierarchyData.hasCurrentSeasonData, selectedLocation?.id, storedLocationKey]);
  const switchToTable = useCallback(() => { void navigate(GROWING_AREAS_PATH); }, [navigate]);
  const leaveMeasurementDraft = useCallback((action: () => void) => {
    if (dimensionDraftStatus === 'saving') {
      queuedSavingNavigationRef.current = action;
      return;
    }
    if (dimensionDraftStatus === 'dirty') setPendingMeasurementNavigation(() => action);
    else action();
  }, [dimensionDraftStatus, setPendingMeasurementNavigation]);
  const showTableView = switchToTable;
  const [individualCreationTarget, setIndividualCreationTarget] = useState<IndividualCreationTarget | null>(creationTarget);
  const openIndividualCreation = useCallback((target: IndividualCreationTarget) => {
    if (!activeSeason) return;
    const key = requestIndividualCreation(projectId, activeSeason.id, target);
    void navigate(GRAPHIC_PLANNING_PATH, { state: { individualCreationKey: key } });
  }, [activeSeason, navigate, projectId]);
  const finishIndividualCreationRequest = useCallback(() => {
    consumeIndividualCreation(creationKey);
    setIndividualCreationTarget(null);
  }, [creationKey]);
  const onAddIndividualPlants = activeProjectMembership && activeSeason ? openIndividualCreation : undefined;
  const saveLocationPathSpacing = useCallback(async (id: number, spacing: LocationPathSpacing): Promise<void> => {
    const { data } = await locationAPI.updatePathSpacing(id, spacing);
    setLocations(current => current.map(item => item.id === id
      ? { ...item, ...getLocationPathSpacing(data) }
      : item));
  }, [setLocations]);
  const hasSelectedGraphicalFields = fields.some(field => field.location === selectedLocation?.id && hasPersistedEntityId(field.id));
  const canEditGraphic = Boolean(activeProjectMembership);
  const graphicEditing = isEditingGraphic && canEditGraphic;
  const canCreatePhysicalAreas = effectiveViewMode === 'table' || graphicEditing;
  useCommandContextTag('areas');
  const commands = useMemo<CommandSpec[]>(() => [
    {
      id: 'areas.showListView',
      label: t('fields:commands.showList'),
      group: 'navigation',
      keywords: keywordList(t, 'fields:commands.keywords.showList'),
      shortcutHint: 'L',
      keys: { key: 'l' },
      contextTags: ['areas'],
      isEnabled: () => effectiveViewMode !== 'table' && dimensionDraftStatus !== 'saving',
      action: showTableView,
    },
    {
      id: 'areas.showGraphicalView',
      label: t('fields:commands.showGraphical'),
      group: 'navigation',
      keywords: keywordList(t, 'fields:commands.keywords.showGraphical'),
      shortcutHint: 'G',
      keys: { key: 'g' },
      contextTags: ['areas'],
      isEnabled: () => effectiveViewMode !== 'graphical',
      action: showGraphicalView,
    },
  ], [t, effectiveViewMode, dimensionDraftStatus, showGraphicalView, showTableView]);

  useRegisterCommands('areas-view-switch', commands);

  const hasAddFieldTarget = locations.some((item) => item.id !== undefined);
  const isSingleLocationMode = locations.length === 1 && locations[0]?.id !== undefined;
  const canUseGlobalAddField = isSingleLocationMode;
  const hasActiveFieldDraft = fields.some((field) => !hasPersistedEntityId(field.id));

  const requestInlineFieldCreation = useCallback((): void => {
    if (!hasAddFieldTarget) {
      setGlobalActionError(t('hierarchy:messages.createLocationError'));
      return;
    }

    leaveMeasurementDraft(() => {
      if (!hasActiveFieldDraft && createFieldRequest === 0) {
        setCreateFieldRequest((currentRequest) => currentRequest + 1);
      }
    });
  }, [createFieldRequest, leaveMeasurementDraft, hasActiveFieldDraft, hasAddFieldTarget, t]);

  useEffect(() => {
    if (invalidLocationFocusSeq === 0) return;
    focusFirstInvalidField([{ focusTarget: newLocationNameInputRef.current, scrollTarget: newLocationNameFieldRef.current }]);
  }, [invalidLocationFocusSeq]);

  const openAddLocationDialog = useCallback((): void => {
    setNewLocationName('');
    setNewLocationNameError(false);
    setInvalidLocationFocusSeq(0);
    setAddLocationDialogOpen(true);
  }, []);

  const closeAddLocationDialog = useCallback((): void => {
    if (creatingLocationRef.current) return;
    setAddLocationDialogOpen(false);
    setNewLocationNameError(false);
  }, []);

  const handleCreateAdditionalLocation = useCallback(async (): Promise<void> => {
    const trimmedName = newLocationName.trim();
    if (!trimmedName || creatingLocationRef.current) {
      return;
    }
    creatingLocationRef.current = true;
    setCreatingLocation(true);
    try {
      const wasSingleLocationMode = locations.length === 1;
      const response = await locationAPI.create({ name: trimmedName });
      // Prepend locally (like new fields/beds) instead of a full reload —
      // a reload would immediately re-sort the table to the current sort
      // order, which can push the new location far from the "Standort
      // hinzufügen" action that just created it. It stays in this
      // insertion position (first in the list) until an explicit sort or
      // an actual reload, same as inline row creation elsewhere in the
      // hierarchy.
      setLocations((previousLocations) => [response.data, ...previousLocations]);
      setAddLocationDialogOpen(false);
      setNewLocationName('');
      setNewLocationNameError(false);
      setGlobalActionError('');
      setGlobalActionSuccess(wasSingleLocationMode
        ? t('hierarchy:messages.locationsNowVisible')
        : t('hierarchy:messages.locationCreated'));
    } catch (error) {
      console.error('Error creating additional location:', error);
      setGlobalActionError(t('hierarchy:messages.createLocationError'));
    } finally {
      creatingLocationRef.current = false;
      setCreatingLocation(false);
    }
  }, [locations.length, newLocationName, setLocations, t]);

  const handleAdditionalLocationSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (creatingLocationRef.current) {
      return;
    }
    if (!newLocationName.trim()) {
      setNewLocationNameError(true);
      setInvalidLocationFocusSeq((seq) => seq + 1);
      return;
    }
    void handleCreateAdditionalLocation();
  };

  useEffect(() => {
    if (!location.pathname.startsWith('/app/fields-beds')) {
      return;
    }
    const searchParams = new URLSearchParams(location.search);
    const shouldAddParcel =
      searchParams.get('action') === ADD_PARCEL_ACTION ||
      searchParams.get('create') === 'true';
    if (!shouldAddParcel) {
      return;
    }

    if (shouldShowProjectRequiredState || !hasAreaDataLoaded || isAreaDataLoading) {
      return;
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) {
        return;
      }

      requestInlineFieldCreation();

      searchParams.delete('action');
      searchParams.delete('create');
      const nextSearch = searchParams.toString();
      navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
        },
        { replace: true },
      );
    });

    return () => {
      cancelled = true;
    };
  }, [
    hasAreaDataLoaded,
    isAreaDataLoading,
    location.pathname,
    location.search,
    navigate,
    requestInlineFieldCreation,
    shouldShowProjectRequiredState,
  ]);


  const hasLocations = locations.length > 0;
  const persistedFieldIds = useMemo(
    () => new Set(fields.map((field) => field.id).filter(hasPersistedEntityId)),
    [fields],
  );
  const hasFields = persistedFieldIds.size > 0;
  const hasUnsavedFields = fields.some((field) => !hasPersistedEntityId(field.id));
  const hasUnsavedBeds = beds.some((bed) => !hasPersistedEntityId(bed.id));
  const hasBeds = beds.some((bed) => hasPersistedEntityId(bed.id) && persistedFieldIds.has(bed.field));
  // Every location has a row, even the only one without plots: its add
  // action is how plots are added.
  const hasHierarchyRows = locations.length > 0 || fields.length > 0 || beds.length > 0;
  const shouldShowAreasEmptyState = hasAreaDataLoaded && !isAreaDataLoading && !areaDataError && !hasLocations;
  const selectGraphicMode = useCallback((mode: 'areas' | 'planning') => {
    if (mode === 'areas') {
      if (!canEditGraphic || cropDraftActive) return;
      leaveMeasurementDraft(() => {
        if (!cropDraftActiveRef.current) setIsEditingGraphic(true);
      });
      return;
    }
    leaveMeasurementDraft(() => setIsEditingGraphic(false));
  }, [canEditGraphic, cropDraftActive, leaveMeasurementDraft, setIsEditingGraphic]);
  const shouldShowMissingFieldsState = hasLocations
    && (effectiveViewMode === 'graphical' ? !hasSelectedGraphicalFields : !hasFields)
    && !hasUnsavedFields && createFieldRequest <= 0;
  const showEmptyGraphicalLocation = shouldShowMissingFieldsState && effectiveViewMode === 'graphical'
    && Boolean(selectedLocation);
  // Graphic without parcels (#2358): planting directly at the location stays possible, so the
  // card offers the parcel draft in Edit areas and the location's row in the list as next steps.
  const requestParcelDraft = useCallback(() => {
    if (canEditGraphic && !cropDraftActive) leaveMeasurementDraft(() => {
      setIsEditingGraphic(true);
      setParcelDraftRequest(value => value + 1);
    });
  }, [canEditGraphic, cropDraftActive, leaveMeasurementDraft, setIsEditingGraphic, setParcelDraftRequest]);
  const graphicEmptyLocationActions = useMemo<EmptyStateAction[]>(() => [
    ...(showEmptyGraphicalLocation && canEditGraphic ? [{
      label: t('hierarchy:actions.addField'), icon: <AddIcon fontSize="small" />, onClick: requestParcelDraft,
      disabled: cropDraftActive, tooltip: cropDraftActive ? t('fields:graphical.mode.draftOpen') : undefined,
    }] : []),
    { label: t('fields:graphical.emptyLocation.openGrowingAreas'),
      to: selectedLocation?.id ? getGrowingAreaListPath('location', selectedLocation.id) : GROWING_AREAS_PATH },
  ], [canEditGraphic, cropDraftActive, requestParcelDraft, selectedLocation, showEmptyGraphicalLocation, t]);
  const shouldShowMissingBedsHint = hasFields && !hasBeds && !hasUnsavedBeds;
  const shouldRenderHierarchy = hasHierarchyRows || createFieldRequest > 0;
  const createBedAction = getProjectSetupAction('beds');
  const emptyAreasDescription = shouldShowMissingFieldsState
    ? isMobileHierarchyLayout
      ? t('hierarchy:emptyAreas.missingFieldMobile')
      : isTouchDevice
        ? t('hierarchy:emptyAreas.missingFieldTableTouch')
        : (
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', justifyContent: 'center' }}>
              {t('hierarchy:emptyAreas.missingFieldMultipleLocationsBeforeIcon')}
              <HierarchyAddIcon interactive={false} ariaHidden sx={{ bgcolor: 'transparent' }} />
              {t('hierarchy:emptyAreas.missingFieldMultipleLocationsAfterIcon')}
            </Box>
          )
    : t('hierarchy:emptyAreas.missingLocationDescription');
  // Plots are added from the location row's add action, so the card only
  // points there; it offers a button only while no location exists.
  const openImportDialog = useCallback(() => {
    setImportDialogOpen(true);
  }, []);
  const handleAreasImported = useCallback(async (result: GrowingAreaImportApplyResponse) => {
    if (result.replaced_default_location) forgetRemovedLocation(projectId, result.replaced_default_location.id);
    await hierarchyData.fetchData();
  }, [hierarchyData, projectId]);
  const emptyAreaActions = useMemo<EmptyStateAction[]>(() => (
    shouldShowMissingFieldsState
      ? []
      : canCreatePhysicalAreas
        ? [
            { label: t('hierarchy:actions.createLocation'), onClick: openAddLocationDialog, icon: <AddIcon fontSize="small" /> },
            { label: t('hierarchy:import.action'), onClick: openImportDialog, icon: <FileUploadOutlinedIcon fontSize="small" /> },
          ]
        : []
  ), [canCreatePhysicalAreas, openAddLocationDialog, openImportDialog, shouldShowMissingFieldsState, t]);

  const editGraphically = useCallback(() => {
    const position = listPositionRef.current?.();
    const row = position?.rowId;
    if (position) beginGrowingAreaDetail(projectId, location.key, { view: 'list', position });
    const kind = typeof row === 'number' ? 'bed' : row?.startsWith('field-') ? 'field' : row?.startsWith('location-') ? 'location' : undefined;
    const id = typeof row === 'number' ? row : Number(row?.split('-')[1]);
    const fieldId = kind === 'bed' ? beds.find(bed => bed.id === id)?.field : id;
    const locationId = kind === 'location' ? id : fields.find(field => field.id === fieldId)?.location;
    void navigate(graphicAreaEditPath(kind, id, locationId));
  }, [beds, fields, location.key, navigate, projectId]);
  const titleActions = useMemo<TopbarContextAction[]>(() => effectiveViewMode === 'table' && canEditGraphic
    ? [{ id: 'fields-edit-graphically', label: t('navigation:editGraphically'), onClick: editGraphically }] : [],
  [effectiveViewMode, canEditGraphic, t, editGraphically]);

  const contextActions = useMemo<TopbarContextAction[]>(() => (
    shouldShowProjectRequiredState || (!canCreatePhysicalAreas && !canEditGraphic)
      ? []
      : [
        // Plots are added from their location's row, so the topbar only
        // adds locations.
        {
          id: 'fields-global-add-location',
          label: t('hierarchy:actions.createLocation'),
          onClick: openAddLocationDialog,
          ariaLabel: t('hierarchy:actions.createLocation'),
          hidden: !canCreatePhysicalAreas,
          reserveSpace: true,
        },
      ]
  ), [canCreatePhysicalAreas, canEditGraphic, openAddLocationDialog, shouldShowProjectRequiredState, t]);

  useTopbarContextActions(setTopbarContextActions, contextActions);
  useTopbarTitleActions(setTopbarTitleActions, titleActions);
  const locationLabel = t('fields:graphical.locationSelector');
  const hasLocationChoice = graphicalLocations.length > 1;
  const workspaceDate = graphicEditing ? null : cropDateControl;
  const showAreaActions = Boolean(activeProjectMembership);
  const graphicToolbar = (selectedLocation || workspaceDate || activeProjectMembership) && (
    <Stack direction="row" role="toolbar" aria-label={t('fields:representation.graphical')}
      data-testid="graphical-workspace-controls"
      sx={{ alignItems: 'center', gap: 0.75, minHeight: 44, minWidth: 0, mb: 1,
        containerType: 'inline-size', containerName: 'growing-areas-toolbar' }}>
      {((hasLocationChoice && selectedLocation) || showAreaActions) && <Stack direction="row"
        sx={{ alignItems: 'center', gap: 0.75, minWidth: 0,
          '& .MuiButton-contained': { border: '1px solid transparent' } }}>
        {showAreaActions && <GraphicalModeSelector mode={graphicEditing ? 'areas' : 'planning'}
          areasDisabledReason={cropDraftActive ? t('fields:graphical.mode.draftOpen') : null}
          onChange={mode => {
            if ((mode === 'areas') === graphicEditing) {
              queuedSavingNavigationRef.current = null;
              return;
            }
            selectGraphicMode(mode);
          }} />}
        {/* A single location needs no control here: it is selected and the canvas names it (#2352). */}
        {hasLocationChoice && selectedLocation && (
          <TextField select label={locationLabel} value={selectedLocation.id}
            onChange={event => {
              const id = Number(event.target.value);
              leaveMeasurementDraft(() => selectLocation(id));
            }}
            size="small"
            slotProps={{ select: {
              MenuProps: { container: getGraphicalPortalContainer },
              renderValue: () => <Stack direction="row" spacing={0.25} sx={{ alignItems: 'center' }}><LocationOnOutlinedIcon fontSize="small" />
                <TruncatedTextWithTooltip data-testid="graphical-location-name" text={selectedLocation.name} /></Stack>,
              SelectDisplayProps: compactGraphicToolbar ? {
                'aria-labelledby': undefined, 'aria-label': `${locationLabel} · ${selectedLocation.name}`,
              } : undefined,
            } }}
            // Reserve the mode buttons, date, save indicator, settings and gaps in both modes.
            sx={{ width: { xs: 'clamp(44px, calc(100cqw - 214px), 180px)', sm: 180, md: 200 }, minWidth: 0,
              ...(compactGraphicToolbar && {
                '@container growing-areas-toolbar (min-width: 25rem)': {
                  width: { xs: 'clamp(44px, calc(100cqw - 286px), 180px)', sm: 180, md: 200 },
                },
                [GRAPHIC_PHONE_TOOLBAR_QUERY]: {
                  '& .MuiInputLabel-root': { display: 'none' },
                  '& .MuiOutlinedInput-notchedOutline legend': { maxWidth: 0 },
                  '&& .MuiSelect-select.MuiSelect-select': { pl: 0.5, pr: 2.5, fontSize: '0.875rem' },
                  '& .MuiSelect-select .MuiSvgIcon-root': { fontSize: 16 },
                  '& .MuiSelect-icon': { right: 4, fontSize: 18 },
                },
              }),
              '& .MuiSelect-select.MuiSelect-select': { minHeight: 44, boxSizing: 'border-box', alignContent: 'center' },
            }}>
            {graphicalLocations.map(item => (
              <MenuItem key={item.id} value={item.id} sx={{ minHeight: 44,
                whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{item.name}</MenuItem>
            ))}
          </TextField>
        )}
        {showAreaActions && !compactGraphicToolbar && (
          <Box ref={setHistoryToolbarTarget} data-testid="graphical-history-tools" role="group"
            aria-label={t('fields:graphical.workspaceTools')}
            sx={{ display: 'flex', flexShrink: 0, '&:empty': { display: 'none' } }} />
        )}
      </Stack>}
      {(workspaceDate || activeProjectMembership) && <Stack direction="row"
        sx={{ alignItems: 'center', ml: 'auto', gap: 0.75, flexShrink: 0 }}>
        {workspaceDate && <Box sx={{
          width: compactGraphicToolbar ? 44 : 'auto', maxWidth: 220,
          '& > button': { width: '100%' }, '& > button > span': { overflow: 'hidden', textOverflow: 'ellipsis' },
          ...(compactGraphicToolbar && {
            [`@container growing-areas-toolbar (min-width: ${hasLocationChoice ? 25 : 22}rem)`]: { width: 98 },
            // "Entire season", the default outside the season (#3329), needs more than a date's width.
            ...(workspaceDate.reference.kind === 'season' && {
              '@container growing-areas-toolbar (min-width: 36rem)': { width: 'auto' },
            }),
            ...(hasLocationChoice && {
              [GRAPHIC_PHONE_DATE_LABEL_QUERY]: {
                // Leave enough room beside the mode buttons for a short site name and its pin.
                width: saveStatus ? 44 : 64,
                '& > button': { height: 44, px: 0.25, py: 0.25, fontSize: '0.875rem' },
                ...(saveStatus || workspaceDate.reference.kind === 'range' ? {
                  '& > button > span': { display: 'none' },
                } : {
                  '& > button > svg': { display: 'none' },
                  '& > button > span': { whiteSpace: 'normal', overflowWrap: 'anywhere', lineHeight: 1.15,
                    display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2 },
                }),
              },
            }),
          }),
        }}>
          <GraphicalCropDateControl {...workspaceDate} compact={compactGraphicToolbar} />
        </Box>}
        {activeProjectMembership && <GraphicalSaveStatus status={saveStatus} />}
        {activeProjectMembership && selectedLocation && <GraphicalSettingsControl key={selectedLocation.id} location={selectedLocation}
          onSave={saveLocationPathSpacing} compact={false} />}
      </Stack>}
    </Stack>
  );

  const createActions = useMemo(() => {
    if (shouldShowProjectRequiredState || !canCreatePhysicalAreas) {
      return [];
    }
    if (canUseGlobalAddField && effectiveViewMode === 'table') {
      return [
        {
          id: 'create-field',
          label: t('hierarchy:actions.addFieldDropdown'),
          shortcut: 'Alt+Shift+N',
          handler: requestInlineFieldCreation,
        },
      ];
    }
    return [
      {
        id: 'create-location',
        label: t('hierarchy:actions.createLocation'),
        shortcut: 'Alt+Shift+N',
        handler: openAddLocationDialog,
      },
    ];
  }, [
    canCreatePhysicalAreas,
    canUseGlobalAddField,
    effectiveViewMode,
    openAddLocationDialog,
    requestInlineFieldCreation,
    shouldShowProjectRequiredState,
    t,
  ]);

  useRegisterCreateActions('areas-page', createActions);

  return (
    <ParcelRotationContext.Provider value={rotationControls}>
      {/*
        Wrapped in one Box instead of leaving these as two separate
        PageContainer siblings: <main> (in App.tsx) lays its direct children
        out with a flex `gap`, which applied unconditionally between these
        two - even when the alerts/empty-state container below has nothing
        to show and renders as an empty, zero-height div. That left a bigger
        gap above the table here than pages with only one top-level
        container. Nesting them removes that outer gap; the alerts/hints
        keep their own mb spacing for when they do render something.
      */}
      <Box>
      <PageContainer variant={effectiveViewMode === 'graphical' ? 'standard' : 'workspacePage'}>
        {globalActionError ? (
          <Alert severity="error" sx={{ mb: 2 }}>
            {globalActionError}
          </Alert>
        ) : null}
        {globalActionSuccess ? (
          <Alert severity="success" sx={{ mb: 2 }} onClose={() => setGlobalActionSuccess('')}>
            {globalActionSuccess}
          </Alert>
        ) : null}
        {linkedPlanNotice && effectiveViewMode === 'graphical' ? (
          <Alert severity="info" sx={{ mb: 2 }} onClose={() => setLinkedPlanNotice(false)}>
            {t('fields:graphical.linkedPlanUnavailable')}
          </Alert>
        ) : null}
        {growingAreaPlans.failed && <Alert severity="error" sx={{ mb: 2 }}
          action={<LoadRetryButton onClick={growingAreaPlans.refresh} />}>{t('hierarchy:plantCounts.loadFailed')}</Alert>}
        {!shouldShowProjectRequiredState
          && areaDataError
          && (isAreaDataLoading || !shouldRenderHierarchy || effectiveViewMode === 'graphical' || isMobileHierarchyLayout) ? (
          <Alert
            severity="error"
            sx={{ mb: 2 }}
            action={<LoadRetryButton disabled={isAreaDataLoading} onClick={() => void hierarchyData.fetchData()} />}
          >
            {areaDataError}
          </Alert>
        ) : null}
        {shouldShowProjectRequiredState && missingProjectReason ? (
          <ProjectRequiredState reason={missingProjectReason} />
        ) : null}
        {!shouldShowProjectRequiredState && isAreaDataLoading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 2 }}>
            <CircularProgress size={24} />
          </Box>
        ) : null}
        {!shouldShowProjectRequiredState && !isAreaDataLoading && shouldShowMissingBedsHint && effectiveViewMode !== 'graphical' ? (
          <EmptyStateCard
            title={t('hierarchy:messages.noBedsHintTitle')}
            description={(
              isMobileHierarchyLayout
                ? t('hierarchy:messages.noBedsHintMobile')
                : isTouchDevice
                  ? t('hierarchy:messages.noBedsHintTableTouch')
                  : (
                      <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', justifyContent: 'center' }}>
                        {t('hierarchy:messages.noBedsHintBeforeIcon')}
                        <AddBedIcon interactive={false} ariaHidden />
                        {t('hierarchy:messages.noBedsHintAfterIcon')}
                      </Box>
                    )
            )}
            actions={[{ label: t(createBedAction.labelKey), to: createBedAction.to }]}
            containerSx={CONTENT_ALIGNED_EMPTY_STATE_SX}
          />
        ) : null}
        {!shouldShowProjectRequiredState && !isAreaDataLoading && effectiveViewMode === 'graphical'
          && !selectedLocation && !graphicFullscreen && graphicToolbar}
        {!shouldShowProjectRequiredState && !isAreaDataLoading
          && (shouldShowAreasEmptyState || (shouldShowMissingFieldsState && !showEmptyGraphicalLocation)) ? (
          <EmptyStateCard
            title={effectiveViewMode === 'graphical' && hasLocations ? t('fields:graphical.emptyLocation.title')
              : shouldShowMissingFieldsState ? t('hierarchy:emptyAreas.missingFieldTitle') : t('hierarchy:emptyAreas.missingLocationTitle')}
            description={effectiveViewMode === 'graphical' && hasLocations
              ? t('fields:graphical.emptyLocation.descriptionReadOnly') : emptyAreasDescription}
            actions={effectiveViewMode === 'graphical' ? graphicEmptyLocationActions : emptyAreaActions}
            containerSx={CONTENT_ALIGNED_EMPTY_STATE_SX}
          />
        ) : null}
      </PageContainer>

      <Box>
        {!shouldShowProjectRequiredState && !isAreaDataLoading && shouldRenderHierarchy
          && selectedLocation && effectiveViewMode === 'graphical' ? (
          <>
            {!graphicFullscreen && showEmptyGraphicalLocation && (
              <EmptyStateCard
                title={t('fields:graphical.emptyLocation.title')}
                description={t(canEditGraphic ? 'fields:graphical.emptyLocation.description' : 'fields:graphical.emptyLocation.descriptionReadOnly')}
                actions={graphicEmptyLocationActions}
                containerSx={GRAPHIC_EMPTY_STATE_SX}
              />
            )}
            {!graphicFullscreen && graphicToolbar}
            <GraphicNavigationGuard status={dimensionDraftStatus} />
            <Suspense fallback={<Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress size={24} /></Box>}>
              <GraphicalFields key={discardedDrafts} projectId={projectId}
                requestedParcelDraft={parcelDraftRequest}
                requestedAreaKey={previousGraphic ? (previousGraphic.locationId === selectedLocation.id ? previousGraphic.editTarget : null)
                  : query.get('mode') === 'areas' && selectedLocation.id === Number(query.get('locationId')) ? query.get('area') : null}
                selectedLocationId={locationSelection.id ?? selectedLocation?.id}
                onLocationRemovedWithHistory={keepRemovedGraphicLocation}
                cameraState={cameraState}
                onCameraStateChange={setCameraState}
                interactionMode={graphicEditing ? 'edit' : 'view'}
                onInteractionModeChange={mode => leaveMeasurementDraft(() => setIsEditingGraphic(canEditGraphic && mode === 'edit'))}
                showTitle={false}
                showModeToggle={false}
                activeSeasonId={activeSeason?.id}
                individualSeason={activeSeason}
                displayMode={displayMode}
                onDisplayModeChange={setDisplayMode}
                cropReference={projectedCropReference}
                fullscreenWorkspaceControls={graphicToolbar}
                historyToolbarTarget={historyToolbarTarget}
                onFullscreenChange={setGraphicFullscreen}
                onSaveStatusChange={setSaveStatus}
                onCropDraftChange={setCropDraftActive}
                onDimensionDraftChange={handleDimensionDraftChange}
                onTemporaryPlantingDetailsChange={onTemporaryPlantingDetailsChange}
                canEditIndividualPlants={Boolean(activeProjectMembership)}
                canEditAreas={Boolean(activeProjectMembership)}
                canRevertHistory={activeProjectMembership?.role === 'admin'}
                bedDefaults={bedDefaults}
                requestedIndividualPlan={requestedIndividualPlan}
                editRequestedIndividualPlan={editRequestedIndividualPlan}
                requestedCropLayout={requestedCropLayoutPlan && requestedPlanLocation ? {
                  planId: requestedCropLayoutPlan, locationId: requestedPlanLocation, requestKey: location.key,
                } : undefined}
                individualCreationTarget={individualCreationTarget}
                individualPlantsInWorkspaceToolbar
                onIndividualCreationHandled={finishIndividualCreationRequest}
                onOpenDetails={openGraphicalDetails}
                onOpenIndividualPlan={id => void navigate(plantingPlanDetailPath(id))}
                onEditPlantingPlan={id => void navigate(`/app/planting-plans?planId=${id}&edit=true`)}
                onOpenIndividualCrop={id => void navigate(`/app/crops?cropId=${id}`)}
                canCompleteTasks={Boolean(activeProjectMembership)}
                hierarchyData={hierarchyData}
              />
            </Suspense>
          </>
        ) : null}
        {!shouldShowProjectRequiredState && !isAreaDataLoading && shouldRenderHierarchy && effectiveViewMode !== 'graphical' ? (
          <PageContainer variant="workspacePage">
            <Suspense fallback={<Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress size={24} /></Box>}>
              {isMobileHierarchyLayout ? (
                <FieldsBedsHierarchyMobile
                  showTitle={false}
                  createFieldRequest={createFieldRequest}
                  onCreateFieldRequestHandled={() => setCreateFieldRequest(0)}
                  hierarchyData={hierarchyData}
                  projectId={projectId}
                  bedDefaults={bedDefaults}
                  graphicalRotations={cameraState.rotations}
                  onOpenDetails={openListDetails}
                  listPositionRef={listPositionRef}
                  restoredPosition={restoredListPosition}
                  onAddIndividualPlants={onAddIndividualPlants}
                  plantingPlanHierarchy={plantingPlanHierarchy}
                  plantingPlanHierarchyLoading={growingAreaPlans.loading}
                  onOpenImport={canCreatePhysicalAreas ? openImportDialog : undefined}
                />
              ) : (
                <FieldsBedsHierarchy
                  showTitle={false}
                  createFieldRequest={createFieldRequest}
                  onCreateFieldRequestHandled={() => setCreateFieldRequest(0)}
                  hierarchyData={hierarchyData}
                  suppressContextMenuHint={shouldShowMissingBedsHint}
                  projectId={projectId}
                  canEdit={Boolean(activeProjectMembership)}
                  bedDefaults={bedDefaults}
                  graphicalRotation={selectedLocation?.id ? cameraState.rotations[selectedLocation.id] : undefined}
                  graphicalRotations={cameraState.rotations}
                  onOpenDetails={openListDetails}
                  listPositionRef={listPositionRef}
                  restoredPosition={restoredListPosition}
                  userId={userId}
                  onAddIndividualPlants={onAddIndividualPlants}
                  plantingPlanHierarchy={plantingPlanHierarchy}
                  plantingPlanHierarchyLoading={growingAreaPlans.loading}
                  activeSeasonId={activeSeason?.id}
                  onOpenImport={canCreatePhysicalAreas ? openImportDialog : undefined}
                />
              )}
            </Suspense>
          </PageContainer>
        ) : null}
      </Box>
      </Box>
      <DiscardGraphicDraft open={pendingMeasurementNavigation !== null}
        onCancel={() => setPendingMeasurementNavigation(null)}
        onConfirm={() => {
          setPendingMeasurementNavigation(null);
          setDiscardedDrafts(value => value + 1);
          pendingMeasurementNavigation?.();
        }}
      />
      <Dialog open={addLocationDialogOpen} onClose={closeAddLocationDialog} fullWidth maxWidth="xs">
        <Box component="form" noValidate onSubmit={handleAdditionalLocationSubmit}>
          <DialogTitle>{t('hierarchy:dialogs.addAdditionalLocation.title')}</DialogTitle>
          <DialogContent>
            <Box sx={{ color: 'text.secondary', mb: 2, mt: 1 }}>
              {t('hierarchy:dialogs.addAdditionalLocation.description')}
            </Box>
            <TextField
              ref={newLocationNameFieldRef}
              inputRef={newLocationNameInputRef}
              margin="dense"
              fullWidth
              label={t('hierarchy:dialogs.addAdditionalLocation.nameLabel')}
              value={newLocationName}
              disabled={creatingLocation}
              error={newLocationNameError}
              helperText={newLocationNameError ? t('hierarchy:dialogs.addAdditionalLocation.nameRequired') : undefined}
              onChange={(event) => {
                const value = event.target.value;
                setNewLocationName(value);
                if (newLocationNameError && value.trim() !== '') {
                  setNewLocationNameError(false);
                }
              }}
            />
          </DialogContent>
          <DialogActions>
            <DisabledActionTooltip title={creatingLocation ? t('common:disabledReasons.busy') : ''}>
              <Button type="button" onClick={closeAddLocationDialog} disabled={creatingLocation}>
                {t('common:actions.cancel')}
              </Button>
            </DisabledActionTooltip>
            <DisabledActionTooltip title={creatingLocation ? t('common:disabledReasons.busy') : ''}>
              <Button
                type="submit"
                variant="contained"
                color="success"
                loading={creatingLocation}
                loadingPosition="start"
              >
                <span>
                  {t('hierarchy:dialogs.addAdditionalLocation.submit')}
                </span>
              </Button>
            </DisabledActionTooltip>
          </DialogActions>
        </Box>
      </Dialog>
      {importDialogOpen ? (
        <Suspense fallback={null}>
          <GrowingAreaImportDialog
            open={importDialogOpen}
            projectId={projectId}
            projectName={outletContext?.activeProject?.project_name}
            season={activeSeason ? {
              id: activeSeason.id,
              label: activeSeason.label,
              start_date: activeSeason.start_date,
              end_date: activeSeason.end_date,
            } : null}
            onClose={() => setImportDialogOpen(false)}
            onImported={handleAreasImported}
          />
        </Suspense>
      ) : null}
      {rotationDialog}
    </ParcelRotationContext.Provider>
  );
}
