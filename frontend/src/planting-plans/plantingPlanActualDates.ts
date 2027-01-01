import type { TFunction } from 'i18next';
import type { Crop, CultivationType, HarvestActualOccurrence, PlantingPlan, PlantingPlanActualDates, Season } from '../api/types';
import type { GridRowId } from '@mui/x-data-grid';
import { parseEditableDateText, toIsoDateString } from '../components/data-grid/dateEditCellUtils';
import { buildDialogEditCellKey } from '../components/data-grid/DialogEditCellContext';
import { effectiveCropPlanningType, isPerennialPlan } from '../crops/planningType';
import { isPlanningType } from '../crops/siteHealth';
import { getEffectiveCropValue } from '../crops/varietyValueSource';
import { cropGrowthDurationGap, planCropDuration, planGrowthDuration } from './planGrowingMethod';
import {
  getExplicitPropagationStart, getHarvestDatesFromPlantingDate, getHarvestEndFromHarvestStart, getPlanPropagationInfo,
  getPlantingDateFromHarvestStart, isDirectSowingPlan, getPlanSowingSchedule, getPlantingDateFromSowingDate,
} from '../pages/planSowingDate';
import { formatDateToAPI, parseIsoDate } from '../utils/isoDate';

export type PlantingPlanDateMode = 'planned' | 'actual' | 'combined';

/** `notice` is the refusal shown in the grid's error alert, `offersPlanned` whether it has the button. */
export interface ActualPlanDateDraft {
  text?: string;
  notice?: string;
  offersPlanned?: boolean;
}

export type ActualPlanDateDrafts = Map<string, ActualPlanDateDraft>;

export const ACTUAL_DATE_FIELDS = {
  propagation: 'actual_propagation_start_date',
  sowing: 'actual_sowing_date',
  transplanting: 'actual_transplanting_date',
  harvestStart: 'actual_harvest_start_date',
  harvestEnd: 'recorded_harvest_end_date',
} as const satisfies Record<string, keyof PlantingPlanActualDates>;

/** Whether a plan was only recorded: actual dates, and no planned start. */
export const isActualOnlyPlan = (
  plan: Partial<PlantingPlanActualDates> & { planting_date?: unknown },
): boolean => !plan.planting_date && Object.values(ACTUAL_DATE_FIELDS).some((field) => Boolean(plan[field]));

export type PlantingPlanActivity = keyof typeof ACTUAL_DATE_FIELDS;
export const PLANTING_PLAN_DATE_COLUMNS = ['sowing_date', 'planting_date', 'harvest_date', 'harvest_end_date'] as const;
export type PlantingPlanDateColumn = (typeof PLANTING_PLAN_DATE_COLUMNS)[number];

export type HarvestEstimateBasisActivity = 'sowing' | 'transplanting' | 'harvestStart';

export interface HarvestEstimateBasis {
  activity: HarvestEstimateBasisActivity;
  date: string;
}

export interface PlantingPlanDateComparison {
  activity: PlantingPlanActivity;
  planned: string | null;
  actual: string | null;
  /** A one-off harvest date expected from a recorded start; never an actual (#2371). */
  estimate?: string | null;
  /** Single recorded date the expected harvest date follows from, when unambiguous (#2770). */
  estimateBasis?: HarvestEstimateBasis | null;
  plannedDates?: string[];
  occurrenceYear?: number | null;
}

type ActivityDatePlan = PlantingPlanActualDates & Pick<PlantingPlan,
  'cultivation_type' | 'crop_cultivation_type' | 'crop_cultivation_types' | 'crop_propagation_duration_days'
  | 'planting_date' | 'planned_sowing_date' | 'planned_propagation_start_date'
  | 'harvest_date' | 'harvest_end_date' | 'seasonal_harvest' | 'harvest_actual_occurrences' | 'carried_over'
  | 'operational_harvest_start_date' | 'operational_harvest_end_date'>;

