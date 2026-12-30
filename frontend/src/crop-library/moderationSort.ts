/**
 * Column sorting of the moderation page's tables (#3223).
 *
 * Rows arrive in their view's default order; sorting is stable, so rows with the
 * same value keep that order in both directions.
 */
import { useState } from 'react';
import { readStoredViewState, writeStoredViewState } from '../utils/viewStateStorage';

export type SortDirection = 'asc' | 'desc';

export interface TableSort<Column extends string> {
  column: Column;
  direction: SortDirection;
}

/** The value a row is sorted by; a row without one comes last in both directions. */
export type SortValue = string | number | null | undefined;

const STORAGE_PREFIX = 'moderationSort.';

export function sortRows<Row>(
  rows: readonly Row[],
  valueOf: (row: Row) => SortValue,
  direction: SortDirection,
  locale: string,
): Row[] {
  // `numeric`, so that "Anonymous #2" comes before "Anonymous #12".
  const collator = new Intl.Collator(locale, { numeric: true });
  const sign = direction === 'asc' ? 1 : -1;
  return rows
    .map((row) => ({ row, value: valueOf(row) }))
    .sort((a, b) => {
      const aMissing = a.value === null || a.value === undefined || a.value === '';
      const bMissing = b.value === null || b.value === undefined || b.value === '';
      if (aMissing || bMissing) return Number(aMissing) - Number(bMissing);
      return sign * (typeof a.value === 'number' && typeof b.value === 'number'
        ? a.value - b.value
        : collator.compare(String(a.value), String(b.value)));
    })
    .map(({ row }) => row);
}

/** A date as a sortable number, or `null` without one. */
export function dateSortValue(value: string | null | undefined): number | null {
  const time = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(time) ? null : time;
}

export const isSameSort = <Column extends string>(a: TableSort<Column>, b: TableSort<Column>): boolean => (
  a.column === b.column && a.direction === b.direction
);

/** The first click on a column sorts ascending, the next one reverses. */
export function toggleSort<Column extends string>(
  sort: TableSort<Column>,
  column: Column,
): TableSort<Column> {
  return { column, direction: sort.column === column && sort.direction === 'asc' ? 'desc' : 'asc' };
}

export function validateTableSort<Column extends string>(
  columns: readonly Column[],
  value: unknown,
): TableSort<Column> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { column, direction } = value as { column?: unknown; direction?: unknown };
  if (!columns.includes(column as Column) || (direction !== 'asc' && direction !== 'desc')) return undefined;
  return { column: column as Column, direction };
}

/** A table's sort order, remembered per browser: the library belongs to no project. */
export function useStoredTableSort<Column extends string>(
  table: string,
  columns: readonly Column[],
  defaultSort: TableSort<Column>,
): [TableSort<Column>, (sort: TableSort<Column>) => void] {
  const key = `${STORAGE_PREFIX}${table}`;
  const read = (): TableSort<Column> => (
    readStoredViewState(key, (value) => validateTableSort(columns, value)) ?? defaultSort
  );
  const [state, setState] = useState(() => ({ key, sort: read() }));
  if (state.key !== key) setState({ key, sort: read() });
  const setSort = (sort: TableSort<Column>): void => {
    setState({ key, sort });
    writeStoredViewState(key, sort);
  };
  return [state.key === key ? state.sort : read(), setSort];
}
