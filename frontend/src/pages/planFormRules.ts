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
import type { MobileCreateFormState } from './plantingPlansUtils';

/**
 * Rules of the planting-plan form dialog, shared by the planting plans page and
 * Graphic's bed-prefilled creation (#1637) so both validate and save alike.
 */

export type LinkedPlanField = 'area_m2' | 'plants_count';

export interface PlanFormSeason {
  bounds: { startLabel: string; endLabel: string } | null;
  contains: (isoDate: string | null) => boolean;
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

/** The first problem that blocks saving the form, or null. */
export function planFormProblem(
  form: MobileCreateFormState, crop: Crop | undefined, season: PlanFormSeason,
  numberLocale: string, t: TFunction,
  { individual = false, requiresBed = true }: { individual?: boolean; requiresBed?: boolean } = {},
): string | null {
  if (!form.crop || (requiresBed && !form.bed) || !form.planting_date) {
    return t('plantingPlans:validation.requiredFields', {
      fields: [
        t('plantingPlans:columns.crop'), ...(requiresBed ? [t('plantingPlans:columns.bed')] : []),
        t('plantingPlans:columns.plantingDate'),
      ].join(', '),
    });
  }
  if (!parseGermanDateText(form.planting_date)) return t('plantingPlans:validation.plantingDateRequired');
  if (getExplicitPropagationStart(form, crop) && !parseGermanDateText(form.sowing_date)) {
    return t('plantingPlans:validation.requiredFields', { fields: t('plantingPlans:columns.sowingDate') });
  }
  if (season.bounds && !season.contains(toIsoDateString(parseGermanDateText(form.planting_date)))) {
    return t('plantingPlans:validation.plantingDateOutsideSeason', {
      start: season.bounds.startLabel, end: season.bounds.endLabel,
    });
  }
  if (individual) return null;
  const area = form.area_m2.trim();
  if (area !== '' && !isMaxKeyword(area, t) && parseLocalizedNumber(area, numberLocale) === null) {
    return t('plantingPlans:errors.save');
  }
  if (form.plants_count.trim() !== '' && parseLocalizedNumber(form.plants_count, numberLocale) === null) {
    return t('plantingPlans:errors.save');
  }
  return null;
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
