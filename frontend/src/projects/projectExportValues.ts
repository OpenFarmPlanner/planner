import { getLocalizedEnumExport } from '../crops/spreadsheetColumns';
import type { MeasurementKind } from '../utils/measurementConversion';
import { metricUnit } from '../utils/measurements';

type Translate = (key: string, options?: Record<string, unknown>) => string;
/** Stored code → i18n key of its UI label. */
type ValueKeys = Readonly<Record<string, string>>;

const keys = (prefix: string, codes: readonly string[]): ValueKeys => (
  Object.fromEntries(codes.map(code => [code, `${prefix}.${code}`]))
);

const SITE_CONDITIONS: Readonly<Record<string, ValueKeys>> = {
  light_condition: keys('hierarchy:siteConditions.values.light_condition', ['sunny', 'partial_shade', 'shade']),
  soil_moisture: keys('hierarchy:siteConditions.values.soil_moisture', ['dry', 'normal', 'moist']),
  irrigation: keys('hierarchy:siteConditions.values.irrigation', ['available', 'unavailable']),
  soil_type: keys('locations:soilType', ['sand', 'loam', 'clay']),
};

const siteConditions = (domain: string): Record<string, ValueKeys> => (
  Object.fromEntries(Object.entries(SITE_CONDITIONS).map(([field, values]) => [`${domain}.${field}`, values]))
);

/** UI vocabulary of the project export's choice columns, by `domain.field`. */
const VALUE_KEYS: Readonly<Record<string, ValueKeys>> = {
  'project.region': keys('projectInvitations:projectRegion.options', ['germany', 'austria', 'switzerland']),
  ...siteConditions('location'),
  'location.exposure': keys('locations:exposure', ['north', 'south', 'east', 'west', 'flat']),
  ...siteConditions('field'),
  'field.cultivation_environment': keys('hierarchy:siteConditions.values.cultivation_environment', ['open_field', 'polytunnel', 'greenhouse']),
  ...siteConditions('bed'),
  'crop.origin_type': keys('projectInvitations:tabular.values.origin_type', ['manual', 'imported']),
  'crop.creation_origin': keys('crops:bulkDelete.origin', ['manual', 'file_import', 'library_import']),
  'crop_supplier_data.seed_status': keys('crops:form.seedStatusOptions', ['organic', 'in_conversion', 'conventional', 'unknown']),
  'crop_supplier_data.seed_exemption_status': keys('crops:form.seedExemptionStatusOptions', ['approved', 'not_approved', 'not_required', 'unknown']),
  'seed_package.size_unit': { g: 'common:units.grams', seeds: 'crops:library.page.packageUnits.seeds' },
  'crop_task_template.reference_event': keys('dashboard:events', ['propagation_start', 'sowing', 'planting', 'harvest_start', 'harvest_end', 'calendar_date']),
  'crop_task_template.repeat_until': {
    count: 'crops:taskTemplates.count', harvest_start: 'dashboard:events.harvest_start', harvest_end: 'dashboard:events.harvest_end',
  },
  'crop_companion.kind': { good: 'crops:companions.goodColumn', bad: 'crops:companions.badColumn' },
  'crop_companion.reason': keys('crops:companions.reasons', ['competition', 'allelopathy', 'pest_control', 'soil', 'shared_pests_diseases', 'other']),
  'planting_plan.cultivation_type': {
    direct_sowing: 'plantingPlans:cultivationTypesLong.directSowing',
    pre_cultivation: 'plantingPlans:cultivationTypesLong.preCultivation',
    purchased_transplant: 'plantingPlans:cultivationTypesLong.purchasedTransplant',
  },
  'growing_method.cultivation_type': {
    direct_sowing: 'plantingPlans:cultivationTypesLong.directSowing',
    pre_cultivation: 'plantingPlans:cultivationTypesLong.preCultivation',
  },
  'planting_plan.planning_type': keys('plantingPlans:planningTypes', ['single_cycle', 'perennial']),
  'crop_loss.loss_type': keys('plantingPlans:cropLosses.types', ['total', 'partial']),
  'crop_loss.cause': keys('plantingPlans:cropLosses.causes', ['frost', 'drought', 'waterlogging', 'pests', 'disease', 'other']),
  'crop_loss.extent_unit': keys('plantingPlans:cropLosses.units', ['percent', 'plants', 'sqm']),
  'harvest_record.unit': keys('harvests:units', ['kg', 'g', 'piece', 'bunch']),
  'harvest_record.conversion_source': keys('harvests:conversionSources', ['crop', 'library', 'manual']),
  'task.status': { ...keys('dashboard:board.status', ['pending', 'in_progress', 'completed']), cancelled: 'common:tableExport.cancelled' },
  'task.origin': keys('dashboard:board.origin', ['manual', 'automatic', 'template']),
  'timing_window.kind': keys('crops:timingWindows.categoryHeadings', ['pre_cultivation', 'direct_sowing', 'planting', 'harvest']),
  'timing_window.unit': { decade: 'crops:timingWindows.decade', iso_week: 'crops:timingWindows.week' },
  'timing_window.environment': keys('hierarchy:siteConditions.values.cultivation_environment', ['open_field', 'polytunnel', 'greenhouse']),
  'geometry_version.state': keys('projectInvitations:tabular.values.geometry_state', ['active', 'retired']),
  'geometry_version.measurement_basis': keys('projectInvitations:tabular.values.measurement_basis', ['dimensions', 'declared_area', 'unknown']),
  'geometry_version.origin': keys('projectInvitations:tabular.values.geometry_origin', [
    'legacy_observation', 'new_area', 'physical_change', 'retirement', 'planning_removal',
  ]),
};