export type DateReadOnlyReason = 'originSeason' | 'calculated' | 'noPlannedHarvest' | 'noHarvestOccurrence'
  | 'noOwnPropagation' | 'missingPropagationDuration' | 'afterSaving' | 'directSowingUnderSowing'
  | 'fixedHarvestEndDate' | HarvestStartLock;

export type PlannedHarvestField = 'harvest_date' | 'harvest_end_date';

/** Why a planned harvest start cannot move the planting date (#3212). */
export type HarvestStartLock = 'noCrop' | 'missingGrowthDuration' | 'fixedHarvestDate' | 'recordedFieldStart';

type HarvestStartPlan = Partial<PlantingPlanActualDates> & Pick<PlantingPlan,
  'growing_method' | 'cultivation_type' | 'harvest_date_is_explicit' | 'harvest_end_date_is_explicit' | 'planning_type' | 'crop_planning_type'> & {
    crop?: PlantingPlan['crop'] | string;
    isNew?: boolean;
    actual_field_start_draft?: string | null;
  };

export const isPerennialRow = (plan: HarvestStartPlan, crop?: Crop): boolean => (
  // A draft without its own type gets the one of its crop on save.
  !isPlanningType(plan.planning_type) && crop
    ? effectiveCropPlanningType(crop) === 'perennial' : isPerennialPlan(plan)
);

/**
 * The start of the harvest can be entered as long as it still decides the
 * planting date (#3212); null when it can. The table and the plan form ask
 * this for plans that are not perennial.
 */
export function getHarvestStartLock(plan: HarvestStartPlan, crop?: Crop): HarvestStartLock | null {
  if (!plan.crop) return 'noCrop';
  // A copy that is not saved yet does not keep the fixed date of its source.
  if (plan.harvest_date_is_explicit && !plan.isNew) return 'fixedHarvestDate';
  if (plan.actual_propagation_start_date || plan.actual_sowing_date || plan.actual_transplanting_date
    || plan.actual_field_start_draft) {
    return 'recordedFieldStart';
  }
  return typeof planGrowthDuration(crop, plan.growing_method, plan.cultivation_type) === 'number'
    ? null : 'missingGrowthDuration';
}

/** Whether the planned harvest date was entered, so it does not follow the planting date (#3371). */
export function isFixedHarvestDate(plan: ActivityDatePlan & HarvestStartPlan, field: PlannedHarvestField, crop?: Crop): boolean {
  const explicit = field === 'harvest_date' ? plan.harvest_date_is_explicit : plan.harvest_end_date_is_explicit;
  return Boolean(explicit && !plan.isNew && !plan.seasonal_harvest && !isPerennialRow(plan, crop));
}

function getPlannedHarvestReadOnlyReason(
  plan: ActivityDatePlan & HarvestStartPlan, field: PlannedHarvestField, crop?: Crop,
): DateReadOnlyReason | null {
  const dates = recordedHarvestComparison(plan, field === 'harvest_date' ? 'harvestStart' : 'harvestEnd');
  if (dates.planned && isFixedHarvestDate(plan, field, crop)) {
    return field === 'harvest_date' ? 'fixedHarvestDate' : 'fixedHarvestEndDate';
  }
  const calculated = dates.planned ? 'calculated' : 'noPlannedHarvest';
  if (field === 'harvest_end_date' || plan.carried_over || plan.seasonal_harvest || isPerennialRow(plan, crop)) {
    return calculated;
  }
  const lock = getHarvestStartLock(plan, crop);
  // A history row has only actual dates; its reason points to them (#2659).
  const isHistory = !dates.planned && !plan.planting_date && (dates.actual || lock === 'recordedFieldStart');
  return isHistory || (lock === 'missingGrowthDuration' && dates.planned) ? calculated : lock;
}

/** Whether the row's planned harvest start and planting date move together (#3212). */
export const isHarvestStartLinked = (plan: ActivityDatePlan & HarvestStartPlan, crop?: Crop): boolean => (
  getPlannedHarvestReadOnlyReason(plan, 'harvest_date', crop) === null
);

