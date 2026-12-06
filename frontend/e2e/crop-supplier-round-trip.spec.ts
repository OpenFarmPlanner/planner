import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import supplierLabels from '../src/i18n/locales/de/suppliers.json' with { type: 'json' };
import navigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };
import type { CropHistoryEntry } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';

type Supplier = { id: number; name: string; homepage_url?: string };
type Package = { size_value: number; size_unit: 'g' | 'seeds'; price: string | null };
type Offer = {
  id: number; supplier: Supplier; seed_status: string; seed_exemption_status: string; notes: string;
  supplier_product_name: string; supplier_product_url: string; package_currency: string;
  packaging_sizes: Package[]; germination_rate: number | null;
};
type CropRow = {
  id: number; name: string; variety: string; selected_seed_demand_supplier: number | null; supplier_data: Offer[];
};

const NORTH = 'Saatgut, Nord; "Bio"';
const SOUTH = 'Sementes, Coração';
const LOCAL = 'Hofeigener Nachbau';
const PRODUCT_URL = 'https://saatgut-nord.example/karotte-early?size=100';

async function openImport(page: Page, path: string) {
  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: de.import.menuLabel, exact: true }).click();
  const chooser = page.getByRole('dialog', { name: de.import.selectFileTitle, exact: true });
  const preview = page.waitForResponse(response => response.request().method() === 'POST'
    && response.url().includes('/crops/import/preview/'), { timeout: 15_000 });
  await chooser.locator('input[type=file]').setInputFiles(path);
  expect((await preview).ok()).toBe(true);
  const dialog = page.getByRole('dialog', { name: de.import.title, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Switches like a user does: the project switcher in the header, then the project's menu item. */
async function switchProjectInHeader(page: Page, projectName: string) {
  const switcher = page.getByRole('button', { name: navigation.projectSwitcher.ariaLabel, exact: true });
  await switcher.click();
  await page.getByRole('menuitem', { name: projectName, exact: true }).click();
  await expect(switcher).toContainText(projectName);
}

const fill = (template: string, values: Record<string, string | number>) => (
  Object.entries(values).reduce((text, [key, value]) => text.replaceAll(`{{${key}}}`, String(value)), template)
);

const EXPORT_FORMATS = {
  ods: { label: de.export.formatOds, extension: 'ods' },
  xlsx: { label: de.export.formatXlsx, extension: 'xlsx' },
  csv: { label: de.export.formatCsvZip, extension: 'zip' },
} as const;

/** Downloads "export all crops" in one format and saves it under the test's output. */
async function exportAll(
  page: Page, testInfo: TestInfo, format: keyof typeof EXPORT_FORMATS, name = 'supplier-data',
): Promise<string> {
  await page.getByRole('button', { name: navigation.cropActions.openImportExport, exact: true }).click();
  await page.getByRole('menuitem', { name: navigation.commandPalette.allPageShortcuts.crops.exportAll }).click();
  const exportDialog = page.getByRole('dialog', { name: de.export.dialogTitle, exact: true });
  const { label, extension } = EXPORT_FORMATS[format];
  await exportDialog.getByRole('radio', { name: label, exact: true }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    exportDialog.getByRole('button', { name: de.export.submit, exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`\\.${extension}$`));
  const path = testInfo.outputPath(`${name}.${extension}`);
  await download.saveAs(path);
  await expect(exportDialog).toBeHidden();
  return path;
}

/** A CSV cell as the export writes it. */
const csvCell = (value: string) => (/[",\r\n;]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** Rewrites the one cell holding `from` in an exported ODS or XLSX workbook. */
function rewriteCell(path: string, editedPath: string, from: string, to: string) {
  const files = unzipSync(readFileSync(path));
  let found = 0;
  for (const [name, data] of Object.entries(files)) {
    const text = name.endsWith('.xml') ? strFromU8(data) : '';
    found += text.split(from).length - 1;
    if (text.includes(from)) files[name] = strToU8(text.replaceAll(from, to));
  }
  expect(found).toBe(1);
  writeFileSync(editedPath, zipSync(files));
}

/** XLSX output may materialize an ODS validation range as cells with a style and no value. */
function padCultureSheet(path: string) {
  const files = unzipSync(readFileSync(path));
  const name = 'xl/worksheets/sheet1.xml';
  const sheet = strFromU8(files[name]);
  const last = Number(Array.from(sheet.matchAll(/<row r="(\d+)"/g)).at(-1)?.[1]);
  expect(last).toBeGreaterThan(1);
  const padding = Array.from({ length: 1_000 }, (_, index) => {
    const row = last + index + 1;
    return `<row r="${row}"><c r="A${row}" s="1"/></row>`;
  }).join('');
  files[name] = strToU8(sheet.replace('</sheetData>', `${padding}</sheetData>`));
  writeFileSync(path, zipSync(files));
}

test('ODS and padded XLSX preview supplier data; zipped CSV reimport keeps local packages', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const scenario = 'portable-crop-suppliers';
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
  let targetSlug: string | undefined;
  try {
    const north = await apiRequest<Supplier>(page, 'POST', '/suppliers/', {
      name: NORTH, homepage_url: 'https://saatgut-nord.example',
    });
    const south = await apiRequest<Supplier>(page, 'POST', '/suppliers/', { name: SOUTH });
    const name = 'Synthetic portable crop';
    await apiRequest<CropRow>(page, 'POST', '/crops/', { name });
    const early = await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name, variety: 'Early', supplier_data_input: [
        { supplier_id: north.id, seed_status: 'organic', seed_exemption_status: 'not_required',
          supplier_product_name: 'Karotte Early, 100 Korn', supplier_product_url: PRODUCT_URL,
          germination_rate: 92, notes: 'Quelle: Katalog 2026; "Bio"', package_currency: 'EUR',
          packaging_sizes: [
            { size_value: 100, size_unit: 'seeds', price: '4.00' },
            { size_value: 10, size_unit: 'g', price: '0' },
            { size_value: 50, size_unit: 'g', price: null },
          ] },
        { supplier_id: south.id, seed_status: 'conventional', package_currency: 'CHF',
          packaging_sizes: [
            { size_value: 0.5, size_unit: 'g', price: '3.50' },
            { size_value: 1000, size_unit: 'seeds', price: '12.90' },
          ] },
      ],
    });
    await apiRequest(page, 'PATCH', `/crops/${early.id}/`, { selected_seed_demand_supplier: north.id });
    await apiRequest<CropRow>(page, 'POST', '/crops/', {
      name, variety: 'Late', supplier_data_input: [{ supplier_id: south.id }],
    });
    await apiRequest<CropRow>(page, 'POST', '/crops/', { name: 'Phacelia', display_color: '#abcdef' });

    await page.goto(`/app/crops?cropId=${early.id}`);
    const path = await exportAll(page, testInfo, 'ods');
    // Plain German headings and sheet names, links named after suppliers, keys and the manifest out of sight (#2135).
    const content = strFromU8(unzipSync(readFileSync(path))['content.xml']);
    expect(content).not.toMatch(/\[[a-z_]+\]</);
    expect(content).toContain(`table:name="${de.export.tables.supplierOffers}"`);
    expect(content).toContain(`<text:p>${fill(de.export.links.offers, { number: 2 })}</text:p>`);
    expect(content).toContain(`<text:p>${de.export.links.noOffers}</text:p>`);
    expect(content).toContain(`table:name="${de.export.tables.info}" table:style-name="tah"`);
    expect(content).not.toContain('O1 · ');
    const padded = await exportAll(page, testInfo, 'xlsx');
    padCultureSheet(padded);

    // The zipped CSV of the same data, with a 250-seed package typed by crop, variety and supplier only.
    const archive = unzipSync(readFileSync(await exportAll(page, testInfo, 'csv')));
    const packagesFile = `${de.export.tables.packageSizes}.csv`;
    const packagesCsv = strFromU8(archive[packagesFile]);
    const header = packagesCsv.split('\r\n')[0].split(',');
    const added = header.map(() => '');
    const set = (heading: string, value: string) => { added[header.indexOf(heading)] = csvCell(value); };
    set(de.export.columns.crop, name);
    set(de.form.variety, 'Early');
    set(de.export.columns.supplier, NORTH);
    set(de.form.packageSizeLabel, '250');
    set(de.form.packageUnitLabel, de.form.packageUnitSeeds);
    set(de.form.offerPackagePrice, '9.50');
    set(de.export.columns.currency, 'EUR');
    expect(added.filter(Boolean)).toHaveLength(7);
    archive[packagesFile] = strToU8(`${packagesCsv}\r\n${added.join(',')}`);
    const editedPath = testInfo.outputPath('supplier-data-edited.zip');
    writeFileSync(editedPath, zipSync(archive));

    const targetName = `Portable crop supplier target ${Date.now()}`;
    const target = await apiRequest<{ id: number; slug: string }>(page, 'POST', '/projects/', { name: targetName });
    targetSlug = target.slug;
    // The header reads the memberships when the app loads.
    await page.reload();
    await switchProjectInHeader(page, targetName);
    await page.goto('/app/crops');

    const first = await openImport(page, path);
    await expect(first.getByText(`${de.import.newCrops} (4)`, { exact: true })).toBeVisible();
    await first.getByRole('button', { name: de.import.close, exact: true }).click();
    await expect(first).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    const compact = await openImport(page, padded);
    await expect(compact.getByText(`${de.import.newCrops} (4)`, { exact: true })).toBeVisible();
    await expect(compact.getByText(fill(de.import.foundCount_other, { count: 4 }), { exact: true })).toBeVisible();
    await expect(compact.getByText(de.import.invalidEntries)).toHaveCount(0);
    await expect(compact.getByText(de.import.warnings)).toHaveCount(0);
    await expect(compact.getByText('#abcdef')).toHaveCount(0);
    await expect(compact.getByText(fill(de.import.offers.summary, { offers: 2, packages: 5 }), { exact: true }))
      .toBeVisible();
    await expect(compact.getByText(fill(de.import.offers.selection, { supplier: NORTH }), { exact: true }))
      .toBeVisible();
    const recheck = fill(de.import.offers.exemptionRecheck, { suppliers: NORTH });
    await expect(compact.getByText(recheck, { exact: true })).toBeVisible();
    await expect(compact.getByRole('alert')).toHaveCount(0);
    await compact.getByRole('button', { name: de.import.start, exact: true }).click();
    await expect(compact).toBeHidden();
    await expect(page.getByText(fill(de.import.created_other, { count: 4 }), { exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });

    const rows = async () => (await apiRequest<{ results: CropRow[] }>(page, 'GET', '/crops/?page_size=100')).results;
    const imported = await rows();
    expect(imported).toHaveLength(4);
    const importedEarly = imported.find(row => row.variety === 'Early')!;
    const importedLate = imported.find(row => row.variety === 'Late')!;
    const offerOf = (row: CropRow, supplier: string) => row.supplier_data.find(offer => offer.supplier.name === supplier)!;
    const northOffer = offerOf(importedEarly, NORTH);
    expect(northOffer.supplier.id).not.toBe(north.id);
    expect(northOffer.supplier.homepage_url).toBe('https://saatgut-nord.example');
    expect(importedEarly.selected_seed_demand_supplier).toBe(northOffer.supplier.id);
    expect(northOffer).toMatchObject({
      seed_status: 'organic', seed_exemption_status: 'not_required', supplier_product_name: 'Karotte Early, 100 Korn',
      supplier_product_url: PRODUCT_URL, germination_rate: 92, notes: 'Quelle: Katalog 2026; "Bio"',
      package_currency: 'EUR',
    });
    expect(northOffer.packaging_sizes).toEqual(expect.arrayContaining([
      { size_value: 100, size_unit: 'seeds', price: '4.0000' },
      { size_value: 10, size_unit: 'g', price: '0.0000' },
      { size_value: 50, size_unit: 'g', price: null },
    ]));
    expect(northOffer.packaging_sizes).toHaveLength(3);
    expect(offerOf(importedEarly, SOUTH)).toMatchObject({ seed_status: 'conventional', package_currency: 'CHF' });
    expect(offerOf(importedEarly, SOUTH).packaging_sizes).toHaveLength(2);
    expect(importedLate.selected_seed_demand_supplier).toBeNull();
    expect(importedLate.supplier_data.map(offer => offer.supplier.name)).toEqual([SOUTH]);

    // Local edits in the target: another price, a local package, a local offer, no selection.
    await apiRequest(page, 'PATCH', `/crop-supplier-data/${northOffer.id}/`, {
      packaging_sizes: [
        { size_value: 100, size_unit: 'seeds', price: '5.00' },
        { size_value: 10, size_unit: 'g', price: '0' },
        { size_value: 50, size_unit: 'g', price: null },
        { size_value: 25, size_unit: 'g', price: '1.50' },
      ],
    });
    const local = await apiRequest<Supplier>(page, 'POST', '/suppliers/', { name: LOCAL });
    await apiRequest(page, 'POST', '/crop-supplier-data/', {
      crop: importedEarly.id, supplier_id: local.id, notes: 'Nur im Zielprojekt',
    });
    await apiRequest(page, 'PATCH', `/crops/${importedEarly.id}/`, { selected_seed_demand_supplier: null });

    const repeat = await openImport(page, editedPath);
    // Only Early changes; the crop and Late match their rows and are not offered for overwriting (#2109).
    await expect(repeat.getByText(`${de.import.updateCandidates} (1)`, { exact: true })).toBeVisible();
    await expect(repeat.getByRole('button', { name: `${de.import.unchangedCrops} (3)`, exact: true })).toBeVisible();
    await expect(repeat.getByText(recheck, { exact: true })).toHaveCount(0);
    await expect(repeat.getByText(fill(de.import.offers.packageAdded, {
      supplier: NORTH, package: '250 Korn', price: '9,50 EUR',
    }), { exact: true })).toBeVisible();
    await expect(repeat.getByText(fill(de.import.offers.packageRepriced, {
      supplier: NORTH, package: '100 Korn', current: '5,00 EUR', new: '4,00 EUR',
    }), { exact: true })).toBeVisible();
    await expect(repeat.getByText(fill(de.import.offers.selectionChanged, {
      current: de.import.offers.noSelection, new: NORTH,
    }), { exact: true })).toBeVisible();
    await repeat.getByRole('checkbox', { name: de.import.confirmUpdates, exact: true }).check();
    await repeat.getByRole('button', { name: de.import.start, exact: true }).click();
    await expect(repeat).toBeHidden();
    await expect(page.getByText(
      `${fill(de.import.updated_one, { count: 1 })}, ${fill(de.import.skipped_other, { count: 3 })}`, { exact: true },
    )).toBeVisible();

    const after = await rows();
    expect(after.map(row => row.id).sort()).toEqual(imported.map(row => row.id).sort());
    const afterEarly = after.find(row => row.id === importedEarly.id)!;
    expect(afterEarly.selected_seed_demand_supplier).toBe(northOffer.supplier.id);
    const afterNorth = offerOf(afterEarly, NORTH);
    expect(afterNorth.id).toBe(northOffer.id);
    expect(afterNorth.packaging_sizes).toEqual(expect.arrayContaining([
      { size_value: 100, size_unit: 'seeds', price: '4.0000' },
      { size_value: 25, size_unit: 'g', price: '1.5000' },
      { size_value: 250, size_unit: 'seeds', price: '9.5000' },
    ]));
    expect(afterNorth.packaging_sizes).toHaveLength(5);
    expect(offerOf(afterEarly, LOCAL)).toMatchObject({ notes: 'Nur im Zielprojekt' });
    expect(afterEarly.supplier_data).toHaveLength(3);
  } finally {
    try {
      if (targetSlug) await resetE2EScenario(request, targetSlug);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  }
});

type DemoCrop = {
  id: number; name: string; variety: string | null; notes: string; display_color: string | null; updated_at: string;
};

for (const format of ['xlsx', 'ods'] as const) {
  test(`${format.toUpperCase()}: the demo crops' own export is current, and a mixed file counts each group (#2109)`, async ({ page, request }, testInfo) => {
    test.setTimeout(120_000);
    const scenario = `crop-import-preview-${format}`;
    await loginWithDeterministicProject(page, request, scenario, { demoProject: true, loginAsAdmin: true, languageCode: 'de' });
    try {
      await page.goto('/app/crops');
      const crops = async () => (await apiRequest<{ results: DemoCrop[] }>(page, 'GET', '/crops/?page_size=200')).results;
      // Tomate keeps its row valid: it holds the neighbour kept as text (Blühstreifen).
      const [rejected, changed] = (await crops()).filter(crop => !crop.variety && crop.name !== 'Tomate')
        .sort((a, b) => a.id - b.id);
      await apiRequest(page, 'PATCH', `/crops/${rejected.id}/`, { display_color: '#123456' });
      await apiRequest(page, 'PATCH', `/crops/${changed.id}/`, { notes: 'E2E Notiz aus der Datei', display_color: '#aabbcc' });
      const added = await apiRequest<DemoCrop>(page, 'POST', '/crops/', { name: 'E2E Importkultur', display_color: '#abcdef' });
      const path = await exportAll(page, testInfo, format, 'demo-crops');
      const exported = await crops();

      // The own export: every crop current, the neighbour kept as text a warning, nothing invalid or to start.
      const roundTrip = await openImport(page, path);
      await expect(roundTrip.getByRole('status')).toHaveText(fill(de.import.allCurrent_other, { count: exported.length }));
      await expect(roundTrip.getByText(`${de.import.warnings} (1)`, { exact: true })).toBeVisible();
      await expect(roundTrip.getByText(/Blühstreifen/)).toBeVisible();
      await expect(roundTrip.getByText(de.import.invalidEntries)).toHaveCount(0);
      await expect(roundTrip.getByText(de.import.updateCandidates)).toHaveCount(0);
      const unchangedLabel = `${de.import.unchangedCrops} (${exported.length})`;
      const unchanged = roundTrip.getByRole('button', { name: unchangedLabel, exact: true });
      await expect(unchanged).toHaveAttribute('aria-expanded', 'false');
      await unchanged.click();
      await expect(roundTrip.getByRole('list', { name: unchangedLabel, exact: true }).getByRole('listitem'))
        .toHaveCount(exported.length);
      await expect(roundTrip.getByRole('button', { name: de.import.start })).toHaveCount(0);
      await expect(roundTrip.getByRole('checkbox')).toHaveCount(0);
      await roundTrip.getByRole('button', { name: de.import.close, exact: true }).click();
      await expect(roundTrip).toBeHidden();

      // A mixed file: one crop renamed since (new), one edited since (changed), one invalid colour (rejected).
      await apiRequest(page, 'PATCH', `/crops/${changed.id}/`, { notes: 'E2E Notiz im Projekt', display_color: '#abcabc' });
      await apiRequest(page, 'PATCH', `/crops/${added.id}/`, { name: 'E2E Importkultur umbenannt' });
      const editedPath = testInfo.outputPath(`demo-crops-mixed.${EXPORT_FORMATS[format].extension}`);
      rewriteCell(path, editedPath, '#123456', 'keine Farbe');
      const before = await crops();
      const mixed = await openImport(page, editedPath);
      await expect(mixed.getByText(`${de.import.newCrops} (1)`, { exact: true })).toBeVisible();
      await expect(mixed.getByText(`${de.import.updateCandidates} (1)`, { exact: true })).toBeVisible();
      await expect(mixed.getByText(/E2E Notiz im Projekt → E2E Notiz aus der Datei/)).toBeVisible();
      await expect(mixed.getByText('#abcabc', { exact: true })).toBeVisible();
      await expect(mixed.getByText('#aabbcc', { exact: true })).toBeVisible();
      await expect(mixed.getByText('#abcdef', { exact: true })).toHaveCount(0);
      await expect(mixed.getByRole('button', { name: `${de.import.unchangedCrops} (${exported.length - 3})`, exact: true }))
        .toHaveAttribute('aria-expanded', 'false');
      await expect(mixed.getByText(`${de.import.invalidEntries} (1)`, { exact: true })).toBeVisible();
      await expect(mixed.getByText(de.form.displayColorError)).toBeVisible();
      await expect(mixed.getByText(`${de.import.warnings} (1)`, { exact: true })).toBeVisible();
      await expect(mixed.getByText(/Blühstreifen/)).toBeVisible();
      await expect(mixed.getByRole('status')).toHaveCount(0);
      await mixed.getByRole('checkbox', { name: de.import.confirmUpdates, exact: true }).check();
      await mixed.getByRole('button', { name: de.import.start, exact: true }).click();
      await expect(mixed.getByText(
        `${fill(de.import.created_one, { count: 1 })}, ${fill(de.import.updated_one, { count: 1 })}`, { exact: true },
      )).toBeVisible();
      await expect(mixed.getByText(fill(de.import.skipped_other, { count: exported.length - 3 }))).toBeVisible();
      await expect(mixed.getByText(`${de.import.incompleteEntries} (1)`, { exact: true })).toBeVisible();

      // Unchanged crops get neither a write nor a history entry.
      const after = await crops();
      const created = after.find(crop => crop.name === 'E2E Importkultur')!;
      expect(after).toHaveLength(before.length + 1);
      expect(after.find(crop => crop.id === changed.id)?.notes).toBe('E2E Notiz aus der Datei');
      expect(after.find(crop => crop.id === rejected.id)?.display_color).toBe('#123456');
      for (const crop of before.filter(row => row.id !== changed.id)) {
        expect(after.find(row => row.id === crop.id)?.updated_at, crop.name).toBe(crop.updated_at);
      }
      const imports = (await apiRequest<CropHistoryEntry[]>(page, 'GET', '/history/project/'))
        .filter(entry => entry.batch_operation_type === 'crop_import');
      expect(imports).toHaveLength(1);
      expect(imports[0].children?.map(entry => entry.object_id).sort()).toEqual([changed.id, created.id].sort());
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
}

test('supplier creation and editing recover from field length errors', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'supplier-length-limits', { loginAsAdmin: true });
  await page.goto('/app/suppliers?create=true');
  const dialog = page.getByRole('dialog', { name: supplierLabels.create, exact: true });
  const name = dialog.getByRole('textbox', { name: supplierLabels.name, exact: true });
  const website = dialog.getByRole('textbox', { name: supplierLabels.homepage, exact: true });
  const save = dialog.getByRole('button', { name: supplierLabels.save, exact: true });
  const bareHomepage = 'example.com/' + 'a'.repeat(2029);
  const supplierName = 'Grenzlieferant';
  await name.fill('n'.repeat(201));
  await website.fill(bareHomepage);
  await save.click();

  await expect(name).toHaveAccessibleDescription('Bitte gib höchstens 200 Zeichen ein.');
  await expect(website).toHaveAccessibleDescription('Bitte gib höchstens 2048 Zeichen ein.');
  await expect(name).toHaveValue('n'.repeat(201));
  await expect(website).toHaveValue(bareHomepage);
  await page.screenshot({path: info.outputPath('supplier-length-fields-phone.png'), animations: 'disabled'});

  await name.fill(supplierName);
  await website.fill(bareHomepage.slice(0, -1));
  const [created] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/suppliers/')),
    save.click(),
  ]);
  expect(created.status()).toBe(201);
  const supplier = (await created.json()) as Supplier;
  expect(supplier.homepage_url).toBe('https://' + bareHomepage.slice(0, -1));
  await expect(dialog).toBeHidden();

  await page.setViewportSize({ width: 1440, height: 900 });
  const row = page.getByRole('row', { name: /Grenzlieferant/ });
  await row.press('Enter');
  const editor = page.getByRole('dialog', { name: supplierLabels.edit, exact: true });
  const editWebsite = editor.getByRole('textbox', { name: supplierLabels.homepage, exact: true });
  await expect(editWebsite).toHaveValue(supplier.homepage_url!);
  await editWebsite.fill('https://' + bareHomepage);
  await editor.getByRole('button', { name: supplierLabels.save, exact: true }).click();
  await expect(editWebsite).toHaveAccessibleDescription('Bitte gib höchstens 2048 Zeichen ein.');
  const shorterHomepage = 'https://example.com/' + 'a'.repeat(181);
  await editWebsite.fill(shorterHomepage);
  const [updated] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'PUT'
      && response.url().endsWith('/api/suppliers/' + supplier.id + '/')),
    editor.getByRole('button', { name: supplierLabels.save, exact: true }).click(),
  ]);
  expect(updated.ok()).toBe(true);
  await expect(editor).toBeHidden();
  expect(await apiRequest<Supplier>(page, 'GET', '/suppliers/' + supplier.id + '/')).toMatchObject({
    name: supplierName, homepage_url: shorterHomepage,
  });
});
