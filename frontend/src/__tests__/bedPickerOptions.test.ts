import { describe, expect, it } from 'vitest';

import type { Bed, Field, GrowingAreaGeometry, Location } from '../api/types';
import {
  ALL_BEDS, buildBedPickerResults, buildHistoricalAreaOption, isBedInScope,
} from '../components/planting-plans/bedPickerOptions';

const locations: Location[] = [{ id: 1, name: 'Hof' }, { id: 2, name: 'Acker' }, { id: 3, name: 'Ohne Beete' }];
const fields: Field[] = [
  { id: 10, name: 'Feld 2', location: 1 },
  { id: 11, name: 'Feld 10', location: 1 },
  { id: 20, name: 'Nord', location: 2 },
  { id: 30, name: 'Nord', location: 3 },
  { id: 99, name: 'Orphan', location: 99 },
];
const beds: Bed[] = [
  { id: 100, name: 'Beet 10', field: 10, area_sqm: 5 },
  { id: 101, name: 'Beet 2', field: 10 },
  { id: 102, name: 'Beet 1', field: 11 },
  { id: 103, name: 'Beet 1', field: 20 },
  { id: 104, name: 'Orphan', field: 99 },
  { name: 'No id', field: 10 },
];

describe('buildBedPickerResults', () => {
  const results = buildBedPickerResults(beds, fields, locations, 'de');
  const options = results.filter((option) => option.kind === 'bed');

  it('sorts by location, field and bed with natural numeric order', () => {
    expect(results.map(({ kind, id }) => [kind, id])).toEqual([
      ['location', 2], ['field', 20], ['bed', 103],
      ['location', 1], ['field', 10], ['bed', 101], ['bed', 100], ['field', 11], ['bed', 102],
      ['location', 3], ['field', 30],
    ]);
  });

  it('indexes same-named plots under their own locations, including plots with no beds', () => {
    expect(results.filter((result) => result.kind === 'field' && result.name === 'Nord')).toMatchObject([
      { locationId: 2, searchText: 'acker\nnord' },
      { locationId: 3, searchText: 'ohne beete\nnord' },
    ]);
  });

  it('drops beds without id or without a resolvable field', () => {
    expect(options.map((option) => option.id)).not.toContain(104);
    expect(options).toHaveLength(4);
  });

  it('keeps a missing area as null and indexes the full path for search', () => {
    expect(options.find((option) => option.id === 101)?.areaSqm).toBeNull();
    expect(options.find((option) => option.id === 100)?.searchText).toContain('hof');
  });
});

describe('removed growing areas (#2130)', () => {
  const removed = { status: 'retired', assignable: false } as GrowingAreaGeometry;

  it('offers no area removed from planning in the selected season, nor anything below it', () => {
    const results = buildBedPickerResults(
      beds.map((bed) => (bed.id === 101 ? { ...bed, geometry: removed } : bed)),
      fields.map((field) => (field.id === 20 ? { ...field, geometry: removed } : field)),
      locations.map((location) => (location.id === 3 ? { ...location, geometry: removed } : location)),
      'de',
    );
    expect(results.map(({ kind, id }) => [kind, id])).toEqual([
      ['location', 2],
      ['location', 1], ['field', 10], ['bed', 100], ['field', 11], ['bed', 102],
    ]);
  });

  it('builds the retained area with its full path for the current-value entry', () => {
    const bedById = new Map(beds.filter((bed) => bed.id !== undefined).map((bed) => [bed.id!, bed]));
    const fieldById = new Map(fields.map((field) => [field.id!, field]));
    const locationById = new Map(locations.map((location) => [location.id!, location]));
    const build = (kind: 'bed' | 'field' | 'location', id: number) => (
      buildHistoricalAreaOption({ kind, id }, bedById, fieldById, locationById)
    );
    expect(build('bed', 100)).toEqual({
      kind: 'bed', id: 100, name: 'Beet 10', fieldId: 10, fieldName: 'Feld 2', locationId: 1,
      locationName: 'Hof', areaSqm: 5, searchText: 'hof\nfeld 2\nbeet 10',
    });
    expect(build('field', 20)).toEqual({
      kind: 'field', id: 20, name: 'Nord', fieldId: 20, fieldName: 'Nord', locationId: 2,
      locationName: 'Acker', searchText: 'acker\nnord',
    });
    expect(build('location', 3)).toEqual({
      kind: 'location', id: 3, name: 'Ohne Beete', fieldId: null, fieldName: '', locationId: 3,
      locationName: 'Ohne Beete', searchText: 'ohne beete',
    });
    expect(build('bed', 104)).toBeUndefined();
    expect(build('bed', 999)).toBeUndefined();
    expect(build('field', 99)).toBeUndefined();
  });
});

describe('isBedInScope', () => {
  const option = buildBedPickerResults(beds, fields, locations, 'de').find((result) => result.kind === 'bed')!;

  it('matches everything for the unscoped picker', () => {
    expect(isBedInScope(option, ALL_BEDS)).toBe(true);
  });

  it('restricts by location and field', () => {
    expect(isBedInScope(option, { locationId: 2, fieldId: null })).toBe(true);
    expect(isBedInScope(option, { locationId: 1, fieldId: null })).toBe(false);
    expect(isBedInScope(option, { locationId: 2, fieldId: 20 })).toBe(true);
    expect(isBedInScope(option, { locationId: 2, fieldId: 11 })).toBe(false);
  });
});