/** Crop choices use the crop spreadsheet's vocabulary, so both exports read alike. */
const CROP_EXCHANGE_COLUMNS: Readonly<Record<string, string>> = {
  seed_type: 'seed_type',
  nutrient_demand: 'nutrient_demand',
  cultivation_type: 'cultivation_types',
  germination_temperature_requirement: 'germination_temperature_requirement',
  germination_light_requirement: 'germination_light_requirement',
  water_requirement: 'water_requirement',
  life_cycle: 'life_cycle',
  planning_type: 'planning_type',
  winter_hardiness: 'winter_hardiness',
  harvest_method: 'harvest_method',
  default_harvest_unit: 'default_harvest_unit',
  seed_rate_unit: 'seed_rate_direct_unit',
  seed_rate_direct_unit: 'seed_rate_direct_unit',
  seed_rate_pre_cultivation_unit: 'seed_rate_pre_cultivation_unit',
  seeding_requirement_type: 'harvest_method',
};

/** What the unit in the label of a stored code measures; an area for the others. */
const VALUE_UNIT_KINDS: Readonly<Record<string, MeasurementKind>> = { kg: 'weight', g: 'smallWeight' };

/** A label shared by two codes would hide the stored value, so it is qualified by its code. */
function distinct(labels: Record<string, string>): Record<string, string> {
  const counts = new Map<string, number>();
  for (const label of Object.values(labels)) counts.set(label, (counts.get(label) ?? 0) + 1);
  return Object.fromEntries(Object.entries(labels).map(([code, label]) => [
    code, (counts.get(label) ?? 0) > 1 ? `${label} (${code})` : label,
  ]));
}

/**
 * Localized display values of one exported choice column, keyed by stored
 * code, or undefined for columns whose values are not translated.
 */
export function projectValueLabels(domain: string, field: string, t: Translate): Record<string, string> | undefined {
  const valueKeys = VALUE_KEYS[`${domain}.${field}`];
  if (valueKeys) return distinct(Object.fromEntries(Object.entries(valueKeys).map(([code, key]) => [code, t(key, { unit: metricUnit(VALUE_UNIT_KINDS[code] ?? 'area', t) })])));
  const cropColumn = domain === 'crop' ? CROP_EXCHANGE_COLUMNS[field] : undefined;
  const labels = cropColumn ? getLocalizedEnumExport(cropColumn, (key, options) => t(key.includes(':') ? key : `crops:${key}`, options)) : undefined;
  return labels && distinct(labels);
}
