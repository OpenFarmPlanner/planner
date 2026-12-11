import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

test.use({ serviceWorkers: 'block' });

const create = <T = { id: number }>(page: Page, path: string, data: Record<string, unknown>) => (
  apiRequest<T>(page, 'POST', path, data)
);

async function ensureSeasonActive(page: Page, label: string) {
  const switcher = page.getByRole('button', { name: 'Aktive Saison wechseln' });
  await expect(switcher).toBeVisible();
  await expect(switcher).not.toContainText('–');
  if (!(await switcher.textContent())?.includes(label)) {
    await switcher.click();
    await page.getByRole('menuitem', { name: new RegExp(label) }).click();
    await expect(switcher).toContainText(label);
  }
}

// Focus + Enter like the other row-menu specs: the hover-revealed button can
// lose its hover state while a click scrolls it into view.
async function openRowMenu(page: Page, row: Locator) {
  await row.hover();
  const button = row.getByRole('button', { name: 'Aktionen', exact: true });
  await button.focus();
  await button.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
}

test('desktop planting-plan row menu records harvests and crop losses for annual, crop-less, and continuing perennial plans', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-context-records-desktop', { loginAsAdmin: true });

  const season2025 = await create(page, '/seasons/', { start_date: '2025-01-01', end_date: '2025-12-31' });
  const season2026 = await create(page, '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await create(page, '/locations/', { name: 'Nordhof' });
  const field = await create(page, '/fields/', { name: 'Acker West', location: location.id, width_m: 12, length_m: 20 });
  const bed = await create(page, '/beds/', { name: 'Beet 1', field: field.id, width_m: 1.2, length_m: 10 });

  const zucchini = await create(page, '/crops/', {
    name: 'Zucchini',
    variety: 'Black Beauty',
    growth_duration_days: 50,
    harvest_duration_days: 40,
    default_harvest_unit: 'piece',
    average_harvest_piece_weight_g: 250,
  });
  const strawberry = await create(page, '/crops/', {
    name: 'Erdbeere',
    life_cycle: 'perennial',
    standing_time_years: 3,
    growth_duration_days: 60,
    harvest_duration_days: 30,
    default_harvest_unit: 'kg',
  });

  const annualPlan = await create(page, '/planting-plans/', {
    crop: zucchini.id,
    bed: bed.id,
    season: season2026.id,
    planting_date: '2026-05-01',
    area_input_value: 4,
    area_input_unit: 'M2',
  });
  const noCropPlan = await create(page, '/planting-plans/', {
    crop: null,
    bed: bed.id,
    season: season2026.id,
    planting_date: '2026-05-10',
    area_input_value: 2,
    area_input_unit: 'M2',
  });
  const perennialPlan = await create(page, '/planting-plans/', {
    crop: strawberry.id,
    bed: bed.id,
    season: season2025.id,
    planting_date: '2025-04-01',
    area_input_value: 3,
    area_input_unit: 'M2',
  });

  await page.goto('/app/planting-plans');
  await ensureSeasonActive(page, '2026');

  // Enable optional summary columns
  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Tatsächliche Ernte', exact: true }).check();
  await page.getByRole('checkbox', { name: 'Ausfälle', exact: true }).check();
  await page.keyboard.press('Escape');

  // Filter to verify search filter is preserved across saves
  const searchbox = page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' });
  await searchbox.fill('Zucchini');

  const annualRow = page.locator(`[role="row"][data-id="${annualPlan.id}"]`);
  await expect(annualRow).toBeVisible();
  await expect(annualRow.locator('[data-field="actual_harvest"]')).toHaveText('—');
  await expect(annualRow.locator('[data-field="crop_loss_count"]')).toHaveText('—');

  await openRowMenu(page, annualRow);
  const menu = page.getByRole('menu');
  const labels = await menu.getByRole('menuitem').allTextContents();
  const detailsIdx = labels.findIndex(text => text.includes('Anbauplan-Details'));
  const harvestIdx = labels.findIndex(text => text.includes('Ernte erfassen'));
  const lossIdx = labels.findIndex(text => text.includes('Ausfall erfassen'));
  const createIdx = labels.findIndex(text => text.includes('Anbauplan erstellen'));
  expect(detailsIdx).toBeGreaterThanOrEqual(0);
  expect(harvestIdx).toBeGreaterThan(detailsIdx);
  expect(lossIdx).toBe(harvestIdx + 1);
  expect(createIdx).toBeGreaterThan(lossIdx);

  // Record harvest directly from row menu
  await menu.getByRole('menuitem', { name: 'Ernte erfassen' }).click();
  await expect(page).toHaveURL(/\/app\/planting-plans/);
  await expect(annualRow).not.toHaveClass(/MuiDataGrid-row--editing/);

  const harvestDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await expect(harvestDialog.getByTestId('harvest-plan-context')).toContainText('Zucchini');
  await expect(harvestDialog.getByTestId('harvest-plan-context')).toContainText('Beet 1');
  const quantityInput = harvestDialog.getByRole('textbox', { name: 'Erntemenge' });
  await expect(quantityInput).toBeFocused();
  await expect(harvestDialog.getByRole('combobox', { name: 'Einheit' })).toHaveText('Stück');

  await quantityInput.fill('6');
  await harvestDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(harvestDialog).toBeHidden();
  await expect(searchbox).toHaveValue('Zucchini');
  await expect(annualRow.locator('[data-field="actual_harvest"]')).toHaveText('6 Stück');

  // Clear search to test crop-less plan and continuing perennial
  await searchbox.fill('');

  // Crop-less plan: harvest disabled with clear reason, loss enabled
  const noCropRow = page.locator(`[role="row"][data-id="${noCropPlan.id}"]`);
  await expect(noCropRow).toBeVisible();
  await openRowMenu(page, noCropRow);
  const noCropMenu = page.getByRole('menu');
  const disabledHarvest = noCropMenu.getByRole('menuitem', { name: 'Ernte erfassen' });
  await expect(disabledHarvest).toHaveAttribute('aria-disabled', 'true');
  await expect(disabledHarvest).toHaveAttribute('aria-description', 'Die Kultur fehlt oder wurde gelöscht.');

  await noCropMenu.getByRole('menuitem', { name: 'Ausfall erfassen' }).click();
  const lossDialog = page.getByRole('dialog', { name: 'Ausfall erfassen' });
  await expect(lossDialog.getByTestId('crop-loss-plan-context')).toContainText('Beet 1');

  // Cancel performs no write
  await lossDialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(lossDialog).toBeHidden();
  await expect(noCropRow.locator('[data-field="crop_loss_count"]')).toHaveText('—');

  // Reopen, fail once to confirm input retention, then save
  await openRowMenu(page, noCropRow);
  await page.getByRole('menuitem', { name: 'Ausfall erfassen' }).click();
  await lossDialog.getByRole('combobox', { name: 'Ursache' }).click();
  await page.getByRole('option', { name: 'Frost', exact: true }).click();
  const noteField = lossDialog.getByRole('textbox', { name: 'Notiz (optional)' });
  await noteField.fill('Spätfrost am Beetrand');

  const failOnce = (route: Route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 503 }) : route.continue();
  await page.route('**/api/crop-losses/', failOnce);
  await lossDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(lossDialog.getByRole('alert')).toContainText('Der Ausfall konnte nicht gespeichert werden.');
  await expect(noteField).toHaveValue('Spätfrost am Beetrand');
  await page.unroute('**/api/crop-losses/', failOnce);

  await lossDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(lossDialog).toBeHidden();
  await expect(noCropRow.locator('[data-field="crop_loss_count"]')).toHaveText('1 Ausfall');

  // Continuing perennial (carried over from 2025 into 2026): both harvest and loss work in 2026
  const perennialRow = page.locator(`[role="row"][data-id="${perennialPlan.id}"]`);
  await expect(perennialRow).toBeVisible();
  await openRowMenu(page, perennialRow);
  const perennialMenu = page.getByRole('menu');
  const pLabels = await perennialMenu.getByRole('menuitem').allTextContents();
  expect(pLabels.findIndex(text => text.includes('Ernte erfassen')))
    .toBeGreaterThan(pLabels.findIndex(text => text.includes('In ursprünglicher Saison öffnen')));
  await perennialMenu.getByRole('menuitem', { name: 'Ernte erfassen' }).click();
  const pHarvest = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await expect(pHarvest.getByRole('textbox', { name: 'Erntemenge' })).toBeFocused();
  await pHarvest.getByRole('textbox', { name: 'Erntemenge' }).fill('4,5');
  await pHarvest.getByRole('button', { name: 'Speichern' }).click();
  await expect(pHarvest).toBeHidden();
  await expect(perennialRow.locator('[data-field="actual_harvest"]')).toHaveText('4,5 kg');

  // Origin plan ownership and planned date remain unchanged
  const verifiedOrigin = await apiRequest<{ season: number; planting_date: string }>(
    page, 'GET', `/planting-plans/${perennialPlan.id}/?all_seasons=true`,
  );
  expect(verifiedOrigin.season).toBe(season2025.id);
  expect(verifiedOrigin.planting_date).toBe('2025-04-01');
});

