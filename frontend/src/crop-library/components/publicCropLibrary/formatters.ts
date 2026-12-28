import { formatSpecificProperties, type SpecificProperties } from '../../../crops/specificProperties';
import { SITE_HEALTH_CHOICES, formatSiteHealthValue, type SiteHealthField } from '../../../crops/siteHealth';
import type { TFunction } from 'i18next';
import type {
  PublicCropCompanion,
  PublicCrop,
  PublicCropDiscussionComment,
  PublicCropFieldChange,
} from '../../../api/types';
import { getLanguageDisplayName, normalizeLanguageTag } from '../../../i18n/languages';
import { stripCitationMarkers } from '../../../components/data-grid/markdown';
import { getPublicCropTitle } from '../../publicCropDisplay';
import { formatPlantHealthValue, formatSeedRateByCultivation } from '../../../pages/cropsHistoryUtils';
import { getNutrientDemandLabel } from '../../../crops/nutrientDemand';
import { getSeedTypeLabel } from '../../../crops/seedType';
import { readWithLegacyKey } from '../../../compat/legacyCropNames';
import { formatCropDetailRange } from '../../../crops/cropDetailFormatters';
import { formatAnnualHarvestWindow } from '../../../crops/annualHarvestWindow';

export type PublicCropTab = 'details' | 'versions' | 'discussion';

export const SELECTED_PUBLIC_CROP_STORAGE_KEY = 'selectedPublicCropId';
/** Pre-"Crop" spelling, still present for users who last visited before the rename. */
export const LEGACY_SELECTED_PUBLIC_CROP_STORAGE_KEY = 'selectedPublicCultureId';
export const PUBLIC_CROP_LIBRARY_VIEW_STATE_STORAGE_KEY = 'publicCropLibraryViewState';
export const MAX_VISIBLE_REPLY_DEPTH = 3;
export const PUBLIC_CROP_TAB_BY_INDEX: PublicCropTab[] = ['details', 'versions', 'discussion'];
export const PUBLIC_CROP_TAB_INDEX_BY_PARAM: Record<PublicCropTab, number> = {
  details: 0,
  versions: 1,
  discussion: 2,
};

export interface ThreadCommentGroup {
  comment: PublicCropDiscussionComment;
  children: ThreadCommentGroup[];
}

export interface PublicCropLibraryViewState {
  cropId: number;
  tab: PublicCropTab;
  discussionId: number | null;
  query: string;
  listScrollTop: number;
}

export function parsePublicCropId(value: string | null): number | null {
  if (!value) {
    return null;
  }
  const parsedId = Number.parseInt(value, 10);
  return Number.isFinite(parsedId) ? parsedId : null;
}

export function getPublicCropTabIndex(tabParam: string | null, discussionId: number | null): number {
  if (discussionId !== null) {
    return PUBLIC_CROP_TAB_INDEX_BY_PARAM.discussion;
  }
  if (tabParam === 'versions' || tabParam === 'discussion') {
    return PUBLIC_CROP_TAB_INDEX_BY_PARAM[tabParam];
  }
  return PUBLIC_CROP_TAB_INDEX_BY_PARAM.details;
}

export function getStoredPublicCropId(): number | null {
  return parsePublicCropId(readWithLegacyKey(
    window.localStorage,
    SELECTED_PUBLIC_CROP_STORAGE_KEY,
    LEGACY_SELECTED_PUBLIC_CROP_STORAGE_KEY,
  ));
}

export function isPublicCropTab(value: unknown): value is PublicCropTab {
  return value === 'details' || value === 'versions' || value === 'discussion';
}

