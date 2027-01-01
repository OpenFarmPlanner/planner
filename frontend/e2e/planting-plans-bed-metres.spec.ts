import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// Bed metres (#2362): the plan's area as the length of a fully used bed, area
// ÷ the bed's width on the plan date. Typing it is an area edit, so the plant
// count follows; without a bed the project default width is an assumption.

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

test('expected harvest column shows converted amounts, updates after edit, explains missing data, and matches details', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-expected-harvest', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const projectId = Number(await page.evaluate(() => localStorage.getItem('activeProjectId')));
  await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { default_bed_width_m: 0.8 });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Erntehof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Erntefeld', location: location.id });
  await page.route('**/api/beds/', route => route.continue({
    headers: { ...route.request().headers(), 'x-season-id': String(season.id) },
  }), { times: 1 });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Gurkenbeet', field: field.id, length_m: 20, width_m: 0.8,
  });
  const kgCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Salatgurke kg', cultivation_type: 'direct_sowing', harvest_method: 'per_sqm',
    expected_yield: 5, default_harvest_unit: 'kg',
  });
  const pieceCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Salatgurke Stück', cultivation_type: 'direct_sowing', harvest_method: 'per_sqm',
    expected_yield: 5, default_harvest_unit: 'piece', average_harvest_piece_weight_g: 400,
  });
  const missingCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Ohne Ertrag', cultivation_type: 'direct_sowing', harvest_method: 'per_sqm',
  });
  const createPlan = (crop: number, month: string, area: number) => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop, planting_date: `${year}-${month}-01`,
    cultivation_type: 'direct_sowing', area_usage_sqm: area,
  });
  const kgPlanId = (await createPlan(kgCrop.id, '04', 8)).id;
  const piecePlanId = (await createPlan(pieceCrop.id, '05', 10)).id;
  const missingPlanId = (await createPlan(missingCrop.id, '06', 4)).id;

  await page.goto('/app/planting-plans');
  await expect(cell(page, kgPlanId, 'area_m2')).toBeVisible();
  await expect(page.locator('[role="columnheader"][data-field="expected_harvest"]')).toHaveCount(0);

  await toggleColumn(page, 'Beetmeter', true);
  await toggleColumn(page, 'Erwartete Ernte', true);
  await expect(cell(page, kgPlanId, 'expected_harvest')).toHaveText('40 kg');
  await expect(cell(page, piecePlanId, 'expected_harvest')).toHaveText('125 Stück');
  await expect(cell(page, missingPlanId, 'expected_harvest')).toHaveText('—');

  // Reach the expected-harvest cell via real keyboard navigation without an extra focus stop (#3204).
  const expectedBlocker = /Erwarteter Ertrag fehlt oder ist ungültig/;
  const generalExpectedReason = 'Wird automatisch aus den Ertragsdaten der Kultur und der Fläche bzw. Pflanzenanzahl berechnet.';
  const missingExpected = cell(page, missingPlanId, 'expected_harvest');
  const bubble = page.getByTestId('locked-cell-reason-bubble');
  await cell(page, missingPlanId, 'bed_metres').press('ArrowRight');
  await expect(missingExpected).toBeFocused();
  await expect(missingExpected).toHaveAttribute('aria-readonly', 'true');
  await expect(missingExpected).toHaveAttribute('aria-description', expectedBlocker);
  await expect(missingExpected).not.toHaveAttribute('aria-description', generalExpectedReason);
  await expect(missingExpected.locator('[tabindex="0"]')).toHaveCount(0);
  await expect(page.getByRole('tooltip')).toContainText(expectedBlocker);

  // Edit attempts (Enter, F2, typing, double-click) name the missing data instead of the general text.
  for (const trigger of [
    () => page.keyboard.press('Enter'),
    () => page.keyboard.press('F2'),
    () => page.keyboard.press('5'),
    () => missingExpected.dblclick(),
  ]) {
    await trigger();
    await expect(bubble).toBeVisible();
    await expect(bubble).toContainText(expectedBlocker);
    await expect(bubble).not.toContainText(generalExpectedReason);
    await page.keyboard.press('Escape');
    await expect(bubble).toHaveCount(0);
    await expect(missingExpected).toBeFocused();
  }

  // ArrowRight leaves the cell in a single step into the next column (notes).
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => cell(page, missingPlanId, 'notes').evaluate(el => el.contains(document.activeElement))).toBe(true);

  // A calculated cell keeps its general explanation and shows no tooltip on keyboard focus.
  const kgExpected = cell(page, kgPlanId, 'expected_harvest');
  await cell(page, kgPlanId, 'bed_metres').press('ArrowRight');
  await expect(kgExpected).toBeFocused();
  await expect(kgExpected).toHaveAttribute('aria-description', generalExpectedReason);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText(generalExpectedReason);
  await page.keyboard.press('Escape');
  await expect(bubble).toHaveCount(0);

  // Sorting orders numerically by calculated kg (40 kg < 50 kg / 125 Stück), missing last.
  const expectedHeader = page.locator('[role="columnheader"][data-field="expected_harvest"]');
  const rowIds = () => page.locator('[role="row"][data-id]').evaluateAll(rows => rows.map(r => Number(r.getAttribute('data-id'))));
  await expectedHeader.click();
  await expect.poll(rowIds).toEqual([kgPlanId, piecePlanId, missingPlanId]);

  // Changing 10 bed metres to 15 bed metres updates 40 kg -> 60 kg without reload.
  const saved = planSaved(page, kgPlanId);
  await cell(page, kgPlanId, 'bed_metres').dblclick();
  await editingInput(page, 'bed_metres').fill('15');
  await editingInput(page, 'bed_metres').press('Enter');
  expect((await saved).status()).toBe(200);
  await expect(cell(page, kgPlanId, 'expected_harvest')).toHaveText('60 kg');

  // Capture table screenshots across desktop breakpoints.
  for (const [width, height] of [[1440, 900], [1024, 900], [768, 900]] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: testInfo.outputPath(`expected-harvest-table-${width}.png`), animations: 'disabled' });
  }

  // Column visibility persists across reload.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.locator('[role="columnheader"][data-field="expected_harvest"]')).toBeVisible();
  await expect(cell(page, kgPlanId, 'expected_harvest')).toHaveText('60 kg');

  // Mobile cards do NOT show an extra permanent expected-harvest line.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.reload();
  await expect(page.getByText('Erwartete Ernte')).toHaveCount(0);

  // Details page shows the same amount & unit on desktop and phone.
  await page.goto(`/app/planting-plans/${piecePlanId}`);
  const detail = page.getByTestId('expected-harvest-detail');
  await expect(detail).toContainText('Erwartete Ernte');
  await expect(detail).toContainText('125 Stück');
  await detail.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('expected-harvest-detail-375.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(detail).toContainText('125 Stück');
  await detail.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('expected-harvest-detail-844x390.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await detail.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('expected-harvest-detail-1440.png'), animations: 'disabled' });
});

