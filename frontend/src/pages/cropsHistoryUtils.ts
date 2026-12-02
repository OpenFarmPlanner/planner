import { formatSpecificProperties, type SpecificProperties } from '../crops/specificProperties';
import { isAxiosError } from 'axios';
import type { TFunction } from 'i18next';
import { extractApiErrorMessage } from '../api/errors';
import type { CropHistoryChange, CropHistoryEntry, CropTimingWindow } from '../api/types';
import { formatSiteHealthValue, normalizeLightRequirements } from '../crops/siteHealth';
import { getSeedTypeLabel } from '../crops/seedType';
import { TIMING_WINDOW_KINDS, formatTimingWindows, windowsOfKind } from '../crops/timingWindows';
import { getActiveFormattingLocale } from '../utils/numberLocalization';

export type HistoryScope = 'crop' | 'global' | 'project';

const OBJECT_TYPE_TRANSLATION_KEYS: Record<string, string> = {
  crop: 'history.objectTypes.crop',
  planting_plan: 'history.objectTypes.plantingPlan',
  crop_loss: 'plantingPlans:cropLosses.historyType',
  location: 'history.objectTypes.location',
  field: 'history.objectTypes.field',
  bed: 'history.objectTypes.bed',
  supplier: 'history.objectTypes.supplier',
  task: 'history.objectTypes.task',
  season: 'history.objectTypes.season',
  note_attachment: 'history.objectTypes.noteAttachment',
  media_file: 'history.objectTypes.mediaFile',
  seed_package: 'history.objectTypes.seedPackage',
  crop_companion: 'history.objectTypes.cropCompanion',
  project: 'history.objectTypes.project',
  crop_task_template: 'history.objectTypes.cropTaskTemplate',
  croptasktemplate: 'history.objectTypes.cropTaskTemplate',
  season_pattern: 'history.objectTypes.seasonPattern',
  seasonpattern: 'history.objectTypes.seasonPattern',
};

const ACTION_TRANSLATION_KEYS: Record<string, string> = {
  created: 'history.actions.created',
  updated: 'history.actions.updated',
  deleted: 'history.actions.deleted',
  restored: 'history.actions.restored',
};

