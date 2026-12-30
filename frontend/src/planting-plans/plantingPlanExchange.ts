import type { TFunction } from 'i18next';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import type {
  Bed,
  Crop,
  Field,
  Location,
  PlanCultivationType,
  PlantingPlan,
  PlantingPlanImportRowInput,
  Season,
} from '../api/types';
import {
  isFormulaCell,
  parseSpreadsheetTables,
  type SpreadsheetCell,
} from '../crops/spreadsheetFile';
import { downloadJsonFile } from '../crops/exportUtils';
import { FOREIGN_FILE_CODES, growingAreaOnlyColumns, isProjectExport } from '../export/foreignImportFile';
import {
  downloadTabularFile,
  restoreCsvFormulaText,
  writeTabularFile,
} from '../export/tabularFile';
import { TABULAR_MIME, type TabularFormat } from '../export/tabularFormats';
import type { TabularCell, TabularSheet } from '../export/tabularSheet';
import { getCropDisplayName } from '../crops/cropDisplay';
import { buildLocalizedDownloadFilename } from '../utils/downloadFilename';
import { parseIsoDate } from '../utils/isoDate';
import { metricUnit } from '../utils/measurements';
import { planPlanningType } from '../crops/planningType';
import { PLANNING_TYPES, isPlanningType, type PlanningType } from '../crops/siteHealth';

export const PLANTING_PLAN_EXPORT_FORMATS = ['ods', 'xlsx', 'csv', 'json'] as const;
export type PlantingPlanExportFormat = (typeof PLANTING_PLAN_EXPORT_FORMATS)[number];
export const PLANTING_PLAN_EXPORT_FORMAT_KEY = 'ofp.plantingPlans.exportFormat';

export const PLANTING_PLAN_JSON_FORMAT = 'openfarmplanner.planting_plans';
export const PLANTING_PLAN_JSON_SCHEMA_VERSION = 1;

export type PlantingPlanCanonicalField =
  | 'season'
  | 'location'
  | 'parcel'
  | 'bed'
  | 'crop'
  | 'variety'
  | 'cultivation_type'
  | 'growing_method'
  | 'planning_type'
  | 'planned_planting_date'
  | 'planned_harvest_start'
  | 'planned_harvest_end'
  | 'area_usage_sqm'
  | 'bed_share'
  | 'actual_planting_date'
  | 'actual_harvest_start'
  | 'actual_harvest_end'
  | 'notes'
  | 'crop_id'
  | 'bed_id';

export const PLANTING_PLAN_TEMPLATE_COLUMNS: readonly PlantingPlanCanonicalField[] = [
  'season',
  'location',
  'parcel',
  'bed',
  'crop',
  'variety',
  'cultivation_type',
  'growing_method',
  'planning_type',
  'planned_planting_date',
  'planned_harvest_start',
  'planned_harvest_end',
  'area_usage_sqm',
  'bed_share',
  'actual_planting_date',
  'actual_harvest_start',
  'actual_harvest_end',
  'notes',
];

export const PLANTING_PLAN_EXPORT_COLUMNS: readonly PlantingPlanCanonicalField[] = [
  ...PLANTING_PLAN_TEMPLATE_COLUMNS,
  'crop_id',
  'bed_id',
];

/** A JSON `format` of the growing-area exchange, whose files belong to that import. */
const GROWING_AREA_JSON_FORMAT_NAME = 'openfarmplanner.growing_areas';

/** Columns a planting plan shares with a growing-area list; every other one marks a planting-plan file. */
const AREA_SHARED_FIELDS: ReadonlySet<PlantingPlanCanonicalField> = new Set([
  'location', 'parcel', 'bed', 'crop', 'area_usage_sqm', 'notes',
]);

export const isPlanOnlyField = (field: PlantingPlanCanonicalField): boolean => !AREA_SHARED_FIELDS.has(field);

export interface PlantingPlanExportContext {
  seasonsById: ReadonlyMap<number, Season>;
  locationsById: ReadonlyMap<number, Location>;
  fieldsById: ReadonlyMap<number, Field>;
  bedsById: ReadonlyMap<number, Bed>;
  cropsById: ReadonlyMap<number, Crop>;
  activeSeasonLabel?: string | null;
}

export interface PlantingPlanExportJsonDocument {
  format: typeof PLANTING_PLAN_JSON_FORMAT;
  schema_version: typeof PLANTING_PLAN_JSON_SCHEMA_VERSION;
  exported_at: string;
  source_project_id: number | null;
  plans: PlantingPlanImportRowInput[];
}

