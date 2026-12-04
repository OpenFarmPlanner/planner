import type { Bed, Field, Location } from '../../api/types';
import { normalizeSearchText } from '../../search/searchText';
import { toNumericValue } from '../../pages/plantingPlansUtils';

interface PickerPath {
  id: number;
  name: string;
  fieldName: string;
  locationId: number;
  locationName: string;
  searchText: string;
}

export interface BedPickerOption extends PickerPath {
  kind: 'bed';
  fieldId: number;
  areaSqm: number | null;
}

interface PickerLocation extends PickerPath {
  kind: 'location';
  fieldId: null;
}

interface PickerField extends PickerPath {
  kind: 'field';
  fieldId: number;
}

export type BedPickerResult = PickerLocation | PickerField | BedPickerOption;

export interface BedPickerScope {
  locationId: number | null;
  fieldId: number | null;
}

export const ALL_BEDS: BedPickerScope = { locationId: null, fieldId: null };
export const BED_PATH_SEPARATOR = ' › ';

/** The kind of growing area a plan keeps as recorded history after its removal (#2130). */
export type HistoricalAreaKind = 'location' | 'field' | 'bed';

// Removed or not yet available in the selected season: no new plans (#1634, #2130).
const isAssignable = (area: Location | Field | Bed): boolean => area.geometry?.assignable !== false;

export function buildBedPickerResults(
  beds: Bed[],
  fields: Field[],
  locations: Location[],
  locale: string,
): BedPickerResult[] {
  const locationsById = new Map<number, PickerLocation>();
  for (const location of locations) {
    const { id, name } = location;
    if (id === undefined || !isAssignable(location)) continue;
    locationsById.set(id, {
      kind: 'location', id, name, locationId: id, locationName: name, fieldId: null, fieldName: '',
      searchText: normalizeSearchText(name),
    });
  }

  const fieldsById = new Map<number, PickerField>();
  for (const field of fields) {
    const { id, name, location: locationId } = field;
    const location = locationsById.get(locationId);
    if (id === undefined || !location || !isAssignable(field)) continue;
    fieldsById.set(id, {
      ...location, kind: 'field', id, name, fieldId: id, fieldName: name,
      searchText: normalizeSearchText([location.name, name].join('\n')),
    });
  }

  const results: BedPickerResult[] = [...locationsById.values(), ...fieldsById.values()];
  for (const bed of beds) {
    const { id, name, field: fieldId, area_sqm } = bed;
    const field = fieldsById.get(fieldId);
    if (id === undefined || !field || !isAssignable(bed)) continue;
    results.push({
      ...field, kind: 'bed', id, name, areaSqm: toNumericValue(area_sqm),
      searchText: normalizeSearchText([field.locationName, field.name, name].join('\n')),
    });
  }

  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  return results.sort((first, second) => (
    collator.compare(first.locationName, second.locationName)
    || first.locationId - second.locationId
    || Number(second.kind === 'location') - Number(first.kind === 'location')
    || collator.compare(first.fieldName, second.fieldName)
    || (first.fieldId ?? 0) - (second.fieldId ?? 0)
    || Number(second.kind === 'field') - Number(first.kind === 'field')
    || collator.compare(first.name, second.name)
    || first.id - second.id
  ));
}

/**
 * A plan's own retained area that is no longer offered in the selected season,
 * with its hierarchy path, so the picker can show it as the current value.
 */
export function buildHistoricalAreaOption(
  area: { kind: HistoricalAreaKind; id: number },
  bedById: ReadonlyMap<number, Bed>,
  fieldById: ReadonlyMap<number, Field>,
  locationById: ReadonlyMap<number, Location>,
): BedPickerResult | undefined {
  const bed = area.kind === 'bed' ? bedById.get(area.id) : undefined;
  const fieldId = area.kind === 'field' ? area.id : bed?.field;
  const field = fieldId === undefined ? undefined : fieldById.get(fieldId);
  const locationId = area.kind === 'location' ? area.id : field?.location;
  const location = locationId === undefined ? undefined : locationById.get(locationId);
  if (location?.id === undefined) return undefined;
  const site = { locationId: location.id, locationName: location.name };
  if (area.kind === 'location') {
    return {
      ...site, kind: 'location', id: location.id, name: location.name, fieldId: null, fieldName: '',
      searchText: normalizeSearchText(location.name),
    };
  }
  if (field?.id === undefined) return undefined;
  const parcel = { ...site, fieldId: field.id, fieldName: field.name };
  if (area.kind === 'field') {
    return {
      ...parcel, kind: 'field', id: field.id, name: field.name,
      searchText: normalizeSearchText([location.name, field.name].join('\n')),
    };
  }
  if (bed?.id === undefined) return undefined;
  return {
    ...parcel, kind: 'bed', id: bed.id, name: bed.name, areaSqm: toNumericValue(bed.area_sqm),
    searchText: normalizeSearchText([location.name, field.name, bed.name].join('\n')),
  };
}

export function isBedInScope(option: BedPickerScope, scope: BedPickerScope): boolean {
  return (scope.locationId === null || option.locationId === scope.locationId)
    && (scope.fieldId === null || option.fieldId === scope.fieldId);
}
