import { expect, test, type Locator } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

const expectDialogFitsViewport = async (dialog: Locator, viewportWidth: number) => {
  const metrics = await dialog.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });
  expect(metrics.left).toBeGreaterThanOrEqual(0);
  expect(metrics.right).toBeLessThanOrEqual(viewportWidth + 1);
  expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
};

test('mobile planting plan dialog shows a planting-date picker button', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'planting-plans-mobile-date-picker', {
    demoProject: true,
    loginAsAdmin: true,
  });
  await page.goto('/app/planting-plans');
  await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();

  await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  await expect(dialog).toBeVisible();

  const dateField = dialog.getByRole('textbox', { name: 'Pflanztermin' });
  // The dialog now also has an Aussaattermin field with its own calendar
  // button right before Pflanztermin's, so scope to the planting-date field.
  const fieldRoot = dateField.locator('xpath=ancestor::div[contains(@class, "MuiFormControl-root")][1]');
  const pickerButton = fieldRoot.getByRole('button', { name: 'Kalender öffnen' });
  await expect(dateField).toBeVisible();
  await expect(pickerButton).toBeVisible();

  const metrics = await pickerButton.evaluate((button) => {
    const buttonRect = button.getBoundingClientRect();
    const fieldRoot = button.closest('.MuiFormControl-root');
    const fieldRect = fieldRoot?.getBoundingClientRect();
    return {
      buttonWidth: buttonRect.width,
      buttonHeight: buttonRect.height,
      fieldWidth: fieldRect?.width ?? 0,
      buttonLeft: buttonRect.left,
      fieldLeft: fieldRect?.left ?? 0,
      buttonRight: buttonRect.right,
      fieldRight: fieldRect?.right ?? 0,
    };
  });
  expect(metrics.buttonWidth).toBeGreaterThanOrEqual(32);
  expect(metrics.buttonHeight).toBeGreaterThanOrEqual(32);
  expect(metrics.buttonLeft).toBeGreaterThanOrEqual(metrics.fieldLeft);
  expect(metrics.buttonRight).toBeLessThanOrEqual(metrics.fieldRight);
  expect(metrics.fieldWidth).toBeGreaterThan(0);
});

