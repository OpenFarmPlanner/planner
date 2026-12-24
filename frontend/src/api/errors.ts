/**
 * API error handling utilities.
 *
 * Provides centralized functions to extract user-friendly error messages
 * from API responses, primarily from Django REST Framework validation errors.
 */

import axios, { AxiosError } from 'axios';
import i18n from 'i18next';
import { isExpectedTransportFailure, reportApplicationIncident, type ApiCategory, type SaveOperation } from './operatorAlerts';
import { formatSeasonDate } from '../seasons/formatSeasonDate';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';

/**
 * Translation function type from i18n.
 */
type TFunction = (key: string, options?: Record<string, unknown>) => string;

/**
 * Backend field names the page namespaces do not label themselves.
 *
 * Resolved through `common:errorFieldLabels.*` so validation errors are shown
 * in the active UI language instead of hardcoded German.
 */
const FALLBACK_LABEL_FIELDS = [
  'area_input_value',
  'area_input_unit',
  'area_usage_sqm',
  'area_sqm',
  'planting_date',
  'harvest_date',
  'harvest_end_date',
  'quantity',
  'cultivation_type',
  'planning_type',
  'crop',
  'bed',
  'field',
  'location',
  'non_field_errors',
  'clearing_date',
  'season',
  'parcel',
  'site',
  'row_count',
  'row_length_m',
  'row_spacing_m',
  'in_row_spacing_m',
  'planned_harvest_start_date',
  'notes',
  'expires_at',
] as const;

/**
 * The translation of `key`, or undefined when it is missing or names a
 * section rather than a string.
 *
 * Backend field names are looked up as bare keys, and one like `detail` can
 * collide with a whole section of the caller's namespace. `returnObjects`
 * makes i18next hand back that section instead of its "returned an object
 * instead of string" warning text, so the collision is recognised and skipped.
 * `defaultValue: ''` marks the lookup as speculative so production's
 * `missingKeyHandler` and `parseMissingKeyHandler` neither send a spurious
 * `missing_translation` incident nor replace missing keys with a stand-in.
 */
function translateLabel(t: TFunction, key: string): string | undefined {
  const result: unknown = t(key, { returnObjects: true, returnDetails: true, defaultValue: '' });
  const details = result && typeof result === 'object' && 'res' in result ? result : null;
  const language = (t as { lng?: string }).lng ?? i18n.language;
  if (details && 'usedLng' in details && details.usedLng !== language) return undefined;
  const text = details ? details.res : result;
  return typeof text === 'string' && text && text !== key && text !== key.split(':').pop() ? text : undefined;
}

function fieldLabelFallback(t: TFunction, field: string): string | undefined {
  if (!(FALLBACK_LABEL_FIELDS as readonly string[]).includes(field)) {
    return undefined;
  }
  return translateLabel(t, `common:errorFieldLabels.${field}`);
}

function translatedOrFallback(t: TFunction, key: string, fallback: string): string {
  return translateLabel(t, key) ?? fallback;
}


const AREA_INPUT_SPACING_MISSING_MESSAGE =
  'crop spacing data is missing or invalid. cannot calculate area from plant count.';

