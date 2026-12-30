import type { TFunction } from 'i18next';
import i18n, { loadLanguages } from '../../i18n/config';
import { SUPPORTED_LANGUAGES } from '../../i18n/languages';
import type {
  Bed,
  BedLayoutEntry,
  CultivationEnvironment,
  EffectiveSiteConditions,
  Field,
  FieldLayoutEntry,
  GrowingAreaImportAreaInput,
  GrowingAreaImportLayout,
  GrowingAreaImportType,
  Location,
} from '../../api/types';
import {
  isFormulaCell,
  parseSpreadsheetTables,
  type SpreadsheetCell,
} from '../../crops/spreadsheetFile';
import {
  FOREIGN_FILE_CODES,
  growingAreaOnlyHeader,
  growingAreaOnlyAliases,
  isProjectExport,
} from '../../export/foreignImportFile';
import {
  buildPlantingPlanLookupTables,
  isPlanOnlyField,
  PLANTING_PLAN_JSON_FORMAT,
} from '../../planting-plans/plantingPlanExchange';
import {
  downloadTabularFile,
  restoreCsvFormulaText,
  writeTabularFile,
} from '../../export/tabularFile';
import { TABULAR_MIME, type TabularFormat } from '../../export/tabularFormats';
import type { TabularCell, TabularSheet } from '../../export/tabularSheet';
import { buildLocalizedDownloadFilename } from '../../utils/downloadFilename';
import { metricUnit } from '../../utils/measurements';
import { getSiteConditionFieldLabel, getSiteConditionValueLabel } from './siteConditionLabels';
import { INHERITED_SITE_CONDITION_FIELDS } from './utils/siteConditions';

export const GROWING_AREA_EXPORT_FORMATS = ['ods', 'xlsx', 'csv', 'json'] as const;
export type GrowingAreaExportFormat = (typeof GROWING_AREA_EXPORT_FORMATS)[number];
export const GROWING_AREA_EXPORT_FORMAT_KEY = 'ofp.growingAreas.exportFormat';

export const GROWING_AREA_JSON_FORMAT = 'openfarmplanner.growing_areas';
export const GROWING_AREA_JSON_SCHEMA_VERSION = 1;

export type GrowingAreaCanonicalField =
  | 'type'
  | 'id'
  | 'parent_id'
  | 'location'
  | 'field'
  | 'bed'
  | 'crop'
  | 'area_sqm'
  | 'length_m'
  | 'width_m'
  | 'planned_plant_count'
  | 'parcel_rotation_group'
  | 'light_condition'
  | 'soil_moisture'
  | 'irrigation'
  | 'soil_type'
  | 'cultivation_environment'
  | 'exposure'
  | 'soil_description'
  | 'wind_exposure'
  | 'water_supply'
  | 'address'
  | 'description'
  | 'latitude'
  | 'longitude'
  | 'notes'
  | 'layout_x'
  | 'layout_y'
  | 'runs_across_parcel';

export const READ_ONLY_TABLE_FIELDS: ReadonlySet<GrowingAreaCanonicalField> = new Set([
  'crop',
  'planned_plant_count',
  'parcel_rotation_group',
]);

export const GROWING_AREA_TABLE_COLUMNS: readonly GrowingAreaCanonicalField[] = [
  'type',
  'id',
  'parent_id',
  'location',
  'field',
  'bed',
  'crop',
  'area_sqm',
  'length_m',
  'width_m',
  'planned_plant_count',
  'parcel_rotation_group',
  'light_condition',
  'soil_moisture',
  'irrigation',
  'soil_type',
  'cultivation_environment',
  'exposure',
  'soil_description',
  'wind_exposure',
  'water_supply',
  'address',
  'description',
  'latitude',
  'longitude',
  'notes',
  'layout_x',
  'layout_y',
  'runs_across_parcel',
];

export const GROWING_AREA_TEMPLATE_COLUMNS: readonly GrowingAreaCanonicalField[] =
  GROWING_AREA_TABLE_COLUMNS.filter(field => !READ_ONLY_TABLE_FIELDS.has(field));

export interface GrowingAreaExportRowData {
  kind: GrowingAreaImportType | 'plantingPlan';
  location?: Location;
  field?: Field;
  bed?: Bed;
  locationName?: string | null;
  fieldName?: string | null;
  bedName?: string | null;
  cropName?: string | null;
  areaSqm?: number | string | null;
  lengthM?: number | null;
  widthM?: number | null;
  plannedPlantCount?: number | null;
  parcelRotationGroup?: string | null;
  effectiveConditions?: EffectiveSiteConditions;
  notes?: string | null;
  fieldLayout?: FieldLayoutEntry;
  bedLayout?: BedLayoutEntry;
  locationBoundary?: { x: number; y: number } | null;
}

export interface GrowingAreaExportJsonDocument {
  format: typeof GROWING_AREA_JSON_FORMAT;
  schema_version: typeof GROWING_AREA_JSON_SCHEMA_VERSION;
  exported_at: string;
  source_project_id: number | null;
  season: { id: number; label: string; start_date: string; end_date: string } | null;
  areas: GrowingAreaImportAreaInput[];
}

export interface GrowingAreaColumnMapping {
  header: string;
  field: GrowingAreaCanonicalField;
}

export interface GrowingAreaClientParseError {
  sheet?: string;
  row?: number;
  field?: string;
  code: string;
  detail?: string;
}

export interface ParsedGrowingAreaFileResult {
  format: GrowingAreaExportFormat;
  sourceProjectId: number | null;
  areas: GrowingAreaImportAreaInput[];
  recognizedColumns: GrowingAreaColumnMapping[];
  ignoredColumns: string[];
  skippedReadOnlyRows: number;
  parseErrors: GrowingAreaClientParseError[];
}

