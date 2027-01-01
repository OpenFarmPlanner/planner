/**
 * Gantt Chart page component for visualizing bed occupation and seedling propagation.
 *
 * Displays a timeline view of planting plans grouped either by beds or by crops.
 * UI text is in German, while code comments remain in English.
 *
 * @returns The Gantt Chart page component
 */

import React, { useState, useEffect, useMemo, useCallback, useContext, useRef, useLayoutEffect } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlineOutlined';
import DragIndicatorIcon from '@mui/icons-material/DragIndicator';
import LayersOutlinedIcon from '@mui/icons-material/LayersOutlined';
import HistoryOutlinedIcon from '@mui/icons-material/HistoryOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import { useMeasurements } from '../hooks/useMeasurements';
import { useTranslation } from '../i18n';
import {
  Alert,
  Box,
  Button,
  ButtonGroup,
  Checkbox,
  FormControlLabel,
  MenuItem,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { TypeaheadSelect as Select } from '../components/inputs/TypeaheadSelect';
import {
  bedAPI,
  cropAPI,
  fieldAPI,
  locationAPI,
  plantingPlanAPI,
  type Bed,
  type Crop,
  type Field,
  type Location,
  type PlantingPlan,
} from '../api/api';
import GanttChart, { ViewMode } from '../gantt-chart/src';
import type { SeasonalHarvestPeriod } from '../api/types';
import { getCalendarAxisBounds, toLocalCalendarDate } from '../gantt-chart/src/utils/timelineDatePosition';
import './GanttChart.css';
import { useCommandContextTag, useRegisterCommands } from '../commands/useCommandContext';
import PageContainer from '../components/layout/PageContainer';
import PageSurface from '../components/layout/PageSurface';
import LoadRetryButton from '../components/LoadRetryButton';
import ProjectRequiredState from '../components/project/ProjectRequiredState';
import { measureAvailableViewportHeight } from '../utils/availableViewportHeight';
import type { CommandSpec } from '../commands/types';
import { useProjectRequirement } from '../hooks/useProjectRequirement';
import { extractApiErrorMessage } from '../api/errors';
import { useTopbarContextActions } from '../hooks/useTopbarContextActions';
import { useTopbarTitleActions } from '../hooks/useTopbarTitleActions';
import { CustomContextMenu } from '../components/contextMenu/CustomContextMenu';
import { renderGroupedContextMenuActions } from '../components/contextMenu/contextMenuGroups';
import EmptyStateCard from '../components/project/EmptyStateCard';
import type { RootLayoutOutletContext, TopbarContextAction } from '../navigation/topbarTypes';
import { AuthContext } from '../auth/authContextShared';
import {
  CALENDAR_SHORTCUT_VIEW_MODES,
  type CalendarMode,
  DEFAULT_TIMELINE_VIEW_MODE,
  GANTT_HEADER_VIEW_MODES,
  GANTT_ROW_HEIGHT,
  GANTT_VIEWPORT_BOTTOM_MARGIN_PX,
  GANTT_VIEWPORT_MIN_HEIGHT_PX,
  type SyntheticMousePoint,
  clampDate,
  dispatchSyntheticMouseEvent,
  getCalendarGanttRowHeight,
  getCalendarModeFromViewParam,
  getCalendarViewStorageKey,
  getGanttStateStorageKey,
  getInitialTimelineReferenceDate,
  getPrimaryTouch,
  getReferenceDateFromScroll,
  getReferencePositionFromScroll,
  getStoredReferenceColumnOffset,
  isWidthOnlyScroll,
  getStoredCalendarMode,
  getStoredGanttState,
  getStoredTimelineViewModeFromState,
  getTimelineScrollLeftForDate,
  getTimelineScrollLeftAfterStep,
  getTimelineViewModeStorageKey,
  getViewParamFromCalendarMode,
  isCalendarViewParam,
  storeCalendarMode,
  storeGanttState,
  storeTimelineViewMode,
  toSyntheticMousePoint,
} from './ganttChartState';
import { useGanttResizeHandleTop } from './useGanttResizeHandleTop';
import { useGanttSidebarResize } from './useGanttSidebarResize';
import { formatDateToAPI, formatIsoDate, parseIsoDate } from '../utils/isoDate';
import {
  buildOccupancyTooltipDetails,
  buildSeedlingTaskGroups,
  clipCarriedOverOccupancyTask,
  clipPerennialOccupancyTask,
  createGanttTaskLabels,
  buildSeedlingTooltipDetails,
  formatSeedlingTooltipTitle,
  formatSeasonalHarvestBands,
  formatPlantCount,
  getMovedPlanDates,
  getOccupancyTaskPhase,
  getOccupancyCalendarRange,
  getSeedlingCalendarRange,
  getOmittedPropagationPlans,
  type CalendarDateRange,
  type GanttTask,
  type GanttTaskGroup,
} from './ganttChartUtils';
import { useGanttContextMenu } from './useGanttContextMenu';
import { useGanttTaskActions } from './useGanttTaskActions';
import { planIdFromTaskId, useCalendarMoveCapacity, withCalendarDragPreview } from './useCalendarMoveCapacity';
import { useOccupancyHierarchyFilter } from './useOccupancyHierarchyFilter';
import { useCalendarSearchText } from './useCalendarSearchText';
import { getFirstMissingCultivationPlanRequirement, getTranslatedProjectSetupActions } from './requirementFlow';
import {
  getSegmentedActionButtonSx,
  segmentedButtonGroupSx,
} from '../components/buttons/segmentedControlStyles';
import { getGanttRenderWindow } from './ganttRenderWindow';
import { buildOccupancyTaskGroups } from './occupancyTaskGroups';
import { movedOperationalDates, toOperationalPlan } from '../planting-plans/operationalDates';
import { HierarchyLevelButtons } from '../components/hierarchy/HierarchyLevelToggle';
import { OccupancyFilterRow } from '../components/gantt/OccupancyFilterRow';
import { SeedlingFilters } from '../components/gantt/SeedlingFilters';
import { PropagationOmissionNotice } from '../components/gantt/PropagationOmissionNotice';
import { OccupancyMobileFilterBar } from '../components/gantt/OccupancyMobileFilterBar';
import { AppTooltip } from '../components/AppTooltip';
import { BED_CAPACITY_EXTRA_ROW_HEIGHT, BedCapacityBand, BedCapacityDetails, BedCapacityLegend } from '../components/gantt/BedCapacityBand';
import { OverflowTooltip } from '../components/OverflowTooltip';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { buildBedCapacityTimelines } from './bedCapacityIntervals';
import type { TaskGroup } from '../gantt-chart/src/types';

/** Longest smooth-scroll animation a timeline step continues from (see stepTimeline). */
const TIMELINE_STEP_ANIMATION_MS = 600;

const GanttChartWithFocusMode = GanttChart as React.ComponentType<
  React.ComponentProps<typeof GanttChart> & { focusMode?: boolean }
>;




class GanttRenderBoundary extends React.Component<
  { fallback: React.ReactNode; children: React.ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallback: React.ReactNode; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }

  componentDidCatch(error: unknown): void {
    console.error('Gantt render failed', error);
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}


function GanttChartPage() {
  const { t, i18n } = useTranslation(['ganttChart', 'common', 'plantingPlans', 'fields']);
  const measurements = useMeasurements();
  const theme = useTheme();
  const useMobileFilterLayout = useMediaQuery(theme.breakpoints.down('md'));
  // Narrower than useMobileFilterLayout on purpose: the level-toggle buttons
  // embedded in the "Anbauflächen" header should still show on tablets, only
  // hidden on phone-sized viewports where there isn't room for them.
  const isPhoneViewport = useMediaQuery(theme.breakpoints.down('sm'));
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const authContext = useContext(AuthContext);
  const activeProjectId = authContext?.activeProjectId ?? null;
  const isAuthLoading = authContext?.isLoading ?? false;
  const canUseStoredCalendarView = Boolean(authContext);
  const { shouldShowProjectRequiredState, missingProjectReason } = useProjectRequirement();
  useCommandContextTag('calendar');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [locations, setLocations] = useState<Location[]>([]);
  const [fields, setFields] = useState<Field[]>([]);
  const [beds, setBeds] = useState<Bed[]>([]);
  const [plantingPlans, setPlantingPlans] = useState<PlantingPlan[]>([]);
  const [crops, setCrops] = useState<Crop[]>([]);

  // Each view keeps its own search; the seedling (Anzucht) view has no other
  // filters, it is a flat, crop-grouped list.
  const {
    occupancySearchText,
    setOccupancySearchText,
    seedlingSearchText,
    setSeedlingSearchText,
  } = useCalendarSearchText(activeProjectId);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearch = useCallback(() => {
    if (useMobileFilterLayout) {
      setMobileSearchOpen(true);
    }
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [useMobileFilterLayout]);
  useEffect(() => {
    if (!mobileSearchOpen) {
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mobileSearchOpen]);


  const [ganttRenderKey, setGanttRenderKey] = useState(0);
  const [ganttScrollTop, setGanttScrollTop] = useState(0);
  const [ganttViewportHeight, setGanttViewportHeight] = useState(640);
  // Height of the chart above its first row (toolbar and timeline header), so
  // the windowed rows sit where they would without windowing (#906).
  const [ganttChartHeaderHeight, setGanttChartHeaderHeight] = useState(0);
  const ganttWindowedChartRef = useRef<HTMLDivElement | null>(null);
  const [ganttMaxHeightPx, setGanttMaxHeightPx] = useState<number | null>(null);
  const ganttViewportRef = useRef<HTMLDivElement | null>(null);
  const [ganttResizeBoundaryNode, setGanttResizeBoundaryNode] = useState<HTMLDivElement | null>(null);
  const hasRestoredTimelineRef = useRef(false);
  const latestReferenceDateRef = useRef<Date | null>(null);
  const lastTimelineScrollLeftRef = useRef<number | null>(null);
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const activeSeasonId = outletContext?.activeSeason?.id;
  const waitingForSeason = outletContext?.activeSeasonLoaded === false && activeSeasonId === undefined;
  const noSelectedSeason = outletContext?.activeSeasonLoaded === true && activeSeasonId === undefined;
  const canLoadCalendar = !shouldShowProjectRequiredState && !waitingForSeason && !noSelectedSeason;
  const currentYear = new Date().getFullYear();
  const [displayYear, setDisplayYear] = useState(currentYear);
  // The initial year defaults to today's calendar year before the active
  // season has loaded; once it has, snap to the season's own start year so
  // switching to a non-current season doesn't leave the calendar showing an
  // empty "today's year" view. Applied once so it never fights a year the
  // user has since navigated to manually.
  const appliedSeasonYearRef = useRef(false);
  useEffect(() => {
    const seasonYear = outletContext?.activeSeasonYear;
    if (appliedSeasonYearRef.current || seasonYear == null) {
      return;
    }
    appliedSeasonYearRef.current = true;
    if (seasonYear !== currentYear) {
      setDisplayYear(seasonYear);
    }
  }, [currentYear, outletContext?.activeSeasonYear]);

  const ganttStateStorageKey = useMemo(
    () => (canUseStoredCalendarView ? getGanttStateStorageKey(activeProjectId) : null),
    [activeProjectId, canUseStoredCalendarView],
  );
  const storedGanttState = useMemo(
    () => getStoredGanttState(ganttStateStorageKey),
    [ganttStateStorageKey],
  );
  const calendarViewStorageKey = useMemo(
    () => (canUseStoredCalendarView ? getCalendarViewStorageKey(activeProjectId) : null),
    [activeProjectId, canUseStoredCalendarView],
  );
  const timelineViewModeStorageKey = useMemo(
    () => (canUseStoredCalendarView ? getTimelineViewModeStorageKey(activeProjectId) : null),
    [activeProjectId, canUseStoredCalendarView],
  );
  const [calendarMode, setCalendarMode] = useState<CalendarMode>(() => {
    const viewParam = searchParams.get('view');
    return isCalendarViewParam(viewParam)
      ? getCalendarModeFromViewParam(viewParam)
      : storedGanttState?.calendarMode
        ? storedGanttState.calendarMode
      : calendarViewStorageKey
        ? getStoredCalendarMode(calendarViewStorageKey) ?? 'occupancy'
        : 'occupancy';
  });
  const [timelineViewMode, setTimelineViewMode] = useState<ViewMode>(() => (
    getStoredTimelineViewModeFromState(storedGanttState) ?? DEFAULT_TIMELINE_VIEW_MODE
  ));
  const [utilizationState, setUtilizationState] = useState<{ key: string | null; value: boolean }>(() => ({
    key: ganttStateStorageKey,
    value: storedGanttState?.showUtilization ?? false,
  }));
  if (utilizationState.key !== ganttStateStorageKey) {
    setUtilizationState({
      key: ganttStateStorageKey,
      value: storedGanttState?.showUtilization ?? false,
    });
  }
  const showUtilization = utilizationState.value;
  const [capacityDetails, setCapacityDetails] = useState<{ bedId: number; selectedDay: number | null } | null>(null);
  const seasonStartText = outletContext?.activeSeason?.start_date;
  const seasonEndText = outletContext?.activeSeason?.end_date;
  const hasBedCapacityInputs = Boolean(seasonStartText && seasonEndText) && beds.length > 0;
  const canShowUtilization = calendarMode === 'occupancy' && hasBedCapacityInputs;
  const showBedCapacity = canShowUtilization && showUtilization;
  const resolvedLocale = useMemo(
    () => resolveLocaleFromLanguage(i18n.resolvedLanguage || i18n.language || 'de'),
    [i18n.language, i18n.resolvedLanguage],
  );
  const refreshPlantingPlans = useCallback(async (): Promise<void> => {
    const plans = await plantingPlanAPI.listAll();
    setPlantingPlans(plans.results);
  }, []);

  const handlePlanMoveSaved = useCallback((): void => {
    setError(null);
    // Moving a plan can start or end a harvest overlap with other plans on
    // its bed, whose faded harvest bars come from the server.
    void refreshPlantingPlans().catch((refreshError: unknown) => {
      console.error('Error reloading planting plans after an update:', refreshError);
    });
  }, [refreshPlantingPlans]);

  const handlePlanMoveFailed = useCallback(async (err: unknown): Promise<void> => {
    console.error('Error updating planting plan:', err);
    setError(extractApiErrorMessage(err, t, t('ganttChart:errors.updatePlan')));
    try {
      await refreshPlantingPlans();
    } catch (refreshError) {
      console.error('Error reloading planting plans after failed update:', refreshError);
    }
    setGanttRenderKey((value) => value + 1);
  }, [refreshPlantingPlans, t]);

  const calendarMoveCapacity = useCalendarMoveCapacity({
    beds,
    plantingPlans,
    setPlantingPlans,
    measurements,
    t,
    onSaved: handlePlanMoveSaved,
    onFailed: (err) => { void handlePlanMoveFailed(err); },
  });
  const { dragPreview, dragConflict } = calendarMoveCapacity;

  // Occupancy views show the operational schedule (#2371); shifts keep editing the plans.
  const operationalPlans = useMemo(() => plantingPlans.map(toOperationalPlan), [plantingPlans]);
  // The band follows a move drag live, one recalculation per day moved.
  const capacityPlans = useMemo(
    () => withCalendarDragPreview(operationalPlans, showBedCapacity ? dragPreview : null),
    [dragPreview, operationalPlans, showBedCapacity],
  );
  const capacityTimelines = useMemo(() => (
    showBedCapacity && seasonStartText && seasonEndText
      ? buildBedCapacityTimelines(beds, capacityPlans, seasonStartText, seasonEndText)
      : null
  ), [beds, capacityPlans, seasonEndText, seasonStartText, showBedCapacity]);
  // The visible time axis follows the actual data range of the season's plans
  // rather than the season's calendar year: it starts at the earliest planting
  // date and ends at the latest relevant date (harvest end), even when that
  // reaches past the season end. Computed globally so every row shares the same
  // columns. Occupancy and seedling views get their own range because
  // propagation starts before the planting date. When the season has no plans,
  // fall back to its calendar year — the existing empty state then renders.
  const calendarDataRange = useMemo<CalendarDateRange | null>(
    () => (calendarMode === 'seedlings'
      ? getSeedlingCalendarRange(plantingPlans.filter(plan => !plan.carried_over), crops)
      : getOccupancyCalendarRange(operationalPlans, seasonStartText, seasonEndText)),
    [calendarMode, plantingPlans, operationalPlans, crops, seasonStartText, seasonEndText],
  );
  const seasonEnd = useMemo(() => parseIsoDate(seasonEndText), [seasonEndText]);
  const taskRangeStart = useMemo(() => {
    const dataStart = calendarDataRange?.start;
    const seasonStart = showBedCapacity ? parseIsoDate(seasonStartText) : null;
    const start = seasonStart && (!dataStart || seasonStart < dataStart) ? seasonStart : dataStart;
    return start ?? new Date(Date.UTC(displayYear, 0, 1));
  }, [calendarDataRange, displayYear, seasonStartText, showBedCapacity]);
  const taskRangeEnd = useMemo(() => {
    const dataEnd = calendarDataRange?.end;
    const capacityEnd = showBedCapacity ? seasonEnd : null;
    const end = capacityEnd && (!dataEnd || capacityEnd > dataEnd) ? capacityEnd : dataEnd;
    return end ?? new Date(Date.UTC(displayYear, 11, 31));
  }, [calendarDataRange, displayYear, seasonEnd, showBedCapacity]);
  const occupancyAxis = useMemo(
    () => getCalendarAxisBounds(taskRangeStart, taskRangeEnd, timelineViewMode),
    [taskRangeStart, taskRangeEnd, timelineViewMode],
  );
  const axisStartText = formatIsoDate(occupancyAxis.start);
  const axisEndText = formatIsoDate(occupancyAxis.end);
  const projectionRequest = useMemo(() => {
    if (calendarMode !== 'occupancy' || !activeProjectId || !activeSeasonId || !seasonStartText || !seasonEndText
      || (axisStartText >= seasonStartText && axisEndText <= seasonEndText)
      || !plantingPlans.some(plan => plan.seasonal_harvest && (plan.bed || plan.parcel || plan.site))) {
      return null;
    }
    return { axisStartText, axisEndText };
  }, [activeProjectId, activeSeasonId, axisEndText, axisStartText, calendarMode, plantingPlans, seasonEndText, seasonStartText]);
  const [projectionResult, setProjectionResult] = useState<{
    request: NonNullable<typeof projectionRequest>;
    periods: Record<string, SeasonalHarvestPeriod[]> | null;
  } | null>(null);
  const activeProjection = projectionResult?.request === projectionRequest ? projectionResult : null;
  const hasCompleteProjection = projectionRequest === null || Boolean(activeProjection?.periods);
  const projectionFailed = activeProjection?.periods === null;
  useEffect(() => {
    if (!projectionRequest) return;
    const controller = new AbortController();
    plantingPlanAPI.calendarHarvestWindows(projectionRequest.axisStartText, projectionRequest.axisEndText, controller.signal)
      .then(periods => {
        if (!controller.signal.aborted) setProjectionResult({ request: projectionRequest, periods });
      })
      .catch(() => {
        if (!controller.signal.aborted) setProjectionResult({ request: projectionRequest, periods: null });
      });
    return () => controller.abort();
  }, [projectionRequest]);
  const occupancyPlans = useMemo(() => {
    const periodsByPlan = activeProjection?.periods;
    if (!periodsByPlan) return operationalPlans;
    return operationalPlans.map(plan => {
      const periods = plan.id !== undefined ? periodsByPlan[plan.id] : undefined;
      return plan.seasonal_harvest && periods
        ? { ...plan, seasonal_harvest: { ...plan.seasonal_harvest, periods } }
        : plan;
    });
  }, [activeProjection, operationalPlans]);

  const {
    occupancyHierarchyNodes,
    occupancyLocationFilter,
    setOccupancyLocationFilter,
    occupancyFieldFilter,
    setOccupancyFieldFilter,
    onlyOccupiedBeds,
    setOnlyOccupiedBeds,
    occupancyFieldOptions,
    activeHierarchyFilterCount,
    resetOccupancyHierarchyFilters,
    expandedHierarchyIds,
    toggleHierarchyExpand,
    hierarchyLevelToggle,
  } = useOccupancyHierarchyFilter({
    locations,
    fields,
    beds,
    plantingPlans: occupancyPlans,
    crops,
    activeProjectId,
    activeSeasonId,
    searchText: occupancySearchText,
  });

  const occupancyFilters = {
    locations,
    fieldOptions: occupancyFieldOptions,
    locationFilter: occupancyLocationFilter,
    onLocationFilterChange: (value: number | 'all') => {
      setOccupancyLocationFilter(value);
      setOccupancyFieldFilter('all');
    },
    fieldFilter: occupancyFieldFilter,
    onFieldFilterChange: setOccupancyFieldFilter,
    onlyOccupiedBeds,
    onOnlyOccupiedBedsChange: setOnlyOccupiedBeds,
  };
  const selectedCapacity = capacityDetails ? capacityTimelines?.get(capacityDetails.bedId) : undefined;
  const toggleUtilization = useCallback((checked: boolean) => {
    setUtilizationState({ key: ganttStateStorageKey, value: checked });
    storeGanttState(ganttStateStorageKey, { showUtilization: checked });
    if (!checked) setCapacityDetails(null);
  }, [ganttStateStorageKey]);
  const utilizationCheckbox = useMemo(() => (
    <FormControlLabel
      control={<Checkbox checked={showUtilization} onChange={(_, checked) => toggleUtilization(checked)} />}
      label={t('ganttChart:capacity.show')}
      sx={{ ml: 0, mr: 0, minWidth: 0, flexShrink: 0, '& .MuiFormControlLabel-label': { fontSize: '0.875rem' } }}
    />
  ), [showUtilization, t, toggleUtilization]);

  // The scroll helpers use local column dates while tasks retain their UTC dates.
  const startDate = useMemo(() => toLocalCalendarDate(taskRangeStart), [taskRangeStart]);
  const endDate = useMemo(() => toLocalCalendarDate(taskRangeEnd), [taskRangeEnd]);
  const {
    width: activeGanttLeftColumnWidth,
    widthRef: activeGanttLeftColumnWidthRef,
    minWidth: activeGanttLeftColumnMinWidth,
    maxWidth: activeGanttLeftColumnMaxWidth,
    handleHitboxWidth: ganttSidebarResizeHandleHitboxWidth,
    isResizing: isResizingGanttSidebar,
    handleResizeStart: handleGanttSidebarResizeStart,
    handleResizeKeyDown: handleGanttSidebarResizeKeyDown,
  } = useGanttSidebarResize({
    storageKey: ganttStateStorageKey,
    storedState: storedGanttState,
    useMobileLimits: useMobileFilterLayout,
  });
  const useWindowedGanttRows = !useMobileFilterLayout;
  const handleGanttResizeBoundaryRef = useCallback((node: HTMLDivElement | null): void => {
    setGanttResizeBoundaryNode(node);
  }, []);
  const [editMode, setEditMode] = useState(false);
  const setTopbarContextActions = outletContext?.setTopbarContextActions;
  const setTopbarTitleActions = outletContext?.setTopbarTitleActions;

  useEffect(() => {
    const viewParam = searchParams.get('view');
    if (!isCalendarViewParam(viewParam) && isAuthLoading) {
      return;
    }

    const nextMode = isCalendarViewParam(viewParam)
      ? getCalendarModeFromViewParam(viewParam)
      : storedGanttState?.calendarMode
        ? storedGanttState.calendarMode
      : calendarViewStorageKey
        ? getStoredCalendarMode(calendarViewStorageKey) ?? 'occupancy'
        : 'occupancy';

    setCalendarMode((currentMode) => (currentMode === nextMode ? currentMode : nextMode));

    if (isCalendarViewParam(viewParam)) {
      if (calendarViewStorageKey) {
        storeCalendarMode(calendarViewStorageKey, nextMode);
      }
      storeGanttState(ganttStateStorageKey, { calendarMode: nextMode });
      return;
    }

    setSearchParams((currentSearchParams) => {
      const nextSearchParams = new URLSearchParams(currentSearchParams);
      nextSearchParams.set('view', getViewParamFromCalendarMode(nextMode));
      return nextSearchParams;
    }, { replace: true });
  }, [calendarViewStorageKey, ganttStateStorageKey, isAuthLoading, searchParams, setSearchParams, storedGanttState?.calendarMode]);

  useEffect(() => {
    if (!timelineViewModeStorageKey || isAuthLoading) {
      return;
    }

    const nextViewMode = getStoredTimelineViewModeFromState(storedGanttState) ?? DEFAULT_TIMELINE_VIEW_MODE;
    setTimelineViewMode((currentViewMode) => (currentViewMode === nextViewMode ? currentViewMode : nextViewMode));
  }, [isAuthLoading, storedGanttState, timelineViewModeStorageKey]);

  const handleCalendarModeChange = useCallback((nextMode: CalendarMode) => {
    setCalendarMode(nextMode);
    if (calendarViewStorageKey) {
      storeCalendarMode(calendarViewStorageKey, nextMode);
    }
    storeGanttState(ganttStateStorageKey, { calendarMode: nextMode });
    setSearchParams((currentSearchParams) => {
      if (currentSearchParams.get('view') === getViewParamFromCalendarMode(nextMode)) {
        return currentSearchParams;
      }
      const nextSearchParams = new URLSearchParams(currentSearchParams);
      nextSearchParams.set('view', getViewParamFromCalendarMode(nextMode));
      return nextSearchParams;
    });
  }, [calendarViewStorageKey, ganttStateStorageKey, setSearchParams]);

  const handleTimelineViewModeChange = useCallback((
    nextViewMode: ViewMode,
    applyViewModeChange: (mode: ViewMode) => void,
  ) => {
    const scrollContainer = ganttViewportRef.current?.querySelector<HTMLElement>('.rmg-container') ?? null;
    const currentReferenceDate = scrollContainer
      ? getReferenceDateFromScroll(
        scrollContainer.scrollLeft,
        scrollContainer.clientWidth,
        timelineViewMode,
        startDate,
        endDate,
        activeGanttLeftColumnWidth,
      )
      : latestReferenceDateRef.current;
    setTimelineViewMode(nextViewMode);
    if (timelineViewModeStorageKey) {
      storeTimelineViewMode(timelineViewModeStorageKey, nextViewMode);
    }
    storeGanttState(ganttStateStorageKey, {
      timelineViewMode: nextViewMode,
      referenceDate: formatDateToAPI(currentReferenceDate ?? getInitialTimelineReferenceDate(storedGanttState, startDate, endDate)),
    });
    // Choosing the current view restores nothing, so scrolling must stay stored.
    hasRestoredTimelineRef.current = nextViewMode === timelineViewMode && hasRestoredTimelineRef.current;
    applyViewModeChange(nextViewMode);
  }, [activeGanttLeftColumnWidth, endDate, ganttStateStorageKey, startDate, storedGanttState, timelineViewMode, timelineViewModeStorageKey]);

  const getCurrentTimelineReferenceDate = useCallback((): Date => {
    const scrollContainer = ganttViewportRef.current?.querySelector<HTMLElement>('.rmg-container') ?? null;
    if (scrollContainer) {
      return getReferenceDateFromScroll(
        scrollContainer.scrollLeft,
        scrollContainer.clientWidth,
        timelineViewMode,
        startDate,
        endDate,
        activeGanttLeftColumnWidth,
      );
    }

    return latestReferenceDateRef.current
      ?? getInitialTimelineReferenceDate(getStoredGanttState(ganttStateStorageKey), startDate, endDate);
  }, [activeGanttLeftColumnWidth, endDate, ganttStateStorageKey, startDate, timelineViewMode]);

  const scrollToTimelineReferenceDate = useCallback((date: Date): void => {
    const referenceDate = clampDate(date, startDate, endDate);
    latestReferenceDateRef.current = referenceDate;
    storeGanttState(ganttStateStorageKey, {
      calendarMode,
      timelineViewMode,
      referenceDate: formatDateToAPI(referenceDate),
    });

    const scrollContainer = ganttViewportRef.current?.querySelector<HTMLElement>('.rmg-container') ?? null;
    if (!scrollContainer) {
      return;
    }

    scrollContainer.scrollLeft = getTimelineScrollLeftForDate(
      referenceDate,
      timelineViewMode,
      startDate,
      scrollContainer,
      activeGanttLeftColumnWidth,
    );
  }, [activeGanttLeftColumnWidth, calendarMode, endDate, ganttStateStorageKey, startDate, timelineViewMode]);

  const pendingTimelineStepRef = useRef<{ target: number; at: number } | null>(null);
  const stepTimeline = useCallback((direction: -1 | 1, large = false): void => {
    const scrollContainer = ganttViewportRef.current?.querySelector<HTMLElement>('.rmg-container') ?? null;
    if (!scrollContainer) {
      return;
    }
    // The timeline scrolls smoothly (CSS), so a quick repeated press would read
    // a position mid-animation and lose distance: continue from the pending
    // target while that animation can still be running.
    const pending = pendingTimelineStepRef.current;
    const base = pending && Date.now() - pending.at < TIMELINE_STEP_ANIMATION_MS
      ? pending.target
      : scrollContainer.scrollLeft;
    const target = getTimelineScrollLeftAfterStep(
      base,
      scrollContainer.scrollWidth - scrollContainer.clientWidth,
      timelineViewMode,
      direction,
      large,
    );
    pendingTimelineStepRef.current = { target, at: Date.now() };
    // The timeline's scroll listener stores the resulting reference date.
    scrollContainer.scrollLeft = target;
  }, [timelineViewMode]);

  const handleShortcutTimelineViewModeChange = useCallback((nextViewMode: ViewMode): void => {
    const referenceDate = getCurrentTimelineReferenceDate();
    setTimelineViewMode(nextViewMode);
    if (timelineViewModeStorageKey) {
      storeTimelineViewMode(timelineViewModeStorageKey, nextViewMode);
    }
    storeGanttState(ganttStateStorageKey, {
      timelineViewMode: nextViewMode,
      referenceDate: formatDateToAPI(referenceDate),
    });
    latestReferenceDateRef.current = referenceDate;
    hasRestoredTimelineRef.current = nextViewMode === timelineViewMode && hasRestoredTimelineRef.current;
  }, [ganttStateStorageKey, getCurrentTimelineReferenceDate, timelineViewMode, timelineViewModeStorageKey]);

  const toggleCalendarEditMode = useCallback((): void => {
    if (calendarMode !== 'occupancy') {
      return;
    }
    setEditMode((value) => !value);
  }, [calendarMode]);

  const fetchCalendarData = useCallback(async (options: { showLoading?: boolean } = {}): Promise<void> => {
    const { showLoading = true } = options;
    try {
      if (showLoading) {
        setLoading(true);
      }
      setError(null);

      const [locationsRes, fieldsRes, bedsRes, plansRes, cropsRes] = await Promise.all([
        locationAPI.listAll(),
        fieldAPI.listAll(),
        bedAPI.listAll(),
        plantingPlanAPI.listAll(),
        cropAPI.listAll(),
      ]);

      setLocations(locationsRes.results);
      setFields(fieldsRes.results);
      setBeds(bedsRes.results);
      setPlantingPlans(plansRes.results);
      setCrops(cropsRes.results);
    } catch (err) {
      console.error('Error fetching data:', err);
      setError(t('ganttChart:errors.load'));
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  }, [t]);

  useEffect(() => {
    if (!canLoadCalendar) {
      setLoading(false);
      setError(null);
      setLocations([]);
      setFields([]);
      setBeds([]);
      setPlantingPlans([]);
      setCrops([]);
      return;
    }

    void fetchCalendarData();
  }, [activeSeasonId, canLoadCalendar, displayYear, fetchCalendarData]);

  useEffect(() => {
    if (!canLoadCalendar) {
      return undefined;
    }

    const refreshVisibleCalendar = (): void => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      void fetchCalendarData({ showLoading: false });
    };

    window.addEventListener('focus', refreshVisibleCalendar);
    document.addEventListener('visibilitychange', refreshVisibleCalendar);

    return () => {
      window.removeEventListener('focus', refreshVisibleCalendar);
      document.removeEventListener('visibilitychange', refreshVisibleCalendar);
    };
  }, [canLoadCalendar, fetchCalendarData]);

  const handleTaskUpdate = async (_groupId: string, updatedTask: GanttTask) => {
    try {
      const planId = planIdFromTaskId(updatedTask.id);
      if (planId === null) {
        console.error('Could not extract plan ID from task:', updatedTask.id);
        return;
      }

      const plan = plantingPlans.find((entry) => entry.id === planId);
      if (!plan) {
        console.error('Could not find planting plan:', planId);
        return;
      }
      if (plan.carried_over) return;

      // Bars show the operational schedule; only plans it still equals can move (#2371).
      const movedDates = getMovedPlanDates(toOperationalPlan(plan), updatedTask);
      if (!movedDates) {
        console.error('Cannot move incomplete planting plan:', planId);
        return;
      }

      // The backend derives the harvest dates. A standing crop's explicit removal date moves with it.
      const updatedPlan: Partial<PlantingPlan> = {
        ...plan,
        planting_date: movedDates.planting_date,
        ...(movedDates.clearing_date ? { clearing_date: movedDates.clearing_date } : {}),
      };

      // Apply the new dates optimistically before awaiting the API response.
      // TaskRow clears its local drag/preview state as soon as the mouse is
      // released, so without this the bars would immediately re-render from
      // the still-stale `plantingPlans` prop (briefly snapping back to their
      // pre-drag position) until the request resolves. The harvest dates are
      // shifted along with the planting date so the harvest bar stays where
      // the drag preview put it instead of jumping after the response.
      setPlantingPlans((previous) => previous.map((entry) => (
        entry.id === planId ? {
          ...entry,
          ...movedDates,
          ...movedOperationalDates(entry, movedDates),
          occupancy_end_date: movedDates.clearing_date ?? movedDates.harvest_end_date
            ?? movedDates.harvest_date ?? movedDates.planting_date,
          seasonal_harvest: entry.seasonal_harvest && {
            ...entry.seasonal_harvest, occupancy_start_date: movedDates.planting_date,
          },
        } : entry
      )));

      // The server checks the stored dates against the bed's free area (#1519).
      await calendarMoveCapacity.commitMove(plan, updatedPlan as PlantingPlan);
    } catch (err) {
      await handlePlanMoveFailed(err);
    }
  };

  // ---------------------------------------------------------------------
  // Context navigation: right-click (desktop) / long-press (mobile) on a
  // bar or a Standort/Parzelle/Beet row opens a menu with "open X" links
  // into the relevant page plus edit/copy/delete. Double-click on a bar
  // is a shortcut for its "Anbauplan öffnen" action.
  // ---------------------------------------------------------------------
  const {
    openPlantingPlanFromTask,
    handleTaskDoubleClickToPlan,
    openCropFromTask,
    addPlantingPlanForBed,
    openAreasPage,
    copyTaskSummary,
    deletePlantingPlanFromTask,
    openOriginSeasonFromTask,
  } = useGanttTaskActions({
    navigate, plantingPlans, setPlantingPlans, setError, t,
    switchActiveSeason: outletContext?.switchActiveSeason,
  });

  const {
    contextMenuState,
    closeContextMenu,
    handleTaskContextMenu,
    handleGroupContextMenu,
    contextMenuActions,
  } = useGanttContextMenu({
    openPlantingPlanFromTask,
    openCropFromTask,
    openAreasPage,
    copyTaskSummary,
    deletePlantingPlanFromTask,
    openOriginSeasonFromTask,
    addPlantingPlanForBed,
  }, t);

  const activeSearchText = calendarMode === 'occupancy' ? occupancySearchText.trim() : seedlingSearchText.trim();
  const clearActiveSearch = useCallback(() => {
    if (calendarMode === 'occupancy') {
      setOccupancySearchText('');
    } else {
      setSeedlingSearchText('');
    }
    setMobileSearchOpen(false);
  }, [calendarMode, setOccupancySearchText, setSeedlingSearchText]);

  const occupancyTaskGroups = useMemo<GanttTaskGroup[]>(
    () => buildOccupancyTaskGroups({
      nodes: occupancyHierarchyNodes,
      onlyOccupiedBeds,
      searchText: occupancySearchText,
      locationFilter: occupancyLocationFilter,
      fieldFilter: occupancyFieldFilter,
      expandedIds: expandedHierarchyIds,
      t,
    }).map(group => ({
      ...group,
      tasks: group.tasks.flatMap(task => {
        const visible = task.useCalendarDateScale
          ? clipPerennialOccupancyTask(task, occupancyAxis)
          : clipCarriedOverOccupancyTask(task, taskRangeStart);
        if (!visible) return [];
        if (!task.readOnly && !visible.phaseBands) return [visible];
        const description = task.originSeasonLabel
          ? t(task.earlyRecordedOccupancy ? 'plantingPlans:carriedOver.otherSeasonDescription' : 'plantingPlans:carriedOver.description',
            { season: task.originSeasonLabel })
          : t('plantingPlans:carriedOver.unknownDescription');
        const harvestLabel = visible.phaseBands?.length
          ? `${t('ganttChart:tooltip.seasonalHarvest')} · ${formatSeasonalHarvestBands(visible.phaseBands)}`
          : visible.phaseBands && hasCompleteProjection ? t('ganttChart:tooltip.noSeasonalHarvest') : '';
        return [{
          ...visible,
          leadingIcon: task.readOnly ? <HistoryOutlinedIcon sx={{ fontSize: 14 }} /> : undefined,
          accessibleLabel: [task.name, task.readOnly && description, harvestLabel].filter(Boolean).join(' · '),
        }];
      }),
    })),
    [
      expandedHierarchyIds,
      hasCompleteProjection,
      occupancyAxis,
      occupancyFieldFilter,
      occupancyHierarchyNodes,
      occupancyLocationFilter,
      occupancySearchText,
      onlyOccupiedBeds,
      taskRangeStart,
      t,
    ],
  );

  const handleToggleGroupExpand = useCallback((groupId: string) => {
    toggleHierarchyExpand(groupId);
  }, [toggleHierarchyExpand]);

  const ganttTaskLabels = useMemo(() => createGanttTaskLabels(t), [t]);
  // Every home-raised transplant of the season is either drawn or listed as left out.
  const seedlingSeason = useMemo(() => {
    const seasonPlans = plantingPlans.filter(plan => !plan.carried_over);
    return {
      groups: buildSeedlingTaskGroups({
        locations: [],
        fields: [],
        beds: [],
        plantingPlans: seasonPlans,
        crops,
        labels: ganttTaskLabels,
      }),
      omitted: getOmittedPropagationPlans(seasonPlans, crops, ganttTaskLabels.unknownCropName),
    };
  }, [crops, ganttTaskLabels, plantingPlans]);
  const seedlingSearch = seedlingSearchText.trim().toLowerCase();
  const seedlingTaskGroups = useMemo<GanttTaskGroup[]>(() => (
    seedlingSeason.groups.filter(group => (group.name || '').toLowerCase().includes(seedlingSearch))
  ), [seedlingSearch, seedlingSeason]);
  const omittedSeedlingPlans = useMemo(
    () => seedlingSeason.omitted.filter(entry => entry.cropLabel.toLowerCase().includes(seedlingSearch)),
    [seedlingSearch, seedlingSeason],
  );
  const seedlingSearchHasNoMatch = seedlingSearch !== ''
    && seedlingTaskGroups.length === 0 && omittedSeedlingPlans.length === 0;
  // Without any home-raised transplant an empty state takes the calendar's place.
  const hidesSeedlingCalendar = calendarMode === 'seedlings'
    && seedlingSeason.groups.length === 0 && seedlingSeason.omitted.length === 0;

  const ganttLocaleText = useMemo(() => ({
    title: calendarMode === 'seedlings'
      ? t('ganttChart:chartLocaleText.titleSeedlings')
      : t('ganttChart:chartLocaleText.titleOccupancy'),
    resources: calendarMode === 'seedlings'
      ? t('ganttChart:chartLocaleText.resourcesSeedlings')
      : t('ganttChart:chartLocaleText.resources'),
    today: t('ganttChart:chartLocaleText.today'),
    actions: t('ganttChart:chartLocaleText.actions'),
    adjustProgress: t('ganttChart:chartLocaleText.adjustProgress'),
    viewModes: {
      [ViewMode.MINUTE]: t('ganttChart:chartLocaleText.viewModes.minute'),
      [ViewMode.HOUR]: t('ganttChart:chartLocaleText.viewModes.hour'),
      [ViewMode.DAY]: t('ganttChart:chartLocaleText.viewModes.day'),
      [ViewMode.WEEK]: t('ganttChart:chartLocaleText.viewModes.week'),
      [ViewMode.MONTH]: t('ganttChart:chartLocaleText.viewModes.month'),
      [ViewMode.QUARTER]: t('ganttChart:chartLocaleText.viewModes.quarter'),
      [ViewMode.YEAR]: t('ganttChart:chartLocaleText.viewModes.year'),
    },
  }), [calendarMode, t]);

  // Embeds the expand/collapse-one-level buttons directly in the Gantt task
  // list's own header (next to "Anbauflächen"/"Anzucht...") instead of a
  // separate control in the page's toolbar row. Occupancy-only (seedlings
  // mode has no expandable hierarchy) and hidden on phone-sized viewports;
  // still shown on tablets. Falls back to the plain localeText.resources
  // string (via core/GanttChart.tsx's own default) when undefined.
  const ganttHeaderLabel = useMemo(() => {
    if (calendarMode !== 'occupancy' || isPhoneViewport) {
      return undefined;
    }

    return (
      <>
        <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {ganttLocaleText.resources}
        </Box>
        <Box sx={{ ml: 'auto', pl: 1.5, display: 'inline-flex', flexShrink: 0 }}>
          <HierarchyLevelButtons
            canExpand={hierarchyLevelToggle.canExpand}
            canCollapse={hierarchyLevelToggle.canCollapse}
            onExpandOneLevel={hierarchyLevelToggle.expandOneLevel}
            onCollapseOneLevel={hierarchyLevelToggle.collapseOneLevel}
            showTooltips={false}
          />
        </Box>
      </>
    );
  }, [calendarMode, ganttLocaleText.resources, hierarchyLevelToggle, isPhoneViewport]);

  const renderGanttHeader = useCallback(({
    title,
    viewMode,
    onViewModeChange,
    showViewModeSelector,
  }: {
    title: string;
    viewMode: ViewMode;
    onViewModeChange: (mode: ViewMode) => void;
    showViewModeSelector: boolean;
  }) => (
    <Box className="rmg-header">
      <Box
        className="rmg-header-content"
        sx={{
          gap: { xs: 0.75, md: 1.5 },
          alignItems: 'center',
          flexWrap: 'wrap',
        }}
      >
        <OverflowTooltip title={title}>
          <Typography component="h1" className="rmg-title" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {title}
          </Typography>
        </OverflowTooltip>
        <Box sx={{ display: 'flex', flex: '1 1 auto', flexWrap: 'wrap', alignItems: 'center', gap: { xs: 0.75, md: 1.5 } }}>
          {calendarMode === 'occupancy' ? (
            <AppTooltip
              title={(
                <Box component="span" sx={{ display: 'block' }}>
                  <Box component="span" sx={{ display: 'block', fontWeight: 600 }}>
                    {editMode ? t('ganttChart:moveModeActiveOption') : t('ganttChart:moveModeOption')}
                  </Box>
                  <Box component="span" sx={{ display: 'block' }}>
                    {editMode
                      ? t('ganttChart:moveModeActiveTooltipDescription')
                      : t('ganttChart:moveModeTooltipDescription')}
                  </Box>
                </Box>
              )}
            >
              <Button
                size="small"
                variant={editMode ? 'contained' : 'outlined'}
                color={editMode ? 'success' : 'inherit'}
                aria-label={t('ganttChart:moveModeOption')}
                aria-pressed={editMode}
                onClick={() => setEditMode((value) => !value)}
                sx={{
                  flexShrink: 0,
                  gap: { xs: 0, md: 0.75 },
                  minWidth: { xs: 44, md: 'auto' },
                  width: { xs: 44, md: 'auto' },
                  height: { xs: 44, md: 'auto' },
                  px: { xs: 0, md: 1.25 },
                  textTransform: 'none',
                  whiteSpace: 'nowrap',
                  ...(editMode
                    ? {}
                    : {
                      borderColor: 'success.main',
                      color: 'success.dark',
                      bgcolor: 'background.paper',
                      '&:hover': {
                        borderColor: 'success.dark',
                        bgcolor: 'success.50',
                      },
                    }),
                }}
              >
                <SwapHorizIcon
                  sx={{ display: { xs: 'inline-flex', md: editMode ? 'none' : 'inline-flex' } }}
                  fontSize="small"
                />
                {editMode ? (
                  <CheckCircleOutlineIcon
                    sx={{ display: { xs: 'none', md: 'inline-flex' } }}
                    fontSize="small"
                  />
                ) : null}
                <Box component="span" sx={{ display: { xs: 'none', md: 'inline' } }}>
                  {editMode ? t('ganttChart:moveModeActiveOption') : t('ganttChart:moveModeOption')}
                </Box>
              </Button>
            </AppTooltip>
          ) : null}
          {canShowUtilization && (useMobileFilterLayout ? (
            <AppTooltip title={t('ganttChart:capacity.show')}>
              <Button
                size="small"
                variant={showUtilization ? 'contained' : 'outlined'}
                color={showUtilization ? 'success' : 'inherit'}
                aria-label={t('ganttChart:capacity.show')}
                aria-pressed={showUtilization}
                onClick={() => toggleUtilization(!showUtilization)}
                sx={{ width: 44, height: 44, minWidth: 44, p: 0 }}
              >
                <LayersOutlinedIcon fontSize="small" />
              </Button>
            </AppTooltip>
          ) : utilizationCheckbox)}
          {showViewModeSelector ? (
            <Box sx={{ ml: 'auto', display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
              <Select
                size="small"
                value={viewMode}
                onChange={(event) => handleTimelineViewModeChange(event.target.value as ViewMode, onViewModeChange)}
                inputProps={{ 'aria-label': t('ganttChart:viewSelectorAriaLabel') }}
                sx={{
                  display: { xs: 'inline-flex', md: 'none' },
                  width: 'auto',
                  minWidth: 0,
                  bgcolor: 'background.paper',
                  color: 'text.primary',
                  '& .MuiSelect-select': {
                    width: 'auto',
                    minWidth: 0,
                    py: 0.75,
                    pl: 1,
                    pr: (theme) => `${theme.spacing(3.25)} !important`,
                  },
                }}
              >
                {GANTT_HEADER_VIEW_MODES.map((mode) => (
                  <MenuItem key={mode} value={mode}>
                    {t(`ganttChart:chartLocaleText.viewModes.${mode}`)}
                  </MenuItem>
                ))}
              </Select>
              <ButtonGroup
                size="small"
                variant="outlined"
                sx={{
                  ...segmentedButtonGroupSx,
                  display: { xs: 'none', md: 'inline-flex' },
                }}
                aria-label={t('ganttChart:chartLocaleText.titleOccupancy')}
              >
                {GANTT_HEADER_VIEW_MODES.map((mode) => (
                  <Button
                    key={mode}
                    onClick={() => handleTimelineViewModeChange(mode, onViewModeChange)}
                    aria-pressed={viewMode === mode}
                    variant={viewMode === mode ? 'contained' : 'outlined'}
                    color={viewMode === mode ? 'success' : 'inherit'}
                    sx={{ ...getSegmentedActionButtonSx({ active: viewMode === mode }) }}
                  >
                    {t(`ganttChart:chartLocaleText.viewModes.${mode}`)}
                  </Button>
                ))}
              </ButtonGroup>
            </Box>
          ) : null}
        </Box>
      </Box>
      {showBedCapacity && <BedCapacityLegend />}
    </Box>
  ), [
    calendarMode,
    editMode,
    utilizationCheckbox,
    handleTimelineViewModeChange,
    showUtilization,
    toggleUtilization,
    useMobileFilterLayout,
    showBedCapacity,
    canShowUtilization,
    t,
  ]);

  const activeTaskGroups = calendarMode === 'occupancy' ? occupancyTaskGroups : seedlingTaskGroups;
  const getActiveGanttRowHeight = useCallback(
    (group: GanttTaskGroup): number => (
      getCalendarGanttRowHeight(group, timelineViewMode, activeGanttLeftColumnWidth)
      + (group.bedId !== undefined && capacityTimelines?.has(group.bedId) ? BED_CAPACITY_EXTRA_ROW_HEIGHT : 0)
    ),
    [activeGanttLeftColumnWidth, capacityTimelines, timelineViewMode],
  );
  const renderWindow = useMemo(
    () => (useWindowedGanttRows
      ? getGanttRenderWindow(
        activeTaskGroups,
        Math.max(0, ganttScrollTop - ganttChartHeaderHeight),
        ganttViewportHeight,
        getActiveGanttRowHeight,
      )
      : {
        groups: activeTaskGroups,
        startIndex: 0,
        endIndex: activeTaskGroups.length,
        startOffset: 0,
        totalHeight: activeTaskGroups.reduce((total, group) => total + getActiveGanttRowHeight(group), 0),
      }),
    [activeTaskGroups, ganttChartHeaderHeight, ganttScrollTop, ganttViewportHeight, getActiveGanttRowHeight, useWindowedGanttRows],
  );
  const renderedTaskGroups = useMemo(() => (
    capacityTimelines ? renderWindow.groups.map(group => (
      group.bedId !== undefined && capacityTimelines.has(group.bedId)
        ? { ...group, rowHeightOverride: getActiveGanttRowHeight(group) }
        : group
    )) : renderWindow.groups
  ), [capacityTimelines, getActiveGanttRowHeight, renderWindow.groups]);
  const renderCapacityRow = useCallback((group: TaskGroup, positionDate: (date: Date) => number) => {
    const bedId = (group as GanttTaskGroup).bedId;
    const timeline = bedId === undefined ? undefined : capacityTimelines?.get(bedId);
    if (bedId === undefined || !timeline) return null;
    return (
      <BedCapacityBand
        timeline={timeline}
        positionDate={positionDate}
        onOpenDetails={selectedDay => setCapacityDetails({ bedId, selectedDay })}
      />
    );
  }, [capacityTimelines]);
  const isGanttRenderWindowVirtualized = useWindowedGanttRows
    && (renderWindow.startIndex > 0 || renderWindow.endIndex < activeTaskGroups.length);

  const ganttResizeHandleTop = useGanttResizeHandleTop(
    ganttResizeBoundaryNode,
    `${calendarMode}|${timelineViewMode}|${renderedTaskGroups.length}`,
  );

  const totalTimelineItems = useMemo(
    // For occupancy mode, count tasks across the full tree (every bed),
    // not just the currently visible/expanded rows — collapsing a field
    // shouldn't make the dataset look smaller than it is.
    () => (calendarMode === 'occupancy'
      ? occupancyHierarchyNodes.reduce((total, node) => total + node.tasks.length, 0)
      : activeTaskGroups.reduce((total, group) => total + group.tasks.length, 0)),
    [activeTaskGroups, calendarMode, occupancyHierarchyNodes],
  );
  const renderedTimelineItems = useMemo(
    () => renderedTaskGroups.reduce((total, group) => total + group.tasks.length, 0),
    [renderedTaskGroups],
  );
  const hasFields = fields.length > 0;
  const hasCrops = crops.length > 0;
  const hasBeds = beds.length > 0;
  const hasPlantingPlans = plantingPlans.length > 0;
  const hasDirectPlans = plantingPlans.some(plan => plan.site != null || plan.parcel != null);
  const firstMissingPrerequisite = hasDirectPlans && hasCrops ? null : getFirstMissingCultivationPlanRequirement({
    hasFields,
    hasBeds,
    hasCrops,
  });
  const firstMissingRequirement = noSelectedSeason ? null : firstMissingPrerequisite ?? (hasPlantingPlans ? null : 'plans');
  const showEmptyCapacity = firstMissingRequirement === 'plans' && showBedCapacity;
  const hasCalendarRequirements = canLoadCalendar && (firstMissingRequirement === null || showEmptyCapacity);
  const canSwitchCalendarMode = canLoadCalendar && (
    firstMissingRequirement === null || (firstMissingRequirement === 'plans' && hasBedCapacityInputs)
  );
  const requirementActions = firstMissingRequirement
    ? getTranslatedProjectSetupActions(firstMissingRequirement, t)
    : [];
  const calendarCommands = useMemo<CommandSpec[]>(() => [
    {
      id: 'calendar.today',
      label: t('ganttChart:shortcuts.today'),
      group: 'navigation',
      keywords: ['kalender', 'heute', 'aktuell', 'periode'],
      shortcutHint: 'T',
      keys: { key: 't' },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => scrollToTimelineReferenceDate(new Date()),
    },
    {
      id: 'calendar.previousPeriod',
      label: t('ganttChart:shortcuts.previousPeriod'),
      group: 'navigation',
      keywords: ['kalender', 'vorherige', 'periode', 'zurück'],
      shortcutHint: '←',
      keys: { key: 'ArrowLeft' },
      allowRepeat: true,
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => stepTimeline(-1),
    },
    {
      id: 'calendar.nextPeriod',
      label: t('ganttChart:shortcuts.nextPeriod'),
      group: 'navigation',
      keywords: ['kalender', 'nächste', 'periode', 'weiter'],
      shortcutHint: '→',
      keys: { key: 'ArrowRight' },
      allowRepeat: true,
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => stepTimeline(1),
    },
    {
      id: 'calendar.previousLargePeriod',
      label: t('ganttChart:shortcuts.previousLargePeriod'),
      group: 'navigation',
      keywords: ['kalender', 'vorherige', 'große', 'periode', 'sprung', 'zurück'],
      shortcutHint: 'Shift+←',
      keys: { shift: true, key: 'ArrowLeft' },
      allowRepeat: true,
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => stepTimeline(-1, true),
    },
    {
      id: 'calendar.nextLargePeriod',
      label: t('ganttChart:shortcuts.nextLargePeriod'),
      group: 'navigation',
      keywords: ['kalender', 'nächste', 'große', 'periode', 'sprung', 'weiter'],
      shortcutHint: 'Shift+→',
      keys: { shift: true, key: 'ArrowRight' },
      allowRepeat: true,
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => stepTimeline(1, true),
    },
    ...CALENDAR_SHORTCUT_VIEW_MODES.map<CommandSpec>(({ mode, shortcut, labelKey }) => ({
      id: `calendar.viewMode.${mode}`,
      label: t(`ganttChart:shortcuts.${labelKey}`),
      group: 'navigation',
      keywords: ['kalender', 'ansicht', mode],
      shortcutHint: shortcut,
      keys: { key: shortcut },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => handleShortcutTimelineViewModeChange(mode),
    })),
    {
      id: 'calendar.focusSearch',
      label: t('ganttChart:shortcuts.focusSearch'),
      group: 'navigation',
      keywords: ['kalender', 'suchen', 'search', 'filter'],
      shortcutHint: '/',
      keys: { key: '/' },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: focusSearch,
    },
    {
      id: 'calendar.showOccupancy',
      label: t('ganttChart:shortcuts.showOccupancy'),
      group: 'navigation',
      keywords: ['kalender', 'feldbelegung', 'felder'],
      shortcutHint: 'F',
      keys: { key: 'f' },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => handleCalendarModeChange('occupancy'),
    },
    {
      id: 'calendar.showSeedlings',
      label: t('ganttChart:shortcuts.showSeedlings'),
      group: 'navigation',
      keywords: ['kalender', 'anzucht', 'jungpflanzen'],
      shortcutHint: 'A',
      keys: { key: 'a' },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements,
      action: () => handleCalendarModeChange('seedlings'),
    },
    {
      id: 'calendar.toggleEdit',
      label: editMode
        ? t('ganttChart:moveModeCommandDeactivate')
        : t('ganttChart:moveModeCommandActivate'),
      group: 'navigation',
      keywords: ['kalender', 'verschieben', 'drag-and-drop'],
      shortcutHint: 'Alt+E / Z',
      keys: { alt: true, key: 'e' },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements && calendarMode === 'occupancy',
      action: toggleCalendarEditMode,
    },
    {
      id: 'calendar.toggleEditPlain',
      label: editMode
        ? t('ganttChart:moveModeCommandDeactivate')
        : t('ganttChart:moveModeCommandActivate'),
      group: 'navigation',
      keywords: ['kalender', 'verschieben', 'drag-and-drop'],
      shortcutHint: 'Z',
      keys: { key: 'z' },
      contextTags: ['calendar'],
      isEnabled: () => hasCalendarRequirements && calendarMode === 'occupancy',
      action: toggleCalendarEditMode,
    },
  ], [
    calendarMode,
    editMode,
    focusSearch,
    handleCalendarModeChange,
    handleShortcutTimelineViewModeChange,
    hasCalendarRequirements,
    scrollToTimelineReferenceDate,
    stepTimeline,
    t,
    toggleCalendarEditMode,
  ]);

  useRegisterCommands('calendar-page', calendarCommands);

  useEffect(() => {
    if (loading || !hasCalendarRequirements || !useWindowedGanttRows) {
      if (!useWindowedGanttRows) {
        setGanttScrollTop(0);
      }
      return;
    }

    // Read the persisted offset fresh instead of relying on the `storedGanttState`
    // memo (captured once per storage key): every scroll tick writes the latest
    // offset to storage via `storeGanttState`, but that memo never re-reads it, so
    // reusing it here reapplied a stale (often 0) offset on every calendarMode/loading
    // change, snapping the view back to the top mid-session.
    const storedRowScrollTop = getStoredGanttState(ganttStateStorageKey)?.rowScrollTop;
    const requestedScrollTop = typeof storedRowScrollTop === 'number' && Number.isFinite(storedRowScrollTop)
      ? Math.max(0, storedRowScrollTop)
      : 0;
    // The stored offset is shared across calendar modes/projects with differing row
    // counts, so it can exceed what's actually scrollable here. Assign it to the DOM
    // first and read back the browser-clamped value, otherwise the absolutely
    // positioned chart content (top: ganttScrollTop) renders offset past the visible
    // viewport, leaving a blank gap above it instead of starting at the top.
    let appliedScrollTop = requestedScrollTop;
    if (ganttViewportRef.current) {
      ganttViewportRef.current.scrollTop = requestedScrollTop;
      appliedScrollTop = ganttViewportRef.current.scrollTop;
    }
    setGanttScrollTop(appliedScrollTop);
    hasRestoredTimelineRef.current = false;
  }, [activeProjectId, calendarMode, ganttStateStorageKey, hasCalendarRequirements, loading, useWindowedGanttRows]);

  useEffect(() => {
    if (loading || !hasCalendarRequirements) {
      return undefined;
    }

    let timeoutId: number | null = null;
    let animationFrameId: number | null = null;
    let isCancelled = false;
    let attempt = 0;

    const restoreTimelineScroll = (): void => {
      animationFrameId = window.requestAnimationFrame(() => {
        if (isCancelled) {
          return;
        }

        const scrollContainer = ganttViewportRef.current?.querySelector<HTMLElement>('.rmg-container') ?? null;
        if (!scrollContainer) {
          return;
        }

        const storedState = getStoredGanttState(ganttStateStorageKey);
        const referenceDate = getInitialTimelineReferenceDate(storedState, startDate, endDate);
        const referenceColumnOffset = getStoredReferenceColumnOffset(storedState, timelineViewMode, startDate, endDate);
        const nextScrollLeft = getTimelineScrollLeftForDate(
          referenceDate,
          timelineViewMode,
          startDate,
          scrollContainer,
          activeGanttLeftColumnWidthRef.current,
          referenceColumnOffset,
        );
        const previousScrollBehavior = scrollContainer.style.scrollBehavior;
        scrollContainer.style.scrollBehavior = 'auto';
        scrollContainer.scrollLeft = nextScrollLeft;
        scrollContainer.style.scrollBehavior = previousScrollBehavior;
        lastTimelineScrollLeftRef.current = scrollContainer.scrollLeft;

        if (nextScrollLeft > 0 && scrollContainer.scrollLeft === 0 && attempt < 5) {
          attempt += 1;
          timeoutId = window.setTimeout(restoreTimelineScroll, 50);
          return;
        }

        latestReferenceDateRef.current = referenceDate;
        hasRestoredTimelineRef.current = true;
        storeGanttState(ganttStateStorageKey, {
          calendarMode,
          timelineViewMode,
          referenceDate: formatDateToAPI(referenceDate),
          referenceColumnOffset,
        });
      });
    };

    timeoutId = window.setTimeout(restoreTimelineScroll, 0);

    return () => {
      isCancelled = true;
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      if (animationFrameId !== null) {
        window.cancelAnimationFrame(animationFrameId);
      }
    };
  }, [
    activeGanttLeftColumnWidthRef,
    activeProjectId,
    calendarMode,
    endDate,
    ganttStateStorageKey,
    hasCalendarRequirements,
    hidesSeedlingCalendar,
    loading,
    startDate,
    timelineViewMode,
  ]);

  useEffect(() => {
    if (loading || !hasCalendarRequirements) {
      return undefined;
    }

    const scrollContainer = ganttViewportRef.current?.querySelector<HTMLElement>('.rmg-container') ?? null;
    if (!scrollContainer) {
      return undefined;
    }

    const handleTimelineScroll = (): void => {
      const widthOnly = isWidthOnlyScroll(lastTimelineScrollLeftRef.current, scrollContainer);
      lastTimelineScrollLeftRef.current = scrollContainer.scrollLeft;
      if (!hasRestoredTimelineRef.current || widthOnly) {
        return;
      }
      const { referenceDate, referenceColumnOffset } = getReferencePositionFromScroll(
        scrollContainer.scrollLeft,
        scrollContainer.clientWidth,
        timelineViewMode,
        startDate,
        endDate,
        activeGanttLeftColumnWidth,
      );
      latestReferenceDateRef.current = referenceDate;
      storeGanttState(ganttStateStorageKey, {
        calendarMode,
        timelineViewMode,
        referenceDate: formatDateToAPI(referenceDate),
        referenceColumnOffset,
      });
    };

    scrollContainer.addEventListener('scroll', handleTimelineScroll, { passive: true });
    return () => scrollContainer.removeEventListener('scroll', handleTimelineScroll);
  }, [activeGanttLeftColumnWidth, calendarMode, endDate, ganttStateStorageKey, hasCalendarRequirements, hidesSeedlingCalendar, loading, startDate, timelineViewMode]);

  useEffect(() => {
    if (loading || !hasCalendarRequirements || calendarMode !== 'occupancy' || !editMode) {
      return undefined;
    }

    const viewport = ganttViewportRef.current;
    if (!viewport) {
      return undefined;
    }

    let activeTouchId: number | null = null;
    let activeTaskTarget: HTMLElement | null = null;
    let isMouseDragReady = false;
    let dragReadyAnimationFrame: number | null = null;
    let pendingMovePoint: SyntheticMousePoint | null = null;
    let pendingEndPoint: SyntheticMousePoint | null = null;

    const resetTouchDrag = (): void => {
      activeTouchId = null;
      activeTaskTarget = null;
      isMouseDragReady = false;
      pendingMovePoint = null;
      pendingEndPoint = null;
      if (dragReadyAnimationFrame !== null) {
        window.cancelAnimationFrame(dragReadyAnimationFrame);
        dragReadyAnimationFrame = null;
      }
    };

    const flushPendingTouchDrag = (): void => {
      isMouseDragReady = true;
      dragReadyAnimationFrame = null;
      if (pendingMovePoint) {
        const moveTarget = document.elementFromPoint?.(pendingMovePoint.clientX, pendingMovePoint.clientY)
          ?? activeTaskTarget
          ?? document;
        dispatchSyntheticMouseEvent(moveTarget, 'mousemove', pendingMovePoint);
        pendingMovePoint = null;
      }
      if (pendingEndPoint) {
        dispatchSyntheticMouseEvent(document, 'mouseup', pendingEndPoint);
        resetTouchDrag();
      }
    };

    const getTrackedTouch = (event: TouchEvent): Touch | null => {
      if (activeTouchId === null) {
        return getPrimaryTouch(event);
      }

      const touches = Array.from(event.touches);
      return touches.find((touch) => touch.identifier === activeTouchId) ?? getPrimaryTouch(event);
    };

    const handleTouchStart = (event: TouchEvent): void => {
      if (event.touches.length !== 1) {
        return;
      }

      const target = event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-rmg-component="task"]')
        : null;
      const touch = getPrimaryTouch(event);
      if (!target || !touch) {
        return;
      }

      activeTouchId = touch.identifier;
      activeTaskTarget = target;
      isMouseDragReady = false;
      event.preventDefault();
      dispatchSyntheticMouseEvent(target, 'mousedown', toSyntheticMousePoint(touch));
      dragReadyAnimationFrame = window.requestAnimationFrame(flushPendingTouchDrag);
    };

    const handleTouchMove = (event: TouchEvent): void => {
      if (activeTouchId === null || !activeTaskTarget) {
        return;
      }

      const touch = getTrackedTouch(event);
      if (!touch) {
        return;
      }

      event.preventDefault();
      const point = toSyntheticMousePoint(touch);
      if (!isMouseDragReady) {
        pendingMovePoint = point;
        return;
      }
      const moveTarget = document.elementFromPoint?.(point.clientX, point.clientY)
        ?? activeTaskTarget
        ?? document;
      dispatchSyntheticMouseEvent(moveTarget, 'mousemove', point);
    };

    const finishTouchDrag = (event: TouchEvent): void => {
      if (activeTouchId === null || !activeTaskTarget) {
        return;
      }

      const touch = Array.from(event.changedTouches).find((candidate) => candidate.identifier === activeTouchId)
        ?? getPrimaryTouch(event);
      if (touch) {
        event.preventDefault();
        const point = toSyntheticMousePoint(touch);
        if (!isMouseDragReady) {
          pendingEndPoint = point;
          return;
        }
        dispatchSyntheticMouseEvent(document, 'mouseup', point);
      }
      resetTouchDrag();
    };

    viewport.addEventListener('touchstart', handleTouchStart, { passive: false });
    viewport.addEventListener('touchmove', handleTouchMove, { passive: false });
    viewport.addEventListener('touchend', finishTouchDrag, { passive: false });
    viewport.addEventListener('touchcancel', finishTouchDrag, { passive: false });

    return () => {
      viewport.removeEventListener('touchstart', handleTouchStart);
      viewport.removeEventListener('touchmove', handleTouchMove);
      viewport.removeEventListener('touchend', finishTouchDrag);
      viewport.removeEventListener('touchcancel', finishTouchDrag);
      resetTouchDrag();
    };
  }, [calendarMode, editMode, hasCalendarRequirements, loading]);

  useEffect(() => {
    const viewport = ganttViewportRef.current;
    if (!viewport) {
      return undefined;
    }

    const updateViewportHeight = (): void => {
      setGanttViewportHeight(viewport.clientHeight);
    };
    updateViewportHeight();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateViewportHeight);
      return () => window.removeEventListener('resize', updateViewportHeight);
    }
    const observer = new ResizeObserver(updateViewportHeight);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  // Re-measured after every render: the header height depends on the view
  // mode, the left column width and fonts, and the guard keeps it a no-op.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const chart = ganttWindowedChartRef.current;
    const firstRow = chart?.querySelector<HTMLElement>('.rmg-timeline-grid');
    if (!chart || !firstRow) {
      return;
    }
    const headerHeight = Math.round(firstRow.getBoundingClientRect().top - chart.getBoundingClientRect().top);
    if (headerHeight >= 0 && headerHeight !== ganttChartHeaderHeight) {
      setGanttChartHeaderHeight(headerHeight);
    }
  });

  // Caps the calendar panel's height so its bottom edge sits a fixed
  // GANTT_VIEWPORT_BOTTOM_MARGIN_PX below the viewport bottom, instead of a
  // viewport-percentage cap that leaves an oversized gap on tall screens
  // (or crowds the fold on short ones). Re-measures on window resize and
  // whenever layout above the panel (filters, banners) can change height.
  useLayoutEffect(() => {
    if (useMobileFilterLayout) {
      return undefined;
    }
    const viewport = ganttViewportRef.current;
    if (!viewport) {
      return undefined;
    }

    const measure = (): void => {
      setGanttMaxHeightPx(
        measureAvailableViewportHeight(viewport, {
          minHeight: GANTT_VIEWPORT_MIN_HEIGHT_PX,
          bottomMargin: GANTT_VIEWPORT_BOTTOM_MARGIN_PX,
        }),
      );
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [
    useMobileFilterLayout,
    calendarMode,
    error,
    mobileSearchOpen,
    activeTaskGroups.length,
    omittedSeedlingPlans.length,
    seedlingSearchHasNoMatch,
  ]);

  useEffect(() => {
    if (!import.meta.env.DEV || loading) {
      return;
    }

    console.debug('[Gantt diagnostics]', {
      beds: beds.length,
      plantingPlans: plantingPlans.length,
      totalRows: activeTaskGroups.length,
      totalTimelineItems,
      renderedRows: renderedTaskGroups.length,
      renderedTimelineItems,
      firstRenderedRow: renderWindow.startIndex,
      lastRenderedRow: renderWindow.endIndex,
    });
  }, [
    activeTaskGroups.length,
    beds.length,
    loading,
    plantingPlans.length,
    renderWindow.endIndex,
    renderWindow.startIndex,
    renderedTaskGroups.length,
    renderedTimelineItems,
    totalTimelineItems,
  ]);
  const viewModeActions = useMemo<TopbarContextAction[]>(() => (canSwitchCalendarMode ? [
    {
      id: 'calendar-view-mode-occupancy',
      label: t('ganttChart:modesShort.occupancy'),
      ariaLabel: t('ganttChart:modes.occupancy'),
      onClick: () => handleCalendarModeChange('occupancy'),
      active: calendarMode === 'occupancy',
      groupId: 'calendar-view-mode',
      tooltip: t('ganttChart:modeTooltips.occupancy'),
    },
    {
      id: 'calendar-view-mode-seedlings',
      label: t('ganttChart:modesShort.seedlings'),
      ariaLabel: t('ganttChart:modes.seedlings'),
      onClick: () => handleCalendarModeChange('seedlings'),
      active: calendarMode === 'seedlings',
      groupId: 'calendar-view-mode',
      tooltip: t('ganttChart:modeTooltips.seedlings'),
    },
  ] : []), [calendarMode, canSwitchCalendarMode, handleCalendarModeChange, t]);
  const requirementEmptyStateTitleKey = firstMissingRequirement === 'crops'
    ? 'ganttChart:emptyStates.states.crops.title'
    : firstMissingRequirement === 'plans'
      ? 'ganttChart:emptyStates.states.plans.title'
      : 'ganttChart:emptyStates.requirementsTitle';
  const requirementEmptyStateDescriptionKey = firstMissingRequirement === 'crops'
    ? 'ganttChart:emptyStates.states.crops.description'
    : firstMissingRequirement === 'plans'
      ? 'ganttChart:emptyStates.states.plans.description'
      : 'ganttChart:emptyStates.requirementsDescription';
  const seasonSetup = noSelectedSeason && outletContext
    ? outletContext.hasSeasons
      ? {
        title: t('ganttChart:emptyStates.states.selectSeason.title'),
        description: t('ganttChart:emptyStates.states.selectSeason.description'),
        actions: [{
          label: t('ganttChart:emptyStates.actions.selectSeason'),
          onClick: outletContext.requestSeasonSelection,
        }],
      }
      : {
        title: t('plantingPlans:emptyStates.states.seasons.title'),
        description: t('plantingPlans:emptyStates.states.seasons.description'),
        actions: [{
          label: t('plantingPlans:emptyStates.actions.createSeason'),
          onClick: outletContext.requestSeasonCreation,
        }],
      }
    : null;

  // The dragged plan's growth and harvest bars share the conflict mark (#1519).
  const conflictTaskIds = useMemo(() => {
    if (!dragConflict) return undefined;
    const prefix = `plan-${dragConflict.planId}-`;
    return new Set(occupancyTaskGroups.flatMap(group => group.tasks)
      .filter(task => task.id.startsWith(prefix)).map(task => task.id));
  }, [dragConflict, occupancyTaskGroups]);

  const renderOccupancyTooltip = useCallback(({ task }: { task: GanttTask }) => (
    <Box sx={{ p: 0.5 }}>
      <Typography variant="subtitle2" sx={{ fontWeight: 600, mb: 0.25 }}>
        {formatSeedlingTooltipTitle(task)}
      </Typography>
      <Typography variant="caption" sx={{ display: 'block', mb: 0.75, opacity: 0.7 }}>
        {t(`ganttChart:tooltip.phase.${getOccupancyTaskPhase(task)}`)}
      </Typography>
      {task.readOnly && (
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
          {task.originSeasonLabel
            ? t(task.earlyRecordedOccupancy ? 'plantingPlans:carriedOver.otherSeasonDescription' : 'plantingPlans:carriedOver.description',
              { season: task.originSeasonLabel })
            : t('plantingPlans:carriedOver.unknownDescription')}
        </Typography>
      )}
      {editMode && task.positionLocked && !task.readOnly && (
        <Typography variant="body2">{t('ganttChart:tooltip.recordedPlantingEdit')}</Typography>
      )}
      {hasCompleteProjection && task.phaseBands?.length === 0 && (
        <Typography variant="body2">{t('ganttChart:tooltip.noSeasonalHarvest')}</Typography>
      )}
      {dragConflict && conflictTaskIds?.has(task.id) && (
        <Typography
          variant="body2"
          data-testid="calendar-move-capacity-shortage"
          sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5, fontWeight: 600 }}
        >
          <ErrorOutlineIcon sx={{ fontSize: 16, color: 'error.main' }} aria-hidden />
          {dragConflict.label}
        </Typography>
      )}
      {buildOccupancyTooltipDetails(task, measurements).map((detail) => (
        <Typography key={`${task.id}-${detail.labelKey}`} variant="body2" sx={{ display: 'block', lineHeight: 1.4 }}>
          {t(`ganttChart:tooltip.${detail.labelKey}`)}: {detail.value}
          {detail.deviationDays
            ? ` (${t(`ganttChart:tooltip.${detail.deviationDays > 0 ? 'actualLater' : 'actualEarlier'}`,
              { count: Math.abs(detail.deviationDays) })})`
            : null}
        </Typography>
      ))}
    </Box>
  ), [conflictTaskIds, dragConflict, editMode, hasCompleteProjection, measurements, t]);

  const renderSeedlingTooltip = useCallback(({ task }: { task: GanttTask }) => (
    <Box sx={{ p: 0.5 }}>
      <Typography variant="subtitle2" sx={{ fontWeight: 600, mb: 0.75 }}>
        {formatSeedlingTooltipTitle(task)}
      </Typography>
      {buildSeedlingTooltipDetails(task).map((detail) => (
        <Typography key={`${task.id}-${detail.labelKey}`} variant="body2" sx={{ display: 'block', lineHeight: 1.4 }}>
          {t(`ganttChart:tooltip.${detail.labelKey}`)}: {detail.labelKey === 'propagationDuration'
            ? `${detail.value} ${t('ganttChart:days')}`
            : detail.value}
        </Typography>
      ))}
    </Box>
  ), [t]);

  const contextActions = useMemo<TopbarContextAction[]>(() => [], []);

  useTopbarContextActions(setTopbarContextActions, contextActions);
  useTopbarTitleActions(setTopbarTitleActions, viewModeActions);

  const calendarGanttChart = (
    <GanttRenderBoundary fallback={<Alert severity="error">{t('ganttChart:errors.render')}</Alert>}>
      <GanttChartWithFocusMode
        key={`${calendarMode}-${ganttRenderKey}`}
        tasks={renderedTaskGroups}
        locale={resolvedLocale}
        localeText={ganttLocaleText}
        headerLabel={ganttHeaderLabel}
        viewMode={timelineViewMode}
        leftColumnWidth={activeGanttLeftColumnWidth}
        rowHeight={GANTT_ROW_HEIGHT}
        startDate={taskRangeStart}
        endDate={taskRangeEnd}
        focusMode={false}
        editMode={calendarMode === 'occupancy' ? editMode : false}
        allowTaskResize={false}
        allowTaskMove={calendarMode === 'occupancy' && editMode}
        showProgress={false}
        darkMode={false}
        onTaskUpdate={calendarMode === 'occupancy' && editMode ? handleTaskUpdate : undefined}
        onTaskDragPreview={calendarMode === 'occupancy' && editMode ? calendarMoveCapacity.handleTaskDragPreview : undefined}
        conflictTaskIds={conflictTaskIds}
        onToggleGroupExpand={calendarMode === 'occupancy' ? handleToggleGroupExpand : undefined}
        onTaskDoubleClick={handleTaskDoubleClickToPlan}
        onTaskContextMenu={handleTaskContextMenu}
        onGroupContextMenu={calendarMode === 'occupancy' ? handleGroupContextMenu : undefined}
        renderHeader={renderGanttHeader}
        renderTimelineRow={capacityTimelines ? renderCapacityRow : undefined}
        renderTooltip={({ task }: { task: GanttTask }) => (calendarMode === 'seedlings'
          ? renderSeedlingTooltip({ task })
          : renderOccupancyTooltip({ task }))}
        renderTask={calendarMode === 'seedlings'
          ? ({ task }: { task: GanttTask; leftPx: number; widthPx: number; topPx: number }) => (
              <Box
                sx={{
                  width: '100%',
                  height: 26,
                  px: 1,
                  borderRadius: 1,
                  backgroundColor: task.color || theme.palette.primary.main,
                  color: 'common.white',
                  display: 'flex',
                  alignItems: 'center',
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                  boxSizing: 'border-box',
                  cursor: 'default',
                }}
              >
                <Typography
                  variant="caption"
                  className="rmg-task-item-name-maskable"
                  sx={{ color: 'inherit', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}
                >
                  {typeof task.plantsCount === 'number' && task.plantsCount > 0
                    ? `${task.name} · ${formatPlantCount(task.plantsCount)} ${t('ganttChart:seedlings.plantsUnit')}`
                    : task.name}
                </Typography>
              </Box>
            )
          : undefined}
      />
    </GanttRenderBoundary>
  );

  if (loading || waitingForSeason) {
    return (
      <PageContainer variant="workspacePage">
        <PageSurface variant="fullWorkspace" sx={{ py: 2 }}>
          <Typography variant="body1">{t('ganttChart:loading')}</Typography>
        </PageSurface>
      </PageContainer>
    );
  }

  if (shouldShowProjectRequiredState && missingProjectReason) {
    return (
      <PageContainer variant="workspacePage">
        <PageSurface variant="fullWorkspace">
          <ProjectRequiredState reason={missingProjectReason} />
        </PageSurface>
      </PageContainer>
    );
  }

  if (noSelectedSeason && outletContext?.activeSeasonError) {
    return (
      <PageContainer variant="workspacePage">
        <Alert severity="error" action={<LoadRetryButton onClick={outletContext.reloadActiveSeason} />}>
          {outletContext.activeSeasonError}
        </Alert>
      </PageContainer>
    );
  }

  return (
    <PageContainer variant="workspacePage">
      {(error || projectionFailed) && <Alert severity="error" sx={{ mb: 2 }}>{error ?? t('ganttChart:errors.load')}</Alert>}

        {(!hasCalendarRequirements || showEmptyCapacity) && (
          <PageSurface variant="fullWorkspace" sx={{ mt: 0.5 }}>
          <Box className="gantt-container-wrapper" sx={{ width: '100%', minWidth: 0, overflow: 'hidden', mt: 2, border: '1px solid', borderColor: 'surface.surfaceSoftBorder', borderRadius: 2, bgcolor: 'surface.surfaceBackground' }}>
            <Box sx={{ p: 2 }}>
              <EmptyStateCard
                title={seasonSetup?.title ?? t(requirementEmptyStateTitleKey)}
                description={seasonSetup?.description ?? t(requirementEmptyStateDescriptionKey)}
                checklist={[
                  ...(firstMissingRequirement === 'beds' ? [{ label: t('ganttChart:requirements.bed.label'), done: false, missingLabel: t('ganttChart:requirements.bed.missing') }] : []),
                  ...(firstMissingRequirement === 'crops' ? [{ label: t('ganttChart:requirements.crop.label'), done: false, missingLabel: t('ganttChart:requirements.crop.missing') }] : []),
                ]}
                actions={seasonSetup?.actions ?? requirementActions}
                supplement={firstMissingRequirement === 'plans' && canShowUtilization && !showBedCapacity
                  ? utilizationCheckbox : undefined}
              />
            </Box>
          </Box>
          </PageSurface>
        )}
        {hasCalendarRequirements && (
          <PageSurface variant="fullWorkspace" sx={{ mt: 0.5 }}>
          {calendarMode === 'occupancy' && (
            <Box
              data-testid="occupancy-tree-filters"
              sx={{
                mb: { xs: 0, md: 1.5 },
              }}
            >
              {useMobileFilterLayout ? (
                <OccupancyMobileFilterBar
                  searchExpanded={Boolean(mobileSearchOpen || activeSearchText)}
                  searchText={occupancySearchText}
                  onSearchTextChange={setOccupancySearchText}
                  searchInputRef={searchInputRef}
                  onClearSearch={clearActiveSearch}
                  onOpenSearch={() => setMobileSearchOpen(true)}
                  activeFilterCount={activeHierarchyFilterCount}
                  filters={occupancyFilters}
                  onReset={resetOccupancyHierarchyFilters}
                />
              ) : (
                <OccupancyFilterRow
                  searchText={occupancySearchText}
                  onSearchTextChange={setOccupancySearchText}
                  searchInputRef={searchInputRef}
                  {...occupancyFilters}
                />
              )}
            </Box>
          )}
          {calendarMode === 'seedlings' && (
            <SeedlingFilters
              useMobileLayout={useMobileFilterLayout}
              searchExpanded={Boolean(mobileSearchOpen || activeSearchText)}
              searchText={seedlingSearchText}
              onSearchTextChange={setSeedlingSearchText}
              searchInputRef={searchInputRef}
              onClearSearch={clearActiveSearch}
              onOpenSearch={() => setMobileSearchOpen(true)}
            />
          )}
          {calendarMode === 'seedlings' && (
            <>
              {seedlingSearchHasNoMatch ? (
                <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 0.75, px: { xs: 1, md: 0 } }}>
                  {t('ganttChart:seedlings.noMatches')}
                </Typography>
              ) : null}
              {omittedSeedlingPlans.length > 0 ? (
                <PropagationOmissionNotice omitted={omittedSeedlingPlans} />
              ) : null}
              {hidesSeedlingCalendar && !seedlingSearchHasNoMatch ? (
                <Box sx={{ mt: { xs: 0.75, md: 2 } }}>
                  <EmptyStateCard
                    title={t('ganttChart:seedlings.emptyState.title')}
                    description={t('ganttChart:seedlings.emptyState.description')}
                  />
                </Box>
              ) : null}
            </>
          )}
          {!hidesSeedlingCalendar && (
          <Box
            className={`gantt-container-wrapper gantt-container-wrapper--${calendarMode}`}
            sx={{
              '--rmg-left-column-overlay': `${ganttSidebarResizeHandleHitboxWidth / 2}px`,
              width: '100%',
              minWidth: 0,
              overflow: 'hidden',
              mt: { xs: 0.75, md: 2 },
              border: '1px solid',
              borderColor: 'surface.surfaceSoftBorder',
              borderRadius: 2,
              bgcolor: 'surface.surfaceBackground',
              // The harvest a follow-up crop cuts short (docs/bed-occupancy.md).
              '& .rmg-task-faded-tail': {
                backgroundImage: `repeating-linear-gradient(135deg, ${alpha(theme.palette.background.paper, 0.6)} 0 ${theme.spacing(0.5)}, transparent ${theme.spacing(0.5)} ${theme.spacing(1)})`,
              },
              // A move beyond the bed's free area (#1519); the drag tooltip names the shortage.
              '& .rmg-task-item[data-conflict="true"]': {
                outline: '2px solid',
                outlineColor: 'error.main',
                outlineOffset: 1,
              },
              '& .rmg-task-group-tree-row[data-clickable="true"]:hover': {
                bgcolor: 'action.hover',
              },
              '& .rmg-task-group-tree-row:focus-visible': {
                outline: '2px solid',
                outlineColor: 'primary.main',
                outlineOffset: -2,
              },
            }}
          >
            <Box
              ref={handleGanttResizeBoundaryRef}
              sx={{
                position: 'relative',
              }}
            >
              <Box
                ref={ganttViewportRef}
                data-testid="gantt-virtual-viewport"
                onScroll={(event) => {
                  if (!useWindowedGanttRows) {
                    return;
                  }
                  const nextScrollTop = event.currentTarget.scrollTop;
                  setGanttScrollTop(nextScrollTop);
                  storeGanttState(ganttStateStorageKey, {
                    calendarMode,
                    timelineViewMode,
                    rowScrollTop: nextScrollTop,
                  });
                }}
                sx={{
                  position: 'relative',
                  maxHeight: { xs: 'none', md: ganttMaxHeightPx ? `${ganttMaxHeightPx}px` : 'none' },
                  overflowY: { xs: 'visible', md: 'auto' },
                  overflowX: 'hidden',
                  overscrollBehavior: { xs: 'auto', md: 'contain' },
                }}
              >
                {isGanttRenderWindowVirtualized ? (
                  // The rendered window starts up to GANTT_OVERSCAN_ROWS rows
                  // above the visible ones, so it is placed at that first row's
                  // offset, not at the scroll position: pinning it to scrollTop
                  // froze the content while scrolling and then made it jump by
                  // whole rows, and leaving the header out of the total height
                  // cut off the last row (#906).
                  <Box sx={{ height: renderWindow.totalHeight + ganttChartHeaderHeight, position: 'relative' }}>
                    <Box
                      ref={ganttWindowedChartRef}
                      sx={{
                        position: 'absolute',
                        top: renderWindow.startOffset,
                        left: 0,
                        right: 0,
                      }}
                    >
                      {calendarGanttChart}
                    </Box>
                  </Box>
                ) : calendarGanttChart}
              </Box>
              {ganttResizeHandleTop !== null ? (
                <Box
                  component="div"
                  role="separator"
                  tabIndex={0}
                  aria-orientation="vertical"
                  aria-label={t('ganttChart:sidebar.resizeHandle')}
                  aria-valuemin={activeGanttLeftColumnMinWidth}
                  aria-valuemax={activeGanttLeftColumnMaxWidth}
                  aria-valuenow={activeGanttLeftColumnWidth}
                  data-resizing={isResizingGanttSidebar ? 'true' : undefined}
                  onPointerDown={handleGanttSidebarResizeStart}
                  onKeyDown={handleGanttSidebarResizeKeyDown}
                  sx={{
                    position: 'absolute',
                    top: `${ganttResizeHandleTop}px`,
                    bottom: 0,
                    left: `${activeGanttLeftColumnWidth - ganttSidebarResizeHandleHitboxWidth / 2}px`,
                    zIndex: 360,
                    width: ganttSidebarResizeHandleHitboxWidth,
                    appearance: 'none',
                    p: 0,
                    m: 0,
                    border: 0,
                    borderRadius: 0,
                    bgcolor: 'transparent !important',
                    background: 'transparent !important',
                    boxShadow: 'none',
                    cursor: { xs: 'default', md: 'col-resize' },
                    touchAction: 'none',
                    WebkitTapHighlightColor: 'transparent',
                    '&, &:hover, &:active, &[data-resizing="true"]': {
                      bgcolor: 'transparent !important',
                      background: 'transparent !important',
                    },
                    '&:hover .GanttSidebarResizeHandle-line, &:focus-visible .GanttSidebarResizeHandle-line, &[data-resizing="true"] .GanttSidebarResizeHandle-line': {
                      width: '2px',
                      bgcolor: 'text.secondary',
                      opacity: 1,
                    },
                    '&:hover .GanttSidebarResizeHandle-grip, &:focus-visible .GanttSidebarResizeHandle-grip, &[data-resizing="true"] .GanttSidebarResizeHandle-grip': {
                      opacity: 1,
                    },
                    '&:focus-visible': {
                      outline: '2px solid',
                      outlineColor: 'primary.main',
                      outlineOffset: -2,
                    },
                  }}
                >
                  <Box
                    className="GanttSidebarResizeHandle-line"
                    data-testid="gantt-sidebar-resize-line"
                    sx={{
                      position: 'absolute',
                      top: 0,
                      bottom: 0,
                      left: '50%',
                      width: isResizingGanttSidebar ? '2px' : '1px',
                      transform: 'translateX(-50%)',
                      bgcolor: isResizingGanttSidebar ? 'text.secondary' : 'divider',
                      opacity: isResizingGanttSidebar ? 1 : 0.7,
                      pointerEvents: 'none',
                      transition: 'background-color 120ms ease, opacity 120ms ease, width 120ms ease',
                    }}
                  />
                  <Box
                    className="GanttSidebarResizeHandle-grip"
                    data-testid="gantt-sidebar-resize-grip"
                    aria-hidden="true"
                    sx={{
                      position: 'absolute',
                      top: '50%',
                      left: '50%',
                      display: { xs: 'none', md: 'flex' },
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 16,
                      height: 24,
                      transform: 'translate(-50%, -50%)',
                      color: 'text.secondary',
                      opacity: isResizingGanttSidebar ? 1 : 0,
                      pointerEvents: 'none',
                      transition: 'opacity 120ms ease',
                    }}
                  >
                    <DragIndicatorIcon sx={{ fontSize: 16 }} />
                  </Box>
                </Box>
              ) : null}
            </Box>
          </Box>
          )}
          </PageSurface>
        )}

      <CustomContextMenu
        open={contextMenuState !== null}
        onClose={closeContextMenu}
        mouseX={contextMenuState?.mouseX}
        mouseY={contextMenuState?.mouseY}
      >
        {renderGroupedContextMenuActions(contextMenuActions, (action) => (
          <MenuItem
            key={action.id}
            onClick={() => {
              closeContextMenu();
              action.onClick();
            }}
            sx={{ color: action.group === 'danger' ? 'error.main' : undefined }}
          >
            {action.label}
          </MenuItem>
        ))}
      </CustomContextMenu>
      <Box role="status" aria-live="polite" sx={visuallyHidden}>{dragConflict?.label ?? ''}</Box>
      {calendarMoveCapacity.dialog}
      {selectedCapacity && capacityDetails && (
        <BedCapacityDetails
          timeline={selectedCapacity}
          selectedDay={capacityDetails.selectedDay}
          onClose={() => setCapacityDetails(null)}
        />
      )}
    </PageContainer>
  );
}

export default GanttChartPage;