const backendMessageMap: Record<string, string> = {
  'the harvest end must be on or after the harvest start.': 'plantingPlans:actualDates.harvestErrors.order',
  'this growing area is not available on the planting date.': 'hierarchy:geometryStatus.unavailableForPlan',
  'use a date within the crop’s occupancy.': 'plantingPlans:actualDates.harvestErrors.occupancy',
  'use a date for the selected harvest occurrence.': 'plantingPlans:actualDates.harvestErrors.occurrence',
  'recorded harvests must be ordered by occurrence and cannot overlap.': 'plantingPlans:actualDates.harvestErrors.overlap',
  'select a harvest occurrence in this season.': 'plantingPlans:actualDates.harvestErrors.season',
  'this field is required.': 'validation.required',
  'die fläche dieses beets wird im überlappenden zeitraum überschritten.': 'plantingPlans:validation.areaExceedsRemaining',
  'crop_name_conflict': 'form.cropNameConflict',
  project_crop_limit_reached: 'common:errors.cropLimitReached',
  user_project_limit_reached: 'common:errors.projectLimitReached',
  'duplicate_supplier_name': 'suppliers:duplicateName',
  'ein lieferant mit diesem namen existiert bereits.': 'suppliers:duplicateName',
  'dieses feld ist erforderlich.': 'common:validation.required',
  'bitte geben sie eine gültige url ein.': 'suppliers:invalidUrl',
  'this field may not be blank.': 'common:validation.required',
  'this field may not be null.': 'common:validation.required',
  'enter a valid url.': 'suppliers:invalidUrl',
  'already_member': 'projectInvitations:error.already_member',
  'last_admin': 'projectInvitations:error.last_admin',
  'invalid_email': 'projectInvitations:error.invalid_email',
  'invitation_error': 'projectInvitations:error.invitation_error',
  'a crop with this name already exists.': 'validation.cropNameUnique',
  'a crop with this name and variety already exists.': 'form.duplicateNameVariety',
  'enter a valid email address.': 'validation.invalidEmail',
  'no public crops found': 'errors.noPublicCrops',
  'bed not found.': 'errors.bedNotFound',
  'uploaded file exceeds the 10mb size limit.': 'errors.fileTooLarge',
  'uploaded file is not a valid image.': 'errors.invalidImage',
  'supplier_data_duplicate': 'errors.supplierDataDuplicate',
  'supplier data for this crop already exists.': 'errors.supplierDataDuplicate',
  'supplier_data_missing_supplier': 'errors.supplierDataMissingSupplier',
  'select a supplier or remove the supplier information.': 'errors.supplierDataMissingSupplier',
  'enter a percentage from 0 to 100.': 'crops:form.germinationRateError',
  'germination rate must be between 0 and 100.': 'crops:form.germinationRateError',
  'a priced package must have a unique positive size and unit.': 'crops:form.offerPricedPackageSizeInvalid',
  'enter a non-negative package price with at most four decimal places.': 'crops:form.offerPackagePriceInvalid',
  'select a valid currency.': 'crops:form.offerCurrencyRequired',
  'supplier_specific_tkg_unsupported': 'errors.supplierSpecificTkgUnsupported',
  'supplier-specific thousand-kernel weight is no longer supported.': 'errors.supplierSpecificTkgUnsupported',
  'supplier_project_mismatch': 'errors.supplierProjectMismatch',
  'supplier does not belong to the active project.': 'errors.supplierProjectMismatch',
  'selected_supplier_project_mismatch': 'errors.selectedSupplierProjectMismatch',
  'selected supplier does not belong to the active project.': 'errors.selectedSupplierProjectMismatch',
  'crop_project_mismatch': 'errors.cropProjectMismatch',
  'crop does not belong to the active project.': 'errors.cropProjectMismatch',
  'crop_variety_conflict': 'crops:form.duplicateNameVariety',
  'bed_contains_individual_positions': 'fields:individualPlants.bedDimensionsConflict',
  'layout_preview_stale': 'fields:graphical.cropLayout.previewStale',
  'layout_scene_changed': 'fields:individualPlants.geometryUnknown',
  'layout_scene_required': 'fields:individualPlants.geometryUnknown',
  'layout_needs_measured_parent': 'fields:individualPlants.geometryUnknown',
  'layout_outside_parent': 'fields:individualPlants.generation.layoutOutside',
  'layout_crosses_child_area': 'fields:individualPlants.generation.layoutChildArea',
  'layout_parts_overlap': 'fields:graphical.cropLayout.parts.overlap',
  'layout_parts_resized': 'fields:graphical.cropLayout.parts.resized',
  'crop_layout_move_multi_part': 'fields:graphical.moveSelection.layouts.multiPart',
  'layout_parent_capacity': 'fields:individualPlants.generation.layoutOutside',
  'crop_layout_move_geometry': 'fields:individualPlants.generation.layoutChildArea',
  'graphic_area_child_position_required': 'fields:graphical.draft.positionRequired',
  'graphic_area_move_layout_overlap': 'fields:graphical.moveSelection.layoutOverlap',
  'graphic_area_move_layout_unmeasured': 'fields:individualPlants.geometryUnknown',
  'layout_conversion_pattern': 'fields:graphical.cropLayout.conversion.pattern',
  'layout_conversion_precision': 'fields:graphical.cropLayout.conversion.precision',
  'layout_conversion_limit': 'fields:graphical.cropLayout.conversion.limit',
  'layout_conversion_protected': 'fields:graphical.cropLayout.conversion.protected',
  'layout_conversion_geometry': 'fields:graphical.cropLayout.conversion.geometry',
  'layout_conversion_changed': 'fields:graphical.cropLayout.previewStale',
  'layout_allocation_busy': 'fields:graphical.cropLayout.allocationBusy',
  'layout_overlapping_footprint': 'fields:graphical.cropLayout.overlap',
  'layout_bed_capacity': 'fields:graphical.cropLayout.capacity',
  'bed_capacity_exceeded': 'plantingPlans:areaValidation.remainingLimitTitle',
  'bed_capacity_reduction_unsupported': 'plantingPlans:areaValidation.reductionBlocked.unsupported',
  'layout_area_follows_layout': 'fields:graphical.cropLayout.areaFollowsLayout',
  'layout_placement_unavailable': 'fields:graphical.cropLayout.unavailable',
  'layout_placement_protected': 'fields:graphical.cropLayout.protectedAllocation',
  'layout_confirmation_required': 'fields:graphical.cropLayout.corrections.useGraphic',
  'layout_work_changed': 'fields:graphical.cropLayout.corrections.changed',
  'layout_request_changed': 'fields:individualPlants.requestChanged',
  'planned_harvest_before_planting': 'plantingPlans:plannedHarvest.invalidStart',
  'planned_harvest_wrong_order': 'plantingPlans:plannedHarvest.invalidEnd',
  'parcel_contains_individual_positions': 'fields:individualPlants.dimensionsConflict',
  'geometry_preview_required': 'hierarchy:geometryChange.notSaved',
  'geometry_area_retired': 'hierarchy:geometryChange.errors.geometry_area_retired',
  'area_in_use': 'hierarchy:removal.inUse',
  'area_last_location': 'hierarchy:removal.findings.area_last_location',
  'geometry_undo_done': 'hierarchy:geometryChange.errors.geometry_undo_done',
  'geometry_undo_changed': 'hierarchy:geometryChange.errors.geometry_undo_changed',
  'geometry_undo_blocked': 'hierarchy:geometryChange.errors.geometry_undo_blocked',
  'season_copy_no_preceding_source': 'navigation:seasonSwitcher.copyDialog.noPrecedingSource',
  'season_copy_source_not_preceding': 'navigation:seasonSwitcher.copyDialog.sourceChanged',
  'first_season_unavailable': 'navigation:firstSeason.unavailable',
  'this crop species already exists or has already been proposed.': 'library.publishWizard.speciesAlreadyExists',
  'please enter a valid numeric value, e.g. 3.9.': 'validation.invalidNumberExample',
  // Namespaced explicitly: callers resolve `t` in their page namespace, which
  // does not carry these planting-plan area keys.
  'area input value must be greater than 0.': 'common:validation.areaInputPositive',
  'crop must be selected to input area as plant count.': 'common:validation.areaInputPlantsCropRequired',
  [AREA_INPUT_SPACING_MISSING_MESSAGE]: 'common:validation.areaInputPlantsSpacingMissing',
  public_crop_protected_field_requires_review: 'crops:library.provenance.errors.protectedRequiresReview',
};

