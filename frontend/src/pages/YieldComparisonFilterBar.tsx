import { useId, useState } from 'react';
import { Autocomplete, Button, MenuItem, Stack, TextField } from '@mui/material';
import FilterListIcon from '@mui/icons-material/FilterList';
import type { YieldComparisonFilterOptions, YieldComparisonFilters } from '../api/types';
import { ActiveFilterChips, type ActiveFilterChip } from '../components/filters/ActiveFilterChips';
import { CompactFilterButton } from '../components/filters/CompactFilterButton';
import { ResponsiveFilterSheet } from '../components/filters/ResponsiveFilterSheet';
import { useCompactMobileLayout } from '../hooks/useCompactMobileLayout';
import { useTranslation } from '../i18n';
import { tokenizeSearchQuery } from '../search/searchText';
import type { YieldComparisonCropGroup } from './yieldComparisonFilters';

interface Props {
  options: YieldComparisonFilterOptions;
  groups: YieldComparisonCropGroup[];
  selected: YieldComparisonCropGroup[];
  filters: YieldComparisonFilters;
  onChange: (filters: YieldComparisonFilters) => void;
}

const selectStyles = {
  flex: '1 1 10rem',
  maxWidth: { xs: '100%', sm: '15rem' },
  minWidth: 0,
  '& .MuiSelect-select.MuiSelect-select': {
    whiteSpace: 'normal', overflowWrap: 'anywhere', textOverflow: 'clip',
  },
};
const sheetFieldStyles = {
  width: '100%',
  '& .MuiInputBase-root': { minHeight: 44 },
  '& .MuiSelect-select.MuiSelect-select': {
    whiteSpace: 'normal', overflowWrap: 'anywhere', textOverflow: 'clip',
  },
};
const readId = (value: string) => value === 'all' ? null : Number(value);

interface DerivedComparisonOptions {
  fields: YieldComparisonFilterOptions['fields'];
  beds: YieldComparisonFilterOptions['beds'];
  varieties: YieldComparisonFilterOptions['crops'];
  changeCrops: (next: YieldComparisonCropGroup[]) => void;
  fieldLabel: (field: YieldComparisonFilterOptions['fields'][number]) => string;
}

function useDerivedComparisonOptions(
  options: YieldComparisonFilterOptions,
  selected: YieldComparisonCropGroup[],
  filters: YieldComparisonFilters,
  onChange: (filters: YieldComparisonFilters) => void,
): DerivedComparisonOptions {
  const fields = options.fields.filter(field =>
    filters.locationId === null || filters.locationId === field.location_id);
  const fieldIds = new Set(fields
    .filter(field => filters.fieldId === null || filters.fieldId === field.id).map(field => field.id));
  const beds = options.beds.filter(bed => fieldIds.has(bed.field_id));
  const cropIds = new Set(selected.flatMap(group => group.cropIds));
  const varieties = options.crops.filter(crop =>
    crop.variety && (cropIds.size === 0 || cropIds.has(crop.id)));
  const changeCrops = (next: YieldComparisonCropGroup[]) => {
    const varietyId = next.length === 0 || next.some(group => filters.varietyId !== null
      && group.cropIds.includes(filters.varietyId)) ? filters.varietyId : null;
    onChange({ ...filters, cropKeys: next.map(group => group.key), varietyId });
  };
  const fieldLabel = (field: YieldComparisonFilterOptions['fields'][number]) => [
    filters.locationId === null ? options.locations.find(site => site.id === field.location_id)?.name : null,
    field.name,
  ].filter(Boolean).join(' › ');

  return { fields, beds, varieties, changeCrops, fieldLabel };
}

