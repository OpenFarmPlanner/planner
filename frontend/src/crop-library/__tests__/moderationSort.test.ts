import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { dateSortValue, sortRows, toggleSort, useStoredTableSort, validateTableSort } from '../moderationSort';

interface Row { id: number; name: string | null; date?: string | null }

const ids = (rows: Row[]): number[] => rows.map((row) => row.id);
const rows: Row[] = [
  { id: 1, name: 'Tomate' },
  { id: 2, name: 'Apfel' },
  { id: 3, name: null },
  { id: 4, name: 'Tomate' },
  { id: 5, name: '' },
];

describe('sortRows', () => {
  it('keeps the given order for equal values in both directions, with missing values last', () => {
    expect(ids(sortRows(rows, (row) => row.name, 'asc', 'de-DE'))).toEqual([2, 1, 4, 3, 5]);
    expect(ids(sortRows(rows, (row) => row.name, 'desc', 'de-DE'))).toEqual([1, 4, 2, 3, 5]);
  });

  it('compares text with the given locale and numbers by value', () => {
    const names = ['Ärger', 'Zebra', 'Apfel'];
    expect(sortRows(names, (name) => name, 'asc', 'de-DE')).toEqual(['Apfel', 'Ärger', 'Zebra']);
    expect(sortRows(names, (name) => name, 'asc', 'sv-SE')).toEqual(['Apfel', 'Zebra', 'Ärger']);
    expect(sortRows(['Anonym #12', 'Anonym #2'], (name) => name, 'asc', 'de-DE'))
      .toEqual(['Anonym #2', 'Anonym #12']);
  });

  it('sorts dates by their value', () => {
    const dated: Row[] = [
      { id: 1, name: null, date: '2026-12-02T10:00:00Z' },
      { id: 2, name: null, date: null },
      { id: 3, name: null, date: '2025-01-31T10:00:00Z' },
    ];
    expect(ids(sortRows(dated, (row) => dateSortValue(row.date), 'asc', 'de-DE'))).toEqual([3, 1, 2]);
    expect(ids(sortRows(dated, (row) => dateSortValue(row.date), 'desc', 'de-DE'))).toEqual([1, 3, 2]);
  });
});

describe('the stored sort order', () => {
  const columns = ['name', 'date'] as const;
  const fallback = { column: 'name', direction: 'asc' } as const;

  beforeEach(() => window.localStorage.clear());

  it('starts ascending on a column and reverses on the next click', () => {
    const first = toggleSort<'name' | 'date'>(fallback, 'date');
    expect(first).toEqual({ column: 'date', direction: 'asc' });
    expect(toggleSort(first, 'date')).toEqual({ column: 'date', direction: 'desc' });
  });

  it('rejects anything but a known column and direction', () => {
    expect(validateTableSort(columns, { column: 'date', direction: 'desc' })).toEqual({ column: 'date', direction: 'desc' });
    for (const value of [null, 'date', { column: 'kind', direction: 'asc' }, { column: 'date', direction: 'up' }]) {
      expect(validateTableSort(columns, value)).toBeUndefined();
    }
  });

  it('is stored per table and falls back to the default for an invalid value', () => {
    const first = renderHook(({ table }) => useStoredTableSort(table, columns, fallback), {
      initialProps: { table: 'one' },
    });
    act(() => first.result.current[1]({ column: 'date', direction: 'desc' }));
    expect(window.localStorage.getItem('moderationSort.one')).toBe('{"column":"date","direction":"desc"}');

    first.rerender({ table: 'two' });
    expect(first.result.current[0]).toEqual(fallback);
    first.rerender({ table: 'one' });
    expect(first.result.current[0]).toEqual({ column: 'date', direction: 'desc' });

    window.localStorage.setItem('moderationSort.three', '{"column":"gone","direction":"asc"}');
    first.rerender({ table: 'three' });
    expect(first.result.current[0]).toEqual(fallback);
  });
});
