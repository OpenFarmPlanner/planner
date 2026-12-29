import type { GridRowId, useGridApiContext } from '@mui/x-data-grid';
import { gridEditRowsStateSelector } from '@mui/x-data-grid/internals';

/** A row's edit state; `useGridSelector` with it re-renders on every edit in that row. */
export const selectEditingRow = (api: ReturnType<typeof useGridApiContext>, id: GridRowId) => (
  gridEditRowsStateSelector(api)[id]
);
