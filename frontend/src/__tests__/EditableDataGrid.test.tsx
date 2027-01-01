import { useContext } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, createEvent, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useGridApiRef, type GridColDef } from '@mui/x-data-grid';
import { AxiosError } from 'axios';
import { EditableDataGrid, type EditableDataGridCommandApi } from '../components/data-grid/DataGrid';
import { useDialogEditCellOpenRequest } from '../components/data-grid/DialogEditCellContext';
import { rejectSaveWithFieldErrors } from '../components/data-grid/types';
import { SelectEditCellContext } from '../components/data-grid/SelectEditCellContext';
import { DIALOG_EDIT_ACTIVE_CELL_CLASS } from '../components/data-grid/styles';
import { createGridApiMock, createGridRow, type TestGridRow } from './helpers/factories';
import { mockT } from './helpers/testI18n';
import { useEditHint } from '../components/data-grid/useEditHint';
import { TABLE_EDIT_HINT_MAX_SHOWN } from '../auth/accountHintStore';
import { createHintHarness } from './helpers/accountHints';
import { EDIT_HINT_DELAY_MS } from '../components/data-grid/useSpreadsheetCellEditing';

const mockUseNavigationBlocker = vi.fn();
const mockStopRowEditMode = vi.hoisted(() => vi.fn());
const mockSetCellFocus = vi.hoisted(() => vi.fn());
const mockScrollToIndexes = vi.hoisted(() => vi.fn());
const mockSetEditCellValue = vi.hoisted(() => vi.fn().mockResolvedValue(true));

vi.mock('../hooks/autosave', () => ({
  useNavigationBlocker: (...args: unknown[]) => mockUseNavigationBlocker(...args),
}));

vi.mock('../i18n', () => ({
  useTranslation: () => ({ t: mockT }),
}));

