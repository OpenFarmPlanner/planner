import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CROP_FILTERS_STORAGE_KEY,
  LEGACY_CROP_FILTERS_STORAGE_KEY,
} from '../crops/cropDetailFormatters';
import type { PersistedCropFilters } from '../crops/cropDetailFormatters';
import { EMPTY_CROP_FILTERS, usePersistedCropFilters } from '../crops/usePersistedCropFilters';

const setup = (query = '') => {
  const setSearchParams = vi.fn();
  const { result, rerender } = renderHook(
    ({ search }: { search: string }) => usePersistedCropFilters(
      new URLSearchParams(search),
      setSearchParams as never,
    ),
    { initialProps: { search: query } },
  );
  return { result, rerender, setSearchParams };
};

const stored = (): PersistedCropFilters | null => {
  const raw = window.sessionStorage.getItem(CROP_FILTERS_STORAGE_KEY);
  return raw === null ? null : JSON.parse(raw);
};

const FULL_FILTERS: PersistedCropFilters = {
  searchQuery: 'möhre',
  selectedFamilyFilter: 'Apiaceae',
  selectedTagFilter: ['Kräuter', 'Blumen'],
  selectedPlantHealthFilter: [],
  selectedCultivationFilter: 'direct_sowing',
  selectedNutrientFilter: 'low',
  selectedSeedTypeFilter: 'f1_hybrid',
  selectedSupplierFilter: '4',
  selectedOriginFilter: 'file_import',
  growthDaysMin: '10',
  growthDaysMax: '90',
  yieldMin: '1',
  yieldMax: '5',
  sowingMonth: '4',
  sowingEnvironment: 'polytunnel',
};

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('usePersistedCropFilters — reading what was stored', () => {
  it('starts with everything cleared when nothing is stored', () => {
    expect(setup().result.current.filters).toEqual(EMPTY_CROP_FILTERS);
  });

  it('restores a full set of stored filters', () => {
    // They live in sessionStorage so they survive navigating into a crop and
    // back out again.
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify(FULL_FILTERS));
    expect(setup().result.current.filters).toEqual(FULL_FILTERS);
  });

  it.each([undefined, 'windowsill', 42])('leaves the sowing environment open for a stored %s', (value) => {
    // Sessions from before the environment filter, or a value it no longer offers.
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({
      ...FULL_FILTERS, sowingEnvironment: value,
    }));
    expect(setup().result.current.filters.sowingEnvironment).toBe('');
  });

  it('leaves the origin filter open for older sessions and unknown values', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({
      ...FULL_FILTERS, selectedOriginFilter: 'imported',
    }));
    expect(setup().result.current.filters.selectedOriginFilter).toBe('');
  });

  it.each([CROP_FILTERS_STORAGE_KEY, LEGACY_CROP_FILTERS_STORAGE_KEY])(
    'keeps a legacy single tag stored under %s', (key) => {
      window.sessionStorage.setItem(key, JSON.stringify({ selectedTagFilter: 'Kräuter' }));
      expect(setup().result.current.filters.selectedTagFilter).toEqual(['Kräuter']);
      expect(stored()?.selectedTagFilter).toEqual(['Kräuter']);
    },
  );

  it.each([undefined, null, 42, {}, ''])('clears a missing or invalid tag value %s', (value) => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({ selectedTagFilter: value }));
    expect(setup().result.current.filters.selectedTagFilter).toEqual([]);
  });

  it('normalizes stored tags and removes duplicates and malformed entries', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({
      selectedTagFilter: [' Kräuter ', 'kräuter', 42, null, 'Blumen', '', 'A, B'],
    }));
    expect(setup().result.current.filters.selectedTagFilter).toEqual(['Kräuter', 'Blumen', 'A, B']);
  });

  it('adopts filters left under the pre-rename key', () => {
    // A returning user still has the Culture-era key; ignoring it would
    // silently reset filters they had set.
    window.sessionStorage.setItem(LEGACY_CROP_FILTERS_STORAGE_KEY, JSON.stringify(FULL_FILTERS));

    const { result } = setup();

    expect(result.current.filters).toEqual(FULL_FILTERS);
    expect(window.sessionStorage.getItem(LEGACY_CROP_FILTERS_STORAGE_KEY)).toBeNull();
  });

  it('drops a family filter stored as free text before the plant-family list', () => {
    // Such a value is no botanical key and would otherwise hide every crop.
    window.sessionStorage.setItem(
      CROP_FILTERS_STORAGE_KEY,
      JSON.stringify({ ...FULL_FILTERS, selectedFamilyFilter: 'Doldenblütler' }),
    );

    expect(setup().result.current.filters).toEqual({ ...FULL_FILTERS, selectedFamilyFilter: '' });
  });

  it('prefers the current key when both are present', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({ searchQuery: 'neu' }));
    window.sessionStorage.setItem(LEGACY_CROP_FILTERS_STORAGE_KEY, JSON.stringify({ searchQuery: 'alt' }));

    expect(setup().result.current.filters.searchQuery).toBe('neu');
  });

  it.each([
    ['searchQuery', ''],
    ['selectedFamilyFilter', ''],
    ['selectedCultivationFilter', ''],
    ['selectedNutrientFilter', ''],
    ['growthDaysMin', ''],
    ['growthDaysMax', ''],
    ['yieldMin', ''],
    ['yieldMax', ''],
    ['selectedSupplierFilter', ''],
  ])('defaults a missing %s to an empty string, never undefined', (key, fallback) => {
    // An undefined here would reach a controlled input and flip it to
    // uncontrolled, which React warns about and which loses the value.
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({}));

    expect(setup().result.current.filters[key as keyof PersistedCropFilters]).toBe(fallback);
  });

  it('ignores a month selection stored by the removed sowing-period filter', () => {
    // The filter read crop fields the API never had, so a stored selection
    // hid every crop; it must not filter the list after the update.
    window.sessionStorage.setItem(
      CROP_FILTERS_STORAGE_KEY, JSON.stringify({ selectedSowingMonths: [3, 4] }),
    );
    expect(setup().result.current.filters).not.toHaveProperty('selectedSowingMonths');
  });

  it('recovers from corrupt JSON rather than failing to render the page', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, '{ not json');

    expect(setup().result.current.filters).toEqual(EMPTY_CROP_FILTERS);
  });

  it('clears both spellings when the stored value is corrupt', () => {
    // Note: the `removeWithLegacyKey` call in the catch cannot change this
    // outcome. The read-through has already dropped the legacy key on its way
    // past, and the persist effect overwrites the current one with the fresh
    // filters a moment later. Removing it leaves this file green; it states the
    // intent rather than doing the work.
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, '{ not json');
    window.sessionStorage.setItem(LEGACY_CROP_FILTERS_STORAGE_KEY, JSON.stringify(FULL_FILTERS));

    setup();

    expect(window.sessionStorage.getItem(LEGACY_CROP_FILTERS_STORAGE_KEY)).toBeNull();
    expect(stored()).toEqual(EMPTY_CROP_FILTERS);
  });

  it('still honours the query supplier when the stored value is corrupt', () => {
    // The corrupt-payload path builds its own fallback object, so it has to
    // carry the parameter too — otherwise arriving from a supplier's page with
    // a damaged session shows an unfiltered list.
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, '{ not json');

    const { result } = setup('?supplierId=7');

    expect(result.current.filters).toEqual({
      ...EMPTY_CROP_FILTERS, selectedSupplierFilter: '7',
    });
  });
});

