import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GridCellParams, GridColDef, GridRowModesModel } from '@mui/x-data-grid';
import { createHintHarness } from './helpers/accountHints';
import { EDIT_HINT_DELAY_MS, useSpreadsheetCellEditing } from '../components/data-grid/useSpreadsheetCellEditing';
import { EDITABLE_CELL_CLASS } from '../components/data-grid/styles';

interface TestRow {
  id: number;
  name: string;
  type: 'bed' | 'group';
}

const makeCellParams = (
  overrides: Partial<GridCellParams<TestRow>> & { columnType?: GridColDef['type'] } = {},
): GridCellParams<TestRow> => {
  const { columnType = 'string', ...rest } = overrides;
  return {
    id: 1,
    field: 'name',
    isEditable: true,
    row: { id: 1, name: 'Beet 1', type: 'bed' },
    colDef: { field: rest.field ?? 'name', type: columnType } as GridColDef,
    ...rest,
  } as GridCellParams<TestRow>;
};

const makeMouseEvent = (
  overrides: { detail?: number; pointerType?: string; target?: Element } = {},
): React.MouseEvent => {
  const cell = document.createElement('div');
  document.body.appendChild(cell);
  return {
    detail: overrides.detail ?? 1,
    button: 0,
    target: overrides.target ?? cell,
    currentTarget: cell,
    nativeEvent: { pointerType: overrides.pointerType ?? 'mouse' },
  } as unknown as React.MouseEvent;
};

const makeKeyEvent = (key: string): React.KeyboardEvent => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  target: document.createElement('div'),
  nativeEvent: { isComposing: false },
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
} as unknown as React.KeyboardEvent);

const renderCellEditing = (spreadsheetMode = true) => {
  const cellElement = document.createElement('div');
  const input = document.createElement('input');
  input.value = 'Beet 1';
  cellElement.append(input);
  const apiRef = {
    current: {
      getCellElement: vi.fn(() => cellElement),
      isCellEditable: vi.fn(() => true),
      setCellFocus: vi.fn(),
      setEditCellValue: vi.fn(() => true),
    },
  };
  const onEditStarted = vi.fn();
  const { Wrapper } = createHintHarness();
  const hook = renderHook(() => {
    const [rowModesModel, setRowModesModel] = useState<GridRowModesModel>({});
    const cellEditing = useSpreadsheetCellEditing<TestRow>({
      spreadsheetMode,
      apiRef,
      rowModesModel,
      setRowModesModel,
      isCellEditable: (params) => params.field !== 'notes',
      isHintEligible: (params) => params.row?.type === 'bed',
      onEditStarted,
    });
    return { cellEditing, rowModesModel };
  }, { wrapper: Wrapper });
  return { ...hook, apiRef, input, onEditStarted };
};

const isEditing = (rowModesModel: GridRowModesModel): boolean => rowModesModel[1]?.mode === 'edit';

