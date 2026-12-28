import type { TFunction } from 'i18next';
import { PARCEL_ROTATION_COLUMN_FIELD } from '../rotation/parcelRotationColumn';
import { PLANNED_PLANT_COUNT_FIELD } from './plantingPlanHierarchyRows';
import {
  CULTIVATION_ENVIRONMENT_COLUMN_FIELD,
  INLINE_SITE_CONDITION_FIELDS,
} from './siteConditions';
import type { HierarchyRow } from './types';

/**
 * Single source of truth for every locked cell reason in the Growing Areas
 * table (`FieldsBedsHierarchy`). Returning null means the cell is editable
 * (or opens its own notes drawer).
 */
export function resolveHierarchyCellLockReason(
  row: HierarchyRow,
  field: string,
  canEdit: boolean,
  t: TFunction,
): string | null {
  if (row.type === 'plantingPlan') {
    return t('hierarchy:lockedCellReasons.plantingPlanRow');
  }
  if (field === 'notes') {
    return null;
  }
  if (!canEdit) {
    return t('hierarchy:lockedCellReasons.projectReadOnly');
  }
  if (field === 'area_sqm') {
    return t('hierarchy:tooltips.calculatedArea');
  }
  if (field === PLANNED_PLANT_COUNT_FIELD) {
    return t('hierarchy:lockedCellReasons.plannedPlantCount');
  }
  if (field === PARCEL_ROTATION_COLUMN_FIELD) {
    return row.type === 'field'
      ? t('hierarchy:lockedCellReasons.rotationGroupField')
      : t('hierarchy:lockedCellReasons.rotationGroupOther');
  }
  if (field === CULTIVATION_ENVIRONMENT_COLUMN_FIELD) {
    if (row.type === 'location') {
      return t('hierarchy:lockedCellReasons.cultivationEnvironmentLocation');
    }
    if (row.type === 'bed') {
      return t('hierarchy:lockedCellReasons.cultivationEnvironmentBed');
    }
    if (row.isNew) {
      return t('hierarchy:lockedCellReasons.availableAfterSaving');
    }
    return null;
  }
  if ((INLINE_SITE_CONDITION_FIELDS as readonly string[]).includes(field)) {
    return row.isNew ? t('hierarchy:lockedCellReasons.availableAfterSaving') : null;
  }
  return null;
}
