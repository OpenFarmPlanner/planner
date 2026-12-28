import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import type React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GridCellParams, GridColDef, GridRowModesModel } from '@mui/x-data-grid';
import { AppTooltip } from '../components/AppTooltip';
import { LockedCellReasonPopper } from '../components/data-grid/EditHintPopper';
import { GridTooltipScope } from '../components/data-grid/GridTooltipScope';
import { useSpreadsheetCellEditing } from '../components/data-grid/useSpreadsheetCellEditing';
import type { CellLockReason } from '../components/data-grid/useLockedCellReason';
import { createHintHarness } from './helpers/accountHints';

interface TestRow {
  id: number;
  name: string;
  locked: boolean;
}

const makeCellParams = (
  overrides: Partial<GridCellParams<TestRow>> & { columnType?: GridColDef['type'] } = {},
): GridCellParams<TestRow> => {
  const { columnType = 'string', ...rest } = overrides;
  return {
    id: 1,
    field: 'area_m2',
    isEditable: false,
    row: { id: 1, name: 'Test', locked: true },
    colDef: { field: rest.field ?? 'area_m2', type: columnType } as GridColDef,
    ...rest,
  } as GridCellParams<TestRow>;
};

const makeMouseEvent = (
  currentTarget: HTMLElement,
  overrides: { detail?: number; pointerType?: string; target?: Element; button?: number } = {},
): React.MouseEvent => ({
  detail: overrides.detail ?? 1,
  button: overrides.button ?? 0,
  target: overrides.target ?? currentTarget,
  currentTarget,
  nativeEvent: { pointerType: overrides.pointerType ?? 'mouse' },
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
} as unknown as React.MouseEvent);

const makeKeyEvent = (key: string, currentTarget: HTMLElement): React.KeyboardEvent => ({
  key,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  target: currentTarget,
  currentTarget,
  nativeEvent: { isComposing: false },
  preventDefault: vi.fn(),
  stopPropagation: vi.fn(),
} as unknown as React.KeyboardEvent);

