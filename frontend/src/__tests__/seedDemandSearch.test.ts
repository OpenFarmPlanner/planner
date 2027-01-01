import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SeedDemand } from '../api/types';
import {
  EMPTY_SEED_DEMAND_FILTERS,
  getSeedDemandSupplierOptions,
  matchSeedDemandSearch,
  matchesSeedDemandFilters,
  sortSeedDemandRows,
  type SeedDemandFilters,
} from '../pages/seedDemandSearch';
import { applySeedDemandResponse } from '../pages/useSeedDemandRows';
import { useSeedDemandSearch } from '../pages/useSeedDemandSearch';
import { tokenizeSearchQuery } from '../search/searchText';
import { stashSeasonSwitchState } from '../seasons/seasonSwitchState';

const NORTH = { supplier_id: 1, supplier_name: 'Nord' };
const SOUTH = { supplier_id: 2, supplier_name: 'Süd' };

const row = (cropId: number, cropName: string, overrides: Partial<SeedDemand> = {}): SeedDemand => ({
  crop_id: cropId,
  crop_name: cropName,
  supplier_options: [NORTH],
  selected_supplier_id: null,
  total_grams: 4,
  required_amount_value: 4,
  required_amount_unit: 'g',
  package_suggestion: {
    selection: [{ size_value: 5, size_unit: 'g', count: 1 }], total_amount: 5, overage: 1, pack_count: 1,
  },
  warning: null,
  ...overrides,
});

const filters = (overrides: Partial<SeedDemandFilters>): SeedDemandFilters => (
  { ...EMPTY_SEED_DEMAND_FILTERS, ...overrides }
);

const names = (rows: SeedDemand[]) => rows.map((item) => [item.crop_name, item.variety].filter(Boolean).join(' '));

describe('seed demand search', () => {
  it('matches crop, variety and species names with all terms required', () => {
    const tomato = row(1, 'Tomate', { variety: 'Rote Zora' });
    const search = (query: string) => matchSeedDemandSearch(tomato, ['Tomate', 'Paradeiser'], tokenizeSearchQuery(query));

    expect(search('toma zora')).toEqual({ matches: true, synonym: null });
    expect(search('paradeis zora')).toEqual({ matches: true, synonym: 'Paradeiser' });
    expect(search('paradeiser gelb').matches).toBe(false);
  });

  it('reports the crop name as the hint when another display name is shown', () => {
    const bean = row(1, 'Ackerbohne', { crop_display_name: 'Broad bean' });
    expect(matchSeedDemandSearch(bean, [], ['ackerbohne'])).toEqual({ matches: true, synonym: 'Ackerbohne' });
  });
});

describe('seed demand filters', () => {
  const single = row(1, 'Bohne');
  const chosen = row(2, 'Dill', { supplier_options: [NORTH, SOUTH], selected_supplier_id: 2 });
  const unchosen = row(3, 'Kohl', { supplier_options: [NORTH, SOUTH], package_suggestion: null });
  const without = row(4, 'Lauch', { supplier_options: [], package_suggestion: null });
  const rows = [single, chosen, unchosen, without];
  const matching = (value: Partial<SeedDemandFilters>) => (
    names(rows.filter((item) => matchesSeedDemandFilters(item, filters(value))))
  );

  it('filters by the effective supplier, combining suppliers and "No supplier" with OR', () => {
    expect(matching({ suppliers: [{ id: 1, name: 'Nord' }] })).toEqual(['Bohne']);
    expect(matching({ suppliers: [{ id: 2, name: 'Süd' }] })).toEqual(['Dill']);
    expect(matching({ withoutSupplier: true })).toEqual(['Kohl', 'Lauch']);
    expect(matching({ suppliers: [{ id: 2, name: 'Süd' }], withoutSupplier: true })).toEqual(['Dill', 'Kohl', 'Lauch']);
  });

  it('counts a missing amount, supplier or package suggestion as incomplete, combined with AND', () => {
    const noAmount = row(5, 'Möhre', { required_amount_value: null, package_suggestion: null });
    const noPackage = row(6, 'Rübe', { package_suggestion: null });
    const all = [...rows, noAmount, noPackage];
    expect(names(all.filter((item) => matchesSeedDemandFilters(item, filters({ incompleteOnly: true })))))
      .toEqual(['Kohl', 'Lauch', 'Möhre', 'Rübe']);
    expect(matching({ incompleteOnly: true, suppliers: [{ id: 1, name: 'Nord' }] })).toEqual([]);
  });

  it('offers the effective suppliers of the rows and keeps a selected one', () => {
    expect(getSeedDemandSupplierOptions(rows, [{ id: 9, name: 'Alt' }], 'de').map((item) => item.name))
      .toEqual(['Alt', 'Nord', 'Süd']);
  });
});