describe('usePersistedCropFilters — the supplierId query parameter', () => {
  it('preselects the supplier filter on the first render', () => {
    // Arriving from a supplier's page should filter the list straight away,
    // before any effect runs.
    expect(setup('?supplierId=7').result.current.filters.selectedSupplierFilter).toBe('7');
  });

  it('beats a supplier stored from an earlier session', () => {
    window.sessionStorage.setItem(
      CROP_FILTERS_STORAGE_KEY, JSON.stringify({ selectedSupplierFilter: '4' }),
    );
    expect(setup('?supplierId=7').result.current.filters.selectedSupplierFilter).toBe('7');
  });

  it('keeps the stored supplier when the URL names none', () => {
    window.sessionStorage.setItem(
      CROP_FILTERS_STORAGE_KEY, JSON.stringify({ selectedSupplierFilter: '4' }),
    );
    expect(setup().result.current.filters.selectedSupplierFilter).toBe('4');
  });

  it('keeps the rest of the stored filters alongside the query supplier', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify(FULL_FILTERS));

    const { result } = setup('?supplierId=7');

    expect(result.current.filters).toEqual({ ...FULL_FILTERS, selectedSupplierFilter: '7' });
  });

  it('consumes the parameter so it does not pin the list for the session', () => {
    const { setSearchParams } = setup('?supplierId=7');

    act(() => { vi.advanceTimersByTime(1); });

    const [nextParams, options] = setSearchParams.mock.calls[0];
    expect(nextParams.get('supplierId')).toBeNull();
    expect(options).toEqual({ replace: true });
  });

  it('replaces rather than pushes, so Back does not return to the filtered URL', () => {
    const { setSearchParams } = setup('?supplierId=7');
    act(() => { vi.advanceTimersByTime(1); });
    expect(setSearchParams.mock.calls[0][1]).toEqual({ replace: true });
  });

  it('leaves other query parameters in place', () => {
    const { setSearchParams } = setup('?supplierId=7&view=grid');

    act(() => { vi.advanceTimersByTime(1); });

    expect(setSearchParams.mock.calls[0][0].get('view')).toBe('grid');
  });

  it('touches nothing when the URL carries no supplier', () => {
    const { setSearchParams } = setup('?view=grid');

    act(() => { vi.advanceTimersByTime(1); });

    expect(setSearchParams).not.toHaveBeenCalled();
  });

  it('applies a supplier that only appears after mount', () => {
    const { result, rerender } = setup();

    rerender({ search: '?supplierId=7' });
    act(() => { vi.advanceTimersByTime(1); });

    expect(result.current.filters.selectedSupplierFilter).toBe('7');
  });

  it('leaves the filter object alone when the supplier already matches', () => {
    // Returning the previous object keeps the effect from re-rendering for a
    // value that has not changed.
    const { result } = setup('?supplierId=7');
    const before = result.current.filters;

    act(() => { vi.advanceTimersByTime(1); });

    expect(result.current.filters).toBe(before);
  });

  it('does not act on a parameter that is gone before the timer fires', () => {
    const { rerender, setSearchParams } = setup('?supplierId=7');

    rerender({ search: '' });
    act(() => { vi.advanceTimersByTime(1); });

    expect(setSearchParams).not.toHaveBeenCalled();
  });
});