export interface PlantingPlanColumnMapping {
  header: string;
  field: PlantingPlanCanonicalField;
}

export interface PlantingPlanClientParseError {
  sheet?: string;
  row?: number;
  field?: string;
  code: string;
  detail?: string;
}

export interface ParsedPlantingPlanFileResult {
  format: PlantingPlanExportFormat;
  sourceProjectId: number | null;
  plans: PlantingPlanImportRowInput[];
  recognizedColumns: PlantingPlanColumnMapping[];
  ignoredColumns: string[];
  parseErrors: PlantingPlanClientParseError[];
}

const DATE_FIELDS = new Set<PlantingPlanCanonicalField>([
  'planned_planting_date',
  'planned_harvest_start',
  'planned_harvest_end',
  'actual_planting_date',
  'actual_harvest_start',
  'actual_harvest_end',
]);

const SEASON_SHEET_NAME_RE = /^(?:19|20)\d{2}(?:[/-](?:\d{2}|(?:19|20)\d{2}))?$|^\d{2}[/-]\d{2}$/;

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function normalizeCellString(cell: SpreadsheetCell, isCsv: boolean): string {
  if (cell === null || cell === undefined) return '';
  const text = String(cell);
  return isCsv ? restoreCsvFormulaText(text) : text;
}

export function getPlantingPlanColumnHeader(t: TFunction, field: PlantingPlanCanonicalField): string {
  switch (field) {
    case 'season': return t('plantingPlans:import.columns.season');
    case 'location': return t('plantingPlans:columns.location');
    case 'parcel': return t('plantingPlans:columns.field');
    case 'bed': return t('plantingPlans:columns.bed');
    case 'crop': return t('plantingPlans:import.columns.crop');
    case 'variety': return t('plantingPlans:import.columns.variety');
    case 'cultivation_type': return t('plantingPlans:columns.cultivationType');
    case 'growing_method': return t('plantingPlans:columns.growingMethod');
    case 'planning_type': return t('plantingPlans:columns.planningType');
    case 'planned_planting_date': return t('plantingPlans:import.columns.plannedPlantingDate');
    case 'planned_harvest_start': return t('plantingPlans:import.columns.plannedHarvestStart');
    case 'planned_harvest_end': return t('plantingPlans:import.columns.plannedHarvestEnd');
    case 'area_usage_sqm': return t('plantingPlans:columns.areaM2', { unit: metricUnit('area', t) });
    case 'bed_share': return t('plantingPlans:import.columns.bedShare');
    case 'actual_planting_date': return t('plantingPlans:import.columns.actualPlantingDate');
    case 'actual_harvest_start': return t('plantingPlans:import.columns.actualHarvestStart');
    case 'actual_harvest_end': return t('plantingPlans:import.columns.actualHarvestEnd');
    case 'notes': return t('plantingPlans:columns.notes');
    case 'crop_id': return t('plantingPlans:import.columns.cropId');
    case 'bed_id': return t('plantingPlans:import.columns.bedId');
  }
}

function cultivationTypeLabel(t: TFunction, value: PlanCultivationType | string | null | undefined): string | null {
  if (value === 'direct_sowing') return t('plantingPlans:cultivationTypesLong.directSowing');
  if (value === 'pre_cultivation') return t('plantingPlans:cultivationTypesLong.preCultivation');
  if (value === 'purchased_transplant') return t('plantingPlans:cultivationTypesLong.purchasedTransplant');
  return null;
}

function planningTypeLabel(t: TFunction, value: string | null | undefined): string | null {
  return isPlanningType(value) ? t(`plantingPlans:planningTypes.${value}`) : null;
}

function resolveActualPlantingDate(plan: PlantingPlan): string | null {
  if (plan.cultivation_type === 'direct_sowing') {
    return plan.actual_sowing_date ?? null;
  }
  if (plan.cultivation_type === 'pre_cultivation' || plan.cultivation_type === 'purchased_transplant') {
    return plan.actual_transplanting_date ?? null;
  }
  return plan.actual_sowing_date ?? plan.actual_transplanting_date ?? null;
}