function YieldComparisonMobileFilterToolbar({
  options,
  groups,
  selected,
  filters,
  onChange,
  derived,
}: Props & { derived: DerivedComparisonOptions }) {
  const { t } = useTranslation(['yieldOverview', 'common', 'plantingPlans', 'ganttChart']);
  const [sheetOpen, setSheetOpen] = useState(false);
  const sheetId = useId();
  const cropInputId = useId();
  const { fields, beds, varieties, changeCrops, fieldLabel } = derived;
  const scopeName = (id: number | null) => id ?? 'all';

  // Season window is a timeframe display selector, not a data filter.
  const activeDataFilterCount = (filters.cropKeys.length > 0 ? 1 : 0)
    + (filters.varietyId !== null ? 1 : 0)
    + (filters.locationId !== null ? 1 : 0)
    + (filters.fieldId !== null ? 1 : 0)
    + (filters.bedId !== null ? 1 : 0);
  const filterButtonLabel = activeDataFilterCount > 0
    ? t('filters.filterButtonWithCount', { count: activeDataFilterCount })
    : t('filters.filterButton');

  const resetDataFilters = () => onChange({
    ...filters,
    cropKeys: [],
    varietyId: null,
    locationId: null,
    fieldId: null,
    bedId: null,
  });

  const activeChips: ActiveFilterChip[] = [];
  if (selected.length > 0) {
    const labelValue = selected.length === 1
      ? selected[0].name
      : `${selected[0].name} (+${selected.length - 1})`;
    activeChips.push({
      key: 'crops',
      filterLabel: t('filters.crop'),
      label: `${t('filters.crop')}: ${labelValue}`,
    });
  }
  if (filters.varietyId !== null) {
    const varietyName = options.crops.find(crop => crop.id === filters.varietyId)?.name;
    if (varietyName) {
      activeChips.push({
        key: 'variety',
        filterLabel: t('filters.variety'),
        label: `${t('filters.variety')}: ${varietyName}`,
      });
    }
  }
  if (filters.locationId !== null) {
    const locationName = options.locations.find(site => site.id === filters.locationId)?.name;
    if (locationName) {
      activeChips.push({
        key: 'location',
        filterLabel: t('plantingPlans:columns.location'),
        label: `${t('plantingPlans:columns.location')}: ${locationName}`,
      });
    }
  }
  if (filters.fieldId !== null) {
    const field = options.fields.find(option => option.id === filters.fieldId);
    if (field) {
      activeChips.push({
        key: 'field',
        filterLabel: t('plantingPlans:columns.field'),
        label: `${t('plantingPlans:columns.field')}: ${field.name}`,
      });
    }
  }
  if (filters.bedId !== null) {
    const bed = options.beds.find(option => option.id === filters.bedId);
    if (bed) {
      activeChips.push({
        key: 'bed',
        filterLabel: t('plantingPlans:columns.bed'),
        label: `${t('plantingPlans:columns.bed')}: ${bed.name}`,
      });
    }
  }

  return (
    <Stack spacing={1} sx={{ width: '100%' }}>
      <Stack direction="row" spacing={1} sx={{ width: '100%', alignItems: 'center' }}>
        <CompactFilterButton
          label={filterButtonLabel}
          activeCount={activeDataFilterCount}
          open={sheetOpen}
          controlsId={sheetId}
          onClick={() => setSheetOpen(true)}
        />
        <TextField
          select
          size="small"
          label={t('filters.seasonWindow')}
          value={filters.seasonWindow}
          onChange={event => onChange({
            ...filters,
            seasonWindow: event.target.value as YieldComparisonFilters['seasonWindow'],
          })}
          sx={{
            flex: '1 1 0',
            minWidth: 0,
            maxWidth: { sm: '18rem' },
            '& .MuiInputBase-root': { minHeight: 44 },
          }}
        >
          <MenuItem value="3">{t('filters.lastThreeSeasons')}</MenuItem>
          <MenuItem value="5">{t('filters.lastFiveSeasons')}</MenuItem>
          <MenuItem value="all">{t('filters.allSeasons')}</MenuItem>
        </TextField>
      </Stack>

      <ActiveFilterChips
        chips={activeChips}
        scrollable
        onRemove={key => {
          if (key === 'crops') changeCrops([]);
          if (key === 'variety') onChange({ ...filters, varietyId: null });
          if (key === 'location') onChange({ ...filters, locationId: null, fieldId: null, bedId: null });
          if (key === 'field') onChange({ ...filters, fieldId: null, bedId: null });
          if (key === 'bed') onChange({ ...filters, bedId: null });
        }}
        onResetAll={resetDataFilters}
        groupAriaLabel={t('filters.activeFiltersAria')}
        resetAllLabel={t('filters.resetFilters')}
        removeAriaLabel={filter => t('filters.removeFilterAria', { filter })}
      />

      <ResponsiveFilterSheet
        id={sheetId}
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={t('filters.comparisonSheetTitle')}
        historyKey="yieldComparisonFilterSheet"
        onReset={resetDataFilters}
        resetLabel={t('filters.resetFilters')}
        canReset={activeDataFilterCount > 0}
        doneLabel={t('common:actions.close')}
      >
        <Stack spacing={1.5} sx={{ pt: 0.5 }}>
          <Autocomplete
            id={cropInputId}
            multiple
            options={groups}
            value={selected}
            limitTags={2}
            disableCloseOnSelect
            openOnFocus
            size="small"
            clearText={t('filters.clearCrops')}
            getOptionLabel={group => group.name}
            getOptionKey={group => group.key}
            isOptionEqualToValue={(group, value) => group.key === value.key}
            filterOptions={(items, { inputValue }) => {
              const terms = tokenizeSearchQuery(inputValue);
              return items.filter(group => terms.every(term => group.terms.some(name => name.includes(term))));
            }}
            onChange={(_, next) => changeCrops(next)}
            renderInput={params => (
              <TextField
                {...params}
                label={t('filters.crop')}
                placeholder={selected.length === 0 ? t('filters.allCrops') : undefined}
                slotProps={{ ...params.slotProps, inputLabel: { ...params.slotProps.inputLabel, shrink: true } }}
              />
            )}
            sx={{
              width: '100%',
              '& .MuiInputBase-root': { minHeight: 44 },
              '& .MuiAutocomplete-clearIndicator': { visibility: 'visible' },
            }}
          />
          <TextField
            select
            size="small"
            sx={sheetFieldStyles}
            label={t('filters.variety')}
            value={scopeName(filters.varietyId)}
            onChange={event => onChange({ ...filters, varietyId: readId(event.target.value) })}
          >
            <MenuItem value="all">{t('filters.allVarieties')}</MenuItem>
            {varieties.map(crop => <MenuItem key={crop.id} value={crop.id}>{crop.name}</MenuItem>)}
          </TextField>
          <TextField
            select
            size="small"
            sx={sheetFieldStyles}
            label={t('plantingPlans:columns.location')}
            value={scopeName(filters.locationId)}
            onChange={event => onChange({
              ...filters,
              locationId: readId(event.target.value),
              fieldId: null,
              bedId: null,
            })}
          >
            <MenuItem value="all">{t('ganttChart:treeFilters.allLocations')}</MenuItem>
            {options.locations.map(location => <MenuItem key={location.id} value={location.id}>{location.name}</MenuItem>)}
          </TextField>
          <TextField
            select
            size="small"
            sx={sheetFieldStyles}
            label={t('plantingPlans:columns.field')}
            value={scopeName(filters.fieldId)}
            onChange={event => onChange({ ...filters, fieldId: readId(event.target.value), bedId: null })}
          >
            <MenuItem value="all">{t('ganttChart:treeFilters.allFields')}</MenuItem>
            {fields.map(field => <MenuItem key={field.id} value={field.id}>{fieldLabel(field)}</MenuItem>)}
          </TextField>
          <TextField
            select
            size="small"
            sx={sheetFieldStyles}
            label={t('plantingPlans:columns.bed')}
            value={scopeName(filters.bedId)}
            onChange={event => onChange({ ...filters, bedId: readId(event.target.value) })}
          >
            <MenuItem value="all">{t('filters.allBeds')}</MenuItem>
            {beds.map(bed => {
              const field = fields.find(option => option.id === bed.field_id);
              const label = filters.fieldId === null && field ? `${fieldLabel(field)} › ${bed.name}` : bed.name;
              return <MenuItem key={bed.id} value={bed.id}>{label}</MenuItem>;
            })}
          </TextField>
        </Stack>
      </ResponsiveFilterSheet>
    </Stack>
  );
}