test('a cell without a value shows its reason when the keyboard comes back from the notes (#3235)', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-reason-from-notes', { loginAsAdmin: true });
  const { narrow: planId } = await seedPlans(page);
  await page.goto('/app/planting-plans');
  await expect(cell(page, planId, 'area_m2')).toBeVisible();
  await toggleColumn(page, 'Erwartete Ernte', true);

  const tooltip = page.getByRole('tooltip');
  const preview = page.getByRole('dialog', { name: 'Notiz', exact: true });
  const notes = cell(page, planId, 'notes');
  const expectNotesFocused = async () => {
    await expect.poll(() => notes.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await expect(preview).toBeVisible();
    // The preview is not modal: the focused table must stay available.
    await expect(page.locator('body > [aria-hidden="true"]:has([role="grid"])')).toHaveCount(0);
  };
  const missingYield = /Erwarteter Ertrag fehlt oder ist ungültig/;
  const expected = cell(page, planId, 'expected_harvest');
  await expect(expected).toHaveText('—');
  await expected.click();
  for (const [forward, back] of [['ArrowRight', 'ArrowLeft'], ['Tab', 'Shift+Tab']] as const) {
    await page.keyboard.press(forward);
    await expectNotesFocused();
    await page.keyboard.press(back);
    await expect(expected).toBeFocused();
    await expect(tooltip).toContainText(missingYield);
    await expect(preview).toHaveCount(0);
    await expect(tooltip).toContainText(missingYield);
  }
  await page.screenshot({ path: testInfo.outputPath('reason-from-notes-1440.png'), animations: 'disabled' });

  // The preview still opens the note, and closing the note brings no tooltip back.
  await page.keyboard.press('ArrowRight');
  await expectNotesFocused();
  await page.screenshot({ path: testInfo.outputPath('notes-preview-1440.png'), animations: 'disabled' });
  await preview.getByRole('button', { name: 'Notiz öffnen' }).click();
  await expect(page.getByRole('textbox')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('textbox')).toHaveCount(0);
  await expect(tooltip).toHaveCount(0);

  // The harvest dates next to the notes; the crop has no harvest duration.
  for (const name of ['Erwartete Ernte', 'Pflanzen', 'Fläche (m²)']) await toggleColumn(page, name, false);
  const harvestEnd = cell(page, planId, 'harvest_end_date');
  await expect(harvestEnd).toHaveText('—');
  await harvestEnd.click();
  await page.keyboard.press('ArrowRight');
  await expectNotesFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(harvestEnd).toBeFocused();
  await expect(tooltip).toContainText('keine Erntedauer hinterlegt');
});

