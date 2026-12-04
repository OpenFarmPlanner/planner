import { expect, test, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import {
  apiRequest, continueIndividualPlacement, individualPlantsPanel, loginWithDeterministicProject, placementTool,
} from './utils';

test.use({ serviceWorkers: 'block' });

// Filling an area replaced the separate automatic placement dialog (#2117).
const fillTitle = 'Ganze Fläche füllen';
const panel = (page: Page) => individualPlantsPanel(page);

/** The bed grid of the former dialog: rows across the width, half a metre from every edge. */
async function configureBedFill(page: Page) {
  const editor = panel(page);
  await placementTool(editor, 'Bereich').click();
  await expect(editor.getByRole('textbox', { name: 'Pflanzabstand in der Reihe (m)' })).toHaveValue('0,50');
  await expect(editor.getByRole('textbox', { name: 'Reihenabstand (m)' })).toHaveValue('1,50');
  await editor.getByLabel('Reihenrichtung').selectOption('across_width');
  await editor.getByRole('button', { name: 'Weitere Optionen' }).click();
  const margin = editor.getByRole('textbox', { name: 'Seitlicher Rand (m)' });
  await margin.fill('0,5');
  await margin.blur();
  const ends = editor.getByRole('textbox', { name: 'Rand an den Kopfenden (m)' });
  await ends.fill('0,5');
  await ends.blur();
}

test('fills and saves the same bed grid alongside area and individual plans', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'generate-bed-plants', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 22, length_m: 24 });
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Marktgarten', location: site.id, width_m: 12, length_m: 18,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Mischbeet', field: plot.id, width_m: 2, length_m: 4,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  // A crop with a plant diameter stays individual plants in a bed; vegetables become one layout (#2117).
  const beans = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Stangenbohne', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
    distance_within_row_cm: 50, row_spacing_cm: 150, growth_duration_days: 50, estimated_canopy_diameter_m: 0.4,
  });
  const carrots = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Karotte', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  const planting = {
    season: season.id, crop: carrots.id, bed: bed.id, planting_date: '2026-05-15', cultivation_type: 'direct_sowing',
  };
  const areaPlan = await apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    ...planting, area_usage_sqm: 5,
  });
  const existing = await apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    ...planting, placement_mode: 'individual_bed', individual_positions: [{ x_m: 0.5, y_m: 0.5 }],
  });

  await page.goto('/app/fields-beds');
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  // Add plants sits once in the sidebar and starts on the selected bed (#2124).
  await page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Pflanzen hinzufügen', exact: true }).click();
  await continueIndividualPlacement(page, 'Stangenbohne');

  await configureBedFill(page);
  // Nothing is generated before a deliberate fill.
  await expect(panel(page).getByText('0 Einzelpflanzen', { exact: true })).toBeVisible();
  await panel(page).getByRole('button', { name: fillTitle, exact: true }).press('Enter');
  await expect(panel(page).getByText('8 Einzelpflanzen', { exact: true })).toBeVisible();
  await expect(panel(page).getByTestId('planting-area-summary')).toHaveText('2 × 4 m · 8 Pflanzen');
  await testInfo.attach('bed-grid-fill', { body: await panel(page).screenshot(), contentType: 'image/png' });
  // Undo takes the whole fill back as one step; Redo restores it.
  await panel(page).getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(panel(page).getByText('0 Einzelpflanzen', { exact: true })).toBeVisible();
  await panel(page).getByRole('button', { name: 'Wiederholen', exact: true }).click();
  await expect(panel(page).getByText('8 Einzelpflanzen', { exact: true })).toBeVisible();
  const [response] = await Promise.all([
    page.waitForResponse(candidate => candidate.request().method() === 'POST'
      && new URL(candidate.url()).pathname === '/api/planting-plans/graphic-placement/'),
    panel(page).getByRole('button', { name: 'Speichern', exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  const { plans: [saved] } = await response.json() as { plans: PlantingPlan[] };
  const expected = [
    { x_m: 1, y_m: 0.5 }, { x_m: 1.5, y_m: 0.5 },
    { x_m: 0.5, y_m: 2 }, { x_m: 1, y_m: 2 }, { x_m: 1.5, y_m: 2 },
    { x_m: 0.5, y_m: 3.5 }, { x_m: 1, y_m: 3.5 }, { x_m: 1.5, y_m: 3.5 },
  ];
  expect(saved).toMatchObject({ crop: beans.id, bed: bed.id, area_usage_sqm: null, plants_count: 8 });
  expect(saved.individual_positions).toMatchObject(expected);
  await page.goto(`/app/fields-beds?individualPlan=${saved.id}&locationId=${site.id}`);
  await expect(page.getByTestId('graphical-object-preview').getByTestId('individual-plant-counts')).toHaveText('8 von 8 positioniert');
  await expect(panel(page)).toHaveCount(0);
  const { results } = await apiRequest<{ results: PlantingPlan[] }>(page, 'GET', `/planting-plans/?bed=${bed.id}`);
  expect(results.find(plan => plan.id === saved.id)?.individual_positions).toEqual(saved.individual_positions);
  expect(results.find(plan => plan.id === existing.id)?.individual_positions).toEqual(existing.individual_positions);
  expect(Number(results.find(plan => plan.id === areaPlan.id)?.area_usage_sqm)).toBe(5);
});

test.describe('orchard generation on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

  test('loads the orchard crop spacing and fills only up to the chosen limit', async ({ page, request }, testInfo) => {
    await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
    await loginWithDeterministicProject(page, request, 'generate-orchard-plants-phone', {
      demoProject: true, demoYear: 2026, loginAsAdmin: true,
    });
    const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
    const site = locations.find(location => location.name === 'Hofgarten')!;
    const { results } = await apiRequest<{ results: PlantingPlan[] }>(
      page, 'GET', `/planting-plans/?individual_location=${site.id}`,
    );
    const orchard = results.find(plan => plan.placement_mode === 'individual_parcel')!;
    await page.goto(`/app/fields-beds?individualPlan=${orchard.id}&locationId=${site.id}`);
    const cropPath = `/api/crops/${orchard.crop}/`;
    await page.route(url => url.pathname === cropPath, route => route.fulfill({ status: 500, json: {} }), { times: 1 });
    await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' }).tap();
    const fill = panel(page).getByRole('button', { name: fillTitle });
    const retry = panel(page).getByRole('button', { name: 'Erneut versuchen' });
    await expect(panel(page).getByText('Kulturen konnten nicht geladen werden.')).toBeVisible();
    await panel(page).locator('button[aria-controls][aria-expanded]').first().tap();
    await expect(fill).toBeDisabled();
    const [cropDetails] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'GET'
        && new URL(response.url()).pathname === cropPath),
      retry.tap(),
    ]);
    expect(cropDetails.ok()).toBeTruthy();
    await placementTool(panel(page), 'Bereich').tap();
    await expect(panel(page).getByRole('textbox', { name: 'Pflanzabstand in der Reihe (m)' })).toHaveValue('4,00');
    await expect(panel(page).getByRole('textbox', { name: 'Reihenabstand (m)' })).toHaveValue('4,50');
    await panel(page).getByRole('button', { name: 'Weitere Optionen' }).tap();
    const limit = panel(page).getByRole('textbox', { name: 'Höchstzahl neuer Pflanzen' });
    await limit.fill('2');
    await limit.blur();
    await fill.tap();
    await testInfo.attach('orchard-fill-phone', { body: await panel(page).screenshot(), contentType: 'image/png' });
    await expect(panel(page).getByText('5 Einzelpflanzen', { exact: true })).toBeVisible();
    await panel(page).getByRole('button', { name: 'Abbrechen', exact: true }).tap();
    await expect(panel(page)).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('graphical-object-preview').getByTestId('individual-plant-counts'))
      .toHaveText('3 von 3 positioniert');
  });
});
