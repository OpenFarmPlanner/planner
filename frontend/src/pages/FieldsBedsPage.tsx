import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, ListItemIcon, ListItemText, MenuItem, Stack, TextField, useMediaQuery } from '@mui/material';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useOutletContext } from 'react-router';
import FieldsBedsHierarchy from './FieldsBedsHierarchy';
import FieldsBedsHierarchyMobile from './FieldsBedsHierarchyMobile';
import GraphicalFields from './GraphicalFields';
import { GraphicalSettingsControl } from './GraphicalSettingsControl';
import { ResponsiveToolbarAction, WORKSPACE_TOOLBAR_LABEL_QUERY } from '../components/buttons/ResponsiveToolbarAction';
import { CompactViewSwitch } from '../components/buttons/CompactViewSwitch';
import { ACTION_LABEL_BREAKPOINT } from '../components/buttons/segmentedControlStyles';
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
import type { LocationPathSpacing } from '../api/types';
import { useParcelRotationGroups } from '../components/hierarchy/rotation/useParcelRotationGroups';
import { getEntityDetailPath, type HierarchyEntityType } from '../components/hierarchy/details/hierarchyDetailRoutes';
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
import { type SxProps, type Theme } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ParkOutlinedIcon from '@mui/icons-material/ParkOutlined';
import CheckIcon from '@mui/icons-material/Check';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { GrowingAreaWorkspaceMenu } from '../components/hierarchy/GrowingAreaWorkspaceMenu';
import { useHierarchyData } from '../components/hierarchy/hooks/useHierarchyData';
import { useIsMobileHierarchyLayout } from '../components/hierarchy/hooks/useIsMobileHierarchyLayout';
import { hasPersistedEntityId } from '../components/hierarchy/utils/hierarchyUtils';
import { keywordList } from '../commands/keywordList';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import LoadRetryButton from '../components/LoadRetryButton';
import { useTopbarWorkspaceControls } from '../hooks/useTopbarWorkspaceControls';
import type { DimensionDraftStatus, GraphicalCameraState } from './graphicalFieldsGeometry';
import { TruncatedTextWithTooltip } from '../components/TruncatedTextWithTooltip';
import type { IndividualCreationTarget } from '../planting-plans/individualPlantActions';
import { plantingPlanDetailPath } from '../planting-plans/plantingPlanDetailRoutes';
import { useGrowingAreaIndividualPlans } from '../components/hierarchy/hooks/useGrowingAreaIndividualPlans';
import { indexIndividualHierarchy } from '../components/hierarchy/utils/individualHierarchyRows';
import { getGraphicalPortalContainer } from './useGraphicalStageSize';

const VIEW_MODE_STORAGE_KEY = 'fieldsBedsViewMode';
const CROP_TIME_SWITCH_KEY = 'growingAreasCropTime';
const ADD_PARCEL_ACTION = 'add-parcel';
const NO_TITLE_ACTIONS: TopbarContextAction[] = [];