const HISTORY_FIELD_LABEL_KEYS: Record<string, string> = {
  created: 'history.fieldLabels.created',
  name: 'form.name',
  variety: 'form.variety',
  notes: 'form.notes',
  loss_type: 'plantingPlans:cropLosses.type',
  cause: 'plantingPlans:cropLosses.cause',
  extent_value: 'plantingPlans:cropLosses.extent',
  extent_unit: 'plantingPlans:cropLosses.unit',
  seed_supplier: 'form.supplier',
  supplier_name: 'form.supplier',
  supplier_names: 'export.columns.supplierNames',
  crop_family: 'form.cropFamily',
  // Revisions store the plant-family reference under its attname.
  crop_family_id: 'form.cropFamily',
  crop_species_id: 'history.fieldLabels.cropSpecies',
  source_public_crop_id: 'history.fieldLabels.libraryLink',
  derived_from_public_crop_id: 'history.fieldLabels.libraryOrigin',
  seed_type: 'form.seedType',
  nutrient_demand: 'form.nutrientDemand',
  cultivation_type: 'form.cultivationType',
  cultivation_types: 'form.cultivationType',
  growth_duration_days: 'form.growthDurationDays',
  harvest_duration_days: 'form.harvestDurationDays',
  annual_harvest_window: 'annualHarvest.window',
  first_harvest_delay_years: 'annualHarvest.delay',
  propagation_duration_days: 'form.propagationDurationDays',
  germination_temperature_optimal_min_c: 'germination.fields.germination_temperature_optimal_min_c',
  germination_temperature_optimal_max_c: 'germination.fields.germination_temperature_optimal_max_c',
  germination_temperature_min_c: 'germination.fields.germination_temperature_min_c',
  germination_days_min: 'germination.fields.germination_days_min',
  germination_days_max: 'germination.fields.germination_days_max',
  germination_temperature_requirement: 'germination.fields.germination_temperature_requirement',
  germination_light_requirement: 'germination.fields.germination_light_requirement',
  stratification_days_min: 'germination.fields.stratification_days_min',
  stratification_days_max: 'germination.fields.stratification_days_max',
  stratification_temperature_min_c: 'germination.fields.stratification_temperature_min_c',
  stratification_temperature_max_c: 'germination.fields.stratification_temperature_max_c',
  germination_types: 'germination.fields.germination_types',
  germination_pretreatment: 'germination.fields.germination_pretreatment',
    specific_properties: 'specificProperties.title',
  pests_diseases: 'plantHealth.notes',
  plant_health: 'plantHealth.label',
  light_requirement: 'siteHealth.fields.light_requirement',
  water_requirement: 'siteHealth.fields.water_requirement',
  life_cycle: 'siteHealth.fields.life_cycle',
  standing_time_years: 'siteHealth.fields.standing_time_years',
  winter_hardiness: 'siteHealth.fields.winter_hardiness',
  harvest_method: 'form.yieldUnit',
  expected_yield: 'form.expectedYield',
  default_harvest_unit: 'form.defaultHarvestUnit',
  average_harvest_piece_weight_g: 'form.averageHarvestPieceWeight',
  average_harvest_bunch_weight_g: 'form.averageHarvestBunchWeight',
  distance_within_row_m: 'form.distanceWithinRowCm',
  row_spacing_m: 'form.rowSpacingCm',
  sowing_depth_m: 'form.sowingDepthCm',
  sowing_depth_max_m: 'form.sowingDepthMaxCm',
  // The import preview diffs the API's centimeter fields.
  distance_within_row_cm: 'form.distanceWithinRowCm',
  row_spacing_cm: 'form.rowSpacingCm',
  sowing_depth_cm: 'form.sowingDepthCm',
  sowing_depth_max_cm: 'form.sowingDepthMaxCm',
  seed_rate_value: 'form.seedRateValue',
  seed_rate_unit: 'form.seedRateUnit',
  seed_rate_by_cultivation: 'form.seedRateSectionTitle',
  seed_rate_direct_value: 'form.seedRateDirectValue',
  seed_rate_direct_unit: 'form.seedRateDirectUnit',
  sowing_calculation_safety_percent_direct: 'history.fieldLabels.sowingCalculationSafetyPercentDirect',
  seed_rate_pre_cultivation_value: 'form.seedRatePreCultivationValue',
  seed_rate_pre_cultivation_unit: 'form.seedRatePreCultivationUnit',
  sowing_calculation_safety_percent_pre_cultivation: 'history.fieldLabels.sowingCalculationSafetyPercentPreCultivation',
  sowing_calculation_safety_percent: 'form.sowingCalculationSafetyPercentLabel',
  thousand_kernel_weight_g: 'form.thousandKernelWeightLabel',
  seeding_requirement: 'form.seedRateSectionTitle',
  seeding_requirement_type: 'history.fieldLabels.seedingRequirementType',
  display_color: 'form.displayColor',
  supplier_id: 'history.fieldLabels.supplier',
  supplier_product_url: 'form.supplierHomepage',
  image_file_id: 'history.fieldLabels.image',
  selected_seed_demand_supplier_id: 'history.fieldLabels.selectedSeedDemandSupplier',
  timing_windows: 'history.fieldLabels.timingWindows',
  // The import preview diffs the windows per kind, under the sheet's column keys.
  pre_cultivation_windows: 'timingWindows.kinds.pre_cultivation',
  direct_sowing_windows: 'timingWindows.kinds.direct_sowing',
  planting_windows: 'timingWindows.kinds.planting',
  harvest_windows: 'timingWindows.kinds.harvest',
};

const TIMING_WINDOW_FIELDS = new Set([
  'pre_cultivation_windows',
  'direct_sowing_windows',
  'planting_windows',
  'harvest_windows',
]);

/** Windows of one kind as their canonical text; all kinds as "Anzucht: …; Ernte: …". */
function formatTimingWindowValue(value: unknown[], field: string, t: TFunction<'crops'>): string {
  const windows = value as CropTimingWindow[];
  if (windows.length === 0) {
    return t('history.emptyValue');
  }
  if (TIMING_WINDOW_FIELDS.has(field)) {
    return formatTimingWindows(windows, t);
  }
  return TIMING_WINDOW_KINDS
    .filter((kind) => windowsOfKind(windows, kind).length > 0)
    .map((kind) => `${t(`timingWindows.kinds.${kind}`)}: ${formatTimingWindows(windowsOfKind(windows, kind), t)}`)
    .join(' · ');
}

const SEED_RATE_UNIT_LABEL_KEYS: Record<string, string> = {
  g_per_m2: 'detail.seedUnits.gPerSqm',
  g_per_lfm: 'detail.seedUnits.gPerRunningMeter',
  seeds_per_m2: 'detail.seedUnits.seedsPerSqm',
  seeds_per_lfm: 'detail.seedUnits.seedsPerRunningMeter',
  seeds_per_plant: 'detail.seedUnits.seedsPerPlant',
};

