import { forwardRef } from 'react';
import { GridCell, type GridCellProps } from '@mui/x-data-grid';
import { useGridEditCellError } from './GridEditErrorContext';

export const GridCellWithEditError = forwardRef<HTMLDivElement, GridCellProps>(
  function GridCellWithEditError(props, ref) {
    const editCellError = useGridEditCellError(props.rowId, props.column.field);
    return (
      <GridCell
        {...props}
        ref={ref}
        aria-invalid={editCellError.errorMessage ? true : props['aria-invalid']}
        aria-describedby={editCellError.alertId ?? props['aria-describedby']}
      />
    );
  },
);
