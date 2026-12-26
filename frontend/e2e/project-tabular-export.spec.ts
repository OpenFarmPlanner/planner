import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { apiRequest, loginWithDeterministicProject } from './utils';
import crops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import hierarchy from '../src/i18n/locales/de/hierarchy.json' with { type: 'json' };
import plantingPlans from '../src/i18n/locales/de/plantingPlans.json' with { type: 'json' };
import navigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };

test('downloads project workbooks and a multi-file CSV archive from project settings', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, 'project-tabular-export', { loginAsAdmin: true });
  const projectId = await page.evaluate(() => localStorage.getItem('activeProjectId'));
  await apiRequest(page, 'PATCH', '/projects/' + projectId + '/', { name: 'Sönnenacker / Nord' });
  await apiRequest(page, 'POST', '/crops/', { name: 'Échalote 豆', growth_duration_days: 45, notes: '=example' });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2023-01-01', end_date: '2023-12-31' });
  await apiRequest(page, 'POST', '/tasks/', { title: 'Vlies abnehmen', season: season.id, due_date: '2023-05-20', status: 'cancelled' });
  await page.goto('/app/project-settings#project-export');
  const section = page.locator('#project-export');
  await section.scrollIntoViewIfNeeded();
  await testInfo.attach('project-export-settings', { body: await section.screenshot(), contentType: 'image/png' });
  const formats = section.getByRole('radio');
  await expect(formats).toHaveCount(3);
  await expect(formats.nth(0)).toBeChecked();
  for (const [index, ext] of ['ods', 'xlsx', 'zip'].entries()) {
    await formats.nth(index).check();
    const pending = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Exportieren', exact: true }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(new RegExp(`^Sonnenacker_Nord_Projektdaten_\\d{4}-\\d{2}-\\d{2}\\.${ext}$`));
    const path = testInfo.outputPath('project.' + ext);
    await download.saveAs(path);
    const files = unzipSync(await readFile(path));
    if (ext === 'ods') {
      const content = strFromU8(files['content.xml']);
      expect(content).toContain('Échalote 豆');
      // Season dates are date cells shown date-only in German (no 00:00:00).
      expect(content).toContain('table:style-name="ced" office:value-type="date" office:date-value="2023-05-20"><text:p>20.05.2023</text:p>');
      expect(content).toContain('<text:p>Abgebrochen</text:p>');
    }
    if (ext === 'xlsx') expect(strFromU8(files['xl/workbook.xml'])).toContain('Exportübersicht');
    if (ext === 'zip') {
      expect(Object.keys(files)).toHaveLength(27);
      expect(strFromU8(files['Kultur.csv'])).toContain("'=example");
      const [header, crop] = strFromU8(files['Kultur.csv']).split('\r\n');
      expect(header).not.toContain('[');
      expect(header).toContain('Projekt · ID,Projekt · Name');
      expect(crop).toContain('Échalote 豆');
      const manifest = strFromU8(files['Exportübersicht.csv']);
      expect(manifest).toMatch(/\r\nKultur,crop,\d+,Projekt · ID,project_id\r\n/);
      expect(manifest).toContain('\r\ntask,status,cancelled,Abgebrochen\r\n');
      const [taskHeader, ...tasks] = strFromU8(files['Aufgabe.csv']).split('\r\n');
      expect(taskHeader).toContain('Status');
      expect(tasks.find(row => row.includes('Vlies abnehmen'))).toContain(',2023-05-20,Abgebrochen,');
    }
  }
  await page.reload();
  await expect(formats.nth(2)).toBeChecked();
  await section.getByRole('button', { name: /Versionsverlauf/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('suggests a project filename in each interface language', async ({ page, request }) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, 'project-export-languages', { loginAsAdmin: true });
  await page.goto('/app/project-settings#project-export');
  for (const [language, subject, button] of [
    ['de', 'Projektdaten', 'Exportieren'],
    ['en', 'project_data', 'Export'],
    ['es', 'datos_proyecto', 'Exportar'],
    ['fr', 'donnees_projet', 'Exporter'],
    ['it', 'dati_progetto', 'Esporta'],
    ['nl', 'projectgegevens', 'Exporteren'],
    ['pt', 'dados_projeto', 'Exportar'],
  ] as const) {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const section = page.locator('#project-export');
    await section.getByRole('radio').first().check();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      section.getByRole('button', { name: button, exact: true }).click(),
    ]);
    const prefix = 'E2E_Project_project-export-languages_' + subject;
    expect(download.suggestedFilename()).toMatch(new RegExp('^' + prefix + '_\\d{4}-\\d{2}-\\d{2}\\.ods$'));
  }
});

test('no import reads a whole-project export', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, 'project-export-reimport', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Nordhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { location: location.id, name: 'Parzelle A' });
  await apiRequest(page, 'POST', '/beds/', { field: field.id, name: 'Beet 1' });
  await apiRequest(page, 'POST', '/crops/', { name: 'Karotte', cultivation_types: ['direct_sowing'] });

  await page.goto('/app/project-settings#project-export');
  const section = page.locator('#project-export');
  const files: string[] = [];
  for (const [index, ext] of ['ods', 'xlsx'].entries()) {
    await section.getByRole('radio').nth(index).check();
    const pending = page.waitForEvent('download');
    await section.getByRole('button', { name: 'Exportieren', exact: true }).click();
    const path = testInfo.outputPath('project.' + ext);
    await (await pending).saveAs(path);
    files.push(path);
  }

  for (const [route, action] of [
    ['/app/planting-plans', plantingPlans.import.action],
    ['/app/fields-beds', hierarchy.import.action],
  ]) {
    await page.goto(route);
    await page.getByRole('button', { name: action, exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: action });
    for (const file of files) {
      await dialog.locator('input[type="file"]').setInputFiles(file);
      const alert = dialog.getByRole('alert').filter({ hasText: crops.import.projectExport.title });
      await expect(alert).toContainText(crops.import.projectExport.hint);
      await expect(dialog.getByTestId('import-preview-file-name')).toHaveCount(0);
    }
  }

  await page.goto('/app/crops');
  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: crops.import.menuLabel, exact: true }).click();
  await page.getByRole('dialog').locator('input[type="file"]').setInputFiles(files[0]);
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
    `${crops.import.projectExport.title} ${crops.import.projectExport.hint}`,
  );
});
