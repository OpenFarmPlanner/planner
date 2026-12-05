import { useId } from 'react';
import { Box, MenuItem, Stack, Typography } from '@mui/material';
import type { SxProps, Theme } from '@mui/material';

import { useTranslation } from '../../../i18n';
import {
  DATE_FILTER_FIELDS,
  PLANTING_PLAN_SORT_KEYS,
  OCCUPANCY_FILTER_OPTIONS,
  ROTATION_FILTER_STATUSES,
  TIMING_FILTER_OPTIONS,
  withMonthRange,
  type MonthRange,
  type PlantingPlanSortKey,
} from '../../../pages/plantingPlanSearch';
import type { PlantingPlanSearchControls } from '../../../pages/usePlantingPlanSearch';
import { TypeaheadSelect } from '../../inputs/TypeaheadSelect';
import { MONTH_KEYS } from './months';
import { FilterChipGroup } from '../../filters/FilterChipGroup';
import { PLANTING_PATTERN_LABELS, type PlantingPattern } from '../../../planting-plans/plantingPattern';

interface PlantingPlanFilterFieldsProps {
  search: PlantingPlanSearchControls;
  /** The mobile sheet shows the sort order first; the desktop grid sorts by column. */
  showSort?: boolean;
}

const fieldLabelSx: SxProps<Theme> = { mb: 0.75, fontWeight: 600 };

interface MonthRangeFieldProps {
  label: string;
  range: MonthRange;
  onChange: (range: MonthRange) => void;
}

/** A month-from / month-to pair for one plan date (planting, harvest start, harvest end). */
function MonthRangeField({ label, range, onChange }: MonthRangeFieldProps) {
  const { t } = useTranslation(['plantingPlans', 'common']);
  const labelId = useId();
  const toMonth = (value: unknown): number | null => (typeof value === 'number' ? value : null);
  const renderMonth = (placeholder: string) => (value: number | '') => (value === '' ? (
    <Box component="span" sx={{ color: 'text.secondary' }}>{placeholder}</Box>
  ) : t(`common:months.${MONTH_KEYS[value - 1]}`));
  const monthItems = MONTH_KEYS.map((key, index) => (
    <MenuItem key={key} value={index + 1}>{t(`common:months.${key}`)}</MenuItem>
  ));
  const fromPlaceholder = t('plantingPlans:search.monthFrom');
  const toPlaceholder = t('plantingPlans:search.monthTo');

  return (
    <Box role="group" aria-labelledby={labelId}>
      <Typography id={labelId} variant="body2" component="div" sx={fieldLabelSx}>
        {label}
      </Typography>
      <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center' }}>
        <TypeaheadSelect<number | ''>
          size="small"
          displayEmpty
          value={range.from ?? ''}
          onChange={(event) => onChange({ ...range, from: toMonth(event.target.value) })}
          renderValue={renderMonth(fromPlaceholder)}
          labelId={labelId}
          sx={{ flex: '1 1 0', minWidth: 0 }}
        >
          <MenuItem value="">{fromPlaceholder}</MenuItem>
          {monthItems}
        </TypeaheadSelect>
        <Typography variant="body2" color="text.secondary">
          {t('plantingPlans:search.monthRangeSeparator')}
        </Typography>
        <TypeaheadSelect<number | ''>
          size="small"
          displayEmpty
          value={range.to ?? ''}
          onChange={(event) => onChange({ ...range, to: toMonth(event.target.value) })}
          renderValue={renderMonth(toPlaceholder)}
          labelId={labelId}
          sx={{ flex: '1 1 0', minWidth: 0 }}
        >
          <MenuItem value="">{toPlaceholder}</MenuItem>
          {monthItems}
        </TypeaheadSelect>
      </Stack>
    </Box>
  );
}

/**
 * Every filter field of the planting-plan search, shared by the desktop
 * filter popover and the mobile bottom sheet. Filters apply immediately.
 */