/**
 * Code of the backend's `guest_demo_forbidden_response`: the anonymous guest
 * demo tried a side effect it is not allowed (see `accounts/demo_access.py`).
 */
export const GUEST_DEMO_RESTRICTED_CODE = 'guest_demo_restricted';

/**
 * A non-moderator tried to edit a public library entry directly; ordinary
 * users contribute from their own crops instead (`farm/crops/views/public.py`).
 */
export const LIBRARY_EDITOR_MODERATOR_REQUIRED_CODE = 'library_editor_moderator_required';

/**
 * A non-moderator tried to modify or bypass a protected field group in the
 * public crop library without moderation review (#2418).
 */
export const PUBLIC_CROP_PROTECTED_FIELD_CODE = 'public_crop_protected_field_requires_review';

const authenticationExpiredDetails = new Set([
  'authentication credentials were not provided.',
  'not authenticated',
]);

function getResponseDetail(data: unknown): string | null {
  if (!data || typeof data !== 'object' || !('detail' in data)) {
    return null;
  }
  const detail = data.detail;
  return typeof detail === 'string' ? detail : null;
}

function isAuthenticationExpiredDetail(detail: string | null): boolean {
  if (!detail) {
    return false;
  }
  return authenticationExpiredDetails.has(detail.trim().toLowerCase());
}

const canonicalFields: Record<string, string> = {
  actual_sowing_date: 'plantingPlans:actualDates.actualLabels.sowing',
  actual_transplanting_date: 'plantingPlans:actualDates.actualLabels.transplanting',
  actual_harvest_start_date: 'plantingPlans:actualDates.actualLabels.harvestStart',
  recorded_harvest_end_date: 'plantingPlans:actualDates.actualLabels.harvestEnd',
  germination_pretreatment: 'crops:germination.fields.germination_pretreatment',
  pests_diseases: 'crops:plantHealth.notes',
  soil_description: 'hierarchy:siteConditions.labels.soil_description',
  wind_exposure: 'hierarchy:siteConditions.labels.wind_exposure',
  water_supply: 'hierarchy:siteConditions.labels.water_supply',
  rotation_break_years: 'crops:form.rotationBreakYears',
  expected_yield: 'crops:form.expectedYield',
  thousand_kernel_weight_g: 'crops:form.thousandKernelWeightLabel',
  homepage_url: 'suppliers:homepage',
  supplier_product_name: 'crops:form.supplierProductNameLabel',
  supplier_product_url: 'crops:form.supplierProductUrl',
  source_url: 'crops:form.supplierSourceUrl',
  germination_rate: 'crops:form.germinationRate',
  packaging_sizes: 'crops:form.packageSizesGroup',
  package_currency: 'crops:form.offerCurrency',
  seed_rate_value: 'crops:form.seedRateValue',
  seed_rate_unit: 'crops:form.seedRateUnit',
  seed_rate_direct_value: 'crops:form.seedRateDirectValue',
  seed_rate_direct_unit: 'crops:form.seedRateDirectUnit',
  seed_rate_pre_cultivation_value: 'crops:form.seedRatePreCultivationValue',
  seed_rate_pre_cultivation_unit: 'crops:form.seedRatePreCultivationUnit',
  growth_duration_days: 'crops:form.growthDurationDays',
  harvest_duration_days: 'crops:form.harvestDurationDays',
  standing_time_years: 'crops:siteHealth.fields.standing_time_years',
  first_harvest_delay_years: 'crops:annualHarvest.delay',
  annual_harvest_window: 'crops:annualHarvest.window',
  crop_species: 'crops:history.fieldLabels.cropSpecies',
};
const structuredValidationKeys: Record<string, string> = {
  required: 'common:validation.required', null: 'common:validation.required', blank: 'common:validation.required',
  invalid_integer: 'common:validation.integer', invalid: 'auth:error.messages.invalid',
  min_length: 'auth:error.messages.tooShort', max_length: 'auth:error.messages.tooLong',
  min_value: 'common:validation.minValue', max_value: 'common:validation.maxValue',
  max_digits: 'common:validation.numberTooLarge', max_whole_digits: 'common:validation.numberTooLarge',
  max_decimal_places: 'common:validation.maxDecimalPlaces',
  does_not_exist: 'common:validation.relatedMissing', project_mismatch: 'common:validation.notInProject',
  // API-token expiry dates (`farm/agent_api/serializers.py`, #2766).
  expiry_in_past: 'common:validation.expiryInPast',
  expiry_too_far: 'common:validation.expiryTooFar',
  direct_edit_expiry_required: 'common:validation.expiryDirectEditRequired',
  direct_edit_expiry_too_far: 'common:validation.expiryDirectEditTooFar',
  // Growing methods (`farm/crops/serializers/crops.py`, `farm/planning/serializers.py`, #2912);
  // the crop form maps the crop-side codes to the method itself (crops/growingMethodServerErrors.ts).
  growing_methods_on_variety: 'crops:growingMethods.errors.onVariety',
  growing_method_unknown: 'crops:growingMethods.errors.unknown',
  growing_method_name_duplicate: 'crops:growingMethods.errors.nameDuplicate',
  growing_method_cultivation_type_not_offered: 'crops:growingMethods.errors.cultivationTypeNotOffered',
  growing_method_id_duplicate: 'crops:growingMethods.errors.idDuplicate',
  growing_method_not_offered: 'plantingPlans:validation.growingMethodNotOffered',
  growing_method_cultivation_type_mismatch: 'plantingPlans:validation.growingMethodCultivationTypeMismatch',
  invalid_currency: 'crops:form.offerCurrencyRequired',
  invalid_package_price: 'crops:form.offerPackagePriceInvalid',
  invalid_priced_package_size: 'crops:form.offerPricedPackageSizeInvalid',
  // Crop seed-rate writes (`farm/crops/serializers/crops.py`, `seed_rates.py`, #2799).
  seed_rate_unit_required: 'crops:form.seedRateUnitRequired',
  seed_rate_value_positive: 'crops:form.seedRateValueRequired',
  seed_rate_unit_unsupported: 'crops:form.seedRateUnitUnsupported',
  seed_rate_whole_number_required: 'crops:form.seedRateValueWholeNumberRequired',
  seed_rate_below_unit_minimum: 'crops:form.seedRateValueBelowMinimum',
  // Planting-plan writes (`farm/planning/serializers.py`, #2471).
  perennial_planting_date_required: 'plantingPlans:validation.perennialPlantingDateRequired',
  planning_type_origin_season_required: 'plantingPlans:validation.planningTypeOriginSeasonRequired',
  planning_type_change_recorded_harvest: 'plantingPlans:validation.planningTypeChangeRecordedHarvest',
  clearing_date_required: 'plantingPlans:validation.clearingDateRequired',
  clearing_before_planting: 'plantingPlans:perennial.invalidDate',
  clearing_date_out_of_range: 'plantingPlans:validation.clearingDateOutOfRange',
  productive_lifespan_missing: 'plantingPlans:validation.productiveLifespanMissing',
  harvest_needs_crop_and_planting: 'plantingPlans:validation.harvestNeedsCropAndPlanting',
  perennial_harvest_seasonal: 'plantingPlans:validation.perennialHarvestSeasonal',
  active_season_required: 'plantingPlans:validation.activeSeasonRequired',
  growing_area_unavailable: 'hierarchy:geometryStatus.unavailableForPlan',
  area_input_positive: 'common:validation.areaInputPositive',
  area_input_crop_required: 'common:validation.areaInputPlantsCropRequired',
  area_input_spacing_missing: 'common:validation.areaInputPlantsSpacingMissing',
  rows_need_row_count: 'plantingPlans:validation.rowsNeedRowCount',
  rows_not_for_individual_plants: 'plantingPlans:validation.rowsNotForIndividualPlants',
};
/** Codes whose message already names what is wrong, so no field label is prefixed. */
const standaloneCodes: Record<string, string> = {
  crop_variety_conflict: 'crops:form.duplicateNameVariety',
  // A species a merge or swap retired, chosen for a new crop (`farm/crops/serializers/crops.py`, #2762).
  crop_species_retired: 'crops:form.cropSpeciesRetired',
  planting_date_outside_season: 'plantingPlans:validation.plantingDateOutsideSeason',
  // A recorded harvest before the crop is on site (`farm/planning/serializers.py`, #1252).
  actual_harvest_before_planting: 'plantingPlans:actualDates.harvestErrors.occupancy',
  // A planting, sowing or transplanting date moved past a stored recorded harvest (#1252).
  occupancy_after_recorded_harvest: 'plantingPlans:actualDates.harvestErrors.afterRecordedHarvest',
  crop_or_bed_required: 'plantingPlans:validation.cropOrBedRequired',
  individual_planting_date_required: 'plantingPlans:validation.plantingDateRequired',
  // Growing-area size rules (`farm/services/area_containment.py`, #2593).
  bed_larger_than_parcel: 'hierarchy:validation.bedLargerThanParcel',
  parcel_larger_than_location: 'hierarchy:validation.parcelLargerThanLocation',
  area_too_large: 'hierarchy:validation.areaTooLarge',
  // A name already used at the location or in the parcel (`farm/structure/serializers.py`, #3011).
  field_name_taken: 'hierarchy:validation.duplicateFieldName',
  bed_name_taken: 'hierarchy:validation.duplicateBedName',
};
const areaNameTakenCodes = new Set(['field_name_taken', 'bed_name_taken']);
const areaContainmentCodes = new Set(['bed_larger_than_parcel', 'parcel_larger_than_location']);
const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
/** Notes and free texts with a server length limit (#1252). */
const freeTextLimitFields = new Set([
  'notes', 'description', 'address', 'soil_description', 'wind_exposure', 'water_supply',
  'germination_pretreatment', 'pests_diseases',
]);

