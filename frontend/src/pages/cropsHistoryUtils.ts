import { formatAnnualHarvestWindow } from '../crops/annualHarvestWindow';
import { HISTORY_FIELD_LABEL_KEYS } from '../crops/historyFieldLabels';
import { formatSpecificProperties, type SpecificProperties } from '../crops/specificProperties';
import { isAxiosError } from 'axios';
import type { TFunction } from 'i18next';
import { extractApiErrorMessage } from '../api/errors';
import type { CropHistoryChange, CropHistoryEntry, CropTimingWindow, CultivationType, ImportUndoIssue } from '../api/types';
import { plainGrowthDurationLabelKey } from '../crops/growthDurations';
import { formatSiteHealthValue, normalizeLightRequirements } from '../crops/siteHealth';
import { HARVEST_UNITS } from '../harvests/harvestDisplay';
import { getSeedTypeLabel } from '../crops/seedType';
import { TIMING_WINDOW_KINDS, formatTimingWindows, windowsOfKind } from '../crops/timingWindows';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import { formatDateTime, TIME_WITH_SECONDS } from '../utils/dateFormat';
import { metricUnit, type Measurements } from '../utils/measurements';
import {
  expectedYieldUnitLabel,
  formatExpectedYield,
  formatSeedRateNumber,
  formatSeedUnitLabel,
  defaultHarvestUnitLabel,
} from '../crops/cropDetailFormatters';
import { cropFieldKind, cropFieldNumber, isSpacingInMeters } from '../crops/cropMeasurements';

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

/** The account, plus the API token or MCP connection a change came through. */
export function getHistoryActorLabel(
  entry: CropHistoryEntry,
  unknownUser: string,
  t: TFunction<'crops'>,
): string {
  const actor = entry.actor_label?.trim() || entry.history_user?.trim()
    || (isCropLibraryChange(entry) ? t('history.import.cropLibraryActor') : unknownUser);
  const connection = entry.actor_origin?.name?.trim();
  return connection ? t('history.actorViaConnection', { actor, connection }) : actor;
}

export function getHistoryEntryMeta(
  entry: CropHistoryEntry,
  t: TFunction<'crops'>,
): string {
  const actorLabel = getHistoryActorLabel(entry, t('history.unknownUser'), t);
  const timestamp = formatDateTime(entry.history_date, TIME_WITH_SECONDS);
  return t('history.meta', { actor: actorLabel, timestamp });
}

export function isCurrentHistoryEntry(
  entry: CropHistoryEntry,
  index: number,
): boolean {
  return entry.is_current_version ?? index === 0;
}

/**
 * Localized label for a raw crop field name, for any surface that shows one.
 * `types` are the cultivation types the surface is about, if it knows them: a
 * growth duration names its type only where both occur.
 */
export function getCropFieldLabel(
  field: string, t: TFunction<'crops'>, measurements: Measurements, types?: readonly CultivationType[],
): string {
  const kind = cropFieldKind(field);
  return t(plainGrowthDurationLabelKey(field, types) ?? HISTORY_FIELD_LABEL_KEYS[field] ?? 'history.fieldLabels.fallback', {
    unit: kind ? measurements.unit(kind) : undefined,
  });
}

export function getHistoryChangeFieldLabel(
  change: CropHistoryChange,
  t: TFunction<'crops'>,
  measurements: Measurements,
): string {
  return getCropFieldLabel(change.field, t, measurements);
}

