import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// Bed metres (#2362): the plan's area as the length of a fully used bed, area
// ÷ the bed's width on the plan date. Typing it is an area edit, so the plant
// count follows; without a bed the project default width is an assumption.

test.use({ serviceWorkers: 'block' });

type Plan = { id: number; area_usage_sqm: string | number | null; plants_count: number | null };

async function seedPlans(page: Page) {
  const year = new Date().getFullYear();
  const projectId = Number(await page.evaluate(() => localStorage.getItem('activeProjectId')));
  expect(projectId).toBeGreaterThan(0);
  await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { default_bed_width_m: 1.2 });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Beetmeterhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Beetmeterfeld', location: location.id });
  // Record the beds' sides from the season start, so the plans' dates see them.
  await page.route('**/api/beds/', route => route.continue({
    headers: { ...route.request().headers(), 'x-season-id': String(season.id) },
  }), { times: 2 });
  const narrow = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Schmalbeet', field: field.id, length_m: 10, width_m: 0.8,
  });
  const unmeasured = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Beet ohne Maße', field: field.id, area_sqm: 10,
  });
  // 25 cm × 20 cm: 20 plants per m².
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Beetmetersalat', cultivation_type: 'direct_sowing', growth_duration_days: 60,
    row_spacing_m: 0.25, distance_within_row_m: 0.2,
  });
  const plan = (bed: number | null, area: number, month: string) => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed, crop: crop.id, planting_date: `${year}-${month}-01`,
    cultivation_type: 'direct_sowing', area_usage_sqm: area,
  });
  return {
    narrow: (await plan(narrow.id, 2, '04')).id,
    unmeasured: (await plan(unmeasured.id, 2, '05')).id,
    unassigned: (await plan(null, 3, '06')).id,
  };
}

const cell = (page: Page, planId: number, field: string) => page.locator(`[role="row"][data-id="${planId}"] [data-field="${field}"]`);
const editingInput = (page: Page, field: string) => page.locator(`.MuiDataGrid-row--editing [data-field="${field}"] input`);
const planSaved = (page: Page, planId: number) => page.waitForResponse(response => (
  new URL(response.url()).pathname === `/api/planting-plans/${planId}/` && ['PATCH', 'PUT'].includes(response.request().method())
));

async function toggleColumn(page: Page, name: string, visible: boolean) {
  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  const column = page.getByRole('checkbox', { name, exact: true });
  await (visible ? column.check() : column.uncheck());
  await page.keyboard.press('Escape');
}

test('bed metres follow the plan date width and a typed length becomes area and plants', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-bed-metres', { loginAsAdmin: true });
  const plans = await seedPlans(page);

  await page.goto('/app/planting-plans');
  await expect(cell(page, plans.narrow, 'area_m2')).toBeVisible();
  await expect(page.locator('[role="columnheader"][data-field="bed_metres"]')).toHaveCount(0);
  await toggleColumn(page, 'Beetmeter', true);

  await expect(cell(page, plans.narrow, 'bed_metres')).toHaveText('2,50 m');
  await expect(cell(page, plans.unassigned, 'bed_metres')).toHaveText('≈ 2,50 m');
  await expect(cell(page, plans.unmeasured, 'bed_metres')).toHaveText('—');
  // Only assumed-width and unavailable-width cells carry the hint underline and tooltip (#2596);
  // a plan on a measured bed renders as an ordinary cell without underline or tooltip.
  const narrowCell = cell(page, plans.narrow, 'bed_metres');
  await expect(narrowCell.getByTestId('cell-hint')).toHaveCount(0);
  await narrowCell.hover();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await narrowCell.focus();
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  for (const plan of [plans.unassigned, plans.unmeasured]) {
    await expect(cell(page, plan, 'bed_metres').getByTestId('cell-hint')).toHaveCSS('text-decoration-style', 'dotted');
  }
  await cell(page, plans.unassigned, 'bed_metres').locator('span').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Ohne Beet: angenommene Standard-Beetbreite aus den Projekteinstellungen (1,2 m)');
  await cell(page, plans.unmeasured, 'bed_metres').locator('span').hover();
  await expect(page.getByRole('tooltip')).toHaveText('Für dieses Beet ist keine Breite erfasst.');
  await page.screenshot({ path: testInfo.outputPath('bed-metres-1440.png'), animations: 'disabled' });

  // 5 m of a 0,8 m bed are 4 m², which hold 80 plants.
  const lengthSaved = planSaved(page, plans.narrow);
  await cell(page, plans.narrow, 'bed_metres').dblclick();
  await editingInput(page, 'bed_metres').fill('5');
  await expect(editingInput(page, 'area_m2')).toHaveValue('4');
  await expect(editingInput(page, 'plants_count')).toHaveValue('80');
  await editingInput(page, 'bed_metres').press('Enter');
  expect((await lengthSaved).status()).toBe(200);
  const afterLength = await apiRequest<Plan>(page, 'GET', `/planting-plans/${plans.narrow}/`);
  expect([Number(afterLength.area_usage_sqm), afterLength.plants_count]).toEqual([4, 80]);
  await expect(cell(page, plans.narrow, 'bed_metres')).toHaveText('5,00 m');

  // An area edit carries the bed metres along: 8 m² are 10 m.
  const areaSaved = planSaved(page, plans.narrow);
  await cell(page, plans.narrow, 'area_m2').dblclick();
  await editingInput(page, 'area_m2').fill('8');
  await expect(editingInput(page, 'bed_metres')).toHaveValue('10');
  await editingInput(page, 'area_m2').press('Enter');
  expect((await areaSaved).status()).toBe(200);
  await expect(cell(page, plans.narrow, 'bed_metres')).toHaveText('10,00 m');

  // A bed without a width never falls back to the default.
  await cell(page, plans.unmeasured, 'area_m2').dblclick();
  await expect(editingInput(page, 'area_m2')).toBeVisible();
  await expect(editingInput(page, 'bed_metres')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);

  // With Fläche hidden, bed metres still save as an area: 5 m at the assumed 1,2 m.
  await toggleColumn(page, 'Fläche (m²)', false);
  const assumedSaved = planSaved(page, plans.unassigned);
  await cell(page, plans.unassigned, 'bed_metres').dblclick();
  await editingInput(page, 'bed_metres').fill('5');
  await expect(editingInput(page, 'plants_count')).toHaveValue('120');
  await editingInput(page, 'bed_metres').press('Enter');
  expect((await assumedSaved).status()).toBe(200);
  const afterAssumed = await apiRequest<Plan>(page, 'GET', `/planting-plans/${plans.unassigned}/`);
  expect([Number(afterAssumed.area_usage_sqm), afterAssumed.plants_count]).toEqual([6, 120]);
  await expect(cell(page, plans.unassigned, 'bed_metres')).toHaveText('≈ 5,00 m');

  // The phone card shows the visible column's value.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.reload();
  await expect(page.getByText('Beetmeter 10,00 m', { exact: true })).toBeVisible();
  await expect(page.getByText('Beetmeter ≈ 5,00 m', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('bed-metres-375.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByText('Beetmeter 10,00 m', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('bed-metres-844x390.png'), animations: 'disabled' });
});
