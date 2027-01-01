import { expect, test, type Locator } from '@playwright/test';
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

/** The colour the user sees once its transition has ended: the cell's background over the one of its row. */
async function paintedBackground(cell: Locator): Promise<number[]> {
  return cell.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations()
      .filter((animation) => animation instanceof CSSTransition)
      .map((animation) => animation.finished));
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d')!;
    const layers: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
    }
    for (const layer of ['white', ...layers]) {
      context.fillStyle = layer;
      context.fillRect(0, 0, 1, 1);
    }
    return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
  });
}

/** How much darker the locked cell is than the editable one, per colour channel. */
async function lockedContrast(locked: Locator, editable: Locator): Promise<number> {
  const [lockedColor, editableColor] = [await paintedBackground(locked), await paintedBackground(editable)];
  return Math.min(...editableColor.map((channel, index) => channel - lockedColor[index]));
}

test('keeps locked cells grey at rest, on hover, in the selected row and while editing (#3225)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'locked-cells-grey', {
    demoProject: true,
    demoYear: 2026,
    loginAsAdmin: true,
  });
  const heading = page.getByRole('banner');

  await page.goto('/app/planting-plans');
  const row = page.locator('[role="row"][data-id]')
    .filter({ has: page.locator('[data-field="planting_date"][aria-readonly="false"]') })
    .filter({ has: page.locator('[data-field="harvest_date"][aria-readonly="true"]') })
    .first();
  await expect(row).toBeVisible();
  const planRow = page.locator(`[role="row"][data-id="${await row.getAttribute('data-id')}"]`);
  const harvestStart = planRow.locator('[data-field="harvest_date"]');
  const plantingDate = planRow.locator('[data-field="planting_date"]');
  const isGrey = () => expect.poll(() => lockedContrast(harvestStart, plantingDate)).toBeGreaterThan(15);

  await heading.hover();
  await isGrey();
  const atRest = await paintedBackground(harvestStart);

  await planRow.locator('[data-field="crop"]').hover();
  await isGrey();
  await expect.poll(async () => (await paintedBackground(harvestStart))[0]).toBeLessThan(atRest[0]);

  await harvestStart.click();
  await expect(planRow).toHaveClass(/Mui-selected/);
  await isGrey();

  await plantingDate.dblclick();
  await expect(planRow).toHaveClass(/MuiDataGrid-row--editing/);
  await isGrey();
  await heading.hover();
  await isGrey();

  await page.goto('/app/fields-beds');
  const bedRow = page.locator('.ofp-hierarchy-row-bed').first();
  const bedArea = bedRow.locator('[data-field="area_sqm"]');
  await bedRow.locator('[data-field="name"]').hover();
  await expect.poll(() => lockedContrast(bedArea, bedRow.locator('[data-field="length_m"]'))).toBeGreaterThan(15);
});

