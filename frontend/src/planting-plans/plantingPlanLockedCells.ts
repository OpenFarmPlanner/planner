import type { TFunction } from 'i18next';
import type { UnitSystem } from '../utils/measurementConversion';
import type { Crop, PlantingPlan } from '../api/types';
import { isIndividualPlacement } from '../pages/individualPlantGeometry';
import { isDirectAreaPlacement } from './cropLayoutPlacement';
import { hasExplicitRows } from './explicitRows';
import { hasEarlyRecordedOccupancy } from '../pages/plantingPlansUtils';
import {
  getPlanDateReadOnlyReason,
  PLANTING_PLAN_DATE_COLUMNS,
  type DateReadOnlyReason,
  type HarvestStartLock,
  type PlantingPlanDateColumn,
  type PlantingPlanDateMode,
  type PlannedHarvestField,
} from './plantingPlanActualDates';

export type PlantingPlanLockRow = Partial<PlantingPlan> & {
  id?: number;
  isNew?: boolean;
  carried_over?: boolean;
  origin_season_label?: string | null;
};

export interface ResolvePlantingPlanCellLockOptions {
  row: PlantingPlanLockRow;
  field: string;
  t: TFunction;
  dateMode: PlantingPlanDateMode;
  hasActiveSeason: boolean;
  /** Names the length column in the units of the project; metric when omitted. */
  unitSystem?: UnitSystem;
  crop?: Crop;
  /** Whether the Sowing column is shown, which then holds a direct sowing's date (#3208). */
  sowingColumnVisible?: boolean;
  hasPlannedHarvestDate: (row: PlantingPlanLockRow, field: 'harvest_date' | 'harvest_end_date') => boolean;
  hasActualHarvestDate: (row: PlantingPlanLockRow, field: 'harvest_date' | 'harvest_end_date') => boolean;
  getPlannedHarvestDatesCount: (row: PlantingPlanLockRow, field: 'harvest_date' | 'harvest_end_date') => number | null;
  getMissingHarvestReasonText: (row: PlantingPlanLockRow, field: 'harvest_date' | 'harvest_end_date') => string;
  getBedMetresReadOnlyReason: (row: PlantingPlanLockRow) => string | null;
  getExpectedHarvestReasonText: (row: PlantingPlanLockRow) => string | null;
}

export interface PlantingPlanCellLockDetail {
  reason: string;
  originSeasonAction: boolean;
  /** The fixed harvest date the user can have calculated again here (#3371). */
  releaseField?: PlannedHarvestField;
}

export const PLANTING_PLAN_SUMMARY_LOCKED_FIELDS = new Set([
  'planting_pattern',
  'season_status',
  'expected_harvest',
  'actual_harvest',
  'crop_loss_count',
]);

const HARVEST_START_LOCKS: readonly string[] = [
  'noCrop', 'missingGrowthDuration', 'fixedHarvestDate', 'recordedFieldStart',
] satisfies HarvestStartLock[];
const isHarvestStartLock = (code: string): code is HarvestStartLock => HARVEST_START_LOCKS.includes(code);

/** Why the harvest start cannot be entered, in the table and in the plan form (#3212). */
export function harvestStartLockText(lock: HarvestStartLock, t: TFunction): string {
  switch (lock) {
    case 'noCrop': return t('fields:individualPlants.chooseCropFirst');
    case 'missingGrowthDuration': return t('plantingPlans:tooltips.missingGrowthDuration');
    case 'fixedHarvestDate': return t('plantingPlans:tooltips.fixedHarvestDate');
    case 'recordedFieldStart': return t('plantingPlans:tooltips.recordedFieldStart');
  }
}

/** Why the row count is read-only, and why it is missing when the plan has none (#3210). */
export function getRowCountLockReason(row: PlantingPlanLockRow, t: TFunction): string {
  if (isIndividualPlacement(row as Pick<PlantingPlan, 'placement_mode' | 'parcel' | 'site'>)) {
    return t('plantingPlans:lockedCellReasons.individualRows');
  }
  const change = row.layout ? null : t('plantingPlans:lockedCellReasons.rowsInDetails');
  if (row.row_count) return change ?? t('plantingPlans:lockedCellReasons.rowsInGraphic');
  return [t('plantingPlans:lockedCellReasons.noRows'), change].filter(Boolean).join(' ');
}

export function getCarriedOverCellReason(row: PlantingPlanLockRow, t: TFunction): string {
  if (row.origin_season_label) {
    return t(
      hasEarlyRecordedOccupancy(row as PlantingPlan)
        ? 'plantingPlans:carriedOver.editInOriginSeasonOther'
        : 'plantingPlans:carriedOver.editInOriginSeason',
      { season: row.origin_season_label },
    );
  }
  return t('plantingPlans:carriedOver.editInOriginSeasonUnknown');
}