test('a cell with a value shows no tooltip when the keyboard comes back from the notes (#3235)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-no-reason-from-notes', { loginAsAdmin: true });
  const { narrow: planId } = await seedPlans(page);
  await page.goto('/app/planting-plans');
  const plants = cell(page, planId, 'plants_count');
  await expect(plants).toBeVisible();
  await plants.click();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Notiz', exact: true })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(plants).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Notiz', exact: true })).toHaveCount(0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
});

test('a width recorded after the plan date shows no bed metres, open or saved (#3228)', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-bed-metres-later-width', { loginAsAdmin: true });
  // The season lies around today, which is the date an area created without a season is recorded from.
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const [month, dayOfMonth] = [date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0'));
    return {
      iso: `${date.getFullYear()}-${month}-${dayOfMonth}`,
      typed: `${dayOfMonth}.${month}.${date.getFullYear()}`,
      shown: `${date.getDate()}.${date.getMonth() + 1}.${date.getFullYear()}`,
    };
  };
  const [before, measuredFrom, after] = [day(-10), day(0), day(10)];
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: day(-100).iso, end_date: day(200).iso,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Spätmaßhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Spätmaßfeld', location: location.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Spät vermessen', field: field.id, length_m: 12, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Spätsalat', cultivation_type: 'direct_sowing', growth_duration_days: 60,
    row_spacing_m: 0.25, distance_within_row_m: 0.2,
  });
  const planId = (await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: before.iso,
    cultivation_type: 'direct_sowing', area_usage_sqm: 6,
  })).id;

  // Focusing selects the day segment, so the cell is focused before the whole date is typed over it.
  const typeSowingDate = async (typed: string) => {
    const input = editingInput(page, 'sowing_date').first();
    await cell(page, planId, 'sowing_date').click();
    await expect(input).toBeFocused();
    await input.fill(typed);
    await expect(input).toHaveValue(typed);
  };

  await page.goto('/app/planting-plans');
  await expect(cell(page, planId, 'area_m2')).toBeVisible();
  await toggleColumn(page, 'Beetmeter', true);

  const metres = cell(page, planId, 'bed_metres');
  const reason = `Die Beetbreite ist erst ab dem ${measuredFrom.shown} erfasst.`;
  await expect(metres).toHaveText('—');
  await metres.getByTestId('cell-hint').hover();
  await expect(page.getByRole('tooltip')).toHaveText(reason);
  await page.screenshot({ path: testInfo.outputPath('later-width-tooltip-1440.png'), animations: 'disabled' });

  // The open row follows the planting date across the first recorded width, and back.
  await cell(page, planId, 'area_m2').dblclick();
  await expect(editingInput(page, 'area_m2')).toBeVisible();
  await expect(metres).toHaveText('—');
  await expect(editingInput(page, 'bed_metres')).toHaveCount(0);
  await expect(metres).toHaveAttribute('aria-readonly', 'true');
  // Locked, it stays out of the Tab order although it can unlock in this edit.
  await cell(page, planId, 'plants_count').click();
  await page.keyboard.press('Tab');
  await expect.poll(() => cell(page, planId, 'notes').evaluate(el => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(editingInput(page, 'plants_count')).toBeFocused();
  // A direct sowing's date is entered under Sowing (#3208).
  await typeSowingDate(after.typed);
  await expect(editingInput(page, 'bed_metres')).toHaveValue('5');
  await typeSowingDate(before.typed);
  await expect(metres).toHaveText('—');
  await expect(editingInput(page, 'bed_metres')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('later-width-open-before-1440.png'), animations: 'disabled' });
  await typeSowingDate(after.typed);
  // The editor is there although the row was opened without a width.
  await metres.click();
  await editingInput(page, 'bed_metres').fill('4');
  await expect(editingInput(page, 'area_m2')).toHaveValue('4,8');
  await expect(editingInput(page, 'plants_count')).toHaveValue('96');
  await cell(page, planId, 'area_m2').click();
  await editingInput(page, 'area_m2').fill('6');
  await expect(editingInput(page, 'bed_metres')).toHaveValue('5');
  // Focusing shows the value that followed the area, not the one typed before.
  await metres.click();
  await expect(editingInput(page, 'bed_metres')).toBeFocused();
  await expect(editingInput(page, 'bed_metres')).toHaveValue('5');
  await page.screenshot({ path: testInfo.outputPath('later-width-open-after-1440.png'), animations: 'disabled' });
  const saved = planSaved(page, planId);
  await editingInput(page, 'bed_metres').press('Enter');
  expect((await saved).status()).toBe(200);
  await expect(metres).toHaveText('5,00 m');
  await page.screenshot({ path: testInfo.outputPath('later-width-saved-1440.png'), animations: 'disabled' });

  // Moved back before the width: the saved row agrees with the open one.
  const movedBack = planSaved(page, planId);
  await cell(page, planId, 'area_m2').dblclick();
  await typeSowingDate(before.typed);
  await expect(metres).toHaveText('—');
  await editingInput(page, 'sowing_date').first().press('Enter');
  expect((await movedBack).status()).toBe(200);
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  await expect(metres).toHaveText('—');
  await metres.getByTestId('cell-hint').hover();
  await expect(page.getByRole('tooltip')).toHaveText(reason);

  // A new row, whose empty count cell holds no number yet, has no date and reads today's width.
  await page.getByRole('button', { name: 'Anbauplan hinzufügen', exact: true }).click();
  const newRow = page.locator('.MuiDataGrid-row--editing');
  const newCell = (field: string) => newRow.locator(`[data-field="${field}"]`);
  await newCell('crop').getByRole('combobox').fill('Spätsalat');
  await page.getByRole('option', { name: 'Spätsalat', exact: true }).click();
  await newCell('bed').dblclick();
  await page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' }).fill('Spät vermessen');
  await page.getByRole('option', { name: /^Spät vermessen / }).click();
  await newCell('area_m2').click();
  await editingInput(page, 'area_m2').fill('');
  await expect(editingInput(page, 'bed_metres')).toHaveValue('');
  await newCell('bed_metres').click();
  await editingInput(page, 'bed_metres').fill('5');
  await expect(editingInput(page, 'area_m2')).toHaveValue('6');
  await expect(editingInput(page, 'plants_count')).toHaveValue('120');
});

