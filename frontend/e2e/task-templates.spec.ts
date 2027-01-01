import { test, expect, type Locator } from '@playwright/test';
import de from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import en from '../src/i18n/locales/en/crops.json' with { type: 'json' };
import es from '../src/i18n/locales/es/crops.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/crops.json' with { type: 'json' };
import it from '../src/i18n/locales/it/crops.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/crops.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/crops.json' with { type: 'json' };
import dashboard from '../src/i18n/locales/de/dashboard.json' with { type: 'json' };
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, resetE2EScenario } from './utils';

test.use({ hasTouch: true });

const viewports = [
  { width: 375, height: 800 }, { width: 768, height: 900 }, { width: 1024, height: 900 },
  { width: 1440, height: 900 }, { width: 800, height: 375 },
];

async function expectCompactRow(row: Locator) {
  const size = await row.evaluate(element => ({ outer: element.clientWidth, inner: element.scrollWidth }));
  expect(size.inner - size.outer).toBeLessThanOrEqual(1);
  const action = row.getByRole('button');
  await action.scrollIntoViewIfNeeded();
  await expect(action).toBeInViewport();
  const bounds = (await action.boundingBox())!;
  expect(bounds.width).toBeGreaterThanOrEqual(43);
  expect(bounds.height).toBeGreaterThanOrEqual(43);
}

/** Every package shows its size and price on one line, whatever the width. */
async function expectPackagesOnOneLine(offer: Locator, packagesName: string) {
  const rows = offer.getByRole('list', { name: packagesName }).getByRole('listitem');
  for (let index = 0; index < await rows.count(); index += 1) {
    const [size, price] = await Promise.all([':scope > span:first-child', ':scope > span:last-child']
      .map(async selector => (await rows.nth(index).locator(selector).boundingBox())!));
    expect(Math.abs((size.y + size.height / 2) - (price.y + price.height / 2))).toBeLessThanOrEqual(2);
    expect(price.x).toBeGreaterThanOrEqual(size.x + size.width);
  }
}

