import { useId, useState, type ReactNode } from "react";
import {
  Divider,
  FormControl,
  MenuItem,
  Stack,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import {
  segmentedToggleButtonGroupSx,
  segmentedToggleButtonSx,
} from "../components/buttons/segmentedControlStyles";
import { ActiveFilterChips, type ActiveFilterChip } from "../components/filters/ActiveFilterChips";
import { CompactFilterButton } from "../components/filters/CompactFilterButton";
import { FilterSelectField } from "../components/filters/FilterSelectField";
import { ResponsiveFilterSheet } from "../components/filters/ResponsiveFilterSheet";
import { TypeaheadSelect as Select } from "../components/inputs/TypeaheadSelect";
import { useCompactMobileLayout } from "../hooks/useCompactMobileLayout";
import { useTranslation } from "../i18n";
import {
  ALL_CROPS,
  type ChartPeriod,
  type YieldCropMeta,
} from "./yieldOverviewUtils";
import type { YieldForecastGrouping } from './yieldForecastGrouping';

interface YieldFilterBarProps {
  crops: Pick<YieldCropMeta, 'id' | 'name'>[];
  selectedCropId: string;
  varieties: Pick<YieldCropMeta, 'id' | 'name'>[];
  selectedVarietyId: string;
  grouping: YieldForecastGrouping;
  period: ChartPeriod;
  onCropChange: (cropId: string) => void;
  onVarietyChange: (varietyId: string) => void;
  onGroupingChange: (grouping: YieldForecastGrouping) => void;
  onPeriodChange: (period: ChartPeriod) => void;
  onResetFilters: () => void;
  children?: ReactNode;
}

const SHEET_SELECT_SX = {
  width: '100%',
  '& .MuiInputBase-root': { minHeight: 44 },
} as const;

function YieldSeriesFilter({ id, label, allLabel, options, value, onChange }: {
  id: string;
  label: string;
  allLabel: string;
  options: Pick<YieldCropMeta, 'id' | 'name'>[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <Stack spacing={0.5} sx={{ width: { xs: '100%', sm: 'auto' }, minWidth: { sm: 220 }, maxWidth: '100%' }}>
      <Typography id={id} variant="caption" color="text.secondary" sx={{ lineHeight: 1 }}>
        {label}
      </Typography>
      <FormControl size="small" fullWidth>
        <Select fullWidth labelId={id} value={value} sx={{ minHeight: 44 }}
          onChange={event => onChange(String(event.target.value))}>
          <MenuItem value={ALL_CROPS}>{allLabel}</MenuItem>
          {options.map(option => (
            <MenuItem key={option.id} value={String(option.id)} sx={{ whiteSpace: 'normal' }}>
              {option.name}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
    </Stack>
  );
}

function YieldMobileFilterToolbar({
  crops,
  selectedCropId,
  varieties,
  selectedVarietyId,
  grouping,
  period,
  onCropChange,
  onVarietyChange,
  onGroupingChange,
  onPeriodChange,
  onResetFilters,
  children,
}: YieldFilterBarProps) {
  const { t } = useTranslation(["yieldOverview", "common"]);
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const sheetId = useId();
  const filtersSectionId = useId();
  const groupingSectionId = useId();

  // Grouping and Week/Month are display settings, not data filters.
  const activeDataFilterCount = (selectedCropId !== ALL_CROPS ? 1 : 0)
    + (selectedVarietyId !== ALL_CROPS ? 1 : 0);
  const filterButtonLabel = activeDataFilterCount > 0
    ? t('filters.filterButtonWithCount', { count: activeDataFilterCount })
    : t('filters.filterButton');

  const activeChips: ActiveFilterChip[] = [];
  if (selectedCropId !== ALL_CROPS) {
    const cropName = crops.find(crop => String(crop.id) === selectedCropId)?.name;
    if (cropName) {
      activeChips.push({
        key: 'crop',
        filterLabel: t('filters.crop'),
        label: `${t('filters.crop')}: ${cropName}`,
      });
    }
  }
  if (selectedVarietyId !== ALL_CROPS) {
    const varietyName = varieties.find(variety => String(variety.id) === selectedVarietyId)?.name;
    if (varietyName) {
      activeChips.push({
        key: 'variety',
        filterLabel: t('filters.variety'),
        label: `${t('filters.variety')}: ${varietyName}`,
      });
    }
  }

  return (
    <Stack spacing={1} sx={{ width: '100%' }}>
      <Stack
        direction="row"
        spacing={1}
        useFlexGap
        sx={{ width: '100%', flexWrap: 'wrap', alignItems: 'center' }}
      >
        <CompactFilterButton
          label={filterButtonLabel}
          activeCount={activeDataFilterCount}
          open={filterSheetOpen}
          controlsId={sheetId}
          onClick={() => setFilterSheetOpen(true)}
        />
        <ToggleButtonGroup
          value={period}
          exclusive
          size="small"
          color="primary"
          aria-label={t("filters.period")}
          sx={{ ...segmentedToggleButtonGroupSx, minHeight: 44 }}
          onChange={(_, value: ChartPeriod | null) => {
            if (value !== null) {
              onPeriodChange(value);
            }
          }}
        >
          <ToggleButton value="week" sx={{ ...segmentedToggleButtonSx, px: { xs: 1.25, sm: 1.5 } }}>
            {t("filters.week")}
          </ToggleButton>
          <ToggleButton value="month" sx={{ ...segmentedToggleButtonSx, px: { xs: 1.25, sm: 1.5 } }}>
            {t("filters.month")}
          </ToggleButton>
        </ToggleButtonGroup>
        {children}
      </Stack>

      <ActiveFilterChips
        chips={activeChips}
        scrollable
        onRemove={key => {
          if (key === 'crop') onCropChange(ALL_CROPS);
          if (key === 'variety') onVarietyChange(ALL_CROPS);
        }}
        onResetAll={onResetFilters}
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
        onReset={onResetFilters}
        resetLabel={t('filters.resetFilters')}
        canReset={activeDataFilterCount > 0}
        doneLabel={t('common:actions.close')}
      >
        <Stack spacing={2} sx={{ pt: 0.5 }}>
          <Stack spacing={1.5} role="group" aria-labelledby={filtersSectionId}>
            <Typography id={filtersSectionId} variant="subtitle2" component="h3" color="text.secondary">
              {t('filters.sectionFilters')}
            </Typography>
            <FilterSelectField
              id="yield-mobile-crop-filter"
              label={t('filters.crop')}
              value={selectedCropId}
              onChange={event => onCropChange(String(event.target.value))}
              sx={SHEET_SELECT_SX}
            >
              <MenuItem value={ALL_CROPS}>{t('filters.allCrops')}</MenuItem>
              {crops.map(option => (
                <MenuItem key={option.id} value={String(option.id)} sx={{ whiteSpace: 'normal' }}>
                  {option.name}
                </MenuItem>
              ))}
            </FilterSelectField>
            <FilterSelectField
              id="yield-mobile-variety-filter"
              label={t('filters.variety')}
              value={selectedVarietyId}
              onChange={event => onVarietyChange(String(event.target.value))}
              sx={SHEET_SELECT_SX}
            >
              <MenuItem value={ALL_CROPS}>{t('filters.allVarieties')}</MenuItem>
              {varieties.map(option => (
                <MenuItem key={option.id} value={String(option.id)} sx={{ whiteSpace: 'normal' }}>
                  {option.name}
                </MenuItem>
              ))}
            </FilterSelectField>
          </Stack>

          <Divider />

          <Stack spacing={1}>
            <Typography id={groupingSectionId} variant="subtitle2" component="h3" color="text.secondary">
              {t('filters.grouping')}
            </Typography>
            <ToggleButtonGroup
              fullWidth
              value={grouping}
              exclusive
              size="small"
              color="primary"
              aria-labelledby={groupingSectionId}
              sx={{ ...segmentedToggleButtonGroupSx, minHeight: 44 }}
              onChange={(_, value: YieldForecastGrouping | null) => {
                if (value) onGroupingChange(value);
              }}
            >
              <ToggleButton value="crop" sx={segmentedToggleButtonSx}>
                {t('filters.byCrop')}
              </ToggleButton>
              <ToggleButton value="variety" sx={segmentedToggleButtonSx}>
                {t('filters.byVariety')}
              </ToggleButton>
            </ToggleButtonGroup>
          </Stack>
        </Stack>
      </ResponsiveFilterSheet>
    </Stack>
  );
}

export function YieldFilterBar(props: YieldFilterBarProps) {
  const {
    crops,
    selectedCropId,
    varieties,
    selectedVarietyId,
    grouping,
    period,
    onCropChange,
    onVarietyChange,
    onGroupingChange,
    onPeriodChange,
    children,
  } = props;
  const { t } = useTranslation("yieldOverview");
  const isCompact = useCompactMobileLayout();

  if (isCompact) {
    return <YieldMobileFilterToolbar {...props} />;
  }

  return (
    <Stack
      direction="row"
      spacing={1.5}
      useFlexGap
      sx={{ width: "100%", flexWrap: "wrap", alignItems: "flex-end" }}
    >
      <YieldSeriesFilter id="yield-crop-filter-label" label={t('filters.crop')}
        allLabel={t('filters.allCrops')} options={crops} value={selectedCropId} onChange={onCropChange} />
      <YieldSeriesFilter id="yield-variety-filter-label" label={t('filters.variety')}
        allLabel={t('filters.allVarieties')} options={varieties} value={selectedVarietyId}
        onChange={onVarietyChange} />
      <Stack spacing={0.5} sx={{ maxWidth: '100%' }}>
        <Typography variant="caption" color="text.secondary" sx={{ lineHeight: 1 }}>
          {t('filters.grouping')}
        </Typography>
        <ToggleButtonGroup value={grouping} exclusive size="small" color="primary"
          aria-label={t('filters.grouping')} sx={{ ...segmentedToggleButtonGroupSx, minHeight: 44 }}
          onChange={(_, value: YieldForecastGrouping | null) => { if (value) onGroupingChange(value); }}>
          <ToggleButton value="crop" sx={segmentedToggleButtonSx}>{t('filters.byCrop')}</ToggleButton>
          <ToggleButton value="variety" sx={segmentedToggleButtonSx}>{t('filters.byVariety')}</ToggleButton>
        </ToggleButtonGroup>
      </Stack>

      <Stack spacing={0.5}>
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ lineHeight: 1 }}
        >
          {t("filters.period")}
        </Typography>
        <ToggleButtonGroup
          value={period}
          exclusive
          size="small"
          color="primary"
          aria-label={t("filters.period")}
          sx={{ ...segmentedToggleButtonGroupSx, minHeight: 44 }}
          onChange={(_, value: ChartPeriod | null) => {
            if (value !== null) {
              onPeriodChange(value);
            }
          }}
        >
          <ToggleButton value="week" sx={segmentedToggleButtonSx}>
            {t("filters.week")}
          </ToggleButton>
          <ToggleButton value="month" sx={segmentedToggleButtonSx}>
            {t("filters.month")}
          </ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      {children}
    </Stack>
  );
}