test('moves a Graphic placement with the bed change or asks before removing it (#3505)', async ({ page, request }) => {
  const year = new Date().getFullYear();
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'bed-change-placement-3505', {
    demoProject: true,
    demoYear: year,
    loginAsAdmin: true,
  });

  const { results: seasons } = await apiRequest<{ results: Season[] }>(page, 'GET', '/seasons/');
  const season = seasons.find((item) => item.start_date <= `${year}-05-15` && item.end_date >= `${year}-05-15`)!;
  const { results: fields } = await apiRequest<{ results: Field[] }>(page, 'GET', '/fields/');
  const createBed = (name: string, size: { length_m?: number; width_m?: number; area_sqm?: number }) => (
    apiRequest<Bed>(page, 'POST', '/beds/', { name, field: fields[0].id, ...size })
  );
  const bedA = await createBed('Grafik-Beet A', { length_m: 4, width_m: 2 });
  const bedB = await createBed('Grafik-Beet B', { length_m: 4, width_m: 2 });
  const bedShort = await createBed('Grafik-Beet kurz', { length_m: 0.8, width_m: 2 });
  await createBed('Grafik-Beet ohne Maße', { area_sqm: 8 });
  const createCrop = (name: string, spacing: number) => apiRequest<Crop>(page, 'POST', '/crops/', {
    name, life_cycle: 'annual', cultivation_types: ['direct_sowing'],
    row_spacing_cm: spacing, distance_within_row_cm: spacing,
  });
  const narrowCrop = await createCrop('Radieschen 3505', 15);
  await createCrop('Kürbis 3505', 200);
  const placedPlan = await apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    season: season.id,
    crop: narrowCrop.id,
    bed: bedA.id,
    planting_date: `${year}-05-15`,
    cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 1 },
  });
  const storedPlan = () => apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${placedPlan.id}/`);

  const incidentRequests: string[] = [];
  const planWrites: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('/client-errors/application/')) incidentRequests.push(url);
    if (req.method() === 'PUT' && url.includes(`/planting-plans/${placedPlan.id}/`)) planWrites.push(url);
  });

  const openPlans = async () => {
    await page.goto('/app/planting-plans');
    await page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' }).fill('Radieschen 3505');
  };
  await openPlans();
  await expect(page.locator('[role="row"][data-id]')).toHaveCount(1);
  const planRow = page.locator(`[role="row"][data-id="${placedPlan.id}"]`);

  // 1. Changing the crop of a placed plan so that no whole row fits shows the translated error.
  const cropCell = planRow.locator('[data-field="crop"]');
  await cropCell.dblclick();
  const cropCombobox = cropCell.locator('[role="combobox"]');
  await cropCombobox.fill('Kürbis 3505');
  await page.getByRole('option', { name: 'Kürbis 3505' }).click();
  await expect(cropCombobox).toHaveValue('Kürbis 3505');
  await page.getByRole('heading', { name: 'Anbaupläne' }).click();
  await expect(page.getByRole('alert')).toContainText('Mit dem gewählten Abstand und Randabstand passt keine ganze Reihe auf diese Fläche.');
  await openPlans();

  const bedCell = planRow.locator('[data-field="bed"]');
  const pickBed = async (name: string) => {
    await bedCell.dblclick();
    await page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' }).fill(name);
    await page.getByRole('option', { name: new RegExp(name) }).click();
  };
  const question = page.getByRole('dialog', { name: 'Ohne Platzierung verschieben?' });

  // 2. A fitting, free bed takes the placement along without a question.
  await pickBed('Grafik-Beet B');
  await expect.poll(async () => (await storedPlan()).bed).toBe(bedB.id);
  await expect(question).toHaveCount(0);
  const moved = await storedPlan();
  expect([moved.layout, moved.area_usage_sqm, moved.row_count])
    .toEqual([placedPlan.layout, placedPlan.area_usage_sqm, placedPlan.row_count]);

  // 3. Cancel keeps the old bed and focuses its cell.
  planWrites.length = 0;
  await pickBed('Grafik-Beet kurz');
  await expect(question).toContainText('Das neue Beet ist an dieser Position zu klein.');
  await question.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(question).toHaveCount(0);
  await expect(bedCell).toContainText('Grafik-Beet B');
  await expect(bedCell).toBeFocused();
  await expect(page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' })).toHaveCount(0);
  expect(planWrites).toHaveLength(0);

  // 4. An open row keeps its other input when the bed change is cancelled on save.
  const dateCell = planRow.locator('[data-field="sowing_date"]');
  await dateCell.dblclick();
  await expect(dateCell.locator('input').first()).toBeVisible();
  await pickBed('Grafik-Beet ohne Maße');
  await expect(bedCell).toContainText('Grafik-Beet ohne Maße');
  await dateCell.locator('input').first().press('Enter');
  await expect(question).toContainText('Das neue Beet hat keine Länge und Breite.');
  await question.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(bedCell).toContainText('Grafik-Beet B');
  await expect(bedCell).toBeFocused();
  await expect(dateCell.locator('input').first()).toBeVisible();
  expect(planWrites).toHaveLength(0);
  await page.keyboard.press('Escape');

  // 5. Confirming moves the plan and removes only the placement.
  await openPlans();
  await pickBed('Grafik-Beet kurz');
  await question.getByRole('button', { name: 'Ohne Platzierung verschieben' }).click();
  await expect.poll(async () => (await storedPlan()).bed).toBe(bedShort.id);
  const unplaced = await storedPlan();
  expect(unplaced.layout).toBeNull();
  expect([unplaced.area_usage_sqm, unplaced.row_count]).toEqual([placedPlan.area_usage_sqm, placedPlan.row_count]);

  // 6. Phone: Cancel keeps the form and its other input, a fitting bed saves with the placement.
  await apiRequest(page, 'PATCH', `/planting-plans/${placedPlan.id}/`, { bed: bedA.id });
  await apiRequest(page, 'PATCH', `/planting-plans/${placedPlan.id}/`, {
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 1 },
  });
  await page.setViewportSize({ width: 375, height: 800 });
  await openPlans();
  const openForm = async () => {
    await page.getByRole('button', { name: 'Aktionen für Anbauplan Radieschen 3505' }).click();
    await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
  };
  await openForm();
  const dialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
  const bedSelect = dialog.getByRole('combobox', { name: 'Beet' });
  const chooseBed = async (name: string) => {
    await bedSelect.click();
    await page.getByRole('option', { name: new RegExp(name) }).click();
  };
  await dialog.getByRole('textbox', { name: /Notizen/ }).fill('Geprüft');
  await chooseBed('Grafik-Beet kurz');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await question.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(bedSelect).toContainText('Grafik-Beet A');
  await expect(bedSelect).toBeFocused();
  await expect(dialog.getByRole('textbox', { name: /Notizen/ })).toHaveValue('Geprüft');
  expect((await storedPlan()).bed).toBe(bedA.id);

  await chooseBed('Grafik-Beet B');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const movedOnPhone = await storedPlan();
  expect([movedOnPhone.bed, movedOnPhone.notes, movedOnPhone.layout?.kind]).toEqual([bedB.id, 'Geprüft', 'rows']);
  expect(incidentRequests).toHaveLength(0);
});