function formatSeedRateUnit(unit: string, t: TFunction<'crops'>): string {
  const unitKey = SEED_RATE_UNIT_LABEL_KEYS[unit];
  return unitKey ? t(unitKey) : unit;
}

export function getHistoryObjectTypeLabel(objectType: string | undefined, t: TFunction<'crops'>): string {
  if (!objectType) {
    return t('history.objectTypes.fallback');
  }
  return t(OBJECT_TYPE_TRANSLATION_KEYS[objectType] ?? 'history.objectTypes.fallback');
}

export function getHistoryActionLabel(action: string | undefined, t: TFunction<'crops'>): string {
  if (!action) {
    return t('history.actions.updated');
  }
  return t(ACTION_TRANSLATION_KEYS[action] ?? 'history.actions.updated');
}

export function getHistoryEntryTitle(entry: CropHistoryEntry, t: TFunction<'crops'>): string {
  if (entry.is_automatic_backup) {
    return t('history.automaticBackup');
  }
  const objectTypeLabel = getHistoryObjectTypeLabel(entry.object_type, t);
  const actionLabel = getHistoryActionLabel(entry.action, t);
  const objectDisplayName = entry.object_display_name?.trim();

  if (objectDisplayName) {
    return t('history.title.withName', {
      objectType: objectTypeLabel,
      objectName: objectDisplayName,
      action: actionLabel,
    });
  }

  return t('history.title.withoutName', {
    objectType: objectTypeLabel,
    action: actionLabel,
  });
}

export function getHistoryActorLabel(
  entry: CropHistoryEntry,
  unknownUser: string,
): string {
  return entry.actor_label?.trim() || entry.history_user?.trim() || unknownUser;
}

export function getHistoryEntryMeta(
  entry: CropHistoryEntry,
  t: TFunction<'crops'>,
): string {
  const actorLabel = getHistoryActorLabel(entry, t('history.unknownUser'));
  const timestamp = new Date(entry.history_date).toLocaleString(getActiveFormattingLocale());
  return t('history.meta', { actor: actorLabel, timestamp });
}

export function isCurrentHistoryEntry(
  entry: CropHistoryEntry,
  index: number,
): boolean {
  return entry.is_current_version ?? index === 0;
}

/** Localized label for a raw crop field name, for any surface that shows one. */
export function getCropFieldLabel(field: string, t: TFunction<'crops'>): string {
  return t(HISTORY_FIELD_LABEL_KEYS[field] ?? 'history.fieldLabels.fallback');
}

export function getHistoryChangeFieldLabel(change: CropHistoryChange, t: TFunction<'crops'>): string {
  return getCropFieldLabel(change.field, t);
}

export function getCropHistoryRestoreError(error: unknown, t: TFunction<'crops'>): string {
  const data: unknown = isAxiosError(error) ? error.response?.data : undefined;
  if (data && typeof data === 'object' && 'code' in data) {
    if (data.code === 'crop_restore_image_unavailable') return t('history.restoreErrors.image');
    if (data.code === 'crop_restore_reference_unavailable' && 'field' in data && typeof data.field === 'string') {
      return t('history.restoreErrors.reference', { field: getCropFieldLabel(data.field, t) });
    }
  }
  return extractApiErrorMessage(error, t, t('messages.restoreError'));
}

function formatNumberValue(value: number): string {
  return new Intl.NumberFormat(getActiveFormattingLocale(), {
    minimumFractionDigits: 0,
    maximumFractionDigits: 3,
  }).format(value);
}

function formatCultivationType(value: unknown, t: TFunction<'crops'>): string {
  if (value === 'direct_sowing') {
    return t('form.cultivationTypeDirectSowing');
  }
  if (value === 'pre_cultivation') {
    return t('form.cultivationTypePreCultivation');
  }
  return typeof value === 'string' ? value : t('history.emptyValue');
}

export function formatSeedRateByCultivation(value: unknown, t: TFunction<'crops'>): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return t('history.emptyValue');
  }

  const entries = Object.entries(value as Record<string, { value?: unknown; unit?: unknown }>)
    .map(([method, payload]) => {
      if (!payload || typeof payload.value !== 'number') {
        return null;
      }
      const methodLabel = formatCultivationType(method, t);
      const unitLabel = typeof payload.unit === 'string'
        ? formatSeedRateUnit(payload.unit, t)
        : '';
      return `${methodLabel}: ${formatNumberValue(payload.value)}${unitLabel ? ` ${unitLabel}` : ''}`;
    })
    .filter((entry): entry is string => Boolean(entry));

  return entries.length > 0 ? entries.join('; ') : t('history.emptyValue');
}

