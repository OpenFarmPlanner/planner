import { expect, test, type Page } from '@playwright/test';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import navigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

type Supplier = { id: number; name: string };
type Offer = { id: number; supplier: Supplier; seed_status: string; notes: string };
type CropRow = { id: number; variety: string; supplier: Supplier | null; supplier_data: Offer[] };

async function openImport(page: Page, path: string) {
  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: de.import.menuLabel, exact: true }).click();
  const chooser = page.getByRole('dialog', { name: de.import.selectFileTitle, exact: true });
  const preview = page.waitForResponse(response => response.request().method() === 'POST'
    && response.url().includes('/crops/import/preview/'), { timeout: 15_000 });
  await chooser.locator('input[type=file]').setInputFiles(path);
  const response = await preview;
  expect(response.ok()).toBe(true);
  const dialog = page.getByRole('dialog', { name: de.import.title, exact: true });
  await expect(dialog).toBeVisible();
  return { dialog, payload: response.request().postDataJSON().items };
}

test('ODS transfers supplier associations between projects and reimport preserves local offers', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const scenario = 'portable-crop-suppliers';
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
  let targetSlug: string | undefined;
  try {
    const preferred = await apiRequest<Supplier>(page, 'POST', '/suppliers/', { name: 'Saatgut, Nord; "Bio"' });
    const other = await apiRequest<Supplier>(page, 'POST', '/suppliers/', { name: 'Sementes, Coração' });
    const name = 'Synthetic portable crop';
    await apiRequest<CropRow>(page, 'POST', '/crops/', { name });
    const early = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name, variety: 'Early', supplier_id: preferred.id,
      supplier_data_input: [
        { supplier_id: preferred.id, seed_status: 'organic', notes: 'Source-only evidence' },
        { supplier_id: other.id },
      ],
    });
    await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name, variety: 'Late', supplier_data_input: [{ supplier_id: other.id }],
    });

    await page.goto(`/app/crops?cropId=${early.id}`);
    await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
    await page.getByRole('menuitem', { name: navigation.commandPalette.allPageShortcuts.crops.exportAll }).click();
    const exportDialog = page.getByRole('dialog', { name: de.export.dialogTitle, exact: true });
    await exportDialog.getByRole('radio', { name: de.export.formatOds, exact: true }).check();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.getByRole('button', { name: de.export.submit, exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.ods$/);
    const path = testInfo.outputPath('supplier-associations.ods');
    await download.saveAs(path);
    await expect(exportDialog).toBeHidden();

    const target = await apiRequest<{ id: number; slug: string }>(page, 'POST', '/projects/', {
      name: `Portable crop supplier target ${Date.now()}`,
    });
    targetSlug = target.slug;
    await apiRequest(page, 'POST', '/projects-switch/', { project_id: target.id });
    await page.goto('/app/crops');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('activeProjectId'))).toBe(String(target.id));
    const first = await openImport(page, path);
    const earlyPayload = first.payload.find((row: CropRow) => row.variety === 'Early');
    const latePayload = first.payload.find((row: CropRow) => row.variety === 'Late');
    expect(earlyPayload.supplier_name).toBe(preferred.name);
    expect(JSON.parse(earlyPayload.supplier_names)).toEqual(expect.arrayContaining([preferred.name, other.name]));
    expect(JSON.parse(latePayload.supplier_names)).toEqual([other.name]);
    expect(latePayload).not.toHaveProperty('supplier_name');
    await first.dialog.getByRole('button', { name: de.import.start, exact: true }).click();
    await expect(first.dialog).toBeHidden();
    await expect(page.getByText(de.import.created_other.replace('{{count}}', '3'), { exact: true })).toBeVisible();

    const rows = () => apiRequest<{ results: CropRow[] }>(page, 'GET', '/crops/?page_size=100');
    const imported = (await rows()).results;
    expect(imported).toHaveLength(3);
    const importedEarly = imported.find(row => row.variety === 'Early')!;
    const importedLate = imported.find(row => row.variety === 'Late')!;
    expect(importedEarly.supplier?.name).toBe(preferred.name);
    expect(importedEarly.supplier?.id).not.toBe(preferred.id);
    expect(importedLate.supplier).toBeNull();
    expect(importedEarly.supplier_data.map(offer => offer.supplier.name).sort()).toEqual([preferred.name, other.name].sort());
    expect(importedLate.supplier_data.map(offer => offer.supplier.name)).toEqual([other.name]);
    const localOffer = importedEarly.supplier_data.find(offer => offer.supplier.name === preferred.name)!;
    expect(localOffer).toMatchObject({ seed_status: 'unknown', notes: '' });
    await apiRequest(page, 'PATCH', `/crop-supplier-data/${localOffer.id}/`, {
      seed_status: 'conventional', notes: 'Keep the local lot and price',
      package_currency: 'EUR', packaging_sizes: [{ size_value: 25, size_unit: 'g', price: 4.5 }],
    });
    const before = await apiRequest<Offer>(page, 'GET', `/crop-supplier-data/${localOffer.id}/`);

    const repeat = await openImport(page, path);
    await repeat.dialog.getByRole('checkbox', { name: de.import.confirmUpdates, exact: true }).check();
    await repeat.dialog.getByRole('button', { name: de.import.start, exact: true }).click();
    await expect(repeat.dialog).toBeHidden();
    await expect(page.getByText(de.import.updated_other.replace('{{count}}', '3'), { exact: true })).toBeVisible();

    expect(await apiRequest<Offer>(page, 'GET', `/crop-supplier-data/${localOffer.id}/`)).toEqual(before);
    const after = (await rows()).results;
    expect(after.map(row => row.id).sort()).toEqual(imported.map(row => row.id).sort());
    const afterEarly = after.find(row => row.id === importedEarly.id)!;
    expect(afterEarly.supplier?.id).toBe(importedEarly.supplier?.id);
    expect(afterEarly.supplier_data.map(offer => offer.id).sort()).toEqual(importedEarly.supplier_data.map(offer => offer.id).sort());
  } finally {
    try {
      if (targetSlug) await resetE2EScenario(request, targetSlug);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  }
});
