import { useId } from 'react';
import {
  Autocomplete, Checkbox, FormHelperText, ListItemText, MenuItem, Stack, TextField,
} from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import type { YieldGrowingAreaOptions } from '../api/types';
import { FilterSelectField } from '../components/filters/FilterSelectField';
import { useTranslation } from '../i18n';
import { formatSeasonPeriod } from '../seasons/formatSeasonDate';
import { growingAreaChoices } from './growingAreaFilterChoices';
import {
  renderLimitedFilterTags,
  singleLineFilterAutocompleteSx,
} from './yieldFilterAutocomplete';
import {
  forecastCropTerms,
  forecastDateRangeError,
  forecastVarietyChoices,
  matchesForecastSearch,
  withForecastCrops,
  type ForecastSeasonBounds,
  type YieldForecastFilters,
} from './yieldForecastFilters';
import type { ForecastVariety } from './yieldForecastGrouping';
import type { YieldCropMeta } from './yieldOverviewUtils';

export interface ForecastFilterControlProps {
  filters: YieldForecastFilters;
  onChange: (filters: YieldForecastFilters) => void;
  sx?: SxProps<Theme>;
}

const readId = (value: string): number | null => (value === 'all' ? null : Number(value));
const autocompleteSx = {
  '& .MuiInputBase-root': { minHeight: 44 },
  ...singleLineFilterAutocompleteSx,
} as const;

