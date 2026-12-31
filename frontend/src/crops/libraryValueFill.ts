import type { Crop, PublicCrop } from '../api/types';
import { isEmptyPublicValue } from '../crop-library/components/publicCropLibrary/formatters';
import type { UnitSystem } from '../utils/measurementConversion';
import { buildDraftFromPublicCrop } from './cropFormDraft';
import { mergeOfficialPlantHealth, officialPlantHealth } from './plantHealth';
import type { SpecificProperties } from './specificProperties';

/**
 * Values that only mean something together. A group comes from one side as a
 * whole: from the library when it has a `leads` value, otherwise the crop keeps
 * its own group.
 */
interface ValueGroup {
  fields: readonly (keyof Crop)[];
  leads: readonly (keyof Crop)[];
}

const range = (...fields: (keyof Crop)[]): ValueGroup => ({ fields, leads: fields });

const VALUE_GROUPS: readonly ValueGroup[] = [
  range('cultivation_types', 'cultivation_type'),
  range('germination_temperature_optimal_min_c', 'germination_temperature_optimal_max_c'),
  range('germination_days_min', 'germination_days_max'),
  range('stratification_days_min', 'stratification_days_max'),
  range('stratification_temperature_min_c', 'stratification_temperature_max_c'),
  range('sowing_depth_cm', 'sowing_depth_max_cm'),
  {
    fields: [
      'seed_rate_value', 'seed_rate_unit', 'seed_rate_by_cultivation',
      'seed_rate_direct_value', 'seed_rate_direct_unit',
      'seed_rate_pre_cultivation_value', 'seed_rate_pre_cultivation_unit',
    ],
    leads: [
      'seed_rate_value', 'seed_rate_by_cultivation',
      'seed_rate_direct_value', 'seed_rate_pre_cultivation_value',
    ],
  },
  { fields: ['seeding_requirement', 'seeding_requirement_type'], leads: ['seeding_requirement'] },
  { fields: ['expected_yield', 'harvest_method'], leads: ['expected_yield'] },
];

/** Identity and provenance follow the chosen entry, whatever it holds. */
const ENTRY_FIELDS: ReadonlySet<keyof Crop> = new Set<keyof Crop>([
  'name', 'variety', 'crop_species', 'specific_property_profile',
  'source_public_crop', 'source_public_version', 'origin_type', 'is_modified_from_source',
]);

interface FilledGroup {
  before: Partial<Crop>;
  applied: Partial<Crop>;
}

/** What the last library picks wrote, so that the next pick can take it back. */
export interface LibraryFillMemory {
  groups: ReadonlyMap<string, FilledGroup>;
  properties: { before: SpecificProperties; applied: SpecificProperties };
}

export const EMPTY_LIBRARY_FILL: LibraryFillMemory = {
  groups: new Map(),
  properties: { before: {}, applied: {} },
};

const sameValue = (left: unknown, right: unknown): boolean => (
  Object.is(left, right) || JSON.stringify(left) === JSON.stringify(right)
);

const hasValue = (values: Partial<Crop>, field: keyof Crop): boolean => (
  field === 'plant_health'
    ? Boolean(officialPlantHealth(values.plant_health)?.entries.length)
    : !isEmptyPublicValue(values[field])
);

const pick = (values: Partial<Crop>, fields: readonly (keyof Crop)[]): Partial<Crop> => (
  Object.fromEntries(fields.map((field) => [field, values[field]]))
);

const groupOf = (field: keyof Crop): ValueGroup => (
  VALUE_GROUPS.find((group) => group.fields.includes(field)) ?? range(field)
);

/** The entry's values for a form, with no invented default where it has none. */
export function buildLibraryValuesFromPublicCrop(publicCrop: PublicCrop, system: UnitSystem): Partial<Crop> {
  const draft = buildDraftFromPublicCrop(publicCrop, system);
  if (publicCrop.cultivation_type || publicCrop.cultivation_types?.length) return draft;
  return { ...draft, cultivation_type: '', cultivation_types: [] };
}

function fillSpecificProperties(
  current: SpecificProperties,
  library: SpecificProperties,
  memory: LibraryFillMemory['properties'],
): { restored: SpecificProperties; merged: SpecificProperties; properties: LibraryFillMemory['properties'] } {
  const restored = { ...current };
  for (const [key, applied] of Object.entries(memory.applied)) {
    if (restored[key] !== applied) continue;
    if (key in memory.before) restored[key] = memory.before[key];
    else delete restored[key];
  }
  const applied = Object.fromEntries(Object.entries(library).filter(([, value]) => !isEmptyPublicValue(value)));
  return { restored, merged: { ...restored, ...applied }, properties: { before: restored, applied } };
}

/**
 * Puts a library entry's values over the form. A value the entry does not have
 * never replaces one of the crop. What an earlier pick wrote and the user left
 * untouched is taken back first, so it does not pass as the crop's own value.
 *
 * Only the fields present in `values` are touched. `restored` is the form
 * without the earlier picks' values, `filled` the form with the new ones.
 */
export function applyLibraryValues(
  form: Partial<Crop>,
  values: Partial<Crop>,
  memory: LibraryFillMemory,
): { restored: Partial<Crop>; filled: Partial<Crop>; memory: LibraryFillMemory } {
  const restored: Partial<Crop> = { ...form };
  const entryValues: Partial<Crop> = {};
  const groups = new Map<string, ValueGroup>();
  for (const field of Object.keys(values) as (keyof Crop)[]) {
    if (ENTRY_FIELDS.has(field)) Object.assign(entryValues, pick(values, [field]));
    else if (field !== 'specific_properties') {
      const group = groupOf(field);
      groups.set(group.fields[0], group);
    }
  }

  const nextGroups = new Map(memory.groups);
  for (const key of groups.keys()) {
    const earlier = memory.groups.get(key);
    const fields = groups.get(key)?.fields ?? [];
    if (earlier && fields.every((field) => sameValue(restored[field], earlier.applied[field]))) {
      Object.assign(restored, earlier.before);
    }
    nextGroups.delete(key);
  }

  const filled: Partial<Crop> = { ...restored, ...entryValues };
  for (const [key, { fields, leads }] of groups) {
    let taken: readonly (keyof Crop)[] = [];
    if (leads.some((field) => hasValue(values, field))) taken = fields;
    else if (!leads.some((field) => hasValue(restored, field))) taken = fields.filter((field) => hasValue(values, field));
    if (!taken.length) continue;
    Object.assign(filled, pick(values, taken));
    if (taken.includes('plant_health')) {
      filled.plant_health = mergeOfficialPlantHealth(restored.plant_health, values.plant_health);
    }
    nextGroups.set(key, { before: pick(restored, fields), applied: pick(filled, fields) });
  }

  let { properties } = memory;
  if ('specific_properties' in values) {
    const result = fillSpecificProperties(form.specific_properties ?? {}, values.specific_properties ?? {}, properties);
    restored.specific_properties = result.restored;
    filled.specific_properties = result.merged;
    properties = result.properties;
  }

  return { restored, filled, memory: { groups: nextGroups, properties } };
}