export function planToExchangeRecord(
  plan: PlantingPlan,
  ctx: PlantingPlanExportContext,
): PlantingPlanImportRowInput {
  const season = plan.season != null ? ctx.seasonsById.get(plan.season) : undefined;
  const bed = plan.bed != null ? ctx.bedsById.get(plan.bed) : undefined;
  const fieldObj = bed ? ctx.fieldsById.get(bed.field) : (plan.parcel != null ? ctx.fieldsById.get(plan.parcel) : undefined);
  const locationObj = fieldObj ? ctx.locationsById.get(fieldObj.location) : (plan.site != null ? ctx.locationsById.get(plan.site) : undefined);
  const crop = plan.crop != null ? ctx.cropsById.get(plan.crop) : undefined;

  const cropName = crop ? getCropDisplayName(crop) : (plan.crop_display_name || plan.crop_name || null);
  const variety = crop?.variety ?? plan.crop_variety ?? null;
  const area = plan.area_usage_sqm != null ? Number(plan.area_usage_sqm) : null;

  return {
    season: season?.label ?? ctx.activeSeasonLabel ?? null,
    location: locationObj?.name ?? plan.site_name ?? null,
    parcel: fieldObj?.name ?? plan.parcel_name ?? null,
    bed: bed?.name ?? plan.bed_name ?? null,
    bed_id: plan.bed ?? null,
    crop: cropName,
    variety: variety || null,
    crop_id: plan.crop ?? null,
    cultivation_type: plan.cultivation_type || null,
    growing_method: plan.growing_method_name || null,
    planning_type: planPlanningType(plan),
    planned_planting_date: plan.planting_date ?? null,
    planned_harvest_start: plan.harvest_date ?? null,
    planned_harvest_end: plan.harvest_end_date ?? null,
    area_usage_sqm: area !== null && Number.isFinite(area) ? area : null,
    bed_share: null,
    actual_planting_date: resolveActualPlantingDate(plan),
    actual_harvest_start: plan.actual_harvest_start_date ?? null,
    actual_harvest_end: plan.recorded_harvest_end_date ?? null,
    notes: plan.notes || null,
  };
}

function recordToTabularRow(
  t: TFunction,
  record: PlantingPlanImportRowInput,
  columns: readonly PlantingPlanCanonicalField[],
): TabularCell[] {
  return columns.map((field): TabularCell => {
    switch (field) {
      case 'season': return record.season ?? null;
      case 'location': return record.location ?? null;
      case 'parcel': return record.parcel ?? null;
      case 'bed': return record.bed ?? null;
      case 'crop': return record.crop ?? null;
      case 'variety': return record.variety ?? null;
      case 'cultivation_type': return cultivationTypeLabel(t, record.cultivation_type);
      case 'growing_method': return record.growing_method ?? null;
      case 'planning_type': return planningTypeLabel(t, record.planning_type);
      case 'planned_planting_date': return parseIsoDate(record.planned_planting_date);
      case 'planned_harvest_start': return parseIsoDate(record.planned_harvest_start);
      case 'planned_harvest_end': return parseIsoDate(record.planned_harvest_end);
      case 'area_usage_sqm': return record.area_usage_sqm != null && record.area_usage_sqm !== ''
        ? Number(record.area_usage_sqm) : null;
      case 'bed_share': return record.bed_share ?? null;
      case 'actual_planting_date': return parseIsoDate(record.actual_planting_date);
      case 'actual_harvest_start': return parseIsoDate(record.actual_harvest_start);
      case 'actual_harvest_end': return parseIsoDate(record.actual_harvest_end);
      case 'notes': return record.notes ?? null;
      case 'crop_id': return record.crop_id ?? null;
      case 'bed_id': return record.bed_id ?? null;
    }
  });
}

export function buildPlantingPlanExportSheet(
  t: TFunction,
  title: string,
  records: readonly PlantingPlanImportRowInput[],
  columns: readonly PlantingPlanCanonicalField[] = PLANTING_PLAN_EXPORT_COLUMNS,
): TabularSheet {
  const headers = columns.map(field => getPlantingPlanColumnHeader(t, field));
  const dataRows = records.map(record => recordToTabularRow(t, record, columns));
  return {
    name: title,
    rows: [headers, ...dataRows],
  };
}

export function buildPlantingPlanExportJson(
  records: readonly PlantingPlanImportRowInput[],
  sourceProjectId: number | null,
): PlantingPlanExportJsonDocument {
  return {
    format: PLANTING_PLAN_JSON_FORMAT,
    schema_version: PLANTING_PLAN_JSON_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    source_project_id: sourceProjectId,
    plans: [...records],
  };
}