type StructuredParams = { limit?: number; start?: string; end?: string };

/** The parameters of a structured error: a number limit and season dates. */
function structuredParams(value: object): StructuredParams | undefined {
  const record = value as Record<string, unknown>;
  const params: StructuredParams = {};
  const limit = typeof record.limit === 'number' || typeof record.limit === 'string' ? Number(record.limit) : NaN;
  if (Number.isFinite(limit)) params.limit = limit;
  for (const name of ['start', 'end'] as const) {
    const date = record[name];
    if (typeof date === 'string' && isoDatePattern.test(date)) params[name] = date;
  }
  return Object.keys(params).length ? params : undefined;
}

/** `text` with the parameters filled in, formatted for the language of `t`. */
function interpolateParams(text: string, params: StructuredParams | undefined, t: TFunction): string {
  if (!params) return text;
  const locale = resolveLocaleFromLanguage((t as { lng?: string }).lng ?? i18n.resolvedLanguage);
  const values: Record<string, string> = {};
  if (params.limit !== undefined) values.limit = new Intl.NumberFormat(locale).format(params.limit);
  if (params.start) values.start = formatSeasonDate(params.start, locale);
  if (params.end) values.end = formatSeasonDate(params.end, locale);
  return Object.entries(values).reduce((result, [name, value]) => result.replaceAll(`{{${name}}}`, value), text);
}
const expectedFallbackCodes = new Set(['public_crop_publishing_checks_failed']);
const bareFields = new Set(['name', 'description', 'email', 'category']);

function resolveFieldLabel(t: TFunction, field: string): string | undefined {
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(field)) return undefined;
  const canonical = Object.hasOwn(canonicalFields, field) ? canonicalFields[field] : undefined;
  return (canonical && translateLabel(t, canonical))
    ?? translateLabel(t, `fields.${field}`) ?? translateLabel(t, `columns.${field}`)
    ?? (bareFields.has(field) ? translateLabel(t, field) : undefined) ?? fieldLabelFallback(t, field);
}

