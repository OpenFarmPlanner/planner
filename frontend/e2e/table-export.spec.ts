import { expect, test, type Download, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario, waitForPageStable } from './utils';
import crops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import navigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };

const exportLabel = 'Tabelle exportieren';
async function openExport(page: Page) {
  const button = page.getByRole('button', { name: exportLabel, exact: true });
  await button.focus();
  await button.press('Enter');
  return page.getByRole('dialog', { name: exportLabel });
}
async function submit(page: Page, label = 'Exportieren') {
  const download = page.waitForEvent('download');
  await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
  return download;
}
async function content(download: Download, entry?: string) {
  const bytes = await readFile((await download.path())!);
  return entry ? strFromU8(unzipSync(bytes)[entry]) : bytes.toString('utf8');
}

test('exports every matching planting plan across server pages and preserves the full table', async ({ page, request }, info) => {
  await loginWithDeterministicProject(page, request, 'plan-table-exports', { demoProject: true, loginAsAdmin: true });
  await page.goto('/app/planting-plans');
  const search = page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' });
  await search.fill('PARADEISER');
  await expect(page.getByTestId('planting-plan-search-count')).toContainText('2 von');
  const dialog = await openExport(page);
  await expect(dialog.getByRole('radio', { name: crops.export.formatOds })).toBeChecked();
  const formats = dialog.getByRole('radiogroup', { name: crops.export.formatLabel }).getByRole('radio');
  await expect(formats).toHaveCount(4);
  await expect(formats.nth(1)).toHaveValue('xlsx');
  await expect(formats.nth(2)).toHaveValue('csv');
  await expect(formats.nth(3)).toHaveValue('json');
  await page.screenshot({ path: info.outputPath('desktop-plan-dialog.png') });

  // Exercise the real paginator and its next links with this small fixture.
  const pages = new Set<string>();
  const paginatedPlans = /\/api\/planting-plans\/\?/;
  await page.route(paginatedPlans, async route => {
    const url = new URL(route.request().url());
    pages.add(url.searchParams.get('page') ?? '1');
    url.searchParams.set('page_size', '1');
    await route.continue({ url: url.href });
  });
  const ods = await submit(page);
  expect(ods.suggestedFilename()).toMatch(/^Solawi_Sonnenacker_Anbauplane_\d{4}-\d{2}-\d{2}\.ods$/);
  // A finished export closes the dialog and hands focus back to its trigger.
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: exportLabel, exact: true })).toBeFocused();
  const matched = await content(ods, 'content.xml');
  expect(matched.match(/<table:table-row>/g)).toHaveLength(3);
  expect(matched).toContain('Notizen');
  expect(matched).toContain('Tomate');
  expect(pages.size).toBeGreaterThan(1);
  await page.unroute(paginatedPlans);

  await openExport(page);
  await dialog.getByRole('radio', { name: 'Alle Datensätze dieser Tabelle' }).check();
  await dialog.getByRole('radio', { name: crops.export.formatCsv }).check();
  const csv = await content(await submit(page));
  expect(csv).toContain('Notizen');
  expect(csv.split('\r\n').length).toBeGreaterThan(3);
  await search.fill('zzzz-unmatched');
  await expect(page.getByTestId('planting-plan-search-count')).toContainText('0 von');
  await openExport(page);
  await expect(dialog.getByRole('radio', { name: crops.export.formatCsv })).toBeChecked();
  await dialog.getByRole('button', { name: 'Exportieren', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('keine Datensätze');
  // The empty-result error keeps the dialog open; Escape still returns focus.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: exportLabel, exact: true })).toBeFocused();
});

