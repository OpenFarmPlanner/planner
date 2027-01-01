import { act, renderHook } from '@testing-library/react';
import type React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useHierarchyAreaSelection } from '../components/hierarchy/hooks/useHierarchyAreaSelection';
import type { HierarchyRow } from '../components/hierarchy/utils/types';
import { showGlobalSnackbar } from '../utils/globalSnackbar';

vi.mock('../utils/globalSnackbar', () => ({ showGlobalSnackbar: vi.fn() }));

const fields = [{ id: 10, name: 'A', location: 1 }, { id: 20, name: 'B', location: 2 }];
const parcel: HierarchyRow = { id: 'field-10', type: 'field', level: 1, fieldId: 10, locationId: 1 };
const bed = (id: number, field = 10): HierarchyRow => ({ id, type: 'bed', level: 2, bedId: id, field });
const rows = [parcel, bed(1), bed(2), bed(3), bed(4, 20)];

/** A mouse event on the name cell of the row, as the table wrapper receives it. */
function mouse(rowId: string | number, extra: Partial<React.MouseEvent> = {}): React.MouseEvent {
  const row = document.createElement('div');
  row.setAttribute('role', 'row');
  row.dataset.id = String(rowId);
  const cell = document.createElement('div');
  cell.setAttribute('role', 'gridcell');
  cell.tabIndex = 0;
  row.append(cell);
  return {
    button: 0, target: cell, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...extra,
  } as unknown as React.MouseEvent;
}

function setup(current: string | number | null = null) {
  const editing: { rowId: string | null } = { rowId: null };
  const editingRowId = () => editing.rowId;
  const currentRowIdRef = { current };
  const view = renderHook(
    (props: { rows: HierarchyRow[]; scope: string }) => useHierarchyAreaSelection({
      ...props, fields, currentRowIdRef, editingRowId,
    }),
    { initialProps: { rows, scope: 'p:1' } },
  );
  const click = (rowId: string | number, extra: Partial<React.MouseEvent> = { ctrlKey: true }) => (
    act(() => view.result.current.handleClick(mouse(rowId, extra)))
  );
  const selected = () => view.result.current.selectedRows.map((row) => row.id);
  return { ...view, click, selected, editing };
}

describe('useHierarchyAreaSelection', () => {
  beforeEach(() => vi.mocked(showGlobalSnackbar).mockClear());
  afterEach(() => vi.restoreAllMocks());

  it('adds and drops rows with Ctrl or Shift and ends with a plain click', () => {
    const view = setup();
    view.click(1);
    view.click(3, { shiftKey: true });
    expect(view.selected()).toEqual([1, 3]);
    view.click(1);
    expect(view.selected()).toEqual([3]);
    view.click(2, {});
    expect(view.selected()).toEqual([]);
  });

  it('counts the row picked before as the first one', () => {
    const view = setup(2);
    view.click(3);
    expect(view.selected()).toEqual([2, 3]);
  });

  it('keeps to beds or parcels of one location', () => {
    const view = setup();
    view.click(1);
    view.click('field-10');
    view.click(4);
    expect(view.selected()).toEqual([1]);
    expect(showGlobalSnackbar).toHaveBeenCalledTimes(2);
  });

  it('leaves the edited row to its editor and picks other rows with it', () => {
    const view = setup(2);
    view.editing.rowId = '2';
    view.click(2);
    expect(view.selected()).toEqual([]);
    view.click(3);
    expect(view.selected()).toEqual([2, 3]);
  });

  it('counts only shown rows and ends with Escape or another season', () => {
    const view = setup();
    view.click(1);
    view.click(2);
    view.rerender({ rows: [parcel, bed(1)], scope: 'p:1' });
    expect(view.selected()).toEqual([1]);

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(view.selected()).toEqual([]);

    view.click(1);
    view.rerender({ rows, scope: 'p:2' });
    expect(view.selected()).toEqual([]);
  });

  it('lets taps select further rows only after "Select several"', () => {
    const view = setup();
    const tap = (rowId: number) => {
      act(() => view.result.current.handlePointerDown({ pointerType: 'touch' } as React.PointerEvent));
      view.click(rowId, {});
    };
    view.click(1);
    tap(2);
    expect(view.selected()).toEqual([]);

    act(() => view.result.current.selectFromMenu(rows[1]));
    tap(2);
    expect(view.selected()).toEqual([1, 2]);
    tap(1);
    expect(view.selected()).toEqual([2]);
  });
});