const urlFields = new Set(['supplier_product_url', 'source_url', 'homepage_url']);

type ValidationToken = {
  key?: string; code?: string; count?: number; params?: StructuredParams; standalone?: boolean; failure?: ApiCategory;
};

function structuredValidationToken(value: { code: string }, field: string): ValidationToken {
  const { code } = value;
  if (field === 'area_sqm' && (code === 'max_digits' || code === 'max_whole_digits')) return { key: 'hierarchy:validation.areaTooLarge', standalone: true };
  if (code === 'invalid' && urlFields.has(field)) return { key: 'suppliers:invalidUrl', code };
  const params = structuredParams(value);
  if (params?.limit !== undefined && Number.isInteger(params.limit) && params.limit >= 0) {
    if (code === 'max_length') return { key: 'auth:error.messages.maxLength', count: params.limit, code, params };
    if (code === 'min_length') return { key: 'auth:error.messages.minLength', count: params.limit, code, params };
  }
  if (Object.hasOwn(standaloneCodes, code)) return { key: standaloneCodes[code], code, params, standalone: true };
  return Object.hasOwn(structuredValidationKeys, code)
    ? { key: structuredValidationKeys[code], code, params } : { failure: 'unknown_code', code };
}

function validationToken(value: unknown, field: string, operation: SaveOperation): ValidationToken {
  if (value && typeof value === 'object' && 'code' in value && typeof value.code === 'string') {
    return structuredValidationToken(value as { code: string }, field);
  }
  if (typeof value !== 'string') return { failure: 'invalid_shape' };
  const normalized = value.trim().toLowerCase();
  if (field === 'area_sqm' && (normalized === 'max_digits'
    || /^ensure that there are no more than \d{1,2} digits(?: in total| before the decimal point)?\.?$/.test(normalized))) {
    return { key: 'hierarchy:validation.areaTooLarge', standalone: true };
  }
  if (normalized === 'a valid integer is required.') {
    // The rotation editor already checked and normalized this value before sending.
    return operation === 'crop_save' && field === 'rotation_break_years'
      ? { failure: 'unknown_message', code: 'invalid_integer' }
      : { key: 'common:validation.integer', code: 'invalid_integer' };
  }
  const match = /^ensure this field has at least (\d{1,8}) characters\.$/i.exec(value);
  if (match) return { key: 'validation.minLength', count: Number(match[1]), code: 'min_length' };
  if ((operation === 'supplier_save' && (field === 'name' || field === 'homepage_url'))
    || (operation === 'crop_save' && field === 'supplier_product_name')
    || freeTextLimitFields.has(field)) {
    const limit = /^ensure this field has no more than (\d{1,8}) characters\.$/i.exec(value);
    if (limit) return { key: 'auth:error.messages.maxLength', count: Number(limit[1]), code: 'max_length' };
  }
  if (operation === 'crop_save' && (field === 'expected_yield' || field === 'thousand_kernel_weight_g')) {
    const decimalPlaces = /^ensure that there are no more than (\d{1,2}) decimal places\.?$/.exec(normalized);
    if (decimalPlaces) {
      return {
        key: 'common:validation.maxDecimalPlaces',
        code: 'max_decimal_places',
        params: { limit: Number(decimalPlaces[1]) },
      };
    }
    if (/^ensure that there are no more than \d{1,2} digits(?: in total| before the decimal point)?\.?$/.test(normalized)) {
      return { key: 'common:validation.numberTooLarge', code: 'max_whole_digits' };
    }
  }
  return Object.hasOwn(backendMessageMap, normalized)
    ? { key: backendMessageMap[normalized] } : { failure: 'unknown_message' };
}

function visitValidation(
  root: unknown, consume: (field: string, value: unknown, sourceField: string) => void,
): void {
  let remaining = 100;
  function visit(value: unknown, field: string, depth: number, sourceField = ''): void {
    if (--remaining < 0 || depth > 6) {
      consume(field, undefined, sourceField);
      return;
    }
    if (value && typeof value === 'object' && !('code' in value && typeof value.code === 'string')) {
      const entries = Object.entries(value);
      if (!entries.length) consume(field, undefined, sourceField);
      for (const [nested, entry] of entries) {
        const child = Array.isArray(value) ? field : nested;
        visit(entry, child, depth + 1, depth === 0 ? child : sourceField);
        if (remaining < 0) break;
      }
    } else {
      consume(field, value, sourceField);
    }
  }
  visit(root, '', 0);
}

export function isRequiredFieldError(error: unknown, field: string): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return false;
  const data = error.response.data;
  const value = data?.field_errors?.[field] ?? data?.[field];
  return (Array.isArray(value) ? value : [value]).some(entry => {
    const key = validationToken(entry, field, 'api_action').key;
    return key === 'common:validation.required' || key === 'validation.required';
  });
}

function hasFieldErrorCode(error: unknown, field: string, codes: ReadonlySet<string>): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return false;
  const entries: unknown = error.response.data?.field_errors?.[field];
  return (Array.isArray(entries) ? entries : [entries]).some(entry => (
    !!entry && typeof entry === 'object' && 'code' in entry
    && typeof entry.code === 'string' && codes.has(entry.code)
  ));
}

/** Whether a growing-area save was rejected because a bed or parcel would be larger than its parent. */
export function isAreaContainmentError(error: unknown): boolean {
  return hasFieldErrorCode(error, 'area_sqm', areaContainmentCodes);
}

/** Whether a growing-area save was rejected because the parcel or bed name is already taken. */
export function isAreaNameTakenError(error: unknown): boolean {
  // A bulk bed creation reports it under `beds`.
  return ['name', 'beds'].some(field => hasFieldErrorCode(error, field, areaNameTakenCodes));
}