/** The row with the harvest its planting date or fixed harvest start leads to, for an edit that is not saved yet (#3212, #3370). */
export function withLinkedHarvestDates<T extends ActivityDatePlan & HarvestStartPlan>(plan: T, crop?: Crop): T {
  const fixedStart = plan.harvest_date_is_explicit && !plan.isNew ? toIsoDateString(plan.harvest_date) : null;
  if (fixedStart && parseIsoDate(fixedStart)) {
    if (!crop || plan.harvest_end_date_is_explicit || plan.carried_over || plan.seasonal_harvest || isPerennialRow(plan, crop)) {
      return plan;
    }
    return { ...plan, harvest_end_date: getHarvestEndFromHarvestStart(fixedStart, plan, crop) };
  }
  const planting = toIsoDateString(plan.planting_date);
  if (!planting || !parseIsoDate(planting) || !isHarvestStartLinked(plan, crop)) return plan;
  const { harvest_date, harvest_end_date } = getHarvestDatesFromPlantingDate(planting, plan, crop);
  return {
    ...plan, harvest_date, ...(plan.harvest_end_date_is_explicit && !plan.isNew ? {} : { harvest_end_date }),
  };
}

export type MissingPlannedHarvestReason =
  | 'noPlannedPlantingDate'
  | 'missingGrowthDuration'
  | 'missingHarvestDuration'
  | 'missingGrowthAndHarvestDuration';

export function getMissingPlannedHarvestReason(
  plan: Pick<PlantingPlan, 'planting_date' | 'growing_method' | 'cultivation_type'>,
  field: 'harvest_date' | 'harvest_end_date',
  crop?: Crop,
): MissingPlannedHarvestReason {
  // A history row has only actual dates: nothing to calculate a planned harvest from (#2698).
  if (!plan.planting_date) return 'noPlannedPlantingDate';
  // Effective values: a Sorte inheriting timing from the general Kultur has complete timing,
  // and the plan's growing method can supply what the crop lacks (#2912).
  const hasGrowthDuration = typeof planGrowthDuration(crop, plan.growing_method, plan.cultivation_type) === 'number';
  const hasHarvestDuration = typeof planCropDuration(crop, plan.growing_method, 'harvest_duration_days') === 'number';
  if (field === 'harvest_end_date') {
    if (!hasGrowthDuration && !hasHarvestDuration) return 'missingGrowthAndHarvestDuration';
    if (!hasHarvestDuration) return 'missingHarvestDuration';
  }
  return 'missingGrowthDuration';
}

export function getPlanDateReadOnlyReason(
  plan: ActivityDatePlan & HarvestStartPlan,
  field: PlantingPlanDateColumn,
  mode: PlantingPlanDateMode,
  hasActiveSeason: boolean,
  crop?: Crop,
  sowingColumnVisible = false,
): DateReadOnlyReason | null {
  const isDirect = isDirectSowingPlan(plan);
  // A direct sowing's date is shown once: under Sowing while that column is visible (#3208).
  // A carried-over plan keeps naming its originating season, which offers to go there.
  if (field === 'planting_date' && isDirect && sowingColumnVisible && (plan.isNew || !plan.carried_over)) {
    return 'directSowingUnderSowing';
  }
  const isHarvest = field === 'harvest_date' || field === 'harvest_end_date';
  if (plan.isNew && mode !== 'planned') {
    // A new row records its actual field start; its other actual dates follow once it exists (#2371).
    // A direct sowing's field start is its sowing, so either visible column takes it.
    if (field === 'planting_date' || (field === 'sowing_date' && isDirect)) return null;
    return field === 'sowing_date' && getPlanPropagationInfo(plan, crop).isPurchasedTransplant
      ? 'noOwnPropagation' : 'afterSaving';
  }
  if (mode === 'planned' || plan.isNew) {
    if (field === 'harvest_date' || field === 'harvest_end_date') return getPlannedHarvestReadOnlyReason(plan, field, crop);
    if (plan.carried_over) return 'originSeason';
    if (field === 'sowing_date') {
      const propagation = getPlanPropagationInfo(plan, crop);
      if (propagation.isPurchasedTransplant) return 'noOwnPropagation';
      if (propagation.isPreCultivation && (propagation.propagationDurationDays ?? 0) <= 0
        && !getExplicitPropagationStart(plan, crop)) {
        return 'missingPropagationDuration';
      }
    }
    return null;
  }

  if (isHarvest && (plan.carried_over || plan.seasonal_harvest || plan.harvest_actual_occurrences?.[0]?.year != null)) {
    return hasActiveSeason && plan.harvest_actual_occurrences?.length ? null : 'noHarvestOccurrence';
  }
  if (plan.carried_over) return 'originSeason';
  if (field === 'sowing_date' && getPlanPropagationInfo(plan, crop).isPurchasedTransplant) {
    return 'noOwnPropagation';
  }
  return null;
}

