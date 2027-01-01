import { useId, useRef, useState, type ReactNode, type Ref } from 'react';
import {
  Badge, Box, Button, Checkbox, FormControlLabel, IconButton, MenuItem, Stack, Typography,
} from '@mui/material';
import FilterListIcon from '@mui/icons-material/FilterList';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import type { SxProps, Theme } from '@mui/material/styles';

import { AppTooltip } from '../components/AppTooltip';
import { DataGridSearchToolbar } from '../components/data-grid/DataGridSearchToolbar';
import { ActiveFilterChips } from '../components/filters/ActiveFilterChips';
import { FilterChipGroup } from '../components/filters/FilterChipGroup';
import { ResponsiveFilterSheet } from '../components/filters/ResponsiveFilterSheet';
import { TypeaheadSelect } from '../components/inputs/TypeaheadSelect';
import { useAppBarHeight } from '../hooks/useAppBarHeight';
import { useTranslation } from '../i18n';
import { PageSearchField } from '../search/PageSearchField';
import {
  DEFAULT_SEED_DEMAND_SORT,
  SEED_DEMAND_SORT_OPTIONS,
  getSeedDemandSortKey,
  type SeedDemandFilterGroup,
  type SeedDemandSortKey,
} from './seedDemandSearch';
import type { SeedDemandSearchControls } from './useSeedDemandSearch';

// Generic search wording is shared with Planting Plans.
const NAMESPACES = ['crops', 'plantingPlans'];
const WITHOUT_SUPPLIER = 'none';

interface SearchProps {
  search: SeedDemandSearchControls;
}

function SeedDemandFilterFields({ search, showSort = false }: SearchProps & { showSort?: boolean }) {
  const { t } = useTranslation(NAMESPACES);
  const sortLabelId = useId();
  const { filters, setFilters, supplierOptions } = search;
  const selected: (number | typeof WITHOUT_SUPPLIER)[] = [
    ...filters.suppliers.map((supplier) => supplier.id),
    ...(filters.withoutSupplier ? [WITHOUT_SUPPLIER] as const : []),
  ];

  return (
    <Stack spacing={2.5}>
      {showSort && (
        <Box>
          <Typography id={sortLabelId} variant="body2" component="div" sx={{ mb: 0.75, fontWeight: 600 }}>
            {t('plantingPlans:search.fields.sort')}
          </Typography>
          <TypeaheadSelect<SeedDemandSortKey>
            size="small"
            fullWidth
            labelId={sortLabelId}
            value={getSeedDemandSortKey(search.sort)}
            onChange={(event) => search.setSort(SEED_DEMAND_SORT_OPTIONS[event.target.value as SeedDemandSortKey])}
          >
            {Object.keys(SEED_DEMAND_SORT_OPTIONS).map((key) => (
              <MenuItem key={key} value={key}>{t(`seedDemand.search.sortOptions.${key}`)}</MenuItem>
            ))}
          </TypeaheadSelect>
        </Box>
      )}
      <FilterChipGroup<number | typeof WITHOUT_SUPPLIER>
        label={t('seedDemand.columns.supplier')}
        options={[
          ...supplierOptions.map(({ id, name }) => ({ value: id, label: name })),
          { value: WITHOUT_SUPPLIER, label: t('seedDemand.search.withoutSupplier') },
        ]}
        selected={selected}
        onChange={(values) => setFilters({
          ...filters,
          suppliers: supplierOptions.filter((supplier) => values.includes(supplier.id)),
          withoutSupplier: values.includes(WITHOUT_SUPPLIER),
        })}
      />
      <FormControlLabel
        label={t('seedDemand.search.incompleteOnly')}
        control={(
          <Checkbox
            checked={filters.incompleteOnly}
            onChange={(event) => setFilters({ ...filters, incompleteOnly: event.target.checked })}
          />
        )}
      />
    </Stack>
  );
}