test('bed metres keep the last readable date while a date is being typed (#3376)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-bed-metres-unreadable', { loginAsAdmin: true });
  // The bed's width is recorded from today, so the season lies around it.
  const day = (offset: number) => {
    const date = new Date();
    date.setDate(date.getDate() + offset);
    const [month, dayOfMonth] = [date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0'));
    return { iso: `${date.getFullYear()}-${month}-${dayOfMonth}`, digits: `${dayOfMonth}${month}${date.getFullYear()}` };
  };
  const [before, after] = [day(-10), day(10)];
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: day(-100).iso, end_date: day(200).iso,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Tipphof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Tippfeld', location: location.id });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Tippbeet', field: field.id, length_m: 12, width_m: 1.2,
  });
  const spacing = { growth_duration_days: 60, row_spacing_m: 0.25, distance_within_row_m: 0.2 };
  const directCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Tippsalat', cultivation_type: 'direct_sowing', ...spacing,
  });
  const plantedCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Tippkohl', cultivation_type: 'pre_cultivation', propagation_duration_days: 20, ...spacing,
  });
  const createPlan = async (crop: number, cultivation: string, date: string) => (
    await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop, planting_date: date, cultivation_type: cultivation, area_usage_sqm: 6,
    })).id;
  // A direct sowing's date is typed under Sowing, a planting under Planting.
  const cases = [
    { field: 'sowing_date', planId: await createPlan(directCrop.id, 'direct_sowing', before.iso) },
    { field: 'planting_date', planId: await createPlan(plantedCrop.id, 'pre_cultivation', before.iso) },
  ];

  await page.goto('/app/planting-plans');
  await expect(cell(page, cases[0].planId, 'area_m2')).toBeVisible();
  await toggleColumn(page, 'Beetmeter', true);

  for (const { field: dateField, planId } of cases) {
    const metres = cell(page, planId, 'bed_metres');
    const input = editingInput(page, dateField).first();
    await expect(metres).toHaveText('—');
    await cell(page, planId, dateField).dblclick();
    await expect(input).toBeFocused();

    // No day is "00": the text is no date, and the earlier one still has no recorded width.
    await page.keyboard.type('00');
    await expect(input).toHaveValue(/^00\./);
    await expect(metres).toHaveText('—');
    await expect(editingInput(page, 'bed_metres')).toHaveCount(0);

    await page.keyboard.press('Control+a');
    await page.keyboard.type(after.digits);
    await expect(editingInput(page, 'bed_metres')).toHaveValue('5');
    // Backspace leaves the year empty: the date after the width stays in force.
    await page.keyboard.press('Backspace');
    await expect(input).toHaveValue(/\.\d{3}$/);
    await expect(editingInput(page, 'bed_metres')).toHaveValue('5');
    await page.keyboard.press('Escape');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await expect(metres).toHaveText('—');
  }
});

