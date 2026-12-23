import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type { Crop } from '../src/api/types';
import type { ImportPreviewResult } from '../src/pages/cropsPageUtils';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import en from '../src/i18n/locales/en/crops.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import es from '../src/i18n/locales/es/crops.json' with { type: 'json' };
import deNavigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };
import enNavigation from '../src/i18n/locales/en/navigation.json' with { type: 'json' };
import frNavigation from '../src/i18n/locales/fr/navigation.json' with { type: 'json' };
import esNavigation from '../src/i18n/locales/es/navigation.json' with { type: 'json' };
import deCommon from '../src/i18n/locales/de/common.json' with { type: 'json' };
import enCommon from '../src/i18n/locales/en/common.json' with { type: 'json' };
import frCommon from '../src/i18n/locales/fr/common.json' with { type: 'json' };
import esCommon from '../src/i18n/locales/es/common.json' with { type: 'json' };
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

const languages = {
  de: { text: de, navigation: deNavigation, common: deCommon }, en: { text: en, navigation: enNavigation, common: enCommon },
  fr: { text: fr, navigation: frNavigation, common: frCommon }, es: { text: es, navigation: esNavigation, common: esCommon },
};

// The app strips accents from download names; Chromium drops non-ASCII ones (#1185).
const templateButtonName = (text: typeof de, format: 'ods' | 'xlsx'): string => (
  text.import.templateDownloads.buttonLabel.replace('{{format}}', text.import.templateDownloads.formats[format])
);
const asciiFilename = (value: string): string => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