export function getStoredPublicCropLibraryViewState(): PublicCropLibraryViewState | null {
  const rawValue = window.localStorage.getItem(PUBLIC_CROP_LIBRARY_VIEW_STATE_STORAGE_KEY);
  if (!rawValue) {
    return null;
  }

  try {
    const parsedValue = JSON.parse(rawValue) as Partial<PublicCropLibraryViewState>;
    const cropId = typeof parsedValue.cropId === 'number' && Number.isFinite(parsedValue.cropId)
      ? parsedValue.cropId
      : null;
    if (cropId === null || !isPublicCropTab(parsedValue.tab)) {
      return null;
    }

    const discussionId = typeof parsedValue.discussionId === 'number' && Number.isFinite(parsedValue.discussionId)
      ? parsedValue.discussionId
      : null;
    const query = typeof parsedValue.query === 'string' ? parsedValue.query : '';
    const listScrollTop = typeof parsedValue.listScrollTop === 'number' && Number.isFinite(parsedValue.listScrollTop)
      ? Math.max(0, parsedValue.listScrollTop)
      : 0;

    return {
      cropId,
      tab: parsedValue.tab,
      discussionId,
      query,
      listScrollTop,
    };
  } catch {
    return null;
  }
}

export function storePublicCropLibraryViewState(viewState: PublicCropLibraryViewState): void {
  window.localStorage.setItem(PUBLIC_CROP_LIBRARY_VIEW_STATE_STORAGE_KEY, JSON.stringify(viewState));
}

export function clearStoredPublicCropSelection(): void {
  window.localStorage.removeItem(SELECTED_PUBLIC_CROP_STORAGE_KEY);
  window.localStorage.removeItem(LEGACY_SELECTED_PUBLIC_CROP_STORAGE_KEY);
  window.localStorage.removeItem(PUBLIC_CROP_LIBRARY_VIEW_STATE_STORAGE_KEY);
}

/**
 * Entry title in the active UI language.
 *
 * The species name follows the translation fallback chain; the variety name is
 * a proper name and is appended verbatim in every language.
 */
export const getCropTitle = (crop: PublicCrop, t: TFunction, language: string): string =>
  getPublicCropTitle(crop, language, t('library.translation.missingName'));

