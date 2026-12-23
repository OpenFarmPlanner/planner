import { describe, expect, it } from 'vitest';
import i18n, { loadLanguages } from '../i18n/config';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import type { PlantingPlanImportRowInput } from '../api/types';
import { writeTabularFile } from '../export/tabularFile';
import {
  buildPlantingPlanExportJson,
  buildPlantingPlanExportSheet,
  createPlantingPlanTemplateFile,
  parsePlantingPlanImportFile,
  PLANTING_PLAN_EXPORT_COLUMNS,
  PLANTING_PLAN_EXPORT_FORMATS,
} from '../planting-plans/plantingPlanExchange';
import { getBatchSummary, getImportUndoTextKeys } from '../pages/cropsHistoryUtils';

async function getTranslator(lng: string) {
  await loadLanguages([lng]);
  return i18n.getFixedT(lng, ['plantingPlans', 'crops', 'common']);
}

function makeFileWithArrayBuffer(content: string | Uint8Array, filename: string, mime: string): File {
  const part: BlobPart = typeof content === 'string' ? content : new Uint8Array(content);
  const file = new File([part], filename, { type: mime });
  if (!file.arrayBuffer) {
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => bytes.slice().buffer,
    });
  }
  return file;
}

const SAMPLE_RECORDS: PlantingPlanImportRowInput[] = [
  {
    season: '2026',
    location: 'North Farm',
    parcel: 'Parcel A',
    bed: 'Bed 1',
    bed_id: 11,
    crop: 'Carrot',
    variety: 'Napoli',
    crop_id: 21,
    cultivation_type: 'direct_sowing',
    // The growing method round-trips by name (#2912).
    growing_method: 'Early bunching',
    planning_type: 'single_cycle',
    planned_planting_date: '2026-04-10',
    planned_harvest_start: '2026-06-20',
    planned_harvest_end: '2026-07-15',
    area_usage_sqm: 15,
    bed_share: '50%',
    actual_planting_date: null,
    actual_harvest_start: null,
    actual_harvest_end: null,
    notes: 'First succession\nWith mulch',
  },
  {
    season: '2025',
    location: 'North Farm',
    parcel: 'Parcel B',
    bed: 'Bed 1',
    bed_id: 12,
    crop: 'Lettuce',
    variety: 'Butterhead',
    crop_id: 22,
    cultivation_type: 'purchased_transplant',
    planning_type: 'perennial',
    planned_planting_date: null,
    planned_harvest_start: null,
    planned_harvest_end: null,
    area_usage_sqm: 30,
    bed_share: '100%',
    actual_planting_date: '2025-05-01',
    actual_harvest_start: '2025-06-10',
    actual_harvest_end: '2025-06-25',
    notes: 'Historical bed log',
  },
];

