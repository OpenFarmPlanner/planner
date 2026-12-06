import { afterEach, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import { loadLanguages } from '../i18n/config';
import { buildAllCropsFilename, buildSingleCropFilename } from '../crops/exportUtils';
import { buildSpreadsheetFilename } from '../crops/spreadsheetExport';
import { buildDownloadFilename, buildProjectDownloadFilename } from '../utils/downloadFilename';
import type { Crop } from '../api/types';

const DATE = new Date('2026-06-29T12:00:00Z');
const today = new Date().toISOString().slice(0, 10);
const project = 'Sonnenacker';
const crop = { name: 'Tomate', variety: '', supplier: { id: 1, name: 'Bingenheimer' } } as Crop;

const EXPECTED = {
  de: ['kulturen_vorlage.ods', 'Sonnenacker_Kulturen_2026-06-29.json', 'Sonnenacker_Kultur_tomate_unbekannt_2026-06-29.json', 'openfarmplanner-datenexport.json'],
  en: ['crops_template.ods', 'Sonnenacker_Crops_2026-06-29.json', 'Sonnenacker_Crop_tomate_unknown_2026-06-29.json', 'openfarmplanner-data-export.json'],
  fr: ['modele_cultures.ods', 'Sonnenacker_Cultures_2026-06-29.json', 'Sonnenacker_Culture_tomate_inconnu_2026-06-29.json', 'openfarmplanner-export-donnees.json'],
  es: ['plantilla_cultivos.ods', 'Sonnenacker_Cultivos_2026-06-29.json', 'Sonnenacker_Cultivo_tomate_desconocido_2026-06-29.json', 'openfarmplanner-exportacion-datos.json'],
  it: ['modello_colture.ods', 'Sonnenacker_Colture_2026-06-29.json', 'Sonnenacker_Coltura_tomate_sconosciuto_2026-06-29.json', 'openfarmplanner-esportazione-dati.json'],
  pt: ['modelo_culturas.ods', 'Sonnenacker_Culturas_2026-06-29.json', 'Sonnenacker_Cultura_tomate_desconhecido_2026-06-29.json', 'openfarmplanner-exportacao-dados.json'],
  nl: ['gewassen_sjabloon.ods', 'Sonnenacker_Gewassen_2026-06-29.json', 'Sonnenacker_Gewas_tomate_onbekend_2026-06-29.json', 'openfarmplanner-gegevensexport.json'],
} as const;

describe('generated download filenames', () => {
  const original = i18n.language;
  afterEach(async () => { await i18n.changeLanguage(original); });

  it.each(Object.entries(EXPECTED))('are localized in %s', async (language, [template, all, single, account]) => {
    await loadLanguages([language]);
    const t = i18n.getFixedT(language) as unknown as (key: string) => string;
    expect(buildDownloadFilename(t, 'cropTemplate', 'ods')).toBe(template);
    expect(buildAllCropsFilename(t, project, DATE)).toBe(all);
    expect(buildSingleCropFilename(crop, t, project, DATE)).toBe(single);
    expect(buildDownloadFilename(t, 'accountDataExport', 'json')).toBe(account);
    expect(buildSpreadsheetFilename('xlsx', 'all', t, project)).toMatch(new RegExp(`_${today}\\.xlsx$`));
  });

  it('follows a language switch on the next download', async () => {
    await loadLanguages(['en']);
    await i18n.changeLanguage('de');
    expect(buildSpreadsheetFilename('csv', 'all', i18n.t.bind(i18n), project)).toBe(`Sonnenacker_Kulturen_${today}.zip`);
    await i18n.changeLanguage('en');
    expect(buildSpreadsheetFilename('csv', 'all', i18n.t.bind(i18n), project)).toBe(`Sonnenacker_Crops_${today}.zip`);
  });

  it('names every download in plain ASCII so browsers keep the suggested name', async () => {
    await loadLanguages(['fr', 'es', 'pt']);
    for (const language of ['fr', 'es', 'pt']) {
      const t = i18n.getFixedT(language) as unknown as (key: string) => string;
      for (const key of ['cropTemplate', 'cropExport', 'crop', 'unknown', 'accountDataExport'] as const) {
        expect(buildDownloadFilename(t, key, 'ods')).toMatch(/^[\x21-\x7e]+$/);
      }
    }
  });

  it('sanitizes caller parts and retains the extension within the component byte limit', () => {
    const t = () => 'CON';
    expect(buildDownloadFilename(t, 'crop', 'ods')).toBe('_CON.ods');
    const filename = buildDownloadFilename(t, 'crop', 'xlsx', ['/Résumé:' + '苗'.repeat(160)]);
    expect(filename).toMatch(/^CON__Résumé_苗+\.xlsx$/);
    expect(new TextEncoder().encode(filename).byteLength).toBeLessThanOrEqual(255);
    expect(() => buildDownloadFilename(t, 'crop', '../ods')).toThrow();
  });

  it('keeps user-provided parts as slugs and never drops the extension', () => {
    const t = i18n.getFixedT('de') as unknown as (key: string) => string;
    const named = { ...crop, supplier: { id: 1, name: 'Müller & Söhne' }, selected_seed_demand_supplier: 1, variety: 'Grüner Zwerg' } as Crop;
    expect(buildSpreadsheetFilename('ods', 'single', t, project, named)).toBe(`Sonnenacker_Kultur_tomate_muller_sohne_gruner_zwerg_${today}.ods`);
  });

  it('keeps recognizable ASCII project names and falls back when no stem is usable', () => {
    const t = i18n.getFixedT('de');
    expect(buildProjectDownloadFilename(t, 'Anbaupläne', 'ods', { projectName: ' Äcker / Nord: West ', date: DATE }))
      .toBe('Acker_Nord_West_Anbauplane_2026-06-29.ods');
    expect(buildProjectDownloadFilename(t, 'Kulturen', 'csv', { projectName: '.. / 苗圃 \\ ?', date: DATE }))
      .toBe('Projekt_Kulturen_2026-06-29.csv');
  });

  it('preserves the subject, crop scope, date and extension after truncation', () => {
    const t = i18n.getFixedT('de');
    const filename = buildProjectDownloadFilename(t, 'Kultur', 'xlsx', {
      projectName: 'W'.repeat(350), parts: ['Tomate', 'Bingenheimer', 'Roma'], date: DATE,
    });
    expect(filename).toMatch(/^W+_Kultur_Tomate_Bingenheimer_Roma_2026-06-29\.xlsx$/);
    expect(new TextEncoder().encode(filename).length).toBeLessThanOrEqual(255);
    expect(() => buildProjectDownloadFilename(t, 'Kultur', '../csv', { projectName: project })).toThrow();
  });

});
