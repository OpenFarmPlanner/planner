import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  apiRequest, canvasInteractionPoint, expectNoHorizontalPageOverflow, loginWithDeterministicProject,
  resetE2EScenario, toggleGraphicEdit,
} from './utils';
import deCrops from '../src/i18n/locales/de/crops.json' with { type: 'json' };
import deNavigation from '../src/i18n/locales/de/navigation.json' with { type: 'json' };

// Checked saves use the selected season, and the List shows each season's own values.

const BED = 'Geometriebeet';

const countCell = (page: Page, id: string | number): Locator =>
  page.locator(`[role="row"][data-id="${id}"] [data-field="individualPlantCount"]`);

const phoneRow = (page: Page, id: string | number): Locator => page.locator(`[data-hierarchy-mobile-row-id="${id}"]`);

async function showPlantCounts(page: Page): Promise<void> {
  await page.evaluate(() => localStorage.setItem(
    'tableColumns.fieldsBedsHierarchy', JSON.stringify({ individualPlantCount: true }),
  ));
  await page.reload();
  await page.waitForLoadState('networkidle');
}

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
  await expect(area).toHaveValue('10');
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
  await expect(row).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(`„${BED}“ ab Saison ${year} entfernt.`)).toBeVisible();
  await openPlanningDestination(page, 'graphic-planning');
  const graphicBed = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await expect(graphicBed).toHaveCount(0);
  await page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(graphicBed).toHaveCount(1);
  await openPlanningDestination(page, 'fields-beds');
  await expect(row).toBeVisible();

  await selectSeason(page, previous.id);
  await expect(bedCell(page, 'area_sqm')).toContainText('10');
  await expect(bedCell(page, 'area_sqm')).toContainText('Referenz');
  const saved = await apiRequest<{ id: number }>(page, 'GET', `/beds/${bed.id}/`);
  expect(saved.id).toBe(bed.id);
  const retained = await apiRequest<{ bed: number }>(page, 'GET', `/planting-plans/${plan.id}/`);
  expect(retained.bed).toBe(bed.id);
});

test('a later-created bed is absent from both earlier views and its direct link offers the eligible season', async ({
  page, request,
}) => {
  const scenario = 'fields-beds-future-only-availability';
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const year = new Date().getFullYear();
    const season = (offset: number) => apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year + offset}-01-01`, end_date: `${year + offset}-12-31`,
    });
    const current = await season(0);
    const later = await season(1);
    const earliest = await season(2);
    const { results: [site] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
    const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Saisonparzelle', location: site.id, length_m: 20, width_m: 10,
    });
    const bed = (name: string, seasonId: number) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: parcel.id, length_m: 10, width_m: 1,
    }, seasonId);
    const currentBed = await bed('Frühes Beet', current.id);
    const futureBed = await bed('Planbeet 4', later.id);
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Salat', growth_duration_days: 30, harvest_duration_days: 14,
    });
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      crop: crop.id, bed: futureBed.id, season: later.id, planting_date: `${year + 1}-04-01`, area_usage_sqm: '2',
    });

    await page.goto('/app/fields-beds');
    await selectSeason(page, current.id);
    const row = (id: number) => page.locator(`[role="row"][data-id="${id}"]`);
    await expect(row(currentBed.id)).toBeVisible();
    await expect(row(futureBed.id)).toHaveCount(0);
    await openPlanningDestination(page, 'graphic-planning');
    const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
    await expect(target(currentBed.id)).toHaveCount(1);
    await expect(target(futureBed.id)).toHaveCount(0);
    await page.reload();
    await expect(target(currentBed.id)).toHaveCount(1);
    await expect(target(futureBed.id)).toHaveCount(0);

    const preview = await apiRequest(page, 'POST', '/growing-area-removal/preview/', {
      kind: 'bed', ids: [futureBed.id], season: current.id,
    });
    expect(preview).toMatchObject({
      token: null, can_confirm: false, suggested_season: { id: earliest.id },
      conflicts: expect.arrayContaining([expect.objectContaining({ code: 'geometry_retirement_before_creation' }),
        expect.objectContaining({ code: 'geometry_retirement_plans' })]),
    });
    const details = `/app/fields-beds/beds/${futureBed.id}`;
    await page.goto(details);
    await expect(page.getByText('Noch nicht angelegt', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Entfernen', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: `Saison ${year + 1} wählen` }).click();
    await expect(page.getByTestId('growing-area-detail').getByRole('heading', { name: 'Planbeet 4' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Entfernen', exact: true })).toBeEnabled();
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({ bed: futureBed.id });
  } finally {
    await resetE2EScenario(request, scenario);
  }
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
    await openPlanningDestination(page, 'graphic-planning');
    await toggleGraphicEdit(page);
    const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
    await page.mouse.click(point.x, point.y);
  } else {
    await bedCell(page, 'width_m').dblclick();
  }
  const width = graphic ? page.getByTestId('graphical-area-dimensions').getByRole('textbox', { name: 'Breite (m)' })
    : page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
  await width.fill('1,5');
  await width.press('Enter');

  const blockedDialog = page.getByRole('dialog', {
    name: `Maße von „${BED}“ können für ${year} nicht geändert werden`,
  });
  await expect(blockedDialog).toContainText('Frühlingssalat');
  await expect(blockedDialog).toContainText(`Auf diesem Beet wurde ${year} bereits angebaut oder der Pflanztermin ist erreicht:`);
  await expect(blockedDialog.getByRole('button', { name: 'Maße speichern' })).toHaveCount(0);
  await expect(blockedDialog.getByRole('button', { name: 'Schließen' })).toBeVisible();
  await blockedDialog.getByRole('button', { name: `Saison ${year + 1} wählen` }).click();
  const dialog = page.getByRole('dialog', { name: `Maße von „${BED}“ ändern` });
  await expect(dialog).toContainText('gelten die neuen Maße');
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(dialog).toBeHidden();
  if (graphic) {
    await expect(width).toHaveValue('1');
    await openPlanningDestination(page, 'fields-beds');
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
  await expect(bedCell(page, 'width_m')).toContainText('1,5');
});

test('blocked Graphic resize explains why, restores size on cancel, and saves through measurement correction with Undo (#2743)', async ({
  page, request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'fields-beds-blocked-resize-correction', { loginAsAdmin: true });
  await page.goto('/app/fields-beds');
  await page.waitForLoadState('networkidle');
  const year = new Date().getFullYear();
  const current = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Karottenparzelle', location: locations.results[0].id, length_m: 60, width_m: 20,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Karotten 1', field: field.id, length_m: 25, width_m: 0.75,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Karotten', growth_duration_days: 90, harvest_duration_days: 20,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, bed: bed.id, season: current.id, planting_date: `${year}-01-01`, area_usage_sqm: '5',
  });

  await selectSeason(page, current.id);
  await openPlanningDestination(page, 'graphic-planning');
  await toggleGraphicEdit(page);
  const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.click(point.x, point.y);

  const panel = page.getByTestId('graphical-area-dimensions');
  const lengthInput = panel.getByRole('textbox', { name: 'Länge (m)' });
  const widthInput = panel.getByRole('textbox', { name: 'Breite (m)' });
  await expect(lengthInput).toHaveValue('25');
  await expect(widthInput).toHaveValue('0,75');

  // Trigger blocked resize and cancel inside the switched correction dialog -> previous size is restored.
  await lengthInput.fill('43,8');
  await widthInput.fill('5,4');
  await widthInput.press('Enter');

  const blocked = page.getByRole('dialog', {
    name: `Maße von „Karotten 1“ können für ${year} nicht geändert werden`,
  });
  await expect(blocked).toContainText('Karotten');
  await expect(blocked).toContainText('Wurde das Beet wirklich umgebaut? Lege zuerst die nächste Saison an und ändere die Maße dort.');
  await expect(blocked.getByRole('button', { name: 'Maße speichern' })).toHaveCount(0);
  await expect(blocked.getByRole('button', { name: 'Schließen' })).toBeVisible();
  await expect(blocked.getByRole('button', { name: 'Erneut prüfen' })).toBeVisible();

  await blocked.getByRole('button', { name: 'Falsche Maße berichtigen' }).click();
  const correction = page.getByRole('dialog', { name: 'Falsche Maße berichtigen' });
  await expect(correction.getByRole('heading', { name: 'Falsche Maße berichtigen' })).toBeFocused();
  await expect(correction).toContainText('43,8 × 5,4 m');
  await correction.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(correction).toBeHidden();
  await expect(lengthInput).toHaveValue('25');
  await expect(widthInput).toHaveValue('0,75');
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 25, width_m: 0.75 });

  // Repeat and confirm the correction -> saves the carried-over dimensions and keeps Undo working.
  await lengthInput.fill('43,8');
  await widthInput.fill('5,4');
  await widthInput.press('Enter');
  await blocked.getByRole('button', { name: 'Falsche Maße berichtigen' }).click();
  await expect(correction).toContainText('43,8 × 5,4 m');
  await correction.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(correction).toBeHidden();
  await expect(lengthInput).toHaveValue('43,8');
  await expect(widthInput).toHaveValue('5,4');
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 43.8, width_m: 5.4 });
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
    bed: bed.id, planting_date: `${year}-01-01`, area_usage_sqm: '5.00',
  });

  // Undo reverts the correction back to the previous measurements.
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(lengthInput).toHaveValue('25');
  await expect(widthInput).toHaveValue('0,75');
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 25, width_m: 0.75 });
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
  await expect(planLink).toHaveAttribute('href', `/app/planting-plans/${plan.id}?sourceSeason=${later.id}`);
  await expect(dialog.getByRole('radio', { name: 'Einträge behalten' })).toBeChecked();
  const [linked] = await Promise.all([page.waitForEvent('popup'), planLink.click()]);
  try {
    await linked.setViewportSize({ width: 390, height: 844 });
    await expect(linked.getByRole('heading', { name: 'Herbstsalat', exact: true })).toBeVisible();
    await expect(linked.getByRole('button', { name: 'Notiz oder Foto hinzufügen' })).toBeEnabled();
    await expect(linked.getByRole('button', { name: 'Aktive Saison wechseln' })).toContainText(String(year + 1));
    await expectNoHorizontalPageOverflow(linked);
    await expect(dialog).toBeVisible();
  } finally {
    await linked.close();
  }
  await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { bed: destination.id });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(planLink).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Erneut prüfen' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Nicht mehr verfügbar', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${detailPath}$`));
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(page.getByText('Nicht mehr verfügbar', { exact: true })).toHaveCount(0);
  expect(await apiRequest(page, 'GET', `/planting-plans/${earlier.id}/`)).toMatchObject({ bed: bed.id });
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({ bed: destination.id });
});

