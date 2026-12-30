import { TableCell, TableSortLabel, type TableCellProps } from '@mui/material';
import { toggleSort, type TableSort } from '../moderationSort';

export interface SortableTableCellProps<Column extends string> extends TableCellProps {
  column: Column;
  sort: TableSort<Column>;
  onSortChange: (sort: TableSort<Column>) => void;
}

/** A column header that sorts its table; `aria-sort` marks the active one. */
export default function SortableTableCell<Column extends string>({
  column,
  sort,
  onSortChange,
  children,
  ...cellProps
}: SortableTableCellProps<Column>) {
  const active = sort.column === column;
  return (
    <TableCell {...cellProps} sortDirection={active ? sort.direction : false}>
      <TableSortLabel
        active={active}
        direction={active ? sort.direction : 'asc'}
        onClick={() => onSortChange(toggleSort(sort, column))}
      >
        {children}
      </TableSortLabel>
    </TableCell>
  );
}