describe('seed demand sorting', () => {
  const rows = [
    row(1, 'Zwiebel', { supplier_options: [NORTH] }),
    row(2, 'Möhre', { variety: 'Rot', supplier_options: [] }),
    row(3, 'Möhre', { variety: 'Gelb', supplier_options: [SOUTH] }),
    row(4, 'Mangold', { supplier_options: [SOUTH] }),
    row(5, 'Ähre', { supplier_options: [] }),
  ];

  it('sorts by crop and variety in the locale order', () => {
    expect(names(sortSeedDemandRows(rows, { column: 'crop', direction: 'asc' }, 'de')))
      .toEqual(['Ähre', 'Mangold', 'Möhre Gelb', 'Möhre Rot', 'Zwiebel']);
    expect(names(sortSeedDemandRows(rows, { column: 'crop', direction: 'desc' }, 'de')))
      .toEqual(['Zwiebel', 'Möhre Rot', 'Möhre Gelb', 'Mangold', 'Ähre']);
  });

  it('keeps rows without a supplier last in both directions and breaks ties by crop', () => {
    expect(names(sortSeedDemandRows(rows, { column: 'supplier', direction: 'asc' }, 'de')))
      .toEqual(['Zwiebel', 'Mangold', 'Möhre Gelb', 'Ähre', 'Möhre Rot']);
    expect(names(sortSeedDemandRows(rows, { column: 'supplier', direction: 'desc' }, 'de')))
      .toEqual(['Mangold', 'Möhre Gelb', 'Zwiebel', 'Ähre', 'Möhre Rot']);
  });
});

describe('seed demand responses', () => {
  const versions = new Map<number, number>();
  const start = applySeedDemandResponse({ rows: [], versions }, [row(1, 'Bohne'), row(2, 'Dill')], 1);

  it('never replaces a row by the data of an older request', () => {
    const newer = applySeedDemandResponse(start, [row(1, 'Bohne neu')], 3, 1);
    const olderFull = applySeedDemandResponse(newer, [row(1, 'Bohne alt'), row(2, 'Dill neu')], 2);
    expect(names(olderFull.rows)).toEqual(['Bohne neu', 'Dill neu']);
    expect(applySeedDemandResponse(olderFull, [row(1, 'Bohne alt')], 2, 1)).toBe(olderFull);
  });
});

describe('seed demand search state', () => {
  const rows = [row(1, 'Bohne'), row(2, 'Dill')];
  const speciesNames = new Map<number, readonly string[]>();
  const renderSearch = (projectId: number) => renderHook(
    (id: number) => useSeedDemandSearch({ rows, speciesNamesByCropId: speciesNames, projectId: id, locale: 'de' }),
    { initialProps: projectId },
  );

  afterEach(() => window.sessionStorage.clear());

  it('hands search, filters and sorting over on a season switch, once', () => {
    const first = renderSearch(1);
    act(() => {
      first.result.current.setQuery('dill');
      first.result.current.setSort({ column: 'supplier', direction: 'desc' });
      first.result.current.setFilters(filters({ incompleteOnly: true }));
    });
    stashSeasonSwitchState(1);
    first.unmount();

    const second = renderSearch(1);
    expect(second.result.current.query).toBe('dill');
    expect(second.result.current.sort).toEqual({ column: 'supplier', direction: 'desc' });
    expect(second.result.current.filters.incompleteOnly).toBe(true);
    second.unmount();

    expect(renderSearch(1).result.current.query).toBe('');
  });

  it('resets on a project switch', () => {
    const { result, rerender } = renderSearch(1);
    act(() => {
      result.current.setQuery('dill');
      result.current.setFilters(filters({ withoutSupplier: true }));
    });
    rerender(2);

    expect(result.current.query).toBe('');
    expect(result.current.hasFilters).toBe(false);
    expect(window.localStorage.length).toBe(0);
  });
});