export function buildPlantingPlanTemplateRows(t: TFunction): PlantingPlanImportRowInput[] {
  const year = new Date().getFullYear();
  const prevYear = String(year - 1);
  const nextYear = String(year + 1);
  // Areas and crops of the growing-area and crop import templates, read from
  // their own keys so the three templates always fit together.
  const loc = t('hierarchy:import.template.locationName');
  const parcelA = t('hierarchy:import.template.parcelA');
  const tunnel = t('hierarchy:import.template.parcelB');
  const bed1 = t('hierarchy:import.template.bed1');
  const carrot = t('crops:import.template.directSownName');
  const carrotVariety = t('crops:import.template.varietyName');
  const tomato = t('crops:import.template.speciesName');
  return [
    {
      season: prevYear,
      location: loc,
      parcel: parcelA,
      bed: bed1,
      crop: carrot,
      variety: carrotVariety,
      cultivation_type: 'direct_sowing',
      planned_planting_date: null,
      planned_harvest_start: null,
      planned_harvest_end: null,
      area_usage_sqm: 12,
      bed_share: null,
      actual_planting_date: `${prevYear}-04-10`,
      actual_harvest_start: `${prevYear}-07-01`,
      actual_harvest_end: `${prevYear}-07-25`,
      notes: t('plantingPlans:import.template.historyNote'),
    },
    {
      season: nextYear,
      location: loc,
      parcel: tunnel,
      bed: bed1,
      crop: tomato,
      variety: '',
      cultivation_type: 'pre_cultivation',
      planned_planting_date: `${nextYear}-05-15`,
      planned_harvest_start: `${nextYear}-07-25`,
      planned_harvest_end: `${nextYear}-09-30`,
      area_usage_sqm: null,
      bed_share: '50%',
      actual_planting_date: null,
      actual_harvest_start: null,
      actual_harvest_end: null,
      notes: t('plantingPlans:import.template.plannedNote'),
    },
    {
      season: nextYear,
      location: loc,
      parcel: parcelA,
      bed: bed1,
      crop: tomato,
      variety: '',
      cultivation_type: 'purchased_transplant',
      planned_planting_date: `${nextYear}-04-20`,
      planned_harvest_start: `${nextYear}-06-01`,
      planned_harvest_end: `${nextYear}-06-15`,
      area_usage_sqm: 6,
      bed_share: null,
      actual_planting_date: null,
      actual_harvest_start: null,
      actual_harvest_end: null,
      notes: '',
    },
  ];
}

export function buildPlantingPlanTemplateBytes(
  t: TFunction,
  format: PlantingPlanExportFormat,
): Uint8Array | string {
  const rows = buildPlantingPlanTemplateRows(t);
  if (format === 'json') {
    return JSON.stringify(buildPlantingPlanExportJson(rows, null), null, 2);
  }
  const sheet = buildPlantingPlanExportSheet(
    t,
    t('plantingPlans:title'),
    rows,
    PLANTING_PLAN_TEMPLATE_COLUMNS,
  );
  return writeTabularFile([sheet], format);
}

export function downloadPlantingPlanTemplate(
  t: TFunction,
  format: PlantingPlanExportFormat,
): void {
  const baseName = t('plantingPlans:import.template.filenameBase');
  const filename = buildLocalizedDownloadFilename(baseName, format);
  if (format === 'json') {
    downloadJsonFile(buildPlantingPlanExportJson(buildPlantingPlanTemplateRows(t), null), filename);
    return;
  }
  const sheet = buildPlantingPlanExportSheet(
    t,
    t('plantingPlans:title'),
    buildPlantingPlanTemplateRows(t),
    PLANTING_PLAN_TEMPLATE_COLUMNS,
  );
  downloadTabularFile([sheet], format, filename);
}

export interface PlantingPlanLookupTables {
  headers: Map<string, PlantingPlanCanonicalField>;
  cultivationTypes: Map<string, PlanCultivationType>;
  planningTypes: Map<string, PlanningType>;
}

