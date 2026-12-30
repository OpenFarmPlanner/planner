import { describe, expect, it, vi } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import i18n from '../i18n';
import { SUPPORTED_LANGUAGES } from '../i18n/languages';
import { loadLanguages } from '../i18n/config';
import { writeCsvArchive, writeTabularFile } from '../export/tabularFile';
import type { TabularSheet } from '../export/tabularSheet';
import { parseSpreadsheetTables } from '../crops/spreadsheetFile';
import { downloadProjectSpreadsheet, projectSheets, type ProjectDataset } from '../projects/projectTabularExport';
import { projectValueLabels } from '../projects/projectExportValues';
import http from '../api/httpClient';
import schema from '../../../tests/fixtures/project_export_schema.json';

const LANGUAGES = SUPPORTED_LANGUAGES.map(({ code }) => code);
type SchemaColumn = ProjectDataset['domains'][string]['columns'][number] & { choices?: string[] };
const SCHEMA = schema as Record<string, SchemaColumn[]>;

const rowsOf = (sheet: TabularSheet) => [...sheet.rows] as unknown[][];

/** The whole schema with no rows, as an empty project exports it. */
const emptyProject = (): ProjectDataset => ({
  version: 1, project_id: '1', timestamp: '2026-03-29T04:05:06Z',
  domains: Object.fromEntries(Object.entries(SCHEMA).map(([key, columns]) => [
    key, { columns: columns.map(({ key: field, type, target }) => ({ key: field, type, target })), rows: [] },
  ])),
});

/** A small project: a plan joined to its crop and bed, a task and a harvest date. */
const plannedProject: ProjectDataset = {
  version: 1, project_id: '5', timestamp: '2026-05-20T08:00:00Z',
  domains: {
    project: { columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null }], rows: [['5', 'Hof']] },
    bed: { columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null }], rows: [['21', 'Beet 1']] },
    crop: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null },
        { key: 'seed_type', type: 'string', target: null }, { key: 'cultivation_types', type: 'json', target: null },
        { key: 'germination_light_requirement', type: 'string', target: null }],
      rows: [['7', 'Salat', 'f1_hybrid', ['direct_sowing'], ''], ['8', 'Kohl', 'legacy_code', [], null]],
    },
    planting_plan: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'crop_id', type: 'id', target: 'crop' },
        { key: 'bed_id', type: 'id', target: 'bed' }, { key: 'cultivation_type', type: 'string', target: null },
        { key: 'planting_date', type: 'date', target: null }, { key: 'harvest_date', type: 'date', target: null },
        { key: 'quantity', type: 'number', target: null }],
      rows: [['31', '7', '21', 'purchased_transplant', '2023-05-20', '2023-07-01', 40]],
    },
    task: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'title', type: 'string', target: null },
        { key: 'status', type: 'string', target: null }, { key: 'planting_plan_id', type: 'id', target: 'planting_plan' },
        { key: 'due_date', type: 'date', target: null }],
      rows: [['41', 'pending', 'cancelled', '31', '2023-05-27']],
    },
  },
};

const fixture: ProjectDataset = {
  version: 1, project_id: '13', timestamp: '2026-03-29T04:05:06Z',
  domains: {
    project: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null }],
      rows: [['13', 'Ferme']],
    },
    crop: {
      columns: [{ key: 'id', type: 'id', target: null }, { key: 'name', type: 'string', target: null },
        { key: 'tags', type: 'json', target: null }, { key: 'project_id', type: 'id', target: 'project' }],
      rows: [['007', '=été 豆', ['frais', '豆'], '13']],
    },
    seed_package: {
      columns: [{ key: 'crop_id', type: 'id', target: 'crop' }, { key: 'size_value', type: 'number', target: null }],
      rows: [['007', '2.5']],
    },
  },
};

