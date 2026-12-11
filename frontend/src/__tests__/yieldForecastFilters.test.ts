import { describe, expect, it } from 'vitest';
import type { YieldCalendarForecast, YieldForecastCropGroup, YieldGrowingAreaOptions } from '../api/types';
import {
  DEFAULT_YIELD_FORECAST_FILTERS,
  collectForecastTags,
  countActiveForecastFilters,
  effectiveForecastFilters,
  forecastCropMatchesFilters,
  forecastDateRangeError,
  forecastQuery,
  matchesForecastSearch,
  withForecastCrops,
  type YieldForecastFilters,
} from '../pages/yieldForecastFilters';
import { buildForecastCropIndex } from '../pages/yieldForecastGrouping';
import { growingAreaChoices } from '../pages/growingAreaFilterChoices';

const group = (
  crop_id: number, general_crop_id: number, name: string, variety: string, tags: string[] = [],
): YieldForecastCropGroup => ({
  crop_id, crop_name: name, crop_variety: variety, general_crop_id, general_crop_name: name,
  color: '#226644', effective_color: '#226644', has_color_override: false, tags,
  search_names: name === 'Salat' ? ['Lactuca sativa', 'Pflücksalat'] : [],
});
const forecast: YieldCalendarForecast = {
  weeks: [],
  incomplete_plans: [],
  crop_groups: [
    group(10, 10, 'Salat', '', ['Blatt']),
    group(11, 10, 'Salat', 'Lollo', ['Blatt', 'markt']),
    group(12, 10, 'Salat', 'Maikönig', ['Blatt']),
    group(20, 20, 'Kohlrabi', '', ['Knolle', 'Markt']),
    group(21, 20, 'Kohlrabi', 'Azur'),
  ],
};
const { byId, crops, varieties } = buildForecastCropIndex(forecast, 'de', name => `${name} (ohne Sorte)`, []);
const tags = collectForecastTags(varieties, 'de');
const areas: YieldGrowingAreaOptions = {
  locations: [{ id: 1, name: 'Nord' }, { id: 2, name: 'Süd' }],
  fields: [{ id: 11, name: 'Schlag A', location_id: 1 }, { id: 21, name: 'Schlag C', location_id: 2 }],
  beds: [{ id: 111, name: 'Beet 1', field_id: 11 }, { id: 211, name: 'Beet 3', field_id: 21 }],
};
const filters = (overrides: Partial<YieldForecastFilters>): YieldForecastFilters => ({
  ...DEFAULT_YIELD_FORECAST_FILTERS, ...overrides,
});
const matching = (overrides: Partial<YieldForecastFilters>) => [...byId.keys()]
  .filter(id => forecastCropMatchesFilters(id, byId, filters(overrides)));

describe('forecast filters', () => {
  it('collects every tag once regardless of case', () => {
    expect(tags).toEqual(['Blatt', 'Knolle', 'Markt']);
  });

  it('narrows a selected crop only to its own selected varieties', () => {
    expect(matching({})).toEqual([10, 11, 12, 20, 21]);
    expect(matching({ cropIds: [10] })).toEqual([10, 11, 12]);
    expect(matching({ varietyIds: [11, 21] })).toEqual([11, 21]);
    expect(matching({ cropIds: [10, 20], varietyIds: [11, 10] })).toEqual([10, 11, 20, 21]);
  });

  it('requires every selected tag on the plan crop, case-insensitively', () => {
    expect(matching({ tags: ['blatt'] })).toEqual([10, 11, 12]);
    expect(matching({ tags: ['Blatt', 'Markt'] })).toEqual([11]);
    expect(matching({ tags: ['Markt'], cropIds: [20] })).toEqual([20]);
  });

  it('keeps plans without a known crop only while no crop-level filter is active', () => {
    expect(forecastCropMatchesFilters(null, byId, filters({}))).toBe(true);
    expect(forecastCropMatchesFilters(null, byId, filters({ tags: ['Blatt'] }))).toBe(false);
    expect(forecastCropMatchesFilters(999, byId, filters({ cropIds: [10] }))).toBe(false);
  });

  it('keeps compatible varieties when the crops change', () => {
    const selected = filters({ cropIds: [10], varietyIds: [11] });
    expect(withForecastCrops(selected, [10, 20], varieties).varietyIds).toEqual([11]);
    expect(withForecastCrops(selected, [], varieties).varietyIds).toEqual([11]);
    expect(withForecastCrops(selected, [20], varieties).varietyIds).toEqual([]);
  });

  it('drops selections the current choices no longer offer', () => {
    const stale = filters({
      cropIds: [10, 99], varietyIds: [11, 21], tags: ['MARKT', 'Alt'],
      locationId: 2, fieldId: 11, bedId: 111,
    });
    expect(effectiveForecastFilters(stale, { crops, varieties, tags }, areas)).toEqual(filters({
      cropIds: [10], varietyIds: [11], tags: ['MARKT'], locationId: 2,
    }));
  });

  it('searches crops by species names and synonyms with AND across words', () => {
    const salat = varieties.find(variety => variety.id === 11)!;
    expect(matchesForecastSearch(salat.terms, 'pflucksalat')).toBe(true);
    expect(matchesForecastSearch(salat.terms, 'lollo salat')).toBe(true);
    expect(matchesForecastSearch(salat.terms, 'lollo kohl')).toBe(false);
  });

  it('validates the harvest period within the season', () => {
    const season = { start_date: '2025-10-01', end_date: '2026-09-30' };
    expect(forecastDateRangeError(filters({ startDate: '2025-12-01', endDate: '2026-02-28' }), season)).toBeNull();
    expect(forecastDateRangeError(filters({ startDate: '2026-03-01', endDate: '2026-02-01' }), season)).toBe('order');
    expect(forecastDateRangeError(filters({ endDate: '2026-10-01' }), season)).toBe('outsideSeason');
    expect(forecastQuery(filters({ startDate: '2026-03-01', endDate: '2026-02-01', bedId: 7 }), season))
      .toEqual({ locationId: null, fieldId: null, bedId: 7, startDate: null, endDate: null });
    expect(forecastQuery(filters({ startDate: '2026-03-01' }), season))
      .toEqual({ locationId: null, fieldId: null, bedId: null, startDate: '2026-03-01', endDate: null });
  });

  it('counts each data filter once and the date range as one', () => {
    expect(countActiveForecastFilters(DEFAULT_YIELD_FORECAST_FILTERS)).toBe(0);
    expect(countActiveForecastFilters(filters({
      cropIds: [10, 20], varietyIds: [11], tags: ['Blatt'], locationId: 1, fieldId: 11, bedId: 111,
      startDate: '2026-01-01', endDate: '2026-02-01',
    }))).toBe(7);
  });

  it('cascades parcels and beds below the selected location', () => {
    const all = growingAreaChoices(areas, { locationId: null, fieldId: null });
    expect(all.fields.map(all.fieldLabel)).toEqual(['Nord › Schlag A', 'Süd › Schlag C']);
    expect(all.beds.map(all.bedLabel)).toEqual(['Nord › Schlag A › Beet 1', 'Süd › Schlag C › Beet 3']);
    const south = growingAreaChoices(areas, { locationId: 2, fieldId: null });
    expect(south.fields.map(south.fieldLabel)).toEqual(['Schlag C']);
    expect(south.beds.map(south.bedLabel)).toEqual(['Schlag C › Beet 3']);
  });
});