const LOCATION_ONLY_SET = new Set<GrowingAreaCanonicalField>([
  'exposure', 'address', 'description', 'latitude', 'longitude',
]);
const FIELD_ONLY_SET = new Set<GrowingAreaCanonicalField>(['cultivation_environment']);
const TEXT_FIELDS = new Set<GrowingAreaCanonicalField>([
  'address', 'description', 'soil_description', 'wind_exposure', 'water_supply', 'notes',
]);
const NUMBER_FIELDS = new Set<GrowingAreaCanonicalField>([
  'area_sqm', 'length_m', 'width_m', 'latitude', 'longitude', 'layout_x', 'layout_y',
]);

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(',', '.');
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function getGrowingAreaColumnHeader(t: TFunction, field: GrowingAreaCanonicalField): string {
  switch (field) {
    case 'type': return growingAreaOnlyHeader(t, 'type');
    case 'id': return t('hierarchy:import.columns.id');
    case 'parent_id': return growingAreaOnlyHeader(t, 'parent_id');
    case 'location': return t('hierarchy:columns.location');
    case 'field': return t('hierarchy:columns.field');
    case 'bed': return t('hierarchy:columns.bed');
    case 'crop': return t('plantingPlans:columns.crop');
    case 'area_sqm': return t('hierarchy:columns.area', { unit: metricUnit('area', t) });
    case 'length_m': return growingAreaOnlyHeader(t, 'length_m');
    case 'width_m': return growingAreaOnlyHeader(t, 'width_m');
    case 'planned_plant_count': return t('plantingPlans:columns.plantsCount');
    case 'parcel_rotation_group': return t('hierarchy:parcelRotation.group');
    case 'light_condition':
    case 'soil_moisture':
    case 'irrigation':
    case 'soil_type':
    case 'cultivation_environment':
    case 'exposure':
    case 'soil_description':
    case 'wind_exposure':
    case 'water_supply':
      return getSiteConditionFieldLabel(t, field);
    case 'address': return t('locations:columns.address');
    case 'description': return t('locations:columns.description');
    case 'latitude': return t('locations:columns.latitude');
    case 'longitude': return t('locations:columns.longitude');
    case 'notes': return t('hierarchy:columns.notes');
    case 'layout_x': return t('hierarchy:import.columns.layoutX');
    case 'layout_y': return t('hierarchy:import.columns.layoutY');
    case 'runs_across_parcel': return t('hierarchy:import.columns.runsAcrossParcel');
  }
}

function getAreaTypeLabel(t: TFunction, kind: GrowingAreaImportType | 'plantingPlan'): string {
  if (kind === 'plantingPlan') return t('hierarchy:import.types.plantingPlan');
  return t(`hierarchy:details.entityType.${kind}`);
}

function getExposureLabel(t: TFunction, value: Location['exposure']): string | null {
  return value ? t(`locations:exposure.${value}`) : null;
}

function ownConditionLabel(
  t: TFunction,
  entity: Location | Field | Bed | undefined,
  field: (typeof INHERITED_SITE_CONDITION_FIELDS)[number],
): string | null {
  const value = entity?.[field];
  return value ? getSiteConditionValueLabel(t, field, value) : null;
}

function exportRowLayout(row: GrowingAreaExportRowData): GrowingAreaImportLayout | null {
  if (row.kind === 'location') {
    const boundary = row.locationBoundary ?? (
      row.location?.boundary_x != null && row.location?.boundary_y != null
        ? { x: row.location.boundary_x, y: row.location.boundary_y }
        : null
    );
    return boundary ? { x: boundary.x, y: boundary.y } : null;
  }
  if (row.kind === 'field' && row.fieldLayout) {
    return { x: row.fieldLayout.x, y: row.fieldLayout.y };
  }
  if (row.kind === 'bed' && row.bedLayout) {
    return {
      x: row.bedLayout.x,
      y: row.bedLayout.y,
      runs_across_parcel: Boolean(row.bedLayout.runs_across_parcel),
    };
  }
  return null;
}

function cellValueForExportRow(
  t: TFunction,
  row: GrowingAreaExportRowData,
  column: GrowingAreaCanonicalField,
): TabularCell {
  const entity = row.kind === 'location' ? row.location : row.kind === 'field' ? row.field : row.kind === 'bed' ? row.bed : undefined;
  const layout = exportRowLayout(row);
  switch (column) {
    case 'type': return getAreaTypeLabel(t, row.kind);
    case 'id': return entity?.id != null ? String(entity.id) : null;
    case 'parent_id':
      if (row.kind === 'field' && row.field?.location != null) return String(row.field.location);
      if (row.kind === 'bed' && row.bed?.field != null) return String(row.bed.field);
      return null;
    case 'location': return row.locationName ?? row.location?.name ?? null;
    case 'field': return row.fieldName ?? row.field?.name ?? null;
    case 'bed': return row.bedName ?? row.bed?.name ?? null;
    case 'crop': return row.kind === 'plantingPlan' ? row.cropName ?? null : null;
    case 'area_sqm': return toFiniteNumber(row.areaSqm);
    case 'length_m': return toFiniteNumber(row.lengthM);
    case 'width_m': return toFiniteNumber(row.widthM);
    case 'planned_plant_count': return row.plannedPlantCount ?? null;
    case 'parcel_rotation_group': return row.parcelRotationGroup ?? null;
    case 'light_condition':
    case 'soil_moisture':
    case 'irrigation':
    case 'soil_type':
      if (row.kind === 'plantingPlan') {
        const eff = row.effectiveConditions?.[column]?.value;
        return eff ? getSiteConditionValueLabel(t, column, eff) : null;
      }
      return ownConditionLabel(t, entity, column);
    case 'cultivation_environment':
      return row.kind === 'field' && row.field?.cultivation_environment
        ? getSiteConditionValueLabel(t, 'cultivation_environment', row.field.cultivation_environment)
        : null;
    case 'exposure': return row.kind === 'location' ? getExposureLabel(t, row.location?.exposure) : null;
    case 'soil_description': return entity?.soil_description || null;
    case 'wind_exposure': return entity?.wind_exposure || null;
    case 'water_supply': return entity?.water_supply || null;
    case 'address': return row.kind === 'location' ? row.location?.address || null : null;
    case 'description': return row.kind === 'location' ? row.location?.description || null : null;
    case 'latitude': return row.kind === 'location' ? toFiniteNumber(row.location?.latitude) : null;
    case 'longitude': return row.kind === 'location' ? toFiniteNumber(row.location?.longitude) : null;
    case 'notes': return row.notes || entity?.notes || null;
    case 'layout_x': return layout ? layout.x : null;
    case 'layout_y': return layout ? layout.y : null;
    case 'runs_across_parcel': return row.kind === 'bed' && layout ? Boolean(layout.runs_across_parcel) : null;
  }
}