const CANONICAL_HEADER_ALIASES: Record<PlantingPlanCanonicalField, readonly string[]> = {
  season: ['season', 'saison', 'temporada', 'stagione', 'época', 'seizoen'],
  location: ['location', 'site', 'standort', 'ubicacion', 'ubicación', 'sito', 'exploração', 'locatie'],
  parcel: ['parcel', 'field', 'plot', 'parzelle', 'parcelle', 'parcela', 'appezzamento', 'perceel'],
  bed: ['bed', 'beet', 'planche', 'bancal', 'aiuola', 'canteiro'],
  crop: ['crop', 'culture', 'kultur', 'kultur (sorte)', 'cultivo', 'coltura', 'cultura', 'gewas'],
  variety: ['variety', 'sorte', 'variété', 'variete', 'variedad', 'varietà', 'variedade', 'ras'],
  cultivation_type: ['cultivation_type', 'cultivation type', 'anbauart', 'mode de culture', 'tipo de cultivo', 'tipo di coltivazione', 'teeltwijze'],
  planning_type: ['planning_type', 'planning type', 'planungsart'],
  growing_method: ['growing_method', 'growing method', 'method'],
  planned_planting_date: [
    'planned_planting_date', 'planned planting date', 'planned sowing/planting date',
    'planting_date', 'planting date', 'pflanztermin',
    'geplantes saat-/pflanzdatum', 'geplantes pflanz-/saatdatum',
  ],
  planned_harvest_start: [
    'planned_harvest_start', 'planned harvest start', 'harvest_date', 'harvest start',
    'erntebeginn', 'geplanter erntebeginn',
  ],
  planned_harvest_end: [
    'planned_harvest_end', 'planned harvest end', 'harvest_end_date', 'harvest end',
    'ernteende', 'geplantes ernteende',
  ],
  area_usage_sqm: ['area_usage_sqm', 'area', 'area (m²)', 'area (m2)', 'fläche (m²)', 'flaeche (m2)', 'fläche', 'm2', 'm²'],
  bed_share: [
    'bed_share', 'bed share', 'beetanteil', 'beetanteil (%)', 'fläche oder beetanteil',
    'part de planche', 'parte del bancal', 'quota aiuola', 'fração do canteiro', 'bedaandeel',
  ],
  actual_planting_date: [
    'actual_planting_date', 'actual planting date', 'actual sowing/planting date',
    'tatsächliches saat-/pflanzdatum', 'tatsächliches pflanz-/saatdatum',
    'ist saat-/pflanzdatum', 'ist-saat-/pflanzdatum', 'ist-pflanz-/saatdatum',
  ],
  actual_harvest_start: [
    'actual_harvest_start', 'actual_harvest_start_date', 'actual harvest start',
    'tatsächlicher erntebeginn', 'ist erntebeginn', 'ist-erntebeginn',
  ],
  actual_harvest_end: [
    'actual_harvest_end', 'recorded_harvest_end_date', 'actual harvest end',
    'tatsächliches ernteende', 'ist ernteende', 'ist-ernteende',
  ],
  notes: ['notes', 'note', 'notizen', 'notiz', 'remarques', 'notas', 'note', 'notities'],
  crop_id: ['crop_id', 'crop id', 'kultur-id', 'kultur id'],
  bed_id: ['bed_id', 'bed id', 'beet-id', 'beet id'],
};

const CANONICAL_CULTIVATION_ALIASES: Record<PlanCultivationType, readonly string[]> = {
  direct_sowing: ['direct_sowing', 'direct sowing', 'direktsaat', 'semis direct', 'siembra directa', 'semina diretta', 'sementeira direta', 'directe zaai'],
  pre_cultivation: [
    'pre_cultivation', 'pre cultivation', 'transplant', 'transplanting', 'transplant (home-raised)',
    'pflanzung', 'pflanzung (eigene anzucht)', 'voranzucht', 'vorkultur',
    'plantation', 'trasplante', 'trapianto', 'transplantação', 'uitplanten',
  ],
  purchased_transplant: [
    'purchased_transplant', 'purchased transplant', 'bought-in', 'transplant with bought-in plants',
    'pfl. zukauf', 'pflanzung mit gekauften pflanzen', 'zukauf',
  ],
};

