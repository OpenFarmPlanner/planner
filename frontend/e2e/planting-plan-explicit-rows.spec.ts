import { expect, test, type Page } from '@playwright/test';
import { activateCanvasTool, apiRequest, loginWithDeterministicProject } from './utils';

// A planting plan can opt into explicit rows in its details, without Graphic:
// the rows decide its count, the table shows it exactly and read-only, and an
// ordinary area plan on the same bed keeps its estimate (#961).

type Plan = { id: number; plants_count: number | null; plant_count_method: string; planned_row_metres: number | null };

async function seedPlans(page: Page) {
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Reihenfeld', location: location.id });
  // 1,1 m does not divide into 25 cm rows: the area plan must not care.
  await page.route('**/api/beds/', route => route.continue({
    headers: { ...route.request().headers(), 'x-season-id': String(season.id) },
  }), { times: 1 });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 10, width_m: 1.1,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Reihenkarotte', cultivation_type: 'direct_sowing', growth_duration_days: 70,
    row_spacing_m: 0.25, distance_within_row_m: 0.05,
  });
  const plan = (plantingDate: string) => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: plantingDate,
    cultivation_type: 'direct_sowing', area_usage_sqm: 4,
  });
  return { season, area: await plan(`${year}-04-01`), rows: await plan(`${year}-07-01`) };
}

const plantsCell = (page: Page, planId: number) => page.locator(`[data-id="${planId}"] [data-field="plants_count"]`);

