import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// A used bed changes its measurements only through the preview/confirm
// dialog (#1634). A physical change from a later season keeps the earlier
// season's measurements, and the List shows each season's own values.

const BED = 'Geometriebeet';

const bedCell = (page: Page, field: string): Locator =>
  page.locator('[role="row"][data-id]').filter({ hasText: BED }).locator(`[role="gridcell"][data-field="${field}"]`);

async function selectSeason(page: Page, seasonId: number): Promise<void> {
  await page.evaluate((id) => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, seasonId);
  await page.reload();
  await page.waitForLoadState('networkidle');
}

test('a physical change from a later season keeps the earlier season unchanged', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'fields-beds-dated-geometry', { loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await page.waitForLoadState('networkidle');
  const year = new Date().getFullYear();
  const current = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const later = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year + 1}-01-01`, end_date: `${year + 1}-12-31`,
  });
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Geometrieparzelle', location: locations.results[0].id,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: BED, field: field.id, length_m: 10, width_m: 1,
  });
  await apiRequest(page, 'POST', '/planting-plans/', { bed: bed.id, season: current.id });

  await selectSeason(page, later.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  await bedCell(page, 'width_m').dblclick();
  const width = page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
  await width.fill('1,5');
  await width.press('Enter');

  const dialog = page.getByRole('dialog', { name: `Maße von „${BED}“ ändern` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /Physische Änderung ab Saison/ })).toBeChecked();
  await expect(dialog).toContainText('Bisher: 10 × 1 m (10 m²). Neu: 10 × 1,5 m (15 m²).');
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(/gelten 10 × 1,5 m \(15 m²\)/)).toBeVisible();
  await expect(bedCell(page, 'area_sqm')).toContainText('15');

  await selectSeason(page, current.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  await expect(bedCell(page, 'width_m')).toContainText('1');
  const saved = await apiRequest<{ width_m: number }>(page, 'GET', `/beds/${bed.id}/`);
  expect(saved.width_m).toBe(1);
});

test('a late observation does not block removing a used bed from the selected season', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'fields-beds-dated-geometry-retire', { loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await page.waitForLoadState('networkidle');
  const year = new Date().getFullYear();
  const previous = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year - 1}-01-01`, end_date: `${year - 1}-12-31`,
  });
  const current = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Geometrieparzelle', location: locations.results[0].id,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: BED, field: field.id, length_m: 10, width_m: 1,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    bed: bed.id, season: previous.id,
  });

  await selectSeason(page, current.id);
  const row = page.locator(`[role="row"][data-id="${bed.id}"]`);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Löschen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `„${BED}“ stilllegen?` });
  await expect(dialog).toContainText(`Stilllegen ab Saison ${year}`);
  await dialog.getByRole('button', { name: 'Stilllegen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(bedCell(page, 'area_sqm')).toContainText('Stillgelegt');

  await selectSeason(page, previous.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  const saved = await apiRequest<{ id: number }>(page, 'GET', `/beds/${bed.id}/`);
  expect(saved.id).toBe(bed.id);
  const retained = await apiRequest<{ bed: number }>(page, 'GET', `/planting-plans/${plan.id}/`);
  expect(retained.bed).toBe(bed.id);
});

test('a protected season keeps its measures when the grower chooses a later resize', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'fields-beds-protected-geometry', { loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await page.waitForLoadState('networkidle');
  const year = new Date().getFullYear();
  const current = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const later = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year + 1}-01-01`, end_date: `${year + 1}-12-31`,
  });
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Geometrieparzelle', location: locations.results[0].id,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: BED, field: field.id, length_m: 10, width_m: 1,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Frühlingssalat', growth_duration_days: 60, harvest_duration_days: 10,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, bed: bed.id, season: current.id, planting_date: `${year}-01-01`, area_usage_sqm: '2',
  });
  await selectSeason(page, current.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  await bedCell(page, 'width_m').dblclick();
  const width = page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
  await width.fill('1,5');
  await width.press('Enter');

  const dialog = page.getByRole('dialog', { name: `Maße von „${BED}“ ändern` });
  await expect(dialog).toContainText('Frühlingssalat');
  await expect(dialog).toContainText('Die Maße dieser Saison bleiben erhalten.');
  await expect(dialog.getByRole('button', { name: 'Maße speichern' })).toBeDisabled();
  await dialog.getByRole('button', { name: `Saison ${year + 1} wählen` }).click();
  await expect(dialog.getByRole('radio', { name: new RegExp(`Physische Änderung ab Saison ${year + 1}`) })).toBeChecked();
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  expect(await page.evaluate(() =>
    localStorage.getItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`))).toBe(String(current.id));
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
    bed: bed.id, planting_date: `${year}-01-01`, area_usage_sqm: '2.00',
  });

  await selectSeason(page, later.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('15');
  await expect(bedCell(page, 'width_m')).toContainText('1.5');
});