export async function buildPlantingPlanLookupTables(): Promise<PlantingPlanLookupTables> {
  const languageCodes = SUPPORTED_LANGUAGES.map(entry => entry.code);
  await loadLanguages(languageCodes);
  const headers = new Map<string, PlantingPlanCanonicalField>();
  const cultivationTypes = new Map<string, PlanCultivationType>();
  const planningTypes = new Map<string, PlanningType>(
    PLANNING_TYPES.map(code => [normalizeToken(code), code]),
  );

  for (const field of PLANTING_PLAN_EXPORT_COLUMNS) {
    headers.set(normalizeToken(field), field);
    for (const alias of CANONICAL_HEADER_ALIASES[field]) {
      headers.set(normalizeToken(alias), field);
    }
  }
  for (const [code, aliases] of Object.entries(CANONICAL_CULTIVATION_ALIASES) as Array<[PlanCultivationType, readonly string[]]>) {
    for (const alias of aliases) {
      cultivationTypes.set(normalizeToken(alias), code);
    }
  }

  for (const lang of languageCodes) {
    const tLang = i18n.getFixedT(lang, ['plantingPlans', 'hierarchy', 'crops', 'common']);
    for (const field of PLANTING_PLAN_EXPORT_COLUMNS) {
      const label = getPlantingPlanColumnHeader(tLang, field);
      if (label) headers.set(normalizeToken(label), field);
    }
    // Also recognize the legacy/table planting-plans headers (e.g. Planting date / Harvest start / Harvest end)
    headers.set(normalizeToken(tLang('plantingPlans:columns.plantingDate')), 'planned_planting_date');
    headers.set(normalizeToken(tLang('plantingPlans:columns.harvestStartDate')), 'planned_harvest_start');
    headers.set(normalizeToken(tLang('plantingPlans:columns.harvestEndDate')), 'planned_harvest_end');
    headers.set(normalizeToken(tLang('plantingPlans:columns.crop')), 'crop');

    const mapCult = (key: string, value: PlanCultivationType) => {
      const label = tLang(key);
      if (label) cultivationTypes.set(normalizeToken(label), value);
    };
    mapCult('plantingPlans:cultivationTypes.directSowing', 'direct_sowing');
    mapCult('plantingPlans:cultivationTypesLong.directSowing', 'direct_sowing');
    mapCult('plantingPlans:cultivationTypes.preCultivation', 'pre_cultivation');
    mapCult('plantingPlans:cultivationTypesLong.preCultivation', 'pre_cultivation');
    mapCult('plantingPlans:cultivationTypes.purchasedTransplant', 'purchased_transplant');
    mapCult('plantingPlans:cultivationTypesLong.purchasedTransplant', 'purchased_transplant');
    for (const code of PLANNING_TYPES) {
      planningTypes.set(normalizeToken(tLang(`plantingPlans:planningTypes.${code}`)), code);
    }
  }

  return { headers, cultivationTypes, planningTypes };
}