describe('whole-project spreadsheets', () => {
  it.each(LANGUAGES)('localizes sheets in %s and retains neutral keys, relationships and nested data', async language => {
    await loadLanguages([language]);
    const t = i18n.getFixedT(language);
    const files = unzipSync(writeCsvArchive(projectSheets(fixture, 'csv', t)));
    const csv = (key: string) => strFromU8(files[t(key) + '.csv']);
    expect(Object.keys(files)).toHaveLength(4);
    expect(csv('projectInvitations:tabular.manifest')).toContain('2026-03-29T04:05:06Z');
    expect(csv('crops:history.objectTypes.seedPackage')).toContain("007,'=été 豆,2.5");
    expect(csv('crops:history.objectTypes.crop').split('\r\n')[0]).not.toContain('[');
    expect(csv('crops:history.objectTypes.crop')).toContain('""豆""');
    expect(csv('projectInvitations:tabular.manifest')).toContain(',crop,4,');
  });

  it.each(LANGUAGES)('gives every column a distinct, translated heading without field keys in %s', async language => {
    await loadLanguages([language]);
    const t = i18n.getFixedT(language);
    const [manifest, ...sheets] = projectSheets(emptyProject(), 'ods', t);
    expect(sheets).toHaveLength(Object.keys(SCHEMA).length);
    const sheetNames = new Set<string>();
    const headingsBySheet: string[][] = [];
    for (const sheet of sheets) {
      const [headings] = rowsOf(sheet) as string[][];
      headingsBySheet.push(headings);
      for (const heading of headings) expect(heading).not.toMatch(/[[\]]|^[a-zA-Z]+:[\w.]+$|^[\w]+(\.[\w]+)+$/);
      expect(headings.filter(heading => /\(\d+\)$/.test(heading)), sheet.name).toEqual([]);
      expect(new Set(headings.map(heading => heading.toLowerCase())).size, sheet.name).toBe(headings.length);
      sheetNames.add(sheet.name.toLowerCase());
    }
    expect(sheetNames.size).toBe(sheets.length);
    const mapping = rowsOf(manifest);
    const columns = mapping.slice(mapping.findIndex(row => row[0] === t('projectInvitations:tabular.sheet')) + 1);
    for (const [index, [key, fields]] of Object.entries(SCHEMA).entries()) {
      const references = fields.filter(field => field.target).length;
      const rows = columns.filter(row => row[1] === key);
      expect(rows.map(row => row[0])).toEqual(rows.map(() => sheets[index].name));
      expect(rows.map(row => row[2])).toEqual(rows.map((_row, i) => i + 1));
      expect(rows).toHaveLength(fields.length + references);
      expect(rows.map(row => row[3])).toEqual(headingsBySheet[index]);
    }
  });

  it.each(LANGUAGES)('translates every stored choice with distinct UI labels in %s', async language => {
    await loadLanguages([language]);
    const t = i18n.getFixedT(language);
    for (const [domain, columns] of Object.entries(SCHEMA)) {
      for (const { key, choices } of columns) {
        if (!choices) continue;
        const labels = projectValueLabels(domain, key, t);
        expect(labels, `${domain}.${key}`).toBeDefined();
        for (const choice of choices) {
          expect(labels![choice], `${domain}.${key}.${choice}`).toMatch(/\S/);
          // Neither a missing i18n key path nor an untranslated snake_case code.
          expect(labels![choice]).not.toMatch(/^[\w]+(\.[\w]+)+$|^[a-z]+(_[a-z]+)+$/);
        }
        expect(new Set(Object.values(labels!)).size).toBe(Object.keys(labels!).length);
      }
    }
  });

  it('names harvest units with their metric symbols', async () => {
    await loadLanguages(['en']);
    expect(projectValueLabels('harvest_record', 'unit', i18n.getFixedT('en'))).toMatchObject({
      kg: 'Kilograms (kg)', g: 'Grams (g)',
    });
  });

  it('translates statuses, keeps codes in the manifest and joins sheets by text IDs', async () => {
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de');
    const files = unzipSync(writeCsvArchive(projectSheets(plannedProject, 'csv', t)));
    const csv = (key: string) => strFromU8(files[t(key) + '.csv']).split('\r\n');
    const [taskHeader, task] = csv('crops:history.objectTypes.task');
    expect(taskHeader).toBe('ID,Titel,Status,Anbauplan · ID,Anbauplan · Name,Fälligkeit');
    expect(task).toBe('41,pending,Abgebrochen,31,Salat · Beet 1 · 2023-05-20,2023-05-27');
    const [planHeader, plan] = csv('crops:history.objectTypes.plantingPlan');
    expect(planHeader).toBe('ID,Kultur · ID,Kultur · Name,Beet · ID,Beet · Name,Anbauart,Pflanztermin,Erntedatum,Menge');
    expect(plan).toBe('31,7,Salat,21,Beet 1,Pflanzung mit gekauften Pflanzen,2023-05-20,2023-07-01,40');
    const crops = csv('crops:history.objectTypes.crop');
    expect(crops[1]).toBe('7,Salat,F1-Hybrid,"[""direct_sowing""]",');
    expect(crops[2]).toBe('8,Kohl,legacy_code,[],');
    const manifest = csv('projectInvitations:tabular.manifest');
    expect(manifest).toContain('Aufgabe,task,4,Anbauplan · ID,planting_plan_id');
    expect(manifest).toContain('Aufgabe,task,5,Anbauplan · Name,planting_plan_name');
    expect(manifest).toContain('task,status,cancelled,Abgebrochen');
    expect(manifest).toContain('planting_plan,cultivation_type,purchased_transplant,Pflanzung mit gekauften Pflanzen');
  });

  it.each(['ods', 'xlsx'] as const)('writes typed date-only %s cells with the language\'s date display', async format => {
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de');
    const sheets = projectSheets(plannedProject, format, t);
    const bytes = writeTabularFile(sheets, format, { locale: 'de-DE' }) as Uint8Array<ArrayBuffer>;
    const files = unzipSync(bytes);
    if (format === 'ods') {
      const content = strFromU8(files['content.xml']);
      expect(content).toContain('<number:date-style style:name="N1" number:language="de" number:country="DE"><number:day number:style="long"/><number:text>.</number:text><number:month number:style="long"/><number:text>.</number:text><number:year number:style="long"/></number:date-style>');
      expect(content).toContain('table:style-name="ced" office:value-type="date" office:date-value="2023-05-20"><text:p>20.05.2023</text:p>');
      expect(content).not.toContain('date-value="2023-05-20T');
    } else {
      expect(strFromU8(files['xl/styles.xml'])).toContain('formatCode="dd\\.mm\\.yyyy"');
      expect(strFromU8(files['xl/worksheets/sheet5.xml'])).toContain('s="1" t="d"><v>2023-05-20</v>');
    }
    const tables = parseSpreadsheetTables(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), format);
    const plan = tables.find(table => table.name === t('crops:history.objectTypes.plantingPlan'))!;
    expect(plan.rows[1].slice(0, 3)).toEqual(['31', '7', 'Salat']);
    expect(plan.rows[1].slice(6, 9)).toEqual(['2023-05-20', '2023-07-01', 40]);
  });

  it('refuses to download a different project or a snapshot received after a switch', async () => {
    const get = vi.spyOn(http, 'get').mockResolvedValue({ data: fixture });
    try {
      localStorage.setItem('activeProjectId', '12');
      await expect(downloadProjectSpreadsheet(12, 'ods', i18n.t)).rejects.toThrow('Unexpected project');
      await expect(downloadProjectSpreadsheet(13, 'ods', i18n.t)).rejects.toThrow('active project changed');
      expect(get).toHaveBeenLastCalledWith('/project-tabular-export/', { expectedProjectId: 13 });
    } finally {
      get.mockRestore();
      localStorage.removeItem('activeProjectId');
    }
  });
});