test('mobile plan form fills free bed area for blank/max and blocks double-booking (#3310)', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'planting-plans-mobile-area-bed-check', {
    loginAsAdmin: true,
  });
  await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01',
    end_date: '2026-12-31',
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hofgarten' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Nordfeld', location: location.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Beet 1',
    field: field.id,
    area_sqm: 10,
  });
  await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Salat',
    cultivation_type: 'pre_cultivation',
    cultivation_types: ['pre_cultivation'],
    row_spacing_m: 0.4,
    distance_within_row_m: 0.25,
    propagation_duration_days: 21,
    growth_duration_days: 40,
    harvest_duration_days: 20,
    seed_rate_pre_cultivation_value: 2,
    seed_rate_pre_cultivation_unit: 'seeds_per_plant',
    thousand_kernel_weight_g: 1.5,
  });

  await page.goto('/app/planting-plans');
  await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();

  // 1. Free 10 m² bed + blank Area -> saves with 10 m².
  await page.getByRole('button', { name: /Anbauplan (hinzufügen|erstellen)/ }).first().click();
  const createDialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  await expect(createDialog).toBeVisible();
  await createDialog.getByRole('combobox', { name: /Kultur/ }).click();
  await page.getByRole('option', { name: 'Salat' }).click();
  await createDialog.getByRole('combobox', { name: 'Beet' }).click();
  await page.getByRole('option', { name: /^Nordfeld \| Beet 1/ }).click();
  await createDialog.getByRole('textbox', { name: 'Pflanztermin', exact: true }).fill('10.05.2026');
  const firstCreated = page.waitForResponse(
    (res) => res.url().endsWith('/api/planting-plans/') && res.request().method() === 'POST',
  );
  await createDialog.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  const firstPlan = await (await firstCreated).json();
  expect(Number(firstPlan.area_usage_sqm)).toBe(10);
  await expect(createDialog).toBeHidden();
  await expect(page.getByText(/Maximal verfügbare Fläche übernommen:\s*10,00\s*m²/)).toBeVisible();

  // Seed Demand sees the saved area and reports an amount (not missing area).
  const seedDemand = await apiRequest<{
    results?: Array<{ crop_name?: string; required_amount_value?: number | null; calculation_blockers?: string[] }>;
  }>(page, 'GET', '/seed-demand/');
  const salatRow = (seedDemand.results ?? []).find((row) => row.crop_name === 'Salat');
  expect(salatRow).toBeDefined();
  expect(salatRow?.required_amount_value).toBeGreaterThan(0);
  expect(salatRow?.calculation_blockers ?? []).not.toContain('missing_area');
  expect(salatRow?.calculation_blockers ?? []).not.toContain('missing_plant_quantity');

  // 2. Same full bed in the same period -> AreaValidationDialog blocks save and keeps user entries.
  await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
  await expect(createDialog).toBeVisible();
  await createDialog.getByRole('combobox', { name: /Kultur/ }).click();
  await page.getByRole('option', { name: 'Salat' }).click();
  await createDialog.getByRole('combobox', { name: 'Beet' }).click();
  await page.getByRole('option', { name: /^Nordfeld \| Beet 1/ }).click();
  await createDialog.getByRole('textbox', { name: 'Pflanztermin', exact: true }).fill('15.05.2026');
  await createDialog.getByRole('textbox', { name: 'Notizen' }).fill('Zweiter Satz');
  await createDialog.getByRole('button', { name: 'Hinzufügen', exact: true }).click();

  const fullDialog = page.getByRole('dialog', {
    name: 'Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.',
  });
  await expect(fullDialog).toBeVisible();
  await expectDialogFitsViewport(fullDialog, 375);
  await expect(fullDialog.getByText(/Beetfläche:\s*10,00\s*m²/)).toBeVisible();
  await expect(fullDialog.getByText(/Bereits belegt:\s*10,00\s*m²/)).toBeVisible();
  await expect(fullDialog.getByRole('listitem')).toHaveText(/^Salat · 10\.5\.2026 – \d+\.\d+\.2026$/);

  // Nothing was saved.
  const plansAfterBlock = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', `/planting-plans/?bed=${bed.id}`);
  expect(plansAfterBlock.results).toHaveLength(1);

  // Cancel closes only the capacity dialog and preserves all entries in the phone form.
  await fullDialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(fullDialog).toBeHidden();
  await expect(createDialog).toBeVisible();
  await expect(createDialog.getByRole('textbox', { name: 'Pflanztermin', exact: true })).toHaveValue('15.05.2026');
  await expect(createDialog.getByRole('textbox', { name: 'Notizen' })).toHaveValue('Zweiter Satz');
  await createDialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(createDialog).toBeHidden();

  // 3. Edit the first plan to 6 m² -> 4 m² remains free.
  await page.locator(`[data-mobile-card-id="${firstPlan.id}"]`).getByRole('button', { name: /^Aktionen/ }).click();
  await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  const editDialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole('textbox', { name: /Fläche/ }).fill('6');
  const firstUpdated = page.waitForResponse(
    (res) => res.url().includes(`/api/planting-plans/${firstPlan.id}/`) && ['PUT', 'PATCH'].includes(res.request().method()),
  );
  await editDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect(Number((await (await firstUpdated).json()).area_usage_sqm)).toBe(6);
  await expect(editDialog).toBeHidden();

  // 4. Partly occupied bed (4 m² free): explicit 7 m² shows remaining-limit dialog; confirming saves 4 m².
  await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
  await expect(createDialog).toBeVisible();
  await createDialog.getByRole('combobox', { name: /Kultur/ }).click();
  await page.getByRole('option', { name: 'Salat' }).click();
  await createDialog.getByRole('combobox', { name: 'Beet' }).click();
  await page.getByRole('option', { name: /^Nordfeld \| Beet 1/ }).click();
  await createDialog.getByRole('textbox', { name: 'Pflanztermin', exact: true }).fill('15.05.2026');
  await createDialog.getByRole('textbox', { name: /Fläche/ }).fill('7');
  await createDialog.getByRole('button', { name: 'Hinzufügen', exact: true }).click();

  const remainingDialog = page.getByRole('dialog', {
    name: 'Die angegebene Fläche überschreitet die verfügbare Restfläche dieses Beets.',
  });
  await expect(remainingDialog).toBeVisible();
  await expectDialogFitsViewport(remainingDialog, 375);
  await expect(remainingDialog.getByText(/Verfügbare Restfläche:\s*4,00\s*m²/)).toBeVisible();
  await expect(remainingDialog.getByRole('listitem')).toHaveText(/^Salat · 10\.5\.2026 – /);

  const secondCreated = page.waitForResponse(
    (res) => res.url().endsWith('/api/planting-plans/') && res.request().method() === 'POST',
  );
  await remainingDialog.getByRole('button', { name: 'Restfläche übernehmen', exact: true }).click();
  const secondPlan = await (await secondCreated).json();
  expect(Number(secondPlan.area_usage_sqm)).toBe(4);
  await expect(remainingDialog).toBeHidden();
  await expect(createDialog).toBeHidden();

  // 5. Delete second plan and edit first plan with 'max' -> reclaims the full 10 m² (excluding itself).
  await apiRequest(page, 'DELETE', `/planting-plans/${secondPlan.id}/`);
  await page.reload();
  await page.locator(`[data-mobile-card-id="${firstPlan.id}"]`).getByRole('button', { name: /^Aktionen/ }).click();
  await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  await expect(editDialog).toBeVisible();
  await editDialog.getByRole('textbox', { name: /Fläche/ }).fill('max');
  const maxUpdated = page.waitForResponse(
    (res) => res.url().includes(`/api/planting-plans/${firstPlan.id}/`) && ['PUT', 'PATCH'].includes(res.request().method()),
  );
  await editDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect(Number((await (await maxUpdated).json()).area_usage_sqm)).toBe(10);
  await expect(editDialog).toBeHidden();
});