/** Whether a planting-plan save was rejected because the planned planting date lies outside its season. */
export function isPlantingDateOutsideSeasonError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return false;
  const entries: unknown = error.response.data?.field_errors?.planting_date;
  return (Array.isArray(entries) ? entries : [entries]).some(entry => (
    !!entry && typeof entry === 'object' && 'code' in entry && entry.code === 'planting_date_outside_season'
  ));
}

export class InvalidSaveResponse extends Error {}

/** Resolve only application-owned translation keys. Payload strings never become UI text. */
export function extractApiErrorMessage(
  error: unknown, t: TFunction, fallbackMessage: string, operation: SaveOperation = 'api_action',
  onFields?: (messages: Record<string, string>) => void,
): string {
  const fallback = () => translateLabel(t, 'common:errors.generic') ?? fallbackMessage;
  const unresolvedFallback = () => translateLabel(
    t,
    operation === 'api_action' ? 'common:errors.unresolvedAction' : 'common:errors.unresolvedSave',
  ) ?? fallback();
  if (isExpectedTransportFailure(error)) return fallbackMessage;
  if (!axios.isAxiosError(error)) {
    if (operation !== 'api_action' && (error instanceof InvalidSaveResponse || error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError)) {
      reportApplicationIncident(error, 'save_failure', operation);
    }
    return operation === 'api_action' ? translatedOrFallback(t, 'errors.generic', fallbackMessage) : fallbackMessage;
  }
  const status = error.response?.status;
  const data: unknown = error.response?.data;
  if (isAuthenticationExpiredError(error)) {
    return translateLabel(t, 'common:errors.sessionExpired')
      ?? translatedOrFallback(t, 'errors.sessionExpired', fallbackMessage);
  }
  if (isGuestDemoRestrictedError(error)) return translatedOrFallback(t, 'common:guestDemo.restricted', fallbackMessage);
  if (isMissingProjectHeaderError(error)) return fallbackMessage;
  if (classifyUnavailableResponse(error)) return unavailableMessage(error, t) ?? fallbackMessage;
  if (status === 503 && extractApiErrorCode(error) === 'email_send_failed') {
    return translatedOrFallback(t, 'projectInvitations:error.email_send_failed', fallbackMessage);
  }
  if (status !== 400 && status !== 409) {
    if (operation !== 'api_action' && status && [405, 415, 422].includes(status)) {
      reportApplicationIncident(error, 'save_failure', operation, status);
    }
    return fallbackMessage;
  }

  let unresolved = false;
  let sourceField = '';
  function failed(category: ApiCategory, field = '', code = '') {
    if (!unresolved) reportApplicationIncident(error, category, operation, status, field, code, { sourceField });
    unresolved = true;
  }
  function localized(key: string, field: string, code: string): string | undefined {
    const value = translateLabel(t, key) ?? (!key.includes(':') ? translateLabel(t, `common:${key}`) : undefined);
    if (!value) failed('missing_translation', field, code);
    return value;
  }
  const object = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  const code = object?.code;
  const fieldPayload = code === 'invalid_supplier_payload' && object
    ? Object.fromEntries(Object.entries(object).filter(([field]) => field !== 'code' && field !== 'detail'))
    : code === 'validation_error' ? object?.field_errors : undefined;
  if (!fieldPayload && (typeof code === 'string' || (object && Object.keys(object).length === 1 && 'detail' in object))) {
    if (typeof code === 'string' && expectedFallbackCodes.has(code)) return fallbackMessage;
    const token = typeof code === 'string' ? code : object?.detail;
    const key = typeof token === 'string' ? backendMessageMap[token.toLowerCase()] : undefined;
    if (typeof key === 'string') {
      const message = localized(key, '', typeof code === 'string' ? code : '');
      if (message) {
        if (code === 'duplicate_supplier_name') onFields?.({ name: message });
        return message;
      }
    } else if (status === 400) {
      failed(typeof code === 'string' ? 'unknown_code' : 'unknown_message');
    }
    return unresolved ? unresolvedFallback() : fallbackMessage;
  }
  if (status === 409) return fallbackMessage;
  // A bulk bed creation adds `taken_names` as data; the one message explains the whole rejection.
  if (hasFieldErrorCode(error, 'beds', areaNameTakenCodes)) {
    return localized('hierarchy:validation.duplicateBedName', 'beds', 'bed_name_taken') ?? unresolvedFallback();
  }

  const messages: string[] = [];
  const fieldMessages: Record<string, string> = {};
  visitValidation(fieldPayload ?? data, (field, value, rootField) => {
    // The response header describes top-level fields, never a nested key with the same name.
    sourceField = rootField;
    const token = validationToken(value, field, operation);
    const label = field ? resolveFieldLabel(t, field) : undefined;
    if (field && !label) {
      failed(Object.hasOwn(canonicalFields, field) ? 'missing_translation' : 'unknown_field', field, token.code);
      return;
    }
    if (!token.key) {
      failed(token.failure ?? 'unknown_message', field, token.code);
      return;
    }
    const translated = localized(token.key, field, token.code ?? '');
    if (!translated) return;
    const counted = token.count === undefined ? translated : translated.replace('{{count}}', String(token.count));
    const message = interpolateParams(counted, token.params, t);
    messages.push(label && !token.standalone ? `${label}: ${message}` : message);
    if (field) fieldMessages[field] = [fieldMessages[field], message].filter(Boolean).join(' ');
  });
  if (unresolved) messages.push(unresolvedFallback());
  else if (messages.length) onFields?.(fieldMessages);
  return messages.join('\n') || fallback();
}

/**
 * Whether a planting-plan save was rejected because the selected crop has no
 * usable spacing, so the area cannot be derived from a plant count.
 */