function SeedDemandFilterChips({ search, scrollable = false, sx }: SearchProps & {
  scrollable?: boolean;
  sx?: SxProps<Theme>;
}) {
  const { t } = useTranslation(NAMESPACES);
  const { filters } = search;
  const chips = search.activeFilterGroups.map((group) => {
    if (group === 'incomplete') {
      const label = t('seedDemand.search.incompleteOnly');
      return { key: group, filterLabel: label, label };
    }
    const filterLabel = t('seedDemand.columns.supplier');
    const values = [
      ...filters.suppliers.map((supplier) => (
        search.supplierOptions.find((option) => option.id === supplier.id)?.name ?? supplier.name
      )),
      ...(filters.withoutSupplier ? [t('seedDemand.search.withoutSupplier')] : []),
    ].join(', ');
    return { key: group, filterLabel, label: t('plantingPlans:search.chip', { filter: filterLabel, values }) };
  });

  return (
    <ActiveFilterChips
      chips={chips}
      onRemove={(group) => search.clearFilterGroup(group as SeedDemandFilterGroup)}
      onResetAll={search.resetFilters}
      groupAriaLabel={t('plantingPlans:search.activeFiltersAria')}
      resetAllLabel={t('plantingPlans:search.resetAll')}
      removeAriaLabel={(filter) => t('plantingPlans:search.removeChip', { filter })}
      scrollable={scrollable}
      sx={sx}
    />
  );
}

/** The hit count, announced politely whenever it changes. */
function SeedDemandSearchCount({ search, compact = false }: SearchProps & { compact?: boolean }) {
  const { t } = useTranslation(NAMESPACES);
  const { isActive, shownCount, totalCount } = search;
  let text: string;
  if (!isActive) {
    text = t('seedDemand.search.count', { count: totalCount });
  } else if (compact) {
    text = t('plantingPlans:search.filteredCountMobile', { shown: shownCount, total: totalCount });
  } else {
    text = t('seedDemand.search.filteredCount', { shown: shownCount, count: totalCount });
  }
  return (
    <Typography variant="body2" color="text.secondary" role="status" aria-live="polite" sx={{ whiteSpace: 'nowrap' }}>
      {text}
    </Typography>
  );
}

interface SeedDemandSearchBarProps extends SearchProps {
  searchInputRef: Ref<HTMLInputElement>;
  exportAction: ReactNode;
}

/** Desktop search and filter bar above the table, built on the shared toolbar. */
export function SeedDemandSearchToolbar({ search, searchInputRef, exportAction }: SeedDemandSearchBarProps) {
  const { t } = useTranslation(NAMESPACES);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
  const activeCount = search.activeFilterGroups.length;

  return (
    <DataGridSearchToolbar
      testId="seed-demand-search-toolbar"
      query={search.query}
      onQueryChange={search.setQuery}
      onClearQuery={search.clearSearch}
      searchInputRef={searchInputRef}
      filterButtonRef={filterButtonRef}
      isFilterPanelOpen={isFilterPanelOpen}
      onFilterPanelOpenChange={setIsFilterPanelOpen}
      activeFilterCount={activeCount}
      hasFilters={search.hasFilters}
      onResetFilters={search.resetFilters}
      filterFields={<SeedDemandFilterFields search={search} />}
      labels={{
        searchPlaceholder: t('seedDemand.search.ariaLabel'),
        searchAriaLabel: t('seedDemand.search.ariaLabel'),
        searchClear: t('plantingPlans:search.clear'),
        filterButton: t('plantingPlans:search.filterButton'),
        filterButtonActiveAria: t('plantingPlans:search.filterButtonActiveAria', { count: activeCount }),
        filterPanelTitle: t('plantingPlans:search.panelTitle'),
        resetFilters: t('plantingPlans:search.reset'),
        matches: t('plantingPlans:search.matches', { count: search.shownCount }),
      }}
      count={<SeedDemandSearchCount search={search} />}
      activeFilterChips={<SeedDemandFilterChips search={search} />}
      viewControls={exportAction}
    />
  );
}

/**
 * Phone search row, sticky under the app bar, with the hit count, the current
 * sorting and the bottom sheet holding sorting and filters.
 */
