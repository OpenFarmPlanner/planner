import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GridFilterModel } from '@mui/x-data-grid';
import { usePersistentSortModel } from '../hooks/usePersistentSortModel';

const allowedFields = ['planting_date', 'crop', 'bed'];

describe('usePersistentSortModel', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/planting-plans');
  });

  it('persists sort in localStorage per project and filter in sessionStorage', () => {
    const { result } = renderHook(() =>
      usePersistentSortModel({
        tableKey: 'plantingPlans',
        projectId: 5,
        allowedFields,
        defaultSortModel: [{ field: 'planting_date', sort: 'asc' }],
      }),
    );

    const nextFilterModel: GridFilterModel = {
      items: [{ id: 1, field: 'crop', operator: 'contains', value: 'Tomate' }],
    };

    act(() => {
      result.current.setSortModel([{ field: 'bed', sort: 'desc' }]);
      result.current.setFilterModel(nextFilterModel);
    });

    expect(JSON.parse(window.localStorage.getItem('tableSort.plantingPlans.5') ?? '[]')).toEqual([
      { field: 'bed', sort: 'desc' },
    ]);
    expect(window.sessionStorage.getItem('tableSort.plantingPlans.5')).toBeNull();
    expect(JSON.parse(window.sessionStorage.getItem('tableFilter.plantingPlans') ?? '{}')).toEqual(
      nextFilterModel,
    );
    expect(window.localStorage.getItem('tableFilter.plantingPlans')).toBeNull();
    expect(new URLSearchParams(window.location.search).get('sort_plantingPlans')).toBe('bed');
    expect(new URLSearchParams(window.location.search).get('dir_plantingPlans')).toBe('desc');
    expect(
      JSON.parse(new URLSearchParams(window.location.search).get('filter_plantingPlans') ?? '{}'),
    ).toEqual(nextFilterModel);
  });

  it('prefers sort from the url over local storage', () => {
    window.localStorage.setItem(
      'tableSort.plantingPlans.5',
      JSON.stringify([{ field: 'bed', sort: 'desc' }]),
    );
    window.history.replaceState(null, '', '/planting-plans?sort_plantingPlans=crop&dir_plantingPlans=asc');

    const { result } = renderHook(() =>
      usePersistentSortModel({
        tableKey: 'plantingPlans',
        projectId: 5,
        allowedFields,
      }),
    );

    expect(result.current.sortModel).toEqual([{ field: 'crop', sort: 'asc' }]);
  });

  it('keeps separate sorts per project and reloads on project switch', () => {
    window.localStorage.setItem('tableSort.plantingPlans.1', JSON.stringify([{ field: 'bed', sort: 'desc' }]));
    window.localStorage.setItem('tableSort.plantingPlans.2', JSON.stringify([{ field: 'crop', sort: 'asc' }]));

    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: number }) => usePersistentSortModel({
        tableKey: 'plantingPlans',
        projectId,
        allowedFields,
        defaultSortModel: [{ field: 'planting_date', sort: 'asc' }],
      }),
      { initialProps: { projectId: 1 } },
    );

    expect(result.current.sortModel).toEqual([{ field: 'bed', sort: 'desc' }]);

    rerender({ projectId: 2 });
    expect(result.current.sortModel).toEqual([{ field: 'crop', sort: 'asc' }]);

    rerender({ projectId: 3 });
    expect(result.current.sortModel).toEqual([{ field: 'planting_date', sort: 'asc' }]);
    expect(window.localStorage.getItem('tableSort.plantingPlans.3')).toBeNull();
  });

  it('falls back to default sort when stored column is invalid or removed', () => {
    window.localStorage.setItem('tableSort.plantingPlans.5', JSON.stringify([{ field: 'removed_col', sort: 'asc' }]));

    const { result } = renderHook(() =>
      usePersistentSortModel({
        tableKey: 'plantingPlans',
        projectId: 5,
        allowedFields,
        defaultSortModel: [{ field: 'planting_date', sort: 'asc' }],
      }),
    );

    expect(result.current.sortModel).toEqual([{ field: 'planting_date', sort: 'asc' }]);
  });

  it('hydrates filter state from the url before session storage', () => {
    const storedFilterModel: GridFilterModel = {
      items: [{ id: 1, field: 'bed', operator: 'contains', value: 'Nord' }],
    };
    const urlFilterModel: GridFilterModel = {
      items: [{ id: 2, field: 'crop', operator: 'contains', value: 'Salat' }],
    };
    window.sessionStorage.setItem('tableFilter.plantingPlans', JSON.stringify(storedFilterModel));
    window.history.replaceState(
      null,
      '',
      `/planting-plans?filter_plantingPlans=${encodeURIComponent(JSON.stringify(urlFilterModel))}`,
    );

    const { result } = renderHook(() =>
      usePersistentSortModel({
        tableKey: 'plantingPlans',
        allowedFields,
      }),
    );

    expect(result.current.filterModel).toEqual(urlFilterModel);
  });

  it('clears persisted filter state when filters are removed', () => {
    window.history.replaceState(
      null,
      '',
      `/planting-plans?filter_plantingPlans=${encodeURIComponent(
        JSON.stringify({ items: [{ id: 1, field: 'crop', operator: 'contains', value: 'Tomate' }] }),
      )}`,
    );
    const { result } = renderHook(() =>
      usePersistentSortModel({
        tableKey: 'plantingPlans',
        allowedFields,
      }),
    );

    act(() => {
      result.current.setFilterModel({ items: [] });
    });

    expect(result.current.filterModel).toEqual({ items: [] });
    expect(JSON.parse(window.sessionStorage.getItem('tableFilter.plantingPlans') ?? '{}')).toEqual({
      items: [],
    });
    expect(new URLSearchParams(window.location.search).has('filter_plantingPlans')).toBe(false);
  });
});
