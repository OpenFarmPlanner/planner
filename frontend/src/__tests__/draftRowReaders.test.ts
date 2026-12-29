import { describe, it, expect } from 'vitest';
import type { GridApi, GridColDef } from '@mui/x-data-grid';
import {
  areEditableRowFieldsUnchanged,
  areRowDraftValuesEqual,
  mergeVisibleDateEditInputValues,
  readDraftRow,
} from '../components/data-grid/draftRowReaders';

interface TestRow {
  id: number;
  name: string;
  sownAt?: unknown;
  [key: string]: unknown;
}

const columns: GridColDef[] = [
  { field: 'name' },
  { field: 'sownAt', type: 'date' },
];

describe('readDraftRow', () => {
  it('layers in-flight edit values over the base row', () => {
    const api = {
      getRowWithUpdatedValues: (_id: number, field: string) =>
        field === 'name' ? { name: 'edited' } : null,
    } as unknown as GridApi;

    const baseRow: TestRow = { id: 1, name: 'original', sownAt: 'keep' };
    const draft = readDraftRow(api, columns, baseRow, 1);

    expect(draft).toEqual({ id: 1, name: 'edited', sownAt: 'keep' });
    expect(baseRow.name).toBe('original');
  });

  it('ignores updated values that do not own the column field', () => {
    const api = {
      getRowWithUpdatedValues: () => ({ unrelated: 'x' }),
    } as unknown as GridApi;

    const draft = readDraftRow(api, columns, { id: 2, name: 'original' } as TestRow, 2);

    expect(draft).toEqual({ id: 2, name: 'original' });
  });
});

describe('mergeVisibleDateEditInputValues', () => {
  it('returns the draft unchanged when no root element is available', () => {
    const draftRow: TestRow = { id: 1, name: 'x' };
    expect(mergeVisibleDateEditInputValues(null, columns, 1, draftRow)).toBe(draftRow);
  });

  it('merges parsed German date input text for editing date cells', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div role="row" data-id="1">
        <div data-field="sownAt" class="MuiDataGrid-cell--editing">
          <input value="15.03.2026" />
        </div>
      </div>
    `;

    const draft = mergeVisibleDateEditInputValues(
      root,
      columns,
      1,
      { id: 1, name: 'x' } as TestRow,
    );

    expect(draft.sownAt).toBeInstanceOf(Date);
    expect((draft.sownAt as Date).getFullYear()).toBe(2026);
  });

  it('does not read a dedicated editor inside an editing date cell into the column', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div role="row" data-id="1">
        <div data-field="sownAt" class="MuiDataGrid-cell--editing">
          <div data-grid-dedicated-editor><input value="15.03.2026" /></div>
        </div>
      </div>
    `;

    const draft = mergeVisibleDateEditInputValues(root, columns, 1, { id: 1, name: 'x', sownAt: 'planned' } as TestRow);

    expect(draft.sownAt).toBe('planned');
  });

  it('leaves non-date columns and non-editing cells untouched', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div role="row" data-id="1">
        <div data-field="sownAt"><input value="15.03.2026" /></div>
      </div>
    `;

    const draftRow: TestRow = { id: 1, name: 'x', sownAt: 'unchanged' };
    const draft = mergeVisibleDateEditInputValues(root, columns, 1, draftRow);

    expect(draft.sownAt).toBe('unchanged');
  });

  it('parses localized separators according to the UI language, EN slashes as day/month/year', () => {
    const nlRoot = document.createElement('div');
    nlRoot.innerHTML = `
      <div role="row" data-id="1">
        <div data-field="sownAt" class="MuiDataGrid-cell--editing">
          <input value="31-1-2026" />
        </div>
      </div>
    `;
    expect(mergeVisibleDateEditInputValues(nlRoot, columns, 1, { id: 1, name: 'x' }, 'nl').sownAt)
      .toEqual(new Date(2026, 0, 31));

    const frRoot = document.createElement('div');
    frRoot.innerHTML = `
      <div role="row" data-id="1">
        <div data-field="sownAt" class="MuiDataGrid-cell--editing">
          <input value="31/1/2026" />
        </div>
      </div>
    `;
    expect(mergeVisibleDateEditInputValues(frRoot, columns, 1, { id: 1, name: 'x' }, 'fr').sownAt)
      .toEqual(new Date(2026, 0, 31));

    const enRoot = document.createElement('div');
    enRoot.innerHTML = `
      <div role="row" data-id="1">
        <div data-field="sownAt" class="MuiDataGrid-cell--editing">
          <input value="1/2/2006" />
        </div>
      </div>
    `;
    expect(mergeVisibleDateEditInputValues(enRoot, columns, 1, { id: 1, name: 'x' }, 'en').sownAt)
      .toEqual(new Date(2006, 1, 1));
  });
});

describe('areRowDraftValuesEqual', () => {
  const extendedColumns: GridColDef[] = [
    { field: 'name', editable: true },
    { field: 'sownAt', type: 'date', editable: true },
    { field: 'bed', editable: false },
    { field: 'derived', editable: false },
  ];

  it('treats matching editable values (including Date vs ISO string) as equal', () => {
    const first = { id: 1, name: 'Beet A', sownAt: new Date(2022, 11, 19), bed: 3, derived: 'a' };
    const second = { id: 1, name: 'Beet A', sownAt: '2022-12-19', bed: 3, derived: 'b' };

    expect(areRowDraftValuesEqual(extendedColumns, first, second, undefined, ['bed'])).toBe(true);
  });

  it('detects changes in editable columns or extra dialog-edited fields', () => {
    const base = { id: 1, name: 'Beet A', sownAt: '2022-12-19', bed: 3 };

    expect(
      areRowDraftValuesEqual(extendedColumns, { ...base, sownAt: '2026-05-10' }, base, undefined, ['bed']),
    ).toBe(false);
    expect(
      areRowDraftValuesEqual(extendedColumns, { ...base, bed: 4 }, base, undefined, ['bed']),
    ).toBe(false);
  });
});

describe('columns whose editor writes companion fields', () => {
  const typeColumn: GridColDef[] = [{
    field: 'type', editable: true, valueGetter: (_value, row: TestRow) => `${String(row.type)}:${String(row.method)}`,
  }];
  const companions = { type: ['method'] };
  const saved: TestRow = { id: 1, name: 'plan', type: 'direct', method: null };

  it('keeps a companion change that leaves the column field as it was', () => {
    const api = {
      getRowWithUpdatedValues: () => ({ ...saved, type: 'direct', method: 51 }),
    } as unknown as GridApi;
    expect(readDraftRow(api, typeColumn, saved, 1, companions)).toMatchObject({ type: 'direct', method: 51 });
    expect(readDraftRow(api, typeColumn, saved, 1)).toMatchObject({ method: null });
  });

  it('compares the stored fields, so only a real change counts', () => {
    const changed = { ...saved, method: 51 };
    expect(areEditableRowFieldsUnchanged(typeColumn, { ...saved }, saved, undefined, companions)).toBe(true);
    expect(areEditableRowFieldsUnchanged(typeColumn, changed, saved, undefined, companions)).toBe(false);
    expect(areRowDraftValuesEqual(typeColumn, { ...saved }, saved, undefined, [], companions)).toBe(true);
    expect(areRowDraftValuesEqual(typeColumn, changed, saved, undefined, [], companions)).toBe(false);
  });
});