test('phone area menu exports matching descendants and hidden site conditions in Excel', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'area-table-exports', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Exportgarten', light_condition: 'sunny' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { location: location.id, name: 'West', length_m: 15, width_m: 8 });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', { field: field.id, name: 'Rucola', length_m: 3, width_m: 1 });
  await apiRequest(page, 'POST', '/beds/', { field: field.id, name: 'Spinat', length_m: 3, width_m: 1 });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Rucola Wild' });
  await apiRequest(page, 'POST', '/planting-plans/', { crop: crop.id, bed: bed.id, season: season.id,
    placement_mode: 'individual_bed', cultivation_type: 'direct_sowing', planting_date: '2026-05-15',
    individual_positions: [{ x_m: 0.5, y_m: 0.5 }],
  });
  await page.goto('/app/fields-beds');
  await page.getByRole('searchbox', { name: 'Anbauflächen durchsuchen' }).fill('Rucola');
  await page.getByRole('button', { name: 'Arbeitsbereichsmenü' }).click();
  await page.getByRole('menuitem', { name: exportLabel }).click();
  const dialog = page.getByRole('dialog', { name: exportLabel });
  await dialog.getByRole('radio', { name: crops.export.formatXlsx }).check();
  await page.screenshot({ path: info.outputPath('mobile-area-dialog.png') });
  const xlsx = await submit(page);
  expect(xlsx.suggestedFilename()).toMatch(/^E2E_Project_area-table-exports_Anbauflachen_\d{4}-\d{2}-\d{2}\.xlsx$/);
  const sheet = await content(xlsx, 'xl/worksheets/sheet1.xml');
  for (const expected of ['Exportgarten', 'West', 'Rucola', 'Licht', 'Sonnig']) expect(sheet).toContain(expected);
  expect(sheet).not.toContain('Spinat');
  const plantRow = sheet.match(/<row\b[^>]*>.*?<\/row>/gs)?.find(row => row.includes('Rucola Wild'));
  expect(plantRow).toContain('Sonnig');
});

test('the existing crop exporter offers the filtered list and keeps its crop-specific scopes', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'filtered-crop-export', { loginAsAdmin: true });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Mangold' });
  await apiRequest(page, 'POST', '/crops/', { name: 'Mangold', variety: 'Ruby' });
  await apiRequest(page, 'POST', '/crops/', { name: 'Kresse' });
  await page.goto('/app/crops?cropId=' + crop.id);
  await page.getByPlaceholder(crops.searchPlaceholder, { exact: true }).fill('Mangold');
  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: navigation.commandPalette.allPageShortcuts.crops.exportAll }).click();
  const dialog = page.getByRole('dialog', { name: crops.export.dialogTitle });
  await expect(dialog.getByRole('radio', { name: crops.export.scopeAll })).toBeChecked();
  await expect(dialog.getByRole('radio', { name: crops.export.scopeCurrent })).toBeEnabled();
  await dialog.getByRole('radio', { name: 'Aktuelle Ansicht (gefiltert)' }).check();
  // Crops writes its CSV choice as a ZIP of its tables (#2000).
  await dialog.getByRole('radio', { name: crops.export.formatCsvZip }).check();
  const download = await submit(page);
  expect(download.suggestedFilename()).toMatch(/^E2E_Project_filtered-crop-export_Kulturen_\d{4}-\d{2}-\d{2}\.zip$/);
  const archive = unzipSync(await readFile((await download.path())!));
  const csv = Object.values(archive).map(entry => strFromU8(entry)).join('\n');
  expect(csv).toContain('Mangold');
  expect(csv).toContain('Ruby');
  expect(csv).not.toContain('Kresse');

  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: navigation.commandPalette.allPageShortcuts.crops.exportAll }).click();
  await dialog.getByRole('radio', { name: crops.export.scopeCurrent }).check();
  await dialog.getByRole('radio', { name: crops.export.formatJson }).check();
  const json = await submit(page);
  expect(json.suggestedFilename()).toMatch(/^E2E_Project_filtered-crop-export_Kultur_mangold_unbekannt_\d{4}-\d{2}-\d{2}\.json$/);
  expect(JSON.parse(await content(json))).toMatchObject({ type: 'crop', crop: { name: 'Mangold' } });
});

