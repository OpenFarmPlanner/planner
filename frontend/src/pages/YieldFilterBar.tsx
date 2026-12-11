import { useId, useState, type ReactNode } from "react";
import FilterListIcon from '@mui/icons-material/FilterList';
import {
  Button,
  Divider,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import type { YieldGrowingAreaOptions } from "../api/types";
import {
  segmentedToggleButtonGroupSx,
  segmentedToggleButtonSx,
} from "../components/buttons/segmentedControlStyles";
import { ActiveFilterChips, type ActiveFilterChip } from "../components/filters/ActiveFilterChips";
import { CompactFilterButton } from "../components/filters/CompactFilterButton";
import { ResponsiveFilterSheet } from "../components/filters/ResponsiveFilterSheet";
import { useCompactMobileLayout } from "../hooks/useCompactMobileLayout";
import { useTranslation } from "../i18n";
import { formatSeasonPeriod } from "../seasons/formatSeasonDate";
import {
  ForecastAreaSelect,
  ForecastCropSelect,
  ForecastDateRange,
  ForecastTagSelect,
  ForecastVarietySelect,
} from "./YieldForecastFilterControls";
import {
  countActiveForecastFilters,
  hasForecastDateRange,
  resetForecastFilters,
  type ForecastSeasonBounds,
  type YieldForecastFilters,
} from "./yieldForecastFilters";
import type { ForecastVariety, YieldForecastGrouping } from './yieldForecastGrouping';
import type { ChartPeriod, YieldCropMeta } from "./yieldOverviewUtils";

interface YieldFilterBarProps {
  crops: YieldCropMeta[];
  varieties: ForecastVariety[];
  tags: string[];
  areas: YieldGrowingAreaOptions;
  season: ForecastSeasonBounds | null;
  /** The filters in effect: selections the choices no longer offer are already dropped. */
  filters: YieldForecastFilters;
  grouping: YieldForecastGrouping;
  period: ChartPeriod;
  onFiltersChange: (filters: YieldForecastFilters) => void;
  onGroupingChange: (grouping: YieldForecastGrouping) => void;
  onPeriodChange: (period: ChartPeriod) => void;
  children?: ReactNode;
}

const SHEET_FIELD_SX = { width: '100%', '& .MuiInputBase-root': { minHeight: 44 } } as const;
const INLINE_SELECT_SX = {
  flex: '1 1 10rem',
  maxWidth: { xs: '100%', sm: '15rem' },
  minWidth: 0,
  '& .MuiInputBase-root': { minHeight: 44 },
  '& .MuiSelect-select.MuiSelect-select': {
    whiteSpace: 'normal', overflowWrap: 'anywhere', textOverflow: 'clip',
  },
} as const;
const INLINE_AUTOCOMPLETE_SX = { flex: '2 1 12rem', maxWidth: { xs: '100%', sm: '22rem' }, minWidth: 0 } as const;

/** Filters outside the always visible crop and variety pickers. */
const advancedFilterCount = (filters: YieldForecastFilters): number =>
  countActiveForecastFilters({ ...filters, cropIds: [], varietyIds: [] });

function summarize(names: string[]): string {
  return names.length > 1 ? `${names[0]} (+${names.length - 1})` : names[0] ?? '';
}

function useActiveFilterChips(props: YieldFilterBarProps): {
  chips: ActiveFilterChip[];
  remove: (key: string) => void;
} {
  const { crops, varieties, areas, season, filters, onFiltersChange } = props;
  const { t, i18n } = useTranslation(['yieldOverview', 'plantingPlans', 'crops']);
  const chips: ActiveFilterChip[] = [];
  const add = (key: string, filterLabel: string, value: string | undefined) => {
    if (value) chips.push({ key, filterLabel, label: `${filterLabel}: ${value}` });
  };
  add('crops', t('filters.crop'), summarize(crops
    .filter(crop => filters.cropIds.includes(crop.id)).map(crop => crop.name)));
  add('varieties', t('filters.variety'), summarize(varieties
    .filter(variety => filters.varietyIds.includes(variety.id)).map(variety => variety.name)));
  add('tags', t('crops:filters.tag'), summarize(filters.tags));
  add('location', t('plantingPlans:columns.location'),
    areas.locations.find(location => location.id === filters.locationId)?.name);
  add('field', t('plantingPlans:columns.field'),
    areas.fields.find(field => field.id === filters.fieldId)?.name);
  add('bed', t('plantingPlans:columns.bed'), areas.beds.find(bed => bed.id === filters.bedId)?.name);
  if (hasForecastDateRange(filters) && season) {
    add('dates', t('filters.harvestPeriod'), formatSeasonPeriod(
      filters.startDate || season.start_date, filters.endDate || season.end_date,
      i18n.resolvedLanguage ?? i18n.language,
    ));
  }
  const remove = (key: string) => {
    const cleared: Record<string, Partial<YieldForecastFilters>> = {
      crops: { cropIds: [] },
      varieties: { varietyIds: [] },
      tags: { tags: [] },
      location: { locationId: null, fieldId: null, bedId: null },
      field: { fieldId: null, bedId: null },
      bed: { bedId: null },
      dates: { startDate: '', endDate: '' },
    };
    onFiltersChange({ ...filters, ...cleared[key] });
  };
  return { chips, remove };
}

function PeriodToggle({ period, onPeriodChange, compact }: {
  period: ChartPeriod;
  onPeriodChange: (period: ChartPeriod) => void;
  compact: boolean;
}) {
  const { t } = useTranslation('yieldOverview');
  const buttonSx = compact ? { ...segmentedToggleButtonSx, px: { xs: 1.25, sm: 1.5 } } : segmentedToggleButtonSx;
  return (
    <ToggleButtonGroup value={period} exclusive size="small" color="primary" aria-label={t('filters.period')}
      sx={{ ...segmentedToggleButtonGroupSx, minHeight: 44 }}
      onChange={(_, value: ChartPeriod | null) => { if (value !== null) onPeriodChange(value); }}>
      <ToggleButton value="week" sx={buttonSx}>{t('filters.week')}</ToggleButton>
      <ToggleButton value="month" sx={buttonSx}>{t('filters.month')}</ToggleButton>
    </ToggleButtonGroup>
  );
}

function GroupingToggle({ grouping, onGroupingChange, labelledBy, fullWidth }: {
  grouping: YieldForecastGrouping;
  onGroupingChange: (grouping: YieldForecastGrouping) => void;
  labelledBy?: string;
  fullWidth?: boolean;
}) {
  const { t } = useTranslation('yieldOverview');
  return (
    <ToggleButtonGroup fullWidth={fullWidth} value={grouping} exclusive size="small" color="primary"
      aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : t('filters.grouping')}
      sx={{ ...segmentedToggleButtonGroupSx, minHeight: 44 }}
      onChange={(_, value: YieldForecastGrouping | null) => { if (value) onGroupingChange(value); }}>
      <ToggleButton value="crop" sx={segmentedToggleButtonSx}>{t('filters.byCrop')}</ToggleButton>
      <ToggleButton value="variety" sx={segmentedToggleButtonSx}>{t('filters.byVariety')}</ToggleButton>
    </ToggleButtonGroup>
  );
}