function getDateReasonDetail(
  code: DateReadOnlyReason,
  dateField: PlantingPlanDateColumn,
  options: ResolvePlantingPlanCellLockOptions,
): PlantingPlanCellLockDetail {
  const { row, t } = options;
  if (code === 'originSeason') {
    return { reason: getCarriedOverCellReason(row, t), originSeasonAction: true };
  }
  if (code === 'noPlannedHarvest') {
    const harvestField = dateField as 'harvest_date' | 'harvest_end_date';
    if (options.hasActualHarvestDate(row, harvestField)) {
      return {
        reason: t('plantingPlans:actualDates.readOnlyReasons.noPlannedHarvestActualOnly', {
          actual: t('plantingPlans:actualDates.displayModes.actual'),
          combined: t('plantingPlans:actualDates.displayModes.combined'),
        }),
        originSeasonAction: false,
      };
    }
    const plannedDatesCount = options.getPlannedHarvestDatesCount(row, harvestField);
    if (plannedDatesCount !== null) {
      return {
        reason: t(
          plannedDatesCount > 0
            ? 'plantingPlans:actualDates.readOnlyReasons.calculated'
            : 'plantingPlans:actualDates.readOnlyReasons.noHarvestOccurrence',
        ),
        originSeasonAction: false,
      };
    }
    return {
      reason: options.getMissingHarvestReasonText(row, harvestField),
      originSeasonAction: false,
    };
  }
  if (code === 'noOwnPropagation' || code === 'missingPropagationDuration' || code === 'directSowingUnderSowing') {
    return { reason: t(`plantingPlans:tooltips.${code}`), originSeasonAction: false };
  }
  if (code === 'fixedHarvestDate' || code === 'fixedHarvestEndDate') {
    // A carried-over plan is changed in its originating season only.
    return {
      reason: t(`plantingPlans:tooltips.${code}`),
      originSeasonAction: false,
      ...(row.carried_over ? {} : { releaseField: dateField as PlannedHarvestField }),
    };
  }
  if (isHarvestStartLock(code)) {
    return { reason: harvestStartLockText(code, t), originSeasonAction: false };
  }
  return {
    reason: t(`plantingPlans:actualDates.readOnlyReasons.${code}`),
    originSeasonAction: false,
  };
}

/**
 * Single source of truth for every locked cell reason in the Planting Plans
 * table. Never returns a generic fallback or boolean `true` without text.
 */
export function resolvePlantingPlanCellLock(
  options: ResolvePlantingPlanCellLockOptions,
): PlantingPlanCellLockDetail | null {
  const { row, field, t } = options;
  if (field === 'notes' || field === 'rowEditActions') {
    return null;
  }

  if (PLANTING_PLAN_DATE_COLUMNS.includes(field as PlantingPlanDateColumn)) {
    const dateField = field as PlantingPlanDateColumn;
    const code = getPlanDateReadOnlyReason(
      row as Parameters<typeof getPlanDateReadOnlyReason>[0],
      dateField,
      options.dateMode,
      options.hasActiveSeason,
      options.crop,
      options.sowingColumnVisible,
    );
    return code === null ? null : getDateReasonDetail(code, dateField, options);
  }

  if (field === 'planting_pattern') {
    return { reason: t('plantingPlans:lockedCellReasons.plantingPattern'), originSeasonAction: false };
  }
  if (field === 'season_status') {
    return { reason: t('plantingPlans:lockedCellReasons.seasonStatus'), originSeasonAction: false };
  }
  if (field === 'expected_harvest') {
    return {
      reason: options.getExpectedHarvestReasonText(row) || t('plantingPlans:lockedCellReasons.expectedHarvest'),
      originSeasonAction: false,
    };
  }
  if (field === 'actual_harvest') {
    return { reason: t('plantingPlans:lockedCellReasons.actualHarvest'), originSeasonAction: false };
  }
  if (field === 'crop_loss_count') {
    return { reason: t('plantingPlans:lockedCellReasons.cropLosses'), originSeasonAction: false };
  }

  if (field === 'row_count' && !(row.carried_over && row.row_count)) {
    return { reason: getRowCountLockReason(row, t), originSeasonAction: false };
  }

  if (row.carried_over) {
    return { reason: getCarriedOverCellReason(row, t), originSeasonAction: true };
  }

  if (isDirectAreaPlacement(row as Pick<PlantingPlan, 'placement_mode' | 'parcel' | 'site'>)) {
    if (field === 'bed') {
      return { reason: t('plantingPlans:lockedCellReasons.directAreaInGraphic'), originSeasonAction: false };
    }
    if (row.layout && (field === 'area_m2' || field === 'plants_count' || field === 'bed_metres')) {
      return { reason: t(options.unitSystem === 'us_customary'
        ? 'plantingPlans:lockedCellReasons.directAreaValuesInGraphicFeet'
        : 'plantingPlans:lockedCellReasons.directAreaValuesInGraphic'), originSeasonAction: false };
    }
  }

  if (isIndividualPlacement(row as Pick<PlantingPlan, 'placement_mode' | 'parcel' | 'site'>)) {
    if (field === 'area_m2') {
      return { reason: t('plantingPlans:lockedCellReasons.individualArea'), originSeasonAction: false };
    }
    if (field === 'bed_metres') {
      return { reason: t(options.unitSystem === 'us_customary'
        ? 'plantingPlans:lockedCellReasons.individualBedFeet'
        : 'plantingPlans:lockedCellReasons.individualBedMetres'), originSeasonAction: false };
    }
    if (!row.isNew && field === 'bed') {
      return { reason: t('fields:individualPlants.editInGraphic'), originSeasonAction: false };
    }
  }

  if (field === 'plants_count' && hasExplicitRows(row as Pick<PlantingPlan, 'plant_count_method' | 'row_count' | 'row_length_m'>)) {
    return { reason: t('plantingPlans:rows.countFromRows'), originSeasonAction: false };
  }

  if (field === 'bed_metres') {
    const bedMetresReason = options.getBedMetresReadOnlyReason(row);
    if (bedMetresReason) {
      return { reason: bedMetresReason, originSeasonAction: false };
    }
  }

  return null;
}
