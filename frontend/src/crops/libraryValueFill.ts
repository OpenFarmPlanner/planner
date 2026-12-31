import type { Crop, CultivationType, PublicCrop, SeedRateByCultivation } from '../api/types';
import { isEmptyPublicValue } from '../crop-library/components/publicCropLibrary/formatters';
import type { UnitSystem } from '../utils/measurementConversion';
import { buildDraftFromPublicCrop } from './cropFormDraft';
import { mergeOfficialPlantHealth, officialPlantHealth } from './plantHealth';
import type { SpecificProperties } from './specificProperties';
import { SPECIES_INVARIANT_FIELDS } from './varietyValueSource';

/**
 * Values that only mean something together. A group comes from one side as a
 * whole: from the library when it has a `leads` value, otherwise the crop keeps
 * its own group. Every other field, range ends included, stands alone.
 */
interface ValueGroup {
  fields: readonly (keyof Crop)[];
  leads: readonly (keyof Crop)[];
}

const single = (field: keyof Crop): ValueGroup => ({ fields: [field], leads: [field] });

/** A number that leads its unit or method. */
const measured = (value: keyof Crop, unit: keyof Crop): ValueGroup => ({ fields: [value, unit], leads: [value] });

const SEED_RATE_METHODS = [
  { method: 'direct_sowing', valueField: 'seed_rate_direct_value', unitField: 'seed_rate_direct_unit' },
  { method: 'pre_cultivation', valueField: 'seed_rate_pre_cultivation_value', unitField: 'seed_rate_pre_cultivation_unit' },
] as const;

const VALUE_GROUPS: readonly ValueGroup[] = [
  { fields: ['cultivation_types', 'cultivation_type'], leads: ['cultivation_types', 'cultivation_type'] },
  measured('seed_rate_value', 'seed_rate_unit'),
  ...SEED_RATE_METHODS.map(({ valueField, unitField }) => measured(valueField, unitField)),
  measured('seeding_requirement', 'seeding_requirement_type'),
  measured('expected_yield', 'harvest_method'),
];

/** Identity and provenance follow the chosen entry, whatever it holds. */
const ENTRY_FIELDS: ReadonlySet<keyof Crop> = new Set<keyof Crop>([
  'name', 'variety', 'crop_species', 'specific_property_profile',
  'source_public_crop', 'source_public_version', 'origin_type', 'is_modified_from_source',
]);

type SeedRate = NonNullable<SeedRateByCultivation[keyof SeedRateByCultivation]>;

interface FilledEntries<T> {
  before: Partial<Record<string, T>>;
  applied: Partial<Record<string, T>>;
}

interface FilledGroup {
  before: Partial<Crop>;
  applied: Partial<Crop>;
}

/** What the last library picks and their species sync wrote, so that the next pick can take it back. */
export interface LibraryFillMemory {
  groups: ReadonlyMap<string, FilledGroup>;
  properties: FilledEntries<SpecificProperties[string]>;
  seedRates: FilledEntries<SeedRate>;
}

export const EMPTY_LIBRARY_FILL: LibraryFillMemory = {
  groups: new Map(),
  properties: { before: {}, applied: {} },
  seedRates: { before: {}, applied: {} },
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
  VALUE_GROUPS.find((group) => group.fields.includes(field)) ?? single(field)
);

/** The entry's values for a form, with no invented default where it has none. */
export function buildLibraryValuesFromPublicCrop(publicCrop: PublicCrop, system: UnitSystem): Partial<Crop> {
  const draft = buildDraftFromPublicCrop(publicCrop, system);
  if (publicCrop.cultivation_type || publicCrop.cultivation_types?.length) return draft;
  return { ...draft, cultivation_type: '', cultivation_types: [] };
}

/** `applyLibraryValues` for a map whose entries stand alone. */
function fillEntries<T>(
  current: Partial<Record<string, T>>,
  library: Partial<Record<string, T>>,
  memory: FilledEntries<T>,
): { restored: Partial<Record<string, T>>; merged: Partial<Record<string, T>>; memory: FilledEntries<T> } {
  const restored = { ...current };
  for (const [key, value] of Object.entries(memory.applied)) {
    if (!sameValue(restored[key], value)) continue;
    if (key in memory.before) restored[key] = memory.before[key];
    else delete restored[key];
  }
  const applied = Object.fromEntries(
    Object.entries(library).filter(([, value]) => !isEmptyPublicValue(value)),
  ) as Partial<Record<string, T>>;
  return { restored, merged: { ...restored, ...applied }, memory: { before: restored, applied } };
}