export function buildGrowingAreaExportSheet(
  t: TFunction,
  sheetName: string,
  rows: readonly GrowingAreaExportRowData[],
  columns: readonly GrowingAreaCanonicalField[] = GROWING_AREA_TABLE_COLUMNS,
): TabularSheet {
  const headerRow = columns.map(column => getGrowingAreaColumnHeader(t, column));
  const dataRows = rows.map(row => columns.map(column => cellValueForExportRow(t, row, column)));
  return {
    name: sheetName,
    rows: [headerRow, ...dataRows],
    layout: { header: true },
  };
}

export function exportRowToAreaInput(row: GrowingAreaExportRowData): GrowingAreaImportAreaInput | null {
  if (row.kind === 'plantingPlan') return null;
  const layout = exportRowLayout(row);
  if (row.kind === 'location' && row.location) {
    const loc = row.location;
    return {
      type: 'location',
      id: loc.id != null ? String(loc.id) : null,
      name: loc.name,
      length_m: toFiniteNumber(row.lengthM ?? loc.length_m),
      width_m: toFiniteNumber(row.widthM ?? loc.width_m),
      area_sqm: toFiniteNumber(row.areaSqm ?? loc.area_sqm),
      light_condition: loc.light_condition ?? null,
      soil_moisture: loc.soil_moisture ?? null,
      irrigation: loc.irrigation ?? null,
      soil_type: loc.soil_type ?? null,
      exposure: loc.exposure ?? null,
      address: loc.address ?? '',
      description: loc.description ?? '',
      latitude: toFiniteNumber(loc.latitude),
      longitude: toFiniteNumber(loc.longitude),
      soil_description: loc.soil_description ?? '',
      wind_exposure: loc.wind_exposure ?? '',
      water_supply: loc.water_supply ?? '',
      notes: loc.notes ?? '',
      layout,
    };
  }
  if (row.kind === 'field' && row.field) {
    const fld = row.field;
    return {
      type: 'field',
      id: fld.id != null ? String(fld.id) : null,
      parent_id: fld.location != null ? String(fld.location) : null,
      location: row.locationName ?? row.location?.name ?? fld.location_name ?? null,
      name: fld.name,
      length_m: toFiniteNumber(row.lengthM ?? fld.length_m),
      width_m: toFiniteNumber(row.widthM ?? fld.width_m),
      area_sqm: toFiniteNumber(row.areaSqm ?? fld.area_sqm),
      cultivation_environment: fld.cultivation_environment ?? null,
      light_condition: fld.light_condition ?? null,
      soil_moisture: fld.soil_moisture ?? null,
      irrigation: fld.irrigation ?? null,
      soil_type: fld.soil_type ?? null,
      soil_description: fld.soil_description ?? '',
      wind_exposure: fld.wind_exposure ?? '',
      water_supply: fld.water_supply ?? '',
      notes: fld.notes ?? '',
      layout,
    };
  }
  if (row.kind === 'bed' && row.bed) {
    const bed = row.bed;
    return {
      type: 'bed',
      id: bed.id != null ? String(bed.id) : null,
      parent_id: bed.field != null ? String(bed.field) : null,
      location: row.locationName ?? row.location?.name ?? null,
      field: row.fieldName ?? row.field?.name ?? bed.field_name ?? null,
      name: bed.name,
      length_m: toFiniteNumber(row.lengthM ?? bed.length_m),
      width_m: toFiniteNumber(row.widthM ?? bed.width_m),
      area_sqm: toFiniteNumber(row.areaSqm ?? bed.area_sqm),
      light_condition: bed.light_condition ?? null,
      soil_moisture: bed.soil_moisture ?? null,
      irrigation: bed.irrigation ?? null,
      soil_type: bed.soil_type ?? null,
      soil_description: bed.soil_description ?? '',
      wind_exposure: bed.wind_exposure ?? '',
      water_supply: bed.water_supply ?? '',
      notes: bed.notes ?? '',
      layout,
    };
  }
  return null;
}

export function buildGrowingAreaExportJson(
  rows: readonly GrowingAreaExportRowData[],
  meta: {
    sourceProjectId: number | null;
    season: { id: number; label: string; start_date: string; end_date: string } | null;
  },
): GrowingAreaExportJsonDocument {
  const areas = rows
    .map(exportRowToAreaInput)
    .filter((entry): entry is GrowingAreaImportAreaInput => entry !== null);
  return {
    format: GROWING_AREA_JSON_FORMAT,
    schema_version: GROWING_AREA_JSON_SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    source_project_id: meta.sourceProjectId,
    season: meta.season,
    areas,
  };
}