test('recorded use links to the exact plan and task and survives removal from Graphic after cancelling in List', async ({ page, request }, info) => {
  const scenario = `recorded-removal-dependencies-${info.workerIndex}`;
  test.setTimeout(75_000);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const year = new Date().getFullYear();
    const post = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const season = await post('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const { results: [location] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
    const field = await post('/fields/', { name: 'Recorded dependency parcel', location: location.id });
    const bed = await post('/beds/', { name: 'Recorded dependency bed', field: field.id, length_m: 10, width_m: 1 });
    const crop = await post('/crops/', { name: 'Synthetic recorded crop', growth_duration_days: 60 });
    const plan = await post('/planting-plans/', {
      crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-01-01`,
      cultivation_type: 'direct_sowing', actual_sowing_date: `${year}-01-01`, area_usage_sqm: '2',
    });
    const { results: events } = await apiRequest<{
      results: { id: number; source_key: string; due_date: string | null; status: string }[];
    }>(
      page, 'GET', `/tasks/?planting_plan=${plan.id}&origin=automatic`,
    );
    const sowingTask = events.find(task => task.source_key === `plan:${plan.id}:event:sowing`);
    expect(sowingTask).toBeDefined();
    const manualSowing = await post('/tasks/', {
      title: 'Direktsaat', planting_plan: plan.id, season: season.id, due_date: sowingTask?.due_date,
      status: sowingTask?.status,
    });
    const title = 'Synthetic checked work';
    const recordedTask = await post('/tasks/', {
      title, planting_plan: plan.id, season: season.id, due_date: `${year}-01-01`,
      description: 'Exact task recorded against this bed', status: 'completed',
    });
    const otherTask = await post('/tasks/', { title, field: field.id, season: season.id, due_date: `${year}-01-01` });
    await page.goto('/app/fields-beds');
    await selectSeason(page, season.id);
    await page.locator(`[role="row"][data-id="${bed.id}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Entfernen', exact: true }).click();
    const removal = page.getByRole('dialog', { name: '„Recorded dependency bed“ entfernen?' });
    const remove = removal.getByRole('button', { name: 'Entfernen', exact: true });
    await expect(removal.getByRole('radio', { name: 'Einträge behalten' })).toBeChecked();
    const planLink = removal.getByRole('link', { name: /Synthetic recorded crop/ });
    await expect(planLink).toHaveAttribute('href', `/app/planting-plans/${plan.id}?sourceSeason=${season.id}`);
    const taskLink = removal.getByRole('link', { name: /Synthetic checked work/ });
    await expect(taskLink).toHaveAttribute('href', `/app/dashboard?taskId=${recordedTask.id}&taskSeason=${season.id}`);
    await expect(removal.getByRole('link', { name: new RegExp(`^Direktsaat · .* · #${sowingTask?.id}$`) }))
      .toHaveAttribute('href', `/app/dashboard?taskId=${sowingTask?.id}&taskSeason=${season.id}`);
    await expect(removal.getByRole('link', { name: new RegExp(`^Direktsaat · .* · #${manualSowing.id}$`) }))
      .toHaveAttribute('href', `/app/dashboard?taskId=${manualSowing.id}&taskSeason=${season.id}`);
    const [taskPage] = await Promise.all([page.waitForEvent('popup'), taskLink.click()]);
    try {
      const taskDialog = taskPage.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
      await expect(taskDialog.getByRole('textbox', { name: 'Beschreibung' })).toHaveValue('Exact task recorded against this bed');
      await expect(remove).toBeEnabled();
      await expect(removal).toBeVisible();
    } finally {
      await taskPage.close();
    }
    await page.bringToFront();
    await expect(removal.getByRole('button', { name: 'Erneut prüfen' })).toHaveCount(0);
    await expect(planLink).toBeVisible();
    await expect(remove).toBeEnabled();
    await removal.getByRole('button', { name: 'Abbrechen' }).click();

    await openPlanningDestination(page, 'graphic-planning');
    await toggleGraphicEdit(page);
    const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
    await page.mouse.click(point.x, point.y);
    await page.keyboard.press('Delete');
    await expect(planLink).toBeVisible();
    await expect(taskLink).toHaveAttribute('href', `/app/dashboard?taskId=${recordedTask.id}&taskSeason=${season.id}`);
    await expect(remove).toBeEnabled();
    const committed = page.waitForResponse(response => response.url().endsWith('/growing-area-removal/confirm/') && response.ok());
    await remove.click();
    await committed;
    await expect(removal).toBeHidden();
    await expect(page.getByTestId(`bed-rect-${bed.id}`)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId(`bed-rect-${bed.id}`)).toHaveCount(0);
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({ bed: bed.id, historical_area: true, actual_sowing_date: `${year}-01-01` });
    expect(await apiRequest(page, 'GET', `/tasks/${recordedTask.id}/`)).toMatchObject({ status: 'completed' });
    expect(await apiRequest(page, 'GET', `/tasks/${otherTask.id}/`)).toMatchObject({ status: 'pending' });
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test('a later-season dependency can be deliberately deleted without removing its same-name neighbour', async ({ page, request }, info) => {
  const scenario = `future-removal-dependencies-${info.workerIndex}`;
  test.setTimeout(75_000);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
    const year = new Date().getFullYear();
    const post = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const current = await post('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const later = await post('/seasons/', { start_date: `${year + 1}-01-01`, end_date: `${year + 1}-12-31` });
    const location = await post('/locations/', { name: 'Future dependency site' });
    const field = await post('/fields/', { name: 'Future dependency parcel', location: location.id });
    const bed = await post('/beds/', { name: 'Future dependency bed', field: field.id, length_m: 10, width_m: 1 });
    const crop = await post('/crops/', { name: 'Synthetic future crop', growth_duration_days: 20 });
    const createPlan = (plantingDate: string) => post('/planting-plans/', {
      crop: crop.id, bed: bed.id, season: later.id, planting_date: plantingDate,
      cultivation_type: 'direct_sowing', area_usage_sqm: '2',
    });
    const intended = await createPlan(`${year + 1}-03-01`);
    const neighbour = await createPlan(`${year + 1}-05-01`);
    const task = await post('/tasks/', {
      title: 'Synthetic future task', planting_plan: intended.id, season: later.id,
      due_date: `${year + 1}-03-05`, description: 'Pending work in its own season',
    });
    const detailPath = `/app/planting-plans/${intended.id}`;
    await page.goto(detailPath);
    await selectSeason(page, current.id);
    await expect(page.getByRole('heading', { name: 'Synthetic future crop', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Weitere Aktionen', exact: true })).toHaveCount(0);

    await page.goto(`/app/fields-beds/beds/${bed.id}`);
    await page.getByRole('button', { name: 'Entfernen', exact: true }).click();
    const removal = page.getByRole('dialog', { name: '„Future dependency bed“ entfernen?' });
    const intendedLink = removal.locator(`a[href="${detailPath}?sourceSeason=${later.id}"]`);
    const neighbourLink = removal.locator(`a[href="/app/planting-plans/${neighbour.id}?sourceSeason=${later.id}"]`);
    await expect(intendedLink).toContainText(`1.3.${year + 1}`);
    await expect(neighbourLink).toContainText(`1.5.${year + 1}`);
    const taskLink = removal.getByRole('link', { name: /Synthetic future task/ });
    await expect(taskLink).toHaveAttribute('href', `/app/dashboard?taskId=${task.id}&taskSeason=${later.id}`);
    const [taskPage] = await Promise.all([page.waitForEvent('popup'), taskLink.click()]);
    try {
      const taskDialog = taskPage.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
      const description = taskDialog.getByRole('textbox', { name: 'Beschreibung' });
      await expect(description).toHaveValue('Pending work in its own season');
      await description.fill('Reviewed in the later season');
      const savedTask = taskPage.waitForResponse(response => response.url().includes(`/api/tasks/${task.id}/`)
        && response.request().method() === 'PATCH');
      await taskDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
      const response = await savedTask;
      expect(response.status()).toBe(200);
      expect(await response.request().headerValue('x-season-id')).toBe(String(later.id));
      await expect(taskDialog).toBeHidden();
      await expect(removal.getByRole('button', { name: 'Entfernen', exact: true })).toBeEnabled();
    } finally {
      await taskPage.close();
    }
    const [detail] = await Promise.all([page.waitForEvent('popup'), intendedLink.click()]);
    try {
      await detail.getByRole('button', { name: 'Notiz oder Foto hinzufügen' }).click();
      await detail.getByRole('textbox', { name: 'Notizen' }).fill('Scoped future plan note');
      const saved = detail.waitForResponse(response => response.url().includes(`/api/planting-plans/${intended.id}/`)
        && response.request().method() === 'PATCH');
      await detail.getByRole('button', { name: 'Speichern', exact: true }).click();
      const saveResponse = await saved;
      expect(saveResponse.status()).toBe(200);
      expect(await saveResponse.request().headerValue('x-season-id')).toBe(String(later.id));
      const actions = detail.getByRole('button', { name: 'Weitere Aktionen', exact: true });
      const openDelete = async () => {
        await actions.click();
        await detail.getByRole('menuitem', { name: 'Löschen', exact: true }).click();
        return detail.getByRole('dialog', { name: 'Anbauplan löschen', exact: true });
      };
      const confirmation = await openDelete();
      await confirmation.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(confirmation).toBeHidden();
      expect(await apiRequest(page, 'GET', `/planting-plans/${intended.id}/`)).toMatchObject({ season: later.id });
      await openDelete();
      const deletion = detail.waitForResponse(response => response.url().includes(`/api/planting-plans/${intended.id}/`)
        && response.request().method() === 'DELETE');
      await confirmation.getByRole('button', { name: 'Löschen', exact: true }).click();
      const response = await deletion;
      expect(response.status()).toBe(204);
      expect(await response.request().headerValue('x-season-id')).toBe(String(later.id));
      await expect(detail).toHaveURL(url => url.pathname === '/app/planting-plans');
      await expect(removal).toBeVisible();
    } finally {
      await detail.close();
    }
    await page.bringToFront();
    await expect(removal.getByRole('button', { name: 'Erneut prüfen' })).toHaveCount(0);
    await expect(intendedLink).toHaveCount(0);
    await expect(neighbourLink).toBeVisible();
    await expect(removal.getByRole('button', { name: 'Entfernen', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => localStorage.getItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`))).toBe(String(current.id));
    expect(await apiRequest(page, 'GET', `/planting-plans/${neighbour.id}/`)).toMatchObject({ bed: bed.id, season: later.id });
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test.describe('phone removal', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true });

  test('reviews actuals and deletes the displayed entries together, then undoes the same identities', async ({ page, request }, info) => {
    const scenario = `phone-area-removal-${info.workerIndex}`;
    try {
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const year = new Date().getFullYear();
      const post = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
      const season = await post('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
      const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
      const field = await post('/fields/', { name: 'Süd', location: site.id });
      const bed = await post('/beds/', { name: 'Frühlingsbeet', field: field.id, length_m: 10, width_m: 1 });
      const crop = await post('/crops/', { name: 'Frühlingssalat', growth_duration_days: 45 });
      const plan = await post('/planting-plans/', { crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-01-01`,
        actual_sowing_date: `${year}-01-01`, cultivation_type: 'direct_sowing', area_usage_sqm: '2' });
      const done = await post('/tasks/', { title: 'Ernte wiegen', planting_plan: plan.id, season: season.id,
        status: 'completed', due_date: `${year}-02-15` });
      await page.goto(`/app/fields-beds/beds/${bed.id}`);
      await selectSeason(page, season.id);
      await page.getByRole('button', { name: 'Entfernen', exact: true }).tap();
      const dialog = page.getByRole('dialog', { name: '„Frühlingsbeet“ entfernen?' });
      const keep = dialog.getByRole('radio', { name: 'Einträge behalten' });
      const alsoDelete = dialog.getByRole('radio', { name: 'Anbaupläne und Aufgaben mitlöschen' });
      await expect(keep).toBeChecked();
      await keep.focus();
      await page.keyboard.press('ArrowDown');
      await expect(alsoDelete).toBeChecked();
      await expect(dialog).toContainText('erledigte Aufgaben: 1');
      await expect(dialog).toContainText('Ernte wiegen');
      await expect(dialog.getByRole('button', { name: 'Erneut prüfen' })).toHaveCount(0);
      await expectNoHorizontalPageOverflow(page);
      const confirm = dialog.getByRole('button', { name: 'Fläche und Einträge löschen' });
      const saved = page.waitForResponse(r => r.url().endsWith('/growing-area-removal/confirm/') && r.ok());
      await confirm.tap();
      await saved;
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: 'Rückgängig', exact: true }).tap();
      await expect(page.getByRole('button', { name: 'Entfernen', exact: true })).toBeVisible();
      expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
        id: plan.id, bed: bed.id, actual_sowing_date: `${year}-01-01`, historical_area: false,
      });
      expect(await apiRequest(page, 'GET', `/tasks/${done.id}/`)).toMatchObject({
        id: done.id, planting_plan: plan.id, status: 'completed',
      });
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
});

test.describe('measurement dialog cancel in Growing Areas table (#3406)', () => {
  const countPutRequests = (page: Page, pathPattern: RegExp): { count: number } => {
    const counter = { count: 0 };
    page.on('request', (req) => {
      if (req.method() === 'PUT' && pathPattern.test(new URL(req.url()).pathname)) {
        counter.count += 1;
      }
    });
    return counter;
  };

  test('cancelling a refused bed measurement dialog by mouse, keyboard, or Escape stays closed and allows correcting or discarding', async ({
    page, request,
  }, info) => {
    const scenario = `geometry-dialog-cancel-bed-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const year = new Date().getFullYear() + 1;
      const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
        start_date: `${year}-01-01`, end_date: `${year}-12-31`,
      });
      const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
      const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
        name: 'Kürzungsparzelle', location: site.id, length_m: 30, width_m: 10,
      });
      const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name: 'Vollbeet 20', field: field.id, length_m: 20, width_m: 0.75,
      });
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
        name: 'Möhren', growth_duration_days: 70, harvest_duration_days: 20,
      });
      await apiRequest(page, 'POST', '/planting-plans/', {
        crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-05-01`, area_usage_sqm: '15',
      });

      await page.goto('/app/fields-beds');
      await selectSeason(page, season.id);
      const bedRow = page.locator(`[role="row"][data-id="${bed.id}"]`);
      const lengthCell = bedRow.locator('[role="gridcell"][data-field="length_m"]');
      await expect(lengthCell).toContainText('20');

      const puts = countPutRequests(page, new RegExp(`^/api/beds/${bed.id}/$`));
      const dialog = page.getByRole('dialog', { name: 'Maße von „Vollbeet 20“ ändern' });
      const cancelButton = dialog.getByRole('button', { name: 'Abbrechen' });
      const saveButton = dialog.getByRole('button', { name: 'Maße speichern' });

      // 1. Trigger refused geometry dialog and cancel with mouse click.
      await lengthCell.dblclick();
      const lengthInput = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await expect(lengthInput).toBeVisible();
      await lengthInput.fill('18,3');
      await lengthInput.press('Enter');

      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText('Die Anbaupläne belegen hier bis zu 15 m², die Fläche hätte nur 13,7 m².');
      await expect(saveButton).toBeDisabled();
      expect(puts.count).toBe(1);

      await cancelButton.click();
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(dialog).toHaveCount(0);
      expect(puts.count).toBe(1);
      await expect(page.getByRole('alert').filter({ hasText: 'Die Maße wurden nicht geändert.' })).toBeVisible();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);

      // 2. Re-trigger and cancel with keyboard Enter on Abbrechen.
      await lengthInput.click();
      await lengthInput.press('Enter');
      await expect(dialog).toBeVisible();
      expect(puts.count).toBe(2);
      await expect(cancelButton).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(dialog).toHaveCount(0);
      expect(puts.count).toBe(2);
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);

      // 3. Re-trigger and cancel with keyboard Space on Abbrechen.
      await lengthInput.click();
      await lengthInput.press('Enter');
      await expect(dialog).toBeVisible();
      expect(puts.count).toBe(3);
      await expect(cancelButton).toBeFocused();
      await page.keyboard.press('Space');
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(dialog).toHaveCount(0);
      expect(puts.count).toBe(3);
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);

      // 4. Re-trigger and cancel with Escape — same result as mouse/Enter/Space.
      await lengthInput.click();
      await lengthInput.press('Enter');
      await expect(dialog).toBeVisible();
      expect(puts.count).toBe(4);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(dialog).toHaveCount(0);
      expect(puts.count).toBe(4);
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);

      // 5. Discard after cancelling keeps previous measurements, also after reload.
      await page.getByTestId('grid-edit-discard-changes').click();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
      await expect(lengthCell).toContainText('20');
      expect(puts.count).toBe(4);
      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(lengthCell).toContainText('20');
      expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 20, width_m: 0.75 });

      // 6. After cancelling, correcting the length and clicking elsewhere on the page still saves it.
      await lengthCell.dblclick();
      await expect(lengthInput).toBeVisible();
      await lengthInput.fill('18,3');
      await lengthInput.press('Enter');
      await expect(dialog).toBeVisible();
      expect(puts.count).toBe(5);
      await cancelButton.click();
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(dialog).toHaveCount(0);
      expect(puts.count).toBe(5);

      await lengthInput.click();
      await lengthInput.fill('22');
      await page.waitForTimeout(300);
      await page.locator('h1', { hasText: 'Anbauflächen' }).click();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
      await expect(lengthCell).toContainText('22');
      expect(puts.count).toBe(6);

      await page.reload();
      await page.waitForLoadState('networkidle');
      await expect(lengthCell).toContainText('22');
      const updatedGeometry = await apiRequest<{ results: Array<{ length_m: number; width_m: number }> }>(
        page, 'GET', `/growing-area-geometry/?season=${season.id}&kind=bed&ids=${bed.id}`,
      );
      expect(updatedGeometry.results[0]).toMatchObject({ length_m: 22, width_m: 0.75 });
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  test('cancelling a confirmable dialog and refused parcel/location dialogs stays closed without extra saves', async ({
    page, request,
  }, info) => {
    const scenario = `geometry-dialog-cancel-areas-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const currentYear = new Date().getFullYear();
      const nextYear = currentYear + 1;
      const currentSeason = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
        start_date: `${currentYear}-01-01`, end_date: `${currentYear}-12-31`,
      });
      const nextSeason = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
        start_date: `${nextYear}-01-01`, end_date: `${nextYear}-12-31`,
      });
      const { results: [site] } = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/locations/');
      await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { length_m: 30, width_m: 20 });
      const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
        name: 'Prüfparzelle', location: site.id, length_m: 20, width_m: 10,
      });
      const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name: 'Prüfbeet', field: field.id, length_m: 10, width_m: 1,
      });
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
        name: 'Lauch', growth_duration_days: 70, harvest_duration_days: 20,
      });
      await apiRequest(page, 'POST', '/planting-plans/', {
        crop: crop.id, bed: bed.id, season: currentSeason.id, planting_date: `${currentYear}-01-01`, area_usage_sqm: '2',
      });
      await apiRequest(page, 'POST', '/planting-plans/', {
        crop: crop.id, parcel: field.id, season: nextSeason.id, placement_mode: 'individual_parcel',
        planting_date: `${nextYear}-05-01`, individual_positions: [{ x_m: 8, y_m: 15 }],
      });
      await apiRequest(page, 'POST', '/planting-plans/', {
        crop: crop.id, site: site.id, season: nextSeason.id, placement_mode: 'individual_site',
        planting_date: `${nextYear}-05-01`, individual_positions: [{ x_m: 15, y_m: 25 }],
      });

      await page.goto('/app/fields-beds');
      await selectSeason(page, currentSeason.id);

      // 1. Confirmable bed dialog: blocked current season -> choose next season -> Save enabled -> click Abbrechen.
      const bedPuts = countPutRequests(page, new RegExp(`^/api/beds/${bed.id}/$`));
      const bedRow = page.locator(`[role="row"][data-id="${bed.id}"]`);
      await bedRow.locator('[role="gridcell"][data-field="width_m"]').dblclick();
      const bedWidthInput = page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
      await bedWidthInput.fill('1,5');
      await bedWidthInput.press('Enter');

      const blockedBedDialog = page.getByRole('dialog', {
        name: `Maße von „Prüfbeet“ können für ${currentYear} nicht geändert werden`,
      });
      await expect(blockedBedDialog).toBeVisible();
      expect(bedPuts.count).toBe(1);
      await blockedBedDialog.getByRole('button', { name: `Saison ${nextYear} wählen` }).click();

      const confirmableBedDialog = page.getByRole('dialog', { name: 'Maße von „Prüfbeet“ ändern' });
      await expect(confirmableBedDialog).toBeVisible();
      await expect(confirmableBedDialog.getByRole('button', { name: 'Maße speichern' })).toBeEnabled();
      expect(bedPuts.count).toBe(1);

      await confirmableBedDialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(confirmableBedDialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(confirmableBedDialog).toHaveCount(0);
      expect(bedPuts.count).toBe(1);
      await page.getByTestId('grid-edit-discard-changes').click();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
      expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 10, width_m: 1 });

      await selectSeason(page, nextSeason.id);

      // 2. Parcel (field) refused dialog when shortening width below a placed individual plant.
      const fieldPuts = countPutRequests(page, new RegExp(`^/api/fields/${field.id}/$`));
      const fieldRow = page.locator(`[role="row"][data-id="field-${field.id}"]`);
      await fieldRow.locator('[role="gridcell"][data-field="width_m"]').dblclick();
      const fieldWidthInput = page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
      await fieldWidthInput.fill('5');
      await fieldWidthInput.press('Enter');

      const fieldDialog = page.getByRole('dialog', { name: 'Maße von „Prüfparzelle“ ändern' });
      await expect(fieldDialog).toBeVisible();
      expect(fieldPuts.count).toBe(1);

      await fieldDialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(fieldDialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(fieldDialog).toHaveCount(0);
      expect(fieldPuts.count).toBe(1);
      await expect(fieldRow.locator('[role="gridcell"][data-field="width_m"]')).toBeFocused();
      await page.getByTestId('grid-edit-discard-changes').click();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
      expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 20, width_m: 10 });

      // 3. Location refused dialog when shortening length below a placed site-level plant.
      const locationPuts = countPutRequests(page, new RegExp(`^/api/locations/${site.id}/$`));
      const locationRow = page.locator(`[role="row"][data-id="location-${site.id}"]`);
      await locationRow.locator('[role="gridcell"][data-field="length_m"]').dblclick();
      const locationLengthInput = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await locationLengthInput.fill('20');
      await locationLengthInput.press('Enter');

      const locationDialog = page.getByRole('dialog', { name: `Maße von „${site.name}“ ändern` });
      await expect(locationDialog).toBeVisible();
      expect(locationPuts.count).toBe(1);

      await locationDialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(locationDialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(locationDialog).toHaveCount(0);
      expect(locationPuts.count).toBe(1);

      // The focus returns to the edited length, so a correction typed at once does not rename the location (#3459).
      await expect(locationRow.locator('[role="gridcell"][data-field="length_m"]')).toBeFocused();
      await page.keyboard.type('31');
      await expect(locationLengthInput).toHaveValue('31');
      await expect(locationRow.locator('[data-field="name"] input')).toHaveValue(site.name);
      await page.getByTestId('grid-edit-discard-changes').click();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
      expect(await apiRequest(page, 'GET', `/locations/${site.id}/`)).toMatchObject({ length_m: 30, width_m: 20 });
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
});

test.describe('measurement dialog cancel in the phone form (#3459)', () => {
  for (const [width, height] of [[375, 800], [800, 375]]) {
    test(`cancelling is no failed save at ${width}x${height}, a real failure still is`, async ({
      browser, request,
    }, info) => {
      const scenario = `geometry-dialog-cancel-phone-${width}-${info.workerIndex}`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const year = new Date().getFullYear() + 1;
        const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
          start_date: `${year}-01-01`, end_date: `${year}-12-31`,
        });
        const { results: [site] } = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/locations/');
        await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { length_m: 30, width_m: 20 });
        const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
          name: 'Telefonparzelle', location: site.id, length_m: 25, width_m: 10,
        });
        const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
          name: 'Telefonbeet', field: field.id, length_m: 20, width_m: 0.75,
        });
        const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
          name: 'Möhren', growth_duration_days: 70, harvest_duration_days: 20,
        });
        await apiRequest(page, 'POST', '/planting-plans/', {
          crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-05-01`, area_usage_sqm: '15',
        });
        await apiRequest(page, 'POST', '/planting-plans/', {
          crop: crop.id, site: site.id, season: season.id, placement_mode: 'individual_site',
          planting_date: `${year}-05-01`, individual_positions: [{ x_m: 15, y_m: 27 }],
        });
        await page.goto('/app/fields-beds');
        await selectSeason(page, season.id);

        const sheet = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: /bearbeiten$/ }) });
        const openSheet = async (rowId: string, name: string) => {
          await page.locator(`[data-hierarchy-mobile-row-id="${rowId}"]`)
            .getByRole('button', { name: new RegExp(`^${name}`) }).tap();
          await expect(sheet).toBeVisible();
        };
        const cancelNewLength = async (dialogName: string, length: string) => {
          await sheet.getByLabel('Länge (m)', { exact: true }).fill(length);
          await sheet.getByRole('button', { name: 'Speichern', exact: true }).tap();
          const dialog = page.getByRole('dialog', { name: `Maße von „${dialogName}“ ändern` });
          await dialog.getByRole('button', { name: 'Abbrechen' }).tap();
          await expect(dialog).toHaveCount(0);
          await expect(sheet.getByRole('alert')).toHaveText('Die Maße wurden nicht geändert.');
          await expect(page.getByText(/Fehler beim Speichern|Request failed|409/)).toHaveCount(0);
          await expectNoHorizontalPageOverflow(page);
        };
        const closeSheet = async () => {
          await sheet.getByRole('button', { name: 'Schließen' }).tap();
          await page.getByRole('button', { name: 'Verwerfen', exact: true }).tap();
          await expect(sheet).toHaveCount(0);
          await expect(page.getByText(/Fehler beim Speichern|Request failed|Erneut versuchen/)).toHaveCount(0);
        };

        await openSheet(`location-${site.id}`, site.name);
        await cancelNewLength(site.name, '20');
        await closeSheet();

        await page.getByRole('button', { name: `Aufklappen: ${site.name}`, exact: true }).tap();
        await page.getByRole('button', { name: 'Aufklappen: Telefonparzelle', exact: true }).tap();
        await openSheet(String(bed.id), 'Telefonbeet');
        await cancelNewLength('Telefonbeet', '18,3');
        await closeSheet();

        await page.route(`**/api/beds/${bed.id}/**`, route => (
          route.request().method() === 'PUT' ? route.abort() : route.continue()
        ));
        await openSheet(String(bed.id), 'Telefonbeet');
        await sheet.getByLabel('Länge (m)', { exact: true }).fill('19');
        await sheet.getByRole('button', { name: 'Speichern', exact: true }).tap();
        await expect(sheet.getByRole('alert')).toHaveText('Fehler beim Speichern des Beets');
        await expect(page.getByRole('button', { name: 'Erneut versuchen', includeHidden: true })).toBeAttached();
      } finally {
        await resetE2EScenario(request, scenario);
        await context.close();
      }
    });
  }
});