test('language change localizes the filename and columns, and project permissions apply at download', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'supplier-export-scope', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/suppliers/', { name: 'Table Export Seeds', allowed_domains: ['seeds.example'] });
  await page.goto('/app/account-settings');
  await page.getByRole('combobox', { name: 'Sprache', exact: true }).click();
  const saved = page.waitForResponse(response => response.url().includes('/auth/account/language/') && response.request().method() === 'PUT');
  await page.getByRole('option', { name: 'English (UK)', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await page.goto('/app/suppliers');
  const action = page.getByRole('button', { name: 'Export table' });
  await action.click();
  const dialog = page.getByRole('dialog', { name: 'Export table' });
  await dialog.getByRole('radio', { name: 'CSV (.csv)' }).check();
  const file = await submit(page, 'Export');
  expect(file.suggestedFilename()).toMatch(/^E2E_Project_supplier-export-scope_Suppliers_\d{4}-\d{2}-\d{2}\.csv$/);
  expect(await content(file)).toContain('Allowed domains');
  expect(await content(file)).toContain('seeds.example');
  await page.getByRole('row', { name: /Table Export Seeds/ }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /Copy table/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await action.click();
  // A recoverable failure keeps the choice and permits a retry.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route(/\/api\/suppliers\/\?/, async route => {
    calls++;
    await gate;
    await route.fulfill({ status: 503, body: '' });
  });
  const button = dialog.getByRole('button', { name: 'Export', exact: true });
  await button.click();
  await expect(button).toBeDisabled();
  await expect(dialog.getByRole('status')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByRole('alert')).toContainText('Export failed');
  expect(calls).toBe(1);
  await page.unroute(/\/api\/suppliers\/\?/);
  // Revoke the session after the table loaded. The old screen still has its rows.
  await page.context().clearCookies();
  const denied = page.waitForResponse(response => response.url().includes('/api/suppliers/') && [401, 403].includes(response.status()));
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await denied;
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('all records in an empty second project keep the first project’s supplier private', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'other-export-project', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/suppliers/', { name: 'Only in first project' });
  const firstName = 'E2E Project other-export-project';
  const firstFilename = /^E2E_Project_other-export-project_Lieferanten_\d{4}-\d{2}-\d{2}\.csv$/;
  await page.goto('/app/suppliers');
  const firstDialog = await openExport(page);
  await firstDialog.getByRole('radio', { name: crops.export.formatCsv }).check();
  const first = await submit(page);
  expect(first.suggestedFilename()).toMatch(firstFilename);
  expect(await content(first)).toContain('Only in first project');

  const target = await apiRequest<{ id: number; slug: string }>(page, 'POST', '/projects/', { name: 'Empty export project' });
  try {
    await apiRequest(page, 'POST', '/projects-switch/', { project_id: target.id });
    await page.goto('/app/suppliers');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('activeProjectId'))).toBe(String(target.id));
    const dialog = await openExport(page);
    await dialog.getByRole('radio', { name: 'Alle Datensätze dieser Tabelle' }).check();
    await dialog.getByRole('button', { name: 'Exportieren', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('keine Datensätze');

    await apiRequest(page, 'POST', '/suppliers/', { name: 'Only in second project' });
    await dialog.getByRole('radio', { name: crops.export.formatCsv }).check();
    const download = await submit(page);
    expect(download.suggestedFilename()).toMatch(/^Empty_export_project_Lieferanten_\d{4}-\d{2}-\d{2}\.csv$/);
    const csv = await content(download);
    expect(csv).toContain('Only in second project');
    expect(csv).not.toContain('Only in first project');

    await apiRequest(page, 'PATCH', '/projects/' + target.id + '/', { name: firstName });
    await page.reload();
    await openExport(page);
    const duplicate = await submit(page);
    expect(duplicate.suggestedFilename()).toBe(first.suggestedFilename());
    expect(await content(duplicate)).toBe(csv);
  } finally {
    await resetE2EScenario(request, target.slug);
  }
});

test('season tables export harvest weights, task details and location data', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'season-list-exports', { loginAsAdmin: true });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Kürbis' });
  await apiRequest(page, 'POST', '/locations/', { name: 'Garten West', notes: 'Bodenprobe' });
  await apiRequest(page, 'POST', '/harvests/', {
    crop: crop.id, date: '2026-08-03', quantity: '2', unit: 'piece', grams_per_unit: '300', note: 'Gewogen',
  }, season.id);
  await apiRequest(page, 'POST', '/tasks/', {
    title: 'Erntekisten waschen', description: 'Für den Wochenmarkt', status: 'pending', due_date: '2026-08-04',
  }, season.id);
  for (const [route, values] of [
    ['harvests', ['Kürbis', 'Gewogen', '0.6', '2026-08-03']],
    ['dashboard', ['Erntekisten waschen', 'Für den Wochenmarkt', '2026-08-04']],
    ['locations', ['Garten West', 'Bodenprobe']],
  ] as const) {
    await page.goto('/app/' + route);
    const dialog = await openExport(page);
    await dialog.getByRole('radio', { name: crops.export.formatCsv }).check();
    const csv = await content(await submit(page));
    for (const value of values) expect(csv).toContain(value);
  }
  for (const route of ['seed-demand', 'young-plant-demand']) {
    await page.goto('/app/' + route);
    const dialog = await openExport(page);
    await dialog.getByRole('button', { name: 'Exportieren' }).click();
    await expect(dialog.getByRole('alert')).toContainText('keine Datensätze');
  }
});