export function ForecastCropSelect({ filters, onChange, sx, crops, varieties, limitTags }: ForecastFilterControlProps & {
  crops: YieldCropMeta[];
  varieties: ForecastVariety[];
  limitTags: number;
}) {
  const { t } = useTranslation('yieldOverview');
  const id = useId();
  const selected = crops.filter(crop => filters.cropIds.includes(crop.id));
  return (
    <Autocomplete
      id={id} multiple options={crops} value={selected} disableCloseOnSelect
      openOnFocus size="small" clearText={t('filters.clearCrops')}
      getOptionLabel={crop => crop.name} getOptionKey={crop => crop.id}
      isOptionEqualToValue={(crop, value) => crop.id === value.id}
      filterOptions={(options, { inputValue }) => options.filter(crop =>
        matchesForecastSearch(forecastCropTerms(crop.id, varieties), inputValue))}
      onChange={(_, next) => onChange(withForecastCrops(filters, next.map(crop => crop.id), varieties))}
      renderValue={renderLimitedFilterTags(limitTags, crop => crop.name)}
      renderInput={params => (
        <TextField {...params} label={t('filters.crop')}
          placeholder={selected.length === 0 ? t('filters.allCrops') : undefined}
          slotProps={{ ...params.slotProps, inputLabel: { ...params.slotProps.inputLabel, shrink: true } }} />
      )}
      sx={[autocompleteSx, ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
    />
  );
}

export function ForecastVarietySelect({ filters, onChange, sx, varieties, limitTags }: ForecastFilterControlProps & {
  varieties: ForecastVariety[];
  limitTags: number;
}) {
  const { t } = useTranslation('yieldOverview');
  const id = useId();
  const options = forecastVarietyChoices(varieties, filters.cropIds);
  const selected = options.filter(variety => filters.varietyIds.includes(variety.id));
  return (
    <Autocomplete
      id={id} multiple options={options} value={selected} disableCloseOnSelect
      openOnFocus size="small" clearText={t('filters.clearVarieties')}
      getOptionLabel={variety => variety.name} getOptionKey={variety => variety.id}
      isOptionEqualToValue={(variety, value) => variety.id === value.id}
      filterOptions={(items, { inputValue }) => items.filter(variety =>
        matchesForecastSearch(variety.terms, inputValue))}
      onChange={(_, next) => onChange({ ...filters, varietyIds: next.map(variety => variety.id) })}
      renderValue={renderLimitedFilterTags(limitTags, variety => variety.name)}
      renderInput={params => (
        <TextField {...params} label={t('filters.variety')}
          placeholder={selected.length === 0 ? t('filters.allVarieties') : undefined}
          slotProps={{ ...params.slotProps, inputLabel: { ...params.slotProps.inputLabel, shrink: true } }} />
      )}
      sx={[autocompleteSx, ...(Array.isArray(sx) ? sx : sx ? [sx] : [])]}
    />
  );
}

/** Multiple selection with AND semantics, the same control as the crop list's tag filter. */
export function ForecastTagSelect({ filters, onChange, sx, tags }: ForecastFilterControlProps & {
  tags: string[];
}) {
  const { t } = useTranslation(['yieldOverview', 'crops']);
  const id = useId();
  return (
    <FilterSelectField<string[]>
      id={`yield-forecast-tags-${id}`}
      label={t('crops:filters.tag')}
      multiple
      value={filters.tags}
      renderValue={selected => t('crops:filters.tagsSelected', { count: selected.length })}
      onChange={event => {
        const value = event.target.value;
        const next = typeof value === 'string' ? [value] : value;
        onChange({ ...filters, tags: next.includes('') ? [] : next });
      }}
      sx={sx}
    >
      <MenuItem value="">{t('crops:filters.clearSelection')}</MenuItem>
      {tags.map(tag => (
        <MenuItem key={tag} value={tag}>
          <Checkbox checked={filters.tags.includes(tag)} tabIndex={-1} size="small"
            slotProps={{ input: { 'aria-hidden': true } }} />
          <ListItemText primary={tag}
            slotProps={{ primary: { sx: { whiteSpace: 'normal', overflowWrap: 'anywhere' } } }} />
        </MenuItem>
      ))}
    </FilterSelectField>
  );
}

type AreaLevel = 'location' | 'field' | 'bed';

/** One level of the cascading Location → Parcel → Bed filter. */
export function ForecastAreaSelect({ filters, onChange, sx, areas, level }: ForecastFilterControlProps & {
  areas: YieldGrowingAreaOptions;
  level: AreaLevel;
}) {
  const { t } = useTranslation(['yieldOverview', 'plantingPlans', 'ganttChart']);
  const { fields, beds, fieldLabel, bedLabel } = growingAreaChoices(areas, filters);
  const config = {
    location: {
      label: t('plantingPlans:columns.location'), all: t('ganttChart:treeFilters.allLocations'),
      value: filters.locationId,
      options: areas.locations.map(location => ({ id: location.id, label: location.name })),
      change: (id: number | null) => ({ ...filters, locationId: id, fieldId: null, bedId: null }),
    },
    field: {
      label: t('plantingPlans:columns.field'), all: t('ganttChart:treeFilters.allFields'),
      value: filters.fieldId,
      options: fields.map(field => ({ id: field.id, label: fieldLabel(field) })),
      change: (id: number | null) => ({ ...filters, fieldId: id, bedId: null }),
    },
    bed: {
      label: t('plantingPlans:columns.bed'), all: t('filters.allBeds'),
      value: filters.bedId,
      options: beds.map(bed => ({ id: bed.id, label: bedLabel(bed) })),
      change: (id: number | null) => ({ ...filters, bedId: id }),
    },
  }[level];
  return (
    <TextField select size="small" label={config.label} value={config.value ?? 'all'} sx={sx}
      onChange={event => onChange(config.change(readId(event.target.value)))}>
      <MenuItem value="all">{config.all}</MenuItem>
      {config.options.map(option => (
        <MenuItem key={option.id} value={option.id} sx={{ whiteSpace: 'normal' }}>{option.label}</MenuItem>
      ))}
    </TextField>
  );
}

/** Harvest from/to within the season; empty ends mean the season's own bounds. */
export function ForecastDateRange({ filters, onChange, sx, season, fieldSx }: ForecastFilterControlProps & {
  season: ForecastSeasonBounds | null;
  fieldSx?: SxProps<Theme>;
}) {
  const { t, i18n } = useTranslation('yieldOverview');
  const error = forecastDateRangeError(filters, season);
  const helperId = useId();
  const helper = error === 'order'
    ? t('filters.invalidDateRange')
    : error === 'outsideSeason' && season
      ? t('filters.dateOutsideSeason', {
        period: formatSeasonPeriod(season.start_date, season.end_date, i18n.resolvedLanguage ?? i18n.language),
      })
      : null;
  const bounds = season ? { min: season.start_date, max: season.end_date } : {};
  const dateField = (key: 'startDate' | 'endDate', label: string) => (
    <TextField type="date" size="small" label={label} value={filters[key]} error={error !== null}
      onChange={event => onChange({ ...filters, [key]: event.target.value })}
      slotProps={{
        inputLabel: { shrink: true },
        htmlInput: { ...bounds, 'aria-describedby': helper ? helperId : undefined },
      }}
      sx={[{ flex: '1 1 0', minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } },
        ...(Array.isArray(fieldSx) ? fieldSx : fieldSx ? [fieldSx] : [])]} />
  );
  return (
    <Stack spacing={0.5} sx={sx} role="group" aria-label={t('filters.harvestPeriod')}>
      <Stack direction="row" spacing={1} useFlexGap>
        {dateField('startDate', t('filters.harvestFrom'))}
        {dateField('endDate', t('filters.harvestTo'))}
      </Stack>
      {helper && <FormHelperText id={helperId} error sx={{ mx: 1.75 }}>{helper}</FormHelperText>}
    </Stack>
  );
}