export function buildGrowingAreaTemplateAreas(t: TFunction): GrowingAreaImportAreaInput[] {
  const locName = t('hierarchy:import.template.locationName');
  const parcelA = t('hierarchy:import.template.parcelA');
  const parcelB = t('hierarchy:import.template.parcelB');
  const bed1 = t('hierarchy:import.template.bed1');
  const bed2 = t('hierarchy:import.template.bed2');
  return [
    {
      type: 'location',
      id: 'loc-1',
      name: locName,
      length_m: 60,
      width_m: 40,
      area_sqm: 2400,
      light_condition: 'sunny',
      soil_moisture: 'normal',
      irrigation: 'available',
      soil_type: 'loam',
      exposure: 'south',
      address: t('hierarchy:import.template.address'),
      description: t('hierarchy:import.template.description'),
      latitude: 48.137,
      longitude: 11.576,
      soil_description: '',
      wind_exposure: '',
      water_supply: '',
      notes: t('hierarchy:import.template.locationNote'),
      layout: null,
    },
    {
      type: 'field',
      id: 'field-1',
      parent_id: 'loc-1',
      location: locName,
      name: parcelA,
      length_m: 25,
      width_m: 12,
      area_sqm: 300,
      cultivation_environment: 'open_field',
      light_condition: null,
      soil_moisture: null,
      irrigation: null,
      soil_type: null,
      soil_description: '',
      wind_exposure: '',
      water_supply: '',
      notes: '',
      layout: null,
    },
    {
      type: 'field',
      id: 'field-2',
      parent_id: 'loc-1',
      location: locName,
      name: parcelB,
      length_m: 20,
      width_m: 8,
      area_sqm: 160,
      cultivation_environment: 'polytunnel',
      light_condition: 'partial_shade',
      soil_moisture: null,
      irrigation: null,
      soil_type: null,
      soil_description: '',
      wind_exposure: '',
      water_supply: '',
      notes: '',
      layout: null,
    },
    {
      type: 'bed',
      id: 'bed-1',
      parent_id: 'field-1',
      location: locName,
      field: parcelA,
      name: bed1,
      length_m: 12.5,
      width_m: 1.2,
      area_sqm: 15,
      light_condition: null,
      soil_moisture: null,
      irrigation: null,
      soil_type: null,
      soil_description: '',
      wind_exposure: '',
      water_supply: '',
      notes: t('hierarchy:import.template.bedNote'),
      layout: null,
    },
    {
      type: 'bed',
      id: 'bed-2',
      parent_id: 'field-1',
      location: locName,
      field: parcelA,
      name: bed2,
      length_m: null,
      width_m: null,
      area_sqm: null,
      light_condition: null,
      soil_moisture: 'moist',
      irrigation: null,
      soil_type: null,
      soil_description: '',
      wind_exposure: '',
      water_supply: '',
      notes: '',
      layout: null,
    },
    {
      type: 'bed',
      id: 'bed-3',
      parent_id: 'field-2',
      location: locName,
      field: parcelB,
      name: bed1,
      length_m: 10,
      width_m: 1.2,
      area_sqm: 12,
      light_condition: null,
      soil_moisture: null,
      irrigation: 'available',
      soil_type: null,
      soil_description: '',
      wind_exposure: '',
      water_supply: '',
      notes: '',
      layout: null,
    },
  ];
}

function areaInputToExportRow(entry: GrowingAreaImportAreaInput): GrowingAreaExportRowData {
  const kind = entry.type ?? 'location';
  if (kind === 'location') {
    const loc: Location = {
      name: entry.name ?? entry.location ?? '',
      length_m: entry.length_m ?? null,
      width_m: entry.width_m ?? null,
      area_sqm: entry.area_sqm ?? null,
      light_condition: entry.light_condition ?? null,
      soil_moisture: entry.soil_moisture ?? null,
      irrigation: entry.irrigation ?? null,
      soil_type: entry.soil_type ?? null,
      exposure: entry.exposure ?? null,
      address: entry.address ?? '',
      description: entry.description ?? '',
      latitude: entry.latitude ?? undefined,
      longitude: entry.longitude ?? undefined,
      soil_description: entry.soil_description ?? '',
      wind_exposure: entry.wind_exposure ?? '',
      water_supply: entry.water_supply ?? '',
      notes: entry.notes ?? '',
      boundary_x: entry.layout?.x ?? null,
      boundary_y: entry.layout?.y ?? null,
    };
    return {
      kind: 'location',
      location: loc,
      locationName: loc.name,
      areaSqm: loc.area_sqm,
      lengthM: loc.length_m,
      widthM: loc.width_m,
      notes: loc.notes,
    };
  }
  if (kind === 'field') {
    const fld: Field = {
      name: entry.name ?? entry.field ?? '',
      location: 0,
      length_m: entry.length_m ?? null,
      width_m: entry.width_m ?? null,
      area_sqm: entry.area_sqm ?? undefined,
      cultivation_environment: (entry.cultivation_environment ?? null) as CultivationEnvironment | null,
      light_condition: entry.light_condition ?? null,
      soil_moisture: entry.soil_moisture ?? null,
      irrigation: entry.irrigation ?? null,
      soil_type: entry.soil_type ?? null,
      soil_description: entry.soil_description ?? '',
      wind_exposure: entry.wind_exposure ?? '',
      water_supply: entry.water_supply ?? '',
      notes: entry.notes ?? '',
    };
    return {
      kind: 'field',
      field: fld,
      locationName: entry.location ?? null,
      fieldName: fld.name,
      areaSqm: entry.area_sqm ?? null,
      lengthM: fld.length_m,
      widthM: fld.width_m,
      notes: fld.notes,
      fieldLayout: entry.layout ? { field: 0, location: 0, x: entry.layout.x, y: entry.layout.y } : undefined,
    };
  }
  const bed: Bed = {
    name: entry.name ?? entry.bed ?? '',
    field: 0,
    length_m: entry.length_m ?? null,
    width_m: entry.width_m ?? null,
    area_sqm: entry.area_sqm ?? undefined,
    light_condition: entry.light_condition ?? null,
    soil_moisture: entry.soil_moisture ?? null,
    irrigation: entry.irrigation ?? null,
    soil_type: entry.soil_type ?? null,
    soil_description: entry.soil_description ?? '',
    wind_exposure: entry.wind_exposure ?? '',
    water_supply: entry.water_supply ?? '',
    notes: entry.notes ?? '',
  };
  return {
    kind: 'bed',
    bed,
    locationName: entry.location ?? null,
    fieldName: entry.field ?? null,
    bedName: bed.name,
    areaSqm: entry.area_sqm ?? null,
    lengthM: bed.length_m,
    widthM: bed.width_m,
    notes: bed.notes,
    bedLayout: entry.layout ? {
      bed: 0,
      location: 0,
      x: entry.layout.x,
      y: entry.layout.y,
      runs_across_parcel: Boolean(entry.layout.runs_across_parcel),
    } : undefined,
  };
}