function occurrenceComparison(
  occurrence: HarvestActualOccurrence, activity: 'harvestStart' | 'harvestEnd',
): PlantingPlanDateComparison {
  const start = activity === 'harvestStart';
  return {
    activity,
    planned: start ? occurrence.planned_start_date : occurrence.planned_end_date,
    actual: start ? occurrence.actual_start_date : occurrence.actual_end_date,
    occurrenceYear: occurrence.year,
  };
}

function resolvedCultivationType(plan: ActivityDatePlan, crop?: Crop): string {
  const direct = plan.cultivation_type
    || getEffectiveCropValue(crop, 'cultivation_type')
    || plan.crop_cultivation_type
    || '';
  if (direct) return direct;
  const types = getEffectiveCropValue(crop, 'cultivation_types')
    || plan.crop_cultivation_types
    || [];
  if (types.includes('pre_cultivation')) return 'pre_cultivation';
  if (types.includes('direct_sowing')) return 'direct_sowing';
  return '';
}

/** Matches backend `recorded_field_start` in `farm/services/operational_dates.py`. */
function recordedFieldStartBasis(plan: ActivityDatePlan, crop?: Crop): HarvestEstimateBasis | null {
  if (!plan.actual_sowing_date && !plan.actual_transplanting_date) return null;
  const cultivation = resolvedCultivationType(plan, crop);
  if (cultivation === 'direct_sowing') {
    return plan.actual_sowing_date ? { activity: 'sowing', date: plan.actual_sowing_date } : null;
  }
  if (cultivation === 'pre_cultivation' || cultivation === 'purchased_transplant') {
    return plan.actual_transplanting_date ? { activity: 'transplanting', date: plan.actual_transplanting_date } : null;
  }
  if (plan.actual_sowing_date) return { activity: 'sowing', date: plan.actual_sowing_date };
  if (plan.actual_transplanting_date) return { activity: 'transplanting', date: plan.actual_transplanting_date };
  return null;
}

/**
 * The cultivation type whose growth duration the plan lacks while its expected
 * harvest start is calculated with the other type's (#3500); null when there is
 * nothing to tell. As `missing_growth_duration_type` in
 * `farm/services/growing_methods.py`; `growth_duration_types.json` pins both.
 */
export function missingGrowthDurationType(
  plan: ActivityDatePlan & HarvestStartPlan, crop: Crop | undefined,
): CultivationType | null {
  // A copy that is not saved yet does not keep the fixed date of its source.
  if ((plan.harvest_date_is_explicit && !plan.isNew) || plan.actual_harvest_start_date) return null;
  if (isPerennialRow(plan, crop) && getEffectiveCropValue(crop, 'annual_harvest_window')) return null;
  const planted = toIsoDateString(plan.planting_date) ?? recordedFieldStartBasis(plan, crop)?.date;
  if (!planted || !parseIsoDate(planted)) return null;
  return cropGrowthDurationGap(crop, plan.growing_method, plan.cultivation_type);
}

