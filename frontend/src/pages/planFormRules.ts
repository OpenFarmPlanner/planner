import type { TFunction } from 'i18next';
import type { Crop, PlantingPlan } from '../api/types';
import { formatDateAsGerman, parseGermanDateText, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { parseLocalizedNumber } from '../utils/numberLocalization';
import {
  getExplicitPropagationStart,
  getPlanPropagationInfo,
  getPlanSowingSchedule,
  getPlantingDateFromSowingDate,
} from './planSowingDate';
import { actualFieldStartFields, plantingDateActivity } from '../planting-plans/plantingPlanActualDates';
import type { MobileCreateFormState } from './plantingPlansUtils';

/**
 * Rules of the planting-plan form dialog, shared by the planting plans page and
 * Graphic's bed-prefilled creation (#1637) so both validate and save alike.
 */

export type LinkedPlanField = 'area_m2' | 'plants_count';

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
export function sowingDateFromPlantingDate(form: MobileCreateFormState, crop: Crop | undefined): string {
  if (getExplicitPropagationStart(form, crop)) return form.sowing_date;
  const plantingDate = toIsoDateString(parseGermanDateText(form.planting_date));
  if (!plantingDate) return '';
  return formatDateAsGerman(getPlanSowingSchedule({ ...form, planting_date: plantingDate }, crop)?.sowingDate ?? null);
}

/** The planting date text that follows from the form's Aussaattermin. */
export function plantingDateFromSowingDate(form: MobileCreateFormState, crop: Crop | undefined): string {
  if (getExplicitPropagationStart(form, crop)) return form.planting_date;
  const sowingDate = toIsoDateString(parseGermanDateText(form.sowing_date));
  if (!sowingDate) return form.planting_date;
  return formatDateAsGerman(getPlantingDateFromSowingDate(sowingDate, form, crop));
}

export function propagationChange(form: MobileCreateFormState, crop: Crop | undefined): Partial<PlantingPlan> {
  const previous = getExplicitPropagationStart(form, crop);
  const next = previous && toIsoDateString(parseGermanDateText(form.sowing_date));
  return next && next !== previous ? { planned_propagation_start_date: next } : {};
}

const isMaxKeyword = (value: string, t: TFunction) =>
  value.trim().toLowerCase() === t('plantingPlans:placeholders.maxKeyword').toLowerCase();

const issue = (message: string, recordableStart = false): PlanFormIssue => ({ message, recordableStart });

/** The first issue that blocks saving the form, or null. */
export function planFormIssue(
  form: MobileCreateFormState, crop: Crop | undefined, season: PlanFormSeason,
  numberLocale: string, t: TFunction,
  { individual = false, requiresBed = true }: { individual?: boolean; requiresBed?: boolean } = {},
): PlanFormIssue | null {
  if (!form.crop || (requiresBed && !form.bed) || !form.planting_date) {
    return issue(t('plantingPlans:validation.requiredFields', {
      fields: [
        t('plantingPlans:columns.crop'), ...(requiresBed ? [t('plantingPlans:columns.bed')] : []),
        t('plantingPlans:columns.plantingDate'),
      ].join(', '),
    }));
  }
  const plantingDate = toIsoDateString(parseGermanDateText(form.planting_date));
  if (!plantingDate) return issue(t('plantingPlans:validation.plantingDateRequired'));
  if (!form.records_actual_start) {
    if (getExplicitPropagationStart(form, crop) && !parseGermanDateText(form.sowing_date)) {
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
  form: MobileCreateFormState, crop: Crop | undefined,
): Partial<PlantingPlan> {
  const text = toIsoDateString(parseGermanDateText(form.planting_date)) ?? form.planting_date;
  return form.records_actual_start
    ? { planting_date: null, ...actualFieldStartFields(form, crop, text) }
    : { planting_date: text };
}

/** The area input of an area plan: the field edited last wins, as in the table. */
export function areaPlanInput(
  form: MobileCreateFormState, lastEdited: LinkedPlanField | null, numberLocale: string, t: TFunction,
): Partial<PlantingPlan> {
  const maxArea = isMaxKeyword(form.area_m2, t);
  const hasArea = form.area_m2.trim() !== '' && !maxArea;
  const hasPlants = form.plants_count.trim() !== '';
  if (!hasArea && !hasPlants) return {};
  const usePlants = lastEdited === 'plants_count' || (!lastEdited && !hasArea && hasPlants);
  const area = maxArea ? null : parseLocalizedNumber(form.area_m2, numberLocale);
  const plants = parseLocalizedNumber(form.plants_count, numberLocale);
  return {
    area_input_value: (usePlants ? plants : area) ?? undefined,
    area_input_unit: usePlants ? 'PLANTS' : 'M2',
  };
}