describe('locked-cell explanation bubble', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const renderHookHarness = (
    spreadsheetMode: boolean,
    reasonResolver: (params: GridCellParams<TestRow>) => CellLockReason | null,
  ) => {
    const apiRef = {
      current: {
        getCellElement: vi.fn(() => null),
        isCellEditable: vi.fn(() => false),
        setCellFocus: vi.fn(),
        setEditCellValue: vi.fn(() => true),
      },
    };
    const { Wrapper, record } = createHintHarness();
    const onCancelRowEdit = vi.fn();
    const hook = renderHook(() => {
      const [rowModesModel, setRowModesModel] = useState<GridRowModesModel>({});
      const cellEditing = useSpreadsheetCellEditing<TestRow>({
        spreadsheetMode,
        apiRef,
        rowModesModel,
        setRowModesModel,
        onCancelRowEdit,
        isCellEditable: (params) => !params.row.locked,
        getLockedCellReason: reasonResolver,
      });
      return { cellEditing, rowModesModel, setRowModesModel };
    }, { wrapper: Wrapper });
    return { ...hook, record, onCancelRowEdit };
  };

  it('shows no bubble on a single mouse click on a locked cell', () => {
    const cell = document.createElement('div');
    document.body.appendChild(cell);
    const { result } = renderHookHarness(true, () => ({ reason: 'Locked reason' }));

    act(() => {
      result.current.cellEditing.handleCellClick(makeCellParams(), makeMouseEvent(cell));
    });

    expect(result.current.cellEditing.lockedCellReason.open).toBe(false);
    expect(result.current.rowModesModel).toEqual({});
  });

  it.each([
    ['double click', (editing: ReturnType<typeof renderHookHarness>['result']['current']['cellEditing'], cell: HTMLElement) => {
      editing.handleCellDoubleClick(makeCellParams(), makeMouseEvent(cell, { detail: 2 }));
    }],
    ['Enter', (editing: ReturnType<typeof renderHookHarness>['result']['current']['cellEditing'], cell: HTMLElement) => {
      editing.handleCellKeyDown(makeCellParams(), makeKeyEvent('Enter', cell));
    }],
    ['F2', (editing: ReturnType<typeof renderHookHarness>['result']['current']['cellEditing'], cell: HTMLElement) => {
      editing.handleCellKeyDown(makeCellParams(), makeKeyEvent('F2', cell));
    }],
    ['typing', (editing: ReturnType<typeof renderHookHarness>['result']['current']['cellEditing'], cell: HTMLElement) => {
      editing.handleCellKeyDown(makeCellParams(), makeKeyEvent('5', cell));
    }],
    ['typing on date column', (editing: ReturnType<typeof renderHookHarness>['result']['current']['cellEditing'], cell: HTMLElement) => {
      editing.handleCellKeyDown(makeCellParams({ field: 'sowing_date', columnType: 'date' }), makeKeyEvent('a', cell));
    }],
    ['typing on singleSelect column', (editing: ReturnType<typeof renderHookHarness>['result']['current']['cellEditing'], cell: HTMLElement) => {
      editing.handleCellKeyDown(makeCellParams({ field: 'crop', columnType: 'singleSelect' }), makeKeyEvent('k', cell));
    }],
  ])('shows the bubble on %s without starting edit or retiring the edit hint', (_label, trigger) => {
    const cell = document.createElement('div');
    document.body.appendChild(cell);
    const { result, record } = renderHookHarness(true, () => ({ reason: 'Specific reason' }));

    act(() => trigger(result.current.cellEditing, cell));
    expect(result.current.cellEditing.lockedCellReason.open).toBe(true);
    expect(result.current.cellEditing.lockedCellReason.reason).toBe('Specific reason');
    expect(result.current.rowModesModel).toEqual({});
    expect(record).not.toHaveBeenCalled();

    // Closing and retrying still opens the bubble (never retired).
    act(() => result.current.cellEditing.lockedCellReason.close());
    act(() => trigger(result.current.cellEditing, cell));
    expect(result.current.cellEditing.lockedCellReason.open).toBe(true);
    expect(result.current.cellEditing.lockedCellReason.showSeq).toBe(2);
  });

  it('shows the bubble on a single touch tap outside spreadsheetMode and ignores inner controls', () => {
    const cell = document.createElement('div');
    const innerButton = document.createElement('button');
    cell.appendChild(innerButton);
    document.body.appendChild(cell);
    const { result } = renderHookHarness(false, () => ({ reason: 'Touch lock reason' }));

    act(() => {
      result.current.cellEditing.handleCellClick(
        makeCellParams(),
        makeMouseEvent(cell, { pointerType: 'touch', target: innerButton }),
      );
    });
    expect(result.current.cellEditing.lockedCellReason.open).toBe(false);

    act(() => {
      result.current.cellEditing.handleCellClick(
        makeCellParams(),
        makeMouseEvent(cell, { pointerType: 'touch' }),
      );
    });
    expect(result.current.cellEditing.lockedCellReason.open).toBe(true);
    expect(result.current.cellEditing.lockedCellReason.reason).toBe('Touch lock reason');
  });

  it('closes a non-action bubble after auto-hide timeout and on scroll', () => {
    vi.useFakeTimers();
    const cell = document.createElement('button');
    document.body.appendChild(cell);
    const close = vi.fn();
    const closeAndRestoreFocus = vi.fn();

    const { rerender } = render(
      <GridTooltipScope editing={false}>
        <LockedCellReasonPopper
          anchorEl={cell}
          reason="Calculated area"
          action={null}
          showSeq={1}
          close={close}
          closeAndRestoreFocus={closeAndRestoreFocus}
        />
      </GridTooltipScope>,
    );

    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(close).toHaveBeenCalledTimes(1);

    rerender(
      <GridTooltipScope editing={false}>
        <LockedCellReasonPopper
          anchorEl={cell}
          reason="Calculated area"
          action={null}
          showSeq={2}
          close={close}
          closeAndRestoreFocus={closeAndRestoreFocus}
        />
      </GridTooltipScope>,
    );
    act(() => {
      document.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('keeps an action bubble open on timeout and scroll, supports Tab/Shift+Tab, and activates the button', () => {
    vi.useFakeTimers();
    const cell = document.createElement('div');
    cell.tabIndex = 0;
    document.body.appendChild(cell);
    cell.focus();
    const close = vi.fn();
    const closeAndRestoreFocus = vi.fn();
    const actionClick = vi.fn();

    render(
      <GridTooltipScope editing={false}>
        <LockedCellReasonPopper
          anchorEl={cell}
          reason="Continues from season 2025."
          action={{ label: 'Open in original season', onClick: actionClick }}
          showSeq={1}
          close={close}
          closeAndRestoreFocus={closeAndRestoreFocus}
        />
      </GridTooltipScope>,
    );

    act(() => {
      vi.advanceTimersByTime(15000);
      document.dispatchEvent(new Event('scroll', { bubbles: false }));
    });
    expect(close).not.toHaveBeenCalled();

    // Only the reason text sits in the live region (announced once without button label).
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Continues from season 2025.');
    expect(status).not.toHaveTextContent('Open in original season');

    const actionButton = screen.getByRole('button', { name: 'Open in original season' });
    fireEvent.keyDown(cell, { key: 'Tab' });
    expect(actionButton).toHaveFocus();

    fireEvent.keyDown(actionButton, { key: 'Tab', shiftKey: true });
    expect(cell).toHaveFocus();

    fireEvent.click(actionButton);
    expect(close).toHaveBeenCalledTimes(1);
    expect(actionClick).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape in capture phase without cancelling an active row edit and restores focus', () => {
    const cell = document.createElement('div');
    cell.tabIndex = 0;
    document.body.appendChild(cell);
    const parentEscape = vi.fn();
    document.body.addEventListener('keydown', parentEscape);
    const close = vi.fn();
    const closeAndRestoreFocus = vi.fn(() => {
      cell.focus();
    });

    render(
      <GridTooltipScope editing>
        <LockedCellReasonPopper
          anchorEl={cell}
          reason="Locked cell"
          action={null}
          showSeq={1}
          close={close}
          closeAndRestoreFocus={closeAndRestoreFocus}
        />
      </GridTooltipScope>,
    );

    const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(escapeEvent);
    });

    expect(closeAndRestoreFocus).toHaveBeenCalledTimes(1);
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(parentEscape).not.toHaveBeenCalled();
    expect(cell).toHaveFocus();
  });

  it('suppresses grid tooltips while the locked-cell reason bubble is open', () => {
    function Harness({ bubbleOpen }: { bubbleOpen: boolean }) {
      const [anchor, setAnchor] = useState<HTMLElement | null>(null);
      return (
        <GridTooltipScope editing={false}>
          <div role="grid">
            <div role="gridcell" tabIndex={0} ref={setAnchor}>
              <AppTooltip title="Cell tooltip" open enterDelay={0}>
                <span>Cell value</span>
              </AppTooltip>
            </div>
            <LockedCellReasonPopper
              anchorEl={bubbleOpen ? anchor : null}
              reason={bubbleOpen ? 'Reason bubble' : null}
              action={null}
              showSeq={1}
              close={vi.fn()}
              closeAndRestoreFocus={vi.fn()}
            />
          </div>
        </GridTooltipScope>
      );
    }

    const { rerender } = render(<Harness bubbleOpen={false} />);
    const cellText = screen.getByText('Cell value');
    fireEvent.mouseOver(cellText);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Cell tooltip');

    rerender(<Harness bubbleOpen />);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    expect(screen.getByTestId('locked-cell-reason-bubble')).toHaveTextContent('Reason bubble');
  });
});