export function isAreaInputSpacingMissingError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) {
    return false;
  }
  const data: unknown = error.response.data;
  if (!data || typeof data !== 'object' || !('area_input_unit' in data)) {
    return false;
  }
  const messages = data.area_input_unit;
  const list = Array.isArray(messages) ? messages : [messages];
  return list.some((message) => (
    typeof message === 'string'
    && message.trim().toLowerCase() === AREA_INPUT_SPACING_MISSING_MESSAGE
  ));
}


/**
 * Extracts the stable `code` field OpenFarmPlanner's `api_error_response`
 * always attaches to a structured rejection (e.g. `crop_link_owned`,
 * `crop_species_unchanged`), or `undefined` for a non-Axios error or a
 * response with no such code.
 */
/** Localize an application-owned code that a successful save reports as a warning. */
export function translateApiWarningCode(code: string, t: TFunction, fallbackMessage: string): string {
  const key = Object.hasOwn(backendMessageMap, code) ? backendMessageMap[code] : undefined;
  return (key && translateLabel(t, key)) ?? fallbackMessage;
}

const DATA_CEILING_MESSAGE_KEYS: Record<string, string> = {
  project_crop_limit_reached: 'common:errors.cropLimitReached',
  user_project_limit_reached: 'common:errors.projectLimitReached',
};

/** The localized message for a refused write at a project's or account's data ceiling (#2379). */
export function dataCeilingMessage(error: unknown, t: TFunction): string | undefined {
  const code = extractApiErrorCode(error);
  return code && Object.hasOwn(DATA_CEILING_MESSAGE_KEYS, code) ? t(DATA_CEILING_MESSAGE_KEYS[code]) : undefined;
}

export function extractApiErrorCode(error: unknown): string | undefined {
  if (!axios.isAxiosError(error)) {
    return undefined;
  }
  const data = error.response?.data as { code?: string } | undefined;
  return data?.code;
}

/**
 * Whether the backend rejected the request because the anonymous guest demo
 * may not perform it. Its `detail` is English developer text, so callers that
 * show their own fixed error message should show the demo explanation instead.
 */
export function isGuestDemoRestrictedError(error: unknown): boolean {
  return extractApiErrorCode(error) === GUEST_DEMO_RESTRICTED_CODE;
}

/**
 * Codes of the backend's maintenance gate (`config/maintenance_middleware.py`):
 * `write_locked` refuses writes only, `maintenance` refuses every request.
 */
export const MAINTENANCE_REFUSAL_CODES: ReadonlySet<string> = new Set(['maintenance', 'write_locked']);
const WRITE_METHODS: ReadonlySet<string> = new Set(['post', 'put', 'patch', 'delete']);

export type UnavailableKind = 'maintenance' | 'unavailable';

/**
 * Sorts a response that says "the backend is not serving right now":
 * `maintenance` is a deliberate 503 from the deploy gate, `unavailable` is
 * what a proxy answers while the backend restarts (502/504). A bare 503 is not
 * sorted here. `write` tells whether the failed request was a write, whose
 * outcome is certain only for `maintenance` (the gate refused it before any
 * work) and unknown for `unavailable`.
 */
export function classifyUnavailableResponse(
  error: unknown,
): { kind: UnavailableKind; write: boolean } | null {
  if (!axios.isAxiosError(error)) return null;
  const status = error.response?.status;
  if (status !== 502 && status !== 503 && status !== 504) return null;
  const code = extractApiErrorCode(error);
  const write = WRITE_METHODS.has((error.config?.method ?? 'get').toLowerCase());
  if (status === 503 && typeof code === 'string' && MAINTENANCE_REFUSAL_CODES.has(code)) {
    return { kind: 'maintenance', write };
  }
  // A bare 503 is an ordinary failure of that endpoint and keeps its own message.
  return status === 503 ? null : { kind: 'unavailable', write };
}

/**
 * The localized "being updated" / "unreachable" text for a response of the
 * kind `classifyUnavailableResponse` recognises, or undefined for any other
 * error. For callers that show their own message for most failures.
 */
export function unavailableMessage(error: unknown, t: TFunction): string | undefined {
  const unavailable = classifyUnavailableResponse(error);
  return unavailable
    ? translateLabel(t, `common:errors.${unavailable.kind}${unavailable.write ? 'Save' : 'Load'}`)
    : undefined;
}

/** Whether the deploy gate refused the request, so nothing was changed on the server. */
export function isMaintenanceRefusalError(error: unknown): boolean {
  return classifyUnavailableResponse(error)?.kind === 'maintenance';
}

/**
 * Detects whether an Axios request was canceled/aborted by the client.
 */
export function isApiRequestCanceled(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }
  const axiosError = error as AxiosError;
  return axiosError.code === 'ERR_CANCELED';
}

/**
 * Detects stale or missing browser sessions reported by Django REST Framework.
 */
export function isAuthenticationExpiredError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }
  const axiosError = error as AxiosError;
  const status = axiosError.response?.status;
  if (status !== 401 && status !== 403) {
    return false;
  }
  return isAuthenticationExpiredDetail(getResponseDetail(axiosError.response?.data));
}

/**
 * Detects the backend rejecting a request for lacking (or mismatching) the
 * `X-Project-Id` header that scopes it to a project — see
 * `farm/project_context.py` `get_active_project_or_400`. httpClient attaches
 * that header from `localStorage` fresh on every request, so this is
 * transient whenever it races a concurrent change to that value (e.g. another
 * browser tab for the same origin starting or ending its own session —
 * `localStorage` and the session cookie are both shared across tabs) rather
 * than a real permission problem; httpClient retries once on this shape.
 */
export function isMissingProjectHeaderError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) {
    return false;
  }
  const axiosError = error as AxiosError;
  if (axiosError.response?.status !== 400) {
    return false;
  }
  const data = axiosError.response.data as { project?: unknown } | undefined;
  return typeof data?.project === 'string' && data.project.includes('X-Project-Id header');
}


