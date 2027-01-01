import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, expectNoHorizontalElementOverflow, expectNoHorizontalPageOverflow, loginWithDeterministicProject, waitForPageStable } from './utils';

// Synthetic seed-demand blockers from the #2003 acceptance fixture, built
// through the API so the normal demo project stays valid.
async function seedDemandFixture(page: Page): Promise<{ year: number; peaOffer: number; peaId: number }> {
  const year = new Date().getFullYear();
  const create = <T extends { id: number }>(path: string, data: Record<string, unknown>) => (
    apiRequest<T>(page, 'POST', path, data)
  );
  const season = await create('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const location = await create('/locations/', { name: 'Testgarten' });
  const field = await create('/fields/', { name: 'Nord', location: location.id });
  const bed = await create('/beds/', { name: 'Testbeet', field: field.id, area_sqm: 100 });
  const crop = (data: Record<string, unknown>) => create('/crops/', { cultivation_types: ['direct_sowing'], ...data });
  const carrot = await crop({ name: 'Karotte', seed_rate_direct_value: 2, seed_rate_direct_unit: 'g_per_lfm' });
  const pea = await crop({
    name: 'Erbse', seed_rate_direct_value: 1, seed_rate_direct_unit: 'seeds_per_plant', thousand_kernel_weight_g: 180,
  });
  const cress = await crop({ name: 'Kresse', seed_rate_direct_value: 2, seed_rate_direct_unit: 'g_per_m2' });
  const lettuce = await crop({ name: 'Salat' });
  for (const [day, plannedCrop, area] of [[1, carrot, null], [2, carrot, null], [3, pea, 2], [4, cress, 2], [5, lettuce, 1]] as const) {
    await create('/planting-plans/', {
      crop: plannedCrop.id, bed: bed.id, season: season.id, cultivation_type: 'direct_sowing',
      planting_date: `${year}-04-0${day}`, area_usage_sqm: area,
    });
  }
  const north = await create('/suppliers/', { name: 'Saatgut Nord' });
  const south = await create('/suppliers/', { name: 'Saatgut Süd mit einem ungewöhnlich langen Firmennamen' });
  const peaOffer = await create('/crop-supplier-data/', { crop: pea.id, supplier_id: north.id });
  await create('/crop-supplier-data/', { crop: cress.id, supplier_id: north.id });
  await create('/crop-supplier-data/', {
    crop: cress.id, supplier_id: south.id, packaging_sizes: [{ size_value: 5, size_unit: 'g' }],
  });
  await page.evaluate(id => localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id)), season.id);
  return { year, peaOffer: peaOffer.id, peaId: pea.id };
}

async function openSeedDemand(page: Page): Promise<void> {
  await page.goto('/app/seed-demand');
  await waitForPageStable(page, /Saatgutbedarf/);
  await expect(page.getByRole('link', { name: 'Karotte', exact: true })).toBeVisible();
}

/** Every column divider runs at one x position from the header through the tallest row. */
async function expectContinuousColumnDividers(table: Locator): Promise<void> {
  const layout = await table.evaluate((element) => Array.from(element.querySelectorAll('tr')).map(row => {
    const rowBox = row.getBoundingClientRect();
    return Array.from(row.children).map(cell => {
      const box = cell.getBoundingClientRect();
      const style = getComputedStyle(cell);
      return {
        right: Math.round(box.right),
        top: Math.round(box.top - rowBox.top),
        heightGap: Math.round(rowBox.height - box.height),
        divider: style.borderInlineEndWidth,
        overflow: cell.scrollWidth - cell.clientWidth,
      };
    });
  }));
  expect(layout.length).toBeGreaterThan(4);
  for (const row of layout) {
    expect(row).toHaveLength(4);
    row.forEach((cell, index) => {
      expect(cell.right, `column ${index} divider position`).toBe(layout[0][index].right);
      expect(cell.top).toBe(0);
      expect(cell.heightGap).toBe(0);
      expect(cell.divider).toBe(index < 3 ? '1px' : '0px');
      expect(cell.overflow, `column ${index} content stays inside its cell`).toBeLessThanOrEqual(1);
    });
  }
}