function buildTemplateTabularSheet(t: TFunction): TabularSheet {
  const areas = buildGrowingAreaTemplateAreas(t);
  const headerRow = GROWING_AREA_TEMPLATE_COLUMNS.map(col => getGrowingAreaColumnHeader(t, col));
  const dataRows = areas.map(entry => {
    const rowData = areaInputToExportRow(entry);
    return GROWING_AREA_TEMPLATE_COLUMNS.map(col => {
      if (col === 'id') return entry.id ?? null;
      if (col === 'parent_id') return entry.parent_id ?? null;
      return cellValueForExportRow(t, rowData, col);
    });
  });
  return {
    name: t('hierarchy:title'),
    rows: [headerRow, ...dataRows],
    layout: { header: true },
  };
}

export function buildGrowingAreaTemplateFile(
  t: TFunction,
  format: GrowingAreaExportFormat,
): { content: Uint8Array | string; filename: string; mime: string } {
  const filename = buildLocalizedDownloadFilename(t('hierarchy:import.template.filename'), format);
  if (format === 'json') {
    const doc: GrowingAreaExportJsonDocument = {
      format: GROWING_AREA_JSON_FORMAT,
      schema_version: GROWING_AREA_JSON_SCHEMA_VERSION,
      exported_at: new Date().toISOString(),
      source_project_id: null,
      season: null,
      areas: buildGrowingAreaTemplateAreas(t),
    };
    return {
      content: `${JSON.stringify(doc, null, 2)}\n`,
      filename,
      mime: 'application/json;charset=utf-8',
    };
  }
  const sheet = buildTemplateTabularSheet(t);
  return {
    content: writeTabularFile([sheet], format),
    filename,
    mime: TABULAR_MIME[format],
  };
}

export function downloadGrowingAreaTemplate(t: TFunction, format: GrowingAreaExportFormat): void {
  if (format === 'json') {
    const { content, filename, mime } = buildGrowingAreaTemplateFile(t, 'json');
    const text = typeof content === 'string' ? content : new TextDecoder().decode(content);
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    return;
  }
  const sheet = buildTemplateTabularSheet(t);
  const filename = buildLocalizedDownloadFilename(t('hierarchy:import.template.filename'), format);
  downloadTabularFile([sheet], format, filename);
}

interface LookupTables {
  headers: Map<string, GrowingAreaCanonicalField>;
  types: Map<string, GrowingAreaImportType | 'plantingPlan'>;
  enums: Record<string, Map<string, string>>;
  booleans: Map<string, boolean>;
}

const CANONICAL_HEADER_ALIASES: Record<string, GrowingAreaCanonicalField> = {
  ...Object.fromEntries(growingAreaOnlyAliases()),
  id: 'id',
  location: 'location',
  site: 'location',
  field: 'field',
  parcel: 'field',
  plot: 'field',
  bed: 'bed',
  crop: 'crop',
  area: 'area_sqm',
  area_sqm: 'area_sqm',
  'area (m2)': 'area_sqm',
  'area (m²)': 'area_sqm',
  planned_plant_count: 'planned_plant_count',
  parcel_rotation_group: 'parcel_rotation_group',
  light_condition: 'light_condition',
  light: 'light_condition',
  soil_moisture: 'soil_moisture',
  moisture: 'soil_moisture',
  irrigation: 'irrigation',
  soil_type: 'soil_type',
  cultivation_environment: 'cultivation_environment',
  exposure: 'exposure',
  soil_description: 'soil_description',
  wind_exposure: 'wind_exposure',
  water_supply: 'water_supply',
  address: 'address',
  description: 'description',
  latitude: 'latitude',
  longitude: 'longitude',
  notes: 'notes',
  layout_x: 'layout_x',
  layout_y: 'layout_y',
  runs_across_parcel: 'runs_across_parcel',
};

const ENUM_CODE_LISTS: Record<string, readonly string[]> = {
  light_condition: ['sunny', 'partial_shade', 'shade'],
  soil_moisture: ['dry', 'normal', 'moist'],
  irrigation: ['available', 'unavailable'],
  soil_type: ['sand', 'loam', 'clay'],
  cultivation_environment: ['open_field', 'polytunnel', 'greenhouse'],
  exposure: ['north', 'south', 'east', 'west', 'flat'],
};

const BOOLEAN_TOKENS: ReadonlyArray<[string, boolean]> = [
  ['true', true], ['1', true], ['yes', true], ['ja', true], ['oui', true], ['sí', true], ['si', true], ['sì', true], ['sim', true],
  ['false', false], ['0', false], ['no', false], ['nein', false], ['non', false], ['não', false], ['nao', false], ['nee', false],
];

