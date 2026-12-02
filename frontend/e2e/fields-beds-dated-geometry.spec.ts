import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

// Checked saves use the selected season, and the List shows each season's own values.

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
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/gelten 10 × 1,5 m \(15 m²\)/)).toBeVisible();
  await expect(bedCell(page, 'area_sqm')).toContainText('15');

  await selectSeason(page, current.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  await expect(bedCell(page, 'width_m')).toContainText('1');
  const saved = await apiRequest<{ width_m: number }>(page, 'GET', `/beds/${bed.id}/`);
  expect(saved.width_m).toBe(1);

  await selectSeason(page, later.id);
  const row = page.locator(`[role="row"][data-id="${bed.id}"]`);
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Falsche Maße berichtigen' }).click();
  const detail = page.getByTestId('growing-area-detail');
  await detail.getByRole('textbox', { name: 'Breite (m)' }).fill('1,6');
  await detail.getByRole('button', { name: 'Speichern', exact: true }).click();
  const correction = page.getByRole('dialog', { name: 'Falsche Maße berichtigen' });
  await expect(correction).toContainText('erfassten Maße werden ersetzt');
  const laterWidth = async () => (await apiRequest<{ results: Array<{ width_m: number }> }>(
    page, 'GET', `/growing-area-geometry/?season=${later.id}&kind=bed&ids=${bed.id}`,
  )).results[0]?.width_m;
  expect(await laterWidth()).toBe(1.5);
  await correction.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(correction).toHaveCount(0);
  expect(await laterWidth()).toBe(1.6);
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ width_m: 1 });

});

test('corrects a declared bed area without adding dimensions', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'fields-beds-correct-declared-area', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Flächenparzelle', location: site.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Flächenbeet', field: parcel.id, area_sqm: '10.0',
  });

  await page.goto(`/app/fields-beds/beds/${bed.id}`);
  const detail = page.getByTestId('growing-area-detail');
  await detail.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Falsche Maße berichtigen' }).click();
  const area = detail.getByRole('textbox', { name: 'Fläche (m²)' });
  await expect(area).toHaveValue('10.0');
  await area.fill('12,5');
  await detail.getByRole('button', { name: 'Speichern', exact: true }).click();
  const correction = page.getByRole('dialog', { name: 'Falsche Maße berichtigen' });
  await expect(correction).toContainText('Neu: 12,5 m²');
  await correction.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(correction).toHaveCount(0);
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({
    length_m: null, width_m: null, area_sqm: '12.5', geometry: { measurement_basis: 'declared_area' },
  });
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
  await page.getByRole('menuitem', { name: 'Entfernen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `„${BED}“ entfernen?` });
  await expect(dialog).toContainText(`Wird ab Saison ${year} entfernt.`);
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(bedCell(page, 'area_sqm')).toContainText('Nicht mehr verfügbar');

  await selectSeason(page, previous.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  await expect(bedCell(page, 'area_sqm')).toContainText('Referenz');
  const saved = await apiRequest<{ id: number }>(page, 'GET', `/beds/${bed.id}/`);
  expect(saved.id).toBe(bed.id);
  const retained = await apiRequest<{ bed: number }>(page, 'GET', `/planting-plans/${plan.id}/`);
  expect(retained.bed).toBe(bed.id);
});

for (const graphic of [false, true]) test(`a protected season keeps its measures when the grower chooses a later resize in ${graphic ? 'Graphic' : 'List'}`, async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `fields-beds-protected-geometry-${graphic}`, { loginAsAdmin: true });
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
  if (graphic) {
    await page.getByRole('button', { name: 'Grafik', exact: true }).click();
    await toggleGraphicEdit(page);
    await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
  } else {
    await bedCell(page, 'width_m').dblclick();
  }
  const width = graphic ? page.getByTestId('graphical-area-dimensions').getByRole('textbox', { name: 'Breite (m)' })
    : page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
  await width.fill('1,5');
  await width.press('Enter');

  const dialog = page.getByRole('dialog', { name: `Maße von „${BED}“ ändern` });
  await expect(dialog).toContainText('Frühlingssalat');
  await expect(dialog).toContainText('Die Maße dieser Saison bleiben erhalten.');
  await expect(dialog.getByRole('button', { name: 'Maße speichern' })).toBeDisabled();
  await dialog.getByRole('button', { name: `Saison ${year + 1} wählen` }).click();
  await expect(dialog).toContainText('gelten die neuen Maße');
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(dialog).toBeHidden();
  if (graphic) {
    await expect(width).toHaveValue('1');
    await page.getByRole('button', { name: 'Liste', exact: true }).click();
  }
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

test('detail removal names the future plan and rechecks after it is moved', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginWithDeterministicProject(page, request, 'fields-beds-removal-detail', { loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await page.waitForLoadState('networkidle');
  const year = new Date().getFullYear();
  const season = (value: number) => apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${value}-01-01`, end_date: `${value}-12-31`,
  });
  const previous = await season(year - 1);
  const current = await season(year);
  const later = await season(year + 1);
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Saisonparzelle', location: locations.results[0].id,
  });
  const createBed = (name: string) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name, field: field.id, length_m: 10, width_m: 1,
  });
  const bed = await createBed(BED);
  const destination = await createBed('Anderes Beet');
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Herbstsalat', growth_duration_days: 60, harvest_duration_days: 10,
  });
  const earlier = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    bed: bed.id, season: previous.id,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, bed: bed.id, season: later.id, planting_date: `${year + 1}-03-01`, area_usage_sqm: '2',
  });
  const detailPath = `/app/fields-beds/beds/${bed.id}`;
  await selectSeason(page, current.id);
  await page.goto(detailPath);
  await expect(page.getByRole('heading', { name: BED })).toBeVisible();
  await page.getByRole('button', { name: 'Entfernen', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `„${BED}“ entfernen?` });
  const planLink = dialog.getByRole('link', { name: /Herbstsalat/ });
  await expect(planLink).toHaveAttribute('href', `/app/planting-plans/${plan.id}`);
  await expect(dialog.getByRole('button', { name: 'Entfernen', exact: true })).toBeDisabled();
  await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { bed: destination.id });
  await dialog.getByRole('button', { name: 'Erneut prüfen' }).click();
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Nicht mehr verfügbar', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${detailPath}$`));
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(page.getByText('Nicht mehr verfügbar', { exact: true })).toHaveCount(0);
  expect(await apiRequest(page, 'GET', `/planting-plans/${earlier.id}/`)).toMatchObject({ bed: bed.id });
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({ bed: destination.id });
});
