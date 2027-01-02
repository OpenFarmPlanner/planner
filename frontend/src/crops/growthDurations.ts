import type { Crop, CultivationType, PlanCultivationType, PublicCrop } from '../api/types';
import { getEffectiveCropValue } from './varietyValueSource';

/**
 * Growth durations per cultivation type (#3500), as `farm/growth_durations.py`:
 * direct sowing counts from the sowing, transplanting from the planting.
 * `growth_duration_days` is the API's alias for the default type's value.
 */
export const GROWTH_DURATION_FIELDS = {
  pre_cultivation: 'growth_duration_pre_cultivation_days',
  direct_sowing: 'growth_duration_direct_sowing_days',
} as const satisfies Record<CultivationType, keyof Crop & keyof PublicCrop>;
export type GrowthDurationField = (typeof GROWTH_DURATION_FIELDS)[CultivationType];

const GROWTH_DURATION_TYPES: readonly CultivationType[] = ['pre_cultivation', 'direct_sowing'];

export const GROWTH_DURATION_LABEL_KEYS: Record<CultivationType, string> = {
  pre_cultivation: 'form.growthDurationPreCultivationDays',
  direct_sowing: 'form.growthDurationDirectSowingDays',
};

const TYPE_HELP_KEYS: Record<CultivationType, string> = {
  pre_cultivation: 'form.growthDurationPreCultivationDaysHelp',
  direct_sowing: 'form.growthDurationDirectSowingDaysHelp',
};

/** One growth duration input of the crop form. */
export interface GrowthDurationInput {
  field: GrowthDurationField;
  labelKey: string;
  helpKey: string;
}

/** Names the type only where the crop offers both; a single duration needs no addition. */
export function growthDurationLabelKey(type: CultivationType, offered: readonly CultivationType[]): string {
  return offered.length > 1 ? GROWTH_DURATION_LABEL_KEYS[type] : 'form.growthDurationDays';
}

/** The plain label of a duration in a list of fields that concerns one cultivation type only. */
export function plainGrowthDurationLabelKey(
  field: string, types: readonly CultivationType[] | null | undefined,
): string | null {
  const isDuration = Object.values<string>(GROWTH_DURATION_FIELDS).includes(field);
  return isDuration && types?.length === 1 ? 'form.growthDurationDays' : null;
}

/** The type `growth_duration_days` stands for: the only one offered, else the default. */
export function growthDurationType(
  types: readonly CultivationType[] | null | undefined, defaultType: CultivationType | '' | null | undefined,
): CultivationType {
  const offered = GROWTH_DURATION_TYPES.filter((type) => types?.includes(type));
  if (offered.length === 1) return offered[0];
  return defaultType || 'pre_cultivation';
}

/** The types whose duration a crop shows; transplanting when it names none. */
export function offeredGrowthDurationTypes(
  types: readonly CultivationType[] | null | undefined, defaultType: CultivationType | '' | null | undefined,
): CultivationType[] {
  const offered = GROWTH_DURATION_TYPES.filter((type) => types?.includes(type));
  return offered.length > 0 ? offered : [growthDurationType(types, defaultType)];
}

const namesTypes = (entry: PublicCrop | null | undefined): entry is PublicCrop => (
  Boolean(entry?.cultivation_types?.length || entry?.cultivation_type)
);

/**
 * The types whose duration a library entry shows. A variety without own types
 * takes its general entry's; without either, its only duration tells the type.
 */
export function publicCropGrowthDurationTypes(
  entry: PublicCrop, general?: PublicCrop | null,
): CultivationType[] {
  const owner = [entry, general].find(namesTypes);
  if (owner) return offeredGrowthDurationTypes(owner.cultivation_types, owner.cultivation_type);
  const filled = GROWTH_DURATION_TYPES.filter((type) => typeof entry[GROWTH_DURATION_FIELDS[type]] === 'number');
  return filled.length === 1 ? filled : ['pre_cultivation'];
}

/** The types either side of a comparison offers; empty when neither names one. */
export function comparedGrowthDurationTypes(
  ...sides: readonly { cultivation_types?: unknown; cultivation_type?: unknown }[]
): CultivationType[] {
  const named = sides.flatMap(({ cultivation_types: types, cultivation_type: single }) => (
    Array.isArray(types) && types.length > 0 ? types : [single]
  ));
  return GROWTH_DURATION_TYPES.filter((type) => named.includes(type));
}

const cultivationOf = (crop: Partial<Crop> | null | undefined) => [
  // A form holds the edited types beside the effective ones it was loaded with.
  crop?.cultivation_types?.length ? crop.cultivation_types : getEffectiveCropValue(crop, 'cultivation_types'),
  crop?.cultivation_type || getEffectiveCropValue(crop, 'cultivation_type'),
] as const;

/** `growthDurationType` of a crop or form draft, a Sorte's inherited types included. */
export const defaultGrowthDurationType = (crop: Partial<Crop> | null | undefined): CultivationType => (
  growthDurationType(...cultivationOf(crop))
);

/** `offeredGrowthDurationTypes` of a crop or form draft, a Sorte's inherited types included. */
export const cropGrowthDurationTypes = (crop: Partial<Crop> | null | undefined): CultivationType[] => (
  offeredGrowthDurationTypes(...cultivationOf(crop))
);

/** The duration a cultivation type counts with; bought-in plants are transplanted. */
const neededType = (type: PlanCultivationType): CultivationType => (
  type === 'direct_sowing' ? 'direct_sowing' : 'pre_cultivation'
);

export interface CropGrowthDuration {
  days: number | null | undefined;
  needed: CultivationType;
  /** The type the duration was entered for: the other one while the needed is missing. */
  meantFor: CultivationType;
}

/** The growth duration of `crop` for a cultivation type, without one the crop's default type. */
export function cropGrowthDuration(
  crop: Crop | null | undefined, cultivationType?: PlanCultivationType | '' | null,
): CropGrowthDuration {
  const needed = cultivationType ? neededType(cultivationType) : defaultGrowthDurationType(crop);
  const other = needed === 'direct_sowing' ? 'pre_cultivation' : 'direct_sowing';
  const own = getEffectiveCropValue(crop, GROWTH_DURATION_FIELDS[needed]);
  const meantFor = typeof own === 'number' ? needed : other;
  return { days: getEffectiveCropValue(crop, GROWTH_DURATION_FIELDS[meantFor]), needed, meantFor };
}

/**
 * The growth duration inputs of a crop form (#3500): one per cultivation type.
 * A field with an error stays visible when its type is no longer offered.
 */
export function growthDurationInputs(
  draft: Partial<Crop>, errors: Record<string, string>,
): GrowthDurationInput[] {
  const offered = cropGrowthDurationTypes(draft);
  const shown = GROWTH_DURATION_TYPES.filter((type) => offered.includes(type) || errors[GROWTH_DURATION_FIELDS[type]]);
  return shown.map((type) => ({
    field: GROWTH_DURATION_FIELDS[type],
    labelKey: growthDurationLabelKey(type, shown),
    helpKey: TYPE_HELP_KEYS[type],
  }));
}