async function buildMultiLanguageLookups(): Promise<LookupTables> {
  await loadLanguages().catch(() => undefined);
  const headers = new Map<string, GrowingAreaCanonicalField>(Object.entries(CANONICAL_HEADER_ALIASES));
  const types = new Map<string, GrowingAreaImportType | 'plantingPlan'>([
    ['location', 'location'],
    ['site', 'location'],
    ['field', 'field'],
    ['parcel', 'field'],
    ['plot', 'field'],
    ['bed', 'bed'],
    ['planting_plan', 'plantingPlan'],
    ['planting plan', 'plantingPlan'],
  ]);
  const enums: Record<string, Map<string, string>> = {};
  for (const [field, codes] of Object.entries(ENUM_CODE_LISTS)) {
    const map = new Map<string, string>();
    for (const code of codes) map.set(code, code);
    enums[field] = map;
  }
  const booleans = new Map<string, boolean>(BOOLEAN_TOKENS);

  for (const { code } of SUPPORTED_LANGUAGES) {
    if (!i18n.hasResourceBundle(code, 'hierarchy')) continue;
    const fixedT = i18n.getFixedT(code, ['hierarchy', 'locations', 'plantingPlans', 'crops', 'common']);
    for (const column of GROWING_AREA_TABLE_COLUMNS) {
      const label = getGrowingAreaColumnHeader(fixedT, column);
      if (label) headers.set(normalizeToken(label), column);
    }
    for (const kind of ['location', 'field', 'bed', 'plantingPlan'] as const) {
      const label = getAreaTypeLabel(fixedT, kind);
      if (label) types.set(normalizeToken(label), kind);
    }
    for (const field of ['light_condition', 'soil_moisture', 'irrigation', 'soil_type', 'cultivation_environment'] as const) {
      for (const value of ENUM_CODE_LISTS[field]) {
        const label = getSiteConditionValueLabel(fixedT, field, value);
        if (label) enums[field].set(normalizeToken(label), value);
      }
    }
    for (const value of ENUM_CODE_LISTS.exposure) {
      const label = fixedT(`locations:exposure.${value}`);
      if (label) enums.exposure.set(normalizeToken(label), value);
    }
    const yesLabel = fixedT('crops:history.booleanYes');
    const noLabel = fixedT('crops:history.booleanNo');
    if (yesLabel) booleans.set(normalizeToken(yesLabel), true);
    if (noLabel) booleans.set(normalizeToken(noLabel), false);
  }
  return { headers, types, enums, booleans };
}

function normalizeCellString(cell: SpreadsheetCell, isCsv: boolean): string {
  if (cell === null || cell === undefined) return '';
  const text = typeof cell === 'string' ? cell : String(cell);
  return isCsv ? restoreCsvFormulaText(text) : text;
}

function parseCellNumber(
  cell: SpreadsheetCell,
  isCsv: boolean,
  field: GrowingAreaCanonicalField,
  rowNumber: number,
  sheet: string | undefined,
  errors: GrowingAreaClientParseError[],
): number | null {
  if (cell === null || cell === undefined || cell === '') return null;
  if (typeof cell === 'number') {
    if (Number.isFinite(cell)) return cell;
    errors.push({ sheet, row: rowNumber, field, code: 'invalid_number' });
    return null;
  }
  if (typeof cell === 'boolean') {
    errors.push({ sheet, row: rowNumber, field, code: 'invalid_number' });
    return null;
  }
  const text = normalizeCellString(cell, isCsv).trim().replace(',', '.');
  if (!text) return null;
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) {
    errors.push({ sheet, row: rowNumber, field, code: 'invalid_number', detail: text });
    return null;
  }
  return parsed;
}

function parseCellBoolean(
  cell: SpreadsheetCell,
  isCsv: boolean,
  lookups: LookupTables,
  rowNumber: number,
  sheet: string | undefined,
  errors: GrowingAreaClientParseError[],
): boolean | null {
  if (cell === null || cell === undefined || cell === '') return null;
  if (typeof cell === 'boolean') return cell;
  const token = normalizeToken(normalizeCellString(cell, isCsv));
  if (!token) return null;
  const resolved = lookups.booleans.get(token);
  if (resolved === undefined) {
    errors.push({ sheet, row: rowNumber, field: 'runs_across_parcel', code: 'invalid_boolean', detail: token });
    return null;
  }
  return resolved;
}

function parseCellEnum(
  cell: SpreadsheetCell,
  isCsv: boolean,
  field: GrowingAreaCanonicalField,
  lookups: LookupTables,
  rowNumber: number,
  sheet: string | undefined,
  errors: GrowingAreaClientParseError[],
): string | null {
  const raw = normalizeCellString(cell, isCsv).trim();
  if (!raw) return null;
  const resolved = lookups.enums[field]?.get(normalizeToken(raw));
  if (!resolved) {
    errors.push({ sheet, row: rowNumber, field, code: 'invalid_choice', detail: raw });
    return null;
  }
  return resolved;
}

function detectFormatFromFilename(filename: string): GrowingAreaExportFormat | null {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'ods' || ext === 'xlsx' || ext === 'csv' || ext === 'json') return ext;
  return null;
}