describe('useSpreadsheetCellEditing', () => {
  it('only selects on a single click', () => {
    const { result } = renderCellEditing();

    act(() => {
      result.current.cellEditing.handleCellClick(makeCellParams(), makeMouseEvent());
    });

    expect(isEditing(result.current.rowModesModel)).toBe(false);
  });

  it.each([
    ['double click', (editing: ReturnType<typeof renderCellEditing>['result']['current']['cellEditing']) => {
      editing.handleCellDoubleClick(makeCellParams(), makeMouseEvent({ detail: 2 }));
    }],
    ['Enter', (editing: ReturnType<typeof renderCellEditing>['result']['current']['cellEditing']) => {
      editing.handleCellKeyDown(makeCellParams(), makeKeyEvent('Enter'));
    }],
    ['F2', (editing: ReturnType<typeof renderCellEditing>['result']['current']['cellEditing']) => {
      editing.handleCellKeyDown(makeCellParams(), makeKeyEvent('F2'));
    }],
    ['typing', (editing: ReturnType<typeof renderCellEditing>['result']['current']['cellEditing']) => {
      editing.handleCellKeyDown(makeCellParams(), makeKeyEvent('B'));
    }],
  ])('starts editing with %s', (_trigger, startEdit) => {
    const { result, onEditStarted } = renderCellEditing();

    act(() => startEdit(result.current.cellEditing));

    expect(isEditing(result.current.rowModesModel)).toBe(true);
    expect(onEditStarted).toHaveBeenCalledTimes(1);
  });

  it('selects the editor text so that the typed character replaces the value', () => {
    const { result, input } = renderCellEditing();
    const event = makeKeyEvent('B');

    act(() => {
      result.current.cellEditing.handleCellKeyDown(makeCellParams(), event);
    });

    expect(isEditing(result.current.rowModesModel)).toBe(true);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    // The browser types the key itself.
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it.each([
    ['singleSelect', '1'],
    ['date', 'B'],
  ] as const)('does not start a %s cell by typing %s, only by Enter', (columnType, key) => {
    const { result, apiRef } = renderCellEditing();
    const params = makeCellParams({ columnType });

    act(() => {
      result.current.cellEditing.handleCellKeyDown(params, makeKeyEvent(key));
    });
    expect(isEditing(result.current.rowModesModel)).toBe(false);
    expect(apiRef.current.setEditCellValue).not.toHaveBeenCalled();

    act(() => {
      result.current.cellEditing.handleCellKeyDown(params, makeKeyEvent('Enter'));
    });
    expect(isEditing(result.current.rowModesModel)).toBe(true);
  });

  it('lets a digit typed on a date cell replace its value like on any other cell', () => {
    const { result, input } = renderCellEditing();
    const event = makeKeyEvent('1');

    act(() => {
      result.current.cellEditing.handleCellKeyDown(makeCellParams({ columnType: 'date' }), event);
    });

    expect(isEditing(result.current.rowModesModel)).toBe(true);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('ignores a double click on a control inside the cell', () => {
    const { result } = renderCellEditing();
    const event = makeMouseEvent({ detail: 2 });
    const button = document.createElement('button');
    (event.currentTarget as Element).appendChild(button);
    Object.assign(event, { target: button });

    act(() => result.current.cellEditing.handleCellDoubleClick(makeCellParams(), event));

    expect(isEditing(result.current.rowModesModel)).toBe(false);
  });

  it('keeps tap-to-edit outside the spreadsheet mode', () => {
    const { result } = renderCellEditing(false);

    act(() => {
      result.current.cellEditing.handleCellClick(makeCellParams(), makeMouseEvent({ pointerType: 'touch' }));
    });

    expect(isEditing(result.current.rowModesModel)).toBe(true);
  });

  describe('edit hint', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const click = (
      result: ReturnType<typeof renderCellEditing>['result'],
      params = makeCellParams(),
      event = makeMouseEvent(),
    ) => {
      act(() => {
        result.current.cellEditing.handleCellClick(params, event);
      });
    };

    const waitOutDoubleClickInterval = () => {
      act(() => {
        vi.advanceTimersByTime(EDIT_HINT_DELAY_MS);
      });
    };

    it('appears shortly after a single click on an editable cell', () => {
      const { result } = renderCellEditing();

      const event = makeMouseEvent();
      click(result, makeCellParams(), event);
      expect(result.current.cellEditing.editHint.open).toBe(false);
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(true);
      expect(result.current.cellEditing.editHint.anchorEl).toBe(event.currentTarget);
    });

    it('does not appear when the clicked cell is gone by then', () => {
      const { result } = renderCellEditing();

      const event = makeMouseEvent();
      click(result, makeCellParams(), event);
      (event.currentTarget as Element).remove();
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
    });

    it('does not appear when the click turns out to be a double click', () => {
      const { result } = renderCellEditing();

      click(result);
      act(() => {
        result.current.cellEditing.handleCellDoubleClick(makeCellParams(), makeMouseEvent({ detail: 2 }));
      });
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
      expect(result.current.rowModesModel[1]?.mode).toBe('edit');
    });

    it('does not appear when a key is pressed right after the click', () => {
      const { result } = renderCellEditing();

      click(result);
      act(() => {
        result.current.cellEditing.handleCellKeyDown(makeCellParams(), makeKeyEvent('ArrowRight'));
      });
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
    });

    it('does not appear for keyboard-generated clicks or the second click of a double click', () => {
      const { result } = renderCellEditing();

      click(result, makeCellParams(), makeMouseEvent({ detail: 0 }));
      waitOutDoubleClickInterval();
      click(result, makeCellParams(), makeMouseEvent({ detail: 2 }));
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
    });

    it('does not appear on read-only cells or group rows', () => {
      const { result } = renderCellEditing();

      click(result, makeCellParams({ field: 'area', isEditable: false }));
      waitOutDoubleClickInterval();
      click(result, makeCellParams({ field: 'notes' }));
      waitOutDoubleClickInterval();
      click(result, makeCellParams({ row: { id: 1, name: 'Hof', type: 'group' } }));
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
    });

    it.each([
      ['Enter', 'Enter'],
      ['F2', 'F2'],
      ['typing', 'B'],
    ])('does not appear after the user once started an edit with %s', (_trigger, key) => {
      const { result } = renderCellEditing();

      act(() => {
        result.current.cellEditing.handleCellKeyDown(makeCellParams({ id: 2 }), makeKeyEvent(key));
      });
      click(result);
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
    });

    it('does not appear outside the spreadsheet mode', () => {
      const { result } = renderCellEditing(false);

      click(result, makeCellParams({ isEditable: false }));
      waitOutDoubleClickInterval();

      expect(result.current.cellEditing.editHint.open).toBe(false);
    });
  });

  it('marks editable cells for the hover state only in the spreadsheet mode', () => {
    const spreadsheet = renderCellEditing(true);
    const touch = renderCellEditing(false);

    expect(spreadsheet.result.current.cellEditing.getEditableCellClassName(makeCellParams())).toBe(EDITABLE_CELL_CLASS);
    expect(spreadsheet.result.current.cellEditing.getEditableCellClassName(makeCellParams({ field: 'notes' }))).toBe('');
    expect(spreadsheet.result.current.cellEditing.getEditableCellClassName(makeCellParams({ isEditable: false }))).toBe('');
    expect(touch.result.current.cellEditing.getEditableCellClassName(makeCellParams())).toBe('');
  });

  describe('Escape cancellation after focus leaves the edited row (#2499)', () => {
    const renderWithCancel = () => {
      const apiRef = {
        current: {
          getCellElement: vi.fn(() => null),
          isCellEditable: vi.fn(() => true),
          setCellFocus: vi.fn(),
          setEditCellValue: vi.fn(() => true),
        },
      };
      const gridContainer = document.createElement('div');
      document.body.appendChild(gridContainer);
      const gridContainerRef = { current: gridContainer };
      const onCancelRowEdit = vi.fn();
      const { Wrapper } = createHintHarness();
      const hook = renderHook(() => {
        const [rowModesModel, setRowModesModel] = useState<GridRowModesModel>({});
        const cellEditing = useSpreadsheetCellEditing<TestRow>({
          spreadsheetMode: true,
          apiRef,
          rowModesModel,
          setRowModesModel,
          onCancelRowEdit,
          gridContainerRef,
          isCellEditable: (params) => params.field !== 'notes',
          isHintEligible: (params) => params.row?.type === 'bed',
        });
        return { cellEditing, rowModesModel, setRowModesModel };
      }, { wrapper: Wrapper });
      return { ...hook, gridContainer, onCancelRowEdit };
    };

    afterEach(() => {
      document.body.innerHTML = '';
    });

    it('cancels the active edited row on Escape after focus moved to body', () => {
      const { result, onCancelRowEdit } = renderWithCancel();

      act(() => {
        result.current.setRowModesModel({ 1: { mode: 'edit' as GridRowModesModel[number]['mode'] } });
      });

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        document.body.dispatchEvent(event);
      });

      expect(onCancelRowEdit).toHaveBeenCalledWith('1');
      expect(event.defaultPrevented).toBe(true);
    });

    it('does not attach an Escape listener when no row is editing', () => {
      const { onCancelRowEdit } = renderWithCancel();

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        document.body.dispatchEvent(event);
      });

      expect(onCancelRowEdit).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it.each([
      ['dialog', '<div role="dialog">Dialog</div>'],
      ['menu', '<div role="menu">Menu</div>'],
      ['listbox', '<ul role="listbox"><li>Option</li></ul>'],
      ['autocomplete popper', '<div class="MuiAutocomplete-popper">Options</div>'],
      ['date picker popper', '<div class="MuiPickersPopper-root">Calendar</div>'],
      ['DataGrid panel', '<div class="MuiDataGrid-panel">Columns</div>'],
    ])('yields Escape to an open %s overlay instead of cancelling the edited row', (_label, markup) => {
      const { result, onCancelRowEdit } = renderWithCancel();
      act(() => {
        result.current.setRowModesModel({ 1: { mode: 'edit' as GridRowModesModel[number]['mode'] } });
      });

      const wrapper = document.createElement('div');
      wrapper.innerHTML = markup;
      document.body.appendChild(wrapper);

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        document.body.dispatchEvent(event);
      });

      expect(onCancelRowEdit).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it('does not cancel the edited row when focus is in an unrelated search input', () => {
      const { result, onCancelRowEdit } = renderWithCancel();
      act(() => {
        result.current.setRowModesModel({ 1: { mode: 'edit' as GridRowModesModel[number]['mode'] } });
      });

      const searchInput = document.createElement('input');
      searchInput.type = 'search';
      document.body.appendChild(searchInput);
      searchInput.focus();

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        searchInput.dispatchEvent(event);
      });

      expect(onCancelRowEdit).not.toHaveBeenCalled();
    });

    it('does not cancel when the grid itself is aria-hidden behind another modal', () => {
      const { result, gridContainer, onCancelRowEdit } = renderWithCancel();
      gridContainer.setAttribute('aria-hidden', 'true');
      act(() => {
        result.current.setRowModesModel({ 1: { mode: 'edit' as GridRowModesModel[number]['mode'] } });
      });

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      act(() => {
        document.body.dispatchEvent(event);
      });

      expect(onCancelRowEdit).not.toHaveBeenCalled();
    });
  });
});
