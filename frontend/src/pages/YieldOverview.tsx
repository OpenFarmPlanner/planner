import { loadRetryAlertSx } from '../components/loadRetryStyles';
import LoadRetryButton from "../components/LoadRetryButton";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import AddIcon from "@mui/icons-material/Add";
import { useOutletContext } from "react-router";
import { useTheme } from '@mui/material/styles';
import {
  Alert,
  Box,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import {
  plantingPlanAPI,
  yieldCalendarAPI,
  type PlantingPlan,
} from "../api/api";
import type {
  YieldCalendarForecast,
  YieldForecastExcludedPlan,
  YieldForecastQuery,
  YieldGrowingAreaOptions,
} from "../api/types";
import PageContainer from "../components/layout/PageContainer";
import PageSurface from "../components/layout/PageSurface";
import EmptyStateCard from "../components/project/EmptyStateCard";
import ProjectRequiredState from "../components/project/ProjectRequiredState";
import { useTopbarWorkspaceControls } from "../hooks/useTopbarWorkspaceControls";
import { useProjectRequirement } from "../hooks/useProjectRequirement";
import { useTranslation } from "../i18n";
import type { RootLayoutOutletContext } from "../navigation/topbarTypes";
import { YieldFilterBar } from "./YieldFilterBar";
import { YieldForecastWarning } from "./YieldForecastWarning";
import { YieldDistributionChart } from "./YieldDistributionChart";
import type { ChartPeriod } from "./yieldOverviewUtils";
import {
  buildForecastCropIndex,
  projectForecastWeeks,
  type YieldForecastGrouping,
} from './yieldForecastGrouping';
import {
  DEFAULT_YIELD_FORECAST_FILTERS,
  collectForecastTags,
  countActiveForecastFilters,
  effectiveForecastFilters,
  forecastCropMatchesFilters,
  forecastQuery,
  resetForecastFilters,
  type YieldForecastFilters,
} from './yieldForecastFilters';
import { segmentedToggleButtonGroupSx, segmentedToggleButtonSx } from "../components/buttons/segmentedControlStyles";
import { YieldSeasonComparison } from "./YieldSeasonComparison";
import { DEFAULT_YIELD_COMPARISON_FILTERS } from "./yieldComparisonFilters";
import { projectViewStateKey, readStoredViewState, writeStoredViewState } from "../utils/viewStateStorage";
import appTheme from '../theme';

const EMPTY_FORECAST: YieldCalendarForecast = { weeks: [], incomplete_plans: [] };
const EMPTY_AREAS: YieldGrowingAreaOptions = { locations: [], fields: [], beds: [] };
type YieldView = 'calendar' | 'comparison';
const YIELD_OVERVIEW_VIEW_STATE_PREFIX = 'yieldOverview.viewState';

interface StoredYieldOverviewViewState {
  view?: YieldView;
  grouping?: YieldForecastGrouping;
  period?: ChartPeriod;
}

const validateYieldViewState = (value: unknown): StoredYieldOverviewViewState | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  const view: YieldView | undefined = raw.view === 'calendar' || raw.view === 'comparison' ? raw.view : undefined;
  const grouping: YieldForecastGrouping | undefined = raw.grouping === 'crop' || raw.grouping === 'variety'
    ? raw.grouping
    : undefined;
  const period: ChartPeriod | undefined = raw.period === 'week' || raw.period === 'month' ? raw.period : undefined;
  return { view, grouping, period };
};

const readYieldViewState = (key: string | undefined): Required<StoredYieldOverviewViewState> => {
  const stored = readStoredViewState(key, validateYieldViewState);
  return {
    view: stored?.view ?? 'calendar',
    grouping: stored?.grouping ?? 'crop',
    period: stored?.period ?? 'week',
  };
};

type CropFilterPart = Pick<YieldForecastFilters, 'cropIds' | 'varietyIds' | 'tags'>;
type ScopeFilterPart = Omit<YieldForecastFilters, keyof CropFilterPart>;
type LoadResult<T> = { key: string; data: T } | { key: string; error: true };

const cropFilterPart = ({ cropIds, varietyIds, tags }: YieldForecastFilters): CropFilterPart => (
  { cropIds, varietyIds, tags }
);
const scopeFilterPart = (filters: YieldForecastFilters): ScopeFilterPart => ({
  locationId: filters.locationId,
  fieldId: filters.fieldId,
  bedId: filters.bedId,
  startDate: filters.startDate,
  endDate: filters.endDate,
});

