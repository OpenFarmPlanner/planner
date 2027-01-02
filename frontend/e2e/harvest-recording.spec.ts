import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, waitForPageStable } from './utils';

const create = (page: Page, path: string, data: Record<string, unknown>) => (
  apiRequest<{ id: number }>(page, 'POST', path, data)
);

test('records without an assignment, keeps failed input, and explicitly splits the harvest later', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'record-multiple-harvest-allocations', { loginAsAdmin: true });
  const season = await create(page, '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await create(page, '/locations/', { name: 'Erntehof' });
  const field = await create(page, '/fields/', { name: 'Erntefeld', location: location.id });
  const first = await create(page, '/beds/', { name: 'Nordbeet', field: field.id, area_sqm: 8 });
  const second = await create(page, '/beds/', { name: 'Südbeet', field: field.id, area_sqm: 8 });
  const crop = await create(page, '/crops/', {
    name: 'Test-Zucchini', default_harvest_unit: 'piece', average_harvest_piece_weight_g: 250,
    growth_duration_days: 60, harvest_duration_days: 60, expected_yield: 2, harvest_method: 'per_sqm',
  });
  const plan = (bed: number) => create(page, '/planting-plans/', {
    crop: crop.id, bed, season: season.id, planting_date: '2026-05-05', area_usage_sqm: 6,
  });
  await plan(first.id);

  await page.goto('/app/harvests');
  await expect(page.getByRole('heading', { name: 'Ernten', exact: true })).toBeVisible();
  await expect(page.getByText('Für diesen Zeitraum sind keine Ernten erfasst.')).toBeVisible();
  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const form = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await form.getByRole('combobox', { name: 'Kultur', exact: true }).fill('Test-Zucchini');
  await page.getByRole('option', { name: 'Test-Zucchini', exact: true }).click();
  await form.getByLabel('Erntedatum', { exact: true }).fill('2025-08-02');
  await expect(form.getByText(/gibt es keine passenden Anbaupläne/)).toBeVisible();
  await form.getByLabel('Erntedatum', { exact: true }).fill('2026-08-02');
  await form.getByRole('textbox', { name: 'Erntemenge' }).fill('12');
  await expect(form.getByRole('combobox', { name: 'Einheit' })).toHaveText('Stück');
  await expect(form.getByText('Geschätztes Gewicht · 3 kg')).toBeVisible();
  await expect(form.getByRole('button', { name: 'Anbauplan zuordnen' })).toBeVisible();
  await expect(form.getByText('Nicht zugeordnet')).toBeVisible();
  await expect(form.getByRole('combobox', { name: 'Anbauplan 1' })).toHaveCount(0);

  const endpoint = '**/api/harvests/';
  const offline = (route: import('@playwright/test').Route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 503 }) : route.continue();
  await page.route(endpoint, offline);
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('Deine Eingaben bleiben erhalten.');
  await expect(form.getByRole('textbox', { name: 'Erntemenge' })).toHaveValue('12');
  await page.unroute(endpoint, offline);
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('Nicht zugeordnet')).toBeVisible();

  await plan(second.id);
  await page.getByRole('button', { name: /Ernteaktionen für Test-Zucchini/ }).click();
  await page.getByRole('menuitem', { name: 'Ernte bearbeiten' }).click();
  const edit = page.getByRole('dialog', { name: 'Ernte bearbeiten' });
  await expect(edit.getByText(/Geschätztes Gewicht/)).toBeVisible();
  for (const [index, bed, amount] of [[1, 'Nordbeet', '7'], [2, 'Südbeet', '6']] as const) {
    await edit.getByRole('button', { name: 'Anbauplan zuordnen' }).click();
    await edit.getByRole('combobox', { name: `Anbauplan ${index}`, exact: true }).click();
    await page.getByRole('option', { name: new RegExp(bed) }).click();
    await edit.getByRole('textbox', { name: 'Zugeordnete Menge' }).nth(index - 1).fill(amount);
  }
  await edit.getByRole('button', { name: 'Speichern' }).click();
  await expect(edit.getByRole('alert')).toContainText('Die zugeordneten Mengen überschreiten die Erntemenge.');
  await edit.getByRole('textbox', { name: 'Zugeordnete Menge' }).nth(1).fill('4');
  await expect(edit.getByText(/Übrig 1 Stück/)).toBeVisible();
  await edit.getByRole('button', { name: 'Speichern' }).click();
  await expect(edit).toBeHidden();
  await page.reload();
  await expect(page.getByText('2 zugeordnete Anbaupläne')).toBeVisible();
  await expect(page.getByText('Erfasste Gesamtmenge · 12 Stück')).toBeVisible();
});

