/**
 * Deterministic readers that reconstruct the current draft state of a grid row.
 *
 * These helpers only read from the grid API and the rendered DOM; they never
 * mutate grid or component state. Keeping them free of React state makes the
 * draft-resolution logic independently testable and shrinks the DataGrid
 * component module.
 */

import type { GridApi, GridColDef, GridRowId } from '@mui/x-data-grid';
import { cssEscape } from './continuousScrollLayout';
import { parseGermanDateText, toIsoDateString } from './dateEditCellUtils';
import type { EditableRow } from './types';

/**
 * Row fields a column's editor writes besides the column's own field, keyed by
 * that column. They have no column, so reading a draft or comparing two rows
 * per column alone would lose a change to them.
 */
export type CompanionFields = Readonly<Record<string, readonly string[]>>;

/**
 * Layers any in-flight edit-cell values from the grid API on top of a base row.
 * Returns a new row object without touching the grid or component state.
 */
export function readDraftRow<T extends EditableRow>(
  api: GridApi,
  columns: readonly GridColDef[],
  baseRow: T,
  rowId: GridRowId,
  companionFields: CompanionFields = {},
): T {
  const draftRow = { ...baseRow } as Record<string, unknown>;
  for (const column of columns) {
    const rowWithUpdatedField = api.getRowWithUpdatedValues(rowId, column.field) as
      | Record<string, unknown>
      | null;
    for (const field of [column.field, ...(companionFields[column.field] ?? [])]) {
      if (rowWithUpdatedField && Object.prototype.hasOwnProperty.call(rowWithUpdatedField, field)) {
        draftRow[field] = rowWithUpdatedField[field];
      }
    }
  }
  return draftRow as T;
}

/**
 * Reads the raw text of currently-open date edit inputs straight from the DOM
 * and merges the parsed values into the draft row. This captures keystrokes
 * that have not yet been committed to the grid's edit state.
 */
export function mergeVisibleDateEditInputValues<T extends EditableRow>(
  root: HTMLElement | null,
  columns: readonly GridColDef[],
  rowId: GridRowId,
  draftRow: T,
): T {
  if (!root) {
    return draftRow;
  }

  const rowElement = root.querySelector<HTMLElement>(
    `[role="row"][data-id="${cssEscape(String(rowId))}"]`,
  );
  if (!rowElement) {
    return draftRow;
  }

  const nextDraft = { ...draftRow } as Record<string, unknown>;
  for (const column of columns) {
    if (column.type !== 'date') {
      continue;
    }

    const cellElement = rowElement.querySelector<HTMLElement>(
      `[data-field="${cssEscape(column.field)}"].MuiDataGrid-cell--editing`,
    );
    const inputElement = cellElement?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([type="hidden"]):not([aria-hidden="true"]), textarea',
    );
    // A dedicated editor inside the cell edits another value than the column's own.
    const inputValue = inputElement?.closest('[data-grid-dedicated-editor]') ? undefined : inputElement?.value;
    if (inputValue === undefined) {
      continue;
    }

    nextDraft[column.field] = parseGermanDateText(inputValue) ?? inputValue;
  }
  return nextDraft as T;
}

const normalizeEditableFieldValue = (column: GridColDef, value: unknown): string => {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  if (column.type === 'date' || column.type === 'dateTime') {
    return toIsoDateString(value) ?? String(value).trim();
  }
  if (typeof value === 'number') {
    return Number.isNaN(value) ? '' : String(value);
  }
  return String(value).trim();
};

const getEditableFieldValue = <T extends object>(
  column: GridColDef,
  row: T,
  apiRef: { current: GridApi | null } | undefined,
  preferDirectValue: boolean,
): unknown => {
  const record = row as Record<string, unknown>;
  const rawValue = record[column.field];
  if (preferDirectValue && rawValue !== undefined) {
    return rawValue;
  }
  if (typeof column.valueGetter === 'function') {
    return column.valueGetter(
      rawValue as never,
      row,
      column as never,
      (apiRef ?? { current: null }) as never,
    );
  }
  return rawValue;
};

/** Compares a column with companion fields by the stored fields, not by its combined cell value. */
const areStoredFieldsEqual = (fields: readonly string[], first: object, second: object): boolean => (
  fields.every((field) => (
    String((first as Record<string, unknown>)[field] ?? '') === String((second as Record<string, unknown>)[field] ?? '')
  ))
);

/**
 * Whether every editable column on `draftRow` still matches `originalRow`.
 * Used when closing an auto-opened select/autocomplete popup via Escape so
 * backing out of an untouched existing row exits edit mode in one press,
 * while a row with unsaved edits keeps its draft when closing the popup.
 */
export function areEditableRowFieldsUnchanged<T extends EditableRow>(
  columns: readonly GridColDef[],
  draftRow: T,
  originalRow: T,
  apiRef?: { current: GridApi | null },
  companionFields: CompanionFields = {},
): boolean {
  return columns.every((column) => {
    if (column.editable === false) {
      return true;
    }
    const companions = companionFields[column.field];
    if (companions) return areStoredFieldsEqual([column.field, ...companions], draftRow, originalRow);
    const draftValue = getEditableFieldValue(column, draftRow, apiRef, true);
    const originalValue = getEditableFieldValue(column, originalRow, apiRef, false);
    return (
      normalizeEditableFieldValue(column, draftValue)
      === normalizeEditableFieldValue(column, originalValue)
    );
  });
}

/**
 * Whether two row drafts still carry the same values across all editable
 * columns and any extra dialog-edited fields (such as the planting-plan bed).
 * Used to avoid re-sending an unchanged rejected row when Tab crosses a row
 * edge and moves focus to the error banner's actions instead.
 */
export function areRowDraftValuesEqual<T extends object>(
  columns: readonly GridColDef[],
  firstDraft: T,
  secondDraft: T,
  apiRef?: { current: GridApi | null },
  extraFields: readonly string[] = [],
  companionFields: CompanionFields = {},
): boolean {
  const extraFieldSet = extraFields.length > 0 ? new Set(extraFields) : null;
  return columns.every((column) => {
    if (column.editable === false && !extraFieldSet?.has(column.field)) {
      return true;
    }
    const companions = companionFields[column.field];
    if (companions) return areStoredFieldsEqual([column.field, ...companions], firstDraft, secondDraft);
    const firstValue = getEditableFieldValue(column, firstDraft, apiRef, true);
    const secondValue = getEditableFieldValue(column, secondDraft, apiRef, true);
    return (
      normalizeEditableFieldValue(column, firstValue)
      === normalizeEditableFieldValue(column, secondValue)
    );
  });
}
