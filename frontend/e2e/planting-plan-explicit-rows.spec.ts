import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// A planting plan can opt into explicit rows in its details, without Graphic:
// the rows decide its count, the table shows it exactly and read-only, and an
// ordinary area plan on the same bed keeps its estimate (#961).

test.use({ serviceWorkers: 'block' });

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
  await drawer.getByRole('button', { name: 'Reihen festlegen' }).click();
  const draft = drawer.getByRole('form', { name: 'Reihen festlegen' });
  await expect(draft.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('10');
  await expect(draft.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('1');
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

  await page.getByRole('button', { name: 'Reihen festlegen' }).click();
  const form = page.getByRole('form', { name: 'Reihen festlegen' });
  await expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('10');
  await expect(form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' })).toHaveValue('5');
  await form.getByRole('textbox', { name: 'Reihenanzahl' }).fill('3');
  await form.getByRole('textbox', { name: 'Reihenlänge (m)' }).fill('5');
  await expect(form.getByRole('status')).toHaveText('15 m Reihen · 300 Pflanzen · bisher ≈ 320');
  await form.getByRole('textbox', { name: 'Abstand in der Reihe (cm)' }).fill('25');
  await expect(form.getByRole('status')).toHaveText('15 m Reihen · 60 Pflanzen · bisher ≈ 320');
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/planting-plans/${rows.id}/`
    && response.request().method() === 'PATCH');
  await form.getByRole('button', { name: 'Speichern' }).click();
  expect((await saved).status()).toBe(200);
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reihen bearbeiten' })).toBeFocused();

  await page.reload();
  await expect(page.getByText('3 × 5 m')).toBeVisible();
  await expect(page.getByText('15 m', { exact: true })).toBeVisible();
  const fact = (label: string) => page.getByText(label, { exact: true }).locator('..');
  await expect(fact('Abstand in der Reihe')).toHaveText('Abstand in der Reihe25 cm');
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
  await page.getByRole('button', { name: 'Reihen entfernen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reihen entfernen?' });
  await expect(dialog).toContainText('≈ 320 statt 60');
  await dialog.getByRole('button', { name: 'Reihen entfernen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('plan-plants-count')).toContainText('≈ 320');
  expect(await apiRequest<Plan>(page, 'GET', `/planting-plans/${rows.id}/`)).toMatchObject({
    plant_count_method: 'area', planned_row_metres: null,
  });
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('edits the rows with touch in a single column', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'plan-explicit-rows-phone', { loginAsAdmin: true });
    const { rows } = await seedPlans(page);
    await page.goto(`/app/planting-plans/${rows.id}`);
    await page.getByRole('button', { name: 'Reihen festlegen' }).tap();
    const form = page.getByRole('form', { name: 'Reihen festlegen' });
    await form.getByRole('button', { name: 'Reihenrichtung wechseln' }).tap();
    await expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('1,1');
    await form.getByRole('button', { name: 'Standardwerte wiederherstellen' }).tap();
    await expect(form.getByRole('textbox', { name: 'Reihenlänge (m)' })).toHaveValue('10');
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