function YieldMobileFilterToolbar(props: YieldFilterBarProps) {
  const {
    crops, varieties, tags, areas, season, filters, grouping, period,
    onFiltersChange, onGroupingChange, onPeriodChange, children,
  } = props;
  const { t } = useTranslation(["yieldOverview", "common"]);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const sheetId = useId();
  const filtersSectionId = useId();
  const groupingSectionId = useId();
  const { chips, remove } = useActiveFilterChips(props);

  // Grouping and Week/Month are display settings, not data filters.
  const activeDataFilterCount = countActiveForecastFilters(filters);
  const filterButtonLabel = activeDataFilterCount > 0
    ? t('filters.filterButtonWithCount', { count: activeDataFilterCount })
    : t('filters.filterButton');
  const resetFilters = () => onFiltersChange(resetForecastFilters());
  const controlProps = { filters, onChange: onFiltersChange, sx: SHEET_FIELD_SX };

  return (
    <Stack spacing={1} sx={{ width: '100%' }}>
      <Stack direction="row" spacing={1} useFlexGap
        sx={{ width: '100%', flexWrap: 'wrap', alignItems: 'center' }}>
        <CompactFilterButton
          label={filterButtonLabel}
          activeCount={activeDataFilterCount}
          open={filterSheetOpen}
          controlsId={sheetId}
          onClick={() => setFilterSheetOpen(true)}
        />
        <PeriodToggle period={period} onPeriodChange={onPeriodChange} compact />
        {children}
      </Stack>

      <ActiveFilterChips
        chips={chips}
        scrollable
        onRemove={remove}
        onResetAll={resetFilters}
        groupAriaLabel={t('filters.activeFiltersAria')}
        resetAllLabel={t('filters.resetFilters')}
        removeAriaLabel={filter => t('filters.removeFilterAria', { filter })}
      />

      <ResponsiveFilterSheet
        id={sheetId}
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        title={t('filters.sheetTitle')}
        historyKey="yieldForecastFilterSheet"
        onReset={resetFilters}
        resetLabel={t('filters.resetFilters')}
        canReset={activeDataFilterCount > 0}
        doneLabel={t('common:actions.close')}
      >
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Stack spacing={1.5} role="group" aria-labelledby={filtersSectionId}>
            <Typography id={filtersSectionId} variant="subtitle2" component="h3" color="text.secondary">
              {t('filters.sectionFilters')}
            </Typography>
            <ForecastCropSelect {...controlProps} crops={crops} varieties={varieties} limitTags={2} />
            <ForecastVarietySelect {...controlProps} varieties={varieties} limitTags={2} />
            {tags.length > 0 && <ForecastTagSelect {...controlProps} tags={tags} />}
            <ForecastAreaSelect {...controlProps} areas={areas} level="location" />
            <ForecastAreaSelect {...controlProps} areas={areas} level="field" />
            <ForecastAreaSelect {...controlProps} areas={areas} level="bed" />
            <ForecastDateRange {...controlProps} season={season} />
          </Stack>

          <Divider />

          <Stack spacing={1}>
            <Typography id={groupingSectionId} variant="subtitle2" component="h3" color="text.secondary">
              {t('filters.grouping')}
            </Typography>
            <GroupingToggle grouping={grouping} onGroupingChange={onGroupingChange}
              labelledBy={groupingSectionId} fullWidth />
          </Stack>
        </Stack>
      </ResponsiveFilterSheet>
    </Stack>
  );
}

