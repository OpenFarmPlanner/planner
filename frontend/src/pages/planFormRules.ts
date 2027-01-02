import type { TFunction } from 'i18next';
import type { Crop, CultivationType, PlantingPlan } from '../api/types';
import { formatEditableDate, parseEditableDateText, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { formatLocalizedNumberForInput, parseLocalizedNumber } from '../utils/numberLocalization';
import {
  getExplicitPropagationStart,
  getPlanPropagationInfo,
  getPlanSowingSchedule,
  getHarvestDatesFromPlantingDate,
  getPlantingDateFromHarvestStart,
  getPlantingDateFromSowingDate,
  isDirectSowingPlan,
} from './planSowingDate';
import {
  actualFieldStartFields, getHarvestStartLock, isFutureActualDate, isPerennialRow, missingGrowthDurationType, plantingDateActivity, type HarvestStartLock,
} from '../planting-plans/plantingPlanActualDates';
import { toGrowingMethodId } from '../planting-plans/planGrowingMethod';
import {
  getLinkedAreaOrPlants, PLAN_AREA_INPUT_FORMAT, planAreaInput, readPlanArea, type AreaPlantsField,
} from '../planting-plans/planAreaPlants';
import { formatDateToAPI } from '../utils/isoDate';
import type { Measurements } from '../utils/measurements';
import { isAutoAreaRequest, toAreaNumericValue, toNumericValue, type MobileCreateFormState } from './plantingPlansUtils';

/**
 * Rules of the planting-plan form dialog, shared by the planting plans page and
 * Graphic's bed-prefilled creation (#1637) so both validate and save alike.
 */

export type LinkedPlanField = 'area_m2' | 'plants_count';

export type PlanFormField =
  | 'crop'
  | 'bed'
  | 'cultivation_type'
  | 'sowing_date'
  | 'planting_date'
  | 'harvest_date'
  | 'area_m2'
  | 'plants_count';

export type PlanFormFieldErrors = Partial<Record<PlanFormField, string>>;

export interface PlanFormValidationResult {
  fieldErrors: PlanFormFieldErrors;
  /** Non-empty when the planned start precedes the season and can be taken over as an actual date (#2772). */
  recordableStartMessage: string | null;
  /** Non-empty when the actual start lies in the future and can be taken over as the planned date (#3205). */
  futureActualMessage: string | null;
}

export interface PlanFormSeason {
  bounds: { startLabel: string; endLabel: string } | null;
  contains: (isoDate: string | null) => boolean;
  /** Offers a planned start before the season as the recorded one (#2772); without it the plain season error shows. */
  recordable?: { label: string; isRecordable: (isoDate: string) => boolean };
}

export interface PlanFormIssue {
  message: string;
  /** The planned start can be taken over as the actual one (#2772). */
  recordableStart: boolean;
}

export const findPlanCrop = (crops: readonly Crop[], cropId: string): Crop | undefined =>
  crops.find(item => item.id === Number(cropId));

export function plantsPerSqmOf(crop: Crop | undefined): number | null {
  return crop?.plants_per_m2 && crop.plants_per_m2 > 0 ? crop.plants_per_m2 : null;
}

/** Why Aussaattermin cannot be computed for the crop and cultivation type; null when it can. */
export function sowingDateDisabledReason(form: MobileCreateFormState, crop: Crop | undefined, t: TFunction): string | null {
  if (getExplicitPropagationStart(form, crop)) return null;
  const propagation = getPlanPropagationInfo(form, crop);
  if (propagation.isPurchasedTransplant) return t('plantingPlans:tooltips.noOwnPropagation');
  if (propagation.isPreCultivation && propagation.propagationDurationDays === null) {
    return t('plantingPlans:tooltips.missingPropagationDuration');
  }
  return null;
}

/** The Aussaattermin text that follows from the form's planting date. */
export function sowingDateFromPlantingDate(
  form: MobileCreateFormState,
  crop: Crop | undefined,
  language?: string,
): string {
  if (getExplicitPropagationStart(form, crop)) return form.sowing_date;
  const plantingDate = toIsoDateString(parseEditableDateText(form.planting_date, language));
  if (!plantingDate) return '';
  return formatEditableDate(
    getPlanSowingSchedule({ ...form, planting_date: plantingDate }, crop)?.sowingDate ?? null,
    language,
  );
}

/** The planting date text that follows from the form's Aussaattermin. */
export function plantingDateFromSowingDate(
  form: MobileCreateFormState,
  crop: Crop | undefined,
  language?: string,
): string {
  if (getExplicitPropagationStart(form, crop)) return form.planting_date;
  const sowingDate = toIsoDateString(parseEditableDateText(form.sowing_date, language));
  if (!sowingDate) return form.planting_date;
  return formatEditableDate(getPlantingDateFromSowingDate(sowingDate, form, crop), language);
}

/** Back on the saved plan's crop, its stored planning type returns, as the server keeps it (#3227). */
export function planFormSavedPlanningType(
  form: MobileCreateFormState, plan: PlantingPlan | undefined,
): Partial<Pick<MobileCreateFormState, 'planning_type'>> {
  return !form.planning_type && plan?.planning_type && String(plan.crop) === form.crop
    ? { planning_type: plan.planning_type } : {};
}

/**
 * The form's area or plant count after another crop or growing method (#3227): the one
 * entered last stays. `plan` is the saved plan being edited, as a table row.
 */
export function planFormAreaAndPlants(
  form: MobileCreateFormState, crop: Crop | undefined, plan: (PlantingPlan & { area_m2?: number }) | undefined,
  lastEdited: LinkedPlanField | null, measurements: Measurements,
): Partial<Pick<MobileCreateFormState, 'area_m2' | 'plants_count'>> {
  const enteredLast: AreaPlantsField = lastEdited
    ?? (!form.area_m2.trim() && form.plants_count.trim() ? 'plants_count' : 'area_m2');
  const { locale } = measurements;
  const stored = toNumericValue(plan?.area_m2);
  const area = readPlanArea(form.area_m2, stored === null ? [] : [stored], measurements) ?? form.area_m2;
  // The server keeps the stored count only while the area stays as saved.
  const quantity = plan && area === toNumericValue(plan.area_m2) ? plan.quantity : undefined;
  const linked = getLinkedAreaOrPlants({
    growing_method: form.growing_method, area_m2: area,
    plants_count: parseLocalizedNumber(form.plants_count, locale) ?? form.plants_count, quantity,
  }, crop, enteredLast, locale);
  return {
    ...(linked.area_m2 !== undefined ? {
      area_m2: linked.area_m2 === null ? '' : measurements.input(linked.area_m2, 'area', PLAN_AREA_INPUT_FORMAT),
    } : {}),
    ...(linked.plants_count !== undefined ? {
      plants_count: linked.plants_count === null ? ''
        : formatLocalizedNumberForInput(linked.plants_count, locale, { maximumFractionDigits: 0 }),
    } : {}),
  };
}

export interface PlanFormHarvestStart {
  value: string;
  lock: HarvestStartLock | null;
}

/**
 * The form's start of harvest (#3212): the entered one, else the one that follows
 * from the planting date. Null for a perennial, whose harvest has its own months.
 * `plan` is the saved plan being edited.
 */
export function planFormHarvestStart(
  form: MobileCreateFormState, crop: Crop | undefined, plan: PlantingPlan | undefined, language?: string,
): PlanFormHarvestStart | null {
  const edited = {
    ...plan, crop: form.crop, planning_type: form.planning_type || undefined,
    cultivation_type: form.cultivation_type,
    growing_method: toGrowingMethodId(form.growing_method),
  };
  if (plan?.seasonal_harvest || isPerennialRow(edited, crop)) return null;
  // A fixed date that is released no longer stands (#3371).
  const released = Boolean(form.releases_harvest_date && plan?.harvest_date_is_explicit);
  if (released) edited.harvest_date_is_explicit = false;
  const lock = getHarvestStartLock(edited, crop) ?? (form.records_actual_start ? 'recordedFieldStart' : null);
  // After a release, a recorded start leaves the field locked on the calculated date.
  if (lock && !(released && lock === 'recordedFieldStart' && !form.records_actual_start)) {
    // Without a growth duration, the saved harvest belongs to the saved crop and method only.
    const stale = lock === 'missingGrowthDuration' && plan
      && (released || String(plan.crop) !== form.crop || (plan.growing_method ?? null) !== edited.growing_method);
    return { value: formatEditableDate(stale ? null : plan?.harvest_date ?? null, language), lock };
  }
  const planting = toIsoDateString(parseEditableDateText(form.planting_date, language));
  const calculated = planting ? getHarvestDatesFromPlantingDate(planting, edited, crop).harvest_date : null;
  return { value: form.harvest_date ?? formatEditableDate(calculated, language), lock };
}

/** The form's `missingGrowthDurationType`; `plan` is the saved plan being edited. */
export function planFormMissingGrowthDurationType(
  form: MobileCreateFormState, crops: readonly Crop[], plan: PlantingPlan | undefined, language?: string,
): CultivationType | null {
  // The form shows no harvest start for a recorded field start.
  if (form.records_actual_start) return null;
  return missingGrowthDurationType({
    ...plan, planning_type: form.planning_type || undefined, cultivation_type: form.cultivation_type,
    growing_method: toGrowingMethodId(form.growing_method),
    planting_date: toIsoDateString(parseEditableDateText(form.planting_date, language)),
  }, findPlanCrop(crops, form.crop));
}

/** The planting date text that follows from the form's harvest start. */
export function plantingDateFromHarvestStart(
  form: MobileCreateFormState, crop: Crop | undefined, language?: string,
): string {
  const harvestStart = toIsoDateString(parseEditableDateText(form.harvest_date ?? '', language));
  const planting = harvestStart && getPlantingDateFromHarvestStart(harvestStart, form, crop);
  return planting ? formatEditableDate(planting, language) : form.planting_date;
}

export function propagationChange(
  form: MobileCreateFormState,
  crop: Crop | undefined,
  language?: string,
): Partial<PlantingPlan> {
  const previous = getExplicitPropagationStart(form, crop);
  const next = previous && toIsoDateString(parseEditableDateText(form.sowing_date, language));
  return next && next !== previous ? { planned_propagation_start_date: next } : {};
}

const isMaxKeyword = (value: string, t: TFunction) =>
  isAutoAreaRequest(value, t('plantingPlans:placeholders.maxKeyword'));

const issue = (message: string, recordableStart = false): PlanFormIssue => ({ message, recordableStart });

/** Validates all visible fields of the planting-plan dialog at once (#2711). */
export function validatePlanForm(
  form: MobileCreateFormState,
  crop: Crop | undefined,
  season: PlanFormSeason,
  numberLocale: string,
  t: TFunction,
  {
    individual = false,
    requiresBed = true,
    hideAreaAndPlants = false,
    plantsFromRows = false,
    plannedDateOptional = false,
    freeAreaUnknown = false,
    language,
  }: {
    individual?: boolean;
    requiresBed?: boolean;
    hideAreaAndPlants?: boolean;
    plantsFromRows?: boolean;
    /** The edited plan has only actual dates (#3486). */
    plannedDateOptional?: boolean;
    /** A save found that the free area a blank or `max` area asks for is unknown (#3468). */
    freeAreaUnknown?: boolean;
    language?: string;
  } = {},
): PlanFormValidationResult {
  const fieldErrors: PlanFormFieldErrors = {};
  let recordableStartMessage: string | null = null;
  let futureActualMessage: string | null = null;

  if (!form.crop) {
    fieldErrors.crop = t('plantingPlans:validation.cropRequired');
  }
  if (requiresBed && !form.bed) {
    fieldErrors.bed = t('plantingPlans:validation.bedRequired');
  }
  if (individual && !form.cultivation_type) {
    fieldErrors.cultivation_type = t('plantingPlans:validation.cultivationTypeRequired');
  }
  if (!form.records_actual_start && getExplicitPropagationStart(form, crop) && !parseEditableDateText(form.sowing_date, language)) {
    fieldErrors.sowing_date = t('plantingPlans:validation.sowingDateRequired');
  }

  // A direct sowing's one date field is its sowing date (#3208).
  const direct = isDirectSowingPlan(form);
  const plantingDate = toIsoDateString(parseEditableDateText(form.planting_date, language));
  if (plannedDateOptional && !form.planting_date.trim()) {
    // Left empty, the plan stays without a planned date.
  } else if (!form.planting_date.trim() || !plantingDate) {
    fieldErrors.planting_date = t(direct
      ? 'plantingPlans:validation.sowingDateRequired' : 'plantingPlans:validation.plantingDateRequired');
  } else if (form.records_actual_start && isFutureActualDate(plantingDate, formatDateToAPI(new Date()))) {
    futureActualMessage = t('plantingPlans:actualDates.futureDate');
    fieldErrors.planting_date = futureActualMessage;
  } else if (!form.records_actual_start && season.bounds && !season.contains(plantingDate)) {
    if (season.recordable?.isRecordable(plantingDate)) {
      const message = t(`plantingPlans:validation.plannedStartBeforeSeason.${plantingDateActivity(form, crop)}`, {
        season: season.recordable.label,
      });
      fieldErrors.planting_date = message;
      recordableStartMessage = message;
    } else {
      fieldErrors.planting_date = t(direct
        ? 'plantingPlans:validation.sowingDateOutsideSeason' : 'plantingPlans:validation.plantingDateOutsideSeason', {
        start: season.bounds.startLabel,
        end: season.bounds.endLabel,
      });
    }
  }

  if (form.harvest_date?.trim() && !parseEditableDateText(form.harvest_date, language)) {
    fieldErrors.harvest_date = t('plantingPlans:actualDates.invalidDate');
  }

  if (!hideAreaAndPlants) {
    if (individual) {
      const maxKeyword = t('plantingPlans:placeholders.maxKeyword');
      const wantsGeneration = isAutoAreaRequest(form.plants_count, maxKeyword);
      const numericCount = toAreaNumericValue(form.plants_count, numberLocale);
      const validExactCount = typeof numericCount === 'number' && Number.isSafeInteger(numericCount) && numericCount > 0;
      if (!wantsGeneration && !validExactCount) {
        fieldErrors.plants_count = t('fields:individualPlants.exactCountRequired');
      }
    } else {
      const area = form.area_m2.trim();
      if (area !== '' && !isMaxKeyword(area, t) && parseLocalizedNumber(area, numberLocale) === null) {
        fieldErrors.area_m2 = t('common:validation.invalidNumberExample');
      } else if (freeAreaUnknown) {
        fieldErrors.area_m2 = t('plantingPlans:areaValidation.maxAreaUnknown');
      }
      if (!plantsFromRows && form.plants_count.trim() !== '' && parseLocalizedNumber(form.plants_count, numberLocale) === null) {
        fieldErrors.plants_count = t('common:validation.invalidNumberExample');
      }
    }
  }

  return { fieldErrors, recordableStartMessage, futureActualMessage };
}

/** The first issue that blocks saving the form, or null. */
export function planFormIssue(
  form: MobileCreateFormState, crop: Crop | undefined, season: PlanFormSeason,
  numberLocale: string, t: TFunction,
  { individual = false, requiresBed = true, language }: { individual?: boolean; requiresBed?: boolean; language?: string } = {},
): PlanFormIssue | null {
  if (!form.crop || (requiresBed && !form.bed) || !form.planting_date) {
    return issue(t('plantingPlans:validation.requiredFields', {
      fields: [
        t('plantingPlans:columns.crop'), ...(requiresBed ? [t('plantingPlans:columns.bed')] : []),
        t('plantingPlans:columns.plantingDate'),
      ].join(', '),
    }));
  }
  const plantingDate = toIsoDateString(parseEditableDateText(form.planting_date, language));
  if (!plantingDate) return issue(t('plantingPlans:validation.plantingDateRequired'));
  if (!form.records_actual_start) {
    if (getExplicitPropagationStart(form, crop) && !parseEditableDateText(form.sowing_date, language)) {
      return issue(t('plantingPlans:validation.requiredFields', { fields: t('plantingPlans:columns.sowingDate') }));
    }
    if (season.bounds && !season.contains(plantingDate)) {
      return season.recordable?.isRecordable(plantingDate)
        ? issue(t(`plantingPlans:validation.plannedStartBeforeSeason.${plantingDateActivity(form, crop)}`, {
          season: season.recordable.label,
        }), true)
        : issue(t('plantingPlans:validation.plantingDateOutsideSeason', {
          start: season.bounds.startLabel, end: season.bounds.endLabel,
        }));
    }
  }
  if (individual) return null;
  const area = form.area_m2.trim();
  if (area !== '' && !isMaxKeyword(area, t) && parseLocalizedNumber(area, numberLocale) === null) {
    return issue(t('plantingPlans:errors.save'));
  }
  if (form.plants_count.trim() !== '' && parseLocalizedNumber(form.plants_count, numberLocale) === null) {
    return issue(t('plantingPlans:errors.save'));
  }
  return null;
}

/** The first problem that blocks saving the form, or null. */
export function planFormProblem(...args: Parameters<typeof planFormIssue>): string | null {
  return planFormIssue(...args)?.message ?? null;
}

/**
 * The form's planted-or-sown date as the planned start, or, once a rejected planned
 * start was taken over, as the recorded one (#2772): the dates to send for it.
 */
export function planFormStartDates(
  form: MobileCreateFormState, crop: Crop | undefined, language?: string,
): Partial<PlantingPlan> {
  const text = toIsoDateString(parseEditableDateText(form.planting_date, language)) ?? form.planting_date;
  if (form.records_actual_start) return { planting_date: null, ...actualFieldStartFields(form, crop, text) };
  // An empty date is left out: a plan with only actual dates keeps none (#3486).
  return text ? { planting_date: text } : {};
}

export type PlanFormAreaIntent =
  | { kind: 'plants'; plantsCount: number }
  | { kind: 'auto' }
  | { kind: 'area'; areaSqm: number }
  | { kind: 'none' };

/**
 * Classifies the area/plants inputs of the planting-plan form so capacity
 * validation and API payload building apply the same precedence rules (#3310).
 */
export function planFormAreaIntent(
  form: MobileCreateFormState,
  lastEdited: LinkedPlanField | null,
  measurements: Measurements,
  t: TFunction,
  knownAreasSqm: readonly number[] = [],
  { plantsFromRows = false }: { plantsFromRows?: boolean } = {},
): PlanFormAreaIntent {
  const trimmedArea = form.area_m2.trim();
  const autoArea = isMaxKeyword(form.area_m2, t);
  const parsedPlants = plantsFromRows ? null : parseLocalizedNumber(form.plants_count, measurements.locale);
  const hasPlants = parsedPlants !== null;
  const usePlants = hasPlants && (
    lastEdited === 'plants_count'
    || (!lastEdited && trimmedArea === '')
  );
  if (usePlants) {
    return { kind: 'plants', plantsCount: parsedPlants };
  }
  if (autoArea) {
    return { kind: 'auto' };
  }
  const areaSqm = readPlanArea(form.area_m2, knownAreasSqm, measurements);
  return areaSqm === null ? { kind: 'none' } : { kind: 'area', areaSqm };
}

/**
 * Whether the edit form differs from the form as opened in a value the bed's capacity
 * depends on; an edit of anything else is neither checked nor filled in (#3452).
 * Of area and plant count only the one entered last counts, as the other follows it.
 */
export function planFormAllocationChanged(
  opened: MobileCreateFormState,
  form: MobileCreateFormState,
  lastEdited: LinkedPlanField | null,
  measurements: Measurements,
  knownAreasSqm: readonly number[],
  language?: string,
): boolean {
  const date = (text: string) => toIsoDateString(parseEditableDateText(text, language)) ?? text.trim();
  const values = (state: MobileCreateFormState) => [
    state.crop, state.bed, state.cultivation_type, state.growing_method, state.planning_type,
    Boolean(state.records_actual_start), date(state.sowing_date), date(state.planting_date),
    lastEdited === 'plants_count'
      ? parseLocalizedNumber(state.plants_count, measurements.locale) ?? state.plants_count.trim()
      : readPlanArea(state.area_m2, knownAreasSqm, measurements) ?? state.area_m2.trim().toLowerCase(),
  ];
  const before = values(opened);
  return values(form).some((value, index) => value !== before[index]);
}

/**
 * The area input of an area plan: the field edited last wins, as in the table.
 * `knownAreasSqm`: see `readPlanArea`.
 * `resolvedAutoAreaSqm`: the bed's free area to send when the field is blank or `max`.
 */
export function areaPlanInput(
  form: MobileCreateFormState, lastEdited: LinkedPlanField | null, measurements: Measurements, t: TFunction,
  knownAreasSqm: readonly number[] = [],
  resolvedAutoAreaSqm?: number | null,
): Partial<PlantingPlan> {
  const intent = planFormAreaIntent(form, lastEdited, measurements, t, knownAreasSqm);
  if (intent.kind === 'plants') {
    return { area_input_value: intent.plantsCount, area_input_unit: 'PLANTS' };
  }
  if (intent.kind === 'auto') {
    return typeof resolvedAutoAreaSqm === 'number' && resolvedAutoAreaSqm > 0
      ? planAreaInput(resolvedAutoAreaSqm, true)
      : {};
  }
  if (intent.kind === 'area') {
    return planAreaInput(
      intent.areaSqm,
      measurements.system !== 'metric' || knownAreasSqm.includes(intent.areaSqm),
    );
  }
  return {};
}