test('opens the shared harvest form from readonly carried plan details', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'harvest-from-carried-plan', {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  await page.goto('/app/planting-plans');
  await page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' }).fill('Rhabarber');
  const row = page.locator('[role="row"][data-id]').filter({ hasText: 'Rhabarber' });
  await expect(row.getByRole('button', { name: 'Läuft weiter aus Saison 2024. Planungsdaten schreibgeschützt, Notizen und Fotos bearbeitbar.' })).toBeVisible();
  const id = await row.getAttribute('data-id');
  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  const actualColumn = page.getByRole('checkbox', { name: 'Tatsächliche Ernte' });
  await expect(actualColumn).not.toBeChecked();
  await actualColumn.check();
  await page.keyboard.press('Escape');
  const harvestCell = row.getByRole('gridcell').filter({ hasText: '3,5 kg' });
  await harvestCell.click();
  await expect.poll(() => harvestCell.evaluate(cell => cell.contains(document.activeElement))).toBe(true);
  await expect(page).toHaveURL(/\/app\/planting-plans$/);

  await page.goto(`/app/planting-plans/${id}`);
  await waitForPageStable(page);
  await expect(page.getByRole('button', { name: 'Räumungsdatum ändern' })).toHaveCount(0);
  await page.getByRole('button', { name: /Ernteaktionen für Rhabarber/ }).click();
  await page.getByRole('menuitem', { name: 'Ernte löschen' }).click();
  await page.getByRole('dialog', { name: 'Ernte löschen' }).getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Diesem Anbauplan sind keine Ernten zugeordnet.')).toBeVisible();
  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const form = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await expect(form.getByRole('combobox', { name: 'Kultur', exact: true })).toHaveValue('Rhabarber');
  await expect(form.getByRole('combobox', { name: 'Anbauplan 1' })).toContainText('2024');
  await form.getByLabel('Erntedatum', { exact: true }).fill('2026-05-14');
  await form.getByRole('textbox', { name: 'Erntemenge' }).fill('2');
  await expect(form.getByRole('textbox', { name: 'Zugeordnete Menge' })).toHaveValue('2');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('In dieser Saison zugeordnet · 2 kg')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Räumungsdatum ändern' })).toHaveCount(0);
});