describe('usePersistedCropFilters — updating and resetting', () => {
  it('changes one filter and leaves the others alone', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify(FULL_FILTERS));
    const { result } = setup();

    act(() => result.current.updateFilter('searchQuery', 'kohl'));

    expect(result.current.filters).toEqual({ ...FULL_FILTERS, searchQuery: 'kohl' });
  });

  it('clears everything on reset, including a supplier from the URL', () => {
    const { result } = setup('?supplierId=7');

    act(() => result.current.resetFilters());

    expect(result.current.filters).toEqual(EMPTY_CROP_FILTERS);
  });
});

describe('usePersistedCropFilters — writing back to storage', () => {
  it('stores the filters on mount so a later read finds them', () => {
    setup();
    expect(stored()).toEqual(EMPTY_CROP_FILTERS);
  });

  it('stores each change', () => {
    const { result } = setup();

    act(() => result.current.updateFilter('searchQuery', 'kohl'));

    expect(stored()?.searchQuery).toBe('kohl');
  });

  it('stores a reset, so it survives navigating away and back', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify(FULL_FILTERS));
    const { result } = setup();

    act(() => result.current.resetFilters());

    expect(stored()).toEqual(EMPTY_CROP_FILTERS);
  });

  it('writes only the current key, never the pre-rename one', () => {
    const { result } = setup();

    act(() => result.current.updateFilter('searchQuery', 'kohl'));

    expect(window.sessionStorage.getItem(LEGACY_CROP_FILTERS_STORAGE_KEY)).toBeNull();
  });

  it('stores the supplier the query parameter supplied', () => {
    setup('?supplierId=7');
    expect(stored()?.selectedSupplierFilter).toBe('7');
  });
});

describe('project-scoped plant-health filter state', () => {
  const selected = [{ name: 'Private project name' }];
  it('retains the same project and immediately masks local selections on a mounted project switch', () => {
    const setter = vi.fn();
    const { result, rerender, unmount } = renderHook(({ projectId }) => usePersistedCropFilters(new URLSearchParams(), setter, projectId), { initialProps: { projectId: 1 } });
    act(() => result.current.updateFilter('selectedPlantHealthFilter', selected));
    expect(result.current.filters.selectedPlantHealthFilter).toEqual(selected);
    rerender({ projectId: 2 });
    expect(result.current.filters.selectedPlantHealthFilter).toEqual([]);
    act(() => result.current.updateFilter('searchQuery', 'other project'));
    expect(result.current.filters.selectedPlantHealthFilter).toEqual([]);
    unmount();
    const reopened = renderHook(() => usePersistedCropFilters(new URLSearchParams(), setter, 1));
    expect(reopened.result.current.filters.selectedPlantHealthFilter).toEqual([]);
  });
  it('restores all valid selections for the matching project and rejects malformed entries', () => {
    window.sessionStorage.setItem(CROP_FILTERS_STORAGE_KEY, JSON.stringify({ plantHealthProjectId: 1,
      selectedPlantHealthFilter: [null, 42, { name: 'Private project name' }, { name: 'Forged', catalogue_identity: 'invalid' }, ...Array.from({ length: 45 }, (_, n) => ({ name: `Local ${n}` }))],
    }));
    const { result } = renderHook(() => usePersistedCropFilters(new URLSearchParams(), vi.fn(), 1));
    expect(result.current.filters.selectedPlantHealthFilter[0]).toEqual(selected[0]);
    expect(result.current.filters.selectedPlantHealthFilter).toHaveLength(46);
    expect(result.current.filters.selectedPlantHealthFilter.some(row => row.name === 'Forged')).toBe(false);
  });
});