export function YieldComparisonFilterBar(props: Props) {
  const { options, groups, selected, filters, onChange } = props;
  const { t } = useTranslation(['yieldOverview', 'common', 'plantingPlans', 'ganttChart']);
  const isCompact = useCompactMobileLayout();
  const advancedId = useId();
  const cropInputId = useId();
  const hasAdvancedFilters = filters.fieldId !== null || filters.bedId !== null || filters.varietyId !== null;
  const [advanced, setAdvanced] = useState(hasAdvancedFilters);
  const derived = useDerivedComparisonOptions(options, selected, filters, onChange);

  if (isCompact) {
    return <YieldComparisonMobileFilterToolbar {...props} derived={derived} />;
  }

  const { fields, beds, varieties, changeCrops, fieldLabel } = derived;
  const scopeName = (id: number | null) => id ?? 'all';

  return <Stack spacing={1}>
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
      <Autocomplete
        id={cropInputId} multiple options={groups} value={selected} limitTags={1} disableCloseOnSelect
        openOnFocus size="small" clearText={t('filters.clearCrops')}
        getOptionLabel={group => group.name} getOptionKey={group => group.key}
        isOptionEqualToValue={(group, value) => group.key === value.key}
        filterOptions={(items, { inputValue }) => {
          const terms = tokenizeSearchQuery(inputValue);
          return items.filter(group => terms.every(term => group.terms.some(name => name.includes(term))));
        }}
        onChange={(_, next) => changeCrops(next)}
        renderInput={params => <TextField {...params} label={t('filters.crop')}
          placeholder={selected.length === 0 ? t('filters.allCrops') : undefined}
          slotProps={{ ...params.slotProps, inputLabel: { ...params.slotProps.inputLabel, shrink: true } }} />}
        sx={{
          flex: '2 1 13rem', maxWidth: { xs: '100%', sm: '24rem' }, minWidth: 0,
          '& .MuiAutocomplete-clearIndicator': { visibility: 'visible' },
        }}
      />
      <TextField select size="small" sx={selectStyles} label={t('plantingPlans:columns.location')}
        value={scopeName(filters.locationId)}
        onChange={event => onChange({ ...filters, locationId: readId(event.target.value), fieldId: null, bedId: null })}>
        <MenuItem value="all">{t('ganttChart:treeFilters.allLocations')}</MenuItem>
        {options.locations.map(location => <MenuItem key={location.id} value={location.id}>{location.name}</MenuItem>)}
      </TextField>
      <TextField select size="small" sx={selectStyles} label={t('filters.seasonWindow')}
        value={filters.seasonWindow}
        onChange={event => onChange({ ...filters, seasonWindow: event.target.value as YieldComparisonFilters['seasonWindow'] })}>
        <MenuItem value="3">{t('filters.lastThreeSeasons')}</MenuItem>
        <MenuItem value="5">{t('filters.lastFiveSeasons')}</MenuItem>
        <MenuItem value="all">{t('filters.allSeasons')}</MenuItem>
      </TextField>
      <Button startIcon={<FilterListIcon />} aria-expanded={advanced} aria-controls={advancedId}
        variant={hasAdvancedFilters ? 'outlined' : 'text'} onClick={() => setAdvanced(value => !value)}>
        {t('filters.moreFilters')}
      </Button>
    </Stack>
    <Stack id={advancedId} direction="row" spacing={1} useFlexGap
      sx={{ display: advanced ? 'flex' : 'none', flexWrap: 'wrap', alignItems: 'center' }}>
      <TextField select size="small" sx={selectStyles} label={t('filters.variety')}
        value={scopeName(filters.varietyId)}
        onChange={event => onChange({ ...filters, varietyId: readId(event.target.value) })}>
        <MenuItem value="all">{t('filters.allVarieties')}</MenuItem>
        {varieties.map(crop => <MenuItem key={crop.id} value={crop.id}>{crop.name}</MenuItem>)}
      </TextField>
      <TextField select size="small" sx={selectStyles} label={t('plantingPlans:columns.field')}
        value={scopeName(filters.fieldId)}
        onChange={event => onChange({ ...filters, fieldId: readId(event.target.value), bedId: null })}>
        <MenuItem value="all">{t('ganttChart:treeFilters.allFields')}</MenuItem>
        {fields.map(field => <MenuItem key={field.id} value={field.id}>{fieldLabel(field)}</MenuItem>)}
      </TextField>
      <TextField select size="small" sx={selectStyles} label={t('plantingPlans:columns.bed')}
        value={scopeName(filters.bedId)}
        onChange={event => onChange({ ...filters, bedId: readId(event.target.value) })}>
        <MenuItem value="all">{t('filters.allBeds')}</MenuItem>
        {beds.map(bed => {
          const field = fields.find(option => option.id === bed.field_id);
          const label = filters.fieldId === null && field ? `${fieldLabel(field)} › ${bed.name}` : bed.name;
          return <MenuItem key={bed.id} value={bed.id}>{label}</MenuItem>;
        })}
      </TextField>
      {hasAdvancedFilters && <Button onClick={() => onChange({
        ...filters, varietyId: null, fieldId: null, bedId: null,
      })}>{t('common:actions.reset')}</Button>}
    </Stack>
  </Stack>;
}