export function SeedDemandMobileSearch({ search, searchInputRef, exportAction }: SeedDemandSearchBarProps) {
  const { t } = useTranslation(NAMESPACES);
  const appBarHeight = useAppBarHeight();
  const sheetId = useId();
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const activeCount = search.activeFilterGroups.length;
  const filterLabel = search.hasFilters
    ? t('plantingPlans:search.filterButtonActiveAria', { count: activeCount })
    : t('plantingPlans:search.filterButton');
  const sortLabel = t(`seedDemand.search.sortOptions.${getSeedDemandSortKey(search.sort)}`);
  const canReset = search.hasFilters || getSeedDemandSortKey(search.sort) !== getSeedDemandSortKey(DEFAULT_SEED_DEMAND_SORT);

  return (
    <>
      <Box
        data-testid="seed-demand-mobile-search"
        sx={{
          position: 'sticky',
          top: appBarHeight,
          zIndex: (theme) => theme.zIndex.appBar - 1,
          py: 1,
          px: { xs: 1, sm: 0 },
          bgcolor: 'surface.contentBackground',
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <PageSearchField
            value={search.query}
            onChange={search.setQuery}
            onClear={search.clearSearch}
            placeholder={t('plantingPlans:search.placeholderMobile')}
            ariaLabel={t('seedDemand.search.ariaLabel')}
            clearLabel={t('plantingPlans:search.clear')}
            inputRef={searchInputRef}
            variant="rounded"
            sx={{ flex: '1 1 8rem', minWidth: 0 }}
          />
          <AppTooltip title={filterLabel}>
            <IconButton
              aria-label={filterLabel}
              aria-haspopup="dialog"
              aria-expanded={isSheetOpen}
              aria-controls={isSheetOpen ? sheetId : undefined}
              onClick={() => setIsSheetOpen(true)}
              sx={{ width: 44, height: 44, flexShrink: 0 }}
              color={search.hasFilters ? 'primary' : 'default'}
            >
              <Badge color="primary" badgeContent={activeCount}>
                <FilterListIcon fontSize="small" />
              </Badge>
            </IconButton>
          </AppTooltip>
          {exportAction}
        </Box>
        {search.hasFilters && <SeedDemandFilterChips search={search} scrollable sx={{ mt: 1 }} />}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 1, px: { xs: 1, sm: 0 }, mb: 1 }}>
        <SeedDemandSearchCount search={search} compact />
        <Button
          size="small"
          color="inherit"
          startIcon={<SwapVertIcon fontSize="small" />}
          onClick={() => setIsSheetOpen(true)}
          aria-label={`${t('plantingPlans:search.fields.sort')}: ${sortLabel}`}
          sx={{ color: 'text.secondary', minWidth: 0, minHeight: 36, ml: 'auto' }}
        >
          {sortLabel}
        </Button>
      </Box>
      <ResponsiveFilterSheet
        id={sheetId}
        open={isSheetOpen}
        onClose={() => setIsSheetOpen(false)}
        title={t('plantingPlans:search.sheetTitle')}
        historyKey="seedDemandFilterSheet"
        onReset={() => {
          search.resetFilters();
          search.setSort(DEFAULT_SEED_DEMAND_SORT);
        }}
        resetLabel={t('plantingPlans:search.reset')}
        canReset={canReset}
        doneLabel={t('seedDemand.search.showResults', { count: search.shownCount })}
      >
        <SeedDemandFilterFields search={search} showSort />
      </ResponsiveFilterSheet>
    </>
  );
}

/** Shown in place of the rows when search and filters match no crop. */
export function SeedDemandSearchEmptyState({ search }: SearchProps) {
  const { t } = useTranslation(NAMESPACES);
  const query = search.query.trim();
  return (
    <Box data-testid="seed-demand-search-empty" sx={{ py: { xs: 4, md: 6 }, px: 2, textAlign: 'center' }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
        {query ? t('seedDemand.search.empty.titleWithQuery', { query }) : t('seedDemand.search.empty.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {t('seedDemand.search.empty.hint')}
      </Typography>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        useFlexGap
        spacing={1}
        sx={{ justifyContent: 'center', alignItems: 'center' }}
      >
        {search.query && (
          <Button variant="outlined" onClick={search.clearSearch}>{t('plantingPlans:search.empty.clearSearch')}</Button>
        )}
        {search.hasFilters && (
          <Button variant="contained" onClick={search.resetFilters}>
            {t('plantingPlans:search.empty.resetFilters')}
          </Button>
        )}
      </Stack>
    </Box>
  );
}