export default function YieldOverviewPage() {
  const { t, i18n } = useTranslation("yieldOverview");
  const theme = useTheme();
  const varietySeries = theme.palette.chart?.varietySeries ?? appTheme.palette.chart.varietySeries;
  const seriesColors = varietySeries[theme.palette.mode];
  const { activeProjectId, shouldShowProjectRequiredState, missingProjectReason } =
    useProjectRequirement();
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const activeSeason = outletContext?.activeSeason ?? null;
  const scope = `${activeProjectId ?? ''}:${activeSeason?.id ?? ''}`;
  const viewStateKey = projectViewStateKey(YIELD_OVERVIEW_VIEW_STATE_PREFIX, activeProjectId);
  const [viewState, setViewState] = useState<{ key: string | undefined; value: Required<StoredYieldOverviewViewState> }>(
    () => ({ key: viewStateKey, value: readYieldViewState(viewStateKey) }),
  );
  if (viewState.key !== viewStateKey) {
    setViewState({ key: viewStateKey, value: readYieldViewState(viewStateKey) });
  }
  const { view, grouping, period } = viewState.value;
  const updateViewState = useCallback((patch: Partial<Required<StoredYieldOverviewViewState>>) => {
    setViewState((current) => {
      const base = current.key === viewStateKey ? current.value : readYieldViewState(viewStateKey);
      const next = { ...base, ...patch };
      writeStoredViewState(viewStateKey, next);
      return { key: viewStateKey, value: next };
    });
  }, [viewStateKey]);
  const setView = useCallback((next: YieldView) => updateViewState({ view: next }), [updateViewState]);
  const setGrouping = useCallback((next: YieldForecastGrouping) => updateViewState({ grouping: next }), [updateViewState]);
  const setPeriod = useCallback((next: ChartPeriod) => updateViewState({ period: next }), [updateViewState]);
  // Crop, variety and tag selections follow the project; area and harvest
  // dates belong to one season and start over in another.
  const [cropFilterState, setCropFilterState] = useState({
    projectId: activeProjectId, filters: cropFilterPart(DEFAULT_YIELD_FORECAST_FILTERS),
  });
  const [scopeFilterState, setScopeFilterState] = useState({
    scope, filters: scopeFilterPart(DEFAULT_YIELD_FORECAST_FILTERS),
  });
  const [comparisonFilterState, setComparisonFilterState] = useState({
    projectId: activeProjectId, filters: DEFAULT_YIELD_COMPARISON_FILTERS,
  });
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [plansResult, setPlansResult] = useState<LoadResult<PlantingPlan[]>>();
  const [forecastResult, setForecastResult] = useState<LoadResult<YieldCalendarForecast>>();
  // The last forecast of this scope supplies the filter choices while a
  // filtered forecast reloads, so the filter bar stays in place.
  const [catalog, setCatalog] = useState<{ scope: string; data: YieldCalendarForecast }>();

  const storedFilters = useMemo((): YieldForecastFilters => ({
    ...DEFAULT_YIELD_FORECAST_FILTERS,
    ...(cropFilterState.projectId === activeProjectId ? cropFilterState.filters : {}),
    ...(scopeFilterState.scope === scope ? scopeFilterState.filters : {}),
  }), [activeProjectId, cropFilterState, scope, scopeFilterState]);
  const catalogData = catalog?.scope === scope ? catalog.data : undefined;
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const { crops, varieties, byId } = useMemo(() => buildForecastCropIndex(
    catalogData ?? EMPTY_FORECAST, locale, (crop) => t('filters.generalVariety', { crop }), seriesColors,
  ), [catalogData, locale, seriesColors, t]);
  const tags = useMemo(() => collectForecastTags(varieties, locale), [varieties, locale]);
  const areas = catalogData?.growing_areas ?? EMPTY_AREAS;
  const filters = useMemo(() => (catalogData
    ? effectiveForecastFilters(storedFilters, { crops, varieties, tags }, catalogData.growing_areas)
    : storedFilters), [catalogData, crops, storedFilters, tags, varieties]);
  const query = forecastQuery(filters, activeSeason);
  const queryKey = JSON.stringify(query);
  const plansKey = `${scope}|${retryAttempt}`;
  const forecastKey = `${scope}|${queryKey}|${retryAttempt}`;

  const setFilters = (next: YieldForecastFilters) => {
    setCropFilterState({ projectId: activeProjectId, filters: cropFilterPart(next) });
    setScopeFilterState({ scope, filters: scopeFilterPart(next) });
  };

  useEffect(() => {
    if (shouldShowProjectRequiredState) return undefined;
    // React 18 StrictMode double-invokes this effect in dev; the flag keeps a
    // slower, stale response from overwriting the newer one.
    let ignore = false;
    plantingPlanAPI.listAll().then(response => {
      if (!ignore) setPlansResult({ key: plansKey, data: response.results });
    }).catch((err: unknown) => {
      if (ignore) return;
      console.error("Error fetching yield overview data:", err);
      setPlansResult({ key: plansKey, error: true });
    });
    return () => { ignore = true; };
  }, [plansKey, shouldShowProjectRequiredState]);

  useEffect(() => {
    if (shouldShowProjectRequiredState) return undefined;
    const controller = new AbortController();
    const request = JSON.parse(queryKey) as YieldForecastQuery;
    yieldCalendarAPI.forecast(request, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      setForecastResult({ key: forecastKey, data });
      setCatalog({ scope, data });
    }).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      console.error("Error fetching yield overview data:", err);
      setForecastResult({ key: forecastKey, error: true });
    });
    return () => controller.abort();
  }, [forecastKey, queryKey, scope, shouldShowProjectRequiredState]);

  const currentPlans = plansResult?.key === plansKey ? plansResult : undefined;
  const currentForecast = forecastResult?.key === forecastKey ? forecastResult : undefined;
  // Without a project there is nothing to fetch, so the page is neither
  // loading nor in error.
  const loadFailed = Boolean((currentPlans && 'error' in currentPlans)
    || (currentForecast && 'error' in currentForecast));
  const error = shouldShowProjectRequiredState || !loadFailed ? null : t("errors.load");
  const loading = !shouldShowProjectRequiredState && !error && (!currentPlans || !catalogData);
  const refreshing = !loading && !error && !currentForecast;
  const forecast = currentForecast && 'data' in currentForecast ? currentForecast.data : catalogData ?? EMPTY_FORECAST;
  const plantingPlans = currentPlans && 'data' in currentPlans ? currentPlans.data : [];
  const { weeks: weeklyYield, incomplete_plans: incompletePlans } = forecast;
  const matchesCrop = (cropId: number) => forecastCropMatchesFilters(cropId, byId, filters);
  const forecastWeeks = useMemo(() => projectForecastWeeks(
    weeklyYield, byId, grouping, cropId => forecastCropMatchesFilters(cropId, byId, filters),
  ), [weeklyYield, byId, grouping, filters]);

  const viewControls = useMemo(() => shouldShowProjectRequiredState ? null : (
    <ToggleButtonGroup
      value={view}
      exclusive
      aria-label={t('comparison.view')}
      size="small"
      color="primary"
      sx={{ ...segmentedToggleButtonGroupSx, maxWidth: '100%' }}
      onChange={(_, next: YieldView | null) => {
        if (next !== null) setView(next);
      }}
    >
      <ToggleButton value="calendar" sx={{ ...segmentedToggleButtonSx, minHeight: 44, overflowWrap: 'anywhere' }}>
        {t('comparison.calendar')}
      </ToggleButton>
      <ToggleButton value="comparison" sx={{ ...segmentedToggleButtonSx, minHeight: 44, overflowWrap: 'anywhere' }}>
        {t('comparison.seasons')}
      </ToggleButton>
    </ToggleButtonGroup>
  ), [setView, shouldShowProjectRequiredState, t, view]);
  useTopbarWorkspaceControls(outletContext?.setTopbarWorkspaceControls, viewControls);

  if (shouldShowProjectRequiredState && missingProjectReason) {
    return (
      <PageContainer variant="workspacePage" mobileInset>
        <PageSurface variant="fullWorkspace">
          <ProjectRequiredState reason={missingProjectReason} />
        </PageSurface>
      </PageContainer>
    );
  }

  const hasYieldData = forecastWeeks.some(week => week.crops.length > 0);
  const hasRelevantPlans = plantingPlans.length > 0 || weeklyYield.length > 0 || incompletePlans.length > 0
    || (catalogData?.crop_groups?.length ?? 0) > 0;
  const visibleIncompletePlans = incompletePlans.filter(plan =>
    // Older responses omitted crop_id. Keep those warnings visible.
    plan.crop_id === undefined || forecastCropMatchesFilters(plan.crop_id, byId, filters));
  const matchingForecastPlans = (forecast.forecast_plans ?? []).filter(plan => matchesCrop(plan.crop_id));
  const excludedPlans = (forecast.excluded_plans ?? [])
    .filter(plan => forecastCropMatchesFilters(plan.crop_id, byId, filters));
  const excludedCount = (reason: YieldForecastExcludedPlan['reason']) =>
    excludedPlans.filter(plan => plan.reason === reason).length;
  const hasDataFilters = countActiveForecastFilters(filters) > 0;
  const resetFilters = () => setFilters(resetForecastFilters());

  const emptyForecast = (): ReactNode => {
    if (matchingForecastPlans.length > 0) {
      return <EmptyStateCard title={t('empty.zeroYieldTitle')} description={t('empty.zeroYieldDescription')}
        containerSx={{ maxWidth: "none", mb: 0 }} />;
    }
    if (visibleIncompletePlans.length === 0 && hasDataFilters) {
      return <EmptyStateCard title={t('empty.noMatchingPlansTitle')}
        description={t('empty.noMatchingPlansDescription')}
        actions={[{ label: t('filters.resetFilters'), onClick: resetFilters }]}
        containerSx={{ maxWidth: "none", mb: 0 }} />;
    }
    return (
      <EmptyStateCard
        title={t(hasDataFilters || weeklyYield.length ? 'empty.noYieldForSelection' : 'empty.noYieldTitle')}
        description={t("empty.noYieldDescription")}
        actions={[{ label: t("empty.openPlansAction"), to: "/app/planting-plans" }]}
        containerSx={{ maxWidth: "none", mb: 0 }}
      />
    );
  };

  const results = refreshing ? (
    <Typography variant="body1" role="status">{t("loading")}</Typography>
  ) : !hasRelevantPlans ? (
    <EmptyStateCard
      title={t("empty.noPlansTitle")}
      description={t("empty.description")}
      actions={[
        {
          label: t("empty.createPlanAction"),
          to: "/app/planting-plans?create=true",
          icon: <AddIcon fontSize="small" />,
        },
      ]}
      containerSx={{ maxWidth: "none", mb: 0 }}
    />
  ) : hasYieldData ? (
    <YieldDistributionChart
      weeklyYield={forecastWeeks}
      filterKey={`${grouping}:${JSON.stringify(filters)}`}
      showBreakdown={grouping === 'variety'}
      period={period}
      activeSeason={activeSeason}
      rangeStart={query.startDate}
    />
  ) : emptyForecast();

  const calendar = loading ? (
    <Typography variant="body1" role="status">{t("loading")}</Typography>
  ) : error ? (
    <Alert severity="error" sx={loadRetryAlertSx}
      action={<LoadRetryButton onClick={() => setRetryAttempt(attempt => attempt + 1)} />}>
      {error}
    </Alert>
  ) : (
    <>
      <YieldFilterBar
        crops={crops}
        varieties={varieties}
        tags={tags}
        areas={areas}
        season={activeSeason}
        filters={filters}
        grouping={grouping}
        period={period}
        onFiltersChange={setFilters}
        onGroupingChange={setGrouping}
        onPeriodChange={setPeriod}
      >
        {!refreshing && visibleIncompletePlans.length > 0 && (
          <YieldForecastWarning plans={visibleIncompletePlans} />
        )}
      </YieldFilterBar>
      {!refreshing && (['unassigned', 'broader_area'] as const).some(reason => excludedCount(reason) > 0) && (
        <Alert severity="info" role="status">
          {(['unassigned', 'broader_area'] as const).filter(reason => excludedCount(reason) > 0).map(reason => (
            <Box key={reason} component="span" sx={{ display: 'block' }}>
              {t(reason === 'unassigned' ? 'scope.excludedUnassigned' : 'scope.excludedBroaderArea', {
                count: excludedCount(reason),
              })}
            </Box>
          ))}
        </Alert>
      )}
      {results}
    </>
  );

  return (
    <PageContainer variant="workspacePage" mobileInset>
      <PageSurface variant="fullWorkspace">
        <Stack spacing={{ xs: 1.5, sm: 2 }}>
          {view === 'comparison' ? (
            <YieldSeasonComparison key={activeProjectId}
              projectId={activeProjectId}
              filters={comparisonFilterState.projectId === activeProjectId
                ? comparisonFilterState.filters : DEFAULT_YIELD_COMPARISON_FILTERS}
              onFiltersChange={filters => setComparisonFilterState({ projectId: activeProjectId, filters })} />
          ) : calendar}
        </Stack>
      </PageSurface>
    </PageContainer>
  );
}