test.describe('measurement dialog cancel by touch on tablet grid (#3406)', () => {
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true });

  test('tapping Abbrechen on a refused bed measurement dialog closes it without reopening', async ({
    page, request,
  }, info) => {
    const scenario = `geometry-dialog-cancel-touch-${info.workerIndex}`;
    try {
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const year = new Date().getFullYear() + 1;
      const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
        start_date: `${year}-01-01`, end_date: `${year}-12-31`,
      });
      const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
      const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
        name: 'Touchparzelle', location: site.id, length_m: 30, width_m: 10,
      });
      const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name: 'Touchbeet', field: field.id, length_m: 20, width_m: 0.75,
      });
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
        name: 'Spinat', growth_duration_days: 50, harvest_duration_days: 15,
      });
      await apiRequest(page, 'POST', '/planting-plans/', {
        crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-05-01`, area_usage_sqm: '15',
      });

      await page.goto('/app/fields-beds');
      await selectSeason(page, season.id);

      let bedPuts = 0;
      page.on('request', (req) => {
        if (req.method() === 'PUT' && new URL(req.url()).pathname === `/api/beds/${bed.id}/`) {
          bedPuts += 1;
        }
      });

      const bedRow = page.locator(`[role="row"][data-id="${bed.id}"]`);
      await bedRow.locator('[role="gridcell"][data-field="length_m"]').tap();
      const lengthInput = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await expect(lengthInput).toBeVisible();
      await lengthInput.fill('18,3');
      await lengthInput.press('Enter');

      const dialog = page.getByRole('dialog', { name: 'Maße von „Touchbeet“ ändern' });
      await expect(dialog).toBeVisible();
      expect(bedPuts).toBe(1);

      await dialog.getByRole('button', { name: 'Abbrechen' }).tap();
      await expect(dialog).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(dialog).toHaveCount(0);
      expect(bedPuts).toBe(1);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
});


test.describe('shortening the planting plans with their bed (#3357)', () => {
  type SavedPlan = { area_usage_sqm: number | string; row_count: number | null; row_length_m: string | null };

  async function setup(page: Page) {
    const year = new Date().getFullYear() + 1;
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Kürzungsparzelle', location: site.id, length_m: 30, width_m: 10,
    });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Beet 1', field: field.id, length_m: 20, width_m: 1.2,
    });
    const plans: number[] = [];
    for (const [name, planted, rows] of [
      ['Möhren', `${year}-03-01`, { row_count: 4, row_length_m: '20' }], ['Spinat', `${year}-08-01`, {}],
    ] as const) {
      const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
        name, growth_duration_days: 50, harvest_duration_days: 15, row_spacing_cm: 30, distance_within_row_cm: 10,
      });
      plans.push((await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
        crop: crop.id, bed: bed.id, season: season.id, planting_date: planted, area_usage_sqm: '24', ...rows,
      })).id);
    }
    await page.goto('/app/fields-beds');
    await selectSeason(page, season.id);
    return { season, site, field, bed, plans };
  }

  const savedPlans = async (page: Page, plans: number[]) => Promise.all(plans.map(async (id) => {
    const plan = await apiRequest<SavedPlan>(page, 'GET', `/planting-plans/${id}/`);
    return [Number(plan.area_usage_sqm), plan.row_count, plan.row_length_m && Number(plan.row_length_m)];
  }));
  const before = [[24, 4, 20], [24, null, null]];
  const after = [[21.6, 4, 18], [21.6, null, null]];

  test('saves the bed and its plans with the keyboard, and one undo restores and redoes both', async ({ page, request }, info) => {
    const scenario = `geometry-shorten-plans-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const { bed, plans } = await setup(page);
      const lengthCell = page.locator(`[role="row"][data-id="${bed.id}"] [role="gridcell"][data-field="length_m"]`);
      await lengthCell.dblclick();
      const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await input.fill('18');
      await input.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Maße von „Beet 1“ ändern' });
      await expect(dialog).toContainText('Möhren / Beet 1: 24 → 21,6 m² · Reihenlänge 20 → 18 m');
      await expect(dialog).toContainText('Spinat / Beet 1: 24 → 21,6 m²');
      await expect(dialog.getByRole('button', { name: 'Maße speichern' })).toBeDisabled();

      // Cancelling changes nothing.
      await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      expect(await savedPlans(page, plans)).toEqual(before);

      await input.click();
      await input.press('Enter');
      const accept = dialog.getByRole('button', { name: 'Beet und Anbaupläne kürzen' });
      await expect(accept).toBeVisible();
      for (let presses = 0; presses < 12 && !await accept.evaluate(node => node === document.activeElement); presses += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(accept).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText(/gelten 18 × 1,2 m \(21,6 m²\)/)).toBeVisible();
      await page.reload();
      await expect(lengthCell).toContainText('18');
      expect(await savedPlans(page, plans)).toEqual(after);

      for (const [entry, length, values] of [
        ['Maße von Beet 1 geändert', '20', before], ['Wiederhergestellt: Maße von Beet 1 geändert', '18', after],
      ] as const) {
        await page.getByRole('button', { name: deNavigation.globalMenu.moreActions, exact: true }).click();
        await page.getByRole('menuitem', {
          name: deNavigation.commandPalette.commands.openVersionHistory, exact: true,
        }).click();
        const history = page.getByRole('dialog', { name: deNavigation.commandPalette.versionHistoryTitle, exact: true });
        await history.getByRole('listitem').filter({ hasText: entry }).first().getByRole('button', { name: deNavigation.globalMenu.moreActions, exact: true }).click();
        await page.getByRole('menuitem', { name: deCrops.history.batch.undo, exact: true }).click();
        const reverted = page.waitForResponse(r => r.url().endsWith('/revert/'));
        await page.getByRole('dialog', { name: deCrops.history.batch.undo, exact: true })
          .getByRole('button', { name: deCrops.history.batch.undo, exact: true }).click();
        expect((await reverted).status()).toBe(200);
        await expect(lengthCell).toContainText(length);
        expect(await savedPlans(page, plans)).toEqual(values);
      }
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  test('updates the planned plant counts without loading the page again (#3617)', async ({ page, request }, info) => {
    const scenario = `geometry-shorten-counts-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const { site, field, bed, plans } = await setup(page);
      await showPlantCounts(page);
      await page.locator(`[role="row"][data-id="${bed.id}"]`)
        .getByRole('button', { name: 'Eintrag aufklappen', exact: true }).click();
      const parents = [`location-${site.id}`, `field-${field.id}`, bed.id];
      const planRow = page.locator(`[role="row"][data-id="individual-plan-${plans[0]}"]`);
      for (const id of parents) await expect(countCell(page, id)).toHaveText('≈ 1.600');
      await expect(countCell(page, `individual-plan-${plans[0]}`)).toHaveText('800');

      const requests: string[] = [];
      let releasePlans = () => {};
      let releaseBed = () => {};
      const plansHeld = new Promise<void>((resolve) => { releasePlans = resolve; });
      const bedHeld = new Promise<void>((resolve) => { releaseBed = resolve; });
      let confirmed = false;
      await page.route(url => url.pathname.endsWith('/planting-plans/')
        && url.searchParams.has('growing_area_hierarchy'), async (route) => {
        requests.push('plans');
        await plansHeld;
        await route.continue();
      });
      await page.route(`**/api/beds/${bed.id}/`, async (route) => {
        if (!['PUT', 'PATCH'].includes(route.request().method())) return route.continue();
        requests.push('bed');
        if (confirmed) await bedHeld;
        await route.continue();
      });
      page.on('response', (response) => {
        if (!response.url().endsWith('/growing-area-geometry/confirm/')) return;
        confirmed = true;
        requests.push('confirmed');
      });

      await page.locator(`[role="row"][data-id="${bed.id}"] [role="gridcell"][data-field="length_m"]`).dblclick();
      const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await input.fill('18');
      await input.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Maße von „Beet 1“ ändern' });
      await dialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(dialog).toHaveCount(0);
      expect(requests).toEqual(['bed']);
      const position = await planRow.boundingBox();

      await input.click();
      await input.press('Enter');
      await dialog.getByRole('button', { name: 'Beet und Anbaupläne kürzen' }).click();
      // While the plans load again, the rows and their counts stay where they are.
      await expect.poll(() => requests).toContain('plans');
      await expect(dialog).toHaveCount(0);
      await expect(countCell(page, `individual-plan-${plans[0]}`)).toHaveText('800');
      await expect(countCell(page, bed.id)).toHaveText('≈ 1.600');
      expect(await planRow.boundingBox()).toEqual(position);

      // The confirmation alone has saved the plans: the bed's follow-up save is still held.
      releasePlans();
      await expect(countCell(page, `individual-plan-${plans[0]}`)).toHaveText('720');
      for (const id of parents) await expect(countCell(page, id)).toHaveText('≈ 1.440');
      expect(requests.indexOf('confirmed')).toBeLessThan(requests.indexOf('plans'));
      releaseBed();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
      await expect(countCell(page, bed.id)).toHaveText('≈ 1.440');
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  for (const [width, height] of [[375, 800], [800, 375]]) {
    test(`updates the planned plant counts on the phone list at ${width}x${height} (#3617)`, async ({ browser, request }, info) => {
      const scenario = `geometry-shorten-counts-${width}-${info.workerIndex}`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const { site, field, bed, plans } = await setup(page);
        const expand = async (id: string | number) => {
          await phoneRow(page, id).getByRole('button', { name: /^Aufklappen:/ }).tap();
        };
        if (await phoneRow(page, bed.id).count() === 0) {
          if (await phoneRow(page, `field-${field.id}`).count() === 0) await expand(`location-${site.id}`);
          await expand(`field-${field.id}`);
        }
        await expand(bed.id);
        const plan = phoneRow(page, `individual-plan-${plans[0]}`);
        await expect(plan).toContainText('Geplante Pflanzen 800');
        await expect(phoneRow(page, bed.id)).toContainText('Geplante Pflanzen ≈ 1.600');

        await phoneRow(page, bed.id).getByRole('button', { name: /^Beet 1/ }).tap();
        const sheet = page.getByRole('dialog', { name: 'Beet bearbeiten' });
        await sheet.getByLabel('Länge (m)', { exact: true }).fill('18');
        await sheet.getByRole('button', { name: 'Speichern' }).tap();
        const dialog = page.getByRole('dialog', { name: 'Maße von „Beet 1“ ändern' });
        await dialog.getByRole('button', { name: 'Beet und Anbaupläne kürzen' }).tap();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(plan).toContainText('Geplante Pflanzen 720');
        for (const id of [`location-${site.id}`, `field-${field.id}`, bed.id]) {
          await expect(phoneRow(page, id)).toContainText('Geplante Pflanzen ≈ 1.440');
        }
        await expectNoHorizontalPageOverflow(page);
      } finally {
        await resetE2EScenario(request, scenario);
        await context.close();
      }
    });
  }

  for (const [width, height] of [[375, 800], [800, 375]]) {
    test(`offers it by touch at ${width}x${height}`, async ({ browser, request }, info) => {
      const scenario = `geometry-shorten-plans-${width}-${info.workerIndex}`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const { season, bed, plans } = await setup(page);
        await page.goto(`/app/fields-beds/beds/${bed.id}`);
        await selectSeason(page, season.id);
        await page.getByRole('button', { name: 'Bearbeiten', exact: true }).tap();
        await page.getByRole('textbox', { name: 'Länge (m)' }).fill('18');
        await page.getByRole('button', { name: 'Speichern', exact: true }).tap();
        const dialog = page.getByRole('dialog', { name: 'Maße von „Beet 1“ ändern' });
        const accept = dialog.getByRole('button', { name: 'Beet und Anbaupläne kürzen' });
        await accept.scrollIntoViewIfNeeded();
        await expect(accept).toBeInViewport({ ratio: 1 });
        await expectNoHorizontalPageOverflow(page);
        await accept.tap();
        await expect(dialog).toHaveCount(0);
        expect(await savedPlans(page, plans)).toEqual(after);
      } finally {
        await resetE2EScenario(request, scenario);
        await context.close();
      }
    });
  }
});

