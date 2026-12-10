import type { FocusEvent, ReactElement } from 'react';
import { GridEditInputCell } from '@mui/x-data-grid';
import type { GridRenderEditCellParams } from '@mui/x-data-grid';
import type { HierarchyRow } from './utils/types';
import { getHierarchyNameTextOffsetPx } from './hierarchyNameCell';
import { formatLocalizedNumberForInput, getActiveFormattingLocale } from '../../utils/numberLocalization';
import { bedDimensionInputFormat } from './utils/bedDimensions';
import { useGridEditCellError } from '../data-grid/GridEditErrorContext';

// A new bed row can start prefilled ("Beet hinzufügen" copies the last bed's
// dimensions and counts its name up). The first focus of each new-row cell
// selects its value so typing replaces it and Enter/Tab keep it; refocusing
// a cell later keeps the caret like any edited value. `params.row` already
// carries the draft, so "first focus" is tracked per row id and field (new
// row ids are unique transient ids).
const focusedNewRowCells = new Set<string>();
const selectPrefilledValueOnFocus = (params: GridRenderEditCellParams<HierarchyRow>) => {
  if (!params.row.isNew) {
    return undefined;
  }
  const cellKey = `${String(params.id)}:${params.field}`;
  return (event: FocusEvent<HTMLElement>): void => {
    if (focusedNewRowCells.has(cellKey)) {
      return;
    }
    focusedNewRowCells.add(cellKey);
    if (event.target instanceof HTMLInputElement && event.target.value !== '') {
      event.target.select();
    }
  };
};

// Keeps the tree indentation while the name is edited, so the input text
// starts where the name stood in view mode instead of at the cell edge.
export function NameEditInputCell(params: GridRenderEditCellParams<HierarchyRow>): ReactElement {
  const editCellError = useGridEditCellError(params.id, params.field);
  const hasSaveError = Boolean(editCellError.errorMessage);
  return (
    <GridEditInputCell
      {...params}
      error={Boolean(params.error || hasSaveError)}
      debounceMs={0}
      onFocus={selectPrefilledValueOnFocus(params)}
      slotProps={{
        root: {
          slotProps: {
            htmlInput: {
              'aria-invalid': hasSaveError ? true : undefined,
              'aria-describedby': editCellError.alertId,
            },
          },
        },
      }}
      sx={{ pl: `${getHierarchyNameTextOffsetPx(params.row.level ?? 0)}px` }}
    />
  );
}

export function DecimalEditInputCell(params: GridRenderEditCellParams<HierarchyRow>): ReactElement {
  const editCellError = useGridEditCellError(params.id, params.field);
  const hasSaveError = Boolean(editCellError.errorMessage);
  return (
    <GridEditInputCell
      {...params}
      error={Boolean(params.error || hasSaveError)}
      value={typeof params.value === 'number'
        ? formatLocalizedNumberForInput(
            params.value, getActiveFormattingLocale(), params.row.type === 'bed' ? bedDimensionInputFormat : undefined,
          )
        : params.value}
      debounceMs={0}
      onFocus={selectPrefilledValueOnFocus(params)}
      slotProps={{
        root: {
          slotProps: {
            htmlInput: {
              inputMode: 'decimal',
              'aria-invalid': hasSaveError ? true : undefined,
              'aria-describedby': editCellError.alertId,
            },
          },
        },
      }}
    />
  );
}