describe('plantingPlanExchange', () => {
  it('lists ODS first in export/template formats', () => {
    expect(PLANTING_PLAN_EXPORT_FORMATS[0]).toBe('ods');
    expect(PLANTING_PLAN_EXPORT_FORMATS).toEqual(['ods', 'xlsx', 'csv', 'json']);
  });

  it('generates and re-parses templates in all 7 supported languages across all 4 formats', async () => {
    for (const { code: lng } of SUPPORTED_LANGUAGES) {
      const t = await getTranslator(lng);
      for (const format of PLANTING_PLAN_EXPORT_FORMATS) {
        const file = createPlantingPlanTemplateFile(t, format);
        expect(file.name.endsWith(`.${format}`), `${lng}/${format}`).toBe(true);
        const parsed = await parsePlantingPlanImportFile(file);
        expect(parsed.parseErrors, `${lng}/${format}`).toEqual([]);
        expect(parsed.plans.length, `${lng}/${format}`).toBe(3);
        const seasons = new Set(parsed.plans.map((row) => row.season));
        expect(seasons.size, `${lng}/${format}`).toBe(2);
        const cultivationTypes = new Set(parsed.plans.map((row) => row.cultivation_type));
        expect(cultivationTypes.has('direct_sowing'), `${lng}/${format}`).toBe(true);
        expect(cultivationTypes.has('pre_cultivation'), `${lng}/${format}`).toBe(true);
        expect(cultivationTypes.has('purchased_transplant'), `${lng}/${format}`).toBe(true);
      }
    }
  });

  it('roundtrips real planting-plan exports cleanly in ODS, XLSX, CSV, and JSON', async () => {
    const t = await getTranslator('de');
    for (const format of PLANTING_PLAN_EXPORT_FORMATS) {
      let file: File;
      if (format === 'json') {
        const json = JSON.stringify(buildPlantingPlanExportJson(SAMPLE_RECORDS, 7), null, 2);
        file = makeFileWithArrayBuffer(json, 'plans.json', 'application/json');
      } else {
        const sheet = buildPlantingPlanExportSheet(
          t,
          'Anbauplanung',
          SAMPLE_RECORDS,
          PLANTING_PLAN_EXPORT_COLUMNS,
        );
        const bytes = writeTabularFile([sheet], format);
        file = makeFileWithArrayBuffer(bytes, `plans.${format}`, 'application/octet-stream');
      }
      const parsed = await parsePlantingPlanImportFile(file);
      expect(parsed.parseErrors, format).toEqual([]);
      expect(parsed.plans.length, format).toBe(2);

      const first = parsed.plans[0];
      expect(first.season, format).toBe('2026');
      expect(first.location, format).toBe('North Farm');
      expect(first.parcel, format).toBe('Parcel A');
      expect(first.bed, format).toBe('Bed 1');
      expect(first.bed_id, format).toBe(11);
      expect(first.crop, format).toBe('Carrot');
      expect(first.variety, format).toBe('Napoli');
      expect(first.crop_id, format).toBe(21);
      expect(first.cultivation_type, format).toBe('direct_sowing');
      expect(first.growing_method, format).toBe('Early bunching');
      expect(first.planning_type, format).toBe('single_cycle');
      expect(first.planned_planting_date, format).toBe('2026-04-10');
      expect(first.planned_harvest_start, format).toBe('2026-06-20');
      expect(first.planned_harvest_end, format).toBe('2026-07-15');
      expect(first.area_usage_sqm, format).toBe(15);
      expect(first.notes, format).toBe('First succession\nWith mulch');

      const second = parsed.plans[1];
      expect(second.season, format).toBe('2025');
      expect(second.parcel, format).toBe('Parcel B');
      expect(second.cultivation_type, format).toBe('purchased_transplant');
      expect(second.growing_method ?? null, format).toBeNull();
      expect(second.planning_type, format).toBe('perennial');
      expect(second.planned_planting_date ?? null, format).toBeNull();
      expect(second.actual_planting_date, format).toBe('2025-05-01');
      expect(second.actual_harvest_start, format).toBe('2025-06-10');
      expect(second.actual_harvest_end, format).toBe('2025-06-25');

      if (format === 'json') {
        expect(parsed.sourceProjectId).toBe(7);
      }
    }
  });

  it('recognizes German headers, DD.MM.YYYY dates, percentage bed shares, and rejects formulas', async () => {
    const csv = [
      'Saison,Standort,Parzelle,Beet,Kultur,Sorte,Anbauart,Geplantes Pflanz-/Saatdatum,Fläche oder Beetanteil,Notizen',
      '2025,Hof Nord,Parzelle A,Beet 1,Karotte,Napoli,Direktsaat,10.04.2025,50%,Frühsatz',
      '2025,Hof Nord,Parzelle A,Beet 2,Salat,,Zukauf,2025-05-01,100%,=SUM(A1:A2)',
    ].join('\n');
    const file = makeFileWithArrayBuffer(csv, 'import.csv', 'text/csv');
    const parsed = await parsePlantingPlanImportFile(file);
    expect(parsed.plans).toHaveLength(1);
    expect(parsed.plans[0].planned_planting_date).toBe('2025-04-10');
    expect(parsed.plans[0].bed_share).toBe('50%');
    expect(parsed.plans[0].cultivation_type).toBe('direct_sowing');
    expect(parsed.parseErrors).toHaveLength(1);
    expect(parsed.parseErrors[0].code).toBe('formula_not_allowed');
    expect(parsed.parseErrors[0].row).toBe(3);
  });

  it('writes planning types as labels and reads them back as codes in every language', async () => {
    for (const { code: lng } of SUPPORTED_LANGUAGES) {
      const t = await getTranslator(lng);
      const sheet = buildPlantingPlanExportSheet(t, 'Plans', SAMPLE_RECORDS, PLANTING_PLAN_EXPORT_COLUMNS);
      const column = PLANTING_PLAN_EXPORT_COLUMNS.indexOf('planning_type');
      expect(sheet.rows[0][column], lng).toBe(t('plantingPlans:columns.planningType'));
      expect(sheet.rows[2][column], lng).toBe(t('plantingPlans:planningTypes.perennial'));
      const bytes = writeTabularFile([sheet], 'csv');
      const parsed = await parsePlantingPlanImportFile(makeFileWithArrayBuffer(bytes, 'plans.csv', 'text/csv'));
      expect(parsed.plans.map(plan => plan.planning_type), lng).toEqual(['single_cycle', 'perennial']);
    }
  });

  it('passes an unknown planning type on unchanged for the import check to report', async () => {
    const csv = ['Kultur,Planungsart', 'Schnittlauch,Dauerkultur', 'Lauch,Wintersatz'].join('\n');
    const parsed = await parsePlantingPlanImportFile(makeFileWithArrayBuffer(csv, 'import.csv', 'text/csv'));
    expect(parsed.plans.map(plan => plan.planning_type)).toEqual(['perennial', 'Wintersatz']);
  });

  it('formats planting-plan import history summaries and undone entries', async () => {
    const tCrops = (await getTranslator('en')) as unknown as Parameters<typeof getBatchSummary>[1];
    const summaryWithSeasons = getBatchSummary({
      history_id: 10,
      history_date: '2026-12-10T10:00:00Z',
      history_type: 'batch',
      summary: 'crop_import #10',
      is_batch: true,
      batch_id: 10,
      batch_operation_type: 'crop_import',
      batch_context: {
        source: 'planting_plan_import',
        created_count: 12,
        updated_count: 0,
        season_count: 2,
      },
    }, tCrops);
    expect(summaryWithSeasons).toContain('12');
    expect(summaryWithSeasons).toContain('2');

    const undone = getBatchSummary({
      history_id: 11,
      history_date: '2026-12-10T10:05:00Z',
      history_type: 'batch',
      summary: 'batch_reverted #11',
      is_batch: true,
      batch_id: 11,
      batch_operation_type: 'batch_reverted',
      batch_context: {
        reverted_operation_type: 'crop_import',
        source: 'planting_plan_import',
      },
    }, tCrops);
    expect(undone.toLowerCase()).toContain('undone');
  });

  it('describes a plan changed through a connection as one change, not an import', async () => {
    const tCrops = (await getTranslator('en')) as unknown as Parameters<typeof getBatchSummary>[1];
    const changed = {
      history_id: 12,
      history_date: '2026-12-16T10:00:00Z',
      history_type: 'batch',
      summary: 'crop_import #12',
      is_batch: true,
      batch_id: 12,
      batch_operation_type: 'crop_import',
      batch_context: { source: 'planting_plan_update', created_count: 0, updated_count: 1 },
      children: [{
        history_id: 13, history_date: '2026-12-16T10:00:00Z', history_type: 'project_snapshot',
        summary: '', object_type: 'planting_plan', object_id: 5, action: 'updated',
      }],
    };

    expect(getBatchSummary(changed, tCrops)).toBe('Planting plan changed');
    expect(getBatchSummary({
      ...changed,
      batch_operation_type: 'batch_reverted',
      batch_context: { reverted_operation_type: 'crop_import', source: 'planting_plan_update' },
    }, tCrops)).toBe('Planting plan change undone');
    expect(getImportUndoTextKeys(changed).action).toBe('history.import.undoChange');
    expect(getImportUndoTextKeys({ ...changed, batch_context: { source: 'planting_plan_import' } }).action)
      .toBe('history.import.undo');
  });
});