vi.mock('@mui/x-data-grid', async () => {
  const React = await import('react');
  const createGridApiMockRefValue = () => ({
    setEditCellValue: mockSetEditCellValue,
    stopRowEditMode: mockStopRowEditMode,
  });
  const useGridApiRef = vi.fn(() => React.useRef(createGridApiMockRefValue()));
  const GridRowModes = { Edit: 'edit', View: 'view' };
  const GridRowEditStopReasons = {
    rowFocusOut: 'rowFocusOut',
    enterKeyDown: 'enterKeyDown',
    tabKeyDown: 'tabKeyDown',
    escapeKeyDown: 'escapeKeyDown',
  };
  const getMockFilterOperators = () => [
    {
      value: 'contains',
      getApplyFilterFn: () => () => true,
    },
  ];

  const DataGrid = ({
    apiRef,
    rows,
    columns,
    processRowUpdate,
    onProcessRowUpdateError,
    onCellClick,
    onCellDoubleClick,
    onCellKeyDown,
    onRowEditStop,
    onRowSelectionModelChange,
    onSortModelChange,
    rowModesModel,
    rowSelectionModel,
    columnVisibilityModel,
    slots,
    pagination,
    paginationModel,
    pageSizeOptions,
    sx,
    getRowClassName,
    getCellClassName,
  }: unknown) => {
    const [, forceFocusRender] = React.useState(0);
    const [editValues, setEditValues] = React.useState<Record<string, unknown>>({});
    const rootElementRef = React.useRef<HTMLDivElement>(null);
    const visibleColumns = columns.filter(
      (column: GridColDef) => columnVisibilityModel?.[column.field] !== false,
    );

    if (apiRef?.current) {
      apiRef.current.state = apiRef.current.state ?? { focus: { cell: null } };
      apiRef.current.rootElementRef = rootElementRef;
      apiRef.current.setEditCellValue = (params: { id: string | number; field: string; value: unknown }) => {
        // Mirrors MUI's own `throwIfNotEditable`: a field without an editor in
        // the open edit session is a hard error, not a silent no-op.
        if (columns.find((column: GridColDef) => column.field === params.field)?.editable === false) {
          throw new Error(`MUI X: The cell with id=${String(params.id)} and field=${params.field} is not editable.`);
        }
        setEditValues((currentValues) => ({
          ...currentValues,
          [`${String(params.id)}-${params.field}`]: params.value,
        }));
        return mockSetEditCellValue(params);
      };
      apiRef.current.getVisibleColumns = () => visibleColumns;
      apiRef.current.getAllRowIds = () => rows.map((row: TestGridRow) => row.id);
      apiRef.current.getRowWithUpdatedValues = (id: string | number) => {
        const baseRow = rows.find((row: TestGridRow) => String(row.id) === String(id));
        if (!baseRow) {
          return null;
        }
        const rowKeyPrefix = `${String(id)}-`;
        return Object.entries(editValues).reduce<TestGridRow>((updatedRow, [editKey, value]) => {
          if (!editKey.startsWith(rowKeyPrefix)) {
            return updatedRow;
          }
          return {
            ...updatedRow,
            [editKey.slice(rowKeyPrefix.length)]: value,
          };
        }, baseRow);
      };
      apiRef.current.getRowIndexRelativeToVisibleRows = (id: string | number) =>
        rows.findIndex((row: TestGridRow) => String(row.id) === String(id));
      // Deliberately mirrors MUI's own (misnamed) implementation: it resolves
      // the field against *all* columns, hidden ones included.
      apiRef.current.getColumnIndexRelativeToVisibleColumns = (field: string) =>
        columns.findIndex((column: GridColDef) => column.field === field);
      apiRef.current.getCellParams = (id: string | number, field: string) => {
        const row = rows.find((currentRow: TestGridRow) => String(currentRow.id) === String(id));
        return { id, field, row };
      };
      apiRef.current.isCellEditable = (params: { field: string }) =>
        columns.find((column: GridColDef) => column.field === params.field)?.editable !== false;
      // MUI reads `visibleColumns[colIndex].computedWidth`, so an index that
      // counted hidden columns too blows up here instead of scrolling.
      apiRef.current.scrollToIndexes = (indexes: { rowIndex?: number; colIndex?: number }) => {
        if (indexes.colIndex !== undefined && !visibleColumns[indexes.colIndex]) {
          throw new TypeError("Cannot read properties of undefined (reading 'computedWidth')");
        }
        mockScrollToIndexes(indexes);
      };
      apiRef.current.getCellElement = (id: string | number, field: string) => (
        rootElementRef.current?.querySelector(`[role="row"][data-id="${String(id)}"] [data-field="${field}"]`) ?? null
      );
      apiRef.current.setCellFocus = (id: string | number, field: string) => {
        mockSetCellFocus(id, field);
        apiRef.current.state.focus.cell = { id, field };
        forceFocusRender((version) => version + 1);
      };
    }

    const commit = async (row: TestGridRow, reason: string, target?: Element | null) => {
      const event = { defaultMuiPrevented: false, target };
      onRowEditStop?.({ id: row.id, reason }, event);
      if (event.defaultMuiPrevented) {
        return;
      }
      const updatedRow = apiRef?.current?.getRowWithUpdatedValues?.(row.id) ?? row;
      try {
        await processRowUpdate(updatedRow);
      } catch (error) {
        onProcessRowUpdateError?.(error);
      }
    };

    return (
      <div ref={rootElementRef}>
        <div data-testid="row-count">{rows.length}</div>
        <div data-testid="pagination-enabled">{String(Boolean(pagination))}</div>
        <div data-testid="pagination-page">{paginationModel?.page ?? ''}</div>
        <div data-testid="pagination-page-size">{paginationModel?.pageSize ?? ''}</div>
        <div data-testid="pagination-options">{pageSizeOptions?.join(',') ?? ''}</div>
        <div data-testid="continuous-render-zone-collapsed">
          {String(Boolean((sx as Record<string, unknown> | undefined)?.['& .MuiDataGrid-virtualScrollerRenderZone']))}
        </div>
        <div data-testid="continuous-root-height">
          {String((sx as Record<string, unknown> | undefined)?.height ?? '')}
        </div>
        <div data-testid="continuous-content-height">
          {String(((sx as Record<string, Record<string, unknown>> | undefined)?.['& .MuiDataGrid-virtualScrollerContent']?.height) ?? '')}
        </div>
        {(['asc', 'desc'] as const).map((sort) => (
          <button key={sort} type="button" onClick={() => onSortModelChange?.([{ field: 'name', sort }])}>
            Sortiere {sort}
          </button>
        ))}
        {rows.map((row: TestGridRow) => (
          <div
            key={row.id}
            role="row"
            data-id={String(row.id)}
            data-selected={rowSelectionModel?.ids?.has(row.id) ? 'true' : 'false'}
            data-row-class={getRowClassName?.({ id: row.id, row }) ?? ''}
            data-testid={`row-${row.id}`}
          >
            <span data-testid={`mode-${row.id}`}>{rowModesModel?.[row.id]?.mode ?? GridRowModes.View}</span>
            {visibleColumns.map((col: GridColDef) => {
              const isEditingCell =
                rowModesModel?.[row.id]?.mode === GridRowModes.Edit &&
                rowModesModel?.[row.id]?.fieldToFocus === col.field;
              const editValueKey = `${String(row.id)}-${col.field}`;
              if (typeof col.getActions === 'function') {
                return (
                  <div key={`${row.id}-${col.field}`}>
                    {col.getActions({ id: row.id, row } as unknown)}
                  </div>
                );
              }
              if (typeof col.renderCell === 'function') {
                return (
                  <div
                    key={`${row.id}-${col.field}`}
                    role="gridcell"
                    data-field={col.field}
                    data-cell-class={getCellClassName?.({ id: row.id, field: col.field, row, isEditable: col.editable !== false }) ?? ''}
                    onClick={(event) => {
                      onCellClick?.({ id: row.id, field: col.field, isEditable: col.editable !== false, row }, event);
                    }}
                    onDoubleClick={(event) => {
                      onCellDoubleClick?.({ id: row.id, field: col.field, isEditable: col.editable !== false, row }, event);
                    }}
                    onKeyDown={(event) => {
                      onCellKeyDown?.({ id: row.id, field: col.field, isEditable: col.editable !== false, row }, event);
                    }}
                  >
                    {col.renderCell({ id: row.id, row, value: row[col.field as keyof TestGridRow] } as never)}
                  </div>
                );
              }

              return (
                <div
                  key={`${row.id}-${col.field}`}
                  role="gridcell"
                  data-field={col.field}
                  data-cell-class={getCellClassName?.({ id: row.id, field: col.field, row, isEditable: col.editable !== false }) ?? ''}
                >
                  {col.renderEditCell && (
                    <span
                      data-testid={`edit-renderer-${row.id}-${col.field}`}
                      data-width={col.width ?? ''}
                      data-min-width={col.minWidth ?? ''}
                    />
                  )}
                  {isEditingCell ? (
                    <input
                      aria-label={`Editor ${row.id}-${col.field}`}
                      data-testid={`edit-input-${row.id}-${col.field}`}
                      onChange={(event) => {
                        apiRef?.current?.setEditCellValue({ id: row.id, field: col.field, value: event.target.value });
                      }}
                      value={String(editValues[editValueKey] ?? row[col.field as keyof TestGridRow] ?? '')}
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={(event) => {
                      if (apiRef?.current) {
                        apiRef.current.state.focus.cell = { id: row.id, field: col.field };
                      }
                      onRowSelectionModelChange?.({ type: 'include', ids: new Set([row.id]) });
                      onCellClick?.({ id: row.id, field: col.field, isEditable: col.editable !== false, row }, event);
                    }}
                    onDoubleClick={(event) => {
                      onCellDoubleClick?.({ id: row.id, field: col.field, isEditable: col.editable !== false, row }, event);
                    }}
                    onKeyDown={(event) => {
                      onCellKeyDown?.(
                        {
                          id: row.id,
                          field: col.field,
                          isEditable: col.editable !== false,
                          row,
                        },
                        event,
                      );
                    }}
                  >
                    Zelle {row.id}-{col.field}
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              onClick={() =>
                onCellKeyDown?.({ id: row.id, field: 'name' }, { key: 'Escape', preventDefault: vi.fn() })
              }
            >
              ESC {row.id}
            </button>
            <button
              type="button"
              onClick={() =>
                onCellKeyDown?.(
                  { id: row.id, field: 'name' },
                  {
                    key: 'Enter',
                    shiftKey: false,
                    ctrlKey: false,
                    metaKey: false,
                    altKey: false,
                    target: document.createElement('input'),
                    preventDefault: vi.fn(),
                    defaultMuiPrevented: false,
                  },
                )
              }
            >
              Eingabe per Return {row.id}
            </button>
            <button type="button" onClick={() => commit(row, GridRowEditStopReasons.rowFocusOut)}>
              Blur speichern {row.id}
            </button>
            <button
              type="button"
              onClick={() => commit(row, GridRowEditStopReasons.rowFocusOut, document.querySelector('.MuiDialog-root button'))}
            >
              Dialog-Klick {row.id}
            </button>
            <button type="button" onClick={() => commit(row, GridRowEditStopReasons.enterKeyDown)}>
              Enter speichern {row.id}
            </button>
            <button type="button" onClick={() => commit(row, GridRowEditStopReasons.tabKeyDown)}>
              Tab speichern {row.id}
            </button>
          </div>
        ))}
        <span data-testid="focused-cell">
          {apiRef?.current?.state?.focus?.cell
            ? `${apiRef.current.state.focus.cell.id}-${apiRef.current.state.focus.cell.field}`
            : 'none'}
        </span>
        {slots?.footer ? <slots.footer /> : null}
      </div>
    );
  };

  const GridPagination = () => <div data-testid="grid-pagination" />;

  return {
    DataGrid,
    GridPagination,
    GridRowModes,
    GridRowEditStopReasons,
    getGridBooleanOperators: getMockFilterOperators,
    getGridDateOperators: getMockFilterOperators,
    getGridNumericOperators: getMockFilterOperators,
    getGridSingleSelectOperators: getMockFilterOperators,
    getGridStringOperators: getMockFilterOperators,
    useGridApiRef,
  };
});

describe('EditableDataGrid', () => {
  const columns: GridColDef[] = [
    { field: 'name', headerName: 'Name', editable: true },
    { field: 'area_sqm', headerName: 'Fläche', editable: true },
  ];

  const baseProps = (validateRow = (row: TestGridRow) => (!row.name ? 'Name ist erforderlich' : null)) => ({
    columns,
    api: createGridApiMock(),
    createNewRow: () => createGridRow({ id: -1, isNew: true, name: '' }),
    mapToRow: (item: TestGridRow) => item,
    mapToApiData: (row: TestGridRow) => ({ name: row.name, area_sqm: row.area_sqm, notes: row.notes }),
    validateRow,
    loadErrorMessage: 'Laden fehlgeschlagen',
    saveErrorMessage: 'Speichern fehlgeschlagen',
    deleteErrorMessage: 'Löschen fehlgeschlagen',
    deleteConfirmMessage: 'Wirklich löschen?',
    addButtonLabel: 'Neu',
  });

  const basePropsWithEmptyNewRow = (validateRow = (row: TestGridRow) => (!row.name ? 'Name ist erforderlich' : null)) => ({
    ...baseProps(validateRow),
    createNewRow: () => createGridRow({
      id: -1,
      isNew: true,
      name: '',
      area_sqm: undefined as never,
      notes: '',
    }),
  });

  /**
   * Grid props whose api mock keeps its own row set, so an immediate delete and
   * a following restore-by-recreate are visible in the next `list()` call.
   */
  const serverBackedProps = (initialRows: TestGridRow[]) => {
    let serverRows = [...initialRows];
    let nextCreatedId = 100;
    const props = baseProps(() => null);
    vi.spyOn(props.api, 'list').mockImplementation(async () => ({ data: { results: [...serverRows] } }));
    vi.spyOn(props.api, 'delete').mockImplementation(async (id) => {
      serverRows = serverRows.filter((row) => row.id !== Number(id));
    });
    vi.spyOn(props.api, 'create').mockImplementation(async (data) => {
      const createdRow = createGridRow({ ...(data as Partial<TestGridRow>), id: nextCreatedId });
      nextCreatedId += 1;
      serverRows = [...serverRows, createdRow];
      return { data: createdRow };
    });
    return props;
  };

  const basePropsWithRows = (rows: TestGridRow[]) => {
    const props = baseProps(() => null);
    vi.spyOn(props.api, 'list').mockResolvedValue({ data: { results: rows } });
    vi.spyOn(props.api, 'update').mockImplementation(async (id, data) => ({
      data: createGridRow({ ...(data as Partial<TestGridRow>), id: Number(id) }),
    }));
    return props;
  };

  let hints: ReturnType<typeof createHintHarness> | undefined;
  const renderGridWithKeyboardRows = () => {
    const props = basePropsWithRows([
      createGridRow({ id: 1, name: 'Blumen 1', area_sqm: 11 }),
      createGridRow({ id: 2, name: 'Kartoffeln', area_sqm: 12 }),
      createGridRow({ id: 3, name: 'Kürbis', area_sqm: 13 }),
      createGridRow({ id: 4, name: 'Melone', area_sqm: 14 }),
    ]);
    const view = render(<EditableDataGrid {...props} showDeleteAction={false} />, { wrapper: hints?.Wrapper });
    return Object.assign(props, { unmount: view.unmount });
  };

  const editSecondRowAndSaveWithEnter = async () => {
    renderGridWithKeyboardRows();
    const editedCell = await screen.findByRole('button', { name: 'Zelle 2-name' });
    fireEvent.click(editedCell);
    fireEvent.doubleClick(editedCell);
    await waitFor(() => expect(screen.getByTestId('mode-2')).toHaveTextContent('edit'));
    fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 2' }));
    await waitFor(() => {
      expect(screen.getByTestId('mode-2')).toHaveTextContent('view');
      expect(screen.getByTestId('focused-cell')).toHaveTextContent('3-name');
    });
  };

  const pressCellKey = (rowId: number, field: string, key: string, options: { shiftKey?: boolean } = {}) => {
    fireEvent.keyDown(screen.getByRole('button', { name: `Zelle ${rowId}-${field}` }), {
      key,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: options.shiftKey ?? false,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mockSetEditCellValue.mockResolvedValue(true);
  });

  const afterEachCleanup: Array<() => void> = [];

  afterEach(() => {
    vi.useRealTimers();
    while (afterEachCleanup.length > 0) {
      afterEachCleanup.pop()?.();
    }
  });

  it('renders with minimal props and loads rows', async () => {
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('row-count')).toHaveTextContent('1');
    });
  });

  it('offers a retry and hides the empty table when the rows fail to load', async () => {
    const props = baseProps();
    const listSpy = vi.spyOn(props.api, 'list')
      .mockRejectedValueOnce(new Error('Gateway time-out'))
      .mockResolvedValueOnce({ data: { results: [createGridRow({ id: 1, name: 'Beet 1' })] } });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    expect(await screen.findByText('Laden fehlgeschlagen')).toBeInTheDocument();
    expect(screen.getByTestId('row-count')).not.toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /retryAction|Erneut versuchen/ }));

    await waitFor(() => expect(screen.queryByText('Laden fehlgeschlagen')).not.toBeInTheDocument());
    expect(listSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('row-count')).toBeVisible();
    expect(screen.getByTestId('row-count')).toHaveTextContent('1');
  });

  describe('rows that arrive after the sort was chosen', () => {
    type ListResponse = { data: { results: TestGridRow[] } };

    const serverRows = () => [
      createGridRow({ id: 1, name: 'Mangold', area_sqm: 1 }),
      createGridRow({ id: 2, name: 'Aubergine', area_sqm: 3 }),
      createGridRow({ id: 3, name: 'Zucchini', area_sqm: 2 }),
    ];

    const delayedResponse = () => {
      let resolve: () => void = () => {};
      const promise = new Promise<ListResponse>((resolvePromise) => {
        resolve = () => resolvePromise({ data: { results: serverRows() } });
      });
      return { promise, resolve: () => act(async () => resolve()) };
    };

    const shownRowIds = () => screen.getAllByTestId(/^mode-/).map(
      (element) => Number(element.getAttribute('data-testid')?.replace('mode-', '')),
    );

    const sortBy = (direction: 'asc' | 'desc') =>
      fireEvent.click(screen.getByRole('button', { name: `Sortiere ${direction}` }));

    const forgetSort = () => {
      window.localStorage.clear();
      window.sessionStorage.clear();
      window.history.replaceState(null, '', '/');
    };
    beforeEach(forgetSort);
    afterEach(forgetSort);

    it.each([
      ['asc', [2, 1, 3]],
      ['desc', [3, 1, 2]],
    ] as const)('orders them by the %s sort chosen during loading', async (direction, expected) => {
      const response = delayedResponse();
      const props = baseProps();
      const listSpy = vi.spyOn(props.api, 'list').mockReturnValue(response.promise);
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      sortBy(direction);
      await response.resolve();

      expect(shownRowIds()).toEqual(expected);
      expect(listSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps the initial order without a click', async () => {
      const response = delayedResponse();
      const props = baseProps();
      vi.spyOn(props.api, 'list').mockReturnValue(response.promise);
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      await response.resolve();

      expect(shownRowIds()).toEqual([1, 2, 3]);
    });

    // The table is hidden after a failed load, so a header can only be clicked before it fails.
    it('keeps the sort chosen during a failed first load for the retried rows', async () => {
      let failFirstLoad: () => void = () => {};
      const firstLoad = new Promise<ListResponse>((_resolve, reject) => {
        failFirstLoad = () => reject(new Error('Gateway time-out'));
      });
      const response = delayedResponse();
      const props = baseProps();
      vi.spyOn(props.api, 'list').mockReturnValueOnce(firstLoad).mockReturnValueOnce(response.promise);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      sortBy('asc');
      await act(async () => failFirstLoad());
      fireEvent.click(screen.getByRole('button', { name: /retryAction|Erneut versuchen/ }));
      await response.resolve();

      expect(shownRowIds()).toEqual([2, 1, 3]);
    });

    it('applies the sort chosen while a reload is running', async () => {
      const response = delayedResponse();
      const props = baseProps();
      vi.spyOn(props.api, 'list')
        .mockResolvedValueOnce({ data: { results: serverRows() } })
        .mockReturnValueOnce(response.promise);
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      render(<EditableDataGrid {...props} commandApiRef={commandApiRef} showDeleteAction={false} />);
      await screen.findByTestId('mode-1');

      let reload: Promise<void> | undefined;
      act(() => { reload = commandApiRef.current?.reload(); });
      sortBy('desc');
      await response.resolve();
      await act(async () => reload);

      expect(shownRowIds()).toEqual([3, 1, 2]);
    });

    it('keeps a new row, its typed value, and edit mode when the initial load arrives (#3033)', async () => {
      const response = delayedResponse();
      const props = baseProps();
      vi.spyOn(props.api, 'list').mockReturnValue(response.promise);
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      let latestRows: TestGridRow[] = [];
      render(
        <EditableDataGrid
          {...props}
          commandApiRef={commandApiRef}
          onRowsStateChange={(rows) => { latestRows = [...rows]; }}
          showDeleteAction={false}
        />,
      );
      await waitFor(() => expect(commandApiRef.current).not.toBeNull());

      act(() => { commandApiRef.current?.addRow(); });
      await screen.findByTestId('mode--1');
      await act(async () => {
        await commandApiRef.current?.setDraftValues(-1, { name: 'Neu getippt' });
      });
      await response.resolve();

      expect(shownRowIds()).toEqual([1, 2, 3, -1]);
      expect(screen.getByTestId('mode--1')).toHaveTextContent('edit');
      expect(latestRows.find((row) => row.id === -1)?.name).toBe('Neu getippt');
    });

    it('scrolls a new row opened while loading into view once plans arrive without refocusing (#3100)', async () => {
      const response = delayedResponse();
      const props = baseProps();
      vi.spyOn(props.api, 'list').mockReturnValue(response.promise);
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      let latestRows: TestGridRow[] = [];
      render(
        <EditableDataGrid
          {...props}
          scrollMode="continuous"
          commandApiRef={commandApiRef}
          onRowsStateChange={(rows) => { latestRows = [...rows]; }}
          showDeleteAction={false}
        />,
      );
      await waitFor(() => expect(commandApiRef.current).not.toBeNull());

      act(() => { commandApiRef.current?.addRow(); });
      await screen.findByTestId('mode--1');
      await waitFor(() => expect(mockScrollToIndexes).toHaveBeenCalled());
      await act(async () => {
        await commandApiRef.current?.setDraftValues(-1, { name: 'Neu getippt' });
      });

      mockScrollToIndexes.mockClear();
      mockSetCellFocus.mockClear();

      await response.resolve();

      await waitFor(() => expect(mockScrollToIndexes).toHaveBeenCalledWith({ rowIndex: 3 }));
      expect(mockScrollToIndexes).toHaveBeenCalledTimes(1);
      expect(mockSetCellFocus).not.toHaveBeenCalled();
      expect(shownRowIds()).toEqual([1, 2, 3, -1]);
      expect(screen.getByTestId('mode--1')).toHaveTextContent('edit');
      expect(latestRows.find((row) => row.id === -1)?.name).toBe('Neu getippt');
    });

    it('does not scroll when loading or reloading without an open new row (#3100)', async () => {
      const response = delayedResponse();
      const props = baseProps();
      const listSpy = vi.spyOn(props.api, 'list').mockReturnValueOnce(response.promise);
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      render(
        <EditableDataGrid
          {...props}
          scrollMode="continuous"
          commandApiRef={commandApiRef}
          showDeleteAction={false}
        />,
      );
      await waitFor(() => expect(commandApiRef.current).not.toBeNull());

      await response.resolve();
      await screen.findByTestId('mode-1');
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
      expect(mockScrollToIndexes).not.toHaveBeenCalled();

      listSpy.mockResolvedValueOnce({ data: { results: serverRows() } });
      await act(async () => { await commandApiRef.current?.reload(); });
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
      expect(mockScrollToIndexes).not.toHaveBeenCalled();
    });

    it('ignores an older reload response that finishes after a newer reload (#3033)', async () => {
      let resolveSlow: (value: ListResponse) => void = () => {};
      let resolveFast: (value: ListResponse) => void = () => {};
      const firstReload = new Promise<ListResponse>((resolve) => { resolveSlow = resolve; });
      const secondReload = new Promise<ListResponse>((resolve) => { resolveFast = resolve; });
      const props = baseProps();
      vi.spyOn(props.api, 'list')
        .mockResolvedValueOnce({ data: { results: serverRows() } })
        .mockReturnValueOnce(firstReload)
        .mockReturnValueOnce(secondReload);
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      render(<EditableDataGrid {...props} commandApiRef={commandApiRef} showDeleteAction={false} />);
      await screen.findByTestId('mode-1');

      let slow: Promise<void> | undefined;
      let fast: Promise<void> | undefined;
      act(() => { slow = commandApiRef.current?.reload(); });
      act(() => { fast = commandApiRef.current?.reload(); });

      await act(async () => {
        resolveFast({ data: { results: [createGridRow({ id: 9, name: 'Frisch', area_sqm: 10 })] } });
        await fast;
      });
      await act(async () => {
        resolveSlow({ data: { results: [createGridRow({ id: 4, name: 'Veraltet', area_sqm: 5 })] } });
        await slow;
      });

      expect(shownRowIds()).toEqual([9]);
    });

    it('prunes stale edit mode when a reloaded list no longer contains the edited row (#3033)', async () => {
      const props = baseProps();
      vi.spyOn(props.api, 'list')
        .mockResolvedValueOnce({ data: { results: serverRows() } })
        .mockResolvedValueOnce({ data: { results: [createGridRow({ id: 2, name: 'B', area_sqm: 2 })] } });
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      render(<EditableDataGrid {...props} commandApiRef={commandApiRef} showDeleteAction={false} />);
      const cell = await screen.findByRole('button', { name: 'Zelle 1-name' });
      fireEvent.doubleClick(cell);
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      await act(async () => { await commandApiRef.current?.reload(); });

      expect(shownRowIds()).toEqual([2]);
      expect(screen.queryByTestId('mode-1')).not.toBeInTheDocument();
      // Adding a row or saving should not think row 1 is still in edit mode.
      expect(screen.queryByTestId('grid-edit-discard-changes')).not.toBeInTheDocument();
    });

    it('orders them by the sort values current when they arrive', async () => {
      const response = delayedResponse();
      const props = baseProps();
      vi.spyOn(props.api, 'list').mockReturnValue(response.promise);
      const byName = { mode: 'same', getValue: (row: TestGridRow) => row.name };
      const byArea = { mode: 'same', getValue: (row: TestGridRow) => row.area_sqm };
      const view = render(<EditableDataGrid {...props} sortProjection={byName} showDeleteAction={false} />);

      sortBy('asc');
      view.rerender(<EditableDataGrid {...props} sortProjection={byArea} showDeleteAction={false} />);
      await response.resolve();

      expect(shownRowIds()).toEqual([1, 3, 2]);
    });

    it('does not move an edited row once they have arrived', async () => {
      const response = delayedResponse();
      const props = baseProps(() => null);
      vi.spyOn(props.api, 'list').mockReturnValue(response.promise);
      const update = vi.spyOn(props.api, 'update').mockImplementation(async (id, data) => ({
        data: createGridRow({ ...(data as Partial<TestGridRow>), id: Number(id), name: 'Zwiebel' }),
      }));
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      sortBy('asc');
      await response.resolve();
      const cell = screen.getByRole('button', { name: 'Zelle 2-name' });
      fireEvent.click(cell);
      fireEvent.doubleClick(cell);
      await waitFor(() => expect(screen.getByTestId('mode-2')).toHaveTextContent('edit'));
      expect(shownRowIds()).toEqual([2, 1, 3]);
      fireEvent.click(screen.getByRole('button', { name: 'Enter speichern 2' }));
      await waitFor(() => expect(update).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByTestId('mode-2')).toHaveTextContent('view'));

      expect(shownRowIds()).toEqual([2, 1, 3]);
    });
  });

  it('configures explicit pagination page sizes when requested', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        paginationPageSizeOptions={[25, 50, 100]}
        initialPageSize={25}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    expect(screen.getByTestId('pagination-enabled')).toHaveTextContent('true');
    expect(screen.getByTestId('pagination-page-size')).toHaveTextContent('25');
    expect(screen.getByTestId('pagination-options')).toHaveTextContent('25,50,100');
  });

  it('uses hidden balanced internal pagination for continuous scroll without rendering pager controls', async () => {
    const rows = Array.from({ length: 125 }, (_, index) => (
      createGridRow({ id: index + 1, name: `Plan ${index + 1}`, area_sqm: index + 1 })
    ));
    const props = basePropsWithRows(rows);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        scrollMode="continuous"
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('125'));
    expect(screen.getByTestId('continuous-render-zone-collapsed')).toHaveTextContent('false');
    expect(screen.getByTestId('pagination-enabled')).toHaveTextContent('true');
    expect(screen.getByTestId('pagination-page')).toHaveTextContent('0');
    // 125 rows page as 65/60 rather than 100/25: the last page is the one the
    // user lands on at the end of the list, and a 25-row stub there would
    // leave the table mostly empty (see getBalancedPageSize).
    expect(screen.getByTestId('pagination-page-size')).toHaveTextContent('65');
    expect(screen.getByTestId('pagination-options')).toBeEmptyDOMElement();
    expect(screen.queryByTestId('grid-pagination')).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Neu'));

    await waitFor(() => expect(screen.getByTestId('pagination-page')).toHaveTextContent('1'));
  });

  it('keeps the grid height when the internal window reaches the last page', async () => {
    // The grid used to size itself to the rows its current page held, so the
    // last page — which keeps only the remainder — collapsed the whole table
    // to a fraction of its height the moment the user scrolled to the end.
    // The viewport is raised so the available height exceeds a short last
    // page's content: on a normal viewport the balanced page size alone
    // already keeps every page taller than the screen, and the height would
    // be capped either way.
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { value: 3000, configurable: true });
    afterEachCleanup.push(() => {
      Object.defineProperty(window, 'innerHeight', { value: originalInnerHeight, configurable: true });
    });

    const rows = Array.from({ length: 209 }, (_, index) => (
      createGridRow({ id: index + 1, name: `Plan ${index + 1}`, area_sqm: index + 1 })
    ));

    const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };

    render(
      <EditableDataGrid
        {...basePropsWithRows(rows)}
        commandApiRef={commandApiRef}
        showDeleteAction={false}
        scrollMode="continuous"
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('209'));
    const heightOnFirstPage = screen.getByTestId('continuous-root-height').textContent;
    expect(heightOnFirstPage).toMatch(/^\d+px$/);

    // Jump to the last row rather than adding one: the row count has to stay
    // the same, or the page size (and with it the height) legitimately changes.
    commandApiRef.current?.openRowById(209);

    await waitFor(() => expect(screen.getByTestId('pagination-page')).not.toHaveTextContent('0'));
    expect(screen.getByTestId('continuous-root-height')).toHaveTextContent(heightOnFirstPage as string);
  });

  it('collapses the continuous-scroll render zone when all rows fit on one page', async () => {
    const props = basePropsWithRows([
      createGridRow({ id: 1, name: 'Plan 1', area_sqm: 1 }),
      createGridRow({ id: 2, name: 'Plan 2', area_sqm: 2 }),
    ]);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        scrollMode="continuous"
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('continuous-render-zone-collapsed')).toHaveTextContent('true');
    expect(screen.getByTestId('continuous-content-height')).toHaveTextContent('60px !important');
  });

  it('supports add, blur/enter/tab commit flows and calls API save with payload', async () => {
    const validateRow = vi
      .fn<(row: TestGridRow) => string | null>()
      .mockImplementation((row) => (!row.name ? 'Name ist erforderlich' : null));
    const props = baseProps(validateRow);
    const createSpy = vi.spyOn(props.api, 'create');
    const updateSpy = vi.spyOn(props.api, 'update');

    render(<EditableDataGrid {...props} />);

    await waitFor(() => expect(screen.getByText('Zelle 1-name')).toBeInTheDocument());

    fireEvent.click(screen.getByLabelText('Neu'));
    fireEvent.click(screen.getByRole('button', { name: /Blur speichern -1/i }));
    expect(screen.getByText('messages.validationErrors')).toBeInTheDocument();

    validateRow.mockReturnValue(null);
    fireEvent.click(screen.getByRole('button', { name: /Enter speichern -1/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalled());

    fireEvent.click(screen.getAllByRole('button', { name: /Tab speichern 1/i })[0]);
    await waitFor(() => expect(updateSpy).toHaveBeenCalled());
    expect(updateSpy).toHaveBeenLastCalledWith(expect.any(Number), expect.objectContaining({ area_sqm: 12 }));
  });

  describe('pinCreatedRowsToTop', () => {
    const rowOrder = () => screen.getAllByRole('row').map((row) => row.getAttribute('data-id'));

    it('moves a saved new row to the top and flashes it, and keeps it there', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const props = serverBackedProps([
        createGridRow({ id: 1, name: 'Blumen', area_sqm: 1 }),
        createGridRow({ id: 2, name: 'Kartoffeln', area_sqm: 2 }),
      ]);
      render(<EditableDataGrid {...props} pinCreatedRowsToTop />);
      await waitFor(() => expect(rowOrder()).toEqual(['1', '2']));

      fireEvent.click(screen.getByLabelText('Neu'));
      await waitFor(() => expect(rowOrder()).toEqual(['1', '2', '-1']));
      fireEvent.click(screen.getByRole('button', { name: /Enter speichern -1/i }));

      await waitFor(() => expect(rowOrder()).toEqual(['100', '1', '2']));
      expect(screen.getByTestId('row-100')).toHaveAttribute('data-row-class', expect.stringContaining('ofp-row-created'));

      await act(async () => { vi.advanceTimersByTime(3000); });
      expect(screen.getByTestId('row-100')).not.toHaveAttribute('data-row-class', expect.stringContaining('ofp-row-created'));
      // The flash ends, the position does not.
      expect(rowOrder()).toEqual(['100', '1', '2']);
    });

    it('keeps a saved new row visible although the external filter would hide it', async () => {
      const props = serverBackedProps([createGridRow({ id: 1, name: 'Blumen', area_sqm: 1 })]);
      const externalFilter = { isRowVisible: (row: TestGridRow) => row.name === 'Blumen' };
      render(<EditableDataGrid {...props} pinCreatedRowsToTop externalFilter={externalFilter} />);
      await waitFor(() => expect(rowOrder()).toEqual(['1']));

      fireEvent.click(screen.getByLabelText('Neu'));
      fireEvent.click(screen.getByRole('button', { name: /Enter speichern -1/i }));

      await waitFor(() => expect(rowOrder()).toEqual(['100', '1']));
    });

    it('leaves the order alone without the prop', async () => {
      const props = serverBackedProps([
        createGridRow({ id: 1, name: 'Blumen', area_sqm: 1 }),
        createGridRow({ id: 2, name: 'Kartoffeln', area_sqm: 2 }),
      ]);
      render(<EditableDataGrid {...props} />);
      await waitFor(() => expect(rowOrder()).toEqual(['1', '2']));

      fireEvent.click(screen.getByLabelText('Neu'));
      fireEvent.click(screen.getByRole('button', { name: /Enter speichern -1/i }));

      await waitFor(() => expect(rowOrder()).toEqual(['1', '2', '100']));
      expect(screen.getByTestId('row-100')).not.toHaveAttribute('data-row-class', expect.stringContaining('ofp-row-created'));
    });
  });

  it('commits command draft values and stops row edit mode', async () => {
    const props = baseProps();
    const updateSpy = vi.spyOn(props.api, 'update');
    const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };

    render(<EditableDataGrid {...props} commandApiRef={commandApiRef} showDeleteAction={false} />);

    await waitFor(() => expect(commandApiRef.current).not.toBeNull());
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

    await commandApiRef.current?.commitDraftValues(1, { area_sqm: 5 });

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(1, expect.objectContaining({ area_sqm: 5 })));
    expect(mockStopRowEditMode).toHaveBeenCalledWith({ id: 1, ignoreModifications: true });
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
  });

  it('preserves the focused cell after saving an existing row', async () => {
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Zelle 1-name' }));
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name'));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

    fireEvent.click(screen.getByRole('button', { name: 'Enter speichern 1' }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
      expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name');
    });
  });

  it('focuses an initial draft row created from navigation context', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        initialRow={{ name: 'Vorgefüllter Entwurf' }}
        showDeleteAction={false}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row--1')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('mode--1')).toHaveTextContent('edit'));
    expect(screen.getByTestId('row--1')).toHaveAttribute('data-selected', 'true');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('-1-name'));
  });

  it('prevents delete when canceled and deletes when confirmed', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const deleteSpy = vi.spyOn(props.api, 'delete');

    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(<EditableDataGrid {...props} />);

    await waitFor(() => expect(screen.getByLabelText('Löschen')).toBeInTheDocument());
    await user.click(screen.getByLabelText('Löschen'));
    expect(deleteSpy).not.toHaveBeenCalled();

    await user.click(screen.getByLabelText('Löschen'));
    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(1));
  });

  it('shows backend validation message instead of generic axios status text', async () => {
    const props = baseProps(() => null);
    const axiosError = new AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST');
    axiosError.response = {
      status: 400,
      statusText: 'Bad Request',
      headers: {},
      config: {} as never,
      data: {
        area_usage_sqm: ['Die Fläche dieses Beets wird im überlappenden Zeitraum überschritten.'],
      },
    };
    vi.spyOn(props.api, 'update').mockRejectedValue(axiosError);

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByText('Zelle 1-name')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /Tab speichern 1/i }));

    await waitFor(() => {
      expect(
        screen.getByText(
          'Fläche (m²): Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.',
        ),
      ).toBeInTheDocument();
    });
  });

  it('blocks navigation when cell enters edit mode', async () => {
    const user = userEvent.setup();

    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    await user.dblClick(screen.getByRole('button', { name: 'Zelle 1-name' }));

    await waitFor(() => {
      expect(mockUseNavigationBlocker).toHaveBeenLastCalledWith(
        true,
        'messages.unsavedChanges',
        expect.any(Function),
        false,
        { protectBeforeUnload: false },
      );
    });
  });

  it('starts editing from a typed number and replaces the focused cell value', async () => {
    const user = userEvent.setup();
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    const cell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
    cell.focus();
    await user.keyboard('5');

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    await waitFor(() => {
      expect(mockSetEditCellValue).toHaveBeenCalledWith({ id: 1, field: 'area_sqm', value: '5' });
    });
    await waitFor(() => expect(screen.getByTestId('edit-input-1-area_sqm')).toHaveValue('5'));
    expect(mockSetCellFocus).toHaveBeenCalledWith(1, 'area_sqm');
  });

  it('starts editing from a typed letter and replaces the focused cell value', async () => {
    const user = userEvent.setup();
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    const cell = await screen.findByRole('button', { name: 'Zelle 1-name' });
    cell.focus();
    await user.keyboard('A');

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    await waitFor(() => {
      expect(mockSetEditCellValue).toHaveBeenCalledWith({ id: 1, field: 'name', value: 'A' });
    });
    await waitFor(() => expect(screen.getByTestId('edit-input-1-name')).toHaveValue('A'));
  });

  it('keeps multiple fast typed characters when starting edit mode', async () => {
    const user = userEvent.setup();
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    const cell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
    cell.focus();
    await user.keyboard('123');

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    await waitFor(() => {
      expect(mockSetEditCellValue).toHaveBeenCalledWith({ id: 1, field: 'area_sqm', value: '123' });
    });
    await waitFor(() => expect(screen.getByTestId('edit-input-1-area_sqm')).toHaveValue('123'));
  });

  it('starts editing with F2 without replacing the existing value', async () => {
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    const cell = await screen.findByRole('button', { name: 'Zelle 1-name' });
    fireEvent.keyDown(cell, { key: 'F2' });

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    expect(mockSetEditCellValue).not.toHaveBeenCalled();
    expect(mockSetCellFocus).toHaveBeenCalledWith(1, 'name');
    expect(screen.getByTestId('edit-input-1-name')).toHaveValue('Beet A');
  });

  it('starts editing from a double click without replacing the existing value', async () => {
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    const cell = await screen.findByRole('button', { name: 'Zelle 1-name' });
    fireEvent.doubleClick(cell);

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    expect(mockSetEditCellValue).not.toHaveBeenCalled();
    expect(screen.getByTestId('edit-input-1-name')).toHaveValue('Beet A');
  });

  it('does not start editing for browser shortcut keys', async () => {
    render(<EditableDataGrid {...baseProps()} showDeleteAction={false} />);

    const cell = await screen.findByRole('button', { name: 'Zelle 1-name' });
    fireEvent.keyDown(cell, { key: 'c', ctrlKey: true });

    expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
    expect(mockSetEditCellValue).not.toHaveBeenCalled();
  });

  it('does not start editing from typed keys on readonly cells', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        columns={[
          { field: 'name', headerName: 'Name', editable: true },
          { field: 'area_sqm', headerName: 'Fläche', editable: false },
        ]}
        showDeleteAction={false}
      />,
    );

    const cell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
    fireEvent.keyDown(cell, { key: '5' });

    expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
    expect(mockSetEditCellValue).not.toHaveBeenCalled();
  });

  it('keeps draft rows local and exposes save controls until saved', async () => {
    const props = baseProps((row) => (!row.name ? 'Name ist erforderlich' : null));
    const createSpy = vi.spyOn(props.api, 'create');
    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    fireEvent.click(screen.getByLabelText('Neu'));
    expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Blur speichern -1/i }));
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('discards untouched empty new rows on blur without saving or validating', async () => {
    const props = basePropsWithEmptyNewRow();
    const createSpy = vi.spyOn(props.api, 'create');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    fireEvent.click(screen.getByLabelText('Neu'));
    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));

    fireEvent.click(screen.getByRole('button', { name: /Blur speichern -1/i }));

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    expect(createSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('messages.validationErrors')).not.toBeInTheDocument();
    expect(screen.queryByText('Name ist erforderlich')).not.toBeInTheDocument();
  });

  it('keeps edited new rows on blur and runs the existing validation flow', async () => {
    const validateRow = vi.fn((row: TestGridRow) => (!row.name ? 'Name ist erforderlich' : null));
    const props = basePropsWithEmptyNewRow(validateRow);
    const createSpy = vi.spyOn(props.api, 'create');
    const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };

    render(<EditableDataGrid {...props} commandApiRef={commandApiRef} showDeleteAction={false} />);

    await waitFor(() => expect(commandApiRef.current).not.toBeNull());
    fireEvent.click(screen.getByLabelText('Neu'));
    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));

    await act(async () => {
      await commandApiRef.current?.setDraftValues(-1, { area_sqm: 4 });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Blur speichern -1/i }));
    });

    expect(createSpy).not.toHaveBeenCalled();
    expect(validateRow).toHaveBeenCalledWith(expect.objectContaining({ area_sqm: 4 }));
    expect(screen.getByText('messages.validationErrors')).toBeInTheDocument();
    expect(screen.getByTestId('row-count')).toHaveTextContent('2');
  });

  it('runs before-save validation for implicit blur persistence and keeps blocked rows editable', async () => {
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');
    const onBeforeSaveRow = vi.fn(() => false);

    render(
      <EditableDataGrid
        {...props}
        onBeforeSaveRow={onBeforeSaveRow}
        showDeleteAction={false}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    fireEvent.click(screen.getByRole('button', { name: 'Blur speichern 1' }));

    await waitFor(() => expect(onBeforeSaveRow).toHaveBeenCalled());
    expect(updateSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
  });

  it('keeps existing row blur persistence unchanged', async () => {
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

    fireEvent.click(screen.getByRole('button', { name: 'Blur speichern 1' }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Beet A' })));
  });

  it('does not autosave an edited row when interacting with a portal dialog', async () => {
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');
    const dialogRoot = document.createElement('div');
    dialogRoot.className = 'MuiDialog-root MuiModal-root';
    const dialogButton = document.createElement('button');
    dialogButton.type = 'button';
    dialogButton.textContent = 'Parzelle';
    dialogRoot.appendChild(dialogButton);
    document.body.appendChild(dialogRoot);

    try {
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
      fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      fireEvent.pointerDown(dialogButton);
      await new Promise((resolve) => {
        window.setTimeout(resolve, 0);
      });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
    } finally {
      dialogRoot.remove();
    }
  });

  it('keeps editing when the focus-out click answers a dialog', async () => {
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');
    const dialogRoot = document.createElement('div');
    dialogRoot.className = 'MuiDialog-root MuiModal-root';
    dialogRoot.appendChild(document.createElement('button'));
    document.body.appendChild(dialogRoot);

    try {
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
      fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      fireEvent.click(screen.getByRole('button', { name: 'Dialog-Klick 1' }));
      await new Promise((resolve) => {
        window.setTimeout(resolve, 0);
      });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
    } finally {
      dialogRoot.remove();
    }
  });

  it('saves transformed before-save values directly on input Enter', async () => {
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');
    const onBeforeSaveRow = vi.fn((row: TestGridRow) => ({
      ...row,
      area_sqm: 4,
    }));

    render(
      <EditableDataGrid
        {...props}
        onBeforeSaveRow={onBeforeSaveRow}
        showDeleteAction={false}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(1, expect.objectContaining({ area_sqm: 4 }));
    });
    expect(onBeforeSaveRow).toHaveBeenCalledTimes(1);
  });

  describe('row save shortcuts', () => {
    const startEditingFirstRow = async (props = baseProps(() => null)) => {
      const updateSpy = vi.spyOn(props.api, 'update');
      render(<EditableDataGrid {...props} showDeleteAction={false} />);
      const cell = await screen.findByRole('button', { name: 'Zelle 1-name' });
      fireEvent.doubleClick(cell);
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      return { cell, updateSpy };
    };

    it.each([
      ['Ctrl+Enter', { key: 'Enter', ctrlKey: true }],
      ['Cmd+Enter', { key: 'Enter', metaKey: true }],
      ['Ctrl+S', { key: 's', ctrlKey: true }],
    ])('saves the edited row once with %s and leaves edit mode', async (_name, keyInit) => {
      const { cell, updateSpy } = await startEditingFirstRow();

      fireEvent.keyDown(cell, keyInit);
      fireEvent.keyDown(cell, { ...keyInit, repeat: true });

      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });

    it('claims the Ctrl+Enter keystroke from the browser', async () => {
      const { cell } = await startEditingFirstRow();
      const event = createEvent.keyDown(cell, { key: 'Enter', ctrlKey: true });

      fireEvent(cell, event);

      expect(event.defaultPrevented).toBe(true);
    });

    it('ignores Ctrl+Shift+Enter and Alt+Ctrl+Enter', async () => {
      const { cell, updateSpy } = await startEditingFirstRow();

      fireEvent.keyDown(cell, { key: 'Enter', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(cell, { key: 'Enter', ctrlKey: true, altKey: true });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
    });

    it('does nothing on Ctrl+Enter for a row that is not being edited', async () => {
      const props = baseProps(() => null);
      const updateSpy = vi.spyOn(props.api, 'update');
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      fireEvent.keyDown(await screen.findByRole('button', { name: 'Zelle 1-name' }), { key: 'Enter', ctrlKey: true });

      expect(updateSpy).not.toHaveBeenCalled();
    });

    it('keeps an invalid row in edit mode with its validation message', async () => {
      const props = baseProps((row) => (row.name === 'Beet A' ? 'Name ist erforderlich' : null));
      const { cell, updateSpy } = await startEditingFirstRow(props);

      fireEvent.keyDown(cell, { key: 'Enter', ctrlKey: true });

      expect(await screen.findByText('Name ist erforderlich')).toBeInTheDocument();
      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
    });
  });

  it('adds the shared edit renderer to date columns without changing column width', async () => {
    render(
      <EditableDataGrid
        {...baseProps(() => null)}
        columns={[
          { field: 'name', headerName: 'Name', editable: true },
          { field: 'planting_date', headerName: 'Pflanzdatum', type: 'date', editable: true, minWidth: 96, width: 96 },
        ]}
        showDeleteAction={false}
      />,
    );

    expect(await screen.findByTestId('edit-renderer-1-planting_date')).toBeInTheDocument();
    expect(screen.getByTestId('edit-renderer-1-planting_date')).toHaveAttribute('data-width', '96');
    expect(screen.getByTestId('edit-renderer-1-planting_date')).toHaveAttribute('data-min-width', '96');
    expect(screen.getByRole('button', { name: 'Zelle 1-planting_date' })).toBeInTheDocument();
  });

  it('discards draft rows with Escape', async () => {
    const props = basePropsWithEmptyNewRow();
    const createSpy = vi.spyOn(props.api, 'create');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    fireEvent.click(screen.getByLabelText('Neu'));
    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByRole('button', { name: 'ESC -1' }));

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    expect(createSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('messages.validationErrors')).not.toBeInTheDocument();
    expect(screen.queryByText('Name ist erforderlich')).not.toBeInTheDocument();
  });

  it('removes touched draft rows with Escape without saving or validating', async () => {
    const props = baseProps((row) => (!row.name ? 'Name ist erforderlich' : null));
    const createSpy = vi.spyOn(props.api, 'create');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    fireEvent.click(screen.getByLabelText('Neu'));
    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));
    fireEvent.click(screen.getByRole('button', { name: 'Zelle -1-name' }));
    fireEvent.click(screen.getByRole('button', { name: 'ESC -1' }));

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    expect(createSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('messages.validationErrors')).not.toBeInTheDocument();
    expect(screen.queryByText('Name ist erforderlich')).not.toBeInTheDocument();
  });

  it('cancels existing row edits with Escape without saving or validating', async () => {
    const props = baseProps((row) => (!row.name ? 'Name ist erforderlich' : null));
    const updateSpy = vi.spyOn(props.api, 'update');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Zelle 1-name' }));
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    await waitFor(() => expect(screen.getByTestId('row-1')).toHaveAttribute('data-selected', 'true'));
    fireEvent.click(screen.getByRole('button', { name: 'ESC 1' }));

    await waitFor(() => {
      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
      expect(screen.getByTestId('row-1')).toHaveAttribute('data-selected', 'false');
    });
    expect(updateSpy).not.toHaveBeenCalled();
    expect(screen.queryByText('messages.validationErrors')).not.toBeInTheDocument();
    expect(screen.queryByText('Name ist erforderlich')).not.toBeInTheDocument();

    // Cancelling edit mode suppresses MUI's own default Escape handling
    // (which normally restores keyboard focus), so it has to be restored
    // manually — otherwise focus is stranded outside the grid entirely.
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name'));
  });

  it('moves through a new planting plan row with Tab without row validation', async () => {
    const props = baseProps((row) => {
      const missing = [
        !row.planting_date ? 'Pflanzdatum' : null,
        !row.bed ? 'Beet' : null,
      ].filter(Boolean);
      return missing.length > 0
        ? `Folgende Pflichtfelder müssen ausgefüllt werden: ${missing.join(', ')}`
        : null;
    });
    const createSpy = vi.spyOn(props.api, 'create');
    const plantingPlanColumns: GridColDef[] = [
      { field: 'crop', headerName: 'Kultur', editable: true },
      { field: 'planting_date', headerName: 'Pflanzdatum', editable: true },
      { field: 'bed', headerName: 'Beet', editable: true },
    ];

    render(
      <EditableDataGrid
        {...props}
        columns={plantingPlanColumns}
        createNewRow={() => ({
          id: -1,
          isNew: true,
          crop: 1,
          planting_date: '',
          bed: '',
        } as TestGridRow)}
        showDeleteAction={false}
      />,
    );

    await screen.findByRole('button', { name: 'Zelle 1-crop' });
    fireEvent.click(await screen.findByLabelText('Neu'));
    const cropCell = await screen.findByRole('button', { name: 'Zelle -1-crop' });
    fireEvent.click(cropCell);

    fireEvent.keyDown(cropCell, { key: 'Tab' });

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('-1-planting_date'));
    expect(screen.queryByText(/Folgende Pflichtfelder müssen ausgefüllt werden/)).not.toBeInTheDocument();
    expect(createSpy).not.toHaveBeenCalled();

    fireEvent.keyDown(await screen.findByRole('button', { name: 'Zelle -1-planting_date' }), {
      key: 'Tab',
      shiftKey: true,
    });

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('-1-crop'));
    expect(screen.queryByText(/Folgende Pflichtfelder müssen ausgefüllt werden/)).not.toBeInTheDocument();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('skips read-only cells during keyboard navigation', async () => {
    const props = baseProps();
    const columnsWithReadOnlyMiddle: GridColDef[] = [
      { field: 'name', headerName: 'Name', editable: true },
      { field: 'area_sqm', headerName: 'Fläche', editable: false },
      { field: 'notes', headerName: 'Notizen', editable: true },
    ];

    render(
      <EditableDataGrid
        {...props}
        columns={columnsWithReadOnlyMiddle}
        showDeleteAction={false}
      />,
    );

    const nameCell = await screen.findByRole('button', { name: 'Zelle 1-name' });
    fireEvent.keyDown(nameCell, {
      key: 'ArrowRight',
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-notes'));
    expect(screen.getByTestId('focused-cell')).not.toHaveTextContent('1-area_sqm');
  });

  it('keeps tabbing through an edited row when columns to the left are hidden', async () => {
    // Regression: the planting plans grid hides both harvest-date columns
    // below the `lg` breakpoint. Resolving the scroll target with MUI's
    // `getColumnIndexRelativeToVisibleColumns` (which counts hidden columns)
    // made `scrollToIndexes` throw, and the exception aborted the Tab
    // handler — Tab out of "Pflanzdatum" reached "Fläche" and then went dead,
    // never arriving at "Pflanzen".
    const props = baseProps(() => null);
    const plantingPlanColumns: GridColDef[] = [
      { field: 'crop', headerName: 'Kultur', editable: true },
      { field: 'planting_date', headerName: 'Pflanzdatum', editable: true },
      { field: 'harvest_date', headerName: 'Erntebeginn', editable: false },
      { field: 'harvest_end_date', headerName: 'Ernteende', editable: false },
      { field: 'area_sqm', headerName: 'Fläche', editable: true },
      { field: 'plants_count', headerName: 'Pflanzen', editable: true },
    ];

    render(
      <EditableDataGrid
        {...props}
        columns={plantingPlanColumns}
        columnVisibilityModel={{ harvest_date: false, harvest_end_date: false }}
        showDeleteAction={false}
      />,
    );

    const dateCell = await screen.findByRole('button', { name: 'Zelle 1-planting_date' });
    fireEvent.doubleClick(dateCell);
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

    fireEvent.keyDown(dateCell, { key: 'Tab' });
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-area_sqm'));

    fireEvent.keyDown(await screen.findByRole('button', { name: 'Zelle 1-area_sqm' }), { key: 'Tab' });
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-plants_count'));

    fireEvent.keyDown(await screen.findByRole('button', { name: 'Zelle 1-plants_count' }), {
      key: 'Tab',
      shiftKey: true,
    });
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-area_sqm'));
  });

  describe('dialog-edited cells', () => {
    const dialogColumns: GridColDef[] = [
      { field: 'name', headerName: 'Name', editable: true },
      { field: 'area_sqm', headerName: 'Anbaufläche', editable: false },
      { field: 'notes', headerName: 'Notizen', editable: true },
    ];

    const renderWithDialogColumn = (
      overrides: Partial<Parameters<typeof EditableDataGrid>[0]> = {},
    ) => {
      const props = baseProps(() => null);
      render(
        <EditableDataGrid
          {...props}
          columns={dialogColumns}
          dialogEditFields={['area_sqm']}
          showDeleteAction={false}
          {...overrides}
        />,
      );
      return props;
    };

    it('never opens the inline edit mode when the cell is clicked', async () => {
      renderWithDialogColumn();

      const cell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
      fireEvent.click(cell);

      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
      expect(mockSetEditCellValue).not.toHaveBeenCalled();
    });

    it('ignores F2 and printable keys that would start the inline editor', async () => {
      renderWithDialogColumn();

      const cell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
      fireEvent.keyDown(cell, { key: 'F2' });
      fireEvent.keyDown(cell, { key: '5' });

      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
      expect(mockSetEditCellValue).not.toHaveBeenCalled();
    });

    it('stays a keyboard navigation stop even though the column is not editable', async () => {
      renderWithDialogColumn();

      const nameCell = await screen.findByRole('button', { name: 'Zelle 1-name' });
      fireEvent.keyDown(nameCell, {
        key: 'ArrowRight',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      });

      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-area_sqm'));
    });

    it('saves the row right away when the dialog applies values in view mode', async () => {
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      const props = renderWithDialogColumn({ commandApiRef });
      const updateSpy = vi.spyOn(props.api, 'update');

      await waitFor(() => expect(commandApiRef.current).not.toBeNull());
      await act(async () => {
        await commandApiRef.current?.applyDialogEditValues(1, { area_sqm: 42 });
      });

      await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(1, expect.objectContaining({ area_sqm: 42 })));
      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
    });

    it('only feeds the open draft when the row is already being edited', async () => {
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      const props = renderWithDialogColumn({ commandApiRef });
      const updateSpy = vi.spyOn(props.api, 'update');

      await waitFor(() => expect(commandApiRef.current).not.toBeNull());
      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      await act(async () => {
        await commandApiRef.current?.applyDialogEditValues(1, { area_sqm: 42 });
      });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');

      fireEvent.click(screen.getByRole('button', { name: 'Enter speichern 1' }));
      await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(1, expect.objectContaining({ area_sqm: 42 })));
    });

    it('opens on single click in a new row and an edited saved row, but requires double click in a non-edited row (#3320)', async () => {
      const opened: Array<{ rowId: string | number; query?: string }> = [];
      function DialogCellProbe({ rowId, onIconClick }: { rowId: string | number; onIconClick?: () => void }) {
        useDialogEditCellOpenRequest(rowId, 'area_sqm', (query) => {
          opened.push({ rowId, query });
        });
        return (
          <div>
            <span data-testid={`dialog-text-${rowId}`}>Anbaufläche wählen</span>
            <button type="button" data-testid={`dialog-icon-${rowId}`} onClick={(event) => {
              event.stopPropagation();
              onIconClick?.();
            }}>
              Fruchtfolge
            </button>
          </div>
        );
      }

      const onIconClick = vi.fn();
      const props = baseProps(() => null);
      const probeColumns: GridColDef[] = [
        { field: 'name', headerName: 'Name', editable: true },
        {
          field: 'area_sqm',
          headerName: 'Anbaufläche',
          editable: false,
          renderCell: (params) => <DialogCellProbe rowId={params.id} onIconClick={onIconClick} />,
        },
        { field: 'notes', headerName: 'Notizen', editable: true },
      ];

      render(
        <EditableDataGrid
          {...props}
          columns={probeColumns}
          dialogEditFields={['area_sqm']}
          showDeleteAction={false}
        />,
      );

      // 1. Non-edited row: single click only selects, no edit class; double click opens.
      const savedText = await screen.findByTestId('dialog-text-1');
      const savedCell = savedText.closest('[role="gridcell"]') as HTMLElement;
      expect(savedCell.getAttribute('data-cell-class')).not.toContain(DIALOG_EDIT_ACTIVE_CELL_CLASS);
      fireEvent.click(savedText);
      expect(opened).toEqual([]);
      fireEvent.doubleClick(savedText);
      await waitFor(() => expect(opened).toEqual([{ rowId: 1, query: undefined }]));

      // 2. Saved row in edit mode: gets edit class; single click opens; inner icon click does not open.
      opened.length = 0;
      fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      expect(savedCell.getAttribute('data-cell-class')).toContain(DIALOG_EDIT_ACTIVE_CELL_CLASS);

      fireEvent.click(screen.getByTestId('dialog-icon-1'));
      expect(onIconClick).toHaveBeenCalledTimes(1);
      expect(opened).toEqual([]);

      fireEvent.click(savedText);
      await waitFor(() => expect(opened).toEqual([{ rowId: 1, query: undefined }]));

      // Enter also opens the picker and Escape cancels edit mode.
      opened.length = 0;
      fireEvent.keyDown(savedCell, { key: 'Enter' });
      await waitFor(() => expect(opened).toEqual([{ rowId: 1, query: undefined }]));
      fireEvent.click(screen.getByRole('button', { name: 'ESC 1' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(savedCell.getAttribute('data-cell-class')).not.toContain(DIALOG_EDIT_ACTIVE_CELL_CLASS);

      // 3. New row: starts in edit mode with edit class; single click opens the picker.
      opened.length = 0;
      fireEvent.click(screen.getByLabelText('Neu'));
      const newText = await screen.findByTestId('dialog-text--1');
      const newCell = newText.closest('[role="gridcell"]') as HTMLElement;
      expect(screen.getByTestId('mode--1')).toHaveTextContent('edit');
      expect(newCell.getAttribute('data-cell-class')).toContain(DIALOG_EDIT_ACTIVE_CELL_CLASS);
      fireEvent.click(newText);
      await waitFor(() => expect(opened).toEqual([{ rowId: -1, query: undefined }]));
    });

    it('never styles or opens a locked dialog-edited cell on single click and still explains why on edit attempt (#3320)', async () => {
      const opened: Array<string | number> = [];
      function LockedProbe({ rowId }: { rowId: string | number }) {
        useDialogEditCellOpenRequest(rowId, 'area_sqm', () => {
          opened.push(rowId);
        });
        return <span data-testid={`locked-dialog-text-${rowId}`}>Gesperrte Fläche</span>;
      }

      const props = baseProps(() => null);
      const lockedColumns: GridColDef[] = [
        { field: 'name', headerName: 'Name', editable: true },
        {
          field: 'area_sqm',
          headerName: 'Anbaufläche',
          editable: false,
          renderCell: (params) => <LockedProbe rowId={params.id} />,
        },
      ];

      render(
        <EditableDataGrid
          {...props}
          columns={lockedColumns}
          dialogEditFields={['area_sqm']}
          getCellReadOnlyReason={(_row, field) => (field === 'area_sqm' ? 'Fläche ist hier gesperrt.' : null)}
          showDeleteAction={false}
        />,
      );

      const text = await screen.findByTestId('locked-dialog-text-1');
      const cell = text.closest('[role="gridcell"]') as HTMLElement;

      // Enter row edit mode through another editable column.
      fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      // Locked growing area shows neither edit class nor opens on single click.
      expect(cell.getAttribute('data-cell-class')).not.toContain(DIALOG_EDIT_ACTIVE_CELL_CLASS);
      fireEvent.click(text);
      expect(opened).toEqual([]);

      // Double click still explains why the cell is locked.
      fireEvent.doubleClick(cell, { button: 0 });
      expect(opened).toEqual([]);
      expect(await screen.findByText('Fläche ist hier gesperrt.')).toBeVisible();
    });
  });

  it('focuses the next editable row cell once after Tab saves the edited row', async () => {
    const props = baseProps(() => null);
    vi.spyOn(props.api, 'list').mockResolvedValue({
      data: {
        results: [
          createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 }),
          createGridRow({ id: 2, name: 'Beet B', area_sqm: 8 }),
        ],
      },
    });
    const updateSpy = vi.spyOn(props.api, 'update');

    render(<EditableDataGrid {...props} showDeleteAction={false} />);

    const lastEditableCell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
    fireEvent.doubleClick(lastEditableCell);
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

    mockSetCellFocus.mockClear();
    fireEvent.keyDown(lastEditableCell, {
      key: 'Tab',
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    });

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalled();
      expect(mockSetCellFocus).toHaveBeenCalledTimes(1);
      expect(mockSetCellFocus).toHaveBeenCalledWith(2, 'name');
      expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name');
    });
  });

  describe('Tab at the dataset boundary in row edit mode', () => {
    const tabKey = { key: 'Tab', altKey: false, ctrlKey: false, metaKey: false };

    const renderBetweenControls = (
      rows: TestGridRow[],
      validateRow: (row: TestGridRow) => string | null = () => null,
    ) => {
      const props = basePropsWithRows(rows);
      const updateSpy = vi.mocked(props.api.update);
      render(
        <>
          <button type="button">Vor der Tabelle</button>
          <EditableDataGrid {...props} validateRow={validateRow} showDeleteAction={false} />
          <button type="button">Nach der Tabelle</button>
        </>,
        { wrapper: hints?.Wrapper },
      );
      return { updateSpy };
    };

    const startEditOn = async (rowId: number, field: string): Promise<HTMLElement> => {
      const cell = await screen.findByRole('button', { name: `Zelle ${rowId}-${field}` });
      fireEvent.doubleClick(cell);
      await waitFor(() => expect(screen.getByTestId(`mode-${rowId}`)).toHaveTextContent('edit'));
      act(() => cell.focus());
      return cell;
    };

    it('saves the last row and then hands Tab to the control after the table', async () => {
      const { updateSpy } = renderBetweenControls([
        createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 }),
        createGridRow({ id: 2, name: 'Beet B', area_sqm: 8 }),
      ]);
      const lastCell = await startEditOn(2, 'area_sqm');

      fireEvent.keyDown(lastCell, { ...tabKey, shiftKey: false });

      await waitFor(() => expect(screen.getByRole('button', { name: 'Nach der Tabelle' })).toHaveFocus());
      expect(updateSpy).toHaveBeenCalledWith(2, expect.objectContaining({ name: 'Beet B' }));
      expect(screen.getByTestId('mode-2')).toHaveTextContent('view');
    });

    it('saves the first row and then hands Shift+Tab to the control before the table', async () => {
      const { updateSpy } = renderBetweenControls([
        createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 }),
        createGridRow({ id: 2, name: 'Beet B', area_sqm: 8 }),
      ]);
      const firstCell = await startEditOn(1, 'name');

      fireEvent.keyDown(firstCell, { ...tabKey, shiftKey: true });

      await waitFor(() => expect(screen.getByRole('button', { name: 'Vor der Tabelle' })).toHaveFocus());
      expect(updateSpy).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Beet A' }));
    });

    it('leaves a one-row table in both directions', async () => {
      renderBetweenControls([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);

      const lastCell = await startEditOn(1, 'area_sqm');
      fireEvent.keyDown(lastCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Nach der Tabelle' })).toHaveFocus());

      const firstCell = await startEditOn(1, 'name');
      fireEvent.keyDown(firstCell, { ...tabKey, shiftKey: true });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Vor der Tabelle' })).toHaveFocus());
    });

    it('leaves focus on another cell of the row the user moved to while the save was running', async () => {
      const { updateSpy } = renderBetweenControls([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      let finishSave: () => void = () => undefined;
      updateSpy.mockImplementationOnce((id, data) => new Promise((resolve) => {
        finishSave = () => resolve({ data: createGridRow({ ...(data as Partial<TestGridRow>), id: Number(id) }) });
      }));
      const lastCell = await startEditOn(1, 'area_sqm');

      fireEvent.keyDown(lastCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(updateSpy).toHaveBeenCalled());
      const nameCell = screen.getByRole('button', { name: 'Zelle 1-name' });
      act(() => nameCell.focus());
      await act(async () => finishSave());

      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(nameCell).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Nach der Tabelle' })).not.toHaveFocus();
    });

    it('keeps the row in edit mode and focus in the table when the save fails validation', async () => {
      const { updateSpy } = renderBetweenControls(
        [createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })],
        () => 'Name ist erforderlich',
      );
      const lastCell = await startEditOn(1, 'area_sqm');

      fireEvent.keyDown(lastCell, { ...tabKey, shiftKey: false });

      expect(await screen.findByText('Name ist erforderlich')).toBeInTheDocument();
      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(lastCell).toHaveFocus();
    });

    it('does not leave the table mid-row: Tab inside the last row moves to its next cell', async () => {
      renderBetweenControls([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      const nameCell = await startEditOn(1, 'name');

      fireEvent.keyDown(nameCell, { ...tabKey, shiftKey: false });

      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-area_sqm'));
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(screen.getByRole('button', { name: 'Nach der Tabelle' })).not.toHaveFocus();
    });

    it('saves a draft that Tab carried through a dialog-edited cell before leaving the table', async () => {
      // Tab into a cell with its own editor copies the row's draft into the
      // grid rows. The save must still compare against the row as it was
      // before the edit, or a before-save check that skips unchanged rows
      // drops the edit while the row shows it.
      const props = basePropsWithRows([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      const onBeforeSaveRow = vi.fn((row: TestGridRow, original?: TestGridRow) => (
        row.name === original?.name ? 'unchanged' as const : true
      ));
      render(
        <>
          <EditableDataGrid
            {...props}
            columns={[
              { field: 'name', headerName: 'Name', editable: true },
              { field: 'notes', headerName: 'Notizen', editable: false },
            ]}
            dialogEditFields={['notes']}
            onBeforeSaveRow={onBeforeSaveRow}
            validateRow={() => null}
            showDeleteAction={false}
          />
          <button type="button">Nach der Tabelle</button>
        </>,
        { wrapper: hints?.Wrapper },
      );
      const nameCell = await startEditOn(1, 'name');
      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'name', value: 'Beet Neu' });
      });

      fireEvent.keyDown(nameCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-notes'));
      const notesCell = screen.getByRole('button', { name: 'Zelle 1-notes' });
      act(() => notesCell.focus());
      fireEvent.keyDown(notesCell, { ...tabKey, shiftKey: false });

      await waitFor(() => expect(screen.getByRole('button', { name: 'Nach der Tabelle' })).toHaveFocus());
      expect(onBeforeSaveRow).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Beet Neu' }),
        expect.objectContaining({ name: 'Beet A' }),
      );
      expect(props.api.update).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Beet Neu' }));
    });

    it('saves an edit back to the value a row had before it was reloaded', async () => {
      // Selecting a cell keeps a copy of the row for Escape. A reload since
      // then must not make an edit back to that copy's value look unchanged.
      const props = basePropsWithRows([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      const commandApiRef: { current: EditableDataGridCommandApi | null } = { current: null };
      const onBeforeSaveRow = vi.fn((row: TestGridRow, original?: TestGridRow) => (
        row.name === original?.name ? 'unchanged' as const : true
      ));
      render(
        <>
          <EditableDataGrid
            {...props}
            commandApiRef={commandApiRef}
            columns={[
              { field: 'name', headerName: 'Name', editable: true },
              { field: 'notes', headerName: 'Notizen', editable: false },
            ]}
            dialogEditFields={['notes']}
            onBeforeSaveRow={onBeforeSaveRow}
            validateRow={() => null}
            showDeleteAction={false}
          />
          <button type="button">Nach der Tabelle</button>
        </>,
        { wrapper: hints?.Wrapper },
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Zelle 1-name' }));
      vi.mocked(props.api.list).mockResolvedValue({
        data: { results: [createGridRow({ id: 1, name: 'Beet B', area_sqm: 12 })] },
      });
      await act(async () => {
        await commandApiRef.current?.reload();
      });

      const nameCell = await startEditOn(1, 'name');
      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'name', value: 'Beet A' });
      });
      fireEvent.keyDown(nameCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-notes'));
      const notesCell = screen.getByRole('button', { name: 'Zelle 1-notes' });
      act(() => notesCell.focus());
      fireEvent.keyDown(notesCell, { ...tabKey, shiftKey: false });

      await waitFor(() => expect(screen.getByRole('button', { name: 'Nach der Tabelle' })).toHaveFocus());
      expect(onBeforeSaveRow).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'Beet A' }),
        expect.objectContaining({ name: 'Beet B' }),
      );
      expect(props.api.update).toHaveBeenCalledWith(1, expect.objectContaining({ name: 'Beet A' }));
    });

    it('keeps focus on the created row when Tab commits a new row at the page edge', async () => {
      const props = basePropsWithRows([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      const createSpy = vi.spyOn(props.api, 'create');
      render(
        <EditableDataGrid {...props} validateRow={() => null} showDeleteAction={false} />,
        { wrapper: hints?.Wrapper },
      );
      await screen.findByRole('button', { name: 'Zelle 1-name' });
      fireEvent.click(screen.getByLabelText('Neu'));
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('-1-name'));
      expect(screen.getByTestId('mode--1')).toHaveTextContent('edit');
      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: -1, field: 'name', value: 'Beet Neu' });
      });

      fireEvent.keyDown(screen.getByRole('button', { name: 'Zelle -1-name' }), { ...tabKey, shiftKey: false });
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('-1-area_sqm'));
      fireEvent.keyDown(screen.getByRole('button', { name: 'Zelle -1-area_sqm' }), { ...tabKey, shiftKey: false });

      await waitFor(() => expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ name: 'Beet Neu' })));
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('100-area_sqm'));
      expect(screen.queryByRole('button', { name: 'Zelle -1-area_sqm' })).not.toBeInTheDocument();
    });

    it('keeps the move inside a surrounding dialog and wraps at its edge', async () => {
      const props = basePropsWithRows([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      render(
        <>
          <div role="dialog">
            <button type="button">Dialog schließen</button>
            <EditableDataGrid {...props} validateRow={() => null} showDeleteAction={false} />
          </div>
          <button type="button">Seite hinter dem Dialog</button>
        </>,
        { wrapper: hints?.Wrapper },
      );
      const lastCell = await startEditOn(1, 'area_sqm');

      fireEvent.keyDown(lastCell, { ...tabKey, shiftKey: false });

      await waitFor(() => expect(screen.getByRole('button', { name: 'Dialog schließen' })).toHaveFocus());
    });
  });

  it('keeps internal focus synchronized after Enter save so ArrowUp moves to the edited row', async () => {
    await editSecondRowAndSaveWithEnter();

    pressCellKey(3, 'name', 'ArrowUp');

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name'));
  });

  it('keeps internal focus synchronized after Enter save so ArrowDown moves immediately to the following row', async () => {
    await editSecondRowAndSaveWithEnter();

    pressCellKey(3, 'name', 'ArrowDown');

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('4-name'));
  });

  it('keeps internal focus synchronized after Enter save so Tab starts from the visible cell', async () => {
    await editSecondRowAndSaveWithEnter();

    pressCellKey(3, 'name', 'Tab');

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('3-area_sqm'));
  });

  it('keeps internal focus synchronized after Enter save so Shift+Tab starts from the visible cell', async () => {
    await editSecondRowAndSaveWithEnter();

    pressCellKey(3, 'name', 'Tab', { shiftKey: true });

    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-area_sqm'));
  });

  it('keeps keyboard navigation anchored after Escape cancels an edit', async () => {
    renderGridWithKeyboardRows();
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 2-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-2')).toHaveTextContent('edit'));

    fireEvent.click(screen.getByRole('button', { name: 'ESC 2' }));
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name'));

    pressCellKey(2, 'name', 'ArrowUp');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name'));

    pressCellKey(1, 'name', 'ArrowDown');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name'));
  });

  it('keeps keyboard navigation anchored after a mouse-selected cell returns to view mode', async () => {
    renderGridWithKeyboardRows();
    fireEvent.click(await screen.findByRole('button', { name: 'Zelle 3-name' }));
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('3-name'));
    fireEvent.click(screen.getByRole('button', { name: 'ESC 3' }));
    await waitFor(() => expect(screen.getByTestId('mode-3')).toHaveTextContent('view'));

    pressCellKey(3, 'name', 'ArrowUp');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name'));

    pressCellKey(2, 'name', 'ArrowDown');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('3-name'));
  });

  it('keeps focus on the first row when Enter saves it and ArrowUp is pressed', async () => {
    renderGridWithKeyboardRows();
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

    fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name'));

    pressCellKey(2, 'name', 'ArrowUp');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name'));
  });

  it('keeps focus on the last row when Enter saves it without a following row', async () => {
    renderGridWithKeyboardRows();
    fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 4-name' }));
    await waitFor(() => expect(screen.getByTestId('mode-4')).toHaveTextContent('edit'));

    fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 4' }));
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('4-name'));

    pressCellKey(4, 'name', 'ArrowDown');
    await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('4-name'));
  });

  it('shows required-field validation when explicitly saving an incomplete new row', async () => {
    const props = baseProps((row) => {
      const missing = [
        !row.planting_date ? 'Pflanzdatum' : null,
        !row.bed ? 'Beet' : null,
      ].filter(Boolean);
      return missing.length > 0
        ? `Folgende Pflichtfelder müssen ausgefüllt werden: ${missing.join(', ')}`
        : null;
    });
    const createSpy = vi.spyOn(props.api, 'create');
    const plantingPlanColumns: GridColDef[] = [
      { field: 'crop', headerName: 'Kultur', editable: true },
      { field: 'planting_date', headerName: 'Pflanzdatum', editable: true },
      { field: 'bed', headerName: 'Beet', editable: true },
    ];

    render(
      <EditableDataGrid
        {...props}
        columns={plantingPlanColumns}
        createNewRow={() => ({
          id: -1,
          isNew: true,
          crop: 1,
          planting_date: '',
          bed: '',
        } as TestGridRow)}
        showDeleteAction={false}
      />,
    );

    await screen.findByRole('button', { name: 'Zelle 1-crop' });
    fireEvent.click(await screen.findByLabelText('Neu'));
    const saveDraftButton = await screen.findByRole('button', { name: 'Blur speichern -1' });
    fireEvent.click(saveDraftButton);

    expect(await screen.findByText('Folgende Pflichtfelder müssen ausgefüllt werden: Pflanzdatum, Beet')).toBeInTheDocument();
    expect(createSpy).not.toHaveBeenCalled();
  });

  it('shows row-bound save/cancel actions only while row is being edited', async () => {
    const user = userEvent.setup();
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showFooterEditControls={false}
        showRowEditActions={true}
      />,
    );

    await waitFor(() => expect(screen.queryByRole('button', { name: 'actions.save' })).not.toBeInTheDocument());
    await user.dblClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'actions.cancel' })).toBeInTheDocument();
    });
  });

  it('clears row dirty indicator after cancel', async () => {
    const user = userEvent.setup();
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showFooterEditControls={false}
        showRowEditActions={true}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    await user.dblClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'actions.cancel' })).toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'ESC 1' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'actions.cancel' })).not.toBeInTheDocument());
  });

  it('clears row dirty indicator after successful save', async () => {
    const user = userEvent.setup();
    const props = baseProps(() => null);
    const updateSpy = vi.spyOn(props.api, 'update');
    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showFooterEditControls={false}
        showRowEditActions={true}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    await user.dblClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'actions.save' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('row-1')).toHaveAttribute('data-selected', 'true'));
    await user.click(screen.getByRole('button', { name: /Tab speichern 1/i }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalled();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
      expect(screen.getByTestId('row-1')).toHaveAttribute('data-selected', 'false');
      expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name');
    });
  });

  it('opens contextual row actions without rendering a permanent action column', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Löschen' })).not.toBeInTheDocument();

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const stopPropagationSpy = vi.spyOn(contextMenuEvent, 'stopPropagation');
    fireEvent(screen.getByTestId('row-1'), contextMenuEvent);

    expect(screen.queryByRole('menuitem', { name: 'Bearbeiten' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Löschen' })).toBeInTheDocument();
    expect(contextMenuEvent.defaultPrevented).toBe(true);
    expect(stopPropagationSpy).toHaveBeenCalled();
  });

  it('opens row actions from a touch long-press and suppresses the trailing click, so the cell does not also enter edit mode', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    const row = screen.getByTestId('row-1');

    let touchEndEvent: TouchEvent;
    vi.useFakeTimers();
    try {
      fireEvent.touchStart(row, { touches: [{ identifier: 1, clientX: 10, clientY: 10 }] });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      // A real browser would synthesize a trailing click from this touchend
      // (which the grid would otherwise treat as a tap-to-edit on the cell
      // underneath) unless its default is prevented — jsdom doesn't perform
      // that synthesis itself, so defaultPrevented is the testable proxy.
      touchEndEvent = new TouchEvent('touchend', { bubbles: true, cancelable: true });
      fireEvent(row, touchEndEvent);
    } finally {
      vi.useRealTimers();
    }

    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    expect(touchEndEvent!.defaultPrevented).toBe(true);
    expect(screen.queryByTestId('mode-1')).not.toHaveTextContent('edit');
  });

  it('a tap outside the open row-action menu (on another cell) only closes it, and does not start editing that cell', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    const firstRow = screen.getByTestId('row-1');
    const otherCell = screen.getByRole('button', { name: 'Zelle 1-area_sqm' });

    vi.useFakeTimers();
    try {
      fireEvent.touchStart(firstRow, { touches: [{ identifier: 1, clientX: 10, clientY: 10 }] });
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();

    // A tap that lands outside the menu, on a *different* cell, must only
    // dismiss the menu — not also start editing that cell.
    const outsideTap = new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [] });
    fireEvent(otherCell, outsideTap);

    expect(screen.queryByRole('menuitem', { name: 'Duplizieren' })).not.toBeInTheDocument();
    expect(outsideTap.defaultPrevented).toBe(true);
    expect(screen.queryByTestId('mode-1')).not.toHaveTextContent('edit');

    // A further interaction with that same cell now behaves completely
    // normally — the menu is closed, so nothing intercepts it.
    fireEvent.doubleClick(otherCell);

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
  });

  it('a left click outside the open row-action menu only closes it before a double click can edit the cell', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    const row = screen.getByTestId('row-1');
    const otherCell = screen.getByRole('button', { name: 'Zelle 1-area_sqm' });

    fireEvent.contextMenu(row);
    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();

    const pointerDownEvent = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    fireEvent(otherCell, pointerDownEvent);
    const mouseDownEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    fireEvent(otherCell, mouseDownEvent);
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    fireEvent(otherCell, clickEvent);

    expect(screen.queryByRole('menuitem', { name: 'Duplizieren' })).not.toBeInTheDocument();
    expect(pointerDownEvent.defaultPrevented).toBe(true);
    expect(mouseDownEvent.defaultPrevented).toBe(false);
    expect(clickEvent.defaultPrevented).toBe(true);
    expect(screen.queryByTestId('mode-1')).not.toHaveTextContent('edit');

    fireEvent.doubleClick(otherCell);

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
  });

  it('ignores normal cell clicks while a row-action context menu is still open', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    const otherCell = screen.getByText('Zelle 1-area_sqm').closest('button');
    expect(otherCell).not.toBeNull();

    fireEvent.click(otherCell as HTMLButtonElement);

    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
  });

  it('does not open row actions on a short tap (touch)', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    const row = screen.getByTestId('row-1');

    vi.useFakeTimers();
    try {
      fireEvent.touchStart(row, { touches: [{ identifier: 1, clientX: 10, clientY: 10 }] });
      fireEvent.touchEnd(row);
      act(() => {
        vi.advanceTimersByTime(600);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(screen.queryByRole('menuitem', { name: 'Duplizieren' })).not.toBeInTheDocument();
  });

  it('keeps row actions right-click only without a hover trigger', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.mouseMove(screen.getByTestId('row-1'));

    expect(screen.queryByRole('button', { name: 'Aktionen' })).not.toBeInTheDocument();

    fireEvent.contextMenu(screen.getByTestId('row-1'));

    expect(screen.queryByRole('menuitem', { name: 'Bearbeiten' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
  });

  it('renders configured inline row actions inside the requested cell', async () => {
    const props = baseProps();
    const deleteSpy = vi.spyOn(props.api, 'delete');
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        inlineRowActionField="name"
        getInlineRowActions={(row, helpers) => [
          {
            id: 'delete',
            label: 'Löschen',
            onClick: () => helpers.delete(row.id),
          },
        ]}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(1));
  });

  it('renders configured inline row actions when the requested cell is empty', async () => {
    const props = basePropsWithRows([createGridRow({ id: 1, name: '', area_sqm: 12 })]);
    const deleteSpy = vi.spyOn(props.api, 'delete');
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        inlineRowActionField="name"
        getInlineRowActions={(row, helpers) => [
          {
            id: 'delete',
            label: 'Löschen',
            onClick: () => helpers.delete(row.id),
          },
        ]}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(1));
  });

  it('opens the contextual row action menu from the configured inline actions cell', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        inlineRowActionField="name"
        showInlineRowActionMenu
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Aktionen' }));

    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Löschen' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'actions.copyRow' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'actions.copyTable' })).toBeInTheDocument();
  });

  it('opens the app context menu (not the native one) when right-clicking directly on the inline action icon', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        inlineRowActionField="name"
        showInlineRowActionMenu
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    const actionsButton = screen.getByRole('button', { name: 'Aktionen' });
    // A real right-click on a MUI IconButton icon lands on the inner SVG
    // <path>, an SVGElement rather than an HTMLElement - regression guard
    // for the bug where such right-clicks fell through to the native menu.
    const iconPath = actionsButton.querySelector('svg path');
    expect(iconPath).not.toBeNull();

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    fireEvent(iconPath as Element, contextMenuEvent);

    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Löschen' })).toBeInTheDocument();
    expect(contextMenuEvent.defaultPrevented).toBe(true);
  });

  it('left-click on the inline action icon still works normally after the context-menu fix', async () => {
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        inlineRowActionField="name"
        showInlineRowActionMenu
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Aktionen' }));

    expect(screen.getByRole('menuitem', { name: 'Duplizieren' })).toBeInTheDocument();
  });

  it('duplicates a row from the contextual menu and starts editing the copy', async () => {
    const user = userEvent.setup();
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('1'));
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await user.click(screen.getByRole('menuitem', { name: 'Duplizieren' }));

    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('mode--2')).toHaveTextContent('edit');
  });

  it('runs delete from the contextual row action menu', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const deleteSpy = vi.spyOn(props.api, 'delete');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await user.click(screen.getByRole('menuitem', { name: 'Löschen' }));

    await waitFor(() => expect(deleteSpy).toHaveBeenCalledWith(1));
  });

  it('deletes a row in the backend right away and recreates it from the delete undo snackbar', async () => {
    const user = userEvent.setup();
    const props = serverBackedProps([createGridRow({ id: 1 }), createGridRow({ id: 2, name: 'Beet B' })]);
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await user.click(screen.getByRole('menuitem', { name: 'Löschen' }));

    expect(screen.queryByTestId('row-1')).not.toBeInTheDocument();
    // The delete is already persisted while undo is still offered — a reload
    // at this point must not bring the row back.
    await waitFor(() => expect(props.api.delete).toHaveBeenCalledWith(1));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(await screen.findByText('Anbauplan gelöscht')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rückgängig: Anbauplan gelöscht' }));

    await waitFor(() => expect(props.api.create).toHaveBeenCalledWith({
      name: 'Beet A',
      area_sqm: 12,
      notes: '',
    }));
    await waitFor(() => expect(screen.getByTestId('row-count')).toHaveTextContent('2'));
    expect(screen.getByTestId('row-100')).toBeInTheDocument();
  });

  it('does not defer the backend delete until the undo window has passed', async () => {
    const props = baseProps();
    const deleteSpy = vi.spyOn(props.api, 'delete');

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Löschen' }));
    });

    expect(deleteSpy).toHaveBeenCalledWith(1);
  });

  it('puts the row back and reports the error when the immediate delete fails', async () => {
    const props = baseProps();
    vi.spyOn(props.api, 'list').mockResolvedValue({
      data: { results: [createGridRow({ id: 1 }), createGridRow({ id: 2, name: 'Beet B' })] },
    });
    vi.spyOn(props.api, 'delete').mockRejectedValue(new Error('boom'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Löschen' }));
    });

    expect(screen.getByTestId('row-1')).toBeInTheDocument();
    expect(screen.queryByText('Anbauplan gelöscht')).not.toBeInTheDocument();
    expect(screen.getByText('Löschen fehlgeschlagen')).toBeInTheDocument();
    consoleErrorSpy.mockRestore();
  });

  it('discards an unsaved new row without backend delete or undo state', async () => {
    const user = userEvent.setup();
    const props = baseProps();
    const deleteSpy = vi.spyOn(props.api, 'delete');
    const confirmSpy = vi.spyOn(window, 'confirm');

    render(
      <EditableDataGrid
        {...props}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    await user.click(screen.getByLabelText('Neu'));
    await waitFor(() => expect(screen.getByTestId('row--1')).toBeInTheDocument());
    await user.click(within(screen.getByTestId('row--1')).getByLabelText('Löschen'));

    expect(screen.queryByTestId('row--1')).not.toBeInTheDocument();
    expect(screen.queryByText('Anbauplan gelöscht')).not.toBeInTheDocument();
    expect(screen.getByTestId('focused-cell')).not.toHaveTextContent('-1-');
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('handles multiple immediate deletions independently', async () => {
    const user = userEvent.setup();
    const props = serverBackedProps([createGridRow({ id: 1 }), createGridRow({ id: 2, name: 'Beet B' })]);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -3, isNew: true })}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await user.click(screen.getByRole('menuitem', { name: 'Löschen' }));
    fireEvent.contextMenu(screen.getByTestId('row-2'));
    await user.click(screen.getByRole('menuitem', { name: 'Löschen' }));

    expect(screen.queryByTestId('row-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('row-2')).not.toBeInTheDocument();
    await waitFor(() => expect(props.api.delete).toHaveBeenCalledWith(1));
    expect(props.api.delete).toHaveBeenCalledWith(2);

    const undoButtons = await screen.findAllByRole('button', { name: 'Rückgängig: Anbauplan gelöscht' });
    expect(undoButtons).toHaveLength(2);
    await user.click(undoButtons[0]);

    // Only the undone row is recreated; the second deletion stays deleted and
    // keeps its own snackbar.
    await waitFor(() => expect(props.api.create).toHaveBeenCalledTimes(1));
    expect(props.api.create).toHaveBeenCalledWith({ name: 'Beet A', area_sqm: 12, notes: '' });
    await waitFor(() => expect(screen.getByTestId('row-100')).toBeInTheDocument());
    expect(screen.queryByTestId('row-2')).not.toBeInTheDocument();
  });

  it('reloads the restored row from the backend after undo', async () => {
    const user = userEvent.setup();
    const props = serverBackedProps([createGridRow({ id: 1 }), createGridRow({ id: 2, name: 'Beet B' })]);

    render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await user.click(screen.getByRole('menuitem', { name: 'Löschen' }));
    await user.click(await screen.findByRole('button', { name: 'Rückgängig: Anbauplan gelöscht' }));

    // The restore recreates the record, so the row comes back with the id the
    // backend assigned rather than the id it had before the delete.
    await waitFor(() => expect(screen.getByTestId('row-100')).toBeInTheDocument());
    expect(screen.getAllByRole('row').map((row) => row.getAttribute('data-id'))).toEqual(['2', '100']);
  });

  it('keeps the delete persisted when the grid unmounts right after deleting', async () => {
    const props = baseProps();
    const deleteSpy = vi.spyOn(props.api, 'delete');
    const { unmount } = render(
      <EditableDataGrid
        {...props}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
        deleteUndoOptions={{ message: 'Anbauplan gelöscht' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('row-1')).toBeInTheDocument());
    fireEvent.contextMenu(screen.getByTestId('row-1'));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Löschen' }));
    });
    unmount();

    // Leaving the page (or reloading it) must not undo the delete.
    expect(deleteSpy).toHaveBeenCalledWith(1);
  });

  it('keeps inline editing available when contextual actions are enabled', async () => {
    const user = userEvent.setup();
    render(
      <EditableDataGrid
        {...baseProps()}
        showDeleteAction={false}
        showRowEditActions={false}
        duplicateRow={(row) => ({ ...row, id: -2, isNew: true })}
      />,
    );

    await waitFor(() => expect(screen.getByRole('button', { name: 'Zelle 1-name' })).toBeInTheDocument());
    await user.dblClick(screen.getByRole('button', { name: 'Zelle 1-name' }));

    await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
  });

  describe('spreadsheet edit model', () => {
    const cellButton = (rowId: number, field = 'name') => screen.getByRole('button', { name: `Zelle ${rowId}-${field}` });
    const singleClick = (rowId: number, field = 'name') => fireEvent.click(cellButton(rowId, field), { detail: 1 });
    const waitOutHintDelay = () => act(() => new Promise<void>((resolve) => {
      window.setTimeout(resolve, EDIT_HINT_DELAY_MS + 50);
    }));

    beforeEach(() => {
      hints = createHintHarness();
    });

    afterEach(() => { hints = undefined; });

    it('selects a cell on a single click without starting the edit', async () => {
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });

      singleClick(1);

      expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name');
      expect(screen.getByTestId('row-1')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('mode-1')).toHaveTextContent('view');
    });

    it.each([
      ['a double click', () => fireEvent.doubleClick(cellButton(1))],
      ['Enter', () => fireEvent.keyDown(cellButton(1), { key: 'Enter' })],
      ['F2', () => fireEvent.keyDown(cellButton(1), { key: 'F2' })],
      ['typing', () => fireEvent.keyDown(cellButton(1), { key: 'K' })],
    ])('starts the edit with %s', async (_trigger, startEdit) => {
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });

      startEdit();

      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
    });

    it('saves on a click into another row without pulling focus back to the saved row', async () => {
      const props = renderGridWithKeyboardRows();
      const updateSpy = vi.spyOn(props.api, 'update');
      await screen.findByRole('button', { name: 'Zelle 1-name' });
      fireEvent.doubleClick(cellButton(1));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      singleClick(2);
      mockSetCellFocus.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Blur speichern 1' }));

      await waitFor(() => expect(updateSpy).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(screen.getByTestId('mode-2')).toHaveTextContent('view');
      expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name');
      expect(mockSetCellFocus).not.toHaveBeenCalledWith(1, expect.anything());
    });

    it('shows the edit hint shortly after a single click on an editable cell', async () => {
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });

      singleClick(1);
      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();

      expect(await screen.findByText('messages.tableEditHint')).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite');
    });

    it('does not show the edit hint for a double click, which starts the edit instead', async () => {
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });

      singleClick(1);
      fireEvent.doubleClick(cellButton(1));
      await waitOutHintDelay();

      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();
    });

    it('does not show the edit hint once a cell was edited in this table', async () => {
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });

      fireEvent.keyDown(cellButton(2), { key: 'Enter' });
      singleClick(1);
      await waitOutHintDelay();

      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();
    });

    it('does not show the edit hint once a cell was edited in another table', async () => {
      const growingAreasTable = renderHook(useEditHint, { wrapper: hints?.Wrapper });
      act(() => growingAreasTable.result.current.markEdited());
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });

      singleClick(1);
      await waitOutHintDelay();

      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();
    });

    it('closes the edit hint on the next click and does not bring it back in this visit', async () => {
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });
      singleClick(1);
      expect(await screen.findByText('messages.tableEditHint')).toBeInTheDocument();

      fireEvent.click(cellButton(2), { detail: 1 });
      await waitFor(() => expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument());
      await waitOutHintDelay();

      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();
    });

    it('stops showing the edit hint after it was dismissed', async () => {
      const firstVisit = renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });
      singleClick(1);
      fireEvent.click(await screen.findByRole('button', { name: 'messages.tableEditHintDismiss' }));
      await waitFor(() => expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument());
      firstVisit.unmount();

      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });
      singleClick(2);
      await waitOutHintDelay();

      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();
    });

    it(`stops showing the edit hint after ${TABLE_EDIT_HINT_MAX_SHOWN} page visits with it`, async () => {
      for (let visit = 0; visit < TABLE_EDIT_HINT_MAX_SHOWN; visit += 1) {
        const view = renderGridWithKeyboardRows();
        await screen.findByRole('button', { name: 'Zelle 1-name' });
        singleClick(1);
        expect(await screen.findByText('messages.tableEditHint')).toBeInTheDocument();
        view.unmount();
      }
      renderGridWithKeyboardRows();
      await screen.findByRole('button', { name: 'Zelle 1-name' });
      singleClick(1);
      await waitOutHintDelay();

      expect(screen.queryByText('messages.tableEditHint')).not.toBeInTheDocument();
    });
  });

  describe('refused by the deploy write lock (#584)', () => {
    const writeLocked = () => Object.assign(
      new AxiosError('Service Unavailable', 'ERR_BAD_RESPONSE', { method: 'patch' } as never, undefined, {
        status: 503, statusText: 'Service Unavailable', headers: { 'retry-after': '60' }, config: {} as never,
        data: { code: 'write_locked', detail: 'OpenFarmPlanner is being updated.', retry_after: 60 },
      }),
    );

    it('keeps the typed value in the open edit, explains the refusal and saves only when asked again', async () => {
      const props = baseProps(() => null);
      const updateSpy = vi.spyOn(props.api, 'update')
        .mockRejectedValueOnce(writeLocked())
        .mockResolvedValueOnce({ data: createGridRow({ id: 1, name: 'Beet A', area_sqm: 999 }) });
      render(<EditableDataGrid {...props} showDeleteAction={false} />);

      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-area_sqm' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      act(() => {
        vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current
          .setEditCellValue({ id: 1, field: 'area_sqm', value: 999 });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'OpenFarmPlanner wird gerade aktualisiert. Du kannst gleich wieder speichern.',
      );
      // The input stays visible and unsaved: the row is still being edited and offers discard.
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(screen.getByTestId('edit-input-1-area_sqm')).toHaveValue('999');
      expect(screen.getByTestId('grid-edit-discard-changes')).toBeInTheDocument();

      // Nothing is replayed automatically.
      await new Promise((resolve) => window.setTimeout(resolve, 100));
      expect(updateSpy).toHaveBeenCalledTimes(1);

      // After the update the user saves the same draft again, without retyping.
      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(updateSpy).toHaveBeenCalledTimes(2);
      expect(updateSpy).toHaveBeenLastCalledWith(1, expect.objectContaining({ area_sqm: 999 }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  describe('rejected row edit cancellation (#2499)', () => {
    it('cancels a rejected edit with Escape after clicking outside without another save attempt', async () => {
      const props = baseProps(() => null);
      const updateSpy = vi.spyOn(props.api, 'update').mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: { area_sqm: ['Die Fläche dieses Beets wird im überlappenden Zeitraum überschritten.'] },
        },
      });
      render(
        <EditableDataGrid {...props} showDeleteAction={false} />,
      );

      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-area_sqm' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));

      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'area_sqm', value: 999 });
      });

      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.',
      );
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(screen.getByTestId('grid-edit-discard-changes')).toBeInTheDocument();
      const areaCell = screen.getByRole('button', { name: 'Zelle 1-area_sqm' }).closest('[role="gridcell"]');
      expect(areaCell).toHaveAttribute('data-cell-class', expect.stringContaining('ofp-cell-save-error'));

      // Clicking blank space outside the grid keeps the invalid draft and error visible,
      // and moving focus away still allows Escape to cancel the active row edit.
      fireEvent.pointerDown(document.body);
      (document.activeElement as HTMLElement | null)?.blur?.();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(screen.getByRole('alert')).toBeInTheDocument();

      fireEvent.keyDown(document.body, { key: 'Escape' });

      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByTestId('grid-edit-discard-changes')).not.toBeInTheDocument();
      expect(areaCell).not.toHaveAttribute('data-cell-class', expect.stringContaining('ofp-cell-save-error'));
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });

    it('cancels a rejected edit via the Discard changes button without firing a pointerdown blur save', async () => {
      const props = baseProps(() => null);
      const updateSpy = vi.spyOn(props.api, 'update').mockRejectedValueOnce({
        isAxiosError: true,
        response: {
          status: 400,
          data: { area_sqm: ['Die Fläche dieses Beets wird im überlappenden Zeitraum überschritten.'] },
        },
      });
      render(
        <EditableDataGrid {...props} showDeleteAction={false} />,
      );

      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));

      const discardButton = await screen.findByTestId('grid-edit-discard-changes');
      // Pointer down on the discard button must NOT trigger a click-away save before click runs.
      fireEvent.pointerDown(discardButton);
      fireEvent.click(discardButton);

      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });

    it('clears the field error highlight and saves when the user corrects a rejected edit', async () => {
      const props = baseProps(() => null);
      const updateSpy = vi.spyOn(props.api, 'update')
        .mockRejectedValueOnce({
          isAxiosError: true,
          response: {
            status: 400,
            data: { area_sqm: ['Die Fläche dieses Beets wird im überlappenden Zeitraum überschritten.'] },
          },
        })
        .mockResolvedValueOnce({
          data: createGridRow({ id: 1, name: 'Beet A', area_sqm: 5 }),
        });
      render(
        <EditableDataGrid {...props} showDeleteAction={false} />,
      );

      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-area_sqm' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.',
      );
      const areaCell = screen.getByRole('button', { name: 'Zelle 1-area_sqm' }).closest('[role="gridcell"]');
      expect(areaCell).toHaveAttribute('data-cell-class', expect.stringContaining('ofp-cell-save-error'));

      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'area_sqm', value: 5 });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Blur speichern 1' }));

      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(areaCell).not.toHaveAttribute('data-cell-class', expect.stringContaining('ofp-cell-save-error'));
      expect(updateSpy).toHaveBeenCalledTimes(2);
    });

    it('cancels an unchanged existing row on first Escape from an auto-opened select popup, but keeps edited or errored rows open', async () => {
      const SelectEscapeTrigger = ({ rowId }: { rowId: number }) => {
        const selectContext = useContext(SelectEditCellContext);
        return (
          <button
            type="button"
            onClick={() => selectContext?.onMenuClose?.(rowId, 'name', { key: 'Escape' })}
          >
            {`Select ESC ${rowId}`}
          </button>
        );
      };

      const props = baseProps(() => null);
      const selectColumns: GridColDef[] = [
        { field: 'name', headerName: 'Name', editable: true },
        { field: 'area_sqm', headerName: 'Fläche', editable: true },
        {
          field: 'derived_date',
          headerName: 'Aussaat',
          type: 'date',
          editable: true,
          valueGetter: () => new Date(2026, 2, 11),
        },
        {
          field: 'probe',
          headerName: 'Probe',
          editable: false,
          renderCell: (params) => <SelectEscapeTrigger rowId={Number(params.id)} />,
        },
      ];
      render(<EditableDataGrid {...props} columns={selectColumns} showDeleteAction={false} />);

      // 1. Unchanged existing row (even with a derived valueGetter date column populated in edit state):
      //    first Escape from auto-opened select exits edit mode immediately.
      fireEvent.doubleClick(await screen.findByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      const initialGridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        initialGridApi.setEditCellValue({ id: 1, field: 'derived_date', value: new Date(2026, 2, 11) });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Select ESC 1' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));

      // 2. Modified existing row: first Escape from select popup closes only the popup and keeps edit mode.
      fireEvent.doubleClick(screen.getByRole('button', { name: 'Zelle 1-name' }));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'name', value: 'Geändert' });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Select ESC 1' }));
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');

      // Second Escape (now with no popup open) cancels the row edit.
      fireEvent.keyDown(document.body, { key: 'Escape' });
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
    });
  });

  describe('rejected row edit Tab navigation (#2844)', () => {
    const tabKey = { key: 'Tab', code: 'Tab' };

    it('keeps the error alert visible across mid-row Tab, focuses the first error action at both row edges without re-sending, retries on Enter, and saves once fixed', async () => {
      const actionClicked = vi.fn();
      const props = basePropsWithRows([
        createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 }),
        createGridRow({ id: 2, name: 'Beet B', area_sqm: 8 }),
      ]);
      const updateSpy = vi.spyOn(props.api, 'update')
        .mockRejectedValueOnce({
          isAxiosError: true,
          response: {
            status: 400,
            data: { area_sqm: ['Die Fläche dieses Beets wird im überlappenden Zeitraum überschritten.'] },
          },
        })
        .mockRejectedValueOnce({
          isAxiosError: true,
          response: {
            status: 400,
            data: { area_sqm: ['Die Fläche dieses Beets wird im überlappenden Zeitraum überschritten.'] },
          },
        })
        .mockResolvedValueOnce({
          data: createGridRow({ id: 1, name: 'Beet A', area_sqm: 5 }),
        });

      render(
        <EditableDataGrid
          {...props}
          validateRow={() => null}
          showDeleteAction={false}
          getSaveErrorAction={() => (
            <button type="button" data-testid="custom-error-action" onClick={actionClicked}>
              Fehler beheben
            </button>
          )}
        />,
        { wrapper: hints?.Wrapper },
      );

      // Start editing row 1 (which has row 2 below it in edit order) and trigger a rejected Enter save.
      const nameCell = await screen.findByRole('button', { name: 'Zelle 1-name' });
      fireEvent.doubleClick(nameCell);
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      const gridApi = vi.mocked(useGridApiRef).mock.results.at(-1)?.value.current;
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'area_sqm', value: 999 });
      });
      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));

      const customAction = await screen.findByTestId('custom-error-action');
      expect(screen.getByTestId('grid-edit-discard-changes')).toBeInTheDocument();
      expect(updateSpy).toHaveBeenCalledTimes(1);

      // Tab mid-row (name -> area_sqm) must keep the error alert visible without re-sending.
      fireEvent.keyDown(nameCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-area_sqm'));
      expect(screen.getByTestId('custom-error-action')).toBeInTheDocument();
      expect(updateSpy).toHaveBeenCalledTimes(1);

      // Tab past the last cell of row 1 moves focus directly to the first error action button
      // (NOT to row 2 and WITHOUT re-sending the rejected update).
      const areaCell = screen.getByRole('button', { name: 'Zelle 1-area_sqm' });
      fireEvent.keyDown(areaCell, { ...tabKey, shiftKey: false });
      expect(customAction).toHaveFocus();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(screen.getByTestId('mode-2')).toHaveTextContent('view');
      expect(updateSpy).toHaveBeenCalledTimes(1);

      // Shift+Tab on the first cell of row 1 also moves focus to the first error action without re-sending.
      act(() => nameCell.focus());
      fireEvent.keyDown(nameCell, { ...tabKey, shiftKey: true });
      expect(customAction).toHaveFocus();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
      expect(updateSpy).toHaveBeenCalledTimes(1);

      // Explicit Enter still retries the save request even while unchanged.
      fireEvent.click(screen.getByRole('button', { name: 'Eingabe per Return 1' }));
      await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');

      // Correcting the rejected field and Tabbing past the last cell saves normally and moves on to row 2.
      act(() => {
        gridApi.setEditCellValue({ id: 1, field: 'area_sqm', value: 5 });
      });
      fireEvent.keyDown(areaCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('view'));
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('2-name'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('focuses Discard changes when no error-specific action is shown and leaves first Tab rejection in the cell', async () => {
      const props = basePropsWithRows([createGridRow({ id: 1, name: 'Beet A', area_sqm: 12 })]);
      const updateSpy = vi.spyOn(props.api, 'update').mockRejectedValue({
        isAxiosError: true,
        response: { status: 400, data: { detail: 'Datum liegt nach der Saison.' } },
      });

      render(
        <EditableDataGrid {...props} validateRow={() => null} showDeleteAction={false} />,
        { wrapper: hints?.Wrapper },
      );

      const areaCell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
      fireEvent.doubleClick(areaCell);
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      act(() => areaCell.focus());

      // First Tab at the row edge triggers the save and leaves focus in the cell when rejected.
      fireEvent.keyDown(areaCell, { ...tabKey, shiftKey: false });
      const discardButton = await screen.findByTestId('grid-edit-discard-changes');
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(areaCell).toHaveFocus();

      // Next Tab at the row edge moves focus to Discard changes without sending another save request.
      fireEvent.keyDown(areaCell, { ...tabKey, shiftKey: false });
      expect(discardButton).toHaveFocus();
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
    });

    it('marks affected cells and focuses the first invalid cell without a global alert when onBeforeSaveRow returns fieldErrors (#3105)', async () => {
      const props = basePropsWithRows([createGridRow({ id: 1, name: '', area_sqm: 12 })]);
      const updateSpy = vi.spyOn(props.api, 'update');

      render(
        <EditableDataGrid
          {...props}
          validateRow={() => null}
          showDeleteAction={false}
          onBeforeSaveRow={() => rejectSaveWithFieldErrors({
            area_sqm: 'Anzahl fehlt',
            name: 'Name fehlt',
          })}
        />,
        { wrapper: hints?.Wrapper },
      );

      const areaCell = await screen.findByRole('button', { name: 'Zelle 1-area_sqm' });
      fireEvent.doubleClick(areaCell);
      await waitFor(() => expect(screen.getByTestId('mode-1')).toHaveTextContent('edit'));
      act(() => areaCell.focus());

      fireEvent.keyDown(areaCell, { ...tabKey, shiftKey: false });
      await waitFor(() => expect(screen.getByTestId('focused-cell')).toHaveTextContent('1-name'));
      expect(updateSpy).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByTestId('mode-1')).toHaveTextContent('edit');
    });
  });

  it('opens editable NotesDrawer and saves via notes.onSave for read-only rows opted in by notes.canEditRow (#2057)', async () => {
    const user = userEvent.setup();
    const perennial = createGridRow({ id: 7, name: 'Spargel', notes: '' }) as TestGridRow & { carried_over: boolean; can_edit_documentation: boolean };
    perennial.carried_over = true;
    perennial.can_edit_documentation = true;
    const annual = createGridRow({ id: 8, name: 'Lauch', notes: '' }) as TestGridRow & { carried_over: boolean; can_edit_documentation: boolean };
    annual.carried_over = true;
    annual.can_edit_documentation = false;
    const props = basePropsWithRows([perennial, annual]);
    const updateSpy = vi.spyOn(props.api, 'update');
    const onNotesSave = vi.fn().mockImplementation(async ({ row: r, value }: { row: TestGridRow; value: string }) => ({
      ...r,
      notes: value,
    }));

    render(
      <EditableDataGrid
        {...props}
        columns={[
          ...props.columns,
          { field: 'notes', headerName: 'Notes', width: 120 },
        ]}
        isReadOnlyRow={(item) => Boolean((item as typeof perennial).carried_over)}
        notes={{
          fields: [{ field: 'notes', labelKey: 'common:fields.notes', attachmentNoteIdField: 'id' }],
          canEditRow: (item) => Boolean((item as typeof perennial).can_edit_documentation),
          onSave: onNotesSave,
        }}
      />,
    );

    const openButtons = await screen.findAllByRole('button', { name: mockT('notes.editEmpty') });
    await user.click(openButtons[0]);
    expect(await screen.findByRole('button', { name: mockT('actions.save') })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: mockT('actions.save') }));
    await waitFor(() => {
      expect(onNotesSave).toHaveBeenCalledWith(expect.objectContaining({
        row: expect.objectContaining({ id: 7 }),
        field: 'notes',
      }));
    });
    expect(updateSpy).not.toHaveBeenCalled();

    // Annual carried-over row without canEditRow stays read-only inside NotesDrawer.
    const refreshedButtons = await screen.findAllByRole('button', { name: mockT('notes.editEmpty') });
    await user.click(refreshedButtons[refreshedButtons.length - 1]);
    expect(screen.queryByRole('button', { name: mockT('actions.save') })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: mockT('actions.close') })).toBeInTheDocument();
    expect(updateSpy).not.toHaveBeenCalled();
  });
});
