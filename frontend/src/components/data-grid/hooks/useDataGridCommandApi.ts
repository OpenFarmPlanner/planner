import { useLayoutEffect } from 'react';
import { GridRowModes } from '@mui/x-data-grid';
import type { GridRowId, GridRowModesModel } from '@mui/x-data-grid';
import type { Dispatch, MutableRefObject, ReactNode, SetStateAction } from 'react';
import type { EditableDataGridCommandApi, EditableRow } from '../types';

type RestartRowEditsOptions<T> = {
  keepFocus?: boolean;
  getValues?: (row: T) => Partial<T>;
  onlyMissingEditors?: boolean;
};

interface UseDataGridCommandApiParams<T extends EditableRow> {
  commandApiRef?: MutableRefObject<EditableDataGridCommandApi | null>;
  selectedRowIds: GridRowId[];
  deleteRowCommandRef: MutableRefObject<(rowId: GridRowId) => void>;
  handleAddClick: () => void;
  handleEditSelectedRow: () => void;
  handleDeleteSelectedRow: () => void;
  setRowModesModel: Dispatch<SetStateAction<GridRowModesModel>>;
  applyDraftValues: (rowId: GridRowId, values: Partial<T>) => Promise<void>;
  commitDraftValues: (rowId: GridRowId, values: Partial<T>) => Promise<void>;
  applyDialogEditValues: (rowId: GridRowId, values: Partial<T>) => Promise<boolean>;
  applySavedRowValues: (rowId: GridRowId, values: Partial<T>) => void;
  resolveSaveError: (rowId: GridRowId, values: Partial<T>, focusField: string) => Promise<void>;
  restoreDraftValues: (rowId: GridRowId, values: Partial<T>, focusField: string) => Promise<boolean>;
  restartRowEdits: (
    matches: (row: T) => boolean,
    options?: RestartRowEditsOptions<T>,
  ) => void;
  setEditCellValues: (rowId: GridRowId, getValues: (row: T) => Partial<T>) => Promise<void>;
  showEditError: (message: string, action: ReactNode) => void;
  clearEditError: (message: string) => void;
  focusEditErrorAction: () => void;
  hasUnsavedChanges: boolean;
  reload: () => Promise<void>;
  focusTable: () => void;
  openRowById: (rowId: GridRowId, options?: { startEdit?: boolean }) => void;
}

export function useDataGridCommandApi<T extends EditableRow>({
  commandApiRef,
  selectedRowIds,
  deleteRowCommandRef,
  handleAddClick,
  handleEditSelectedRow,
  handleDeleteSelectedRow,
  setRowModesModel,
  applyDraftValues,
  commitDraftValues,
  applyDialogEditValues,
  applySavedRowValues,
  resolveSaveError,
  restoreDraftValues,
  restartRowEdits,
  setEditCellValues,
  showEditError,
  clearEditError,
  focusEditErrorAction,
  hasUnsavedChanges,
  reload,
  focusTable,
  openRowById,
}: UseDataGridCommandApiParams<T>): void {
  // A layout effect: a cell that opens its editor in the same commit calls a command from its own
  // effect, which runs before this component's passive ones would have set the ref again (#3346).
  useLayoutEffect(() => {
    if (!commandApiRef) {
      return;
    }

    commandApiRef.current = {
      addRow: handleAddClick,
      editSelectedRow: handleEditSelectedRow,
      deleteSelectedRow: handleDeleteSelectedRow,
      deleteRow: (rowId) => deleteRowCommandRef.current(rowId),
      getSelectedRowId: () => selectedRowIds[0] ?? null,
      setDraftValues: async (rowId, values) => {
        await applyDraftValues(rowId, values as Partial<T>);
        setRowModesModel((previousModel) => ({
          ...previousModel,
          [rowId]: {
            ...(previousModel[rowId] ?? {}),
            mode: GridRowModes.Edit,
          },
        }));
      },
      commitDraftValues: async (rowId, values) => {
        await commitDraftValues(rowId, values as Partial<T>);
      },
      applyDialogEditValues: (rowId, values) => applyDialogEditValues(rowId, values as Partial<T>),
      applySavedRowValues: (rowId, values) => applySavedRowValues(rowId, values as Partial<T>),
      resolveSaveError: (rowId, values, focusField) => resolveSaveError(rowId, values as Partial<T>, focusField),
      restoreDraftValues: (rowId, values, focusField) => (
        restoreDraftValues(rowId, values as Partial<T>, focusField)
      ),
      restartRowEdits: (matches, options) => restartRowEdits(
        matches as (row: T) => boolean,
        options as RestartRowEditsOptions<T> | undefined,
      ),
      setEditCellValues: (rowId, getValues) => setEditCellValues(rowId, (row) => getValues(row) as Partial<T>),
      showEditError,
      clearEditError,
      focusEditErrorAction,
      hasUnsavedChanges: () => hasUnsavedChanges,
      reload,
      focusTable,
      openRowById,
    };

    return () => {
      commandApiRef.current = null;
    };
  }, [
    applyDialogEditValues,
    applySavedRowValues,
    applyDraftValues,
    commandApiRef,
    commitDraftValues,
    deleteRowCommandRef,
    focusTable,
    handleAddClick,
    handleDeleteSelectedRow,
    handleEditSelectedRow,
    openRowById,
    reload,
    resolveSaveError,
    restoreDraftValues,
    restartRowEdits,
    setEditCellValues,
    showEditError,
    clearEditError,
    focusEditErrorAction,
    hasUnsavedChanges,
    selectedRowIds,
    setRowModesModel,
  ]);
}
