import type {
  Crop, CropGrowingMethod, CropTimingWindow, CultivationType, EffectiveCropGrowingMethod, TimingWindowKind,
} from '../api/types';
import { isTimingWindowComplete, toTimingWindowPayload } from './timingWindows';

/**
 * Growing methods (Anbauverfahren, #2912) in the crop form, detail and
 * exchange. A method belongs to a Kultur or to a crop without one; a linked
 * Sorte offers its Kultur's. See docs/growing-methods.md.
 */
type T = (key: string, options?: Record<string, unknown>) => string;

export const GROWING_METHODS_FIELD = 'growing_methods';
/** Same caps as the API (`MAX_GROWING_METHODS_PER_CROP`). */
export const MAX_GROWING_METHODS = 20;
export const MAX_GROWING_METHOD_NAME_LENGTH = 100;

/**
 * The window kinds a method of this cultivation type plans with; the backend
 * twin `METHOD_WINDOW_KINDS` drops the others on every write, and
 * `tests/fixtures/timing_windows.json` pins both.
 */
export const growingMethodWindowKinds = (cultivationType: CultivationType): readonly TimingWindowKind[] => (
  cultivationType === 'direct_sowing'
    ? ['direct_sowing', 'harvest']
    : ['pre_cultivation', 'planting', 'harvest']
);

export const emptyGrowingMethod = (cultivationType: CultivationType): CropGrowingMethod => ({
  name: '',
  cultivation_type: cultivationType,
  growth_duration_days: null,
  harvest_duration_days: null,
  propagation_duration_days: null,
  row_spacing_cm: null,
  distance_within_row_cm: null,
  timing_windows: [],
});

/** The method with another cultivation type, without the windows of kinds that type does not use. */
export function withCultivationType(method: CropGrowingMethod, cultivationType: CultivationType): CropGrowingMethod {
  const kinds = growingMethodWindowKinds(cultivationType);
  return {
    ...method,
    cultivation_type: cultivationType,
    propagation_duration_days: cultivationType === 'pre_cultivation' ? method.propagation_duration_days : null,
    timing_windows: method.timing_windows.filter((window) => kinds.includes(window.kind)),
  };
}

export const moveGrowingMethod = <M>(methods: readonly M[], from: number, to: number): M[] => {
  if (to < 0 || to >= methods.length || from === to) return [...methods];
  const next = [...methods];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
};

const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** A method in the API's write form; `keepId` is false when it goes to another crop. */
export function toGrowingMethodPayload(method: CropGrowingMethod, keepId = true): CropGrowingMethod {
  return {
    ...(keepId && method.id != null ? { id: method.id } : {}),
    name: method.name.trim(),
    cultivation_type: method.cultivation_type,
    growth_duration_days: method.growth_duration_days ?? null,
    harvest_duration_days: method.harvest_duration_days ?? null,
    propagation_duration_days: method.propagation_duration_days ?? null,
    row_spacing_cm: method.row_spacing_cm ?? null,
    distance_within_row_cm: method.distance_within_row_cm ?? null,
    timing_windows: (method.timing_windows ?? []).map(toTimingWindowPayload),
  };
}

const comparable = (methods: readonly CropGrowingMethod[] | undefined): string => JSON.stringify(
  (methods ?? []).map((method) => toGrowingMethodPayload(method)),
);

/** Whether the form changed the methods; an unchanged list is not written back. */
export const growingMethodsChanged = (
  before: readonly CropGrowingMethod[] | undefined, after: readonly CropGrowingMethod[] | undefined,
): boolean => comparable(before) !== comparable(after);

/** The methods a Sorte offers from its Kultur, for the read-only list. */
export const inheritedGrowingMethods = (crop: Crop | null | undefined): EffectiveCropGrowingMethod[] => (
  (crop?.effective_growing_methods ?? []).filter((method) => method.inherited)
);

/** The methods a crop offers: its own, or its Kultur's for a linked Sorte. */
export const offeredGrowingMethods = (crop: Crop | null | undefined): CropGrowingMethod[] => (
  crop?.effective_growing_methods ?? crop?.growing_methods ?? []
);

const errorKey = (index: number, field: string): string => `${GROWING_METHODS_FIELD}.${index}.${field}`;

