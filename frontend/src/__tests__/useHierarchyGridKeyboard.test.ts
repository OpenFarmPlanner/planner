import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GridRowModes } from '@mui/x-data-grid';
import type {
  GridCellParams,
  GridColDef,
  GridRowId,
  GridRowModesModel,
} from '@mui/x-data-grid';
import { useHierarchyGridKeyboard } from '../components/hierarchy/hooks/useHierarchyGridKeyboard';
import type { HierarchyRow } from '../components/hierarchy/utils/types';

type KeyboardEventStub = React.KeyboardEvent & {
  defaultMuiPrevented: boolean;
};

type MouseEventStub = React.MouseEvent<HTMLElement> & {
  defaultMuiPrevented: boolean;
};

const columns: GridColDef<HierarchyRow>[] = [
  { field: 'name', editable: true },
  { field: 'length_m', editable: true },
  { field: 'width_m', editable: true },
  { field: 'area_sqm', editable: false },
  { field: 'notes', editable: false },
];

const rows: HierarchyRow[] = [
  {
    id: 'field-1',
    type: 'field',
    name: 'Field 1',
    level: 0,
    hasChildren: true,
    isNew: false,
  },
  {
    id: 101,
    type: 'bed',
    name: 'Bed 1',
    level: 1,
    hasChildren: false,
    isNew: false,
  },
];

const rowsById = new Map(rows.map((row) => [String(row.id), row]));

const makeCellParams = (
  id: GridRowId,
  field: string,
  row = rowsById.get(String(id))!,
): GridCellParams<HierarchyRow> => (({
  id,
  field,
  row,
  isEditable: field === 'name' || field === 'length_m' || field === 'width_m'
}) as GridCellParams<HierarchyRow>);

const makeKeyboardEvent = (key: string, overrides: Partial<KeyboardEventStub> = {}): KeyboardEventStub => (({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  defaultMuiPrevented: false,
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
  currentTarget: document.createElement('div'),
  ...overrides
}) as KeyboardEventStub);

const makeMouseEvent = (): MouseEventStub => ({
  defaultMuiPrevented: false,
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
}) as unknown as MouseEventStub;

const renderKeyboardHook = (
  rowModesModel: GridRowModesModel = {},
  hookRows: HierarchyRow[] = rows,
  options: {
    deferCrossRowEditOnClick?: boolean;
    viewportRowPageSize?: number;
    rootElement?: HTMLElement;
    onRejectedRowEdgeTab?: (rowId: GridRowId, field: string) => boolean;
    holdInvalidEditCell?: (rowId: GridRowId, fromField: string | undefined, toField: string) => boolean;
    onInvalidRowSubmit?: (rowId: GridRowId, field: string) => boolean;
    isSavingNewRow?: (rowId: GridRowId) => boolean;
  } = {},
) => {
  const hookRowsById = new Map(hookRows.map((row) => [String(row.id), row]));
  const discardRowEdit = vi.fn();
  const editInputFocus = vi.fn();
  const focusCell = vi.fn();
  const notesOpen = vi.fn();
  const openContextMenu = vi.fn();
  const rememberFocusedField = vi.fn();
  const rememberRowSnapshot = vi.fn();
  const runAfterRowVisible = vi.fn((_rowId: GridRowId, action: () => void) => action());
  const selectRow = vi.fn();
  const setEditCellValue = vi.fn().mockResolvedValue(true);
  const editInputSelect = vi.fn();
  const setRowModesModel = vi.fn();
  const stopRowEditMode = vi.fn();
  const stopEditingRow = vi.fn();
  const setTreeActive = vi.fn();
  const toggleExpand = vi.fn();
  const scrollToIndexes = vi.fn();

  const api = {
    getAllRowIds: () => hookRows.map((row) => row.id),
    getCellElement: () => {
      const cell = document.createElement('div');
      const input = document.createElement('input');
      input.focus = editInputFocus;
      input.select = editInputSelect;
      cell.append(input);
      return cell;
    },
    getCellParams: (id: GridRowId, field: string) => makeCellParams(id, field, hookRowsById.get(String(id))!),
    getColumnIndexRelativeToVisibleColumns: (field: string) =>
      columns.findIndex((column) => column.field === field),
    getRowIndexRelativeToVisibleRows: (id: GridRowId) =>
      hookRows.findIndex((row) => String(row.id) === String(id)),
    getVisibleColumns: () => columns,
    isCellEditable: (params: GridCellParams<HierarchyRow>) =>
      params.field === 'name' || params.field === 'length_m' || params.field === 'width_m',
    rootElementRef: { current: options.rootElement ?? null },
    scrollToIndexes,
    setCellFocus: focusCell,
    setEditCellValue,
    state: { editRows: {} as Record<string, Record<string, { isProcessingProps?: boolean }>> },
    stopRowEditMode,
  };

  const hook = renderHook(() =>
    useHierarchyGridKeyboard({
      columns,
      deferCrossRowEditOnClick: options.deferCrossRowEditOnClick,
      discardRowEdit,
      getViewportRowPageSize: () => options.viewportRowPageSize ?? 1,
      gridApiRef: { current: api },
      isCellFocusable: (row, field) => field === 'notes' || row.type !== 'location' && field !== 'area_sqm',
      isHierarchyCellAction: (params) => params.field === 'notes',
      notesEditor: { handleOpen: notesOpen },
      openContextMenuForRow: openContextMenu,
      rememberFocusedField,
      rememberRowSnapshot,
      runAfterRowVisible,
      rowModesModel,
      rows: hookRows,
      rowsById: hookRowsById,
      selectRow,
      setRowModesModel,
      setTreeActive,
      onRejectedRowEdgeTab: options.onRejectedRowEdgeTab,
      holdInvalidEditCell: options.holdInvalidEditCell,
      onInvalidRowSubmit: options.onInvalidRowSubmit,
      isSavingNewRow: options.isSavingNewRow,
      stopEditingRow,
      toggleExpand,
    }),
  );

  return {
    ...hook,
    api,
    discardRowEdit,
    editInputFocus,
    editInputSelect,
    focusCell,
    notesOpen,
    openContextMenu,
    rememberFocusedField,
    rememberRowSnapshot,
    runAfterRowVisible,
    scrollToIndexes,
    selectRow,
    setEditCellValue,
    setRowModesModel,
    stopRowEditMode,
    stopEditingRow,
    setTreeActive,
    toggleExpand,
  };
};