/**
 * Derive the single recorded date that backend `operational_dates` / `_with_recorded_harvest`
 * calculated `estimate` from. Returns `null` when no single recorded date explains the
 * estimate (e.g. an expected harvest start capped by a recorded harvest end), so the UI
 * never names a wrong basis (#2770).
 */
function resolveHarvestEstimateBasis(
  plan: ActivityDatePlan,
  activity: 'harvestStart' | 'harvestEnd',
  estimate: string,
  crop?: Crop,
): HarvestEstimateBasis | null {
  const plannedStart = toIsoDateString(plan.planting_date);
  const fieldStart = recordedFieldStartBasis(plan, crop);
  if (!plannedStart && !fieldStart) return null;
  const hasShiftedFieldStart = Boolean(fieldStart && fieldStart.date !== plannedStart);

  if (activity === 'harvestStart') {
    // `_with_recorded_harvest` caps an unrecorded harvest start at `max(start, recorded_end)`
    // whenever the estimate would exceed `recorded_harvest_end_date`.
    if (plan.recorded_harvest_end_date && estimate >= plan.recorded_harvest_end_date) {
      return null;
    }
    return hasShiftedFieldStart ? fieldStart : null;
  }

  const plannedHarvestStart = toIsoDateString(plan.harvest_date);
  const plannedHarvestEnd = toIsoDateString(plan.harvest_end_date);
  if (plan.actual_harvest_start_date) {
    // `_with_recorded_harvest` shifts harvest end from `actual_harvest_start_date` when both
    // pre-recorded harvest start and end existed (planned pair or history-row crop timing).
    const shiftedFromHarvestStart = plannedStart
      ? Boolean(plannedHarvestStart && plannedHarvestEnd)
      : (!plannedHarvestStart && !plannedHarvestEnd);
    return shiftedFromHarvestStart && estimate >= plan.actual_harvest_start_date
      ? { activity: 'harvestStart', date: plan.actual_harvest_start_date }
      : null;
  }
  return hasShiftedFieldStart ? fieldStart : null;
}

/** The operational harvest estimate where it differs from what the row already shows. */
function withHarvestEstimate(
  plan: ActivityDatePlan, dates: PlantingPlanDateComparison, crop?: Crop,
): PlantingPlanDateComparison {
  if (plan.seasonal_harvest || dates.plannedDates || dates.actual) return dates;
  const estimate = dates.activity === 'harvestStart'
    ? plan.operational_harvest_start_date : plan.operational_harvest_end_date;
  if (!estimate || estimate === dates.planned) return dates;
  const estimateBasis = resolveHarvestEstimateBasis(
    plan, dates.activity as 'harvestStart' | 'harvestEnd', estimate, crop,
  );
  return estimateBasis ? { ...dates, estimate, estimateBasis } : { ...dates, estimate };
}

function harvestComparison(
  plan: ActivityDatePlan, activity: 'harvestStart' | 'harvestEnd', crop?: Crop,
): PlantingPlanDateComparison {
  return withHarvestEstimate(plan, recordedHarvestComparison(plan, activity), crop);
}