test('sets 3 rows of 5 m in the plan details and keeps an area plan independent', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-explicit-rows', { loginAsAdmin: true });
  const { area, rows } = await seedPlans(page);

  await page.goto('/app/planting-plans');
  const tableRow = page.getByRole('grid').locator(`[role="row"][data-id="${rows.id}"]`);
  await tableRow.hover();
  await tableRow.getByRole('button', { name: 'Aktionen', exact: true }).press('Enter');
  await page.getByRole('menuitem', { name: 'Anbauplan-Details', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Anbauplan-Details' });
  await drawer.getByRole('checkbox', { name: 'Reihen festlegen' }).click();
  const draft = drawer.getByRole('form', { name: 'Reihen festlegen' });
  await expect(draft.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('3,636');
  await expect(draft.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('4');
  const direction = draft.getByRole('button', { name: 'Reihenrichtung wechseln' });
  await direction.press('Enter');
  await expect(draft.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('1,1');
  await expect(draft.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('14');
  await draft.getByRole('button', { name: 'Abbrechen' }).click();
  expect(await apiRequest(page, 'GET', `/planting-plans/${rows.id}/`)).toMatchObject({ row_count: null });

  await page.goto(`/app/planting-plans/${rows.id}`);
  await expect(page.getByRole('heading', { name: 'Pflanzenanzahl' })).toBeVisible();
  await expect(page.getByText('Flächenschätzung', { exact: true })).toBeVisible();
  await expect(page.getByTestId('plan-plants-count')).toContainText('≈ 320');

  await page.getByRole('checkbox', { name: 'Reihen festlegen' }).click();
  const form = page.getByRole('form', { name: 'Reihen festlegen' });
  await expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('3,636');
  await expect(form.getByRole('textbox', { name: 'Pflanzabstand (cm)' })).toHaveValue('5');
  await form.getByRole('textbox', { name: 'Reihenanzahl' }).fill('3');
  await form.getByRole('textbox', { name: 'Reihenlänge (m)' }).fill('5');
  await expect(form.getByRole('status')).toHaveText('15 m Reihen · 300 Pflanzen · bisher ≈ 320');
  await form.getByRole('textbox', { name: 'Pflanzabstand (cm)' }).fill('25');
  await expect(form.getByRole('status')).toHaveText('15 m Reihen · 60 Pflanzen · bisher ≈ 320');
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/planting-plans/${rows.id}/`
    && response.request().method() === 'PATCH');
  await form.getByRole('button', { name: 'Speichern' }).click();
  expect((await saved).status()).toBe(200);
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Reihen festlegen' })).toBeFocused();

  await page.reload();
  await expect(page.getByText('3 × 5 m')).toBeVisible();
  await expect(page.getByText('15 m', { exact: true })).toBeVisible();
  const fact = (label: string) => page.getByText(label, { exact: true }).locator('..');
  await expect(fact('Pflanzabstand')).toHaveText('Pflanzabstand25 cm');
  await expect(fact('Reihenabstand')).toHaveText('Reihenabstand25 cm');
  await expect(page.getByTestId('plan-plants-count')).toHaveText('Pflanzen60');
  expect(await apiRequest<Plan>(page, 'GET', `/planting-plans/${rows.id}/`)).toMatchObject({
    plants_count: 60, plant_count_method: 'rows', planned_row_metres: 15,
  });
  expect(await apiRequest<Plan>(page, 'GET', `/planting-plans/${area.id}/`)).toMatchObject({
    plants_count: 320, plant_count_method: 'area', planned_row_metres: null,
  });

  // The table shows the row count exactly and leaves it to the details.
  await page.goto('/app/planting-plans');
  await expect(plantsCell(page, rows.id)).toHaveText('60');
  await expect(plantsCell(page, area.id)).toHaveText('≈ 320');

  // Back to the area estimate only after a preview of its result.
  await page.goto(`/app/planting-plans/${rows.id}`);
  await page.getByRole('checkbox', { name: 'Reihen festlegen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reihen entfernen?' });
  await expect(dialog).toContainText('≈ 300 statt 60');
  await dialog.getByRole('button', { name: 'Reihen entfernen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('plan-plants-count')).toContainText('≈ 300');
  expect(await apiRequest<Plan>(page, 'GET', `/planting-plans/${rows.id}/`)).toMatchObject({
    plant_count_method: 'area', planned_row_metres: null,
  });
});

test('compares the row counts in the optional Rows column (#3210)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-rows-column', { loginAsAdmin: true });
  const { area, rows } = await seedPlans(page);
  await apiRequest(page, 'PATCH', `/planting-plans/${rows.id}/`, { row_count: 2, row_length_m: 3 });
  const rowsCell = (planId: number) => page.locator(`[data-id="${planId}"] [data-field="row_count"]`);

  await page.goto('/app/planting-plans');
  await expect(plantsCell(page, rows.id)).toBeVisible();
  await expect(page.locator('[role="columnheader"][data-field="row_count"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Reihen', exact: true }).check();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(rowsCell(rows.id)).toHaveText('2');
  await expect(rowsCell(area.id)).toHaveText('—');

  await rowsCell(area.id).hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    'Für diesen Anbauplan sind keine Reihen festgelegt. Reihen legst du in den Details des Anbauplans fest.',
  );
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await rowsCell(rows.id).dblclick();
  await expect(page.getByTestId('locked-cell-reason-bubble')).toHaveText('Reihen legst du in den Details des Anbauplans fest.');
  await expect(rowsCell(rows.id).getByRole('textbox')).toHaveCount(0);
  await page.keyboard.press('Escape');

  const tableRow = page.getByRole('grid').locator(`[role="row"][data-id="${rows.id}"]`);
  await tableRow.hover();
  await tableRow.getByRole('button', { name: 'Aktionen', exact: true }).press('Enter');
  await page.getByRole('menuitem', { name: 'Anbauplan-Details', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: 'Anbauplan-Details' });
  await drawer.getByRole('button', { name: 'Reihen bearbeiten' }).click();
  const form = drawer.getByRole('form');
  await form.getByRole('textbox', { name: 'Reihenanzahl' }).fill('4');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(rowsCell(rows.id)).toHaveText('4');
  await test.info().attach('plan-rows-column', {
    body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
  });
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('edits the rows with touch in a single column', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'plan-explicit-rows-phone', { loginAsAdmin: true });
    const { rows } = await seedPlans(page);
    await page.goto(`/app/planting-plans/${rows.id}`);
    await page.getByRole('checkbox', { name: 'Reihen festlegen' }).tap();
    const form = page.getByRole('form', { name: 'Reihen festlegen' });
    await form.getByRole('button', { name: 'Reihenrichtung wechseln' }).tap();
    await expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('1,1');
    await form.getByRole('button', { name: 'Standardwerte wiederherstellen' }).tap();
    await expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('3,636');
    await form.getByRole('textbox', { name: 'Reihenanzahl' }).fill('3');
    await form.getByRole('textbox', { name: 'Reihenlänge (m)' }).fill('5');
    await expect(form.getByRole('status')).toHaveText('15 m Reihen · 300 Pflanzen · bisher ≈ 320');
    const box = (await form.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await test.info().attach('plan-rows-phone', {
      body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
    });
    await form.getByRole('button', { name: 'Speichern' }).tap();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('plan-plants-count')).toHaveText('Pflanzen300');
    expect(await apiRequest(page, 'GET', `/planting-plans/${rows.id}/`)).toMatchObject({
      row_count: 3, in_row_spacing_m: null, row_spacing_m: null,
    });
  });
});

test('previews optional beetroot rows and reuses a fitting previous plan without moving the bed allocation', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-beetroot-optional-rows', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Rübenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Rübenfeld', location: location.id, length_m: 30, width_m: 8,
  });
  const bed = (name: string, width: number) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name, field: field.id, length_m: 25, width_m: width,
  });
  const first = await bed('Früheres Beet', 1.8);
  const target = await bed('Schmales Beet', 0.75);
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Rote Rübe', cultivation_type: 'direct_sowing', growth_duration_days: 90,
    distance_within_row_m: 0.08, row_spacing_m: 0.3,
  });
  const input = { season: season.id, crop: crop.id, cultivation_type: 'direct_sowing' };
  const make = (props: object) => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', { ...input, ...props });
  await make({ bed: first.id, planting_date: `${year}-02-01`, area_usage_sqm: 5,
    row_count: 1, row_length_m: 20, row_spacing_m: 0.25, in_row_spacing_m: 0.1 });
  await make({ bed: first.id, planting_date: `${year}-05-15`, area_usage_sqm: 30,
    row_count: 4, row_length_m: 25, row_spacing_m: 0.3 });
  const rectangle = { kind: 'area', x_m: 0, y_m: 0, width_m: 0.75, length_m: 25 };
  const plan = await make({ bed: target.id, planting_date: `${year}-07-01`, layout: rectangle });
  const read = () => apiRequest<Plan & { layout: typeof rectangle }>(page, 'GET', `/planting-plans/${plan.id}/`);
  const original = await read();
  expect(original.plants_count).toBe(781);
  await page.clock.setFixedTime(new Date(year, 6, 15, 12));
  const graphicUrl = `/app/fields-beds?cropLayoutPlan=${plan.id}&locationId=${location.id}`;
  // In Graphic the selected layout is edited in its inspector: each choice saves at once and is one
  // step of the checked history (#2349).
  const direct = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  const directRows = direct.getByRole('checkbox', { name: 'Reihen festlegen' });
  const directProperties = direct.getByTestId('graphic-planting-properties');
  const plantsValue = direct.getByTestId('crop-layout-values').locator('[data-value-key="plants"] dd');
  const selectionFacts = page.getByTestId('graphical-object-preview').getByText(/Aussaattermin/);
  const plants = async () => (await read()).plants_count;
  const step = async (name: 'Rückgängig' | 'Wiederholen', expected: number) => {
    await activateCanvasTool(page, name);
    await expect.poll(plants).toBe(expected);
  };
  const isPlanList = (url: URL) => url.pathname === '/api/planting-plans/';
  let heldReload: Promise<void> = Promise.resolve();
  await page.route(isPlanList, async route => {
    await heldReload;
    await route.continue();
  });
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(graphicUrl);
    await expect(directRows).not.toBeChecked();
    await expect(plantsValue).toHaveText('781');
    await expect(direct.getByLabel('Reihenrichtung')).toBeHidden();
    // Live planting values sit above the rows toggle, and toggling rows does not inject inline actions above the inspector (#2485).
    expect((await direct.getByTestId('crop-layout-values').boundingBox())!.y).toBeLessThan((await directRows.boundingBox())!.y);
    const offset = async () => (await directProperties.boundingBox())!.y - (await directRows.boundingBox())!.y;
    const before = await offset();
    // The phase stays while the plans reload after the save, so the form below does not move (#3356).
    let release = () => {};
    heldReload = new Promise<void>(resolve => { release = resolve; });
    const reload = page.waitForRequest(sent => sent.method() === 'GET' && isPlanList(new URL(sent.url())));
    await directRows.check();
    await expect.poll(plants).toBe(624);
    await reload;
    await expect(plantsValue).toHaveText('624');
    await expect(selectionFacts).toHaveText(`Geplantes Wachstum · Aussaattermin 1.7.${year}`);
    release();
    expect(Math.abs(await offset() - before)).toBeLessThan(3);
    await page.screenshot({ path: info.outputPath(`specified-rows-${width}.png`), animations: 'disabled' });
    await direct.getByRole('button', { name: /Reiheneinstellungen übernehmen/ }).click();
    await expect.poll(plants).toBe(250);
    const spacing = direct.getByRole('textbox', { name: 'Pflanzabstand (m)' });
    await spacing.fill('0,05');
    await expect(plantsValue).toHaveText('250 → 500');
    await page.screenshot({ path: info.outputPath(`optional-rows-${width}.png`), animations: 'disabled' });
    await spacing.press('Enter');
    await expect.poll(plants).toBe(500);
    await step('Rückgängig', 250);
    await step('Rückgängig', 624);
    await step('Wiederholen', 250);
    await step('Rückgängig', 624);
    await step('Rückgängig', 781);
    await expect.poll(async () => (await read()).layout).toEqual(original.layout);
  }
  const panel = page.getByTestId('graphical-crop-layout');
  const checkbox = panel.getByRole('checkbox', { name: 'Reihen festlegen' });
  const save = panel.getByRole('button', { name: 'Speichern' });
  expect((await read()).layout).toEqual(original.layout);
  await page.goto(`/app/planting-plans/${plan.id}`);
  await checkbox.check();
  await expect(panel.getByTestId('crop-layout-rows')).toContainText('624 Pflanzen');
  // The changed planting values show before Save, which then saves without a second dialog (#2348).
  const values = panel.getByTestId('crop-layout-values');
  await expect(values.locator('[data-value-key="plants"] dd')).toHaveText('781 → 624');
  await save.click();
  await expect.poll(async () => (await read()).plants_count).toBe(624);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.reload();
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await expect(panel.getByRole('status')).toContainText('≈ 781');
  await expect(values.locator('[data-value-key="plants"] dd')).toHaveText('624 → 781');
  await save.click();
  await expect.poll(async () => (await read()).layout).toEqual(original.layout);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }]) {
  test(`returns to the earlier row length when the plant count is cleared at ${viewport.width}px (#3467)`, async ({ page, request }, info) => {
    await page.setViewportSize(viewport);
    await loginWithDeterministicProject(page, request, `plan-rows-clear-count-${viewport.width}`, { loginAsAdmin: true });
    const year = new Date().getFullYear();
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Zählhof' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Zählfeld', location: location.id });
    await page.route('**/api/beds/', route => route.continue({
      headers: { ...route.request().headers(), 'x-season-id': String(season.id) },
    }), { times: 1 });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Zählbeet', field: field.id, length_m: 30, width_m: 0.75,
    });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Zählsalat', cultivation_type: 'direct_sowing', growth_duration_days: 70,
      row_spacing_m: 0.3, distance_within_row_m: 0.15,
    });
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-04-01`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 22.5,
    });
    await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { row_count: 3, row_length_m: 30 });

    await page.goto(`/app/planting-plans/${plan.id}`);
    await page.getByRole('button', { name: 'Reihen bearbeiten' }).click();
    const form = page.getByRole('form', { name: 'Reihen bearbeiten' });
    const length = form.getByRole('textbox', { name: 'Reihenlänge (m)' });
    const plants = form.getByRole('textbox', { name: 'Pflanzen' });
    const area = form.getByRole('textbox', { name: 'Belegte Fläche (m²)' });
    const save = form.getByRole('button', { name: 'Speichern' });
    await plants.fill('700');
    await expect(length).toHaveValue('35,1');
    await plants.fill('');
    await plants.blur();
    await expect(length).toHaveValue('30');
    await expect(plants).toHaveValue('600');
    await expect(area).toHaveValue('22,5');
    await expect(save).toBeDisabled();

    await length.fill('28');
    await plants.fill('700');
    await expect(length).toHaveValue('35,1');
    await plants.fill('');
    await plants.blur();
    await expect(length).toHaveValue('28');
    await expect(plants).toHaveValue('558');
    await expect(area).toHaveValue('21');
    await page.screenshot({
      path: info.outputPath(`cleared-count-${viewport.width}.png`), animations: 'disabled', fullPage: true,
    });
    await save.click();
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId('plan-plants-count')).toHaveText('Pflanzen558');
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
      row_length_m: '28.000', row_plant_count: null, in_row_spacing_m: null, plants_count: 558,
    });
  });
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }]) {
  test(`names free area and bed length before saving at ${viewport.width}px (#3354)`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    await loginWithDeterministicProject(page, request, `plan-rows-hints-${viewport.width}`, { loginAsAdmin: true });
    const year = new Date().getFullYear();
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Platzhof' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Platzfeld', location: location.id });
    await page.route('**/api/beds/', route => route.continue({
      headers: { ...route.request().headers(), 'x-season-id': String(season.id) },
    }), { times: 1 });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Platzbeet', field: field.id, length_m: 20, width_m: 1.2,
    });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Platzbohne', cultivation_type: 'direct_sowing', growth_duration_days: 70,
      row_spacing_m: 0.3, distance_within_row_m: 0.3,
    });
    const make = () => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-05-10`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 12,
    });
    const plan = await make();
    await make();
    await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { row_count: 2, row_length_m: 20 });

    await page.goto(`/app/planting-plans/${plan.id}`);
    const freeArea = page.waitForResponse(response => response.url().includes('/planting-plans/remaining-area/'));
    await page.getByRole('button', { name: 'Reihen bearbeiten' }).click();
    await freeArea;
    const form = page.getByRole('form', { name: 'Reihen bearbeiten' });
    const rowCount = form.getByRole('textbox', { name: 'Reihenanzahl' });
    const length = form.getByRole('textbox', { name: 'Reihenlänge (m)' });
    const area = form.getByRole('textbox', { name: 'Belegte Fläche (m²)' });
    const save = form.getByRole('button', { name: 'Speichern' });
    await rowCount.fill('4');
    await expect(area).toHaveAccessibleDescription(/^12 → 24 m² · 12\s+m² frei Wird automatisch berechnet$/);
    await expect(save).toBeEnabled();
    await rowCount.fill('2');
    await expect(area).not.toHaveAccessibleDescription(/frei/);
    await length.fill('22');
    await expect(length).toHaveAccessibleDescription(/Beet\s+20\s+m/);
    await length.fill('20');
    await expect(length).not.toHaveAccessibleDescription(/Beet/);
    await rowCount.fill('4');
    await length.fill('22');
    await expect(length).toHaveAccessibleDescription(/Beet\s+20\s+m/);
    await expect(area).toHaveAccessibleDescription(/m² frei Wird automatisch berechnet$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await length.fill('20');
    await save.click();
    await expect(form.getByRole('alert')).toHaveText(
      /^Zu wenig freie Beetfläche \(24,00\s+m² nötig, 12,00\s+m² frei\)\. Es wurde nichts gespeichert\.$/,
    );
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({ row_count: 2 });
  });
}
