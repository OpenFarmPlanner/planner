import { forwardRef } from 'react';
import { GridCell, type GridCellProps, type GridValidRowModel } from '@mui/x-data-grid';
import { useGridEditCellError } from './GridEditErrorContext';

export type ReadOnlyCellReason = (row: GridValidRowModel, field: string) => string | null | undefined;

export const GridCellWithEditError = forwardRef<HTMLDivElement, GridCellProps & {
  resolveReadOnlyReason?: ReadOnlyCellReason;
}>(function GridCellWithEditError({ resolveReadOnlyReason, ...props }, ref) {
  const editCellError = useGridEditCellError(props.rowId, props.column.field);
  const reason = resolveReadOnlyReason?.(props.row, props.column.field);
  const hasEditError = Boolean(editCellError.errorMessage);
  return (
    <GridCell
      {...props}
      ref={ref}
      aria-readonly={reason === undefined ? props['aria-readonly'] : Boolean(reason)}
      aria-description={hasEditError && !editCellError.alertId
        ? editCellError.errorMessage
        : (reason ?? props['aria-description'])}
      aria-invalid={hasEditError ? true : props['aria-invalid']}
      aria-describedby={editCellError.alertId ?? props['aria-describedby']}
    />
  );
});