function recordedHarvestComparison(
  plan: ActivityDatePlan, activity: 'harvestStart' | 'harvestEnd',
): PlantingPlanDateComparison {
  const isStart = activity === 'harvestStart';
  const harvest = plan.seasonal_harvest;
  const occurrences = plan.harvest_actual_occurrences;
  if (occurrences?.length) {
    const dates = occurrenceComparison(occurrences[0], activity);
    if (!harvest && !plan.carried_over && dates.occurrenceYear === null) {
      return {
        activity, planned: toIsoDateString(isStart ? plan.harvest_date : plan.harvest_end_date), actual: dates.actual,
      };
    }
    return harvest ? {
      ...dates,
      plannedDates: occurrences.map(occurrence => occurrenceComparison(occurrence, activity).planned)
        .filter((value): value is string => value !== null),
    } : dates;
  }
  if (plan.carried_over && occurrences?.length === 0 && !harvest) {
    return { activity, planned: null, actual: null };
  }
  if (harvest) {
    const plannedDates = harvest.periods.map(period => isStart ? period.start_date : period.end_date);
    return {
      activity,
      planned: plannedDates[0] ?? null,
      plannedDates,
      actual: isStart ? harvest.actual_start_date : harvest.actual_end_date,
    };
  }
  return {
    activity,
    planned: toIsoDateString(isStart ? plan.harvest_date : plan.harvest_end_date),
    actual: plan[ACTUAL_DATE_FIELDS[activity]] ?? null,
  };
}

export function getPlanActivityDates(plan: ActivityDatePlan, crop?: Crop): PlantingPlanDateComparison[] {
  const schedule = getPlanSowingSchedule(plan, crop);
  const propagation = getPlanPropagationInfo(plan, crop);
  const planned = {
    propagation: propagation.isPreCultivation ? schedule?.sowingDate : null,
    sowing: propagation.isPreCultivation ? plan.planned_sowing_date : schedule?.sowingDate,
    transplanting: propagation.isPreCultivation || propagation.isPurchasedTransplant
      ? plan.planting_date : null,
  };

  return (Object.keys(ACTUAL_DATE_FIELDS) as PlantingPlanActivity[]).map(activity => (
    activity === 'harvestStart' || activity === 'harvestEnd'
      ? harvestComparison(plan, activity, crop)
      : {
        activity,
        planned: toIsoDateString(planned[activity]),
        actual: plan[ACTUAL_DATE_FIELDS[activity]] ?? null,
      }
  ));
}

export function getDetailHarvestDates(
  plan: ActivityDatePlan, season?: Season, occurrence?: HarvestActualOccurrence,
): PlantingPlanDateComparison[] {
  if (occurrence) return [occurrenceComparison(occurrence, 'harvestStart'), occurrenceComparison(occurrence, 'harvestEnd')];
  const start = harvestComparison(plan, 'harvestStart');
  const end = harvestComparison(plan, 'harvestEnd');
  if (!season || plan.seasonal_harvest) return [start, end];

  const first = start.planned ?? end.planned;
  const last = end.planned ?? start.planned;
  const intersects = first && last && first <= season.end_date && last >= season.start_date;
  return [start, end].map(dates => ({
    ...dates,
    planned: intersects && dates.planned
      ? (dates.planned < season.start_date ? season.start_date
        : dates.planned > season.end_date ? season.end_date : dates.planned)
      : null,
    actual: dates.actual && dates.actual >= season.start_date && dates.actual <= season.end_date
      ? dates.actual : null,
  }));
}

/**
 * The activity the planting-date column plans. This existing column also
 * carries the planned bed start for direct sowing.
 */
export function plantingDateActivity(
  plan: Parameters<typeof getPlanPropagationInfo>[0],
  crop?: Crop,
): 'sowing' | 'transplanting' {
  const propagation = getPlanPropagationInfo(plan, crop);
  return propagation.isPreCultivation || propagation.isPurchasedTransplant ? 'transplanting' : 'sowing';
}

export function getPlanColumnDates(
  plan: PlantingPlan,
  field: PlantingPlanDateColumn,
  crop?: Crop,
): PlantingPlanDateComparison {
  if (field === 'harvest_date') {
    return harvestComparison(plan, 'harvestStart', crop);
  }
  if (field === 'harvest_end_date') {
    return harvestComparison(plan, 'harvestEnd', crop);
  }

  if (field === 'planting_date') {
    const activity = plantingDateActivity(plan, crop);
    return { activity, planned: toIsoDateString(plan.planting_date), actual: plan[ACTUAL_DATE_FIELDS[activity]] ?? null };
  }
  const propagation = getPlanPropagationInfo(plan, crop);
  const activity = propagation.isPreCultivation ? 'propagation' : 'sowing';
  return {
    activity,
    planned: getPlanSowingSchedule(plan, crop)?.sowingDate ?? null,
    actual: plan[ACTUAL_DATE_FIELDS[activity]] ?? null,
  };
}