function savedDisplayMode(key: string): GraphicalDisplayMode {
  try {
    const value = localStorage.getItem(key);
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

type ViewMode = 'table' | 'graphical';

// The add action keeps its label only where the workspace toolbar still fits on one row.

export default function FieldsBedsPage() {
  const { activeProjectId } = useProjectRequirement();
  return <FieldsBedsWorkspace key={activeProjectId ?? 'no-project'} projectId={activeProjectId} />;
}

function FieldsBedsWorkspace({ projectId }: { projectId: number | null }) {
  const { t } = useTranslation(['fields', 'hierarchy', 'common']);
  const navigate = useNavigate();
  const location = useLocation();
  const [restoredWorkspace] = useState(() => getGrowingAreaWorkspacePosition(projectId, location.key));
  const query = new URLSearchParams(location.search);
  const requestedIndividualPlan = Number(query.get('individualPlan')) || undefined;
  const requestedCropLayoutPlan = Number(query.get('cropLayoutPlan')) || undefined;
  const requestedPlanLocation = requestedIndividualPlan || requestedCropLayoutPlan ? Number(query.get('locationId')) || null : null;
  const editRequestedIndividualPlan = query.get('editIndividualPlan') === 'true';
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const stored = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (restoredWorkspace) return restoredWorkspace.view === 'graphic' ? 'graphical' : 'table';
    return requestedIndividualPlan || requestedCropLayoutPlan || stored === 'graphical' ? 'graphical' : 'table';
  });
  // A `?highlight=` deep link (e.g. "Beet/Parzelle/Standort öffnen" from the
  // Gantt calendar) only has scroll-to/flash support in the table view
  // (FieldsBedsHierarchy). Keep the list visible until the user explicitly
  // changes view. The hierarchy removes the parameter as the highlight starts.
  const [forceTableViewForDeepLink, setForceTableViewForDeepLink] = useState(
    () => new URLSearchParams(window.location.search).has('highlight'),
  );
  const effectiveViewMode: ViewMode = forceTableViewForDeepLink ? 'table' : viewMode;
  const showGraphicalView = useCallback(() => {
    setForceTableViewForDeepLink(false);
    setViewMode('graphical');
  }, []);
  const [globalActionError, setGlobalActionError] = useState<string>('');
  const [globalActionSuccess, setGlobalActionSuccess] = useState<string>('');
  const [createFieldRequest, setCreateFieldRequest] = useState(0);
  const [pendingHierarchyDeletionCount, setPendingHierarchyDeletionCount] = useState(0);
  const [addLocationDialogOpen, setAddLocationDialogOpen] = useState(false);
  const [newLocationName, setNewLocationName] = useState('');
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
  const hierarchyData = useHierarchyData(!shouldShowProjectRequiredState);
  const {
    loading: isAreaDataLoading,
    hasLoaded: hasAreaDataLoaded,
    error: areaDataError,
    locations,
    setLocations,
    fields,
    beds,
  } = hierarchyData;
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const compactWorkspace = isMobileHierarchyLayout || Boolean(outletContext?.topbarWorkspaceNarrow);
  const activeSeason = outletContext?.activeSeason ?? undefined;
  const individualList = useGrowingAreaIndividualPlans(effectiveViewMode === 'table' ? projectId : null, activeSeason?.id);
  const individualHierarchy = useMemo(() => indexIndividualHierarchy(individualList.plans, fields, beds, locations.length > 0),
    [individualList.plans, fields, beds, locations.length]);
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
  const [locationSelection, setLocationSelection] = useState(() => {
    let id = requestedPlanLocation;
    try { const stored = Number(sessionStorage.getItem(`graphicalLocation.${projectId}`)); id ??= stored > 0 ? stored : null; }
    catch { /* Storage may be disabled. */ }
    return { locations, id };
  });
  const cameraKey = `graphicalCamera.${projectId}`;
  const [cameraState, setCameraState] = useState<GraphicalCameraState>(() => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(cameraKey) ?? 'null') as GraphicalCameraState | null;
      if (stored?.viewports && stored.rotations) return stored;
    } catch { /* Storage may be disabled. */ }
    return { viewports: {}, rotations: {} };
  });
  const openGraphicalDetails = (type: HierarchyEntityType, id: number): void => {
    try { sessionStorage.setItem(cameraKey, JSON.stringify(cameraState)); } catch { /* Storage may be disabled. */ }
    const state = beginGrowingAreaDetail(projectId, location.key, { view: 'graphic', cropDate });
    void navigate(getEntityDetailPath(type, id), { state });
  };
  const openListDetails = useCallback((path: string, position: GrowingAreaListPosition) => {
    const state = beginGrowingAreaDetail(projectId, location.key, { view: 'list', position });
    void navigate(path, { state });
  }, [location.key, navigate, projectId]);
  const restoredListPosition = restoredWorkspace?.view === 'list' ? restoredWorkspace.position : undefined;
  const [isEditingGraphic, setIsEditingGraphic] = useState(false);
  const [cropDraftActive, setCropDraftActive] = useState(false);
  const [dimensionDraftStatus, setDimensionDraftStatus] = useState<DimensionDraftStatus>('clean');
  const [pendingListAction, setPendingListAction] = useState<(() => void) | null>(null);
  const graphicalLocations = useMemo(() => locations.filter(item => typeof item.id === 'number' && item.id > 0), [locations]);
  const selectedLocation = graphicalLocations.find(item => item.id === locationSelection.id) ?? graphicalLocations[0];
  // Retain the actual selected ID when new/renamed/removed locations change order.
  if (locationSelection.locations !== locations) {
    setLocationSelection({ locations, id: selectedLocation?.id ?? null });
    if (locationSelection.id !== selectedLocation?.id) setIsEditingGraphic(false);
  }
  const selectLocation = useCallback((id: number) => {
    setLocationSelection(current => ({ ...current, id }));
    setIsEditingGraphic(false);
    try { sessionStorage.setItem(`graphicalLocation.${projectId}`, String(id)); } catch { /* Storage may be disabled. */ }
  }, [projectId]);
  useEffect(() => {
    if (!requestedPlanLocation) return;
    selectLocation(requestedPlanLocation);
    showGraphicalView();
  }, [requestedIndividualPlan, requestedCropLayoutPlan, requestedPlanLocation, editRequestedIndividualPlan, selectLocation, showGraphicalView]);
  const switchToTable = useCallback(() => {
    setIsEditingGraphic(false);
    setViewMode('table');
    if (requestedIndividualPlan || requestedCropLayoutPlan) {
      const next = new URLSearchParams(location.search);
      next.delete('individualPlan');
      next.delete('editIndividualPlan');
      next.delete('cropLayoutPlan');
      next.delete('locationId');
      void navigate({ search: next.toString() }, { replace: true });
    }
  }, [requestedIndividualPlan, requestedCropLayoutPlan, location.search, navigate]);
  const enterList = useCallback((action: () => void) => {
    if (dimensionDraftStatus === 'saving') return;
    if (dimensionDraftStatus === 'dirty') setPendingListAction(() => action);
    else action();
  }, [dimensionDraftStatus]);
  const showTableView = useCallback(() => enterList(switchToTable), [enterList, switchToTable]);
  const [individualCreationTarget, setIndividualCreationTarget] = useState<IndividualCreationTarget | null>(null);
  const openIndividualCreation = useCallback((target: IndividualCreationTarget) => {
    selectLocation(target.locationId);
    setIndividualCreationTarget(target);
    showGraphicalView();
  }, [selectLocation, showGraphicalView]);
  const finishIndividualCreationRequest = useCallback(() => setIndividualCreationTarget(null), []);
  const onAddIndividualPlants = activeProjectMembership && activeSeason ? openIndividualCreation : undefined;
  const [cropCreationLocation, setCropCreationLocation] = useState<number | null>(null);
  const finishCropCreationRequest = useCallback(() => setCropCreationLocation(null), []);
  const saveLocationPathSpacing = useCallback(async (id: number, spacing: LocationPathSpacing): Promise<void> => {
    const { data } = await locationAPI.updatePathSpacing(id, spacing);
    setLocations(current => current.map(item => item.id === id
      ? { ...item, ...getLocationPathSpacing(data) }
      : item));
  }, [setLocations]);
  const hasSelectedGraphicalFields = fields.some(field => field.location === selectedLocation?.id && hasPersistedEntityId(field.id));
  const canEditGraphic = Boolean(activeProjectMembership && hasSelectedGraphicalFields);
  const graphicEditing = isEditingGraphic && canEditGraphic;
  const fullscreenWorkspaceControls = useMemo(() => selectedLocation && (activeProjectMembership || cropDateControl) ? (
    <Stack direction="row" spacing={1}>
      {cropDateControl && !graphicEditing && <GraphicalCropDateControl {...cropDateControl} fullscreen />}
      {activeProjectMembership && (
        <GraphicalSettingsControl key={selectedLocation.id} compact={false}
          location={selectedLocation} onSave={saveLocationPathSpacing} />
      )}
    </Stack>
  ) : null, [activeProjectMembership, cropDateControl, graphicEditing, saveLocationPathSpacing, selectedLocation]);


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

    enterList(() => {
      setViewMode('table');
      if (!hasActiveFieldDraft && createFieldRequest === 0) {
        setCreateFieldRequest((currentRequest) => currentRequest + 1);
      }
    });
  }, [createFieldRequest, enterList, hasActiveFieldDraft, hasAddFieldTarget, t]);

  const openAddLocationDialog = useCallback((): void => {
    setNewLocationName('');
    setAddLocationDialogOpen(true);
  }, []);

  const handleCreateAdditionalLocation = useCallback(async (): Promise<void> => {
    const trimmedName = newLocationName.trim();
    if (!trimmedName) {
      return;
    }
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
      setGlobalActionError('');
      setGlobalActionSuccess(wasSingleLocationMode
        ? t('hierarchy:messages.locationsNowVisible')
        : t('hierarchy:messages.locationCreated'));
    } catch (error) {
      console.error('Error creating additional location:', error);
      setGlobalActionError(t('hierarchy:messages.createLocationError'));
    }
  }, [locations.length, newLocationName, setLocations, t]);

  const handleAdditionalLocationSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!newLocationName.trim()) {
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


  useEffect(() => {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
  }, [viewMode]);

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
  const effectivePendingHierarchyDeletionCount = shouldShowProjectRequiredState
    ? 0
    : pendingHierarchyDeletionCount;
  const shouldShowAreasEmptyState = hasAreaDataLoaded && !isAreaDataLoading && !areaDataError && !hasLocations;
  const toggleGraphicEditing = useCallback(() => {
    if (canEditGraphic && !cropDraftActive) setIsEditingGraphic(value => !value);
  }, [canEditGraphic, cropDraftActive]);
  const shouldShowMissingFieldsState = hasLocations
    && (effectiveViewMode === 'graphical' ? !hasSelectedGraphicalFields : !hasFields)
    && !hasUnsavedFields && createFieldRequest <= 0;
  const showEmptyGraphicalLocation = shouldShowMissingFieldsState && effectiveViewMode === 'graphical'
    && Boolean(selectedLocation);
  const shouldShowMissingBedsHint = hasFields && !hasBeds && !hasUnsavedBeds;
  const shouldRenderHierarchy = hasHierarchyRows || createFieldRequest > 0 || effectivePendingHierarchyDeletionCount > 0;
  const createBedAction = getProjectSetupAction('beds');
  const emptyAreasDescription = shouldShowMissingFieldsState
    ? (
        <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', justifyContent: 'center' }}>
          {t('hierarchy:emptyAreas.missingFieldMultipleLocationsBeforeIcon')}
          <HierarchyAddIcon interactive={false} ariaHidden sx={{ bgcolor: 'transparent' }} />
          {t('hierarchy:emptyAreas.missingFieldMultipleLocationsAfterIcon')}
        </Box>
      )
    : t('hierarchy:emptyAreas.missingLocationDescription');
  // Plots are added from the location row's add action, so the card only
  // points there; it offers a button only while no location exists.
  const emptyAreaActions = useMemo<EmptyStateAction[]>(() => (
    shouldShowMissingFieldsState
      ? []
      : [{ label: t('hierarchy:actions.createLocation'), onClick: openAddLocationDialog, icon: <AddIcon fontSize="small" /> }]
  ), [openAddLocationDialog, shouldShowMissingFieldsState, t]);

  const viewModeActions = useMemo<TopbarContextAction[]>(() => ([
    {
      id: 'fields-view-mode-list',
      label: t('fields:representation.table'),
      onClick: showTableView,
      disabled: dimensionDraftStatus === 'saving',
      active: effectiveViewMode === 'table',
      groupId: 'fields-view-mode',
    },
    {
      id: 'fields-view-mode-graphical',
      label: t('fields:representation.graphical'),
      onClick: showGraphicalView,
      active: effectiveViewMode === 'graphical',
      groupId: 'fields-view-mode',
    },
  ]), [effectiveViewMode, dimensionDraftStatus, showGraphicalView, showTableView, t]);

  const contextActions = useMemo<TopbarContextAction[]>(() => (
    shouldShowProjectRequiredState
      ? []
      : [
        // Plots are added from their location's row, so the topbar only
        // adds locations.
        {
          id: 'fields-global-add-location',
          label: t('hierarchy:actions.createLocation'),
          onClick: openAddLocationDialog,
          ariaLabel: t('hierarchy:actions.createLocation'),
        },
      ]
  ), [openAddLocationDialog, shouldShowProjectRequiredState, t]);

  const mobileListControls = isMobileHierarchyLayout && effectiveViewMode === 'table'
    && !shouldShowProjectRequiredState && !isAreaDataLoading && shouldRenderHierarchy;
  useTopbarContextActions(setTopbarContextActions, contextActions);
  useTopbarTitleActions(setTopbarTitleActions, mobileListControls ? NO_TITLE_ACTIONS : viewModeActions);
  const workspaceControls = useMemo(() => {
    if (shouldShowProjectRequiredState || mobileListControls || graphicFullscreen) return null;
    if (effectiveViewMode !== 'graphical' || !selectedLocation) return <></>;
    const locationLabel = t('fields:graphical.locationSelector');
    const compactLocationSx = { flex: '1 1 6rem', minWidth: 'min(6rem, 100%)', maxWidth: '100%' };
    return <>
      {graphicalLocations.length > 1 && (
        <TextField select label={locationLabel} value={selectedLocation.id}
          onChange={event => selectLocation(Number(event.target.value))}
          size={compactWorkspace ? 'small' : 'medium'}
          slotProps={{ select: {
            renderValue: () => <TruncatedTextWithTooltip text={selectedLocation.name} />,
            SelectDisplayProps: compactWorkspace ? {
              'aria-labelledby': undefined, 'aria-label': `${locationLabel} · ${selectedLocation.name}`,
            } : undefined,
          } }}
          sx={compactWorkspace ? {
            ...compactLocationSx,
            '& .MuiSelect-select.MuiSelect-select': { minHeight: 44, boxSizing: 'border-box', alignContent: 'center' },
          } : { width: { xs: 220, sm: 180, md: 220 }, maxWidth: '100%', flexShrink: 0 }}>
          {graphicalLocations.map(item => (
            <MenuItem key={item.id} value={item.id} sx={{ minHeight: compactWorkspace ? 44 : undefined,
              whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{item.name}</MenuItem>
          ))}
        </TextField>
      )}
      {/* An open crop draft is left with its own save or cancel, not by switching to Edit graphic (#1777). */}
      {!compactWorkspace && activeProjectMembership && !cropDraftActive && <ResponsiveToolbarAction
        label={t('fields:graphical.locationEditModeAction')}
        labelQuery={WORKSPACE_TOOLBAR_LABEL_QUERY}
        labelBreakpoint={ACTION_LABEL_BREAKPOINT}
        icon={<EditOutlinedIcon fontSize="small" />}
        help={t('fields:graphical.locationEditModeHelp')}
        disabled={!hasSelectedGraphicalFields}
        disabledReason={t('fields:graphical.noFields')}
        variant={graphicEditing ? 'contained' : 'outlined'}
        color="success"
        aria-pressed={graphicEditing}
        onClick={toggleGraphicEditing}
      />}
      {/* Edit graphic changes the physical areas only; plant creation and the crop date return after it (#1777). */}
      {!compactWorkspace && !graphicEditing && !cropDraftActive && activeProjectMembership && activeSeason && selectedLocation.id !== undefined && <ResponsiveToolbarAction
        label={t('fields:individualPlants.addTitle')}
        visibleLabel={t('fields:graphical.cropLayout.addShort')}
        labelQuery={WORKSPACE_TOOLBAR_LABEL_QUERY}
        labelBreakpoint={ACTION_LABEL_BREAKPOINT}
        icon={<ParkOutlinedIcon fontSize="small" />}
        variant="outlined"
        color="success"
        onClick={() => {
          setIsEditingGraphic(false);
          setCropCreationLocation(selectedLocation.id!);
        }}
      />}
      {activeProjectMembership && (
        <GraphicalSettingsControl key={`${selectedLocation.id}:${compactWorkspace}`} location={selectedLocation}
          onSave={saveLocationPathSpacing} compact={compactWorkspace}>
          {openSettings => compactWorkspace && (
            <GrowingAreaWorkspaceMenu editing={graphicEditing}
              description={graphicEditing ? t('fields:graphical.editMode') : undefined}>
              {select => [
                <MenuItem key="edit" role="menuitemcheckbox" aria-checked={graphicEditing} selected={graphicEditing}
                  disabled={!canEditGraphic || cropDraftActive} onClick={() => select(toggleGraphicEditing)} sx={{ minHeight: 44 }}>
                  <ListItemIcon><EditOutlinedIcon fontSize="small" /></ListItemIcon>
                  <ListItemText primary={t(graphicEditing ? 'fields:graphical.locationEditModeExit' : 'fields:graphical.locationEditModeAction')} />
                  {graphicEditing && <CheckIcon fontSize="small" aria-hidden />}
                </MenuItem>,
                <MenuItem key="settings" aria-haspopup="dialog" sx={{ minHeight: 44 }}
                  onClick={event => select(openSettings, event.detail === 0)}>
                  <ListItemIcon><SettingsOutlinedIcon fontSize="small" /></ListItemIcon>
                  <ListItemText primary={t('fields:graphical.settings')} />
                </MenuItem>,
              ]}
            </GrowingAreaWorkspaceMenu>
          )}
        </GraphicalSettingsControl>
      )}
      {cropDateControl && !graphicEditing && <GraphicalCropDateControl {...cropDateControl} compact={compactWorkspace} />}
    </>;
  }, [activeProjectMembership, canEditGraphic, compactWorkspace, effectiveViewMode, graphicEditing, hasSelectedGraphicalFields, cropDraftActive,
    cropDateControl, graphicFullscreen, graphicalLocations, mobileListControls, onAddIndividualPlants, saveLocationPathSpacing, selectLocation,
    selectedLocation, shouldShowProjectRequiredState, t, toggleGraphicEditing]);
  useTopbarWorkspaceControls(outletContext?.setTopbarWorkspaceControls, workspaceControls);


  const createActions = useMemo(() => {
    if (shouldShowProjectRequiredState) {
      return [];
    }
    if (canUseGlobalAddField) {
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
    canUseGlobalAddField,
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
        {individualList.failed && <Alert severity="error" sx={{ mb: 2 }}
          action={<LoadRetryButton onClick={individualList.refresh} />}>{t('fields:individualPlants.loadFailed')}</Alert>}
        {!shouldShowProjectRequiredState && areaDataError ? (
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
              isTouchDevice ? t('hierarchy:messages.noBedsHintMobile') : (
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
        {!shouldShowProjectRequiredState && !isAreaDataLoading && showEmptyGraphicalLocation ? (
          <Alert severity="info" sx={{ mb: 1 }}>{t('fields:graphical.noFields')}</Alert>
        ) : null}
        {!shouldShowProjectRequiredState && !isAreaDataLoading
          && (shouldShowAreasEmptyState || (shouldShowMissingFieldsState && !showEmptyGraphicalLocation)) ? (
          <EmptyStateCard
            title={shouldShowMissingFieldsState ? t('hierarchy:emptyAreas.missingFieldTitle') : t('hierarchy:emptyAreas.missingLocationTitle')}
            description={effectiveViewMode === 'graphical' && hasLocations ? t('fields:graphical.noFields') : emptyAreasDescription}
            actions={effectiveViewMode === 'graphical' && hasLocations
              ? [{ label: t('fields:representation.table'), onClick: showTableView }] : emptyAreaActions}
            containerSx={CONTENT_ALIGNED_EMPTY_STATE_SX}
          />
        ) : null}
      </PageContainer>

      <Box>
        {!shouldShowProjectRequiredState && !isAreaDataLoading && shouldRenderHierarchy
          && selectedLocation && effectiveViewMode === 'graphical' ? (
          <GraphicalFields
            selectedLocationId={selectedLocation?.id}
            cameraState={cameraState}
            onCameraStateChange={setCameraState}
            interactionMode={graphicEditing ? 'edit' : 'view'}
            onInteractionModeChange={mode => setIsEditingGraphic(canEditGraphic && mode === 'edit')}
            showTitle={false}
            showModeToggle={false}
            activeSeasonId={activeSeason?.id}
            individualSeason={activeSeason}
            displayMode={displayMode}
            onDisplayModeChange={setDisplayMode}
            cropReference={projectedCropReference}
            fullscreenWorkspaceControls={fullscreenWorkspaceControls}
            onFullscreenChange={setGraphicFullscreen}
            onCropDraftChange={setCropDraftActive}
            onDimensionDraftChange={setDimensionDraftStatus}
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
            cropCreationLocation={cropCreationLocation}
            onCropCreationHandled={finishCropCreationRequest}
            individualPlantsInWorkspaceToolbar={!compactWorkspace}
            onIndividualCreationHandled={finishIndividualCreationRequest}
            onOpenDetails={openGraphicalDetails}
            onOpenIndividualPlan={id => void navigate(plantingPlanDetailPath(id))}
            onEditPlantingPlan={id => void navigate(`/app/planting-plans?planId=${id}&edit=true`)}
            onOpenIndividualCrop={id => void navigate(`/app/crops?cropId=${id}`)}
            canCompleteTasks={Boolean(activeProjectMembership)}
            hierarchyData={hierarchyData}
          />
        ) : null}
        {!shouldShowProjectRequiredState && !isAreaDataLoading && shouldRenderHierarchy && effectiveViewMode !== 'graphical' ? (
          <PageContainer variant="workspacePage">{isMobileHierarchyLayout ? (
            <FieldsBedsHierarchyMobile
              showTitle={false}
              createFieldRequest={createFieldRequest}
              onCreateFieldRequestHandled={() => setCreateFieldRequest(0)}
              hierarchyData={hierarchyData}
              onPendingDeletionCountChange={setPendingHierarchyDeletionCount}
              projectId={projectId}
              bedDefaults={bedDefaults}
              graphicalRotations={cameraState.rotations}
              onOpenDetails={openListDetails}
              restoredPosition={restoredListPosition}
              onAddIndividualPlants={onAddIndividualPlants}
              individualHierarchy={individualHierarchy}
              individualHierarchyLoading={individualList.loading}
              viewSwitch={<CompactViewSwitch actions={viewModeActions} label={t('fields:representation.ariaLabel')} />}
            />
          ) : (
            <FieldsBedsHierarchy
              showTitle={false}
              createFieldRequest={createFieldRequest}
              onCreateFieldRequestHandled={() => setCreateFieldRequest(0)}
              hierarchyData={hierarchyData}
              onPendingDeletionCountChange={setPendingHierarchyDeletionCount}
              suppressContextMenuHint={shouldShowMissingBedsHint}
              projectId={projectId}
              bedDefaults={bedDefaults}
              graphicalRotation={selectedLocation?.id ? cameraState.rotations[selectedLocation.id] : undefined}
              graphicalRotations={cameraState.rotations}
              onOpenDetails={openListDetails}
              restoredPosition={restoredListPosition}
              userId={userId}
              onAddIndividualPlants={onAddIndividualPlants}
              individualHierarchy={individualHierarchy}
              individualHierarchyLoading={individualList.loading}
              activeSeasonId={activeSeason?.id}
            />
          )}</PageContainer>
        ) : null}
      </Box>
      </Box>
      <ConfirmationDialog
        open={pendingListAction !== null}
        container={getGraphicalPortalContainer}
        title={t('hierarchy:mobile.sheet.discardTitle')}
        message={t('hierarchy:mobile.sheet.discardMessage')}
        cancelLabel={t('hierarchy:mobile.sheet.discardKeep')}
        confirmLabel={t('hierarchy:mobile.sheet.discardConfirm')}
        cancelButtonProps={{ variant: 'contained' }}
        confirmButtonProps={{ color: 'error' }}
        disableBackdropClose
        onCancel={() => setPendingListAction(null)}
        onConfirm={() => {
          setPendingListAction(null);
          pendingListAction?.();
        }}
      />
      <Dialog open={addLocationDialogOpen} onClose={() => setAddLocationDialogOpen(false)} fullWidth maxWidth="xs">
        <Box component="form" onSubmit={handleAdditionalLocationSubmit}>
          <DialogTitle>{t('hierarchy:dialogs.addAdditionalLocation.title')}</DialogTitle>
          <DialogContent>
            <Box sx={{ color: 'text.secondary', mb: 2, mt: 1 }}>
              {t('hierarchy:dialogs.addAdditionalLocation.description')}
            </Box>
            <TextField
              margin="dense"
              fullWidth
              label={t('hierarchy:dialogs.addAdditionalLocation.nameLabel')}
              value={newLocationName}
              onChange={(event) => setNewLocationName(event.target.value)}
            />
          </DialogContent>
          <DialogActions>
            <Button type="button" onClick={() => setAddLocationDialogOpen(false)}>{t('common:actions.cancel')}</Button>
            <DisabledActionTooltip title={!newLocationName.trim() ? t('common:disabledReasons.requiredFields') : ''}>
              <Button type="submit" variant="contained" color="success" disabled={!newLocationName.trim()}>
                {t('hierarchy:dialogs.addAdditionalLocation.submit')}
              </Button>
            </DisabledActionTooltip>
          </DialogActions>
        </Box>
      </Dialog>
      {rotationDialog}
    </ParcelRotationContext.Provider>
  );
}