export function formatPlantHealthValue(value: unknown, t: TFunction<'crops'>): string {
  if (value == null) return t('plantHealth.unspecified');
  if (typeof value !== 'object' || !('entries' in value) || !Array.isArray(value.entries)) {
    return t('history.complexValue');
  }
  if (value.entries.length === 0) return t('plantHealth.emptySelection');
  const labels: string[] = [];
  for (const entry of value.entries) {
    if (!entry || typeof entry !== 'object' || typeof entry.name !== 'string') {
      return t('history.complexValue');
    }
    const identity = typeof entry.catalogue_identity === 'string' ? entry.catalogue_identity : null;
    labels.push(`${entry.name} · ${t(identity ? 'plantHealth.catalogue' : 'plantHealth.local')}${identity ? ` (${identity})` : ''}`);
  }
  return labels.join('; ');
}

export function formatHistoryChangeValue(
  value: unknown,
  field: string,
  t: TFunction<'crops'>,
): string {
  if (field === 'plant_health') return formatPlantHealthValue(value, t);
  if (field === 'light_requirement') {
    return normalizeLightRequirements(value).length
      ? formatSiteHealthValue(field, value, t)
      : t('history.emptyValue');
  }
  if (field === 'specific_properties' && value && typeof value === 'object' && Object.keys(value).length > 0) return formatSpecificProperties(value as SpecificProperties, t);
  if (value === null || value === undefined || value === '') {
    return t('history.emptyValue');
  }
  if ((field === 'germination_temperature_requirement' || field === 'germination_light_requirement') && value) return t(`germination.values.${field}.${value}`);
  if (field === 'germination_types' && Array.isArray(value)) return value.map((kind) => t(`germination.types.${kind}`)).join(', ');
  if (field === 'created') {
    return t('history.createdValue');
  }
  if (field === 'loss_type') return t(`plantingPlans:cropLosses.types.${value}`);
  if (field === 'cause') return t(`plantingPlans:cropLosses.causes.${value}`);
  if (field === 'extent_unit') return t(`plantingPlans:cropLosses.units.${value}`);
  if (field === 'seed_rate_by_cultivation') {
    return formatSeedRateByCultivation(value, t);
  }
  if ((field === 'timing_windows' || TIMING_WINDOW_FIELDS.has(field)) && Array.isArray(value)) {
    return formatTimingWindowValue(value, field, t);
  }
  if (field.endsWith('_unit') && typeof value === 'string') {
    return formatSeedRateUnit(value, t);
  }
  if (field === 'cultivation_type') {
    return formatCultivationType(value, t);
  }
  if (field === 'cultivation_types' && Array.isArray(value)) {
    return value.map((item) => formatCultivationType(item, t)).join(', ');
  }
  if (field === 'harvest_method') {
    if (value === 'per_plant') {
      return t('form.yieldUnitPerPlant');
    }
    if (value === 'per_sqm') {
      return t('form.yieldUnitPerSqm');
    }
  }
  if (field === 'seed_type' && value) {
    return getSeedTypeLabel(value, t);
  }
  if (field === 'nutrient_demand') {
    if (value === 'low') {
      return t('form.nutrientDemandLow');
    }
    if (value === 'medium') {
      return t('form.nutrientDemandMedium');
    }
    if (value === 'high') {
      return t('form.nutrientDemandHigh');
    }
  }
  if (typeof value === 'boolean') {
    return value ? t('history.booleanYes') : t('history.booleanNo');
  }
  if (typeof value === 'number') {
    if (['distance_within_row_m', 'row_spacing_m', 'sowing_depth_m', 'sowing_depth_max_m'].includes(field)) {
      return `${formatNumberValue(value * 100)} cm`;
    }
    if (field.includes('safety_percent')) {
      return `${formatNumberValue(value)} %`;
    }
    if (field === 'expected_yield') {
      return `${formatNumberValue(value)} kg`;
    }
    if (field === 'thousand_kernel_weight_g') {
      return `${formatNumberValue(value)} g`;
    }
    return formatNumberValue(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatHistoryChangeValue(item, field, t)).join(', ');
  }
  if (typeof value === 'object') {
    return t('history.complexValue');
  }
  return String(value);
}