/** An actual field start as the date field of the plan's establishment activity (#2371). */
export function actualFieldStartFields(
  plan: Parameters<typeof plantingDateActivity>[0],
  crop: Crop | undefined,
  value: string | null | undefined,
): Partial<PlantingPlanActualDates> {
  return value ? { [ACTUAL_DATE_FIELDS[plantingDateActivity(plan, crop)]]: value } : {};
}

/** The actual field start a row carries before it is saved (#2371), as an API payload. */
export function actualFieldStartPayload(
  plan: PlantingPlan & { actual_field_start_draft?: string | null },
  crop?: Crop,
): Partial<PlantingPlanActualDates> {
  return actualFieldStartFields(plan, crop, plan.actual_field_start_draft);
}

/**
 * Whether a planned start that the season rejects can be offered as the
 * recorded one (#2772): it lies before the season and not in the future.
 * A date after the season, or a future date before it, stays a plain season
 * error because it cannot already have happened.
 */
export function isRecordablePlannedStart(
  plannedIso: string | null | undefined,
  seasonStartIso: string | null | undefined,
  todayIso: string,
): boolean {
  return Boolean(plannedIso && seasonStartIso && plannedIso < seasonStartIso && plannedIso <= todayIso);
}

/** An actual date records what happened, so the user's calendar must have reached it (#3205). */
export function isFutureActualDate(iso: string | null | undefined, todayIso: string): boolean {
  return Boolean(iso && iso > todayIso);
}

interface LinkedPlannedDates {
  planting_date?: string;
  sowing_date?: string;
  harvest_date?: string;
  planned_propagation_start_date?: string;
}

/**
 * The planned dates an entered one leads to: the linked sowing, planting and
 * harvest start (#3212). An explicit propagation start is planned on its own.
 * The column must be editable in the Planned view.
 */
export function plannedDatesFromColumn(
  plan: PlantingPlan & HarvestStartPlan, field: 'sowing_date' | 'planting_date' | 'harvest_date', value: string, crop?: Crop,
): LinkedPlannedDates {
  if (field === 'harvest_date') {
    const planting = getPlantingDateFromHarvestStart(value, plan, crop);
    return { ...(planting ? linkedFieldStartDates(plan, 'planting_date', planting, crop) : {}), harvest_date: value };
  }
  const dates = linkedFieldStartDates(plan, field, value, crop);
  const harvest = dates.planting_date && isHarvestStartLinked(plan, crop)
    ? getHarvestDatesFromPlantingDate(dates.planting_date, plan, crop).harvest_date : null;
  return harvest ? { ...dates, harvest_date: harvest } : dates;
}

function linkedFieldStartDates(
  plan: PlantingPlan, field: 'sowing_date' | 'planting_date', value: string, crop?: Crop,
): LinkedPlannedDates {
  if (getExplicitPropagationStart(plan, crop)) {
    // The sowing cell reads the stored start, so that moves along with the typed value.
    return field === 'sowing_date'
      ? { sowing_date: value, planned_propagation_start_date: value } : { planting_date: value };
  }
  if (field === 'sowing_date') {
    return { planting_date: getPlantingDateFromSowingDate(value, plan, crop), sowing_date: value };
  }
  const sowing = getPlanSowingSchedule({ ...plan, planting_date: value }, crop)?.sowingDate;
  return { planting_date: value, ...(sowing ? { sowing_date: sowing } : {}) };
}

export function displayedPlanDate(dates: PlantingPlanDateComparison, mode: PlantingPlanDateMode): string | null {
  if (mode === 'planned') return dates.planned;
  if (mode === 'actual') return dates.actual;
  return dates.actual ?? dates.estimate ?? dates.planned;
}