for (const [language, { text, navigation, common }] of Object.entries(languages)) {
  for (const format of ['ods', 'xlsx'] as const) {
    test(`${language} ${format} template previews and imports every example without silently overwriting`, async ({ page, request }, testInfo) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, `import-template-${language}-${format}`, { loginAsAdmin: true });
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
      await page.evaluate(code => {
        localStorage.setItem('ui.language', code);
        localStorage.setItem('ui.language.pendingChoice', code);
      }, language);
      const existing = await apiRequest<Crop>(page, 'POST', '/crops/', {
        name: text.import.template.speciesName, growth_duration_days: 11, harvest_duration_days: 3, notes: 'Keep original notes',
      });
      await page.goto('/app/crops');
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await expect(page.getByRole('heading', { name: text.import.template.speciesName, exact: true }).first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
      await page.getByRole('menuitem', { name: text.import.menuLabel, exact: true }).click();
      const start = page.getByRole('dialog', { name: text.import.selectFileTitle, exact: true });
      await expect(start).toBeVisible();
      await expect(start.getByRole('combobox')).toHaveCount(0);
      await expect(start.getByRole('checkbox')).toHaveCount(0);
      const viewport = language === 'fr' || language === 'es' || language === 'de' && format === 'ods'
        ? { width: 375, height: 800 } : language === 'en' && format === 'ods'
          ? { width: 800, height: 375 } : { width: 1440, height: 900 };
      await page.setViewportSize(viewport);
      await page.screenshot({ path: testInfo.outputPath(`import-start-${language}-${format}.png`), animations: 'disabled' });
      const button = start.getByRole('button', { name: templateButtonName(text, format), exact: true });
      await button.scrollIntoViewIfNeeded();
      const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
      // The browser-suggested name follows the UI language (#1185).
      expect(download.suggestedFilename()).toBe(`${asciiFilename(common.downloadFilenames.cropTemplate)}.${format}`);
      const path = testInfo.outputPath(`template-${language}.${format}`);
      await download.saveAs(path);
      const hint = start.getByText(text.import.help.templateSamples, { exact: true });
      await hint.scrollIntoViewIfNeeded();
      await expect(hint).toBeVisible();
      expect(await start.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`template-help-${language}-${format}.png`), animations: 'disabled' });
      const [preview] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/crops/import/preview/')),
        start.locator('input[type=file]').setInputFiles(path),
      ]);
      expect(preview.ok()).toBe(true);
      const body = await preview.json() as { results: ImportPreviewResult[] };
      expect(body.results).toHaveLength(4);
      for (const result of body.results) {
        expect(result.error).toBeUndefined();
        expect(result.timing_window_issues ?? []).toEqual([]);
      }
      expect(body.results[0]).toMatchObject({ status: 'update_candidate', matched_crop_id: existing.id });
      expect((await apiRequest<Crop>(page, 'GET', `/crops/${existing.id}/`)).notes).toBe('Keep original notes');
      expect((await apiRequest<{ count: number }>(page, 'GET', '/crops/')).count).toBe(1);
      const skipped = await apiRequest<{ updated_count: number; errors: unknown[] }>(page, 'POST', '/crops/import/apply/', {
        items: Array.isArray(preview.request().postDataJSON()) ? preview.request().postDataJSON()
          : preview.request().postDataJSON().items,
        confirm_updates: false, companion_note_language: language,
      });
      expect(skipped.errors).toEqual([]);
      expect(skipped.updated_count).toBe(0);
      expect((await apiRequest<Crop>(page, 'GET', `/crops/${existing.id}/`)).notes).toBe('Keep original notes');
      const dialog = page.getByRole('dialog');
      const confirm = dialog.getByRole('checkbox', { name: text.import.confirmUpdates, exact: true });
      await expect(confirm).not.toBeChecked();
      await confirm.check();
      const [applied] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && response.url().includes('/crops/import/apply/')),
        dialog.getByRole('button', { name: text.import.start, exact: true }).click(),
      ]);
      expect(applied.ok()).toBe(true);
      expect((await applied.json()).errors).toEqual([]);
      await expect(dialog).toBeHidden();
      const saved = await apiRequest<Crop>(page, 'GET', `/crops/${existing.id}/`);
      const companions = await apiRequest<{ note: string; notes: Record<string, string> }[]>(
        page, 'GET', `/crop-companions/?language=${language}`,
      );
      const noted = companions.filter(item => Object.values(item.notes).some(Boolean));
      expect(noted.length).toBeGreaterThan(0);
      for (const item of noted) expect(Object.keys(item.notes)).toEqual([language]);
      expect(saved.growth_duration_days).toBe(75);
      expect(saved.notes).toContain(text.import.template.sampleNote);
      expect(saved.plant_health).toEqual({ entries: [{ name: text.plantHealth.templateEntry }] });
      const crops = await apiRequest<{ results: Crop[]; count: number }>(page, 'GET', '/crops/');
      const variety = crops.results.find(crop => crop.name === text.import.template.directSownName && crop.variety === text.import.template.varietyName);
      expect(variety).toBeDefined();
      const selected = variety?.supplier_data?.find(offer => offer.supplier?.name === text.import.template.supplierName);
      expect(variety?.selected_seed_demand_supplier).toBe(selected?.supplier?.id);
      expect(variety?.supplier_data).toEqual(expect.arrayContaining([
        expect.objectContaining({ supplier: expect.objectContaining({ name: text.import.template.supplierName }),
          packaging_sizes: [{ size_value: 100, size_unit: 'seeds', price: '4.5000' }] }),
        expect.objectContaining({ supplier: expect.objectContaining({ name: text.import.template.secondSupplierName }),
          packaging_sizes: [{ size_value: 5, size_unit: 'g', price: '6.0000' }] }),
      ]));
      expect(variety?.plant_health).toEqual({ entries: [{ name: text.plantHealth.templateEntry }] });
      // Only a catalog-linked variety creates an automatic general crop.
      expect(crops.count).toBe(variety?.crop_species ? 5 : 4);
      if (variety?.crop_species) {
        expect(crops.results.some(crop => crop.crop_species === variety.crop_species && !crop.variety)).toBe(true);
      }
      const potato = crops.results.find(crop => crop.specific_property_profile === 'solanum_tuberosum');
      expect(potato?.specific_properties).toEqual({ cooking_type: 'waxy', maturity_group: 'early' });
      expect(potato?.stratification_days_min).toBe(28);
      const rhubarb = crops.results.find(crop => crop.name === text.import.template.perennialName);
      expect(rhubarb).toMatchObject({
        life_cycle: 'perennial', standing_time_years: 6,
        annual_harvest_window: '04-15/06-24', first_harvest_delay_years: 1,
      });
      await page.goto(`/app/crops?cropId=${existing.id}`);
      const timing = page.getByTestId('crop-timing-windows-detail');
      await expect(timing).toBeVisible();
      // Detail and editor share the section title and the short activity names (#2133).
      await expect(timing.getByRole('heading', { name: text.timingWindows.sectionTitle, exact: true })).toBeVisible();
      const laneLabel = page.getByTestId('timing-window-lane-pre_cultivation').getByText(text.timingWindows.categoryHeadings.pre_cultivation, { exact: true });
      await laneLabel.scrollIntoViewIfNeeded();
      expect(await laneLabel.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
      const harvestLabel = page.getByTestId('timing-window-lane-computed-harvest').getByText(text.timingWindows.computedHarvest, { exact: true });
      expect(await harvestLabel.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
      await page.screenshot({ path: testInfo.outputPath(`template-timing-${language}-${format}.png`), animations: 'disabled' });
      if (format === 'ods') {
        await page.goto(`/app/crops?cropId=${existing.id}&action=edit`);
        const editor = page.getByRole('dialog');
        const group = editor.getByRole('group', { name: text.timingWindows.kinds.direct_sowing, exact: true });
        await group.scrollIntoViewIfNeeded();
        await expect(group).toBeVisible();
        await expect(editor.getByRole('heading', { name: text.timingWindows.sectionTitle, exact: true })).toBeVisible();
        for (const kind of ['pre_cultivation', 'direct_sowing', 'planting', 'harvest'] as const) {
          const kindGroup = editor.getByRole('group', { name: text.timingWindows.kinds[kind], exact: true });
          await expect(kindGroup.getByText(text.timingWindows.categoryHeadings[kind], { exact: true })).toBeVisible();
        }
        await page.screenshot({ path: testInfo.outputPath(`template-form-${language}.png`), animations: 'disabled' });
      }
    });
  }
}