function extractObjectIdFromSummary(summary: string): number | null {
  const match = summary.match(/#(\d+)/);
  if (!match) {
    return null;
  }

  const objectId = Number.parseInt(match[1], 10);
  return Number.isFinite(objectId) ? objectId : null;
}

const BATCH_OPERATION_BASE_KEYS: Record<string, string> = {
  season_create: 'history.batch.seasonCreate',
  season_delete: 'history.batch.seasonDelete',
  season_undelete: 'history.batch.seasonUndelete',
  season_copy_data: 'history.batch.seasonCopyData',
  individual_placement: 'history.batch.individualPlacement',
  individual_removal: 'history.batch.individualRemoval',
  geometry_change: 'history.batch.geometryChange',
  crop_layout_change: 'history.batch.cropLayoutChange',
  graphic_area_move: 'history.batch.graphicAreaMove',
};

const BATCH_COUNT_KEYS: Record<string, string> = {
  deleted: 'history.batch.countDeleted',
  created: 'history.batch.countCreated',
  restored: 'history.batch.countRestored',
  updated: 'history.batch.countUpdated',
};

/** A batch entry always renders as one row with a single revert action. */
export function isBatchGroupEntry(entry: CropHistoryEntry): boolean {
  return Boolean(entry.is_batch);
}

function batchBaseText(
  operationType: string | undefined,
  context: Record<string, unknown>,
  t: TFunction<'crops'>,
): string {
  if (operationType === 'crop_import') {
    return t('history.import.summary', { count: Number(context.created_count ?? 0) + Number(context.updated_count ?? 0) });
  }
  if (operationType === 'crop_bulk_delete') {
    return t('bulkDelete.deleted', { count: Number(context.deleted_count ?? 0) });
  }
  if (operationType === 'crop_bulk_undelete') {
    return t('bulkDelete.recoveredCount', { count: Number(context.restored_count ?? 0) });
  }
  if (operationType === 'area_removal') {
    const count = Number(context.count ?? 1);
    return count > 1 ? t('history.batch.areaRemovalMany', { count, formatted: String(count) })
      : t('history.batch.areaRemoval', { name: String(context.name ?? '') });
  }
  if (operationType === 'geometry_change' && context.action === 'retirement') {
    return t('history.batch.areaRetirement', {
      name: String(context.name ?? ''), season: String(context.season_label ?? ''),
    });
  }
  const baseKey = BATCH_OPERATION_BASE_KEYS[operationType ?? ''] ?? 'history.batch.fallback';
  return t(baseKey, {
    name: String(context.name ?? ''),
    season: String(context.season_label ?? ''),
    source: String(context.source_season_label ?? ''),
    target: String(context.target_season_label ?? ''),
  });
}

export function getBatchSummary(entry: CropHistoryEntry, t: TFunction<'crops'>): string {
  const context = (entry.batch_context ?? {}) as Record<string, unknown>;

  if (entry.batch_operation_type === 'batch_reverted') {
    if (context.reverted_operation_type === 'crop_import') return t('history.import.undone');
    return t('history.batch.reverted', {
      what: batchBaseText(String(context.reverted_operation_type ?? ''), context, t),
    });
  }

  const base = batchBaseText(entry.batch_operation_type, context, t);

  // Only planting plans carry a count today; the primary entity's own revision
  // (e.g. the season) is described by the base text, not counted.
  const counts = (entry.children ?? []).reduce<Record<string, number>>((acc, child) => {
    if (child.object_type === 'planting_plan') {
      const action = child.action ?? 'updated';
      acc[action] = (acc[action] ?? 0) + 1;
    }
    return acc;
  }, {});

  const parts = ['deleted', 'created', 'restored', 'updated']
    .filter((action) => counts[action])
    .map((action) => t(BATCH_COUNT_KEYS[action], { count: counts[action] }));

  return parts.length > 0 ? `${base}: ${parts.join(', ')}` : base;
}

export function getHistoryEntryTarget(entry: CropHistoryEntry): string | null {
  if (entry.object_type === 'crop') {
    const cropId = entry.crop_id ?? entry.object_id ?? extractObjectIdFromSummary(entry.summary);
    if (cropId) {
      return `/app/crops?cropId=${cropId}`;
    }
    return '/app/crops';
  }

  if (entry.object_type === 'planting_plan') {
    return '/app/planting-plans';
  }

  return null;
}
