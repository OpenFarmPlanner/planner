import { beforeAll, describe, expect, it } from 'vitest';
import {
  buildGrowingAreaExportSheet,
  buildGrowingAreaTemplateFile,
  parseGrowingAreaImportContent,
  parseGrowingAreaImportFile,
  type GrowingAreaExportRowData,
} from '../components/hierarchy/growingAreaExchange';
import { parseSpreadsheetFile } from '../crops/spreadsheetImport';
import { FOREIGN_FILE_CODES } from '../export/foreignImportFile';
import { writeTabularFile } from '../export/tabularFile';
import { TABULAR_MIME, type TabularFormat } from '../export/tabularFormats';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { createPlantingPlanTemplateFile, parsePlantingPlanImportFile } from '../planting-plans/plantingPlanExchange';
import { projectSheets, type ProjectDataset } from '../projects/projectTabularExport';
import schema from '../../../tests/fixtures/project_export_schema.json';

const LANGUAGES = SUPPORTED_LANGUAGES.map(({ code }) => code);
const SPREADSHEETS: readonly TabularFormat[] = ['ods', 'xlsx', 'csv'];
const namespaces = ['plantingPlans', 'hierarchy', 'locations', 'crops', 'common'];

function fileOf(content: Uint8Array | string, name: string, type: string): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const file = new File([new Uint8Array(bytes)], name, { type });
  if (!file.arrayBuffer) {
    Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  }
  if (!file.text) Object.defineProperty(file, 'text', { value: async () => new TextDecoder().decode(bytes) });
  return file;
}

const growingTemplate = (lng: string, format: TabularFormat | 'json'): File => {
  const { content, filename, mime } = buildGrowingAreaTemplateFile(i18n.getFixedT(lng, namespaces), format);
  return fileOf(content, filename, mime);
};

/** A growing-area export, which also lists the planting plans of its beds. */
const growingExport = (lng: string, format: TabularFormat): File => {
  const rows: GrowingAreaExportRowData[] = [
    { kind: 'bed', locationName: 'Farm', fieldName: 'A', bedName: '1' },
    { kind: 'plantingPlan', locationName: 'Farm', fieldName: 'A', bedName: '1', cropName: 'Carrot' },
  ];
  const sheet = buildGrowingAreaExportSheet(i18n.getFixedT(lng, namespaces), 'Areas', rows);
  return fileOf(writeTabularFile([sheet], format), `areas.${format}`, TABULAR_MIME[format]);
};

const emptyProject = (): ProjectDataset => ({
  version: 1, project_id: '1', timestamp: '2026-03-29T04:05:06Z',
  domains: Object.fromEntries(Object.entries(schema as Record<string, ProjectDataset['domains'][string]['columns']>)
    .map(([key, columns]) => [key, { columns: columns.map(({ key: field, type, target }) => ({ key: field, type, target })), rows: [] }])),
});

const projectFile = (lng: string, format: TabularFormat): File => {
  const sheets = projectSheets(emptyProject(), format, i18n.getFixedT(lng));
  // CSV project exports are archives; the manifest alone is the CSV a user can pick here.
  const content = writeTabularFile(format === 'csv' ? sheets.slice(0, 1) : sheets, format);
  return fileOf(content, `project.${format}`, TABULAR_MIME[format]);
};

const code = (result: { parseErrors: { code: string }[] }): string | undefined => result.parseErrors[0]?.code;

describe('files from the other import', () => {
  beforeAll(async () => { await loadLanguages(LANGUAGES); });

  it.each(LANGUAGES)('the planting-plan import rejects %s growing-area templates and exports', async (lng) => {
    for (const file of [...SPREADSHEETS.flatMap(format => [growingTemplate(lng, format), growingExport(lng, format)]), growingTemplate(lng, 'json')]) {
      const parsed = await parsePlantingPlanImportFile(file);
      expect(code(parsed), file.name).toBe(FOREIGN_FILE_CODES.growingAreas);
      expect(parsed.plans).toEqual([]);
    }
  });

  it.each(LANGUAGES)('the growing-area import rejects %s planting-plan templates and keeps its own files', async (lng) => {
    for (const format of [...SPREADSHEETS, 'json'] as const) {
      const parsed = await parseGrowingAreaImportFile(createPlantingPlanTemplateFile(i18n.getFixedT(lng, namespaces), format));
      expect(code(parsed), format).toBe(FOREIGN_FILE_CODES.plantingPlans);
      expect(parsed.areas).toEqual([]);
    }
    for (const format of SPREADSHEETS) {
      for (const file of [growingTemplate(lng, format), growingExport(lng, format)]) {
        expect((await parseGrowingAreaImportFile(file)).parseErrors, file.name).toEqual([]);
      }
    }
  });

  it.each([
    'Type,Location,Field,Bed\nBed,Farm,A,1\n',
    'Location,Field,Bed,Length (m)\nFarm,A,1,10\n',
    'Location,Field,Bed\nFarm,A,1\n',
  ])('keeps a growing-area file with only some columns: %s', async (csv) => {
    expect((await parseGrowingAreaImportContent(csv, 'csv')).parseErrors).toEqual([]);
  });

  it.each([
    'Bed,Crop\n1,Carrot\n',
    'Location,Field,Bed\nFarm,A,1\n',
    'Bed,Crop,Width (m)\n1,Carrot,1\n',
    'Season,Bed,Type,Length (m)\n2026,1,x,10\n',
    'Location,Field,Bed,Crop,Type\nFarm,A,1,Carrot,x\n',
    'Standort,Parzelle,Beet,Kultur,Typ\nHof,A,1,Karotte,x\n',
  ])('keeps a planting-plan file with only some columns: %s', async (csv) => {
    const parsed = await parsePlantingPlanImportFile(fileOf(csv, 'plans.csv', 'text/csv'));
    expect(parsed.parseErrors).toEqual([]);
    expect(parsed.plans).toHaveLength(1);
  });

  it('names no format identifier for any other JSON file, the account data export included', async () => {
    for (const json of ['{"schema_version":1,"account":{}}', '{"format":"openfarmplanner.crops"}']) {
      const file = fileOf(json, 'data.json', 'application/json');
      expect((await parsePlantingPlanImportFile(file)).parseErrors).toEqual([{ code: 'unsupported_json_format' }]);
      expect((await parseGrowingAreaImportFile(file)).parseErrors).toEqual([{ code: 'unsupported_json_format' }]);
    }
  });

  it.each(LANGUAGES)('every import rejects a %s whole-project export', async (lng) => {
    for (const format of SPREADSHEETS) {
      const file = projectFile(lng, format);
      expect(code(await parsePlantingPlanImportFile(file)), format).toBe(FOREIGN_FILE_CODES.projectExport);
      expect(code(await parseGrowingAreaImportFile(file)), format).toBe(FOREIGN_FILE_CODES.projectExport);
      const crops = await parseSpreadsheetFile(file);
      expect(crops.entries, format).toEqual([]);
      expect(crops.projectExport, format).toBe(true);
    }
  });
});