/** The method's own errors, keyed like the crop's (`name`, `timing_windows.0`, …). */
export function growingMethodErrors(errors: Readonly<Record<string, string>>, index: number): Record<string, string> {
  const prefix = `${GROWING_METHODS_FIELD}.${index}.`;
  return Object.fromEntries(Object.entries(errors)
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, message]) => [key.slice(prefix.length), message]));
}

export const hasGrowingMethodError = (errors: Readonly<Record<string, string>>): boolean => (
  Object.keys(errors).some((key) => key === GROWING_METHODS_FIELD || key.startsWith(`${GROWING_METHODS_FIELD}.`))
);

const DAY_FIELDS = ['growth_duration_days', 'harvest_duration_days', 'propagation_duration_days'] as const;
const SPACING_FIELDS = ['row_spacing_cm', 'distance_within_row_cm'] as const;
const MAX_DAYS = 3650;

/** Field errors of the form's methods, under `growing_methods.<index>.<field>`. */
export function validateGrowingMethods(
  methods: readonly CropGrowingMethod[] | undefined,
  cultivationTypes: readonly CultivationType[],
  t: T,
  mode: 'change' | 'submit',
): Record<string, string> {
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  (methods ?? []).forEach((method, index) => {
    const key = nameKey(method.name ?? '');
    if (!key) {
      if (mode === 'submit') errors[errorKey(index, 'name')] = t('growingMethods.errors.nameRequired');
    } else if (seen.has(key)) {
      errors[errorKey(index, 'name')] = t('growingMethods.errors.nameDuplicate');
    } else if (method.name.trim().length > MAX_GROWING_METHOD_NAME_LENGTH) {
      errors[errorKey(index, 'name')] = t('growingMethods.errors.nameTooLong', { limit: MAX_GROWING_METHOD_NAME_LENGTH });
    }
    if (key) seen.add(key);
    if (cultivationTypes.length > 0 && !cultivationTypes.includes(method.cultivation_type)) {
      errors[errorKey(index, 'cultivation_type')] = t('growingMethods.errors.cultivationTypeNotOffered');
    }
    for (const field of DAY_FIELDS) {
      const value = method[field];
      if (value != null && (value < 0 || value > MAX_DAYS || !Number.isInteger(value))) {
        errors[errorKey(index, field)] = t('growingMethods.errors.daysRange', { max: MAX_DAYS });
      }
    }
    for (const field of SPACING_FIELDS) {
      const value = method[field];
      if (value != null && value < 0) errors[errorKey(index, field)] = t('growingMethods.errors.notNegative');
    }
    if (mode === 'submit') {
      method.timing_windows.forEach((window: CropTimingWindow, windowIndex) => {
        if (!isTimingWindowComplete(window)) {
          errors[errorKey(index, `timing_windows.${windowIndex}`)] = t('timingWindows.incomplete');
        }
      });
    }
  });
  return errors;
}

/** The localized message of a list-level method code from the API; never the raw code. */
export const GROWING_METHOD_ERROR_KEYS: Readonly<Record<string, string>> = {
  growing_methods_on_variety: 'crops:growingMethods.errors.onVariety',
  growing_method_unknown: 'crops:growingMethods.errors.unknown',
  growing_method_name_duplicate: 'crops:growingMethods.errors.nameDuplicate',
  growing_method_cultivation_type_not_offered: 'crops:growingMethods.errors.cultivationTypeNotOffered',
  growing_method_id_duplicate: 'crops:growingMethods.errors.idDuplicate',
};

/**
 * The cultivation types a method can choose: the crop's own, else both, as the
 * API checks them; the crop's default first, so a new method starts with it.
 */
export const methodCultivationTypes = (crop: Partial<Crop>): CultivationType[] => {
  const own = (crop.cultivation_types ?? []).filter(
    (type): type is CultivationType => type === 'pre_cultivation' || type === 'direct_sowing',
  );
  const types: CultivationType[] = own.length > 0 ? own : ['pre_cultivation', 'direct_sowing'];
  const preferred = crop.cultivation_type;
  return preferred && types.includes(preferred) ? [preferred, ...types.filter((type) => type !== preferred)] : types;
};
