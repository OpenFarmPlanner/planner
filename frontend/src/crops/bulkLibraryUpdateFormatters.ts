import type { TFunction } from 'i18next';
import type { BulkLibraryFieldChange, BulkLibraryFieldGroup } from '../api/types';
import { formatCropDetailRange } from './cropDetailFormatters';
import {
  formatMetersRangeAsCentimeters,
  formatPublicCropValueInFormUnits,
  getPublicCropFormUnitFieldLabel,
  isEmptyPublicValue,
} from '../crop-library/components/publicCropLibrary/formatters';

const LOGICAL_GROUP_LABEL_KEYS: Record<string, string> = {
  cultivation: 'library.bulkUpdate.groups.cultivation',
  germination_temperature_optimal: 'library.bulkUpdate.groups.germination_temperature_optimal',
  germination_days: 'library.bulkUpdate.groups.germination_days',
  stratification_days: 'library.bulkUpdate.groups.stratification_days',
  stratification_temperature: 'library.bulkUpdate.groups.stratification_temperature',
  sowing_depth: 'library.bulkUpdate.groups.sowing_depth',
  seed_rate: 'library.bulkUpdate.groups.seed_rate',
  seeding_requirement: 'library.bulkUpdate.groups.seeding_requirement',
};

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function findFieldValue(
  changes: readonly BulkLibraryFieldChange[],
  field: string,
  side: 'local' | 'public',
): unknown {
  const match = changes.find((change) => change.field === field);
  if (!match) return null;
  return side === 'local' ? match.local_value : match.public_value;
}

/** Localized label for one logical field group (single field or inseparable group). */
export function getBulkLibraryGroupLabel(group: BulkLibraryFieldGroup, t: TFunction<'crops'>): string {
  const groupKey = LOGICAL_GROUP_LABEL_KEYS[group.group];
  if (groupKey) {
    return t(groupKey);
  }
  return getPublicCropFormUnitFieldLabel(group.fields[0] ?? group.group, t);
}

/** Formats one side (local or library) of a logical field group in form units and active locale. */
export function formatBulkLibraryGroupValue(
  group: BulkLibraryFieldGroup,
  side: 'local' | 'public',
  t: TFunction<'crops'>,
  locale: string,
): string {
  const emptyLabel = t('library.publishWizard.comparison.empty');
  const read = (field: string) => findFieldValue(group.changes, field, side);

  if (group.changes.length === 1) {
    const change = group.changes[0];
    return formatPublicCropValueInFormUnits(
      change.field,
      side === 'local' ? change.local_value : change.public_value,
      t,
      locale,
    );
  }

  switch (group.group) {
    case 'sowing_depth': {
      const lower = toNumberOrNull(read('sowing_depth_m'));
      const upper = toNumberOrNull(read('sowing_depth_max_m'));
      if (lower === null && upper === null) return emptyLabel;
      return formatMetersRangeAsCentimeters(lower, upper, locale, t) || emptyLabel;
    }
    case 'germination_temperature_optimal': {
      const lower = toNumberOrNull(read('germination_temperature_optimal_min_c'));
      const upper = toNumberOrNull(read('germination_temperature_optimal_max_c'));
      if (lower === null && upper === null) return emptyLabel;
      return formatCropDetailRange(lower, upper, 'celsius', t, locale) || emptyLabel;
    }
    case 'germination_days': {
      const lower = toNumberOrNull(read('germination_days_min'));
      const upper = toNumberOrNull(read('germination_days_max'));
      if (lower === null && upper === null) return emptyLabel;
      return formatCropDetailRange(lower, upper, 'days', t, locale) || emptyLabel;
    }
    case 'stratification_days': {
      const lower = toNumberOrNull(read('stratification_days_min'));
      const upper = toNumberOrNull(read('stratification_days_max'));
      if (lower === null && upper === null) return emptyLabel;
      return formatCropDetailRange(lower, upper, 'days', t, locale) || emptyLabel;
    }
    case 'stratification_temperature': {
      const lower = toNumberOrNull(read('stratification_temperature_min_c'));
      const upper = toNumberOrNull(read('stratification_temperature_max_c'));
      if (lower === null && upper === null) return emptyLabel;
      return formatCropDetailRange(lower, upper, 'celsius', t, locale) || emptyLabel;
    }
    case 'cultivation': {
      const types = read('cultivation_types');
      if (!isEmptyPublicValue(types)) {
        return formatPublicCropValueInFormUnits('cultivation_types', types, t, locale);
      }
      const single = read('cultivation_type');
      return isEmptyPublicValue(single)
        ? emptyLabel
        : formatPublicCropValueInFormUnits('cultivation_type', single, t, locale);
    }
    case 'seed_rate': {
      const byCultivation = read('seed_rate_by_cultivation');
      if (!isEmptyPublicValue(byCultivation)) {
        return formatPublicCropValueInFormUnits('seed_rate_by_cultivation', byCultivation, t, locale);
      }
      const val = read('seed_rate_value');
      const unit = read('seed_rate_unit');
      if (isEmptyPublicValue(val)) return emptyLabel;
      const formattedVal = formatPublicCropValueInFormUnits('seed_rate_value', val, t, locale);
      const formattedUnit = isEmptyPublicValue(unit)
        ? ''
        : formatPublicCropValueInFormUnits('seed_rate_unit', unit, t, locale);
      return formattedUnit ? `${formattedVal} ${formattedUnit}` : formattedVal;
    }
    case 'seeding_requirement': {
      const val = read('seeding_requirement');
      const reqType = read('seeding_requirement_type');
      if (isEmptyPublicValue(val)) return emptyLabel;
      const formattedVal = formatPublicCropValueInFormUnits('seeding_requirement', val, t, locale);
      const formattedType = isEmptyPublicValue(reqType)
        ? ''
        : formatPublicCropValueInFormUnits('seeding_requirement_type', reqType, t, locale);
      return formattedType ? `${formattedVal} (${formattedType})` : formattedVal;
    }
    default: {
      const parts = group.changes
        .map((change) => {
          const val = side === 'local' ? change.local_value : change.public_value;
          if (isEmptyPublicValue(val)) return null;
          return `${getPublicCropFormUnitFieldLabel(change.field, t)}: ${formatPublicCropValueInFormUnits(change.field, val, t, locale)}`;
        })
        .filter((part): part is string => part !== null);
      return parts.length > 0 ? parts.join(' · ') : emptyLabel;
    }
  }
}