test('crop detail lists keep localized values and actions usable at narrow widths and enlarged text', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const scenario = 'crop-detail-list-layout-' + Date.now();
  const taskName = 'Préparer les équipements pour la prochaine intervention et vérifier les instructions';
  const shortTaskName = 'Vérifier le stock';
  const supplierName = 'Cooperativa portuguesa de fornecimento hortícola e variedades tradicionais';
  const product = 'Zeer lange productomschrijving voor regionale groentezaden en bereiding';
  const description = 'Vérifier le matériel et les pièces de rechange.\nNoter le lot et confirmer la date de la prochaine intervention.';
  const notes = 'Lieferung im Frühjahr nach Absprache.\nDe tweede verpakking is beschikbaar op aanvraag.';
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  try {
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Synthetic compact crop details',
      supplier_data_input: [{
        supplier_name_input: supplierName,
        supplier_product_name: product,
        supplier_product_url: 'https://example.org/products/traditional-vegetables-long-localized-description',
        package_currency: 'EUR',
        packaging_sizes: [
          { size_value: 25, size_unit: 'g', price: '4.5' }, { size_value: 2500, size_unit: 'seeds', price: '123456.78' },
          { size_value: 250, size_unit: 'seeds', price: '1.25' }, { size_value: 1000, size_unit: 'seeds', price: '12' },
          { size_value: 10, size_unit: 'seeds', price: '0' },
        ],
        price: 3.5,
        notes,
      }],
    });
    await apiRequest(page, 'POST', '/crop-task-templates/', {
      crop: crop.id, title: taskName, description, reference_event: 'planting', day_offset: -3,
      repeat_interval_days: 7, repeat_until: 'count', repeat_count: 3,
    });
    await apiRequest(page, 'POST', '/crop-task-templates/', {
      crop: crop.id, title: shortTaskName, reference_event: 'planting', day_offset: 0,
    });
    for (const [language, text, titleField] of [
      ['de', de, 'Titel'], ['en', en, 'Title'], ['fr', fr, 'Titre'], ['es', es, 'Título'],
      ['it', it, 'Titolo'], ['pt', pt, 'Título'], ['nl', nl, 'Titel'],
    ] as const) {
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language });
      await page.evaluate(code => {
        localStorage.setItem('ui.language', code);
        localStorage.setItem('ui.language.pendingChoice', code);
      }, language);
      await page.setViewportSize(viewports[0]);
      await page.goto('/app/crops?cropId=' + crop.id);
      const taskSection = page.getByRole('region', { name: text.taskTemplates.title, exact: true });
      const supplierSection = page.getByRole('region', { name: text.supplierData.title, exact: true });
      const task = taskSection.getByRole('listitem').filter({ hasText: taskName });
      const offer = supplierSection.getByRole('listitem').filter({ hasText: supplierName });
      const interval = text.taskTemplates.repeatEvery_other.replace('{{count}}', '7');
      const recurrence = task.getByText(interval, { exact: false });
      await expect(task.getByText(taskName, { exact: true })).toBeVisible();
      await expect(task.getByText(description)).toHaveCSS('white-space', 'pre-wrap');
      await expect(recurrence).toContainText(text.taskTemplates.occurrences_other.replace('{{count}}', '3'));
      const taskRows = taskSection.getByRole('listitem');
      await expect(taskRows).toHaveCount(2);
      await expect(taskRows.first()).toHaveCSS('border-top-width', '0px');
      await expect(taskRows.last()).toHaveCSS('border-top-width', '1px');
      await expect(offer.getByText(supplierName, { exact: true })).toBeVisible();
      await expect(offer.getByText(product, { exact: true })).toBeVisible();
      await expect(offer.getByText(notes)).toHaveCSS('white-space', 'pre-wrap');
      await expect(offer.getByRole('list', { name: text.supplierData.packagesAndPrices }).getByRole('listitem')).toHaveCount(5);
      await expect(offer.getByText('25 g', { exact: false })).toBeVisible();
      await expect(offer.getByText('250 ' + text.detail.packageUnits.seeds, { exact: false })).toBeVisible();
      await expect(offer.getByText(/\((Altdaten|legacy|ancien|anterior|dati precedenti|oud)\)/)).toHaveCount(0);
      const packageSizes = offer.getByRole('list', { name: text.supplierData.packagesAndPrices }).getByRole('listitem');
      await expect(packageSizes.first()).toContainText('10 ' + text.detail.packageUnits.seeds);
      await expect(packageSizes.last()).toContainText('25 g');
      await expect(taskSection.getByRole('button', { name: text.taskTemplates.add, exact: true })).toBeEnabled();
      await expect(supplierSection.getByRole('button', { name: text.supplierData.assign, exact: true })).toBeEnabled();

      for (const viewport of language === 'fr' ? viewports : [viewports[0], viewports[4]]) {
        await page.setViewportSize(viewport);
        await expectCompactRow(task);
        await expectCompactRow(offer);
        await expectPackagesOnOneLine(offer, text.supplierData.packagesAndPrices);
        await expectNoHorizontalPageOverflow(page);
        if (language === 'fr') {
          await task.scrollIntoViewIfNeeded();
          await page.screenshot({ path: testInfo.outputPath('crop-detail-lists-' + viewport.width + '.png'), animations: 'disabled' });
          if (viewport.width === 1440) {
            const title = (await task.getByText(taskName, { exact: true }).boundingBox())!;
            const metadata = (await recurrence.boundingBox())!;
            const action = (await task.getByRole('button').boundingBox())!;
            expect(metadata.x).toBeGreaterThan(title.x + title.width);
            expect(action.x).toBeGreaterThan(metadata.x + metadata.width);
            const productBounds = (await offer.getByText(product, { exact: true }).boundingBox())!;
            const packageBounds = (await offer.getByText('25 g', { exact: false }).boundingBox())!;
            const offerAction = (await offer.getByRole('button').boundingBox())!;
            expect(packageBounds.y).toBeGreaterThanOrEqual(productBounds.y + productBounds.height - 1);
            expect(offerAction.x).toBeGreaterThan(packageBounds.x + packageBounds.width);
          }
        }
      }

      const taskMenuButton = task.getByRole('button');
      await taskMenuButton.focus();
      await page.keyboard.press('Enter');
      const taskEdit = page.getByRole('menuitem', { name: text.taskTemplates.editNamed.replace('{{title}}', taskName), exact: true });
      await expect(taskEdit).toBeFocused();
      await page.keyboard.press('Enter');
      const editor = page.getByRole('dialog', { name: text.taskTemplates.edit, exact: true });
      await expect(editor.getByRole('textbox', { name: titleField, exact: true })).toHaveValue(taskName);
      await page.keyboard.press('Escape');
      await expect(editor).toBeHidden();

      const supplierActions = offer.getByRole('button');
      const supplierEdit = page.getByRole('menuitem', { name: text.supplierData.editNamed.replace('{{supplier}}', supplierName), exact: true });
      const supplierDelete = page.getByRole('menuitem', { name: text.supplierData.deleteNamed.replace('{{supplier}}', supplierName), exact: true });
      for (const viewport of [viewports[4], viewports[0]]) {
        await page.setViewportSize(viewport);
        await supplierActions.tap();
        await expect(supplierEdit).toBeInViewport();
        await expect(supplierDelete).toBeInViewport();
        if (language === 'fr' && viewport.width === 375) {
          await page.screenshot({ path: testInfo.outputPath('supplier-actions-fr.png'), animations: 'disabled' });
        }
        await page.keyboard.press('Escape');
        await expect(supplierActions).toBeFocused();
      }

      if (language === 'pt') {
        const enlargedText = await page.addStyleTag({ content: 'html { font-size: 200%; }' });
        await expectCompactRow(task);
        await expectCompactRow(offer);
        await expectPackagesOnOneLine(offer, text.supplierData.packagesAndPrices);
        await expectNoHorizontalPageOverflow(page);
        await page.screenshot({ path: testInfo.outputPath('crop-detail-lists-200-percent.png'), animations: 'disabled' });
        await enlargedText.evaluate(element => element.remove());
      }
    }
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test('crop details save templates independently and instantiate plan tasks', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `task-template-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Template crop', cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, season: season.id, planting_date: '2026-05-01', cultivation_type: 'direct_sowing',
  });
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await page.getByRole('button', { name: 'Vorlage hinzufügen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vorlage hinzufügen' });
  // Saving an incomplete template names what is missing at the field (#2711).
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  const title = dialog.getByRole('textbox', { name: 'Titel' });
  await expect(title).toBeFocused();
  await expect(title).toHaveAccessibleDescription(dashboard.form.titleRequired);
  await dialog.getByRole('spinbutton', { name: 'Abstand in Tagen' }).fill('5000');
  for (const size of [{ width: 375, height: 800 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    await page.screenshot({ path: testInfo.outputPath(`template-errors-${size.width}.png`) });
  }
  await dialog.getByRole('textbox', { name: 'Titel' }).fill('Beet abdecken');
  await dialog.getByRole('combobox', { name: 'Referenzereignis' }).click();
  await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
  await dialog.getByRole('spinbutton', { name: 'Abstand in Tagen' }).fill('-3');
  for (const size of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    await page.screenshot({ path: testInfo.outputPath(`template-editor-${size.width}.png`), fullPage: true });
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await expect(page.getByText('Beet abdecken', { exact: true })).toBeVisible();
  const tasks = await apiRequest<{ results: { title: string; due_date: string; template: number | null }[] }>(page, 'GET', `/tasks/?planting_plan=${plan.id}`);
  expect(tasks.results.find((task) => task.title === 'Beet abdecken')).toMatchObject({ due_date: '2026-04-28', template: expect.any(Number) });
  await page.getByRole('button', { name: 'Weitere Aktionen — Beet abdecken' }).click();
  await page.getByRole('menuitem', { name: 'Vorlage löschen: Beet abdecken' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Beet abdecken', { exact: true })).not.toBeVisible();
});

test('recurring templates create independently completable occurrences', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, `task-recurrence-${testInfo.workerIndex}`, { loginAsAdmin: true });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Repeat crop', cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, season: season.id, planting_date: '2026-05-01', cultivation_type: 'direct_sowing',
  });
  await page.goto(`/app/crops?cropId=${crop.id}`);
  await page.getByRole('button', { name: 'Vorlage hinzufügen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vorlage hinzufügen' });
  await dialog.getByRole('textbox', { name: 'Titel' }).fill('Gießen');
  await dialog.getByRole('combobox', { name: 'Referenzereignis' }).click();
  await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Wiederholen' }).click();
  await page.getByRole('option', { name: 'Alle … Tage', exact: true }).click();
  await dialog.getByRole('spinbutton', { name: 'Intervall in Tagen' }).fill('5');
  await dialog.getByRole('spinbutton', { name: 'Anzahl Aufgaben' }).fill('3');
  for (const size of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(size);
    if (size.height < 500) {
      await dialog.getByRole('spinbutton', { name: 'Anzahl Aufgaben' }).scrollIntoViewIfNeeded();
      await expect(dialog.getByRole('spinbutton', { name: 'Anzahl Aufgaben' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Speichern' })).toBeVisible();
    }
    await page.screenshot({ path: testInfo.outputPath(`recurring-editor-${size.width}.png`), fullPage: true });
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog).not.toBeVisible();
  type Occurrence = { id: number; title: string; status: string; occurrence_index: number; due_date: string };
  const initial = await apiRequest<{ results: Occurrence[] }>(page, 'GET', `/tasks/?planting_plan=${plan.id}&origin=template`);
  expect(initial.results).toHaveLength(3);
  const first = initial.results.find((task) => task.occurrence_index === 0)!;
  await apiRequest(page, 'PATCH', `/tasks/${first.id}/`, { status: 'completed' });
  await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { planting_date: '2026-06-01' });
  const changed = await apiRequest<{ results: Occurrence[] }>(page, 'GET', `/tasks/?planting_plan=${plan.id}&origin=template`);
  expect(changed.results.map((task) => task.id).sort()).toEqual(initial.results.map((task) => task.id).sort());
  expect(changed.results.find((task) => task.id === first.id)).toMatchObject({ status: 'completed', due_date: '2026-05-01' });
  expect(changed.results.find((task) => task.occurrence_index === 2)).toMatchObject({ status: 'pending', due_date: '2026-06-11' });
});

test('perennial yearly calendar-date templates appear in each future season', async ({ page, request }, testInfo) => {
  const scenario = `task-yearly-${testInfo.workerIndex}-${Date.now()}`;
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  try {
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Brombeere', planning_type: 'perennial', cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'], annual_harvest_window: '07-01/08-31', standing_time_years: 10,
    });
    const nextYear = new Date().getUTCFullYear() + 1;
    const seasonA = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${nextYear}-01-01`, end_date: `${nextYear}-12-31`,
    });
    const seasonB = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${nextYear + 1}-01-01`, end_date: `${nextYear + 1}-12-31`,
    });
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      crop: crop.id, season: seasonA.id, planning_type: 'perennial',
      planting_date: `${nextYear}-01-01`, clearing_date: `${nextYear + 3}-12-31`, cultivation_type: 'pre_cultivation',
    });

    await page.goto(`/app/crops?cropId=${crop.id}`);
    await page.getByRole('button', { name: 'Vorlage hinzufügen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Vorlage hinzufügen' });
    await expect(dialog.getByRole('combobox', { name: 'Wiederholen' })).toHaveText('Jedes Jahr');
    await dialog.getByRole('textbox', { name: 'Titel' }).fill('Winterschnitt');
    await dialog.getByRole('combobox', { name: 'Referenzereignis' }).click();
    await page.getByRole('option', { name: 'Datum im Jahr', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Datum im Jahr' }).fill('15.02.');
    for (const size of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('Winterschnitt', { exact: true })).toBeVisible();
    await expect(page.getByText('Jedes Jahr', { exact: true })).toBeVisible();

    const tasksA = await apiRequest<{ results: { title: string; due_date: string; season: number }[] }>(
      page, 'GET', `/tasks/?planting_plan=${plan.id}&season=${seasonA.id}&across_seasons=true&origin=template`,
    );
    const tasksB = await apiRequest<{ results: { title: string; due_date: string; season: number }[] }>(
      page, 'GET', `/tasks/?planting_plan=${plan.id}&season=${seasonB.id}&across_seasons=true&origin=template`,
    );
    expect(tasksA.results.find((task) => task.title === 'Winterschnitt')).toMatchObject({
      due_date: `${nextYear}-02-15`, season: seasonA.id,
    });
    expect(tasksB.results.find((task) => task.title === 'Winterschnitt')).toMatchObject({
      due_date: `${nextYear + 1}-02-15`, season: seasonB.id,
    });
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test('says that the basic tasks are created automatically, also on a short tap (#3211, #3344)', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'automatic-tasks-hint', { loginAsAdmin: true });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Synthetic crop without templates' });
  await page.goto('/app/crops?cropId=' + crop.id);

  const section = page.getByRole('region', { name: de.taskTemplates.title });
  await expect(section.getByText(de.taskTemplates.empty)).toBeVisible();
  await expect(section.getByRole('button', { name: de.taskTemplates.add })).toBeVisible();
  await expectNoHorizontalPageOverflow(page);

  const hint = section.getByLabel(de.taskTemplates.hint);
  await hint.scrollIntoViewIfNeeded();
  const box = (await hint.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const touch = await page.context().newCDPSession(page);
  // A scroll that starts on the icon opens nothing.
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let step = 1; step <= 8; step += 1) {
    await page.waitForTimeout(16);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 20 }] });
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => page.evaluate(() => document.scrollingElement!.scrollTop)).toBeGreaterThan(0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // A finger rests 30 to 50 ms on a tap.
  await hint.scrollIntoViewIfNeeded();
  const rest = (await hint.boundingBox())!;
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchStart', touchPoints: [{ x: rest.x + rest.width / 2, y: rest.y + rest.height / 2 }],
  });
  await page.waitForTimeout(40);
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.getByRole('tooltip')).toHaveText(de.taskTemplates.hint);
  // Past MUI's own touch and leave delays.
  await page.waitForTimeout(2000);
  await expect(page.getByRole('tooltip')).toBeVisible();

  await page.getByRole('heading', { level: 1 }).tap();
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // The same short tap on another icon: the offline symbol in the topbar.
  await page.context().setOffline(true);
  const offline = page.getByRole('status', { name: /offline|Keine Verbindung/i });
  await offline.tap();
  await expect(page.getByRole('tooltip')).toHaveText((await offline.getAttribute('aria-label'))!);
  await page.getByRole('heading', { level: 1 }).tap();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.context().setOffline(false);
});