test('mobile card menu records harvest and crop loss without navigating to details and refreshes card summary', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 375, height: 800 });
  await loginWithDeterministicProject(page, request, 'plan-context-records-mobile', { loginAsAdmin: true });

  const season = await create(page, '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await create(page, '/locations/', { name: 'Südhof' });
  const field = await create(page, '/fields/', { name: 'Feld 1', location: location.id });
  const bed = await create(page, '/beds/', { name: 'Beet A', field: field.id, width_m: 1.2, length_m: 10 });
  const crop = await create(page, '/crops/', {
    name: 'Salat',
    variety: 'Kopfsalat',
    growth_duration_days: 45,
    default_harvest_unit: 'piece',
  });
  await create(page, '/planting-plans/', {
    crop: crop.id,
    bed: bed.id,
    season: season.id,
    planting_date: '2026-04-15',
    area_input_value: 3,
    area_input_unit: 'M2',
  });

  await page.goto('/app/planting-plans');
  const actionsBtn = page.getByRole('button', { name: /Aktionen für Anbauplan Salat/ });
  await expect(actionsBtn).toBeVisible();
  await actionsBtn.click();

  const menu = page.getByRole('menu');
  const items = await menu.getByRole('menuitem').allTextContents();
  expect(items.findIndex(text => text.includes('Ernte erfassen')))
    .toBeGreaterThan(items.findIndex(text => text.includes('Anbauplan-Details')));
  expect(items.findIndex(text => text.includes('Ausfall erfassen')))
    .toBeLessThan(items.findIndex(text => text.includes('Bearbeiten')));

  await menu.getByRole('menuitem', { name: 'Ernte erfassen' }).click();
  await expect(page).toHaveURL(/\/app\/planting-plans$/);

  const harvestDialog = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await expect(harvestDialog.getByTestId('harvest-plan-context')).toContainText('Salat (Kopfsalat)');
  const qty = harvestDialog.getByRole('textbox', { name: 'Erntemenge' });
  await expect(qty).toBeFocused();
  await expect(qty).toHaveAttribute('inputmode', 'decimal');
  await qty.fill('10');
  await harvestDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(harvestDialog).toBeHidden();

  // Record crop loss from same mobile card menu
  await actionsBtn.click();
  await page.getByRole('menuitem', { name: 'Ausfall erfassen' }).click();
  await expect(page).toHaveURL(/\/app\/planting-plans$/);
  const lossDialog = page.getByRole('dialog', { name: 'Ausfall erfassen' });
  await expect(lossDialog.getByTestId('crop-loss-plan-context')).toContainText('Salat (Kopfsalat)');
  await lossDialog.getByRole('combobox', { name: 'Ursache' }).click();
  await page.getByRole('option', { name: 'Schädlinge', exact: true }).click();

  // Hold the list refresh so the check below sees the list while it reloads:
  // it must stay in place rather than move below a loading placeholder.
  let releaseReload = () => {};
  const reloadHeld = new Promise<void>(resolve => { releaseReload = resolve; });
  let reloadRequested = false;
  await page.route(/\/api\/planting-plans\/(?:\?.*)?$/, async (route: Route) => {
    if (route.request().method() === 'GET') {
      reloadRequested = true;
      await reloadHeld;
    }
    await route.fallback();
  });
  const card = page.locator('[data-mobile-card-id]');
  const cardTop = (await card.boundingBox())?.y;
  await lossDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(lossDialog).toBeHidden();
  await expect.poll(() => reloadRequested).toBe(true);
  await expect(page.getByText('Anbaupläne werden geladen…')).toHaveCount(0);
  expect((await card.boundingBox())?.y).toBe(cardTop);
  releaseReload();
  await page.unrouteAll({ behavior: 'wait' });

  // Expand card details and verify refreshed harvest total and loss count
  const detailsToggle = page.getByRole('button', { name: 'Details anzeigen' });
  await detailsToggle.click();
  await expect(page.getByRole('button', { name: 'Details ausblenden' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('10 Stück')).toBeVisible();
  await expect(page.getByText('1 Ausfall')).toBeVisible();
});

test('Graphic records crop loss from continuing individual plant (keyboard & opt-in count) and row layout without altering markers or planned counts', async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-context-records-graphic', { loginAsAdmin: true });

  const season2025 = await create(page, '/seasons/', { start_date: '2025-01-01', end_date: '2025-12-31' });
  const season2026 = await create(page, '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await create(page, '/locations/', { name: 'Grafik-Hof' });
  const field = await create(page, '/fields/', {
    name: 'Obstfeld',
    location: location.id,
    width_m: 10,
    length_m: 10,
  });
  const bed = await create(page, '/beds/', {
    name: 'Reihenbeet',
    field: field.id,
    width_m: 2,
    length_m: 5,
  });

  const apple = await create(page, '/crops/', {
    name: 'Apfelbaum',
    variety: 'Topaz',
    life_cycle: 'perennial',
    standing_time_years: 10,
    growth_duration_days: 90,
    estimated_canopy_diameter_m: 2,
  });
  const carrot = await create(page, '/crops/', {
    name: 'Möhre',
    cultivation_type: 'direct_sowing',
    growth_duration_days: 340,
    harvest_duration_days: 25,
    row_spacing_m: 0.25,
    distance_within_row_m: 0.1,
  });

  // Continuing perennial individual plant plan originating in 2025, carried over into 2026
  await create(page, '/planting-plans/', {
    crop: apple.id,
    parcel: field.id,
    season: season2025.id,
    planting_date: '2025-03-15',
    placement_mode: 'individual_parcel',
    individual_positions: [
      { x_m: 6, y_m: 3 },
      { x_m: 8, y_m: 3 },
    ],
    individual_count: 2,
  });

  // Placed row crop layout in 2026 on bed
  await create(page, '/planting-plans/', {
    crop: carrot.id,
    bed: bed.id,
    season: season2026.id,
    planting_date: '2026-01-01',
    cultivation_type: 'direct_sowing',
    layout: {
      kind: 'rows',
      x_m: 0.2,
      y_m: 0.3,
      width_m: 1.2,
      length_m: 3,
      direction: 'along_length',
    },
  });

  await page.goto('/app/graphic-planning');
  await ensureSeasonActive(page, '2026');

  // Select our location (project already has a default location alongside Grafik-Hof)
  const locationPicker = page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ });
  await expect(locationPicker).toBeVisible();
  await locationPicker.click();
  await page.getByRole('option', { name: 'Grafik-Hof', exact: true }).click();

  // 1) Continuing individual plant via keyboard focus + Shift+F10 context menu
  const plantTarget = page.getByRole('button', { name: 'Apfelbaum (Topaz) · Pflanze 1 von 2' });
  await expect(plantTarget).toBeAttached();
  await plantTarget.focus();
  await plantTarget.press('Enter');

  const inspector = page.getByTestId('graphical-object-preview');
  await expect(inspector).toContainText('Apfelbaum (Topaz)');
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('2 von 2 positioniert');

  // Keyboard context menu on plant target
  await plantTarget.focus();
  await plantTarget.press('Shift+F10');
  const plantMenu = page.getByRole('menu', { name: 'Apfelbaum (Topaz)' });
  await expect(plantMenu.getByRole('menuitem', { name: 'Ausfall erfassen' })).toBeVisible();
  await plantMenu.getByRole('menuitem', { name: 'Ausfall erfassen' }).click();

  const lossDialog = page.getByRole('dialog', { name: 'Ausfall erfassen' });
  await expect(lossDialog.getByTestId('crop-loss-plan-context')).toContainText('Apfelbaum (Topaz)');
  await expect(lossDialog.getByTestId('crop-loss-plan-context')).toContainText('Obstfeld');

  // Opt-in selected plant count is NOT prefilled until explicitly confirmed
  const extentInput = lossDialog.getByRole('textbox', { name: 'Ausmaß (optional)' });
  await expect(extentInput).toHaveValue('');
  await lossDialog.getByRole('button', { name: '1 ausgewählte Pflanze als Ausmaß übernehmen' }).click();
  await expect(extentInput).toHaveValue('1');
  await expect(lossDialog.getByRole('combobox', { name: 'Einheit' })).toHaveText('Pflanzen');

  // Cancel leaves data and markers untouched and returns focus to the canvas plant target
  await lossDialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(lossDialog).toBeHidden();
  await expect(plantTarget).toBeFocused();

  // Reopen inspector via Enter, then open via inspector three-dot menu, test error recovery, and save
  await plantTarget.press('Enter');
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('2 von 2 positioniert');
  await inspector.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Ausfall erfassen' }).click();
  await lossDialog.getByRole('combobox', { name: 'Ursache' }).click();
  await page.getByRole('option', { name: 'Frost', exact: true }).click();
  await lossDialog.getByRole('button', { name: '1 ausgewählte Pflanze als Ausmaß übernehmen' }).click();

  const failOnce = (route: Route) => route.request().method() === 'POST'
    ? route.fulfill({ status: 503 }) : route.continue();
  await page.route('**/api/crop-losses/', failOnce);
  await lossDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(lossDialog.getByRole('alert')).toContainText('Der Ausfall konnte nicht gespeichert werden.');
  await expect(extentInput).toHaveValue('1');
  await page.unroute('**/api/crop-losses/', failOnce);

  await lossDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(lossDialog).toBeHidden();

  // Refreshed in place: loss count shown, plant markers & count untouched!
  await expect(inspector.getByText('1 Ausfall')).toBeVisible();
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('2 von 2 positioniert');

  // 2) Placed row layout: select bed -> select exact crop layout -> three-dot menu -> Record loss
  const bedTarget = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await bedTarget.focus();
  await bedTarget.press('Enter');
  await expect(inspector).toContainText('Reihenbeet');
  await inspector.getByRole('button', { name: /Möhre/ }).click();
  await expect(inspector).toContainText('Möhre');
  await inspector.getByRole('button', { name: 'Weitere Aktionen' }).click();
  const layoutMenu = page.getByRole('menu', { name: 'Möhre' });
  await expect(layoutMenu.getByRole('menuitem', { name: 'Ausfall erfassen' })).toBeVisible();
  await layoutMenu.getByRole('menuitem', { name: 'Ausfall erfassen' }).click();

  await expect(lossDialog.getByTestId('crop-loss-plan-context')).toContainText('Möhre');
  await expect(lossDialog.getByTestId('crop-loss-plan-context')).toContainText('Reihenbeet');
  await lossDialog.getByRole('combobox', { name: 'Ursache' }).click();
  await page.getByRole('option', { name: 'Trockenheit', exact: true }).click();
  await lossDialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(lossDialog).toBeHidden();
  await expect(inspector.getByText(/1 Ausfall/)).toBeVisible();
});