test.describe('seed demand layout', () => {
  test('desktop grid keeps diagnostics, supplier and packages in their own columns', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `seed-demand-grid-${testInfo.workerIndex}`, { loginAsAdmin: true });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => window.sessionStorage.setItem('copiedSeedDemand', text) },
      });
    });
    const { year, peaOffer, peaId } = await seedDemandFixture(page);
    await openSeedDemand(page);

    const table = page.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveText(['Kultur', 'Gesamtbedarf', 'Lieferant', 'Packungen']);
    const carrot = table.getByRole('row', { name: /^Karotte/ });
    const carrotTotal = carrot.getByRole('cell').nth(1);
    await expect(carrotTotal).toContainText('Beetfläche fehlt');
    await expect(carrotTotal).toContainText('Reihenabstand fehlt');
    await expect(carrotTotal.getByRole('link')).toHaveText([
      `Beetfläche ergänzen · Testbeet · 1.4.${year}`,
      `Beetfläche ergänzen · Testbeet · 2.4.${year}`,
      'Reihenabstand ergänzen',
    ]);
    await expect(carrot.getByRole('cell').nth(2)).toHaveText('+ Lieferant zuordnen');
    const pea = table.getByRole('row', { name: /^Erbse/ });
    await expect(pea.getByRole('cell').nth(1).getByRole('link')).toHaveText([
      'Reihenabstand ergänzen', 'Pflanzabstand ergänzen',
    ]);
    await expect(pea.getByRole('cell').nth(3).getByRole('link')).toHaveText('Packungsgröße ergänzen');
    await expect(table.getByRole('row', { name: /^Salat/ }).getByRole('cell').nth(1)).toContainText('Aussaatmenge fehlt');
    await expect(table).not.toContainText(/Kultur #\d/);
    await expectContinuousColumnDividers(table);

    const cress = table.getByRole('row', { name: /^Kresse/ });
    await expect(cress.getByRole('cell').nth(1)).toHaveText('4,00 g');
    await cress.getByRole('combobox', { name: 'Lieferant' }).click();
    await page.getByRole('option', { name: /^Saatgut Süd/ }).click();
    await expect(cress.getByRole('cell').nth(3)).toHaveText('5 g');
    const supplier = cress.getByRole('combobox', { name: 'Lieferant' });
    await expect(supplier).toHaveText(/^Saatgut Süd/);
    // The long supplier name wraps; it is never cut off with an ellipsis.
    expect(await supplier.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    await expectContinuousColumnDividers(table);
    const path = testInfo.outputPath('seed-demand-1440.png');
    await page.screenshot({ path, fullPage: true, animations: 'disabled' });
    await testInfo.attach('seed-demand-1440', { path, contentType: 'image/png' });

    await cress.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Zeile kopieren' }).click();
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copiedSeedDemand')))
      .toBe('Kresse\t4,00 g\tSaatgut Süd mit einem ungewöhnlich langen Firmennamen\t5 g');

    // The exact-offer link keeps its Cultures deep link but opens the shared editor in place.
    const packageLink = pea.getByRole('link', { name: 'Packungsgröße ergänzen' });
    await expect(packageLink).toHaveAttribute('href', `/app/crops?cropId=${peaId}&offer=${peaOffer}`);
    await packageLink.click();
    const editor = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
    await expect(editor).toHaveAccessibleDescription('Erbse');
    await expect(editor.getByRole('button', { name: 'Schließen', exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    await editor.getByRole('button', { name: 'Packungsgröße hinzufügen', exact: true }).click();
    await editor.getByRole('textbox', { name: 'Menge', exact: true }).fill('100');
    const editorPath = testInfo.outputPath('seed-demand-offer-editor-1440.png');
    await page.screenshot({ path: editorPath, animations: 'disabled' });
    await testInfo.attach('seed-demand-offer-editor-1440', { path: editorPath, contentType: 'image/png' });
    await editor.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    await expect(pea.getByRole('cell').nth(3).getByRole('link')).toHaveCount(0);
    await expect(pea).toBeFocused();
    await carrotTotal.getByRole('link').first().click();
    await expect(page).toHaveURL(/\/app\/planting-plans\?planId=\d+&edit=true&demandField=area_m2/);
    await page.goBack();
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    await expect(carrotTotal.getByRole('link')).toHaveCount(3);

    // The empty entry takes a choice back, and it stays cleared after a reload.
    await supplier.click();
    await expect(page.getByRole('option').first()).toHaveText('Kein Lieferant');
    await page.getByRole('option', { name: 'Kein Lieferant' }).click();
    await expect(supplier).toHaveText('Lieferant auswählen');
    await expect(cress.getByRole('cell').nth(3)).toHaveText('—');
    await page.reload();
    await expect(supplier).toHaveText('Lieferant auswählen');
    await expect(cress.getByRole('cell').nth(3)).toHaveText('—');
  });

  test('Assign supplier opens the shared editor over the phone cards and returns in place', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithDeterministicProject(page, request, `seed-demand-offer-editor-${testInfo.workerIndex}`, { loginAsAdmin: true });
    const { peaId } = await seedDemandFixture(page);
    await openSeedDemand(page);
    const card = (name: string) => page.getByRole('listitem').filter({ has: page.getByRole('link', { name, exact: true }) });
    const editor = page.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
    const cancel = editor.getByRole('button', { name: 'Abbrechen', exact: true });
    const save = editor.getByRole('button', { name: 'Speichern', exact: true });
    const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });

    const assign = card('Karotte').getByRole('link', { name: 'Lieferant zuordnen' });
    await assign.click();
    await expect(editor).toHaveAccessibleDescription('Karotte');
    await expect(editor.getByRole('button', { name: 'Schließen', exact: true })).toHaveCount(0);
    await expectNoHorizontalElementOverflow(editor);
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    const path = testInfo.outputPath('seed-demand-offer-editor-375.png');
    await page.screenshot({ path, animations: 'disabled' });
    await testInfo.attach('seed-demand-offer-editor-375', { path, contentType: 'image/png' });
    await cancel.click();
    await expect(editor).toBeHidden();
    await expect(assign).toBeFocused();

    // Back closes the full-screen editor on phones without leaving Seed demand.
    await assign.click();
    await expect(editor).toBeVisible();
    await page.goBack();
    await expect(editor).toBeHidden();
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    await expect(assign).toBeFocused();

    await assign.click();
    await editor.getByRole('combobox', { name: 'Saatgutlieferant', exact: true }).click();
    await page.getByRole('option', { name: 'Saatgut Nord', exact: true }).click();
    await editor.getByRole('button', { name: 'Packungsgröße hinzufügen', exact: true }).click();
    await editor.getByRole('textbox', { name: 'Menge', exact: true }).fill('10');
    await save.click();
    await expect(editor).toBeHidden();
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    await expect(card('Karotte').getByText('Saatgut Nord', { exact: true })).toBeVisible();
    await expect(card('Karotte').getByRole('link', { name: 'Lieferant zuordnen' })).toHaveCount(0);
    await expect(card('Karotte')).toBeFocused();

    const peaPackage = card('Erbse').getByRole('link', { name: 'Packungsgröße ergänzen' });
    await peaPackage.click();
    await editor.getByRole('button', { name: 'Packungsgröße hinzufügen', exact: true }).click();
    const amount = editor.getByRole('textbox', { name: 'Menge', exact: true });
    await amount.fill('250');
    const editorBounds = await editor.boundingBox();
    await expectNoHorizontalElementOverflow(editor);
    await page.goBack();
    await expect(discard).toBeVisible();
    const cancelDiscard = discard.getByRole('button', { name: 'Weiter bearbeiten', exact: true });
    await expect(cancelDiscard).toBeFocused();
    await cancelDiscard.click();
    await expect(amount).toHaveValue('250');
    await expectNoHorizontalElementOverflow(editor);
    expect(await editor.boundingBox()).toEqual(editorBounds);

    await cancel.click();
    await expect(discard).toBeVisible();
    await page.goBack();
    await expect(discard).toBeHidden();
    await expect(amount).toHaveValue('250');
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(save).toBeInViewport({ ratio: 1 });
    await cancel.click();
    await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page).toHaveURL(/\/app\/seed-demand$/);
    await expect(peaPackage).toBeFocused();
    const pea = await apiRequest<{ supplier_data: { packaging_sizes: unknown[] }[] }>(page, 'GET', `/crops/${peaId}/`);
    expect(pea.supplier_data[0].packaging_sizes).toEqual([]);
    await expectNoHorizontalPageOverflow(page);
  });

  for (const viewport of [
    { key: '320', width: 320, height: 720 },
    { key: '375', width: 375, height: 800 },
    { key: 'landscape', width: 844, height: 390 },
    { key: '600', width: 600, height: 800 },
    { key: '768', width: 768, height: 900 },
    { key: '1024', width: 1024, height: 900 },
  ]) {
    test(`fits at ${viewport.key}`, async ({ page, request }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await loginWithDeterministicProject(page, request, `seed-demand-${viewport.key}-${testInfo.workerIndex}`, { loginAsAdmin: true });
      await seedDemandFixture(page);
      await openSeedDemand(page);
      await page.evaluate(() => document.fonts.ready);
      await expectNoHorizontalPageOverflow(page);

      const compact = viewport.width < 600 || viewport.height <= 500;
      if (compact) {
        await expect(page.getByRole('table')).toHaveCount(0);
        const carrot = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Karotte', exact: true }) });
        await expect(carrot.getByRole('link', { name: /^Beetfläche ergänzen\s· Testbeet/ })).toHaveCount(2);
        await expect(carrot.getByRole('link', { name: 'Reihenabstand ergänzen' })).toBeVisible();
        await expect(carrot.getByRole('link', { name: 'Lieferant zuordnen' })).toBeVisible();
        await expect(page.locator('main button[aria-expanded]')).toHaveCount(0);
        const cress = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Kresse', exact: true }) });
        await expect(cress.getByText('4,00 g', { exact: true })).toBeVisible();
        const supplier = cress.getByRole('combobox', { name: 'Lieferant' });
        await expect(supplier).toHaveText('Lieferant auswählen');
        expect((await supplier.boundingBox())?.width ?? 0).toBeGreaterThan(viewport.width / 2);
        const packages = cress.getByText('Packungen', { exact: true });
        await expect(packages).toHaveCount(0);
        await supplier.click();
        await page.getByRole('option', { name: /^Saatgut Süd/ }).click();
        await expect(packages).toBeVisible();
        await supplier.click();
        await page.getByRole('option', { name: 'Kein Lieferant' }).click();
        await expect(supplier).toHaveText('Lieferant auswählen');
        await expect(packages).toHaveCount(0);
      } else {
        const table = page.getByRole('table');
        await expectContinuousColumnDividers(table);
        // All four columns fit without scrolling the table sideways.
        expect(await table.evaluate(element => element.parentElement!.scrollWidth - element.parentElement!.clientWidth))
          .toBeLessThanOrEqual(1);
      }
      const path = testInfo.outputPath(`seed-demand-${viewport.key}.png`);
      await page.screenshot({ path, fullPage: true, animations: 'disabled' });
      await testInfo.attach(`seed-demand-${viewport.key}`, { path, contentType: 'image/png' });
    });
  }
});