/** Whether a history Undo of a geometry change was refused by its checks (#1634). */
export function isGeometryUndoConflict(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 409) return false;
  const code: unknown = (error.response.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && code.startsWith('geometry_undo_');
}

export type GraphicSaveErrorCause =
  | 'offline'
  | 'timeout'
  | 'server'
  | 'forbidden'
  | 'notFound'
  | 'sessionExpired'
  | 'maintenance'
  | 'unavailable'
  | 'guestDemo'
  | 'specific'
  | 'unknown';

export interface GraphicSaveError {
  /** First sentence: names what was not saved (or for timeout/unavailable, that saving was not confirmed). */
  headline: string;
  /** Second line: cause and next step when a transport or HTTP cause explains the failure. */
  detail?: string;
  /** Combined display text (`headline` plus optional `\n${detail}`). */
  message: string;
  /** Whether offering "Try again" can succeed. */
  retryable: boolean;
  /** Classified cause for callers and tests. */
  cause: GraphicSaveErrorCause;
}

const RETRYABLE_SPECIFIC_CODES: ReadonlySet<string> = new Set([
  'layout_allocation_busy',
  'graphic_area_move_busy',
  'geometry_undo_busy',
  'layout_preview_stale',
  'layout_conversion_changed',
  'individual_geometry_changed',
  'individual_append_changed',
  'individual_placement_changed',
]);

const GRAPHIC_FALLBACK_SENTINEL = '__ofp_graphic_save_fallback__';

function isRequestTimeoutError(error: unknown): boolean {
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === 408 || status === 504) return true;
    if (!error.response) {
      return error.code === 'ECONNABORTED'
        || error.code === 'ETIMEDOUT'
        || /\btimeout\b/i.test(error.message);
    }
    return false;
  }
  return error instanceof Error && error.name === 'TimeoutError';
}

function isNoConnectionError(error: unknown): boolean {
  if (axios.isAxiosError(error)) {
    return !error.response && error.code !== 'ERR_CANCELED';
  }
  return error instanceof Error && (
    error.name === 'NetworkError'
    || ['failed to fetch', 'networkerror when attempting to fetch resource.', 'load failed']
      .includes(error.message.trim().toLowerCase())
  );
}

function graphicSaveResult(
  headline: string,
  detail: string | undefined,
  retryable: boolean,
  cause: GraphicSaveErrorCause,
): GraphicSaveError {
  const cleanDetail = detail && detail !== headline ? detail : undefined;
  return {
    headline,
    detail: cleanDetail,
    message: cleanDetail ? `${headline}\n${cleanDetail}` : headline,
    retryable,
    cause,
  };
}

/**
 * Maps a failed Graphic write to a localized first sentence naming what was
 * affected, an optional second line with the cause and next step, and whether
 * retrying can succeed (#2777). Never exposes HTTP status codes or raw server text.
 */
export function explainGraphicSaveError(
  error: unknown,
  t: TFunction,
  options: {
    fallback: string;
    unconfirmedFallback?: string;
    operation?: SaveOperation;
  },
): GraphicSaveError {
  const { fallback, unconfirmedFallback = fallback, operation = 'api_action' } = options;
  if (isGuestDemoRestrictedError(error)) {
    return graphicSaveResult(
      translatedOrFallback(t, 'common:guestDemo.restricted', fallback),
      undefined,
      false,
      'guestDemo',
    );
  }
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (isAuthenticationExpiredError(error) || status === 401) {
    const detail = translateLabel(t, 'common:errors.sessionExpired')
      ?? translateLabel(t, 'errors.sessionExpired');
    return graphicSaveResult(fallback, detail, false, 'sessionExpired');
  }
  const unavailable = classifyUnavailableResponse(error);
  if (unavailable?.kind === 'maintenance') {
    return graphicSaveResult(fallback, translateLabel(t, 'common:errors.maintenanceSave'), true, 'maintenance');
  }
  if (status === undefined && typeof navigator !== 'undefined' && navigator.onLine === false) {
    return graphicSaveResult(fallback, translateLabel(t, 'common:errors.saveCauses.offline'), true, 'offline');
  }
  if (isRequestTimeoutError(error)) {
    return graphicSaveResult(
      unconfirmedFallback,
      translateLabel(t, 'common:errors.saveCauses.timeout'),
      true,
      'timeout',
    );
  }
  if (unavailable?.kind === 'unavailable') {
    return graphicSaveResult(
      unconfirmedFallback,
      translateLabel(t, 'common:errors.unavailableSave'),
      true,
      'unavailable',
    );
  }
  if (isNoConnectionError(error)) {
    return graphicSaveResult(fallback, translateLabel(t, 'common:errors.saveCauses.offline'), true, 'offline');
  }
  if (status === 403) {
    return graphicSaveResult(fallback, translateLabel(t, 'common:errors.saveCauses.forbidden'), false, 'forbidden');
  }
  if (status === 404) {
    return graphicSaveResult(fallback, translateLabel(t, 'common:errors.saveCauses.notFound'), false, 'notFound');
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return graphicSaveResult(fallback, translateLabel(t, 'common:errors.saveCauses.server'), true, 'server');
  }
  if (status === 400 || status === 409) {
    const extracted = extractApiErrorMessage(error, t, GRAPHIC_FALLBACK_SENTINEL, operation);
    if (extracted !== GRAPHIC_FALLBACK_SENTINEL) {
      const code = extractApiErrorCode(error);
      const retryable = Boolean(code && RETRYABLE_SPECIFIC_CODES.has(code));
      return graphicSaveResult(extracted, undefined, retryable, 'specific');
    }
  }
  const retryable = !(status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429);
  return graphicSaveResult(fallback, undefined, retryable, 'unknown');
}

