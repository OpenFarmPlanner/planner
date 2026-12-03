import { useState, type ComponentProps, type Ref } from 'react';
import { Button } from '@mui/material';
import TuneIcon from '@mui/icons-material/Tune';

import { useTranslation } from '../../i18n';
import { CalendarFiltersPopover } from './CalendarFiltersPopover';
import { GanttMobileSearchRow } from './GanttMobileSearchRow';

interface OccupancyMobileFilterBarProps {
  /** Show the expanded search field instead of the search icon. */
  searchExpanded: boolean;
  searchText: string;
  onSearchTextChange: (value: string) => void;
  searchInputRef: Ref<HTMLInputElement>;
  onClearSearch: () => void;
  onOpenSearch: () => void;
  activeFilterCount: number;
  filters: Omit<ComponentProps<typeof CalendarFiltersPopover>, 'anchorEl' | 'onClose' | 'onReset'>;
  onReset: () => void;
}

export function OccupancyMobileFilterBar({
  searchExpanded,
  searchText,
  onSearchTextChange,
  searchInputRef,
  onClearSearch,
  onOpenSearch,
  filters,
  activeFilterCount,
  onReset,
}: OccupancyMobileFilterBarProps) {
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement | null>(null);
  const { t } = useTranslation('ganttChart');

  return (
    <>
      <GanttMobileSearchRow
        searchExpanded={searchExpanded}
        placeholder={t('ganttChart:treeFilters.searchPlaceholder')}
        searchText={searchText}
        onSearchTextChange={onSearchTextChange}
        searchInputRef={searchInputRef}
        onClearSearch={onClearSearch}
        onOpenSearch={onOpenSearch}
      >
        <Button
          size="small"
          variant="outlined"
          color="inherit"
          startIcon={<TuneIcon fontSize="small" />}
          onClick={(event) => setAnchorEl(event.currentTarget)}
          aria-expanded={Boolean(anchorEl)}
          aria-haspopup="dialog"
          aria-controls={anchorEl ? 'calendar-filters-popover' : undefined}
          sx={{
            minHeight: 40,
            whiteSpace: 'nowrap',
            // The expanded search field is the flexible element in the row, so
            // the button gives up its default padding to leave room for it.
            ...(searchExpanded ? { minWidth: 0, px: 1 } : {}),
            borderColor: activeFilterCount > 0 ? 'text.secondary' : 'divider',
            bgcolor: activeFilterCount > 0 ? 'action.selected' : 'transparent',
          }}
        >
          {activeFilterCount > 0
            ? t('ganttChart:treeFilters.filterButtonWithCount', { count: activeFilterCount })
            : t('ganttChart:treeFilters.filterButton')}
        </Button>
      </GanttMobileSearchRow>
      <CalendarFiltersPopover
        {...filters}
        anchorEl={anchorEl}
        onClose={() => setAnchorEl(null)}
        onReset={() => {
          onReset();
          setAnchorEl(null);
        }}
      />
    </>
  );
}
