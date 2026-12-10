import { createContext, useContext } from 'react';
import type { GridRowId } from '@mui/x-data-grid';

export interface GridEditErrorContextValue {
  /** DOM id of the active row-edit error Alert, used for `aria-describedby`. */
  alertId?: string;
  /** Identifiable per-field save-rejection messages, keyed by row string id. */
  fieldErrorsByRow: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const EMPTY_GRID_EDIT_ERROR_CONTEXT: GridEditErrorContextValue = {
  fieldErrorsByRow: {},
};

export const GridEditErrorContext = createContext<GridEditErrorContextValue>(
  EMPTY_GRID_EDIT_ERROR_CONTEXT,
);

export interface GridEditCellError {
  errorMessage?: string;
  alertId?: string;
}

export function useGridEditCellError(rowId: GridRowId, field: string): GridEditCellError {
  const { alertId, fieldErrorsByRow } = useContext(GridEditErrorContext);
  const errorMessage = fieldErrorsByRow[String(rowId)]?.[field];
  return errorMessage ? { errorMessage, alertId } : {};
}
