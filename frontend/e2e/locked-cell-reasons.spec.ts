import { expect, test } from '@playwright/test';
import type { Bed, Crop, Field, PlantingPlan, Season } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

test('explains locked individual-plant area and continued plan cells in Planting plans', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'locked-cell-reasons-plans', {
    demoProject: true,
    demoYear: 2026,
    loginAsAdmin: true,
  });

  const { results: seasons } = await apiRequest<{ results: Season[] }>(page, 'GET', '/seasons/');
  const season2026 = seasons.find((item) => item.start_date <= '2026-05-15' && item.end_date >= '2026-05-15')!;
  const { results: fields } = await apiRequest<{ results: Field[] }>(page, 'GET', '/fields/');
  const field = fields[0];
  const bed = await apiRequest<Bed>(page, 'POST', '/beds/', {
    name: 'Testbeet gesperrte Zellen',
    field: field.id,
    length_m: 4,
    width_m: 2,
  });
  const crop = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: 'Einzelpflanze gesperrt',
    life_cycle: 'annual',
    cultivation_types: ['direct_sowing'],
  });
  const individualPlan = await apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    season: season2026.id,
    crop: crop.id,
    bed: bed.id,
    planting_date: '2026-05-15',
    cultivation_type: 'direct_sowing',
    placement_mode: 'individual_bed',
    individual_count: 3,
  });

  await page.goto('/app/planting-plans');
  const search = page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' });
  await search.fill('Einzelpflanze gesperrt');

  const individualRow = page.locator(`[role="row"][data-id="${individualPlan.id}"]`);
  const areaCell = individualRow.locator('[data-field="area_m2"]');
  await expect(areaCell).toBeVisible();
  await expect(areaCell).toHaveText('—');
  await expect(areaCell).toHaveAttribute('aria-readonly', 'true');

  // Single mouse click must NOT open the bubble.
  await areaCell.click();
  await expect(page.getByTestId('locked-cell-reason-bubble')).toHaveCount(0);

  // Double-click opens the exact reason bubble without starting edit.
  await areaCell.dblclick();
  const bubble = page.getByTestId('locked-cell-reason-bubble');
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText('Einzelpflanzen haben keine Anbaufläche. Trage die Anzahl unter „Pflanzen“ ein.');
  await expect(areaCell.getByRole('textbox')).toHaveCount(0);

  // Escape closes the bubble and returns focus to the locked cell.
  await page.keyboard.press('Escape');
  await expect(bubble).toHaveCount(0);
  await expect(areaCell).toBeFocused();

  // Keyboard triggers (Enter, F2, typing) reopen the bubble every time.
  await page.keyboard.press('Enter');
  await expect(bubble).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('F2');
  await expect(bubble).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('5');
  await expect(bubble).toBeVisible();
  await page.keyboard.press('Escape');

  // Continued plan: bubble shows originating season + keyboard-reachable button.
  await search.fill('Rhabarber');
  const continuedRow = page.locator('[role="row"][data-id]').filter({ hasText: 'Rhabarber' }).first();
  const continuedArea = continuedRow.locator('[data-field="area_m2"]');
  await expect(continuedArea).toHaveAttribute('aria-readonly', 'true');
  await continuedArea.dblclick();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText('2024');
  const openOriginButton = bubble.getByRole('button', { name: 'In ursprünglicher Saison öffnen' });
  await expect(openOriginButton).toBeVisible();

  await page.keyboard.press('Tab');
  await expect(openOriginButton).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('button', { name: 'Aktive Saison wechseln' })).toContainText('2024');
});

test('explains locked calculated area and new-row site condition cells in Growing areas', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'locked-cell-reasons-areas', {
    demoProject: true,
    demoYear: 2026,
    loginAsAdmin: true,
  });

  await page.goto('/app/fields-beds');
  await expect(page.getByRole('grid')).toBeVisible();

  // Expand to reveal a bed and verify calculated area lock reason.
  const firstBedRow = page.locator('.ofp-hierarchy-row-bed').first();
  await expect(firstBedRow).toBeVisible();
  const areaCell = firstBedRow.locator('[data-field="area_sqm"]');
  await areaCell.click();
  await expect(page.getByTestId('locked-cell-reason-bubble')).toHaveCount(0);
  await areaCell.dblclick();
  const bubble = page.getByTestId('locked-cell-reason-bubble');
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText('Länge × Breite');
  await page.keyboard.press('Escape');
  await expect(bubble).toHaveCount(0);

  // Show an optional site condition column, add an unsaved row, and double-click it.
  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Licht' }).check();
  await page.keyboard.press('Escape');

  const firstLocation = page.locator('.ofp-hierarchy-row-location').first();
  await firstLocation.locator('[data-field="name"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Parzelle hinzufügen' }).click();

  const newRow = page.locator('[role="row"][data-id^="new-"], [role="row"][data-id^="field--"]').first();
  await expect(newRow).toBeVisible();
  const lightCell = newRow.locator('[data-field="light_condition"]');
  await lightCell.scrollIntoViewIfNeeded();
  await lightCell.dblclick();
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText('nach dem Speichern');

  // Escape closes the bubble WITHOUT discarding the active new row edit!
  await page.keyboard.press('Escape');
  await expect(bubble).toHaveCount(0);
  await expect(newRow).toBeVisible();
  await expect(newRow).toHaveClass(/MuiDataGrid-row--editing/);
});

test('shows locked-cell reason bubble inside viewport on tablet single tap', async ({ browser, request }) => {
  const context = await browser.newContext({
    viewport: { width: 768, height: 900 },
    hasTouch: true,
    locale: 'de-DE',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await loginWithDeterministicProject(page, request, 'locked-cell-reasons-tablet', {
    demoProject: true,
    demoYear: 2026,
    loginAsAdmin: true,
  });

  await page.goto('/app/fields-beds');
  await expect(page.getByRole('grid')).toBeVisible();
  const bedAreaCell = page.locator('.ofp-hierarchy-row-bed').first().locator('[data-field="area_sqm"]');
  await bedAreaCell.scrollIntoViewIfNeeded();
  await bedAreaCell.tap();

  const bubble = page.getByTestId('locked-cell-reason-bubble');
  await expect(bubble).toBeVisible();
  const box = await bubble.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(768);
  expect(box!.y + box!.height).toBeLessThanOrEqual(900);

  await context.close();
});