export function YieldFilterBar(props: YieldFilterBarProps) {
  const {
    crops, varieties, tags, areas, season, filters, grouping, period,
    onFiltersChange, onGroupingChange, onPeriodChange, children,
  } = props;
  const { t } = useTranslation("yieldOverview");
  const isCompact = useCompactMobileLayout();
  const advancedId = useId();
  const advancedCount = advancedFilterCount(filters);
  const [advancedOpen, setAdvancedOpen] = useState(advancedCount > 0);

  if (isCompact) {
    return <YieldMobileFilterToolbar {...props} />;
  }

  const controlProps = { filters, onChange: onFiltersChange };
  const label = (text: string) => (
    <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1 }}>{text}</Typography>
  );

  return (
    <Stack spacing={1} sx={{ width: '100%' }}>
      <Stack direction="row" spacing={1.5} useFlexGap
        sx={{ width: "100%", flexWrap: "wrap", alignItems: "flex-end" }}>
        <ForecastCropSelect {...controlProps} crops={crops} varieties={varieties} limitTags={1}
          sx={INLINE_AUTOCOMPLETE_SX} />
        <ForecastVarietySelect {...controlProps} varieties={varieties} limitTags={1}
          sx={INLINE_AUTOCOMPLETE_SX} />
        <Stack spacing={0.5} sx={{ maxWidth: '100%' }}>
          {label(t('filters.grouping'))}
          <GroupingToggle grouping={grouping} onGroupingChange={onGroupingChange} />
        </Stack>
        <Stack spacing={0.5}>
          {label(t('filters.period'))}
          <PeriodToggle period={period} onPeriodChange={onPeriodChange} compact={false} />
        </Stack>
        <Button startIcon={<FilterListIcon />} aria-expanded={advancedOpen} aria-controls={advancedId}
          variant={advancedCount > 0 ? 'outlined' : 'text'} sx={{ minHeight: 44 }}
          onClick={() => setAdvancedOpen(open => !open)}>
          {advancedCount > 0
            ? t('filters.moreFiltersWithCount', { count: advancedCount })
            : t('filters.moreFilters')}
        </Button>
        {countActiveForecastFilters(filters) > 0 && (
          <Button sx={{ minHeight: 44 }} onClick={() => onFiltersChange(resetForecastFilters())}>
            {t('filters.resetFilters')}
          </Button>
        )}
        {children}
      </Stack>
      <Stack id={advancedId} direction="row" spacing={1.5} useFlexGap
        sx={{ display: advancedOpen ? 'flex' : 'none', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {tags.length > 0 && <ForecastTagSelect {...controlProps} tags={tags} sx={INLINE_SELECT_SX} />}
        <ForecastAreaSelect {...controlProps} areas={areas} level="location" sx={INLINE_SELECT_SX} />
        <ForecastAreaSelect {...controlProps} areas={areas} level="field" sx={INLINE_SELECT_SX} />
        <ForecastAreaSelect {...controlProps} areas={areas} level="bed" sx={INLINE_SELECT_SX} />
        <ForecastDateRange {...controlProps} season={season}
          sx={{ flex: '2 1 18rem', maxWidth: { sm: '24rem' }, minWidth: 0 }} />
      </Stack>
    </Stack>
  );
}
