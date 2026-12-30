import { MenuItem, TextField } from '@mui/material';
import { useTranslation } from '../../i18n';
import type { SortDirection, TableSort } from '../moderationSort';

export interface ModerationSortSelectProps<Column extends string> {
  columns: ReadonlyArray<{ column: Column; label: string }>;
  sort: TableSort<Column>;
  onSortChange: (sort: TableSort<Column>) => void;
}

const DIRECTIONS: ReadonlyArray<{ direction: SortDirection; labelKey: 'ascending' | 'descending' }> = [
  { direction: 'asc', labelKey: 'ascending' },
  { direction: 'desc', labelKey: 'descending' },
];

/** Sorting where a narrow window hides column headers. */
export default function ModerationSortSelect<Column extends string>({
  columns,
  sort,
  onSortChange,
}: ModerationSortSelectProps<Column>) {
  const { t } = useTranslation('crops');
  return (
    <TextField
      select
      size="small"
      // A whole row on phones, where half of one cuts the longer choices off.
      sx={{ gridColumn: { xs: '1 / -1', sm: 'auto' } }}
      label={t('library.moderation.sort.label')}
      value={`${sort.column}:${sort.direction}`}
      onChange={(event) => {
        const [column, direction] = event.target.value.split(':');
        onSortChange({ column: column as Column, direction: direction as SortDirection });
      }}
    >
      {columns.flatMap(({ column, label }) => DIRECTIONS.map(({ direction, labelKey }) => (
        <MenuItem key={`${column}:${direction}`} value={`${column}:${direction}`}>
          {t(`library.moderation.sort.${labelKey}`, { column: label })}
        </MenuItem>
      )))}
    </TextField>
  );
}