export function displayedPlanDates(dates: PlantingPlanDateComparison, mode: PlantingPlanDateMode): string[] {
  if (dates.plannedDates && (mode === 'planned' || (mode === 'combined' && !dates.actual))) {
    return dates.plannedDates;
  }
  const date = displayedPlanDate(dates, mode);
  return date ? [date] : [];
}

export function planDateDeviation(dates: PlantingPlanDateComparison): number | null {
  if ((dates.plannedDates?.length ?? 0) > 1) return null;
  const plan = parseIsoDate(dates.planned);
  const actual = parseIsoDate(dates.actual);
  return plan && actual ? (actual.getTime() - plan.getTime()) / 86_400_000 : null;
}

/**
 * Whether the plan/actual comparison tells more than the date the cell shows
 * (#2373): an expected harvest, or a recorded date that differs from the plan
 * or has none. Equal dates, or a plan without a recorded date, add nothing
 * and get no tooltip. `shown` is the side the cell displays.
 */
export function hasInformativeDateComparison(
  dates: PlantingPlanDateComparison,
  shown: 'planned' | 'actual',
): boolean {
  if (dates.estimate) return true;
  if (!dates.actual) return false;
  const deviation = planDateDeviation(dates);
  if (shown === 'planned') return deviation !== 0;
  const hasPlan = Boolean(dates.planned) || (dates.plannedDates?.length ?? 0) > 0;
  return hasPlan && deviation !== 0;
}

/**
 * Whether a Planned-mode cell has no planned date although the same activity
 * has an actual date, as for imported history rows (#2659). The date stays
 * hidden in Planned mode (#2371); the cell only points to it.
 */
export function hasOnlyActualDate(dates: PlantingPlanDateComparison): boolean {
  return !dates.planned && !dates.plannedDates?.length && Boolean(dates.actual);
}

/**
 * Planned-mode hint for a cell without a planned date but with an actual one.
 * A cell the cultivation type makes not applicable (no own propagation) keeps
 * its not-applicable state and gets no hint (#2659).
 */
export function showsActualOnlyHint(dates: PlantingPlanDateComparison, readOnlyReason: DateReadOnlyReason | null): boolean {
  return hasOnlyActualDate(dates) && readOnlyReason !== 'noOwnPropagation' && readOnlyReason !== 'missingPropagationDuration';
}

export function planDateDeviationLabel(dates: PlantingPlanDateComparison, t: TFunction): string | undefined {
  const deviation = planDateDeviation(dates);
  if (deviation === null) return undefined;
  if (deviation === 0) return t('plantingPlans:actualDates.same');
  return deviation < 0
    ? t('plantingPlans:actualDates.early', { count: -deviation })
    : t('plantingPlans:actualDates.late', { count: deviation });
}

/** An actual field start typed into a new plan's editor and not yet confirmed there. */
export interface PendingActualStart {
  field: 'sowing_date' | 'planting_date';
  /** Null for an emptied editor. */
  value: string | null;
  refusal?: 'invalid' | 'future';
}

/**
 * The editor only hands a date to the row on Enter, Tab or leaving it for another cell.
 * Focus that left through the date-view menu never does, so the row save reads it here (#3252).
 */
export function readPendingActualStart(
  drafts: ActualPlanDateDrafts, rowId: GridRowId, language: string,
): PendingActualStart | null {
  for (const field of ['sowing_date', 'planting_date'] as const) {
    const text = drafts.get(buildDialogEditCellKey(rowId, field))?.text;
    if (text === undefined) continue;
    const value = toIsoDateString(parseEditableDateText(text, language));
    if (text.trim() && !value) return { field, value: null, refusal: 'invalid' };
    return isFutureActualDate(value, formatDateToAPI(new Date()))
      ? { field, value, refusal: 'future' } : { field, value };
  }
  return null;
}