function parseTabularRow(
  row: readonly SpreadsheetCell[],
  rowIndex: number,
  sheetName: string | undefined,
  isCsv: boolean,
  columnIndexMap: ReadonlyMap<number, GrowingAreaCanonicalField>,
  tableHasFormula: (col: number) => boolean,
  lookups: LookupTables,
  parseErrors: GrowingAreaClientParseError[],
): { entry: GrowingAreaImportAreaInput | null; skippedReadOnly: boolean } {
  const rowNumber = rowIndex + 1;
  let hasFormulaError = false;
  for (const [colIdx, field] of columnIndexMap.entries()) {
    if (READ_ONLY_TABLE_FIELDS.has(field)) continue;
    if (tableHasFormula(colIdx)) {
      parseErrors.push({ sheet: sheetName, row: rowNumber, field, code: 'formula_not_allowed' });
      hasFormulaError = true;
    }
  }
  if (hasFormulaError) return { entry: null, skippedReadOnly: false };

  const rawByField = new Map<GrowingAreaCanonicalField, SpreadsheetCell>();
  for (const [colIdx, field] of columnIndexMap.entries()) {
    rawByField.set(field, row[colIdx] ?? null);
  }

  const rawTypeText = normalizeCellString(rawByField.get('type') ?? null, isCsv).trim();
  const resolvedType = rawTypeText ? lookups.types.get(normalizeToken(rawTypeText)) : undefined;
  const cropText = normalizeCellString(rawByField.get('crop') ?? null, isCsv).trim();
  if (resolvedType === 'plantingPlan' || (!rawTypeText && cropText)) {
    return { entry: null, skippedReadOnly: true };
  }
  if (rawTypeText && !resolvedType) {
    parseErrors.push({ sheet: sheetName, row: rowNumber, field: 'type', code: 'invalid_type', detail: rawTypeText });
    return { entry: null, skippedReadOnly: false };
  }

  const locText = normalizeCellString(rawByField.get('location') ?? null, isCsv).trim();
  const fldText = normalizeCellString(rawByField.get('field') ?? null, isCsv).trim();
  const bedText = normalizeCellString(rawByField.get('bed') ?? null, isCsv).trim();
  const areaType: GrowingAreaImportType | undefined =
    resolvedType ?? (bedText ? 'bed' : fldText ? 'field' : locText ? 'location' : undefined);

  const entry: GrowingAreaImportAreaInput = {
    source_sheet: sheetName ?? null,
    source_row: rowNumber,
  };
  if (areaType) entry.type = areaType;
  if (rawByField.has('id')) {
    const idText = normalizeCellString(rawByField.get('id') ?? null, isCsv).trim();
    entry.id = idText || null;
  }
  if (rawByField.has('parent_id')) {
    const pidText = normalizeCellString(rawByField.get('parent_id') ?? null, isCsv).trim();
    entry.parent_id = pidText || null;
  }
  if (locText) entry.location = locText;
  if (fldText) entry.field = fldText;
  if (bedText) entry.bed = bedText;
  entry.name = areaType === 'bed' ? bedText : areaType === 'field' ? fldText : locText;

  let layoutX: number | null = null;
  let layoutY: number | null = null;
  let runsAcross: boolean | null = null;
  let hasLayoutValue = false;

  for (const [field, cell] of rawByField.entries()) {
    if (READ_ONLY_TABLE_FIELDS.has(field) || field === 'type' || field === 'id' || field === 'parent_id'
      || field === 'location' || field === 'field' || field === 'bed') {
      continue;
    }
    const nonEmpty = cell !== null && cell !== undefined && String(cell).trim() !== '';
    if (LOCATION_ONLY_SET.has(field) && areaType !== 'location' && !nonEmpty) continue;
    if (FIELD_ONLY_SET.has(field) && areaType !== 'field' && !nonEmpty) continue;

    if (field === 'layout_x') {
      layoutX = parseCellNumber(cell, isCsv, field, rowNumber, sheetName, parseErrors);
      if (nonEmpty) hasLayoutValue = true;
      continue;
    }
    if (field === 'layout_y') {
      layoutY = parseCellNumber(cell, isCsv, field, rowNumber, sheetName, parseErrors);
      if (nonEmpty) hasLayoutValue = true;
      continue;
    }
    if (field === 'runs_across_parcel') {
      runsAcross = parseCellBoolean(cell, isCsv, lookups, rowNumber, sheetName, parseErrors);
      if (runsAcross) hasLayoutValue = true;
      continue;
    }
    if (NUMBER_FIELDS.has(field)) {
      const value = parseCellNumber(cell, isCsv, field, rowNumber, sheetName, parseErrors);
      (entry as Record<string, unknown>)[field] = value;
      continue;
    }
    if (field in ENUM_CODE_LISTS) {
      const value = parseCellEnum(cell, isCsv, field, lookups, rowNumber, sheetName, parseErrors);
      (entry as Record<string, unknown>)[field] = value;
      continue;
    }
    if (TEXT_FIELDS.has(field)) {
      (entry as Record<string, unknown>)[field] = normalizeCellString(cell, isCsv);
    }
  }

  if (hasLayoutValue) {
    if (layoutX !== null && layoutY !== null) {
      entry.layout = areaType === 'bed'
        ? { x: layoutX, y: layoutY, runs_across_parcel: Boolean(runsAcross) }
        : { x: layoutX, y: layoutY, ...(runsAcross ? { runs_across_parcel: true } : {}) };
    } else {
      entry.layout_x = layoutX;
      entry.layout_y = layoutY;
      if (runsAcross !== null) entry.runs_across_parcel = runsAcross;
    }
  } else if (rawByField.has('layout_x') || rawByField.has('layout_y')) {
    entry.layout = null;
  }

  return { entry, skippedReadOnly: false };
}

function rejectedFile(format: GrowingAreaExportFormat, code: string): ParsedGrowingAreaFileResult {
  return {
    format,
    sourceProjectId: null,
    areas: [],
    recognizedColumns: [],
    ignoredColumns: [],
    skippedReadOnlyRows: 0,
    parseErrors: [{ code }],
  };
}

/** A planting-plan list has a planting-plan column and none that only growing areas have. */
async function isPlantingPlanList(headers: readonly string[], areaFields: ReadonlySet<GrowingAreaCanonicalField>): Promise<boolean> {
  if ((['type', 'parent_id', 'length_m', 'width_m'] as const).some(field => areaFields.has(field))) return false;
  const lookups = await buildPlantingPlanLookupTables();
  return headers.some(header => {
    const field = lookups.headers.get(normalizeToken(header));
    return field !== undefined && isPlanOnlyField(field);
  });
}