// Beds follow when the length of their parcel changes (#3358): eight beds as long as the
// parcel (20 m) and one of 12 m.
test.describe('beds follow the length of their parcel (#3358)', () => {
  interface Setup { season: number; site: number; field: number; beds: number[]; plans: number[] }

  async function setup(page: Page, { planArea }: { planArea?: string } = {}): Promise<Setup> {
    const year = new Date().getFullYear() + 1;
    const post = (path: string, data: Record<string, unknown>) => (
      apiRequest<{ id: number }>(page, 'POST', path, data)
    );
    const season = await post('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const { results: [site] } = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
    const field = await post('/fields/', { name: 'Längenparzelle', location: site.id, length_m: 20, width_m: 10 });
    const beds: number[] = [];
    for (let number = 1; number <= 9; number += 1) {
      beds.push((await post('/beds/', {
        name: `Beet ${number}`, field: field.id, length_m: number === 9 ? 12 : 20, width_m: 0.75,
      })).id);
    }
    const plans: number[] = [];
    if (planArea) {
      const crop = await post('/crops/', {
        name: 'Möhren', growth_duration_days: 50, harvest_duration_days: 15,
        row_spacing_cm: 30, distance_within_row_cm: 10,
      });
      for (const bed of beds.slice(0, 2)) {
        plans.push((await post('/planting-plans/', {
          crop: crop.id, bed, season: season.id, planting_date: `${year}-03-01`, area_usage_sqm: planArea,
        })).id);
      }
    }
    return { season: season.id, site: site.id, field: field.id, beds, plans };
  }

  async function open(page: Page, path: string, season: number | null): Promise<void> {
    await page.goto(path);
    await page.evaluate((id) => {
      const key = `activeSeasonId:${localStorage.getItem('activeProjectId')}`;
      if (id === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(id));
    }, season);
    await page.reload();
    await page.waitForLoadState('networkidle');
  }

  /** Lengths recorded for the season, as the server holds them. */
  async function lengths(page: Page, { season, field, beds }: Setup): Promise<[number, number[]]> {
    const read = async (kind: string, ids: number[]) => {
      const { results } = await apiRequest<{ results: Array<{ id: number; length_m: number }> }>(
        page, 'GET', `/growing-area-geometry/?season=${season}&kind=${kind}&ids=${ids.join(',')}`,
      );
      return ids.map(id => results.find(entry => entry.id === id)?.length_m ?? 0);
    };
    return [(await read('field', [field]))[0], await read('bed', beds)];
  }

  const areas = (page: Page, plans: number[]) => Promise.all(plans.map(async id => Number(
    (await apiRequest<{ area_usage_sqm: string }>(page, 'GET', `/planting-plans/${id}/`)).area_usage_sqm,
  )));

  const all = (length: number, last = 12) => [...Array<number>(8).fill(length), last];
  const message = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text });

  const lengthCell = (page: Page, id: string) => page.locator(
    `[role="row"][data-id="${id}"] [role="gridcell"][data-field="length_m"]`,
  );

  async function enterLength(page: Page, field: number, value: string): Promise<void> {
    await lengthCell(page, `field-${field}`).dblclick();
    const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
    await input.fill(value);
    await input.press('Enter');
  }

  async function pressByKeyboard(page: Page, name: string): Promise<void> {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    await button.focus();
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
  }

  test('saves without a dialog in the list and shows the new lengths at once', async ({ page, request }, info) => {
    const scenario = `parcel-length-list-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const data = await setup(page);
      const [first, , , , , , , , short] = data.beds;
      await open(page, '/app/fields-beds', data.season);

      await enterLength(page, data.field, '18');
      await expect(message(page, '8 Beete auch von 20 auf 18 m geändert.')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(lengthCell(page, String(first))).toHaveText(/^18/);
      await expect(lengthCell(page, String(short))).toHaveText(/^12/);
      expect(await lengths(page, data)).toEqual([18, all(18)]);

      // One undo for the parcel and its beds.
      await pressByKeyboard(page, 'Rückgängig');
      await expect(lengthCell(page, String(first))).toHaveText(/^20/);
      await expect(lengthCell(page, `field-${data.field}`)).toHaveText(/^20/);
      expect(await lengths(page, data)).toEqual([20, all(20)]);

      // A longer parcel: the message sets only the beds back.
      await enterLength(page, data.field, '22');
      await expect(message(page, '8 Beete auch von 20 auf 22 m geändert.')).toBeVisible();
      await expect(lengthCell(page, String(first))).toHaveText(/^22/);
      await pressByKeyboard(page, 'Beete wieder auf 20 m');
      await expect(message(page, '8 Beete sind wieder 20 m lang.')).toBeVisible();
      await expect(lengthCell(page, String(first))).toHaveText(/^20/);
      await page.reload();
      await expect(lengthCell(page, String(first))).toHaveText(/^20/);
      await expect(lengthCell(page, `field-${data.field}`)).toHaveText(/^22/);
      expect(await lengths(page, data)).toEqual([22, all(20)]);

      // Shorter than every bed: all nine get the new length.
      await enterLength(page, data.field, '10');
      await expect(message(page, '9 Beete sind jetzt auch 10 m lang.')).toBeVisible();
      expect(await lengths(page, data)).toEqual([10, all(10, 10)]);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  test('shows the plans to shorten in one dialog, and the keyboard saves and undoes all together', async ({ page, request }, info) => {
    const scenario = `parcel-length-plans-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const data = await setup(page, { planArea: '15' });
      await open(page, '/app/fields-beds', data.season);
      await showPlantCounts(page);
      const counted = [`location-${data.site}`, `field-${data.field}`];
      for (const id of counted) await expect(countCell(page, id)).toHaveText('≈ 1.000');
      await expect(countCell(page, data.beds[0])).toHaveText('≈ 500');

      await enterLength(page, data.field, '18');
      const dialog = page.getByRole('dialog', { name: 'Maße von „Längenparzelle“ ändern' });
      await expect(dialog).toContainText('8 Beete ändern sich mit: von 20 auf 18 m.');
      await expect(dialog).toContainText('Möhren / Beet 1: 15 → 13,5 m²');
      await expect(dialog).toContainText('Möhren / Beet 2: 15 → 13,5 m²');
      await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      expect(await lengths(page, data)).toEqual([20, all(20)]);
      expect(await areas(page, data.plans)).toEqual([15, 15]);

      const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await input.click();
      await input.press('Enter');
      const accept = dialog.getByRole('button', { name: 'Alles zusammen kürzen' });
      await expect(accept).toBeVisible();
      for (let presses = 0; presses < 12 && !await accept.evaluate(node => node === document.activeElement); presses += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(accept).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toHaveCount(0);
      await expect(message(page, '8 Beete auch von 20 auf 18 m geändert.')).toBeVisible();
      await expect(lengthCell(page, String(data.beds[0]))).toHaveText(/^18/);
      expect(await lengths(page, data)).toEqual([18, all(18)]);
      expect(await areas(page, data.plans)).toEqual([13.5, 13.5]);
      for (const id of counted) await expect(countCell(page, id)).toHaveText('≈ 900');
      await expect(countCell(page, data.beds[0])).toHaveText('≈ 450');

      await pressByKeyboard(page, 'Rückgängig');
      await expect(lengthCell(page, String(data.beds[0]))).toHaveText(/^20/);
      for (const id of counted) await expect(countCell(page, id)).toHaveText('≈ 1.000');
      await expect(countCell(page, data.beds[0])).toHaveText('≈ 500');
      expect(await lengths(page, data)).toEqual([20, all(20)]);
      expect(await areas(page, data.plans)).toEqual([15, 15]);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });

  for (const [width, height] of [[375, 800], [800, 375]]) {
    test(`works by touch at ${width}x${height}`, async ({ browser, request }, info) => {
      const scenario = `parcel-length-touch-${width}-${info.workerIndex}`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      const fits = async (name: string) => {
        const action = page.getByRole('button', { name, exact: true });
        await expect(action).toBeInViewport({ ratio: 1 });
        await expectNoHorizontalPageOverflow(page);
        return action;
      };
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const data = await setup(page, { planArea: '15' });

        await open(page, '/app/fields-beds', data.season);
        const openRow = async () => {
          const row = page.locator(`[data-hierarchy-mobile-row-id="field-${data.field}"]`);
          if (await row.count() === 0) {
            await page.locator(`[data-hierarchy-mobile-row-id="location-${data.site}"]`)
              .getByRole('button', { name: /^Aufklappen:/ }).tap();
          }
          await row.getByRole('button', { name: /^Längenparzelle/ }).tap();
        };
        await openRow();
        const sheet = page.getByRole('dialog', { name: 'Parzelle bearbeiten' });
        await sheet.getByLabel('Länge (m)', { exact: true }).fill('22');
        await sheet.getByRole('button', { name: 'Speichern' }).tap();
        await expect(message(page, '8 Beete auch von 20 auf 22 m geändert.')).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await (await fits('Beete wieder auf 20 m')).tap();
        await expect(message(page, '8 Beete sind wieder 20 m lang.')).toBeVisible();
        expect(await lengths(page, data)).toEqual([22, all(20)]);

        await open(page, `/app/fields-beds/fields/${data.field}`, data.season);
        await page.getByRole('button', { name: 'Bearbeiten', exact: true }).tap();
        await page.getByRole('textbox', { name: 'Länge (m)' }).fill('18');
        await page.getByRole('button', { name: 'Speichern', exact: true }).tap();
        const dialog = page.getByRole('dialog', { name: 'Maße von „Längenparzelle“ ändern' });
        const accept = dialog.getByRole('button', { name: 'Alles zusammen kürzen' });
        await accept.scrollIntoViewIfNeeded();
        await expect(accept).toBeInViewport({ ratio: 1 });
        await expectNoHorizontalPageOverflow(page);
        await accept.tap();
        await expect(dialog).toHaveCount(0);
        await fits('Rückgängig');
        expect(await lengths(page, data)).toEqual([18, all(18)]);
        expect(await areas(page, data.plans)).toEqual([13.5, 13.5]);
        await page.reload();
        await expect(page.getByText('180 m²', { exact: true })).toBeVisible();
      } finally {
        await resetE2EScenario(request, scenario);
        await context.close();
      }
    });
  }

  for (const [width, height] of [[375, 800], [800, 375]]) {
    test(`updates the planned plant counts on the phone list at ${width}x${height}, also after undo (#3617)`, async ({ browser, request }, info) => {
      const scenario = `parcel-length-counts-${width}-${info.workerIndex}`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const page = await context.newPage();
      try {
        await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
        const data = await setup(page, { planArea: '15' });
        await open(page, '/app/fields-beds', data.season);
        const parcel = phoneRow(page, `field-${data.field}`);
        if (await parcel.count() === 0) {
          await phoneRow(page, `location-${data.site}`).getByRole('button', { name: /^Aufklappen:/ }).tap();
        }
        await expect(parcel).toContainText('Geplante Pflanzen ≈ 1.000');

        await parcel.getByRole('button', { name: /^Längenparzelle/ }).tap();
        const sheet = page.getByRole('dialog', { name: 'Parzelle bearbeiten' });
        await sheet.getByLabel('Länge (m)', { exact: true }).fill('18');
        await sheet.getByRole('button', { name: 'Speichern' }).tap();
        const dialog = page.getByRole('dialog', { name: 'Maße von „Längenparzelle“ ändern' });
        await dialog.getByRole('button', { name: 'Alles zusammen kürzen' }).tap();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(parcel).toContainText('Geplante Pflanzen ≈ 900');

        await page.getByRole('button', { name: 'Rückgängig', exact: true }).tap();
        await expect(parcel).toContainText('Geplante Pflanzen ≈ 1.000');
        await expect(phoneRow(page, `location-${data.site}`)).toContainText('Geplante Pflanzen ≈ 1.000');
        await expectNoHorizontalPageOverflow(page);
      } finally {
        await resetE2EScenario(request, scenario);
        await context.close();
      }
    });
  }

  test('an unused parcel without a season saves directly with its beds', async ({ page, request }, info) => {
    const scenario = `parcel-length-direct-${info.workerIndex}`;
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
      const data = await setup(page);
      await open(page, `/app/fields-beds/fields/${data.field}`, null);
      const previews: string[] = [];
      page.on('request', sent => { if (sent.url().includes('/growing-area-geometry/preview/')) previews.push(sent.url()); });
      await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
      await page.getByRole('textbox', { name: 'Länge (m)' }).fill('18');
      await page.getByRole('button', { name: 'Speichern', exact: true }).click();
      await expect(message(page, '8 Beete auch von 20 auf 18 m geändert.')).toBeVisible();
      expect(await lengths(page, data)).toEqual([18, all(18)]);
      expect(previews.length).toBeLessThanOrEqual(1);
      await pressByKeyboard(page, 'Rückgängig');
      await expect(message(page, 'Gespeicherte Änderung rückgängig gemacht.')).toBeVisible();
      expect(await lengths(page, data)).toEqual([20, all(20)]);
    } finally {
      await resetE2EScenario(request, scenario);
    }
  });
});