export function getCommentTimestamp(comment: PublicCropDiscussionComment): number {
  if (!comment.created_at) {
    return 0;
  }
  const timestamp = new Date(comment.created_at).getTime();
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function compareComments(a: PublicCropDiscussionComment, b: PublicCropDiscussionComment): number {
  const timestampDifference = getCommentTimestamp(a) - getCommentTimestamp(b);
  return timestampDifference || a.id - b.id;
}

export function buildThreadCommentTree(comments: PublicCropDiscussionComment[]): ThreadCommentGroup[] {
  const nodesById = new Map<number, ThreadCommentGroup>();
  const rootNodes: ThreadCommentGroup[] = [];

  [...comments].sort(compareComments).forEach((comment) => {
    nodesById.set(comment.id, { comment, children: [] });
  });

  [...nodesById.values()].forEach((node) => {
    const parent = node.comment.parent ? nodesById.get(node.comment.parent) : undefined;
    if (!parent || parent.comment.id === node.comment.id) {
      rootNodes.push(node);
      return;
    }
    parent.children.push(node);
  });

  const sortTree = (nodes: ThreadCommentGroup[]): ThreadCommentGroup[] => (
    nodes.sort((a, b) => compareComments(a.comment, b.comment)).map((node) => ({
      ...node,
      children: sortTree(node.children),
    }))
  );

  return sortTree(rootNodes);
}

export interface PublicAuthorAttribution {
  created_by_label?: string;
  created_by_anonymous_number?: number | null;
}

/** Public name, else "Anonym N" for the topic/entry pseudonym, else the plain anonymous label. */
export function getPublicAuthorLabel(
  attribution: PublicAuthorAttribution,
  anonymousLabel: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (attribution.created_by_label) {
    return attribution.created_by_label;
  }
  if (attribution.created_by_anonymous_number) {
    return t('library.anonymousAuthorNumbered', { number: attribution.created_by_anonymous_number });
  }
  return anonymousLabel;
}

export function getDeletedCommentPlaceholder(
  comment: PublicCropDiscussionComment,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (comment.deletion_kind === 'author') {
    return t('library.page.discussion.authorDeleted');
  }
  if (comment.deletion_kind === 'moderator') {
    return t('library.page.discussion.moderatorDeleted');
  }
  return t('library.page.discussion.deleted');
}

export function formatDiscussionPreview(value?: string | null): string {
  return stripCitationMarkers(value ?? '')
    .replace(/[`*_>#~\-[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatLocalizedNumber(value: number | string | null | undefined, locale: string, fallback: string, options?: Intl.NumberFormatOptions): string {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const numericValue = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numericValue)) {
    return fallback;
  }
  return new Intl.NumberFormat(locale, options).format(numericValue);
}

export function formatDays(value: number | null | undefined, locale: string, fallback: string, dayLabel: string): string {
  return value === null || value === undefined
    ? fallback
    : `${formatLocalizedNumber(value, locale, fallback)} ${dayLabel}`;
}

export function formatMetersAsCentimeters(value: number | null | undefined, locale: string, fallback: string): string {
  return value === null || value === undefined
    ? fallback
    : `${formatLocalizedNumber(value * 100, locale, fallback, { maximumFractionDigits: 1 })} cm`;
}

/** A sowing depth range stored in metres: "2 cm" for one depth, "2–3 cm" for a range. */
export function formatMetersRangeAsCentimeters(
  lower: number | null | undefined,
  upper: number | null | undefined,
  locale: string,
  t: TFunction<'crops'>,
): string {
  const from = lower == null ? null : lower * 100;
  const to = upper == null ? null : upper * 100;
  return formatCropDetailRange(from, to, 'centimeters', t, locale);
}

export function getHarvestMethodLabel(
  value: PublicCrop['harvest_method'],
  t: (key: string, options?: Record<string, unknown>) => string,
  fallback: string,
): string {
  if (value === 'per_plant') {
    return t('library.page.harvestMethods.perPlant');
  }
  if (value === 'per_sqm') {
    return t('library.page.harvestMethods.perSqm');
  }
  return fallback;
}

export function getLanguageLabel(code: string | null | undefined, displayLanguage: string, fallback: string): string {
  if (!code) {
    return fallback;
  }
  return getLanguageDisplayName(code, displayLanguage);
}

export function getPublicCropOriginalLanguageCode(crop: PublicCrop, currentLanguage: string): string {
  return normalizeLanguageTag(crop.original_language_code)
    ?? normalizeLanguageTag(crop.description_language_code)
    ?? normalizeLanguageTag(currentLanguage)
    ?? 'de';
}

export function buildPublicCropDescriptionDrafts(crop: PublicCrop): Record<string, string> {
  const translations = { ...(crop.translations ?? {}) };
  const servedLanguageCode = normalizeLanguageTag(crop.description_language_code);
  if (servedLanguageCode && !translations[servedLanguageCode] && crop.description) {
    translations[servedLanguageCode] = crop.description;
  }
  const originalLanguageCode = getPublicCropOriginalLanguageCode(crop, crop.original_language_code ?? '');
  if (!translations[originalLanguageCode] && crop.notes) {
    translations[originalLanguageCode] = crop.notes;
  }
  return translations;
}

const PUBLIC_CROP_FIELD_LABEL_KEYS: Readonly<Record<string, string>> = {
  name: 'library.page.fields.cropSpecies',
  crop_species: 'library.page.fields.cropSpecies',
  original_language_code: 'library.page.fields.originalLanguage',
  translations: 'library.publishWizard.steps.translations',
  variety: 'library.page.fields.variety',
  seed_type: 'form.seedType',
  notes: 'library.page.fields.notes',
  growth_duration_days: 'library.page.fields.growthDurationDays',
  harvest_duration_days: 'library.page.fields.harvestDurationDays',
  annual_harvest_window: 'annualHarvest.window',
  first_harvest_delay_years: 'annualHarvest.delay',
  propagation_duration_days: 'library.page.fields.propagationDurationDays',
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
  recommended_planning_type: 'siteHealth.fields.recommended_planning_type',
  standing_time_years: 'siteHealth.fields.standing_time_years',
  winter_hardiness: 'siteHealth.fields.winter_hardiness',
  average_harvest_piece_weight_g: 'form.averageHarvestPieceWeight',
  average_harvest_bunch_weight_g: 'form.averageHarvestBunchWeight',
};

/**
 * Fields that carry a dedicated label under `library.publishWizard.comparison.fields.*`.
 * All other known public-crop fields reuse their crop-editor label via
 * `PUBLIC_CROP_FIELD_LABEL_KEYS` so every surface shows the same field name.
 */
const COMPARISON_NAMESPACE_FIELDS: ReadonlySet<string> = new Set([
  'botanical_name',
  'companions',
  'crop_family',
  'cultivation_type',
  'cultivation_types',
  'display_color',
  'distance_within_row_cm',
  'distance_within_row_m',
  'expected_yield',
  'growth_duration_days',
  'harvest_duration_days',
  'harvest_method',
  'name',
  'notes',
  'nutrient_demand',
  'propagation_duration_days',
  'rotation_break_years',
  'row_spacing_cm',
  'row_spacing_m',
  'seed_packages',
  'seed_rate_by_cultivation',
  'seed_rate_direct_unit',
  'seed_rate_direct_value',
  'seed_rate_pre_cultivation_unit',
  'seed_rate_pre_cultivation_value',
  'seed_rate_unit',
  'seed_rate_value',
  'seed_supplier',
  'seeding_requirement',
  'seeding_requirement_type',
  'sowing_calculation_safety_percent',
  'sowing_calculation_safety_percent_direct',
  'sowing_calculation_safety_percent_pre_cultivation',
  'sowing_depth_cm',
  'sowing_depth_m',
  'sowing_depth_max_cm',
  'sowing_depth_max_m',
  'thousand_kernel_weight_g',
  'variety',
]);

function formatFallbackFieldLabel(field: string): string {
  const words = field.replace(/_+/g, ' ').trim();
  if (!words) {
    return field;
  }
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function getPublicCropFieldLabel(field: string, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (Object.prototype.hasOwnProperty.call(PUBLIC_CROP_FIELD_LABEL_KEYS, field)) {
    return t(PUBLIC_CROP_FIELD_LABEL_KEYS[field]);
  }
  return field;
}

const normalizeComparisonValue = (value: unknown): unknown => {
  if (value === undefined || value === '') return null;
  if (Array.isArray(value)) return value.length ? [...value].sort() : null;
  return value;
};

/** Label for one changed public-crop field, shared by every diff surface. */
export function getPublicCropComparisonFieldLabel(field: string, t: TFunction): string {
  if (COMPARISON_NAMESPACE_FIELDS.has(field)) {
    return t(`library.publishWizard.comparison.fields.${field}`);
  }
  if (Object.prototype.hasOwnProperty.call(PUBLIC_CROP_FIELD_LABEL_KEYS, field)) {
    return t(PUBLIC_CROP_FIELD_LABEL_KEYS[field]);
  }
  return formatFallbackFieldLabel(field);
}

/**
 * Renders one public-crop field value for a diff row.
 *
 * Shared by the publishing wizard's comparison (private → public) and the
 * library-update dialog (public → private) so both directions localize enum
 * values, booleans and empty values identically.
 */
export function formatPublicCropValue(field: string, value: unknown, t: TFunction): string {
  if (field === 'plant_health') return value == null ? t('library.publishWizard.comparison.empty') : formatPlantHealthValue(value, t);
  if (field === 'specific_properties' && value && typeof value === 'object' && Object.keys(value).length > 0) return formatSpecificProperties(value as SpecificProperties, t);
  if (field === 'companions' && Array.isArray(value) && value.length > 0) {
    return formatCompanionsValue(value as PublicCropCompanion[], t);
  }
  if ((field === 'germination_temperature_requirement' || field === 'germination_light_requirement') && value) return t(`germination.values.${field}.${value}`);
  if (field === 'germination_types' && Array.isArray(value) && value.length) return value.map((kind) => t(`germination.types.${kind}`)).join(', ');
  const normalized = normalizeComparisonValue(value);
  if (
    normalized === null
    || ((field === 'seed_rate_unit' || field === 'seeding_requirement_type') && normalized === EMPTY_UNIT_PLACEHOLDER)
  ) {
    return t('library.publishWizard.comparison.empty');
  }
  if (field === 'seed_type') return getSeedTypeLabel(normalized, t);
  if (field === 'recommended_planning_type') return formatSiteHealthValue('planning_type', normalized, t);
  if (field in SITE_HEALTH_CHOICES || field === 'pests_diseases') return formatSiteHealthValue(field as SiteHealthField, normalized, t);
  if (typeof normalized === 'boolean') {
    return t(normalized ? 'library.publishWizard.comparison.yes' : 'library.publishWizard.comparison.no');
  }
  if (Array.isArray(normalized)) {
    return normalized.map((item) => {
      if (typeof item === 'object') return JSON.stringify(item);
      return t(`library.publishWizard.comparison.values.${String(item)}`, String(item));
    }).join(', ');
  }
  if (field === 'seed_rate_by_cultivation') return formatSeedRateByCultivation(normalized, t);
  if (typeof normalized === 'object') return JSON.stringify(normalized);
  if (field === 'nutrient_demand') return getNutrientDemandLabel(normalized, t, String(normalized));
  if (['cultivation_type', 'harvest_method', 'seed_rate_unit', 'seeding_requirement_type'].includes(field)) {
    return t(`library.publishWizard.comparison.values.${String(normalized)}`, String(normalized));
  }
  return String(normalized);
}

/** "Gute Nachbarn: Basilikum, Brassicaceae; Schlechte Nachbarn: Kartoffel" for a diff row. */
function formatCompanionsValue(items: PublicCropCompanion[], t: TFunction): string {
  return (['good', 'bad'] as const)
    .map((kind) => {
      const names = items
        .filter((item) => item.kind === kind)
        .map((item) => {
          if (item.species_name && item.is_species_group) {
            return t('companions.speciesGroupLabel', { name: item.species_name });
          }
          return item.species_name || item.family || '';
        })
        .filter(Boolean);
      return names.length > 0
        ? `${t(kind === 'good' ? 'companions.goodColumn' : 'companions.badColumn')}: ${names.join(', ')}`
        : '';
    })
    .filter(Boolean)
    .join('; ');
}

/** Compared distance fields: stored in metres, entered in the crop form in centimetres. */
const METER_FIELDS = new Set(['distance_within_row_m', 'row_spacing_m', 'sowing_depth_m', 'sowing_depth_max_m']);

/** Compared numeric fields; decimals arrive from the API as strings ("16.00"). */
const NUMERIC_FIELDS = new Set([
  'growth_duration_days',
  'harvest_duration_days',
  'first_harvest_delay_years',
  'propagation_duration_days',
  'germination_temperature_optimal_min_c',
  'germination_temperature_optimal_max_c',
  'germination_temperature_min_c',
  'germination_days_min',
  'germination_days_max',
  'stratification_days_min',
  'stratification_days_max',
  'stratification_temperature_min_c',
  'stratification_temperature_max_c',

  'expected_yield',
  'average_harvest_piece_weight_g',
  'average_harvest_bunch_weight_g',
  'thousand_kernel_weight_g',
  'seed_rate_value',
  'seeding_requirement',
  'rotation_break_years',
]);

const toFiniteNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

/** {@link getPublicCropComparisonFieldLabel} with the crop form's units (distances in cm). */
export function getPublicCropFormUnitFieldLabel(field: string, t: TFunction): string {
  return getPublicCropComparisonFieldLabel(METER_FIELDS.has(field) ? field.replace(/_m$/, '_cm') : field, t);
}

const THREE_DECIMAL_FIELDS = new Set([
  'expected_yield',
  'average_harvest_piece_weight_g',
  'average_harvest_bunch_weight_g',
]);

/**
 * {@link formatPublicCropValue} as the crop form shows the value: distances in
 * centimetres, numbers in the UI locale (decimal comma in German) without
 * trailing zeros. Pair it with {@link getPublicCropFormUnitFieldLabel}.
 */
export function formatPublicCropValueInFormUnits(field: string, value: unknown, t: TFunction, locale: string): string {
  if (field === 'original_language_code' && typeof value === 'string' && value.trim() !== '') {
    return getLanguageLabel(value, locale, value);
  }
  if (field === 'annual_harvest_window' && typeof value === 'string' && value.trim() !== '') {
    return formatAnnualHarvestWindow(value, locale);
  }
  const isMeterField = METER_FIELDS.has(field);
  const numeric = isMeterField || NUMERIC_FIELDS.has(field) ? toFiniteNumber(value) : null;
  if (numeric === null) return formatPublicCropValue(field, value, t);
  const maximumFractionDigits = THREE_DECIMAL_FIELDS.has(field) ? 3 : 2;
  return formatLocalizedNumber(isMeterField ? numeric * 100 : numeric, locale, '', { maximumFractionDigits });
}

/**
 * One field's move from an old to a new value, e.g. "Anbaupause: 3 → 4".
 *
 * Built on the same label and value helpers every diff surface uses, so a
 * change rendered outside a diff table (a notification line) cannot drift from
 * the table's wording.
 */
export function formatPublicCropFieldChange(
  change: PublicCropFieldChange,
  t: TFunction,
): string {
  return t('library.publishWizard.comparison.changeEntry', {
    label: getPublicCropComparisonFieldLabel(change.field, t),
    oldValue: formatPublicCropValue(change.field, change.old_value, t),
    newValue: formatPublicCropValue(change.field, change.new_value, t),
  });
}

/** Several field changes as one readable line. */
export function formatPublicCropFieldChanges(
  changes: PublicCropFieldChange[],
  t: TFunction,
): string {
  return changes.map((change) => formatPublicCropFieldChange(change, t)).join('; ');
}

export function getRevisionValueLabel(value: unknown, fallback: string): string {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  if (Array.isArray(value)) {
    return value.join(', ');
  }
  if (typeof value === 'object') {
    return JSON.stringify(value);
  }
  return String(value);
}

/** The placeholder a unit field stores for "no unit" (backend `_EMPTY_UNIT_PLACEHOLDER`). */
const EMPTY_UNIT_PLACEHOLDER = '-';

/**
 * Whether a field holds no value — the backend's `is_unset_crop_value`:
 * nothing, blank or whitespace-only text, the unit placeholder, an empty list
 * or object (e.g. a multilingual text without any language). `0` and `false`
 * are values.
 */
export const isEmptyPublicValue = (value: unknown): boolean => {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') {
    const text = value.trim();
    return text === '' || text === EMPTY_UNIT_PLACEHOLDER;
  }
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
};

export function arePublicValuesEqual(left: unknown, right: unknown): boolean {
  if (isEmptyPublicValue(left) && isEmptyPublicValue(right)) {
    return true;
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return Math.abs(left - right) < Number.EPSILON;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    // Order doesn't carry meaning for these fields (e.g. cultivation_types) —
    // sort before comparing so the same set in a different order isn't
    // reported as changed. Only meaningful for arrays of sortable primitives;
    // arrays of objects (e.g. seed_packages) fall through to their existing
    // JSON.stringify comparison since [...].sort() is a no-op on objects.
    return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
  }
  if (Array.isArray(left) || Array.isArray(right) || (typeof left === 'object' && left !== null) || (typeof right === 'object' && right !== null)) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return left === right;
}