test('export dialog stacks actions on 320px phones and keeps row layout at 375px', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'narrow-phone-export-dialog', { demoProject: true, loginAsAdmin: true });

  const expectButtonsInsideDialog = async (
    dialog: ReturnType<Page['getByRole']>,
    layout: 'stacked' | 'row',
  ) => {
    const actions = dialog.getByTestId('import-dialog-actions');
    await expect(actions).toHaveAttribute('data-layout', layout);
    const cancelBtn = dialog.getByRole('button', { name: crops.export.cancel, exact: true });
    const exportBtn = dialog.getByRole('button', { name: crops.export.submit, exact: true });
    await expect(cancelBtn).toBeVisible();
    await expect(exportBtn).toBeVisible();

    const [dialogBox, cancelBox, exportBox] = await Promise.all([
      dialog.boundingBox(),
      cancelBtn.boundingBox(),
      exportBtn.boundingBox(),
    ]);
    expect(dialogBox).not.toBeNull();
    expect(cancelBox).not.toBeNull();
    expect(exportBox).not.toBeNull();

    for (const box of [cancelBox!, exportBox!]) {
      expect(box.x).toBeGreaterThanOrEqual(dialogBox!.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(dialogBox!.x + dialogBox!.width + 0.5);
    }

    if (layout === 'stacked') {
      expect(exportBox!.y + exportBox!.height).toBeLessThanOrEqual(cancelBox!.y + 0.5);
    } else {
      expect(cancelBox!.x + cancelBox!.width).toBeLessThanOrEqual(exportBox!.x + 0.5);
      expect(Math.abs(cancelBox!.y - exportBox!.y)).toBeLessThan(4);
      const cancelBeforeExport = await cancelBtn.evaluate(
        (el, other) => Boolean(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING),
        await exportBtn.elementHandle(),
      );
      expect(cancelBeforeExport).toBe(true);
    }
  };

  // Planting plans: 320px stacked + Escape returns focus; 375px row + Cancel returns focus.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/app/planting-plans');
  const planTrigger = page.getByRole('button', { name: exportLabel, exact: true });
  const planDialog = await openExport(page);
  await expectButtonsInsideDialog(planDialog, 'stacked');
  await page.keyboard.press('Escape');
  await expect(planDialog).toBeHidden();
  await expect(planTrigger).toBeFocused();

  await page.setViewportSize({ width: 375, height: 800 });
  await openExport(page);
  await expectButtonsInsideDialog(planDialog, 'row');
  await planDialog.getByRole('button', { name: crops.export.cancel, exact: true }).click();
  await expect(planDialog).toBeHidden();
  await expect(planTrigger).toBeFocused();

  // Crops export dialog: 320px stacked, resize to 375px switches back to row.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/app/crops');
  // The season switch grows once the seasons are loaded and moves this button.
  await waitForPageStable(page);
  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: navigation.commandPalette.allPageShortcuts.crops.exportAll }).click();
  const cropsDialog = page.getByRole('dialog', { name: crops.export.dialogTitle });
  await expectButtonsInsideDialog(cropsDialog, 'stacked');

  await page.setViewportSize({ width: 375, height: 800 });
  await expectButtonsInsideDialog(cropsDialog, 'row');
});