export function PlantingPlanFilterFields({ search, showSort = false }: PlantingPlanFilterFieldsProps) {
  const { t } = useTranslation(['plantingPlans', 'common', 'fields']);
  const sortLabelId = useId();
  const { filters, options, setFilters, setLocationIds } = search;

  return (
    <Stack spacing={2.5}>
      {showSort ? (
        <Box>
          <Typography id={sortLabelId} variant="body2" component="div" sx={fieldLabelSx}>
            {t('plantingPlans:search.fields.sort')}
          </Typography>
          <TypeaheadSelect<PlantingPlanSortKey>
            size="small"
            fullWidth
            value={search.sortKey}
            onChange={(event) => search.setSortKey(event.target.value as PlantingPlanSortKey)}
            labelId={sortLabelId}
          >
            {PLANTING_PLAN_SORT_KEYS.map((sortKey) => (
              <MenuItem key={sortKey} value={sortKey}>{t(`plantingPlans:search.sortOptions.${sortKey}`)}</MenuItem>
            ))}
          </TypeaheadSelect>
        </Box>
      ) : null}
      <FilterChipGroup
        label={t('plantingPlans:search.fields.location')}
        options={options.locations}
        selected={filters.locationIds}
        onChange={setLocationIds}
      />
      <FilterChipGroup
        label={t('plantingPlans:search.fields.field')}
        options={options.fields}
        selected={filters.fieldIds}
        onChange={(fieldIds) => setFilters({ ...filters, fieldIds })}
        hint={filters.locationIds.length === 0 ? t('plantingPlans:search.fieldHint') : undefined}
      />
      <FilterChipGroup
        label={t('plantingPlans:search.fields.cultivationType')}
        options={options.cultivationTypes}
        selected={filters.cultivationTypes}
        onChange={(cultivationTypes) => setFilters({ ...filters, cultivationTypes })}
      />
      <FilterChipGroup
        label={t('plantingPlans:search.fields.crop')}
        options={options.crops}
        selected={filters.cropKeys}
        onChange={(cropKeys) => setFilters({ ...filters, cropKeys })}
      />
      <FilterChipGroup<PlantingPattern>
        label={t('plantingPlans:columns.plantingPattern')}
        options={(Object.keys(PLANTING_PATTERN_LABELS) as PlantingPattern[]).map((value) => ({
          value,
          label: t(PLANTING_PATTERN_LABELS[value]),
        }))}
        selected={filters.plantingPatterns}
        onChange={(plantingPatterns) => setFilters({ ...filters, plantingPatterns })}
      />
      <FilterChipGroup
        label={t('plantingPlans:search.fields.rotation')}
        options={ROTATION_FILTER_STATUSES.map((status) => ({
          value: status,
          label: t(`plantingPlans:search.rotationOptions.${status}`),
        }))}
        selected={filters.rotationStatuses}
        onChange={(rotationStatuses) => setFilters({ ...filters, rotationStatuses })}
      />
      <FilterChipGroup
        label={t('plantingPlans:search.fields.occupancy')}
        options={OCCUPANCY_FILTER_OPTIONS.map((option) => ({
          value: option,
          label: t(`plantingPlans:search.occupancyOptions.${option}`),
        }))}
        selected={filters.occupancy}
        onChange={(occupancy) => setFilters({ ...filters, occupancy })}
      />
      <FilterChipGroup
        label={t('plantingPlans:search.fields.timing')}
        options={TIMING_FILTER_OPTIONS.map((option) => ({
          value: option,
          label: t(`plantingPlans:search.timingOptions.${option}`),
        }))}
        selected={filters.timing}
        onChange={(timing) => setFilters({ ...filters, timing })}
      />
      {DATE_FILTER_FIELDS.map((field) => (
        <MonthRangeField
          key={field}
          label={t(`plantingPlans:search.fields.${field}`)}
          range={filters.monthRanges[field]}
          onChange={(range) => setFilters(withMonthRange(filters, field, range))}
        />
      ))}
    </Stack>
  );
}