function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 200_000) return null;
  const epochMs = Date.UTC(1899, 11, 30);
  const utc = new Date(epochMs + Math.round(serial) * 86_400_000);
  const y = utc.getUTCFullYear();
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseCellDate(cell: SpreadsheetCell, isCsv: boolean): string | null {
  if (cell === null || cell === undefined || cell === '') return null;
  if (typeof cell === 'number') {
    return excelSerialToIsoDate(cell) ?? String(cell);
  }
  const text = normalizeCellString(cell, isCsv).trim();
  if (!text) return null;
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T.*)?$/.exec(text);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
  }
  const dmyMatch = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(text);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, '0')}-${dmyMatch[1].padStart(2, '0')}`;
  }
  return text;
}

function parseCellOptionalInt(cell: SpreadsheetCell, isCsv: boolean): number | null {
  if (cell === null || cell === undefined || cell === '') return null;
  if (typeof cell === 'number') return Number.isInteger(cell) && cell > 0 ? cell : null;
  const text = normalizeCellString(cell, isCsv).trim();
  if (!text || !/^\d+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return parsed > 0 ? parsed : null;
}

function parseCellArea(cell: SpreadsheetCell, isCsv: boolean): number | string | null {
  if (cell === null || cell === undefined || cell === '') return null;
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  const text = normalizeCellString(cell, isCsv).trim();
  if (!text) return null;
  const cleaned = text.replace(/\s*m[²2]$/i, '').replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : text;
}

function parseCellBedShare(cell: SpreadsheetCell, isCsv: boolean): number | string | null {
  if (cell === null || cell === undefined || cell === '') return null;
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null;
  const text = normalizeCellString(cell, isCsv).trim();
  return text || null;
}

function detectFormatFromFilename(filename: string): PlantingPlanExportFormat | null {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'ods' || ext === 'xlsx' || ext === 'csv' || ext === 'json') return ext;
  return null;
}

function isRowEmpty(row: readonly SpreadsheetCell[]): boolean {
  return row.every(cell => cell === null || cell === undefined || String(cell).trim() === '');
}

function rejectedFile(format: PlantingPlanExportFormat, code: string): ParsedPlantingPlanFileResult {
  return {
    format,
    sourceProjectId: null,
    plans: [],
    recognizedColumns: [],
    ignoredColumns: [],
    parseErrors: [{ code }],
  };
}

/**
 * A growing-area list has no planting-plan column and, without a crop column, any
 * growing-area column. A crop column marks a planting plan, unless Type comes with
 * a parent ID or dimensions, as in a growing-area export.
 */
function isGrowingAreaList(
  headers: readonly string[],
  lookups: PlantingPlanLookupTables,
): boolean {
  const fields = headers.map(header => lookups.headers.get(normalizeToken(header)));
  if (fields.some(field => field !== undefined && isPlanOnlyField(field))) return false;
  const languageCodes = SUPPORTED_LANGUAGES.map(entry => entry.code);
  const areaColumn = growingAreaOnlyColumns(
    languageCodes.map(code => i18n.getFixedT(code, ['hierarchy'])),
  );
  const areaColumns = headers.map(areaColumn).filter(column => column !== null);
  if (!fields.includes('crop')) return areaColumns.length > 0;
  return areaColumns.includes('type') && areaColumns.some(column => column !== 'type');
}

function parseJsonImportContent(text: string): ParsedPlantingPlanFileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      format: 'json',
      sourceProjectId: null,
      plans: [],
      recognizedColumns: [],
      ignoredColumns: [],
      parseErrors: [{ code: 'invalid_json' }],
    };
  }
  let rawPlans: unknown[] | null = null;
  let sourceProjectId: number | null = null;
  if (Array.isArray(parsed)) {
    rawPlans = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (obj.format !== undefined && obj.format !== PLANTING_PLAN_JSON_FORMAT) {
      return rejectedFile('json', obj.format === GROWING_AREA_JSON_FORMAT_NAME
        ? FOREIGN_FILE_CODES.growingAreas
        : 'unsupported_json_format');
    }
    if (typeof obj.source_project_id === 'number' && Number.isInteger(obj.source_project_id)) {
      sourceProjectId = obj.source_project_id;
    }
    if (Array.isArray(obj.plans)) {
      rawPlans = obj.plans;
    }
  }
  if (!rawPlans) {
    return rejectedFile('json', 'unsupported_json_format');
  }
  const plans: PlantingPlanImportRowInput[] = rawPlans.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') {
      return { source_row: idx + 1 };
    }
    return {
      ...(entry as PlantingPlanImportRowInput),
      source_row: (entry as PlantingPlanImportRowInput).source_row ?? idx + 1,
    };
  });
  return {
    format: 'json',
    sourceProjectId,
    plans,
    recognizedColumns: [],
    ignoredColumns: [],
    parseErrors: plans.length === 0 ? [{ code: 'empty_file' }] : [],
  };
}

export async function parsePlantingPlanImportFile(
  file: File,
): Promise<ParsedPlantingPlanFileResult> {
  const format = detectFormatFromFilename(file.name);
  if (!format) {
    return {
      format: 'ods',
      sourceProjectId: null,
      plans: [],
      recognizedColumns: [],
      ignoredColumns: [],
      parseErrors: [{ code: 'unsupported_format', detail: file.name }],
    };
  }
  if (format === 'json') {
    const text = await file.text();
    return parseJsonImportContent(text);
  }

  let tables;
  try {
    const buffer = await file.arrayBuffer();
    tables = parseSpreadsheetTables(buffer, format);
  } catch {
    return {
      format,
      sourceProjectId: null,
      plans: [],
      recognizedColumns: [],
      ignoredColumns: [],
      parseErrors: [{ code: 'unreadable_spreadsheet' }],
    };
  }

  if (isProjectExport(tables)) return rejectedFile(format, FOREIGN_FILE_CODES.projectExport);
  const lookups = await buildPlantingPlanLookupTables();
  const isCsv = format === 'csv';
  const headerTexts = tables.flatMap(table => (table.rows[0] ?? []).map(cell => normalizeCellString(cell, isCsv)));
  if (isGrowingAreaList(headerTexts, lookups)) return rejectedFile(format, FOREIGN_FILE_CODES.growingAreas);
  const plans: PlantingPlanImportRowInput[] = [];
  const recognizedColumns: PlantingPlanColumnMapping[] = [];
  const recognizedSet = new Set<string>();
  const ignoredColumns: string[] = [];
  const ignoredSet = new Set<string>();
  const parseErrors: PlantingPlanClientParseError[] = [];

  for (const table of tables) {
    if (table.rows.length === 0) continue;
    const headerRow = table.rows[0];
    const colMap = new Map<number, PlantingPlanCanonicalField>();
    let hasSeasonColumn = false;

    for (let col = 0; col < headerRow.length; col++) {
      const headerText = normalizeCellString(headerRow[col], isCsv).trim();
      if (!headerText) continue;
      const canonical = lookups.headers.get(normalizeToken(headerText));
      if (canonical && !Array.from(colMap.values()).includes(canonical)) {
        colMap.set(col, canonical);
        if (canonical === 'season') hasSeasonColumn = true;
        if (!recognizedSet.has(canonical)) {
          recognizedSet.add(canonical);
          recognizedColumns.push({ header: headerText, field: canonical });
        }
      } else if (!canonical && !ignoredSet.has(headerText)) {
        ignoredSet.add(headerText);
        ignoredColumns.push(headerText);
      }
    }

    if (colMap.size === 0) continue;
    const sheetSeasonFallback = !hasSeasonColumn && SEASON_SHEET_NAME_RE.test(table.name.trim())
      ? table.name.trim()
      : null;

    for (let rowIdx = 1; rowIdx < table.rows.length; rowIdx++) {
      const row = table.rows[rowIdx];
      if (isRowEmpty(row)) continue;
      const rowNumber = rowIdx + 1;

      let hasFormula = false;
      for (const [colIdx, field] of colMap.entries()) {
        const rawCell = row[colIdx];
        const csvFormula = isCsv && typeof rawCell === 'string' && rawCell.trimStart().startsWith('=');
        if (isFormulaCell(table, rowIdx, colIdx) || csvFormula) {
          parseErrors.push({
            sheet: table.name,
            row: rowNumber,
            field,
            code: 'formula_not_allowed',
          });
          hasFormula = true;
        }
      }
      if (hasFormula) continue;

      const entry: PlantingPlanImportRowInput = {
        source_sheet: table.name,
        source_row: rowNumber,
      };
      if (sheetSeasonFallback) {
        entry.season = sheetSeasonFallback;
      }

      for (const [colIdx, field] of colMap.entries()) {
        const cell = row[colIdx] ?? null;
        if (DATE_FIELDS.has(field)) {
          entry[field as 'planned_planting_date'] = parseCellDate(cell, isCsv);
          continue;
        }
        if (field === 'crop_id' || field === 'bed_id') {
          entry[field] = parseCellOptionalInt(cell, isCsv);
          continue;
        }
        if (field === 'area_usage_sqm') {
          entry.area_usage_sqm = parseCellArea(cell, isCsv);
          continue;
        }
        if (field === 'bed_share') {
          entry.bed_share = parseCellBedShare(cell, isCsv);
          continue;
        }
        if (field === 'cultivation_type') {
          const raw = normalizeCellString(cell, isCsv).trim();
          if (raw) {
            entry.cultivation_type = lookups.cultivationTypes.get(normalizeToken(raw)) ?? raw;
          }
          continue;
        }
        if (field === 'planning_type') {
          // The backend takes only canonical codes; an unknown label reaches it unchanged and is reported.
          const raw = normalizeCellString(cell, isCsv).trim();
          if (raw) {
            entry.planning_type = lookups.planningTypes.get(normalizeToken(raw)) ?? raw;
          }
          continue;
        }
        const text = normalizeCellString(cell, isCsv).trim();
        if (text) {
          entry[field as 'crop'] = text;
        }
      }
      plans.push(entry);
    }
  }

  if (plans.length === 0 && parseErrors.length === 0) {
    parseErrors.push({ code: recognizedColumns.length === 0 ? 'no_recognized_columns' : 'empty_file' });
  }

  return {
    format,
    sourceProjectId: null,
    plans,
    recognizedColumns,
    ignoredColumns,
    parseErrors,
  };
}

export function createPlantingPlanTemplateFile(
  t: TFunction,
  format: PlantingPlanExportFormat,
): File {
  const bytes = buildPlantingPlanTemplateBytes(t, format);
  const filename = buildLocalizedDownloadFilename(t('plantingPlans:import.template.filenameBase'), format);
  const mime = format === 'json' ? 'application/json' : TABULAR_MIME[format as TabularFormat];
  const blobPart: BlobPart = typeof bytes === 'string' ? bytes : new Uint8Array(bytes);
  return new File([blobPart], filename, { type: mime });
}
