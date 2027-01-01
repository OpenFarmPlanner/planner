import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement, useState } from 'react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { GridCellParams, GridRowModesModel } from '@mui/x-data-grid';
import { useSpreadsheetEditStarter } from '../components/data-grid/keyboardEditing';

interface TestRow {
  id: number;
  name: string;
}

function makeCellParams(field = 'name'): GridCellParams<TestRow> {
  return {
    id: 1,
    field,
    isEditable: true,
    row: { id: 1, name: 'Tomate' },
  } as GridCellParams<TestRow>;
}

function makeKeyEvent(key: string): React.KeyboardEvent {
  return {
    key,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    target: document.createElement('div'),
    nativeEvent: { isComposing: false },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.KeyboardEvent;
}

function renderStarter(getCellElement: () => HTMLElement | null) {
  const rowModesModel: GridRowModesModel = {};
  return renderHook(() => useSpreadsheetEditStarter<TestRow>({
    apiRef: {
      current: {
        getCellElement,
        isCellEditable: () => true,
        setCellFocus: vi.fn(),
      },
    },
    rowModesModel,
    setRowModesModel: vi.fn(),
  }));
}

describe('useSpreadsheetEditStarter focus scheduling', () => {
  it('does not reach for a cell element after the grid unmounted', async () => {
    // Regression test for a CI failure that was not a failing test at all: the
    // focus retry scheduled on setTimeout/requestAnimationFrame outlived the
    // hook, fired after vitest tore the jsdom environment down, and killed the
    // whole run with an unhandled "document is not defined" while all 2025
    // tests reported green.
    const getCellElement = vi.fn(() => {
      const cell = document.createElement('div');
      cell.append(document.createElement('input'));
      return cell;
    });
    const { result, unmount } = renderStarter(getCellElement);

    result.current.startEditFromF2(makeCellParams(), makeKeyEvent('F2'));
    expect(getCellElement).toHaveBeenCalled();

    unmount();
    const callsAtUnmount = getCellElement.mock.calls.length;

    await new Promise((resolve) => { setTimeout(resolve, 20); });

    expect(getCellElement.mock.calls.length).toBe(callsAtUnmount);
  });

  it('drops a superseded focus attempt so it cannot land on the previous cell', async () => {
    const fields: string[] = [];
    // Never resolves to an editor, so every scheduled attempt runs and is
    // counted instead of stopping at the first success.
    const getCellElement = vi.fn((_id: unknown, field: string) => {
      fields.push(field);
      return null;
    });
    const { result, unmount } = renderStarter(getCellElement as never);

    result.current.startEditFromF2(makeCellParams('name'), makeKeyEvent('F2'));
    result.current.startEditFromF2(makeCellParams('variety'), makeKeyEvent('F2'));

    await new Promise((resolve) => { setTimeout(resolve, 20); });

    // The first request keeps its synchronous attempt and its microtask - a
    // microtask cannot be cancelled - but its setTimeout and its frame must be
    // dropped by the second request, or they would pull focus back to 'name'
    // after 'variety' already has it.
    expect(fields.filter((field) => field === 'name')).toHaveLength(2);
    expect(fields.filter((field) => field === 'variety').length).toBeGreaterThan(2);
    unmount();
  });
});

// One cell with a controlled text editor, wired to the hook the way the grids
// wire it, so that userEvent types like a browser does: into whatever holds
// focus after the keydown, unless the default was prevented.
function TypedCell({ editor = 'input' }: { editor?: 'input' | 'none' }): ReactElement {
  const [cell, setCell] = useState<HTMLDivElement | null>(null);
  const [rowModesModel, setRowModesModel] = useState<GridRowModesModel>({});
  const [value, setValue] = useState('Tomate');
  // Offers the grid's write method too, so that a hook writing the value itself would show here.
  const api = {
    getCellElement: () => cell,
    isCellEditable: () => true,
    setEditCellValue: (params: { value: unknown }) => setValue(String(params.value)),
  };
  const { startEditFromPrintableKey } = useSpreadsheetEditStarter<TestRow>({
    apiRef: { current: api },
    rowModesModel,
    setRowModesModel,
  });
  const editing = rowModesModel[1]?.mode === 'edit';

  return createElement(
    'div',
    {
      ref: setCell,
      role: 'gridcell',
      tabIndex: 0,
      onKeyDown: (event: React.KeyboardEvent) => { startEditFromPrintableKey(makeCellParams(), event); },
    },
    editing && editor === 'input'
      ? createElement('input', {
        value,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.target.value),
      })
      : value,
  );
}

async function typeOverCell(keys: string): Promise<HTMLInputElement> {
  const user = userEvent.setup({ delay: null });
  render(createElement(TypedCell));
  screen.getByRole('gridcell').focus();
  await user.keyboard(keys);
  return screen.getByRole<HTMLInputElement>('textbox');
}

describe('useSpreadsheetEditStarter typing over a selected cell (#3504)', () => {
  it.each([
    ['a space', 'Beet 7', 'Beet 7'],
    ['a Backspace correction', 'Beer{Backspace}t', 'Beet'],
    ['a moved caret', 'Beet7{ArrowLeft} ', 'Beet 7'],
    ['a Delete', 'xBeet{Home}{Delete}{End} 7', 'Beet 7'],
    ['a decimal comma and a minus sign', '-12,5', '-12,5'],
  ])('keeps %s typed without any pause', async (_case, keys, expected) => {
    expect((await typeOverCell(keys)).value).toBe(expected);
  });

  it('has the editor focused and selected before the first key is typed', () => {
    render(createElement(TypedCell));

    const notPrevented = fireEvent.keyDown(screen.getByRole('gridcell'), { key: 'B' });

    const input = screen.getByRole<HTMLInputElement>('textbox');
    expect(notPrevented).toBe(true);
    expect(input).toHaveFocus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'Tomate'.length]);
  });

  it('writes nothing and leaves the caret alone after the user has typed on', async () => {
    const input = await typeOverCell('Beet 7{ArrowLeft}{ArrowLeft}');

    await new Promise((resolve) => { setTimeout(resolve, 300); });

    expect(input.value).toBe('Beet 7');
    expect(input.selectionStart).toBe(4);
  });

  it('consumes the key when the cell has no text editor to type into', () => {
    render(createElement(TypedCell, { editor: 'none' }));

    expect(fireEvent.keyDown(screen.getByRole('gridcell'), { key: 'B' })).toBe(false);
  });
});