export function getCropHistoryRestoreError(
  error: unknown,
  t: TFunction<'crops'>,
  measurements: Measurements,
): string {
  const data: unknown = isAxiosError(error) ? error.response?.data : undefined;
  if (data && typeof data === 'object' && 'code' in data) {
    if (data.code === 'crop_restore_image_unavailable') return t('history.restoreErrors.image');
    if (data.code === 'crop_restore_reference_unavailable' && 'field' in data && typeof data.field === 'string') {
      return t('history.restoreErrors.reference', { field: getCropFieldLabel(data.field, t, measurements) });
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
  return typeof value === 'string' && value !== '' ? value : t('history.emptyValue');
}

export function formatSeedRateByCultivation(
  value: unknown,
  t: TFunction<'crops'>,
  measurements: Measurements,
): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return t('history.emptyValue');
  }

  const entries = Object.entries(value as Record<string, { value?: unknown; unit?: unknown }>)
    .map(([method, payload]) => {
      if (!payload || typeof payload.value !== 'number') {
        return null;
      }
      const methodLabel = formatCultivationType(method, t);
      const unit = typeof payload.unit === 'string' ? payload.unit : '';
      const unitLabel = formatSeedUnitLabel(unit, t, measurements);
      return `${methodLabel}: ${formatSeedRateNumber(payload.value, unit, t, measurements)}${unitLabel ? ` ${unitLabel}` : ''}`;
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

/**
 * A crop measurement with the units of the project; null for anything else.
 * Without its harvest method in `values`, a yield stays in the kilograms it is
 * stored in, because its US unit depends on the method.
 */
function formatMeasuredValue(
  value: unknown,
  field: string,
  t: TFunction<'crops'>,
  measurements: Measurements,
  values?: CropValues,
): string | null {
  const isMetric = measurements.system === 'metric';
  const number = cropFieldNumber(field, value);
  if (number === null) return null;
  if (field === 'expected_yield') {
    return isMetric || !values?.harvest_method
      ? `${formatNumberValue(number)} ${metricUnit('weight', t)}`
      : `${formatExpectedYield(number, values.harvest_method, '', measurements)} ${expectedYieldUnitLabel(values.harvest_method, t, measurements)}`;
  }
  if (isSpacingInMeters(field)) {
    return measurements.text(number, 'smallLength', { maximumFractionDigits: 3 });
  }
  const kind = cropFieldKind(field, values);
  return kind && !isMetric ? measurements.number(number, kind) : null;
}

/** Other values of the same revision, which can name the unit of a value. */
type CropValues = Readonly<Record<string, unknown>>;

export function formatHistoryChangeValue(
  value: unknown,
  field: string,
  t: TFunction<'crops'>,
  measurements: Measurements,
  values?: CropValues,
): string {
  if (field === 'plant_health') return formatPlantHealthValue(value, t);
  if (field === 'light_requirement') {
    return normalizeLightRequirements(value).length
      ? formatSiteHealthValue(field, value, t)
      : t('history.emptyValue');
  }
  if (field === 'specific_properties' && value && typeof value === 'object' && Object.keys(value).length > 0) return formatSpecificProperties(value as SpecificProperties, t);
  if (
    value === null
    || value === undefined
    || value === ''
    || (Array.isArray(value) && value.length === 0)
  ) {
    return t('history.emptyValue');
  }
  if ((field === 'germination_temperature_requirement' || field === 'germination_light_requirement') && value) return t(`germination.values.${field}.${value}`);
  if (field === 'germination_types' && Array.isArray(value)) return value.map((kind) => t(`germination.types.${kind}`)).join(', ');
  if (field === 'created') {
    return t('history.createdValue');
  }
  if (field === 'loss_type') return t(`plantingPlans:cropLosses.types.${value}`);
  if (field === 'cause') return t(`plantingPlans:cropLosses.causes.${value}`);
  if (field === 'extent_unit') return t(`plantingPlans:cropLosses.units.${value}`, { unit: metricUnit('area', t) });
  if (field === 'seed_rate_by_cultivation') {
    return formatSeedRateByCultivation(value, t, measurements);
  }
  if ((field === 'timing_windows' || TIMING_WINDOW_FIELDS.has(field)) && Array.isArray(value)) {
    return formatTimingWindowValue(value, field, t);
  }
  if (field === 'growing_methods' && Array.isArray(value)) {
    return formatGrowingMethodNames(value);
  }
  if (typeof value === 'string') {
    if (field === 'annual_harvest_window') return formatAnnualHarvestWindow(value);
    if (field === 'water_requirement' || field === 'life_cycle' || field === 'winter_hardiness') {
      return formatSiteHealthValue(field, value, t);
    }
    if (field === 'planning_type' || field === 'recommended_planning_type') {
      return formatSiteHealthValue('planning_type', value, t);
    }
    if (field === 'default_harvest_unit' && HARVEST_UNITS.some(unit => unit === value)) {
      return defaultHarvestUnitLabel(value, t, measurements);
    }
  }
  if (field.endsWith('_unit') && typeof value === 'string') {
    return formatSeedUnitLabel(value, t, measurements);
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
      return t('form.yieldUnitPerSqm', { area: measurements.unit('area') });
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
  const measured = formatMeasuredValue(value, field, t, measurements, values);
  if (measured !== null) return measured;
  if (typeof value === 'number') {
    if (field.includes('safety_percent')) {
      return `${formatNumberValue(value)} %`;
    }
    if (field === 'thousand_kernel_weight_g') {
      return `${formatNumberValue(value)} ${metricUnit('smallWeight', t)}`;
    }
    return formatNumberValue(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => formatHistoryChangeValue(item, field, t, measurements, values)).join(', ');
  }
  if (typeof value === 'object') {
    return t('history.complexValue');
  }
  return String(value);
}

/**
 * A crop revision's growing methods (#2912), by name; their details stay in
 * the detail view. An import preview lists the names themselves.
 */
function formatGrowingMethodNames(methods: unknown[]): string {
  return methods
    .map((method) => (method && typeof method === 'object' ? (method as { name?: unknown }).name : method))
    .filter((name): name is string => typeof name === 'string' && name !== '')
    .join('; ');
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

const SPECIES_REVIEW_SOURCE = 'library_species_review';

const NON_CROP_IMPORT_SOURCES = new Set([
  'planting_plan_import',
  'planting_plan_update',
  'growing_area_import',
]);

/** A batch entry always renders as one row with a single revert action. */
export function isBatchGroupEntry(entry: CropHistoryEntry): boolean {
  return Boolean(entry.is_batch);
}

/** One planting plan changed through an API token or MCP connection (#2695). */
export function isPlantingPlanUpdateEntry(entry: CropHistoryEntry | null | undefined): boolean {
  return entry?.batch_operation_type === 'crop_import'
    && entry.batch_context?.source === 'planting_plan_update';
}

/** Planting plans imported from a file or created through a connection. */
export function isPlantingPlanImportEntry(entry: CropHistoryEntry | null | undefined): boolean {
  return entry?.batch_operation_type === 'crop_import'
    && entry.batch_context?.source === 'planting_plan_import';
}

/** Planting plans created through an API token or MCP connection (#2724). */
export function isConnectionPlantingPlanCreateEntry(
  entry: CropHistoryEntry | null | undefined,
): boolean {
  return isPlantingPlanImportEntry(entry) && Boolean(entry?.actor_origin);
}

/** Growing areas imported from a file. */
export function isGrowingAreaImportEntry(entry: CropHistoryEntry | null | undefined): boolean {
  return entry?.batch_operation_type === 'crop_import'
    && entry.batch_context?.source === 'growing_area_import';
}

/** Decisions applied in the project's crop species review (#2762). */
export function isSpeciesReviewEntry(entry: CropHistoryEntry | null | undefined): boolean {
  return entry?.batch_operation_type === 'crop_import'
    && entry.batch_context?.source === SPECIES_REVIEW_SOURCE;
}

/**
 * A change no member made because the project took over a crop library change
 * automatically: the history group itself, or one crop's revision within it (#2762).
 */
function isCropLibraryChange(entry: CropHistoryEntry): boolean {
  return entry.actor_kind === 'crop_library' || isAutomaticSpeciesReviewEntry(entry);
}

/** A crop library swap the project took over automatically, made by no member (#2762). */
export function isAutomaticSpeciesReviewEntry(entry: CropHistoryEntry | null | undefined): boolean {
  return isSpeciesReviewEntry(entry) && entry?.batch_context?.automatic === true;
}

/**
 * Changes made through a connection (#2724) and crop species reviews (#2762)
 * use change-undo wording instead of import wording.
 */
export function usesChangeUndoWording(entry: CropHistoryEntry | null | undefined): boolean {
  return isPlantingPlanUpdateEntry(entry) || isConnectionPlantingPlanCreateEntry(entry) || isSpeciesReviewEntry(entry);
}

/** Only crop imports and library bulk updates show the crop created/updated caption (#2724). */
export function showsCropImportCaption(entry: CropHistoryEntry | null | undefined): boolean {
  if (entry?.batch_operation_type !== 'crop_import') return false;
  const source = entry.batch_context?.source;
  return typeof source !== 'string' || !NON_CROP_IMPORT_SOURCES.has(source);
}

/** Wording of the selective undo: an import group, or a change made through a connection. */
export function getImportUndoTextKeys(entry: CropHistoryEntry | null | undefined) {
  return usesChangeUndoWording(entry)
    ? {
      action: 'history.import.undoChange',
      notice: 'history.import.selectiveChangeNotice',
      done: 'history.import.changeUndone',
      alreadyUndone: 'history.import.changeAlreadyUndone',
    } as const
    : {
      action: 'history.import.undo',
      notice: 'history.import.selectiveNotice',
      done: 'history.import.undone',
      alreadyUndone: 'history.import.alreadyUndone',
    } as const;
}

/**
 * The warnings of a selective undo the server refused until they are confirmed
 * (409 `crop_import_undo_unconfirmed`, #2904), or `null` for any other error.
 */
export function getUnconfirmedImportUndoWarnings(error: unknown): ImportUndoIssue[] | null {
  if (!isAxiosError(error) || error.response?.status !== 409) return null;
  const data = error.response.data as { code?: unknown; warnings?: unknown } | undefined;
  if (data?.code !== 'crop_import_undo_unconfirmed' || !Array.isArray(data.warnings)) return null;
  return data.warnings as ImportUndoIssue[];
}

/** Localized preview lines naming the records a selective undo will remove or restore (#2724). */
export function getImportUndoPreviewLines(
  entry: CropHistoryEntry | null | undefined,
  preview: { created_count: number; updated_count: number },
  t: TFunction<'crops'>,
): string[] {
  if (isPlantingPlanUpdateEntry(entry)) {
    return [t('history.import.restorePlantingPlan')];
  }
  if (isPlantingPlanImportEntry(entry)) {
    return [t('history.import.removeCreatedPlantingPlans', { count: preview.created_count })];
  }
  if (isGrowingAreaImportEntry(entry)) {
    const lines = [t('history.import.removeCreatedGrowingAreas', { count: preview.created_count })];
    if (preview.updated_count > 0) {
      lines.push(t('history.import.restoreUpdatedGrowingAreas', { count: preview.updated_count }));
    }
    return lines;
  }
  return [
    t('history.import.removeCreated', { count: preview.created_count }),
    t('history.import.restoreUpdated', { count: preview.updated_count }),
  ];
}

function batchBaseText(
  operationType: string | undefined,
  context: Record<string, unknown>,
  t: TFunction<'crops'>,
  hasActorOrigin = false,
): string {
  if (operationType === 'crop_import') {
    if (context.source === 'public_library_bulk_update') {
      return t('library.bulkUpdate.historySummary', { count: Number(context.updated_count ?? 0) });
    }
    if (context.source === SPECIES_REVIEW_SOURCE) {
      if (context.automatic === true) {
        return t('history.import.speciesReviewAutomaticSummary', { count: Number(context.applied_count ?? 0) });
      }
      return t('history.import.speciesReviewSummary', {
        count: Number(context.applied_count ?? 0) + Number(context.kept_count ?? 0),
      });
    }
    if (context.source === 'growing_area_import') {
      return t('history.import.growingAreasSummary', { count: Number(context.created_count ?? 0) });
    }
    if (context.source === 'planting_plan_import') {
      return t(
        hasActorOrigin ? 'history.import.plantingPlansCreatedSummary' : 'history.import.plantingPlansSummary',
        { count: Number(context.created_count ?? 0) },
      );
    }
    if (context.source === 'planting_plan_update') {
      return t('history.import.plantingPlanUpdated');
    }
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
  if (operationType === 'individual_placement' && context.individual_move) {
    return t(context.harvest_allocation === 'plant_count'
      ? 'history.batch.individualMoveHarvestShares' : 'history.batch.individualMove');
  }
  if (operationType === 'geometry_change' && context.action === 'retirement') {
    return t('history.batch.areaRetirement', {
      name: String(context.name ?? ''), season: String(context.season_label ?? ''),
    });
  }
  if (operationType === 'geometry_change' && context.action === 'beds_reset') {
    return t('history.batch.bedsReset', { name: String(context.name ?? '') });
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
    if (context.reverted_operation_type === 'crop_import') {
      if (context.source === 'public_library_bulk_update') {
        return t('library.bulkUpdate.historyUndone');
      }
      if (context.source === SPECIES_REVIEW_SOURCE) {
        return t(context.automatic === true
          ? 'history.import.speciesReviewAutomaticUndone' : 'history.import.speciesReviewUndone');
      }
      if (context.source === 'growing_area_import') {
        return t('history.import.growingAreasUndone');
      }
      if (context.source === 'planting_plan_import') {
        if (context.reverted_from_connection === true) {
          return t('history.import.plantingPlansCreateUndone', {
            count: Number(context.created_count ?? 0),
          });
        }
        return t('history.import.plantingPlansUndone');
      }
      if (context.source === 'planting_plan_update') {
        return t('history.import.plantingPlanUpdateUndone');
      }
      return t('history.import.undone');
    }
    return t('history.batch.reverted', {
      what: batchBaseText(String(context.reverted_operation_type ?? ''), context, t),
    });
  }

  const base = batchBaseText(entry.batch_operation_type, context, t, Boolean(entry.actor_origin));
  if (isPlantingPlanUpdateEntry(entry) || isPlantingPlanImportEntry(entry)) return base;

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

  if (
    (entry.object_type === 'location' || entry.object_type === 'field' || entry.object_type === 'bed')
    && entry.object_id
  ) {
    return `/app/fields-beds?highlight=${entry.object_type}:${entry.object_id}`;
  }

  return null;
}