describe('useHierarchyGridKeyboard', () => {
  const unsavedBedRow: HierarchyRow = {
    id: -1700000000000,
    type: 'bed',
    name: 'New bed',
    level: 1,
    hasChildren: false,
    isNew: true,
    bedId: -1700000000000,
    field: 1,
  };

  it('skips the calculated area column when tabbing in edit mode', () => {
    const { result, focusCell, selectRow } = renderKeyboardHook({
      'field-1': { mode: GridRowModes.Edit },
    });
    const event = makeKeyboardEvent('Tab');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'width_m'), event);
    });

    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(focusCell).toHaveBeenCalledWith('field-1', 'notes');
    expect(focusCell).not.toHaveBeenCalledWith('field-1', 'area_sqm');
    expect(selectRow).toHaveBeenCalledWith('field-1');
  });

  it.each(['a', 'Enter', 'F2', 'Delete'])('takes no %s on a new row that is still being saved', (key) => {
    const { result, setRowModesModel } = renderKeyboardHook({}, rows, {
      isSavingNewRow: (rowId) => rowId === 'field-1',
    });
    const event = makeKeyboardEvent(key);

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), event);
    });

    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(setRowModesModel).not.toHaveBeenCalled();
  });

  it('starts edit mode from printable keys in view mode', async () => {
    const {
      result,
      editInputFocus,
      editInputSelect,
      focusCell,
      rememberRowSnapshot,
      selectRow,
      setRowModesModel,
      setTreeActive,
    } = renderKeyboardHook();
    const event = makeKeyboardEvent('a');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), event);
    });

    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.stopPropagation).toHaveBeenCalled();
    // The browser types the key into the focused, selected editor.
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(editInputFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(editInputSelect).toHaveBeenCalled();
    expect(focusCell).toHaveBeenCalledWith('field-1', 'name');
    expect(rememberRowSnapshot).toHaveBeenCalledWith('field-1');
    expect(selectRow).toHaveBeenCalledWith('field-1');
    expect(setTreeActive).toHaveBeenCalledWith(true);
    expect(setRowModesModel).toHaveBeenCalledTimes(1);
  });

  it('leaves fast typed keys after the first one to the editor', () => {
    const rowModesModel: GridRowModesModel = {};
    const { result, rerender, editInputSelect, setEditCellValue } = renderKeyboardHook(rowModesModel);
    const params = makeCellParams('field-1', 'length_m');

    act(() => {
      result.current.handleCellKeyDown(params, makeKeyboardEvent('1'));
    });
    rowModesModel['field-1'] = { mode: GridRowModes.Edit };
    rerender();

    for (const key of ['2', ' ', 'Backspace', '3']) {
      const event = makeKeyboardEvent(key, { target: document.createElement('input') } as Partial<KeyboardEventStub>);
      act(() => {
        result.current.handleCellKeyDown(params, event);
      });
      expect(event.preventDefault).not.toHaveBeenCalled();
    }
    expect(editInputSelect).toHaveBeenCalledTimes(1);
    expect(setEditCellValue).not.toHaveBeenCalled();
  });

  it('types the first numeric key into the editor when Tab leaves focus on a new-row cell container', async () => {
    const {
      result,
      editInputFocus,
      editInputSelect,
      focusCell,
      setRowModesModel,
    } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit, fieldToFocus: 'name' } },
      [unsavedBedRow],
    );

    act(() => {
      result.current.handleCellKeyDown(
        makeCellParams(unsavedBedRow.id, 'name', unsavedBedRow),
        makeKeyboardEvent('Tab'),
      );
    });
    expect(focusCell).toHaveBeenLastCalledWith(unsavedBedRow.id, 'length_m');

    const firstKey = makeKeyboardEvent('1', { target: document.createElement('div') } as Partial<KeyboardEventStub>);
    act(() => {
      result.current.handleCellKeyDown(
        makeCellParams(unsavedBedRow.id, 'length_m', unsavedBedRow),
        firstKey,
      );
    });

    expect(firstKey.preventDefault).not.toHaveBeenCalled();
    expect(editInputSelect).toHaveBeenCalledTimes(1);
    expect(setRowModesModel).toHaveBeenCalledTimes(1);
    expect(editInputFocus).toHaveBeenCalledWith({ preventScroll: true });

    act(() => {
      result.current.handleCellKeyDown(
        makeCellParams(unsavedBedRow.id, 'length_m', unsavedBedRow),
        makeKeyboardEvent('Tab'),
      );
    });
    expect(focusCell).toHaveBeenLastCalledWith(unsavedBedRow.id, 'width_m');

    const secondKey = makeKeyboardEvent('2', { target: document.createElement('div') } as Partial<KeyboardEventStub>);
    act(() => {
      result.current.handleCellKeyDown(
        makeCellParams(unsavedBedRow.id, 'width_m', unsavedBedRow),
        secondKey,
      );
    });

    expect(secondKey.preventDefault).not.toHaveBeenCalled();
    expect(editInputSelect).toHaveBeenCalledTimes(2);
  });

  it('keeps direct typing active after Shift+Tab returns to an editable new-row cell', async () => {
    const { result, editInputSelect, focusCell } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit, fieldToFocus: 'width_m' } },
      [unsavedBedRow],
    );

    act(() => {
      result.current.handleCellKeyDown(
        makeCellParams(unsavedBedRow.id, 'width_m', unsavedBedRow),
        makeKeyboardEvent('Tab', { shiftKey: true }),
      );
    });
    expect(focusCell).toHaveBeenLastCalledWith(unsavedBedRow.id, 'length_m');

    const event = makeKeyboardEvent('3', { target: document.createElement('div') } as Partial<KeyboardEventStub>);
    act(() => {
      result.current.handleCellKeyDown(makeCellParams(unsavedBedRow.id, 'length_m', unsavedBedRow), event);
    });

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(editInputSelect).toHaveBeenCalled();
  });

  it('keeps direct typing active after clicking an editable cell in a new row', async () => {
    const { result, editInputSelect, selectRow } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit, fieldToFocus: 'name' } },
      [unsavedBedRow],
    );

    act(() => {
      result.current.handleCellClick(makeCellParams(unsavedBedRow.id, 'width_m', unsavedBedRow), makeMouseEvent());
    });
    expect(selectRow).toHaveBeenCalledWith(unsavedBedRow.id);

    const event = makeKeyboardEvent('4', { target: document.createElement('div') } as Partial<KeyboardEventStub>);
    act(() => {
      result.current.handleCellKeyDown(makeCellParams(unsavedBedRow.id, 'width_m', unsavedBedRow), event);
    });

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(editInputSelect).toHaveBeenCalled();
  });

  it('does not replace values when printable keys come from an already focused editor input', () => {
    const { result, setEditCellValue } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit, fieldToFocus: 'length_m' } },
      [unsavedBedRow],
    );
    const input = document.createElement('input');
    const event = makeKeyboardEvent('5', { target: input } as Partial<KeyboardEventStub>);

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(unsavedBedRow.id, 'length_m', unsavedBedRow), event);
    });

    expect(event.defaultMuiPrevented).toBe(false);
    expect(setEditCellValue).not.toHaveBeenCalled();
  });

  it('keeps calculated cells protected from direct printable editing', () => {
    const { result, setEditCellValue, setRowModesModel } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit, fieldToFocus: 'name' } },
      [unsavedBedRow],
    );
    const event = makeKeyboardEvent('9');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(unsavedBedRow.id, 'area_sqm', unsavedBedRow), event);
    });

    expect(event.defaultMuiPrevented).toBe(false);
    expect(setEditCellValue).not.toHaveBeenCalled();
    expect(setRowModesModel).not.toHaveBeenCalled();
  });

  it('suppresses modified printable shortcuts in view mode without entering edit mode', () => {
    const { result, setRowModesModel } = renderKeyboardHook();
    const event = makeKeyboardEvent('T', { altKey: true });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), event);
    });

    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(setRowModesModel).not.toHaveBeenCalled();
  });

  it('blocks non-focusable calculated-cell clicks before row selection or editing', () => {
    const { result, rememberRowSnapshot, selectRow, setRowModesModel } = renderKeyboardHook();
    const event = makeMouseEvent();

    act(() => {
      result.current.handleCellClick(makeCellParams('field-1', 'area_sqm'), event);
    });

    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(rememberRowSnapshot).not.toHaveBeenCalled();
    expect(selectRow).not.toHaveBeenCalled();
    expect(setRowModesModel).not.toHaveBeenCalled();
  });

  it('lets Enter on a closed select editor open its menu without saving the row', () => {
    const { result } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
    const combobox = document.createElement('div');
    combobox.setAttribute('role', 'combobox');
    const event = makeKeyboardEvent('Enter', { target: combobox });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(101, 'light_condition'), event);
    });

    // MUI's row-edit Enter (save) is suppressed; the Select's own handler opens the menu.
    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('keeps the grid default Enter save on a text editor in an edited row', () => {
    const onInvalidRowSubmit = vi.fn(() => false);
    const { result } = renderKeyboardHook(
      { 101: { mode: GridRowModes.Edit } },
      rows,
      { onInvalidRowSubmit },
    );
    const event = makeKeyboardEvent('Enter', { target: document.createElement('input') });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(101, 'length_m'), event);
    });

    expect(onInvalidRowSubmit).toHaveBeenCalledWith(101, 'length_m');
    expect(event.defaultMuiPrevented).toBe(false);
  });

  it('prevents MUI Enter stop when onInvalidRowSubmit rejects a nameless edited row', () => {
    const onInvalidRowSubmit = vi.fn(() => true);
    const { result } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit } },
      [unsavedBedRow],
      { onInvalidRowSubmit },
    );
    const event = makeKeyboardEvent('Enter', { target: document.createElement('input') });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(unsavedBedRow.id, 'name', unsavedBedRow), event);
    });

    expect(onInvalidRowSubmit).toHaveBeenCalledWith(unsavedBedRow.id, 'name');
    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
  });

  it('skips stopEditingRow on Ctrl+Enter when onInvalidRowSubmit rejects a nameless edited row', () => {
    const onInvalidRowSubmit = vi.fn(() => true);
    const { result, stopEditingRow } = renderKeyboardHook(
      { [unsavedBedRow.id]: { mode: GridRowModes.Edit } },
      [unsavedBedRow],
      { onInvalidRowSubmit },
    );
    const event = makeKeyboardEvent('Enter', { ctrlKey: true, target: document.createElement('input') });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(unsavedBedRow.id, 'name', unsavedBedRow), event);
    });

    expect(onInvalidRowSubmit).toHaveBeenCalledWith(unsavedBedRow.id, 'name');
    expect(event.defaultMuiPrevented).toBe(true);
    expect(stopEditingRow).not.toHaveBeenCalled();
  });

  describe.each([
    ['Ctrl', { ctrlKey: true }],
    ['Cmd', { metaKey: true }],
  ])('%s+Enter in an edited row', (_name, modifier) => {
    const combobox = (): HTMLElement => {
      const element = document.createElement('div');
      element.setAttribute('role', 'combobox');
      return element;
    };

    it.each([
      ['a select editor', 'light_condition', combobox],
      ['a text editor', 'length_m', () => document.createElement('input')],
    ])('saves the row once from %s through the click-away path', (_label, field, makeTarget) => {
      const { result, stopEditingRow } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
      const event = makeKeyboardEvent('Enter', { ...modifier, target: makeTarget() });

      act(() => {
        result.current.handleCellKeyDown(makeCellParams(101, field), event);
      });

      expect(event.defaultMuiPrevented).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(stopEditingRow).toHaveBeenCalledTimes(1);
      expect(stopEditingRow).toHaveBeenCalledWith(101);
    });

    it('ignores auto-repeated key events', () => {
      const { result, stopEditingRow } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
      const event = makeKeyboardEvent('Enter', { ...modifier, repeat: true, target: combobox() });

      act(() => {
        result.current.handleCellKeyDown(makeCellParams(101, 'light_condition'), event);
      });

      expect(event.defaultMuiPrevented).toBe(true);
      expect(stopEditingRow).not.toHaveBeenCalled();
    });

    it('does nothing for a row that is not being edited', () => {
      const { result, stopEditingRow } = renderKeyboardHook();
      const event = makeKeyboardEvent('Enter', { ...modifier });

      act(() => {
        result.current.handleCellKeyDown(makeCellParams(101, 'length_m'), event);
      });

      expect(stopEditingRow).not.toHaveBeenCalled();
    });
  });

  describe('Ctrl+Enter in an open option list of a select editor (dropdown-cell entry)', () => {
    const openListOption = (): HTMLElement => {
      const listbox = document.createElement('ul');
      listbox.setAttribute('role', 'listbox');
      const option = document.createElement('li');
      option.setAttribute('role', 'option');
      listbox.append(option);
      return option;
    };

    it('saves once the option the list just accepted has been processed, not before', async () => {
      const { api, result, stopEditingRow } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
      api.state.editRows['101'] = {
        name: { isProcessingProps: true },
        light_condition: { isProcessingProps: false },
      };
      const event = makeKeyboardEvent('Enter', { ctrlKey: true, target: openListOption() });

      act(() => {
        result.current.handleCellKeyDown(makeCellParams(101, 'light_condition'), event);
      });

      expect(event.defaultMuiPrevented).toBe(true);
      expect(stopEditingRow).not.toHaveBeenCalled();

      api.state.editRows['101'].name.isProcessingProps = false;
      await waitFor(() => expect(stopEditingRow).toHaveBeenCalledTimes(1));
      expect(stopEditingRow).toHaveBeenCalledWith(101);
    });

    it('saves only once when Ctrl+Enter is pressed again while the first save waits', async () => {
      const { api, result, stopEditingRow } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
      api.state.editRows['101'] = { name: { isProcessingProps: true } };

      act(() => {
        result.current.handleCellKeyDown(
          makeCellParams(101, 'light_condition'),
          makeKeyboardEvent('Enter', { ctrlKey: true, target: openListOption() }),
        );
        result.current.handleCellKeyDown(
          makeCellParams(101, 'light_condition'),
          makeKeyboardEvent('Enter', { ctrlKey: true, target: openListOption() }),
        );
      });
      api.state.editRows['101'].name.isProcessingProps = false;

      await waitFor(() => expect(stopEditingRow).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(stopEditingRow).toHaveBeenCalledTimes(1);
    });

    it('keeps MUI from moving the grid focus out of the list when Ctrl is pressed', () => {
      const { focusCell, result } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
      const event = makeKeyboardEvent('Control', { ctrlKey: true, target: openListOption() });

      act(() => {
        result.current.handleCellKeyDown(makeCellParams(101, 'light_condition'), event);
      });

      expect(event.defaultMuiPrevented).toBe(true);
      expect(focusCell).not.toHaveBeenCalled();
    });

    it('leaves a Ctrl keydown outside an option list to MUI', () => {
      const { result } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });
      const event = makeKeyboardEvent('Control', { ctrlKey: true, target: document.createElement('input') });

      act(() => {
        result.current.handleCellKeyDown(makeCellParams(101, 'length_m'), event);
      });

      expect(event.defaultMuiPrevented).toBe(false);
    });
  });

  it('does not treat Ctrl+Shift+Enter or Alt+Ctrl+Enter as the row save shortcut', () => {
    const { result, stopEditingRow } = renderKeyboardHook({ 101: { mode: GridRowModes.Edit } });

    act(() => {
      result.current.handleCellKeyDown(
        makeCellParams(101, 'length_m'),
        makeKeyboardEvent('Enter', { ctrlKey: true, shiftKey: true, target: document.createElement('input') }),
      );
      result.current.handleCellKeyDown(
        makeCellParams(101, 'length_m'),
        makeKeyboardEvent('Enter', { ctrlKey: true, altKey: true, target: document.createElement('input') }),
      );
    });

    expect(stopEditingRow).not.toHaveBeenCalled();
  });

  it('opens notes from the keyboard without starting row edit mode', () => {
    const { result, notesOpen, setRowModesModel } = renderKeyboardHook();
    const event = makeKeyboardEvent('Enter');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'notes'), event);
    });

    expect(event.defaultMuiPrevented).toBe(true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(notesOpen).toHaveBeenCalledWith('field-1', 'notes');
    expect(setRowModesModel).not.toHaveBeenCalled();
  });

  it('commits the active row edit before clicking into another editable row on desktop', () => {
    const { result, discardRowEdit, selectRow, setRowModesModel, stopEditingRow } = renderKeyboardHook({
      'field-1': { mode: GridRowModes.Edit },
    });

    act(() => {
      result.current.handleCellClick(makeCellParams(101, 'name'), makeMouseEvent());
    });

    expect(stopEditingRow).toHaveBeenCalledWith('field-1');
    expect(discardRowEdit).not.toHaveBeenCalled();
    expect(selectRow).toHaveBeenCalledWith(101);
    expect(setRowModesModel).toHaveBeenCalledTimes(1);
  });

  it('does not start another row edit from the first touch click after ending the active row edit', () => {
    const { result, discardRowEdit, selectRow, setRowModesModel, stopEditingRow } = renderKeyboardHook(
      { 'field-1': { mode: GridRowModes.Edit } },
      rows,
      { deferCrossRowEditOnClick: true },
    );

    act(() => {
      result.current.handleCellClick(makeCellParams(101, 'name'), makeMouseEvent());
    });

    expect(stopEditingRow).toHaveBeenCalledWith('field-1');
    expect(discardRowEdit).not.toHaveBeenCalled();
    expect(selectRow).toHaveBeenCalledWith(101);
    expect(setRowModesModel).not.toHaveBeenCalled();
  });

  it('still starts row edit with one touch click when no row is already being edited', () => {
    const { result, setRowModesModel } = renderKeyboardHook(
      {},
      rows,
      { deferCrossRowEditOnClick: true },
    );

    act(() => {
      result.current.handleCellClick(makeCellParams(101, 'name'), makeMouseEvent());
    });

    expect(setRowModesModel).toHaveBeenCalledTimes(1);
  });

  it('uses spacebar for expandable rows and blocks default grid focus jumps for leaf rows', () => {
    const { result, toggleExpand } = renderKeyboardHook();
    const expandableEvent = makeKeyboardEvent(' ');
    const leafEvent = makeKeyboardEvent(' ');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), expandableEvent);
      result.current.handleCellKeyDown(makeCellParams(101, 'name'), leafEvent);
    });

    expect(expandableEvent.defaultMuiPrevented).toBe(true);
    expect(expandableEvent.preventDefault).toHaveBeenCalled();
    expect(toggleExpand).toHaveBeenCalledWith('field-1');
    expect(leafEvent.defaultMuiPrevented).toBe(true);
    expect(leafEvent.preventDefault).toHaveBeenCalled();
    expect(toggleExpand).toHaveBeenCalledTimes(1);
  });

  it('Ctrl+End jumps to the last row of the complete dataset, not just the current cell', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
      { id: 103, type: 'bed', name: 'Bed 3', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, runAfterRowVisible, selectRow } = renderKeyboardHook({}, manyRows);
    const event = makeKeyboardEvent('End', { ctrlKey: true });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name', manyRows[0]), event);
    });

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.defaultMuiPrevented).toBe(true);
    expect(selectRow).toHaveBeenCalledWith(103);
    expect(runAfterRowVisible).toHaveBeenCalledWith(103, expect.any(Function));
    expect(focusCell).toHaveBeenCalledWith(103, 'notes');
  });

  it('Ctrl+Home jumps to the first row of the complete dataset', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, selectRow } = renderKeyboardHook({}, manyRows);
    const event = makeKeyboardEvent('Home', { ctrlKey: true });

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(102, 'name', manyRows[2]), event);
    });

    expect(selectRow).toHaveBeenCalledWith('field-1');
    expect(focusCell).toHaveBeenCalledWith('field-1', 'name');
  });

  it('bare Home/End are left to the grid default (no navigation, not marked handled)', () => {
    const { result, selectRow } = renderKeyboardHook();
    const homeEvent = makeKeyboardEvent('Home');
    const endEvent = makeKeyboardEvent('End');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), homeEvent);
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), endEvent);
    });

    expect(homeEvent.preventDefault).not.toHaveBeenCalled();
    expect(endEvent.preventDefault).not.toHaveBeenCalled();
    expect(selectRow).not.toHaveBeenCalled();
  });

  it('PageDown moves a page of rows forward across the complete dataset', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, runAfterRowVisible, selectRow } = renderKeyboardHook({}, manyRows);
    const event = makeKeyboardEvent('PageDown');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name', manyRows[0]), event);
    });

    expect(event.preventDefault).toHaveBeenCalled();
    expect(selectRow).toHaveBeenCalledWith(101);
    expect(runAfterRowVisible).toHaveBeenCalledWith(101, expect.any(Function));
    expect(focusCell).toHaveBeenCalledWith(101, 'name');
  });

  it('PageDown moves a full visible page, not a single row, when several rows fit in the viewport', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
      { id: 103, type: 'bed', name: 'Bed 3', level: 1, hasChildren: false, isNew: false },
      { id: 104, type: 'bed', name: 'Bed 4', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, selectRow } = renderKeyboardHook({}, manyRows, { viewportRowPageSize: 3 });
    const event = makeKeyboardEvent('PageDown');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams('field-1', 'name', manyRows[0]), event);
    });

    expect(selectRow).toHaveBeenCalledWith(103);
    expect(focusCell).toHaveBeenCalledWith(103, 'name');
  });

  it('PageUp moves a full visible page back up', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
      { id: 103, type: 'bed', name: 'Bed 3', level: 1, hasChildren: false, isNew: false },
      { id: 104, type: 'bed', name: 'Bed 4', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, selectRow } = renderKeyboardHook({}, manyRows, { viewportRowPageSize: 3 });
    const event = makeKeyboardEvent('PageUp');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(104, 'name', manyRows[4]), event);
    });

    expect(selectRow).toHaveBeenCalledWith(101);
    expect(focusCell).toHaveBeenCalledWith(101, 'name');
  });

  it('PageDown near the end clamps to the last row instead of overshooting', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, selectRow } = renderKeyboardHook({}, manyRows, { viewportRowPageSize: 10 });
    const event = makeKeyboardEvent('PageDown');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(101, 'name', manyRows[1]), event);
    });

    expect(selectRow).toHaveBeenCalledWith(102);
    expect(focusCell).toHaveBeenCalledWith(102, 'name');
  });

  it('PageDown on the last row stays put instead of handing the key to the grid default', () => {
    // MUI's own paging resolves against its mounted row window, so letting the
    // key through at the dataset edge can move focus to a row that isn't
    // rendered — which loses keyboard focus entirely.
    const { result, focusCell, selectRow } = renderKeyboardHook({}, rows, { viewportRowPageSize: 10 });
    const event = makeKeyboardEvent('PageDown');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(101, 'name', rows[rows.length - 1]), event);
    });

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.defaultMuiPrevented).toBe(true);
    expect(selectRow).not.toHaveBeenCalled();
    expect(focusCell).not.toHaveBeenCalled();
  });

  it('PageUp near the start clamps to the first row instead of undershooting', () => {
    const manyRows: HierarchyRow[] = [
      ...rows,
      { id: 102, type: 'bed', name: 'Bed 2', level: 1, hasChildren: false, isNew: false },
    ];
    const { result, focusCell, selectRow } = renderKeyboardHook({}, manyRows, { viewportRowPageSize: 10 });
    const event = makeKeyboardEvent('PageUp');

    act(() => {
      result.current.handleCellKeyDown(makeCellParams(101, 'name', manyRows[1]), event);
    });

    expect(selectRow).toHaveBeenCalledWith('field-1');
    expect(focusCell).toHaveBeenCalledWith('field-1', 'name');
  });

  describe('Tab leaving the controls in a column header', () => {
    const mountGridWithHeaderControls = () => {
      const before = document.createElement('button');
      before.textContent = 'Tabelle exportieren';
      const root = document.createElement('div');
      const header = document.createElement('div');
      header.setAttribute('role', 'columnheader');
      header.tabIndex = 0;
      const collapse = document.createElement('button');
      const expand = document.createElement('button');
      header.append(collapse, expand);
      const cell = document.createElement('div');
      cell.setAttribute('role', 'gridcell');
      cell.tabIndex = -1;
      root.append(header, cell);
      document.body.append(before, root);
      return { before, root, collapse, expand, cell };
    };

    afterEach(() => {
      document.body.innerHTML = '';
    });

    it('sends Shift+Tab from the first header control to the control before the table', () => {
      const { before, root, collapse } = mountGridWithHeaderControls();
      const { result } = renderKeyboardHook({}, rows, { rootElement: root });
      const event = makeKeyboardEvent('Tab', { shiftKey: true, target: collapse });

      act(() => result.current.handleHeaderControlTab(event));

      expect(event.preventDefault).toHaveBeenCalled();
      expect(document.activeElement).toBe(before);
    });

    it('leaves Tab between two controls of the same header to the browser', () => {
      const { root, collapse, expand } = mountGridWithHeaderControls();
      const { result, focusCell } = renderKeyboardHook({}, rows, { rootElement: root });

      const forward = makeKeyboardEvent('Tab', { target: collapse });
      const backward = makeKeyboardEvent('Tab', { shiftKey: true, target: expand });
      act(() => {
        result.current.handleHeaderControlTab(forward);
        result.current.handleHeaderControlTab(backward);
      });

      expect(forward.preventDefault).not.toHaveBeenCalled();
      expect(backward.preventDefault).not.toHaveBeenCalled();
      expect(focusCell).not.toHaveBeenCalled();
    });

    it('enters the table at its first cell on Tab from the last header control', () => {
      const { root, expand } = mountGridWithHeaderControls();
      const { result, focusCell, selectRow, setTreeActive } = renderKeyboardHook({}, rows, { rootElement: root });
      const event = makeKeyboardEvent('Tab', { target: expand });

      act(() => result.current.handleHeaderControlTab(event));

      expect(event.preventDefault).toHaveBeenCalled();
      expect(selectRow).toHaveBeenCalledWith('field-1');
      expect(setTreeActive).toHaveBeenCalledWith(true);
      expect(focusCell).toHaveBeenCalledWith('field-1', 'name');
    });

    it('lets Tab reach a cell that already holds the grid\'s tab stop', () => {
      const { root, expand, cell } = mountGridWithHeaderControls();
      cell.tabIndex = 0;
      const { result, focusCell } = renderKeyboardHook({}, rows, { rootElement: root });
      const event = makeKeyboardEvent('Tab', { target: expand });

      act(() => result.current.handleHeaderControlTab(event));

      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(focusCell).not.toHaveBeenCalled();
    });

    it('ignores Tab on the header itself and on cells', () => {
      const { root, cell } = mountGridWithHeaderControls();
      const { result } = renderKeyboardHook({}, rows, { rootElement: root });
      const header = root.querySelector<HTMLElement>('[role="columnheader"]')!;
      const onHeader = makeKeyboardEvent('Tab', { shiftKey: true, target: header });
      const onCell = makeKeyboardEvent('Tab', { target: cell });

      act(() => {
        result.current.handleHeaderControlTab(onHeader);
        result.current.handleHeaderControlTab(onCell);
      });

      expect(onHeader.preventDefault).not.toHaveBeenCalled();
      expect(onCell.preventDefault).not.toHaveBeenCalled();
    });
  });

  describe('rejected row edge Tab navigation (#2844)', () => {
    it('invokes onRejectedRowEdgeTab on Tab at the last cell and Shift+Tab at the first cell in edit mode', () => {
      const onRejectedRowEdgeTab = vi.fn(() => true);
      const { result } = renderKeyboardHook(
        { 'field-1': { mode: GridRowModes.Edit } },
        rows,
        { onRejectedRowEdgeTab },
      );

      const forwardEdge = makeKeyboardEvent('Tab');
      act(() => {
        result.current.handleCellKeyDown(makeCellParams('field-1', 'notes'), forwardEdge);
      });
      expect(onRejectedRowEdgeTab).toHaveBeenCalledWith('field-1', 'notes');
      expect(forwardEdge.preventDefault).toHaveBeenCalled();
      expect(forwardEdge.stopPropagation).toHaveBeenCalled();
      expect(forwardEdge.defaultMuiPrevented).toBe(true);

      const backwardEdge = makeKeyboardEvent('Tab', { shiftKey: true });
      act(() => {
        result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), backwardEdge);
      });
      expect(onRejectedRowEdgeTab).toHaveBeenCalledTimes(2);
      expect(backwardEdge.preventDefault).toHaveBeenCalled();
      expect(backwardEdge.stopPropagation).toHaveBeenCalled();
      expect(backwardEdge.defaultMuiPrevented).toBe(true);
    });

    it('does not invoke onRejectedRowEdgeTab mid-row or prevent default when callback returns false', () => {
      const onRejectedRowEdgeTab = vi.fn(() => false);
      const { result, focusCell } = renderKeyboardHook(
        { 'field-1': { mode: GridRowModes.Edit } },
        rows,
        { onRejectedRowEdgeTab },
      );

      const midRow = makeKeyboardEvent('Tab');
      act(() => {
        result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), midRow);
      });
      expect(onRejectedRowEdgeTab).not.toHaveBeenCalled();
      expect(focusCell).toHaveBeenCalledWith('field-1', 'length_m');

      const backwardEdge = makeKeyboardEvent('Tab', { shiftKey: true });
      act(() => {
        result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), backwardEdge);
      });
      expect(onRejectedRowEdgeTab).toHaveBeenCalledWith('field-1', 'name');
      expect(backwardEdge.preventDefault).not.toHaveBeenCalled();
      expect(backwardEdge.defaultMuiPrevented).toBe(false);
    });

    it('keeps the focus when holdInvalidEditCell holds a Tab inside the row (#3458)', () => {
      const holdInvalidEditCell = vi.fn(() => true);
      const { result, focusCell } = renderKeyboardHook(
        { 'field-1': { mode: GridRowModes.Edit } },
        rows,
        { holdInvalidEditCell },
      );
      const event = makeKeyboardEvent('Tab');

      act(() => {
        result.current.handleCellKeyDown(makeCellParams('field-1', 'name'), event);
      });

      expect(holdInvalidEditCell).toHaveBeenCalledWith('field-1', 'name', 'length_m');
      expect(event.preventDefault).toHaveBeenCalled();
      expect(event.defaultMuiPrevented).toBe(true);
      expect(focusCell).not.toHaveBeenCalled();
    });
  });
});