test('the keyboard shows why bed metres are empty, from both sides (#3347)', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'plan-bed-metres-keys', { loginAsAdmin: true });
  const plans = await seedPlans(page);
  await page.goto('/app/planting-plans');
  await expect(cell(page, plans.narrow, 'area_m2')).toBeVisible();
  await toggleColumn(page, 'Beetmeter', true);

  const tooltip = page.getByRole('tooltip');
  const empty = cell(page, plans.unmeasured, 'bed_metres');
  await expect(empty).toHaveText('—');
  // Bed metres sit between the plant count and the notes; walk in from either side.
  for (const [forward, back] of [['ArrowRight', 'ArrowLeft'], ['Tab', 'Shift+Tab']]) {
    for (const [neighbor, into] of [['plants_count', forward], ['notes', back]]) {
      await cell(page, plans.unmeasured, 'bed_metres').click();
      await page.keyboard.press(neighbor === 'notes' ? forward : back);
      await expect.poll(() => cell(page, plans.unmeasured, neighbor)
        .evaluate(element => element.contains(document.activeElement))).toBe(true);
      await expect(tooltip).toHaveCount(0);
      await page.keyboard.press(into);
      await expect.poll(() => empty.evaluate(element => element.contains(document.activeElement))).toBe(true);
      await expect(tooltip).toHaveText('Für dieses Beet ist keine Breite erfasst.');
    }
  }
  await page.screenshot({ path: testInfo.outputPath('bed-metres-keyboard-1440.png'), animations: 'disabled' });
  // One key press leaves the cell, and a cell with a value says nothing.
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => cell(page, plans.narrow, 'bed_metres')
    .evaluate(element => element.contains(document.activeElement))).toBe(true);
  await expect(tooltip).toHaveCount(0);
});