/** The entry's rate per method, from the flat fields or else the per-method map. */
function librarySeedRates(values: Partial<Crop>): SeedRateByCultivation {
  return Object.fromEntries(SEED_RATE_METHODS.flatMap(({ method, valueField, unitField }) => {
    const value = values[valueField];
    const unit = values[unitField];
    const rate = value != null && unit ? { value, unit } : values.seed_rate_by_cultivation?.[method];
    return rate ? [[method, rate]] : [];
  }));
}

const cultivationTypesOf = (crop: Partial<Crop>): CultivationType[] => {
  if (crop.cultivation_types?.length) return crop.cultivation_types;
  return crop.cultivation_type ? [crop.cultivation_type] : [];
};

/**
 * The crop's rate for a method without flat fields: the map entry, else the
 * legacy rate, as seed demand reads them.
 */
function ownSeedRate(crop: Partial<Crop>, method: CultivationType, types: CultivationType[]): SeedRate | undefined {
  const mapped = crop.seed_rate_by_cultivation?.[method];
  if (mapped) return mapped;
  const { seed_rate_value: value, seed_rate_unit: unit } = crop;
  if (value == null || !unit || !types.includes(method)) return undefined;
  return method === 'direct_sowing' && unit === 'seeds_per_plant' ? undefined : { value, unit };
}

/**
 * Puts a library entry's values over the form. A value the entry does not have
 * never replaces one of the crop. What an earlier pick wrote and the user left
 * untouched is taken back first, so it does not pass as the crop's own value.
 *
 * Only the fields present in `values` are touched. `restored` is the form
 * without the earlier picks' values, `filled` the form with the new ones.
 *
 * `syncSpecies` overrides the species-invariant fields of a linked variety.
 * What it writes is taken back by the next pick like the entry's own values.
 */
export function applyLibraryValues(
  form: Partial<Crop>,
  values: Partial<Crop>,
  memory: LibraryFillMemory,
  syncSpecies?: (restored: Partial<Crop>, filled: Partial<Crop>) => Partial<Crop>,
): { restored: Partial<Crop>; filled: Partial<Crop>; memory: LibraryFillMemory } {
  const restored: Partial<Crop> = { ...form };
  const entryValues: Partial<Crop> = {};
  const groups = new Map<string, ValueGroup>();
  // A field without an entry value is only taken back, never written.
  const touched = new Set([
    ...(Object.keys(values) as (keyof Crop)[]),
    ...(syncSpecies ? SPECIES_INVARIANT_FIELDS : []),
  ]);
  for (const field of touched) {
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

  let { properties, seedRates } = memory;
  if ('specific_properties' in values) {
    const result = fillEntries(form.specific_properties ?? {}, values.specific_properties ?? {}, properties);
    restored.specific_properties = result.restored as SpecificProperties;
    filled.specific_properties = result.merged as SpecificProperties;
    properties = result.memory;
  }

  if ('seed_rate_by_cultivation' in values) {
    const rates = librarySeedRates(values);
    const hasMap = !isEmptyPublicValue(form.seed_rate_by_cultivation)
      || !isEmptyPublicValue(values.seed_rate_by_cultivation);
    const result = fillEntries(form.seed_rate_by_cultivation ?? {}, hasMap ? rates : {}, seedRates);
    const orNone = (map: SeedRateByCultivation) => (Object.keys(map).length ? map : null);
    restored.seed_rate_by_cultivation = orNone(result.restored);
    filled.seed_rate_by_cultivation = orNone(result.merged);
    seedRates = result.memory;

    // Saving rebuilds the map from the flat fields as soon as one method has a
    // rate, so the methods the entry lacks need the crop's rate there too.
    if (Object.keys(rates).length) {
      // The legacy rate covers the crop's own methods, or any method for a crop
      // that names none.
      const ownTypes = cultivationTypesOf(restored);
      const types = ownTypes.length ? ownTypes : cultivationTypesOf(filled);
      for (const { method, valueField, unitField } of SEED_RATE_METHODS) {
        const rate = rates[method] ?? (filled[valueField] == null ? ownSeedRate(restored, method, types) : undefined);
        if (!rate) continue;
        Object.assign(filled, { [valueField]: rate.value, [unitField]: rate.unit });
        const fields = [valueField, unitField] as const;
        nextGroups.set(valueField, { before: pick(restored, fields), applied: pick(filled, fields) });
      }
    }
  }

  const synced = syncSpecies?.(restored, filled) ?? filled;
  if (syncSpecies) {
    for (const field of SPECIES_INVARIANT_FIELDS) {
      if (sameValue(restored[field], synced[field])) nextGroups.delete(field);
      else nextGroups.set(field, { before: pick(restored, [field]), applied: pick(synced, [field]) });
    }
  }

  return { restored, filled: synced, memory: { groups: nextGroups, properties, seedRates } };
}