async function openGermanTemplateChooser(page: Page) {
  await page.getByRole('button', { name: deNavigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: de.import.menuLabel, exact: true }).click();
  return page.getByRole('dialog', { name: de.import.selectFileTitle, exact: true });
}

/** Edit the four visible data sheets while leaving the guide and file info untouched. */
function rewriteTemplateData(input: string, output: string, edit: (sheet: string, index: number) => string) {
  const files = unzipSync(readFileSync(input));
  const source = strFromU8(files['content.xml']);
  let count = 0;
  const updated = source.replace(/<table:table\s[^>]*>[\s\S]*?<\/table:table>/g, sheet => {
    const index = count++;
    return index < 4 ? edit(sheet, index) : sheet;
  });
  expect(count).toBe(6);
  files['content.xml'] = strToU8(updated);
  writeFileSync(output, zipSync(files));
}

test('importing edited template rows keeps the selected offer and packages when optional sheets are removed', async ({ page, request }, testInfo) => {
  const scenario = 'import-template-edited-optional-sheets';
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
  try {
    await page.goto('/app/crops');
    const chooser = await openGermanTemplateChooser(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'), chooser.getByRole('button', { name: templateButtonName(de, 'ods'), exact: true }).click(),
    ]);
    const original = testInfo.outputPath('template.ods');
    await download.saveAs(original);
    const edited = testInfo.outputPath('edited.ods');
    const variety = 'Eigene Testsorte';
    const supplier = 'Regionalsaatgut';
    rewriteTemplateData(original, edited, sheet => sheet.replaceAll(de.import.template.varietyName, variety)
      .replaceAll(de.import.template.supplierName, supplier));
    await chooser.locator('input[type=file]').setInputFiles(edited);
    const preview = page.getByRole('dialog', { name: de.import.title, exact: true });
    await expect(preview.getByText(`${de.import.newCrops} (4)`, { exact: true })).toBeVisible();
    await preview.getByRole('button', { name: de.import.start, exact: true }).click();
    await expect(preview).toBeHidden();

    const { results } = await apiRequest<{ results: Crop[] }>(page, 'GET', '/crops/');
    const crop = results.find(item => item.variety === variety)!;
    const offer = crop.supplier_data?.find(item => item.supplier?.name === supplier);
    expect(offer?.packaging_sizes).toEqual([{ size_value: 100, size_unit: 'seeds', price: '4.5000' }]);
    expect(crop.selected_seed_demand_supplier).toBe(offer?.supplier?.id);
    await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { notes: 'Eigene Notiz im Projekt' });

    const onlyCrops = testInfo.outputPath('only-crops.ods');
    rewriteTemplateData(edited, onlyCrops, (sheet, index) => {
      if (index !== 0) return '';
      let rowNumber = 0;
      return sheet.replace(/<table:table-row\b[^>]*>[\s\S]*?<\/table:table-row>/g, row => {
        if (++rowNumber === 1) return row;
        return row.includes(`<text:p>${variety}</text:p>`)
          ? row.replace(`<text:p>${supplier}</text:p>`, '<text:p/>') : '';
      });
    });
    await (await openGermanTemplateChooser(page)).locator('input[type=file]').setInputFiles(onlyCrops);
    await expect(preview.getByText(`${de.import.updateCandidates} (1)`, { exact: true })).toBeVisible();
    await preview.getByRole('checkbox', { name: de.import.confirmUpdates, exact: true }).check();
    await preview.getByRole('button', { name: de.import.start, exact: true }).click();
    await expect(preview).toBeHidden();
    const saved = await apiRequest<Crop>(page, 'GET', `/crops/${crop.id}/`);
    expect(saved.notes).toBe(de.import.template.sampleNote);
    expect(saved.selected_seed_demand_supplier).toBe(crop.selected_seed_demand_supplier);
    expect(saved.supplier_data).toEqual(crop.supplier_data);
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test.describe('catalog download retry', () => {
  // Network fault injection needs page.route to receive the request.
  test.use({ serviceWorkers: 'block' });

test('a catalog failure stays readable on a French phone and the download can be retried', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'template-catalog-retry', { loginAsAdmin: true });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
  await page.evaluate(() => {
    localStorage.setItem('ui.language', 'fr');
    localStorage.setItem('ui.language.pendingChoice', 'fr');
  });
  await page.goto('/app/crops');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: frNavigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: fr.import.menuLabel, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: fr.import.selectFileTitle, exact: true });
  await expect(dialog).toBeVisible();
  await page.setViewportSize({ width: 375, height: 800 });
  const endpoint = '**/api/crop-species/?page_size=1000';
  await page.route(endpoint, route => route.fulfill({ status: 503, contentType: 'text/plain', body: 'Unavailable' }));
  await dialog.getByRole('button', { name: templateButtonName(fr, 'ods'), exact: true }).click();
  const error = dialog.getByRole('alert');
  await expect(error).toContainText(fr.import.help.templateError);
  await error.scrollIntoViewIfNeeded();
  expect(await error.evaluate(element => element.scrollWidth > element.clientWidth + 1)).toBe(false);
  await error.getByRole('button', { name: 'Réessayer', exact: true }).click({ trial: true });
  const message = error.locator('.MuiAlert-message');
  const retry = error.getByRole('button', { name: 'Réessayer', exact: true });
  const phoneMessage = (await message.boundingBox())!;
  const phoneRetry = (await retry.boundingBox())!;
  expect(phoneRetry.y).toBeGreaterThanOrEqual(phoneMessage.y + phoneMessage.height - 1);
  await page.screenshot({ path: testInfo.outputPath('template-retry-fr-375.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopMessage = (await message.boundingBox())!;
  const desktopRetry = (await retry.boundingBox())!;
  expect(desktopRetry.x).toBeGreaterThanOrEqual(desktopMessage.x + desktopMessage.width - 1);
  await page.screenshot({ path: testInfo.outputPath('template-retry-fr-1440.png'), animations: 'disabled' });
  await page.unroute(endpoint);
  const [download] = await Promise.all([
    page.waitForEvent('download'), error.getByRole('button', { name: 'Réessayer', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${asciiFilename(frCommon.downloadFilenames.cropTemplate)}.ods`);
  await expect(error).toBeHidden();
});

});