test('shows compact auto-growing harvest notes directly across overview, plan details, and phone viewports', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'harvest-notes-direct-1461', { loginAsAdmin: true });
  const season = await create(page, '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await create(page, '/locations/', { name: 'Notizhof' });
  const field = await create(page, '/fields/', { name: 'Notizfeld', location: location.id });
  const bed = await create(page, '/beds/', { name: 'Notizbeet', field: field.id, area_sqm: 10 });
  const crop = await create(page, '/crops/', {
    name: 'Test-Karotte', default_harvest_unit: 'kg',
    growth_duration_days: 70, harvest_duration_days: 30, expected_yield: 3, harvest_method: 'per_sqm',
  });
  const plan = await create(page, '/planting-plans/', {
    crop: crop.id, bed: bed.id, season: season.id, planting_date: '2026-04-01', area_usage_sqm: 8,
  });

  // 1. Harvests overview: direct single-line Note (optional), no notes-only toggle, empty save works
  await page.goto('/app/harvests');
  await waitForPageStable(page);
  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const addDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  const noteInput = addDialog.getByRole('textbox', { name: 'Notiz (optional)' });
  await expect(noteInput).toBeVisible();
  await expect(noteInput).toHaveValue('');
  await expect(addDialog.getByRole('button', { name: 'Optionale Angaben ergänzen' })).toHaveCount(0);

  await page.evaluate(() => document.fonts.ready);
  const quantityRoot = addDialog.getByRole('textbox', { name: 'Erntemenge' }).locator('..');
  const noteRoot = noteInput.locator('..');
  await expect.poll(async () => {
    const [quantityRootBox, noteRootBox, singleLineNoteBox] = await Promise.all([
      quantityRoot.boundingBox(),
      noteRoot.boundingBox(),
      noteInput.boundingBox(),
    ]);
    if (!quantityRootBox || !noteRootBox || !singleLineNoteBox) return 'missing bounding box';
    if (Math.abs(noteRootBox.height - quantityRootBox.height) > 4) {
      return `height diff ${Math.abs(noteRootBox.height - quantityRootBox.height)}`;
    }
    if (singleLineNoteBox.height > 28) return `single-line height ${singleLineNoteBox.height}`;
    return 'ok';
  }).toBe('ok');

  await addDialog.getByRole('combobox', { name: 'Kultur', exact: true }).fill('Test-Karotte');
  await page.getByRole('option', { name: 'Test-Karotte', exact: true }).click();
  await addDialog.getByLabel('Erntedatum', { exact: true }).fill('2026-07-01');
  await addDialog.getByRole('textbox', { name: 'Erntemenge' }).fill('3,5');
  await expect(addDialog.getByRole('button', { name: 'Anbauplan zuordnen' })).toBeVisible();
  await addDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(addDialog).toBeHidden();
  await expect(page.getByText('3,5 kg', { exact: true })).toBeVisible();

  // 2. Harvests overview: multiline note auto-grows without obscuring Save, persists on Edit reopen
  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const multiDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  const multiNote = multiDialog.getByRole('textbox', { name: 'Notiz (optional)' });
  await multiDialog.getByRole('combobox', { name: 'Kultur', exact: true }).fill('Test-Karotte');
  await page.getByRole('option', { name: 'Test-Karotte', exact: true }).click();
  await multiDialog.getByLabel('Erntedatum', { exact: true }).fill('2026-07-02');
  await multiDialog.getByRole('textbox', { name: 'Erntemenge' }).fill('4');
  await expect(multiDialog.getByRole('button', { name: 'Anbauplan zuordnen' })).toBeVisible();
  await expect(multiNote).toBeVisible();
  let beforeGrowHeight = 0;
  await expect.poll(async () => {
    beforeGrowHeight = (await multiNote.boundingBox())?.height ?? 0;
    return beforeGrowHeight;
  }).toBeGreaterThan(0);
  await multiNote.click();
  await page.keyboard.type('Morgenernte');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Gute Größe');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Direkt gewaschen');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Kühl gelagert');
  await expect(multiDialog).toBeVisible();
  await expect.poll(async () => (await multiNote.boundingBox())?.height ?? 0).toBeGreaterThan(beforeGrowHeight + 40);

  const saveButton = multiDialog.getByRole('button', { name: 'Speichern' });
  await expect.poll(async () => {
    const saveBox = await saveButton.boundingBox();
    if (!saveBox) return 'missing save box';
    return saveBox.y + saveBox.height <= 900 ? 'ok' : `bottom ${saveBox.y + saveBox.height}`;
  }).toBe('ok');
  await saveButton.click();
  await expect(multiDialog).toBeHidden();
  await expect(page.getByText('Morgenernte')).toBeVisible();

  await page.getByRole('button', { name: /Ernteaktionen für Test-Karotte am 0?2\.0?7\.2026/ }).click();
  await page.getByRole('menuitem', { name: 'Ernte bearbeiten' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Ernte bearbeiten' });
  const editNote = editDialog.getByRole('textbox', { name: 'Notiz (optional)' });
  await expect(editNote).toBeVisible();
  await expect(editNote).toHaveValue('Morgenernte\nGute Größe\nDirekt gewaschen\nKühl gelagert');
  await expect(editDialog.getByRole('button', { name: 'Optionale Angaben ergänzen' })).toHaveCount(0);
  // The plan suggestions add this button and move Speichern down.
  await expect(editDialog.getByRole('button', { name: 'Anbauplan zuordnen' })).toBeVisible();
  await editNote.fill('Morgenernte\nAktualisiert');
  await editDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByText('Aktualisiert')).toBeVisible();

  // 3. Planting-plan details entry point: Note (optional) visible directly while harvested area remains reachable
  await page.goto(`/app/planting-plans/${plan.id}`);
  await waitForPageStable(page);
  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const planDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  const planNote = planDialog.getByRole('textbox', { name: 'Notiz (optional)' });
  await expect(planNote).toBeVisible();
  await expect(planDialog.getByRole('button', { name: 'Optionale Angaben ergänzen' })).toBeVisible();
  await planDialog.getByLabel('Erntedatum', { exact: true }).fill('2026-07-03');
  await planDialog.getByRole('textbox', { name: 'Erntemenge' }).fill('2');
  await planDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(planDialog).toBeHidden();
  await expect(page.getByText('2 kg von 2 kg zugeordnet')).toBeVisible();
  await expect(page.getByText('Erste erfasste Ernte am 3.7.2026')).toBeVisible();
  await expect(page.getByText('In dieser Saison zugeordnet · 2 kg')).toBeVisible();

  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const planNoteDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await planNoteDialog.getByLabel('Erntedatum', { exact: true }).fill('2026-07-04');
  await planNoteDialog.getByRole('textbox', { name: 'Erntemenge' }).fill('1,5');
  await planNoteDialog.getByRole('textbox', { name: 'Notiz (optional)' }).fill('Plan-Notiz\nZweite Zeile');
  await planNoteDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(planNoteDialog).toBeHidden();
  await expect(page.getByText('In dieser Saison zugeordnet · 3,5 kg')).toBeVisible();

  await page.getByRole('button', { name: /Ernteaktionen für Test-Karotte am 0?4\.0?7\.2026/ }).click();
  await page.getByRole('menuitem', { name: 'Ernte bearbeiten' }).click();
  const planEditDialog = page.getByRole('dialog', { name: 'Ernte bearbeiten' });
  await expect(planEditDialog.getByRole('textbox', { name: 'Notiz (optional)' })).toHaveValue('Plan-Notiz\nZweite Zeile');
  await planEditDialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(planEditDialog).toBeHidden();

  // 4. Phone portrait (375x800) and landscape (800x375): compact default, auto-grow, Save stays reachable
  for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/app/harvests');
    await waitForPageStable(page);
    await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
    const mobileDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
    const mobileNote = mobileDialog.getByRole('textbox', { name: 'Notiz (optional)' });
    await expect(mobileNote).toBeVisible();
    await expect(mobileDialog.getByRole('button', { name: 'Optionale Angaben ergänzen' })).toHaveCount(0);
    let mobileBeforeHeight = 0;
    await expect.poll(async () => {
      mobileBeforeHeight = (await mobileNote.boundingBox())?.height ?? 0;
      return mobileBeforeHeight;
    }).toBeGreaterThan(0);
    await mobileNote.fill('Zeile 1\nZeile 2\nZeile 3\nZeile 4\nZeile 5\nZeile 6');
    await expect.poll(async () => (await mobileNote.boundingBox())?.height ?? 0).toBeGreaterThan(mobileBeforeHeight + 40);

    const mobileSave = mobileDialog.getByRole('button', { name: 'Speichern' });
    await expect(mobileSave).toBeVisible();
    await expect.poll(async () => {
      const mobileSaveBox = await mobileSave.boundingBox();
      if (!mobileSaveBox) return 'missing save box';
      if (mobileSaveBox.y < 0) return `top ${mobileSaveBox.y}`;
      if (mobileSaveBox.y + mobileSaveBox.height > viewport.height) return `bottom ${mobileSaveBox.y + mobileSaveBox.height}`;
      if (mobileSaveBox.x + mobileSaveBox.width > viewport.width) return `right ${mobileSaveBox.x + mobileSaveBox.width}`;
      return 'ok';
    }).toBe('ok');
    await mobileDialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(mobileDialog).toBeHidden();
  }
});