function parseJsonImportContent(text: string): ParsedGrowingAreaFileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      format: 'json',
      sourceProjectId: null,
      areas: [],
      recognizedColumns: [],
      ignoredColumns: [],
      skippedReadOnlyRows: 0,
      parseErrors: [{ code: 'invalid_json' }],
    };
  }
  let rawAreas: unknown[] | null = null;
  let sourceProjectId: number | null = null;
  if (Array.isArray(parsed)) {
    rawAreas = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    if (obj.format !== undefined && obj.format !== GROWING_AREA_JSON_FORMAT) {
      return rejectedFile('json', obj.format === PLANTING_PLAN_JSON_FORMAT
        ? FOREIGN_FILE_CODES.plantingPlans
        : 'unsupported_json_format');
    }
    if (obj.schema_version !== undefined && obj.schema_version !== GROWING_AREA_JSON_SCHEMA_VERSION) {
      return {
        format: 'json', sourceProjectId: null, areas: [], recognizedColumns: [], ignoredColumns: [],
        skippedReadOnlyRows: 0, parseErrors: [{ code: 'unsupported_schema_version' }],
      };
    }
    if (Array.isArray(obj.areas)) {
      rawAreas = obj.areas;
      if (typeof obj.source_project_id === 'number' && Number.isInteger(obj.source_project_id)) {
        sourceProjectId = obj.source_project_id;
      }
    }
  }
  if (!rawAreas) {
    return {
      format: 'json', sourceProjectId: null, areas: [], recognizedColumns: [], ignoredColumns: [],
      skippedReadOnlyRows: 0, parseErrors: [{ code: 'unsupported_json_format' }],
    };
  }
  const areas: GrowingAreaImportAreaInput[] = rawAreas.map((item, idx) => (
    item && typeof item === 'object' && !Array.isArray(item)
      ? { ...(item as GrowingAreaImportAreaInput), source_row: idx + 1 }
      : ({ source_row: idx + 1 } as GrowingAreaImportAreaInput)
  ));
  return {
    format: 'json',
    sourceProjectId,
    areas,
    recognizedColumns: [],
    ignoredColumns: [],
    skippedReadOnlyRows: 0,
    parseErrors: areas.length === 0 ? [{ code: 'empty_file' }] : [],
  };
}

export async function parseGrowingAreaImportContent(
  content: ArrayBuffer | string,
  format: GrowingAreaExportFormat,
): Promise<ParsedGrowingAreaFileResult> {
  if (format === 'json') {
    const text = typeof content === 'string' ? content : new TextDecoder().decode(new Uint8Array(content));
    return parseJsonImportContent(text);
  }
  const buffer = typeof content === 'string'
    ? new TextEncoder().encode(content).buffer
    : content;
  let tables;
  try {
    tables = parseSpreadsheetTables(buffer, format as TabularFormat);
  } catch {
    return {
      format, sourceProjectId: null, areas: [], recognizedColumns: [], ignoredColumns: [],
      skippedReadOnlyRows: 0, parseErrors: [{ code: 'invalid_spreadsheet' }],
    };
  }
  if (isProjectExport(tables)) return rejectedFile(format, FOREIGN_FILE_CODES.projectExport);
  const table = tables.find(candidate => candidate.rows.length > 0);
  if (!table || table.rows.length === 0) {
    return {
      format, sourceProjectId: null, areas: [], recognizedColumns: [], ignoredColumns: [],
      skippedReadOnlyRows: 0, parseErrors: [{ code: 'empty_file' }],
    };
  }
  const lookups = await buildMultiLanguageLookups();
  const isCsv = format === 'csv';
  const headerRow = table.rows[0];
  const columnIndexMap = new Map<number, GrowingAreaCanonicalField>();
  const recognizedColumns: GrowingAreaColumnMapping[] = [];
  const ignoredColumns: string[] = [];
  const seenFields = new Set<GrowingAreaCanonicalField>();

  headerRow.forEach((cell, colIdx) => {
    const header = normalizeCellString(cell, isCsv).trim();
    if (!header) return;
    const mapped = lookups.headers.get(normalizeToken(header));
    if (mapped && !seenFields.has(mapped)) {
      seenFields.add(mapped);
      columnIndexMap.set(colIdx, mapped);
      if (!READ_ONLY_TABLE_FIELDS.has(mapped)) {
        recognizedColumns.push({ header, field: mapped });
      } else {
        ignoredColumns.push(header);
      }
    } else {
      ignoredColumns.push(header);
    }
  });

  const headerTexts = headerRow.map(cell => normalizeCellString(cell, isCsv).trim());
  if (await isPlantingPlanList(headerTexts, seenFields)) return rejectedFile(format, FOREIGN_FILE_CODES.plantingPlans);

  if (!seenFields.has('location') && !seenFields.has('field') && !seenFields.has('bed')) {
    return {
      format, sourceProjectId: null, areas: [], recognizedColumns, ignoredColumns,
      skippedReadOnlyRows: 0, parseErrors: [{ sheet: table.name || undefined, row: 1, code: 'missing_area_columns' }],
    };
  }

  const areas: GrowingAreaImportAreaInput[] = [];
  const parseErrors: GrowingAreaClientParseError[] = [];
  let skippedReadOnlyRows = 0;
  const sheetName = table.name || undefined;

  for (let rowIndex = 1; rowIndex < table.rows.length; rowIndex++) {
    const row = table.rows[rowIndex];
    const hasContent = row.some(cell => cell !== null && cell !== undefined && String(cell).trim() !== '');
    if (!hasContent) continue;
    const { entry, skippedReadOnly } = parseTabularRow(
      row,
      rowIndex,
      sheetName,
      isCsv,
      columnIndexMap,
      col => isFormulaCell(table, rowIndex, col),
      lookups,
      parseErrors,
    );
    if (skippedReadOnly) {
      skippedReadOnlyRows += 1;
    } else if (entry) {
      areas.push(entry);
    }
  }

  if (areas.length === 0 && parseErrors.length === 0) {
    parseErrors.push({ sheet: sheetName, code: 'empty_file' });
  }
  return {
    format,
    sourceProjectId: null,
    areas,
    recognizedColumns,
    ignoredColumns,
    skippedReadOnlyRows,
    parseErrors,
  };
}

export async function parseGrowingAreaImportFile(file: File): Promise<ParsedGrowingAreaFileResult> {
  const format = detectFormatFromFilename(file.name);
  if (!format) {
    return {
      format: 'ods',
      sourceProjectId: null,
      areas: [],
      recognizedColumns: [],
      ignoredColumns: [],
      skippedReadOnlyRows: 0,
      parseErrors: [{ code: 'unsupported_file_type' }],
    };
  }
  const buffer = await file.arrayBuffer();
  return parseGrowingAreaImportContent(buffer, format);
}