test('mobile plan form saves a note on an overbooked bed (#3452)', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'planting-plans-mobile-overbooked-note', {
    loginAsAdmin: true,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hofgarten' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Nordfeld', location: location.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', { name: 'Beet 1', field: field.id, area_sqm: 10 });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Salat',
    cultivation_type: 'pre_cultivation',
    cultivation_types: ['pre_cultivation'],
    row_spacing_m: 0.4,
    distance_within_row_m: 0.25,
    propagation_duration_days: 21,
    growth_duration_days: 40,
    harvest_duration_days: 20,
  });
  // The API accepts the double booking, as the phone form of v1.366.0 did.
  const createPlan = () => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, bed: bed.id, season: season.id, planting_date: '2026-05-10', cultivation_type: 'pre_cultivation',
    area_input_value: 10, area_input_unit: 'M2',
  });
  const plan = await createPlan();
  await createPlan();

  await page.goto('/app/planting-plans');
  await page.locator(`[data-mobile-card-id="${plan.id}"]`).getByRole('button', { name: /^Aktionen/ }).click();
  await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  const editDialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
  await editDialog.getByRole('textbox', { name: 'Notizen' }).fill('Mulch ausbringen');
  const updated = page.waitForResponse(
    (res) => res.url().includes(`/api/planting-plans/${plan.id}/`) && ['PUT', 'PATCH'].includes(res.request().method()),
  );
  await editDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  const saved = await (await updated).json();
  expect(saved.notes).toBe('Mulch ausbringen');
  expect(Number(saved.area_usage_sqm)).toBe(10);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('mobile plan form selects the chosen crop\'s cultivation type (#3311)', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'planting-plans-mobile-cultivation-default', {
    loginAsAdmin: true,
  });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hofgarten' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Nordfeld', location: location.id });
  await apiRequest(page, 'POST', '/beds/', { name: 'Beet 1', field: field.id, area_sqm: 10 });
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Karotte',
    cultivation_type: 'direct_sowing',
    cultivation_types: ['direct_sowing'],
    row_spacing_m: 0.3,
    distance_within_row_m: 0.03,
    growth_duration_days: 90,
    seed_rate_direct_value: 0.5,
    seed_rate_direct_unit: 'g_per_m2',
  });
  // A variety that leaves the cultivation type to its Kultur.
  const variety = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Karotte', variety: 'Nantaise' });

  await page.goto('/app/planting-plans');
  await page.getByRole('button', { name: /Anbauplan (hinzufügen|erstellen)/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  const type = dialog.getByRole('combobox', { name: 'Anbauart' });
  const sowingDate = dialog.getByRole('textbox', { name: 'Aussaattermin' });
  await expect(dialog.getByRole('textbox', { name: 'Pflanztermin' })).toBeVisible();
  await expect(type).not.toContainText(/Direktsaat|Pflanzung/);
  await expect(dialog.getByText(/keine Anzuchtdauer/)).toHaveCount(0);

  await dialog.getByRole('combobox', { name: /Kultur/ }).click();
  await page.getByRole('option', { name: /Nantaise/ }).click();
  await expect(type).toContainText('Direktsaat');
  await expect(sowingDate).toBeEnabled();
  await dialog.getByRole('combobox', { name: 'Beet' }).click();
  await page.getByRole('option', { name: /^Nordfeld \| Beet 1/ }).click();
  await sowingDate.fill('10.04.2026');
  const created = page.waitForResponse(
    (res) => res.url().endsWith('/api/planting-plans/') && res.request().method() === 'POST',
  );
  await dialog.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  expect((await (await created).json()).cultivation_type).toBe('direct_sowing');
  await expect(dialog).toBeHidden();

  const seedDemand = await apiRequest<{
    results: Array<{ required_amount_value: number | null; calculation_blockers?: string[] }>;
  }>(page, 'GET', '/seed-demand/');
  expect(seedDemand.results).toHaveLength(1);
  expect(seedDemand.results[0].required_amount_value).toBeGreaterThan(0);
  expect(seedDemand.results[0].calculation_blockers ?? []).toEqual([]);

  // Opened from the crop ("Anbauplan hinzufügen").
  await page.goto(`/app/planting-plans?cropId=${variety.id}`);
  await expect(type).toContainText('Direktsaat');
  await expect(sowingDate).toBeEnabled();
});

test('mobile plan form saves a note of a plan with only an actual date (#3486)', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'planting-plans-mobile-actual-only', {
    loginAsAdmin: true,
  });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hofgarten' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Nordfeld', location: location.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', { name: 'Beet 1', field: field.id, area_sqm: 10 });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Karotte', cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
    growth_duration_days: 90, harvest_duration_days: 20,
  });
  // 1 January has been reached on every day of its year.
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: null, actual_sowing_date: `${year}-01-01`, area_input_value: 2, area_input_unit: 'M2',
  });

  await page.goto('/app/planting-plans');
  await page.locator(`[data-mobile-card-id="${plan.id}"]`).getByRole('button', { name: /^Aktionen/ }).click();
  await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  const editDialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
  await editDialog.getByRole('textbox', { name: 'Notizen' }).fill('Mulch ausbringen');
  const updated = page.waitForResponse(
    (res) => res.url().includes(`/api/planting-plans/${plan.id}/`) && ['PUT', 'PATCH'].includes(res.request().method()),
  );
  await editDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect(await (await updated).json()).toMatchObject({
    notes: 'Mulch ausbringen', planting_date: null, actual_sowing_date: `${year}-01-01`,
  });
  await expect(editDialog).toBeHidden();
});
