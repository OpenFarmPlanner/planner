import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

test.use({ timezoneId: 'America/Los_Angeles' });

const PLANS = '/app/planting-plans';
const CROP = 'Pflücksalat im Boden';

async function seed(page: Page, request: APIRequestContext, scenario: string) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const create = <T = { id: number }>(path: string, data: Record<string, unknown>) =>
    apiRequest<T>(page, 'POST', path, data);
  // Custom boundaries, not calendar years.
  const earlier = await create<{ id: number; label: string }>('/seasons/', { start_date: '2025-03-01', end_date: '2026-02-28' });
  const season = await create<{ id: number; label: string }>('/seasons/', { start_date: '2026-03-01', end_date: '2027-02-28' });
  const location = await create('/locations/', { name: 'Ist-Hof' });
  const field = await create('/fields/', { location: location.id, name: 'Ist-Parzelle' });
  const bed = await create('/beds/', { field: field.id, name: 'Ist-Beet', length_m: 10, width_m: 1 });
  const crop = await create('/crops/', {
    name: CROP, cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
    growth_duration_days: 60, harvest_duration_days: 10,
  });
  return { earlier, season, bed, crop, create };
}

// Stored only right before navigating: the open app rewrites its fallback season while the seed runs.
async function openPlans(page: Page, seasonId: number) {
  const setSeason = (id: number) => page.evaluate(value => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(value));
  }, id);
  const readSeason = () => page.evaluate(() =>
    localStorage.getItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`),
  );
  await page.waitForLoadState('networkidle');
  await setSeason(seasonId);
  await page.goto(PLANS);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  if (await readSeason() !== String(seasonId)) {
    await page.waitForLoadState('networkidle');
    await setSeason(seasonId);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  await expect.poll(readSeason).toBe(String(seasonId));
}

async function selectMode(page: Page, name: string) {
  const modes = page.getByRole('button', { name: /^Terminansicht / });
  await modes.click();
  await page.getByRole('menu', { name: 'Terminansicht' }).getByRole('menuitemradio', { name, exact: true }).click();
  await expect(modes.getByText(name, { exact: true })).toBeVisible();
}

async function openDraft(page: Page) {
  await page.getByRole('button', { name: 'Anbauplan hinzufügen', exact: true }).click();
  const draft = page.getByRole('grid').locator('[role="row"][data-id^="-"]');
  const cell = (field: string) => draft.locator(`[data-field="${field}"]`);
  await expect(draft).toBeVisible();
  await cell('crop').getByRole('combobox').fill(CROP);
  await page.getByRole('option', { name: CROP, exact: true }).click();
  await cell('cultivation_type').getByRole('combobox').click();
  await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
  await cell('bed').dblclick();
  await page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' }).fill('Ist-Beet');
  await page.getByRole('option', { name: /^Ist-Beet / }).click();
  return { draft, cell };
}

// A direct sowing's one date stands under Sowing while both date columns are shown (#3208).
async function enterActualStart(page: Page, cell: (field: string) => ReturnType<Page['locator']>, date: string) {
  const start = cell('sowing_date');
  await start.focus();
  await start.press('Enter');
  const input = start.getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
  await expect(input).toBeFocused();
  await input.fill(date);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
}

async function typePlannedStart(
  page: Page, cell: (field: string) => ReturnType<Page['locator']>, date: string, field = 'sowing_date',
) {
  const start = cell(field);
  await start.dblclick();
  const input = start.locator('input[type="text"]');
  await expect(input).toBeVisible();
  await input.fill(date);
  await input.press('Enter');
}

const recordButton = (page: Page) => page.getByTestId('planting-plan-record-planned-start');
const gridAlert = (page: Page) => page.getByRole('alert').filter({ has: page.getByTestId('grid-edit-discard-changes') });

async function saveWithArea(cell: (field: string) => ReturnType<Page['locator']>, area = '2') {
  const input = cell('area_m2').getByRole('textbox');
  await cell('area_m2').dblclick();
  await input.fill(area);
  await input.press('Enter');
}

const planCreate = (page: Page) => page.waitForResponse(response =>
  response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/planting-plans/'
  && response.status() !== 409);

test('creates an actual-only direct sowing and shows it in the calendar without a planned date', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-create');
  // A planned plan sown ten days late shows its planned start beside the bar.
  const late = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: '2026-06-01', actual_sowing_date: '2026-06-11', area_usage_sqm: 1,
  });

  await openPlans(page, season.id);
  await selectMode(page, 'Tatsächlich');
  const { draft, cell } = await openDraft(page);
  await expect(cell('planting_date')).toHaveAttribute('aria-readonly', 'true');
  await expect(cell('planting_date')).toHaveText('—');
  await enterActualStart(page, cell, '10.04.2026');
  await expect(cell('sowing_date')).toHaveText('10.4.2026');

  // The planned date stays a separate draft: Planned mode shows none, the actual one returns.
  await selectMode(page, 'Geplant');
  await expect(cell('sowing_date')).not.toContainText('10.4.2026');
  await selectMode(page, 'Tatsächlich');
  await expect(cell('sowing_date')).toHaveText('10.4.2026');

  const area = cell('area_m2').getByRole('textbox');
  await cell('area_m2').dblclick();
  await area.fill('2');
  const save = planCreate(page);
  await area.press('Enter');
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ actual_sowing_date: '2026-04-10', planting_date: null });
  const saved = await response.json() as PlantingPlan & { id: number };
  expect(saved).toMatchObject({
    planting_date: null, actual_sowing_date: '2026-04-10', operational_start_date: '2026-04-10',
    operational_harvest_start_date: '2026-06-09', operational_harvest_end_date: '2026-06-19',
  });
  await expect(draft).toHaveCount(0);

  await page.reload();
  const row = (field: string) => page.locator(`[role="row"][data-id="${saved.id}"] [data-field="${field}"]`);
  await expect(row('sowing_date')).toHaveText('10.4.2026');
  await expect(row('planting_date')).toHaveText('—');
  await selectMode(page, 'Plan mit Ist');
  await expect(row('harvest_date')).toHaveText('9.6.2026');
  await selectMode(page, 'Geplant');
  await expect(row('sowing_date')).not.toContainText('2026');
  // The empty Planned cell points to the recorded date instead of showing it as a planned one (#2659).
  const hint = row('sowing_date').getByTestId('cell-hint');
  await expect(hint).toContainText('Ist-Termin erfasst');
  await row('sowing_date').click();
  await expect(page.getByRole('tooltip')).toContainText('10.4.2026');
  await expect(page.getByRole('tooltip')).toContainText('Terminansichten „Tatsächlich“ und „Plan mit Ist“');
  // A plan with a planned date keeps showing it, without the hint.
  const plannedRow = page.locator(`[role="row"][data-id="${late.id}"] [data-field="sowing_date"]`);
  await expect(plannedRow).toContainText('1.6.2026');
  await expect(plannedRow.getByTestId('cell-hint').filter({ hasText: 'Ist-Termin erfasst' })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('actual-only-table.png'), animations: 'disabled' });

  await page.goto('/app/gantt-chart?view=field');
  const viewport = page.getByTestId('gantt-virtual-viewport');
  const growth = (id: number) => viewport.locator(`[data-rmg-component="task"][data-task-id="plan-${id}-growth"]`);
  await expect(growth(saved.id)).toBeVisible();
  await expect(growth(late.id)).toBeVisible();
  await expect(viewport.getByRole('img', { name: 'Geplanter Beginn: 1.6.2026' })).toHaveCount(1);
  const markers = viewport.locator('[data-rmg-component="task-marker"]');
  await expect(markers).toHaveCount(1);
  const marker = (await markers.boundingBox())!;
  const lateBar = (await growth(late.id).boundingBox())!;
  expect(marker.x).toBeLessThan(lateBar.x);
  await page.screenshot({ path: info.outputPath('actual-only-calendar.png'), animations: 'disabled' });
});

test('offers the season of a recorded start in another season', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { earlier, season, bed, crop, create } = await seed(page, request, 'actual-only-season-offer');
  // The date-view selector sits in the toolbar, which an empty season does not show.
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });

  await openPlans(page, season.id);
  await selectMode(page, 'Plan mit Ist');
  const { cell } = await openDraft(page);
  await enterActualStart(page, cell, '05.10.2025');
  const area = cell('area_m2').getByRole('textbox');
  await cell('area_m2').dblclick();
  await area.fill('1');
  await area.press('Enter');

  const dialog = page.getByRole('dialog', { name: 'Saison wählen' });
  await expect(dialog).toContainText(`Der Ist-Termin liegt in der Saison ${earlier.label}.`);
  await expect(dialog.getByRole('button', { name: `In ${earlier.label} speichern` })).toBeFocused();
  await page.screenshot({ path: info.outputPath('season-choice-dialog.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('grid').locator('[role="row"][data-id^="-"]')).toHaveCount(1);

  await area.press('Enter');
  const save = planCreate(page);
  await dialog.getByRole('button', { name: `In ${earlier.label} speichern` }).click();
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(await response.json()).toMatchObject({ season: earlier.id, actual_sowing_date: '2025-10-05', planting_date: null });
  await expect(page.getByRole('alert').filter({ hasText: `In der Saison ${earlier.label} gespeichert.` })).toBeVisible();
});

// Calendar-year seasons around today: only the next one can be created without further questions (#3322).
async function seedCalendarSeason(page: Page, request: APIRequestContext, scenario: string) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const create = <T = { id: number }>(path: string, data: Record<string, unknown>) =>
    apiRequest<T>(page, 'POST', path, data);
  const year = new Date().getFullYear();
  const season = await create<{ id: number; label: string }>('/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await create('/locations/', { name: 'Ist-Hof' });
  const field = await create('/fields/', { location: location.id, name: 'Ist-Parzelle' });
  const bed = await create('/beds/', { field: field.id, name: 'Ist-Beet', length_m: 10, width_m: 1 });
  const crop = await create('/crops/', {
    name: CROP, cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
    growth_duration_days: 60, harvest_duration_days: 10,
  });
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: `${year}-05-01`, area_usage_sqm: 1,
  });
  const readSeasons = async () => (await apiRequest<{ results: { id: number; start_date: string; label: string }[] }>(
    page, 'GET', '/seasons/',
  )).results;
  return { year, season, bed, crop, create, readSeasons };
}

const seasonDialog = (page: Page) => page.getByRole('dialog', { name: 'Saison wählen' });

// Tab, not Enter: a new row with a suggested area would be saved before the area is typed.
async function enterPlannedStart(cell: (field: string) => ReturnType<Page['locator']>, date: string) {
  await cell('sowing_date').dblclick();
  const input = cell('sowing_date').locator('input[type="text"]');
  await input.fill(date);
  await input.press('Tab');
}

test('creates the season of a planned date and saves the open row there (#3322)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { year, season, readSeasons } = await seedCalendarSeason(page, request, 'planned-next-season-create');
  await openPlans(page, season.id);
  const { draft, cell } = await openDraft(page);
  await enterPlannedStart(cell, `15.04.${year + 1}`);
  await saveWithArea(cell, '1');

  const dialog = seasonDialog(page);
  await expect(dialog).toContainText(`Das geplante Datum liegt in der Saison ${year + 1}`);
  await expect(dialog).toContainText('die es noch nicht gibt');
  await page.screenshot({ path: info.outputPath('planned-season-create.png'), animations: 'disabled' });

  // Declined, the row stays open with everything entered and no season is created.
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();
  await expect(draft).toHaveCount(1);
  await expect(cell('sowing_date').locator('input[type="text"]')).toHaveValue(`15.04.${year + 1}`);
  expect(await readSeasons()).toHaveLength(1);

  await cell('area_m2').getByRole('textbox').press('Enter');
  const created = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/planting-plans/' && response.status() === 201);
  const switched = page.waitForURL(url => url.searchParams.has('planId'));
  await dialog.getByRole('button', { name: 'Saison anlegen und speichern' }).click();
  const plan = await (await created).json() as PlantingPlan & { id: number; season: number };
  await switched;
  await page.waitForLoadState('networkidle');
  const next = (await readSeasons()).find(item => item.start_date === `${year + 1}-01-01`)!;
  expect(plan).toMatchObject({ season: next.id, planting_date: `${year + 1}-04-15` });

  // The table moves on to that season and shows the saved plan.
  await expect(page.locator(`[role="row"][data-id="${plan.id}"]`)).toBeVisible();
});

test('switches to the existing season of a planned date and saves there (#3322)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { year, season, create } = await seedCalendarSeason(page, request, 'planned-next-season-switch');
  const next = await create<{ id: number; label: string }>('/seasons/', {
    start_date: `${year + 1}-01-01`, end_date: `${year + 1}-12-31`,
  });
  await openPlans(page, season.id);
  const { cell } = await openDraft(page);
  await enterPlannedStart(cell, `15.04.${year + 1}`);
  await saveWithArea(cell, '1');

  const dialog = seasonDialog(page);
  await expect(dialog).toContainText(
    `Das geplante Datum liegt in der Saison ${next.label}. Dorthin wechseln und den Anbauplan dort speichern?`,
  );
  const created = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/planting-plans/' && response.status() === 201);
  const switched = page.waitForURL(url => url.searchParams.has('planId'));
  await dialog.getByRole('button', { name: `In ${next.label} speichern` }).click();
  const plan = await (await created).json() as PlantingPlan & { id: number };
  await switched;
  await page.waitForLoadState('networkidle');
  expect(plan).toMatchObject({ season: next.id, planting_date: `${year + 1}-04-15` });
  await expect(page.locator(`[role="row"][data-id="${plan.id}"]`)).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    localStorage.getItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`))).toBe(String(next.id));
});

for (const existing of [false, true]) {
  test(`phone form saves a planned date in ${existing ? 'the existing season it belongs to' : 'the season it creates for it'} (#3322)`, async ({ page, request }, info) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const { year, season, create, readSeasons } = await seedCalendarSeason(page, request, `planned-next-season-phone-${existing}`);
    if (existing) await create('/seasons/', { start_date: `${year + 1}-01-01`, end_date: `${year + 1}-12-31` });
    await openPlans(page, season.id);
    await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
    const form = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
    const selects = form.getByRole('combobox');
    await selects.nth(0).click();
    await page.getByRole('option', { name: CROP, exact: true }).click();
    await selects.nth(1).click();
    await page.getByRole('option', { name: /\| Ist-Beet \(/ }).click();
    await selects.nth(2).click();
    await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
    const date = form.getByRole('textbox', { name: 'Aussaattermin', exact: true });
    await date.fill(`15.04.${year + 1}`);
    await form.getByRole('button', { name: 'Hinzufügen', exact: true }).click();

    const dialog = seasonDialog(page);
    await expect(dialog).toContainText(existing ? 'Dorthin wechseln' : 'die es noch nicht gibt');
    await page.screenshot({ path: info.outputPath('planned-season-phone.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
    await expect(date).toHaveValue(`15.04.${year + 1}`);
    expect(await readSeasons()).toHaveLength(existing ? 2 : 1);

    await form.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
    const created = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/planting-plans/' && response.status() === 201);
    const switched = page.waitForURL(url => url.searchParams.has('planId'));
    await dialog.getByRole('button', { name: existing ? /^In .+ speichern$/ : 'Saison anlegen und speichern' }).click();
    const plan = await (await created).json() as PlantingPlan & { id: number; season: number };
    await switched;
    await page.waitForLoadState('networkidle');
    const next = (await readSeasons()).find(item => item.start_date === `${year + 1}-01-01`)!;
    expect(plan).toMatchObject({ season: next.id, planting_date: `${year + 1}-04-15` });
    await expect.poll(() => page.evaluate(() =>
      localStorage.getItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`))).toBe(String(next.id));
    await expect(form).toBeHidden();
  });
}

test('offers a planned start before the season as the actual one', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-record-planned');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  const creates: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/planting-plans/') creates.push(req.url());
  });

  await openPlans(page, season.id);
  await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();
  const { draft, cell } = await openDraft(page);
  await typePlannedStart(page, cell, '19.12.2022');

  const alert = gridAlert(page);
  await expect(alert).toContainText(
    `Der geplante Aussaattermin liegt vor der Saison ${season.label}. Steht die Kultur schon im Beet? Dann trage ihn als Ist-Termin ein.`);
  const buttons = alert.getByRole('button');
  await expect(buttons).toHaveText(['Als Ist-Termin übernehmen', 'Änderungen verwerfen']);
  await page.screenshot({ path: info.outputPath('record-planned-start-banner.png'), animations: 'disabled' });
  const attempts = creates.length;

  await recordButton(page).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Terminansicht / }).getByText('Plan mit Ist', { exact: true })).toBeVisible();
  await expect(cell('sowing_date')).toHaveText('19.12.2022');
  await expect(cell('sowing_date')).toBeFocused();
  expect(creates.length, 'pressing the button must not save by itself').toBe(attempts);

  await saveWithArea(cell);
  // The date also lies before the first season, so the season of the recorded start is offered (#2700).
  const save = planCreate(page);
  await page.getByRole('dialog', { name: 'Saison wählen' }).getByRole('button', { name: `In ${season.label} behalten` }).click();
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    crop: crop.id, bed: bed.id, planting_date: null, actual_sowing_date: '2022-12-19',
  });
  const saved = await response.json() as PlantingPlan & { id: number };
  expect(saved).toMatchObject({ planting_date: null, actual_sowing_date: '2022-12-19', season: season.id });
  await expect(draft).toHaveCount(0);

  await page.reload();
  const row = (field: string) => page.locator(`[role="row"][data-id="${saved.id}"] [data-field="${field}"]`);
  await expect(row('sowing_date')).toHaveText('19.12.2022');
  await selectMode(page, 'Geplant');
  await expect(row('sowing_date')).not.toContainText('2022');
});

test('keeps the plain season error for a date after the season or a future date before it', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, crop, create } = await seed(page, request, 'actual-only-no-offer');
  const future = await create<{ id: number; label: string }>('/seasons/', { start_date: '2090-01-01', end_date: '2090-12-31' });
  await create('/planting-plans/', {
    season: future.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2090-05-01', area_usage_sqm: 1,
  });

  await openPlans(page, future.id);
  await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();
  const message = 'Aussaattermin muss innerhalb der Saison liegen (1.1.2090 – 31.12.2090).';
  // Neither has a season to offer: the next one that could be created is 2091 (#3322).
  for (const date of ['05.05.2092', '01.01.2089']) {
    const { cell } = await openDraft(page);
    await typePlannedStart(page, cell, date);
    const alert = gridAlert(page);
    await expect(alert).toContainText(message);
    await expect(recordButton(page)).toHaveCount(0);
    await expect(alert.getByRole('button')).toHaveText(['Änderungen verwerfen']);
    await page.getByTestId('grid-edit-discard-changes').click();
    await expect(page.getByRole('grid').locator('[role="row"][data-id^="-"]')).toHaveCount(0);
  }
});

test('replaces the planned date of a saved plan with the actual one, in one step', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, create } = await seed(page, request, 'actual-only-record-saved');
  const transplant = await create('/crops/', {
    name: 'Anzucht-Salat', cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'],
    propagation_duration_days: 14, growth_duration_days: 60, harvest_duration_days: 10,
  });
  const plan = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: season.id, crop: transplant.id, bed: bed.id, cultivation_type: 'pre_cultivation',
    planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  const writes: { method: string; status: number }[] = [];
  page.on('response', response => {
    const method = response.request().method();
    if (method !== 'GET' && new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/`) {
      writes.push({ method, status: response.status() });
    }
  });

  await openPlans(page, season.id);
  const row = page.locator(`[role="row"][data-id="${plan.id}"]`);
  const cell = (field: string) => row.locator(`[data-field="${field}"]`);
  await expect(row).toBeVisible();
  await typePlannedStart(page, cell, '19.12.2022', 'planting_date');
  const alert = gridAlert(page);
  await expect(alert).toContainText(`Der geplante Pflanztermin liegt vor der Saison ${season.label}.`);

  // Discarding keeps the saved plan.
  await page.getByTestId('grid-edit-discard-changes').click();
  await expect(alert).toHaveCount(0);
  expect(await apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
    planting_date: '2026-05-01', actual_transplanting_date: null,
  });

  await typePlannedStart(page, cell, '19.12.2022', 'planting_date');
  await expect(alert).toContainText('Der geplante Pflanztermin liegt vor der Saison');
  writes.length = 0;
  await recordButton(page).click();
  await expect(alert).toHaveCount(0);
  await expect(cell('planting_date')).toHaveText('19.12.2022');
  expect(writes, 'pressing the button must not save by itself').toEqual([]);

  await saveWithArea(cell);
  await expect.poll(() => writes.filter(write => write.status === 200).length).toBe(1);
  expect(writes).toEqual([{ method: 'PUT', status: 200 }]);
  expect(await apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
    planting_date: null, actual_transplanting_date: '2022-12-19', season: season.id,
  });
});

test('drops a rejected planned date when the actual start is entered in another date view', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-switch-view');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });

  await openPlans(page, season.id);
  await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();
  const { cell } = await openDraft(page);
  await typePlannedStart(page, cell, '19.12.2022');
  await expect(gridAlert(page)).toContainText('liegt vor der Saison');
  await selectMode(page, 'Tatsächlich');
  await enterActualStart(page, cell, '19.12.2022');
  await expect(gridAlert(page)).toHaveCount(0);

  await saveWithArea(cell);
  const save = planCreate(page);
  await page.getByRole('dialog', { name: 'Saison wählen' }).getByRole('button', { name: `In ${season.label} behalten` }).click();
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ planting_date: null, actual_sowing_date: '2022-12-19' });
});

test('keeps a valid planned date next to the actual one', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-keep-planned');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });

  await openPlans(page, season.id);
  await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();
  const { cell } = await openDraft(page);
  await cell('area_m2').dblclick();
  await cell('area_m2').getByRole('textbox').fill('2');
  const save = planCreate(page);
  await typePlannedStart(page, cell, '10.05.2026');
  const created = await (await save).json() as PlantingPlan & { id: number };
  expect(created).toMatchObject({ planting_date: '2026-05-10', actual_sowing_date: null });

  await selectMode(page, 'Tatsächlich');
  const savedCell = (field: string) => page.locator(`[role="row"][data-id="${created.id}"] [data-field="${field}"]`);
  await enterActualStart(page, savedCell, '05.05.2026');
  await expect(savedCell('sowing_date')).toHaveText('5.5.2026');
  await expect.poll(() => apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${created.id}/`)).toMatchObject({
    planting_date: '2026-05-10', actual_sowing_date: '2026-05-05',
  });
});

/** Types an actual date without confirming it, then uses the date-view menu (#3252). */
async function typeActualAndUseDateViews(
  page: Page, cell: (field: string) => ReturnType<Page['locator']>, date: string, choose: string | null,
) {
  await cell('sowing_date').focus();
  await cell('sowing_date').press('Enter');
  const input = cell('sowing_date').getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
  await expect(input).toBeFocused();
  await input.fill(date);
  if (choose) {
    await selectMode(page, choose);
    return;
  }
  await page.getByRole('button', { name: /^Terminansicht / }).click();
  await expect(page.getByRole('menu', { name: 'Terminansicht' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
}

test('saves a typed, unconfirmed actual date after the date-view menu was used', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-unconfirmed');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  await openPlans(page, season.id);
  await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();

  // Closed with Escape, then each other view chosen.
  for (const [choose, date, iso] of [
    [null, '10.04.2026', '2026-04-10'], ['Plan mit Ist', '11.04.2026', '2026-04-11'], ['Geplant', '12.04.2026', '2026-04-12'],
  ] as const) {
    await selectMode(page, 'Tatsächlich');
    const { draft, cell } = await openDraft(page);
    await typeActualAndUseDateViews(page, cell, date, choose);
    const save = planCreate(page);
    await saveWithArea(cell, '1');
    const response = await save;
    expect(response.status(), await response.text()).toBe(201);
    expect(response.request().postDataJSON()).toMatchObject({ actual_sowing_date: iso, planting_date: null });
    await expect(draft).toHaveCount(0);
  }
});

test('refuses an unconfirmed invalid or future actual date instead of dropping it on save', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-unconfirmed-invalid');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  const creates: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/planting-plans/') creates.push(req.url());
  });
  await openPlans(page, season.id);
  await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();

  for (const [date, message] of [
    ['31.02.2026', 'Ist-Aussaattermin: Gib ein gültiges Datum ein.'],
    ['01.01.2099', 'Ist-Aussaattermin: Dieses Datum liegt in der Zukunft.'],
  ]) {
    await selectMode(page, 'Tatsächlich');
    const { cell } = await openDraft(page);
    await typeActualAndUseDateViews(page, cell, date, 'Geplant');
    await saveWithArea(cell, '1');
    await expect(page.getByRole('tooltip')).toHaveText(message);
    expect(creates).toEqual([]);

    // The typed text is still there to be corrected.
    await selectMode(page, 'Tatsächlich');
    const input = cell('sowing_date').getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
    await expect(input).toHaveValue(date);
    if (date.endsWith('2099')) {
      // The blocked save took no button away: confirming the date offers it again (#3205).
      await input.click();
      await input.press('Enter');
      await expect(page.getByRole('button', { name: 'Als Plandatum übernehmen' })).toBeVisible();
    }
    await input.fill('10.04.2026');
    await input.press('Enter');
    const save = planCreate(page);
    await saveWithArea(cell, '1');
    const response = await save;
    expect(response.status(), await response.text()).toBe(201);
    expect(response.request().postDataJSON()).toMatchObject({ actual_sowing_date: '2026-04-10', planting_date: null });
    creates.length = 0;
  }
});

test('offers the planned date editors after switching to Planned during a row edit (#3251)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, create } = await seed(page, request, 'actual-only-switch-to-planned');
  const transplant = await create('/crops/', {
    name: 'Anzucht-Salat', cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'],
    propagation_duration_days: 14, growth_duration_days: 60, harvest_duration_days: 10,
  });
  const plan = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: season.id, crop: transplant.id, bed: bed.id, cultivation_type: 'pre_cultivation',
    planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  await openPlans(page, season.id);
  const modes = page.getByRole('button', { name: /^Terminansicht / });
  const row = page.locator(`[role="row"][data-id="${plan.id}"]`);
  const saved = (field: string) => row.locator(`[data-field="${field}"]`);
  const editor = (cell: ReturnType<Page['locator']>) => cell.locator('input[type="text"]');
  await expect(row).toBeVisible();

  await selectMode(page, 'Tatsächlich');
  await saved('area_m2').dblclick();
  await saved('area_m2').getByRole('textbox').fill('2');
  await selectMode(page, 'Geplant');
  // The menu's focus stays where it was.
  await expect(modes).toBeFocused();
  await expect(row).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(editor(saved('sowing_date'))).toHaveValue('17.04.2026');
  await expect(editor(saved('planting_date'))).toHaveValue('01.05.2026');
  await expect(saved('area_m2').getByRole('textbox')).toHaveValue('2');

  // Back and forth keeps the session, then the date is entered by keyboard.
  await selectMode(page, 'Tatsächlich');
  await selectMode(page, 'Geplant');
  await saved('area_m2').getByRole('textbox').click();
  await tabUntilFocusedField(page, 'planting_date', 'Shift+Tab');
  await expect(editor(saved('planting_date'))).toBeFocused();
  await editor(saved('planting_date')).fill('08.05.2026');
  await editor(saved('planting_date')).press('Enter');
  await expect.poll(() => apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
    planting_date: '2026-05-08', area_usage_sqm: '2.00',
  });

  // A new row, edited from the combined view and saved with the date typed by mouse.
  await selectMode(page, 'Plan mit Ist');
  const { draft, cell } = await openDraft(page);
  await cell('area_m2').dblclick();
  await cell('area_m2').getByRole('textbox').fill('3');
  await selectMode(page, 'Geplant');
  await expect(draft).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(cell('area_m2').getByRole('textbox')).toHaveValue('3');
  await cell('sowing_date').dblclick();
  await editor(cell('sowing_date')).fill('10.05.2026');
  const save = planCreate(page);
  await editor(cell('sowing_date')).press('Enter');
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({ planting_date: '2026-05-10', area_input_value: 3 });
});

test('mobile form takes a planned start before the season over as the actual one', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-mobile');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  await openPlans(page, season.id);
  await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  // The form's selects carry no accessible names: crop, bed and cultivation type, in that order.
  const selects = dialog.getByRole('combobox');
  await selects.nth(0).click();
  await page.getByRole('option', { name: CROP, exact: true }).click();
  await selects.nth(1).click();
  await page.getByRole('option', { name: /\| Ist-Beet \(/ }).click();
  await selects.nth(2).click();
  await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Aussaattermin', exact: true }).fill('19.12.2022');
  const writes: string[] = [];
  page.on('request', req => { if (req.method() !== 'GET') writes.push(req.method()); });
  await dialog.getByRole('button', { name: 'Hinzufügen', exact: true }).click();

  const message = dialog.getByRole('alert');
  await expect(message).toContainText('Der geplante Aussaattermin liegt vor der Saison');
  await expect(message).toBeInViewport();
  await expect(message).toContainText('Dann trage ihn als Ist-Termin ein.');
  await recordButton(page).click();
  await expect(message).toHaveCount(0);
  expect(writes, 'pressing the button must not save by itself').toEqual([]);
  const actual = dialog.getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
  await expect(actual).toHaveValue('19.12.2022');
  // The button went with its alert, so the focus moves on to the date it filled (#3276).
  await expect(actual).toBeFocused();
  await expect(dialog.getByRole('textbox', { name: 'Aussaattermin', exact: true })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  const save = planCreate(page);
  await page.getByRole('dialog', { name: 'Saison wählen' }).getByRole('button', { name: `In ${season.label} behalten` }).click();
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    crop: crop.id, bed: bed.id, planting_date: null, actual_sowing_date: '2022-12-19',
  });
});

const usePlannedButton = (page: Page) => page.getByTestId('planting-plan-use-as-planned-date');

test('refuses a future actual date and takes it over as the planned one (#3205)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, create } = await seed(page, request, 'actual-only-future-actual');
  const future = await create<{ id: number; label: string }>('/seasons/', { start_date: '2090-01-01', end_date: '2090-12-31' });
  const transplant = await create('/crops/', {
    name: 'Zukunfts-Kohl', cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'],
    propagation_duration_days: 21, growth_duration_days: 60, harvest_duration_days: 10,
  });
  const existing = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: future.id, crop: transplant.id, bed: bed.id, cultivation_type: 'pre_cultivation',
    planting_date: '2090-03-01', area_usage_sqm: 1,
  });
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'GET' && new URL(req.url()).pathname.startsWith('/api/planting-plans/')) writes.push(req.method());
  });
  await openPlans(page, future.id);
  const row = page.locator(`[role="row"][data-id="${existing.id}"]`);
  await expect(row).toBeVisible();
  await selectMode(page, 'Tatsächlich');
  const modeName = (name: string) => page.getByRole('button', { name: /^Terminansicht / }).getByText(name, { exact: true });

  // The planting date of a saved plan, entirely by keyboard.
  const planting = row.locator('[data-field="planting_date"]');
  await planting.focus();
  await planting.press('Enter');
  const input = planting.getByRole('textbox', { name: 'Ist-Pflanztermin', exact: true });
  await input.fill('22.04.2090');
  await input.press('Enter');
  // A saved row's date editor opens without row editing, so there is nothing else to discard.
  const alert = page.getByRole('alert').filter({ has: usePlannedButton(page) });
  await expect(alert).toContainText('Ist-Pflanztermin: Dieses Datum liegt in der Zukunft.');
  await expect(alert.getByRole('button')).toHaveText(['Als Plandatum übernehmen']);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('22.04.2090');
  await page.screenshot({ path: info.outputPath('future-actual-date.png'), animations: 'disabled' });
  await input.press('Tab');
  await expect(usePlannedButton(page)).toBeFocused();
  await usePlannedButton(page).press('Enter');

  await expect(modeName('Geplant')).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(row).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(planting.locator('input[type="text"]')).toHaveValue('22.04.2090');
  await expect(planting.locator('input[type="text"]')).toBeFocused();
  await expect(row.locator('[data-field="sowing_date"] input[type="text"]')).toHaveValue('01.04.2090');
  // The calculated end of harvest follows at once, without another key press (#3346).
  await expect(row.locator('[data-field="harvest_date"] input[type="text"]')).toHaveValue('21.06.2090');
  await expect(row.locator('[data-field="harvest_end_date"]')).toHaveText('1.7.2090');
  expect(writes, 'pressing the button must not save by itself').toEqual([]);

  await planting.locator('input[type="text"]').press('Enter');
  const read = () => apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${existing.id}/`);
  await expect.poll(read).toMatchObject({
    planting_date: '2090-04-22', actual_transplanting_date: null, actual_propagation_start_date: null,
  });
  const tasks = await apiRequest<{ results: { planting_plan: number; due_date: string }[] }>(
    page, 'GET', `/tasks/?planting_plan=${existing.id}&season=${future.id}`,
  );
  expect(tasks.results.map(task => task.due_date)).toEqual(expect.arrayContaining(['2090-04-01', '2090-04-22']));

  // The propagation start of another saved plan, with the pointer.
  const second = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: future.id, crop: transplant.id, bed: bed.id, cultivation_type: 'pre_cultivation',
    planting_date: '2090-06-01', area_usage_sqm: 1,
  });
  await page.reload();
  await selectMode(page, 'Tatsächlich');
  const secondRow = page.locator(`[role="row"][data-id="${second.id}"]`);
  const sowing = secondRow.locator('[data-field="sowing_date"]');
  await sowing.dblclick();
  const propagation = sowing.getByRole('textbox', { name: 'Ist-Anzuchtbeginn', exact: true });
  await propagation.fill('01.05.2090');
  await propagation.press('Enter');
  await expect(alert).toContainText('Ist-Anzuchtbeginn: Dieses Datum liegt in der Zukunft.');
  await usePlannedButton(page).click();

  await expect(modeName('Geplant')).toBeVisible();
  await expect(sowing.locator('input[type="text"]')).toHaveValue('01.05.2090');
  await expect(sowing.locator('input[type="text"]')).toBeFocused();
  await expect(secondRow.locator('[data-field="planting_date"] input[type="text"]')).toHaveValue('22.05.2090');
  await sowing.locator('input[type="text"]').press('Enter');
  await expect.poll(() => apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${second.id}/`)).toMatchObject({
    planting_date: '2090-05-22', actual_propagation_start_date: null, actual_transplanting_date: null,
  });

  // A separately planned propagation start takes the date without moving the planting date.
  const explicit = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: future.id, crop: transplant.id, bed: bed.id, cultivation_type: 'pre_cultivation',
    planting_date: '2090-08-01', planned_propagation_start_date: '2090-07-01', area_usage_sqm: 1,
  });
  await page.reload();
  await selectMode(page, 'Tatsächlich');
  const explicitRow = page.locator(`[role="row"][data-id="${explicit.id}"]`);
  const explicitSowing = explicitRow.locator('[data-field="sowing_date"]');
  await explicitSowing.dblclick();
  const explicitInput = explicitSowing.getByRole('textbox', { name: 'Ist-Anzuchtbeginn', exact: true });
  await explicitInput.fill('10.07.2090');
  await explicitInput.press('Enter');
  await usePlannedButton(page).click();
  await expect(explicitSowing.locator('input[type="text"]')).toHaveValue('10.07.2090');
  await expect(explicitRow.locator('[data-field="planting_date"] input[type="text"]')).toHaveValue('01.08.2090');
  await explicitSowing.locator('input[type="text"]').press('Enter');
  await expect.poll(() => apiRequest<PlantingPlan>(page, 'GET', `/planting-plans/${explicit.id}/`)).toMatchObject({
    planting_date: '2090-08-01', planned_propagation_start_date: '2090-07-10', actual_propagation_start_date: null,
  });

  // A new row, which records its planting date only.
  await selectMode(page, 'Tatsächlich');
  await page.getByRole('button', { name: 'Anbauplan hinzufügen', exact: true }).click();
  const draft = page.getByRole('grid').locator('[role="row"][data-id^="-"]');
  const cell = (field: string) => draft.locator(`[data-field="${field}"]`);
  await cell('crop').getByRole('combobox').fill('Zukunfts-Kohl');
  await page.getByRole('option', { name: 'Zukunfts-Kohl', exact: true }).click();
  await cell('bed').dblclick();
  await page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' }).fill('Ist-Beet');
  await page.getByRole('option', { name: /^Ist-Beet / }).click();
  const start = cell('planting_date');
  await start.focus();
  await start.press('Enter');
  const actualStart = start.getByRole('textbox', { name: 'Ist-Pflanztermin', exact: true });
  await actualStart.fill('10.07.2090');
  // Tab reaches the button in a new row too, as in a saved one (#3276).
  await actualStart.press('Tab');
  await expect(usePlannedButton(page)).toBeFocused();
  await usePlannedButton(page).press('Enter');

  await expect(modeName('Geplant')).toBeVisible();
  await expect(start.locator('input[type="text"]')).toHaveValue('10.07.2090');
  await expect(start.locator('input[type="text"]')).toBeFocused();
  await expect(cell('sowing_date').locator('input[type="text"]')).toHaveValue('19.06.2090');
  const save = planCreate(page);
  await saveWithArea(cell, '1');
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  const body = response.request().postDataJSON() as Record<string, unknown>;
  expect(body).toMatchObject({ planting_date: '2090-07-10' });
  expect(Object.keys(body).filter(key => key.startsWith('actual_') && body[key])).toEqual([]);
});

test('offers the button when a stored future actual date is double-clicked (#3346)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, crop, create } = await seed(page, request, 'actual-only-stored-future');
  const future = await create<{ id: number }>('/seasons/', { start_date: '2090-01-01', end_date: '2090-12-31' });
  const plan = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: future.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: '2090-03-01', area_usage_sqm: 1,
  });
  // The API refuses a future actual date today; such a value was stored before #3205.
  await page.route(/\/api\/planting-plans\/(\?.*)?$/, async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = await response.json() as { results: PlantingPlan[] };
    for (const item of body.results) if (item.id === plan.id) item.actual_sowing_date = '2090-05-01';
    await route.fulfill({ response, json: body });
  });
  await openPlans(page, future.id);
  await selectMode(page, 'Tatsächlich');
  const sowing = page.locator(`[role="row"][data-id="${plan.id}"] [data-field="sowing_date"]`);
  await expect(sowing).toHaveText('1.5.2090');
  const input = sowing.getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
  const alert = page.getByRole('alert').filter({ has: usePlannedButton(page) });

  await sowing.dblclick();
  await expect(alert).toContainText('Ist-Aussaattermin: Dieses Datum liegt in der Zukunft.');
  await input.press('Escape');
  await expect(input).toHaveCount(0);
  await expect(alert).toHaveCount(0);

  await sowing.dblclick();
  await expect(input).toBeFocused();
  await input.press('Tab');
  await expect(usePlannedButton(page)).toBeFocused();
  await usePlannedButton(page).click();
  await expect(sowing.locator('input[type="text"]')).toHaveValue('01.05.2090');
});

test('phone form refuses a future actual date and takes it over as the planned one (#3205)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-mobile-future');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  await openPlans(page, season.id);
  await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  const selects = dialog.getByRole('combobox');
  await selects.nth(0).click();
  await page.getByRole('option', { name: CROP, exact: true }).click();
  await selects.nth(1).click();
  await page.getByRole('option', { name: /\| Ist-Beet \(/ }).click();
  await selects.nth(2).click();
  await page.getByRole('option', { name: 'Direktsaat', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Aussaattermin', exact: true }).fill('19.12.2022');
  const submit = dialog.getByRole('button', { name: 'Hinzufügen', exact: true });
  await submit.click();
  await recordButton(page).click();
  const actual = dialog.getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
  await actual.fill('05.05.2090');
  const writes: string[] = [];
  page.on('request', req => { if (req.method() !== 'GET') writes.push(req.method()); });
  await submit.click();

  const message = dialog.getByRole('alert').filter({ has: usePlannedButton(page) });
  await expect(message).toContainText('Dieses Datum liegt in der Zukunft.');
  await expect(message).toBeInViewport();
  await expect(actual).toHaveAttribute('aria-invalid', 'true');
  await expect(usePlannedButton(page)).toBeVisible();
  await page.screenshot({ path: info.outputPath('future-actual-date-phone.png'), animations: 'disabled' });
  await usePlannedButton(page).click();

  // Other notices of the dialog may stay; the refusal goes.
  await expect(dialog.getByText('Dieses Datum liegt in der Zukunft.')).toHaveCount(0);
  const planned = dialog.getByRole('textbox', { name: 'Aussaattermin', exact: true });
  await expect(planned).toHaveValue('05.05.2090');
  await expect(planned).toBeFocused();
  await expect(actual).toHaveCount(0);
  expect(writes, 'pressing the button must not save by itself').toEqual([]);
});

async function tabUntilFocusedField(page: Page, targetField: string, key: 'Tab' | 'Shift+Tab'): Promise<void> {
  const readField = () => page.evaluate(
    () => document.activeElement?.closest('[role="gridcell"]')?.getAttribute('data-field') ?? null,
  );
  for (let step = 0; step < 12; step += 1) {
    const current = await readField();
    if (current === targetField) {
      return;
    }
    await page.keyboard.press(key);
    await expect.poll(readField).not.toBe(current);
  }
  throw new Error(`Could not reach cell ${targetField} with ${key}`);
}

test('reaches table error alert buttons with Tab and Shift+Tab without re-sending rejected saves (#2844)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-keyboard-alert');
  // Seed two saved plans so the rejected row has another row below it in edit order.
  const firstPlan = await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  await create<PlantingPlan & { id: number }>('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: '2026-06-01', area_usage_sqm: 1,
  });

  const planWrites: { method: string; path: string }[] = [];
  page.on('request', (req) => {
    const method = req.method();
    const pathname = new URL(req.url()).pathname;
    if ((method === 'POST' || method === 'PUT') && pathname.startsWith('/api/planting-plans/')) {
      planWrites.push({ method, path: pathname });
    }
  });

  await openPlans(page, season.id);
  await selectMode(page, 'Geplant');

  const savedRow = page.locator(`[role="row"][data-id="${firstPlan.id}"]`);
  const savedCell = (field: string) => savedRow.locator(`[data-field="${field}"]`);
  await expect(savedRow).toBeVisible();

  // 1. Saved plan: planned date before season -> Enter -> Tab past last cell -> focus on "Als Ist-Termin übernehmen".
  await typePlannedStart(page, savedCell, '19.12.2022');
  const alert = gridAlert(page);
  await expect(alert).toBeVisible();
  const recordBtn = recordButton(page);
  const discardBtn = page.getByTestId('grid-edit-discard-changes');
  await expect(recordBtn).toBeVisible();
  const writesAfterFirstReject = planWrites.length;
  expect(writesAfterFirstReject).toBe(1);

  await page.keyboard.press('Tab');
  await expect(alert).toBeVisible();
  await tabUntilFocusedField(page, 'notes', 'Tab');
  await page.keyboard.press('Tab');
  await expect(alert).toBeVisible();
  await expect(recordBtn).toBeFocused();
  await expect(savedRow).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(savedCell('sowing_date').locator('input[type="text"]')).toHaveValue('19.12.2022');
  expect(planWrites.length, 'Tab past rejected row edge must not re-send save').toBe(writesAfterFirstReject);

  // Alert buttons follow normal page Tab order (not a focus trap).
  await page.keyboard.press('Tab');
  await expect(discardBtn).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(recordBtn).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="alert"]')))).toBe(false);

  // 2. Same rejected saved plan: Shift+Tab up to first cell and once more -> focus on "Als Ist-Termin übernehmen".
  await savedCell('sowing_date').locator('input[type="text"]').focus();
  await tabUntilFocusedField(page, 'crop', 'Shift+Tab');
  await expect(alert).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(recordBtn).toBeFocused();
  expect(planWrites.length, 'Shift+Tab past rejected row edge must not re-send save').toBe(writesAfterFirstReject);

  // 3. Pressing Enter on focused button converts to actual date, switches view to "Plan mit Ist",
  // returns focus to the date cell, and sends no save request.
  await page.keyboard.press('Enter');
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Terminansicht / }).getByText('Plan mit Ist', { exact: true })).toBeVisible();
  await expect(savedCell('sowing_date')).toHaveText('19.12.2022');
  await expect(savedCell('sowing_date')).toBeFocused();
  expect(planWrites.length, 'activating button with Enter must not save').toBe(writesAfterFirstReject);

  // Discard so we can test date-after-season and fixing-the-date on the same saved plan.
  await page.keyboard.press('Escape');
  await expect(savedRow).not.toHaveClass(/MuiDataGrid-row--editing/);
  await selectMode(page, 'Geplant');

  // 4. Date after season -> Tab past last cell -> focus on "Änderungen verwerfen".
  await typePlannedStart(page, savedCell, '05.05.2028');
  await expect(alert).toBeVisible();
  await expect(recordBtn).toHaveCount(0);
  const writesAfterSeasonReject = planWrites.length;
  await tabUntilFocusedField(page, 'notes', 'Tab');
  await page.keyboard.press('Tab');
  await expect(discardBtn).toBeFocused();
  expect(planWrites.length).toBe(writesAfterSeasonReject);

  // 5. Correcting the rejected date and Tabbing past the last cell saves normally and moves focus on.
  const dateInput = savedCell('sowing_date').locator('input[type="text"]');
  await dateInput.focus();
  await dateInput.fill('15.05.2026');
  await tabUntilFocusedField(page, 'notes', 'Tab');
  const saveOk = page.waitForResponse(
    (resp) => resp.request().method() === 'PUT'
      && new URL(resp.url()).pathname === `/api/planting-plans/${firstPlan.id}/`
      && resp.status() === 200,
  );
  await page.keyboard.press('Tab');
  await saveOk;
  await expect(savedRow).not.toHaveClass(/MuiDataGrid-row--editing/);
  await expect(alert).toHaveCount(0);

  // 6. Repeat with a new row (both Tab and Shift+Tab directions + Space activation).
  const { draft, cell: draftCell } = await openDraft(page);
  await typePlannedStart(page, draftCell, '19.12.2022');
  await expect(alert).toBeVisible();
  await expect(recordBtn).toBeVisible();
  const writesAfterNewRowReject = planWrites.length;

  await tabUntilFocusedField(page, 'notes', 'Tab');
  await page.keyboard.press('Tab');
  await expect(recordBtn).toBeFocused();
  await expect(draft).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(draftCell('sowing_date').locator('input[type="text"]')).toHaveValue('19.12.2022');
  expect(planWrites.length).toBe(writesAfterNewRowReject);

  await draftCell('sowing_date').locator('input[type="text"]').focus();
  await tabUntilFocusedField(page, 'crop', 'Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(recordBtn).toBeFocused();
  expect(planWrites.length).toBe(writesAfterNewRowReject);

  await page.keyboard.press('Space');
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Terminansicht / }).getByText('Plan mit Ist', { exact: true })).toBeVisible();
  await expect(draftCell('sowing_date')).toHaveText('19.12.2022');
  await expect(draftCell('sowing_date')).toBeFocused();
  expect(planWrites.length, 'activating button with Space must not save').toBe(writesAfterNewRowReject);
});

const phoneAlertLanguages = [
  { code: 'nl', add: 'Teelt toevoegen', date: 'Zaaidatum', button: 'Vastleggen als werkelijke datum' },
  { code: 'fr', add: 'Ajouter une série', date: 'Date de semis', button: 'Enregistrer comme date réelle' },
  { code: 'de', add: 'Anbauplan hinzufügen', date: 'Aussaattermin', button: 'Als Ist-Termin übernehmen' },
  { code: 'en', add: 'Add planting plan', date: 'Sowing date', button: 'Use as actual date' },
  { code: 'es', add: 'Añadir serie', date: 'Fecha de siembra', button: 'Registrar como fecha real' },
  { code: 'it', add: 'Aggiungi serie', date: 'Data di semina', button: 'Usa come data effettiva' },
  { code: 'pt', add: 'Adicionar série', date: 'Data de sementeira', button: 'Registar como data efetiva' },
] as const;

test('keeps "Use as actual date" wrapped inside the phone error alert at 375 px in all seven languages (#2844)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { season, bed, crop, create } = await seed(page, request, 'actual-only-phone-wrap');
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01', area_usage_sqm: 1,
  });

  for (const lang of phoneAlertLanguages) {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: lang.code });
    await page.evaluate((code) => localStorage.setItem('ui.language', code), lang.code);
    await openPlans(page, season.id);

    await page.getByRole('button', { name: new RegExp(`^${lang.add}`) }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const selects = dialog.getByRole('combobox');
    await selects.nth(0).click();
    await page.getByRole('option', { name: CROP, exact: true }).click();
    await selects.nth(1).click();
    await page.getByRole('option', { name: /\| Ist-Beet \(/ }).click();
    await selects.nth(2).click();
    await page.getByRole('option').first().click();
    await dialog.getByRole('textbox', { name: lang.date, exact: true }).fill('19.12.2022');
    await dialog.locator('button[type="submit"]').click();

    const alert = dialog.getByRole('alert');
    const button = recordButton(page);
    await expect(alert).toBeVisible();
    await expect(button).toHaveText(lang.button);

    const metrics = await button.evaluate((btn) => {
      const alertEl = btn.closest('[role="alert"]')!;
      const btnRect = btn.getBoundingClientRect();
      const alertRect = alertEl.getBoundingClientRect();
      return {
        btnLeft: btnRect.left,
        btnRight: btnRect.right,
        btnTop: btnRect.top,
        btnBottom: btnRect.bottom,
        alertLeft: alertRect.left,
        alertRight: alertRect.right,
        alertTop: alertRect.top,
        alertBottom: alertRect.bottom,
        btnScrollWidth: btn.scrollWidth,
        btnClientWidth: btn.clientWidth,
        viewportWidth: window.innerWidth,
      };
    });

    expect(metrics.btnLeft, `${lang.code}: button left inside alert`).toBeGreaterThanOrEqual(metrics.alertLeft - 0.5);
    expect(metrics.btnRight, `${lang.code}: button right inside alert`).toBeLessThanOrEqual(metrics.alertRight + 0.5);
    expect(metrics.btnRight, `${lang.code}: button right inside 375px viewport`).toBeLessThanOrEqual(metrics.viewportWidth + 0.5);
    expect(metrics.btnTop, `${lang.code}: button top inside alert`).toBeGreaterThanOrEqual(metrics.alertTop - 0.5);
    expect(metrics.btnBottom, `${lang.code}: button bottom inside alert`).toBeLessThanOrEqual(metrics.alertBottom + 0.5);
    expect(metrics.btnScrollWidth, `${lang.code}: button text not clipped`).toBeLessThanOrEqual(metrics.btnClientWidth + 1);

    if (lang.code === 'nl' || lang.code === 'fr' || lang.code === 'de') {
      await page.screenshot({ path: info.outputPath(`phone-375-${lang.code}.png`), animations: 'disabled' });
    }
  }
});

test('saves new individual plants with only an actual date on parcel, bed, location, with max, and across seasons (#3105)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { earlier, season, crop, create } = await seed(page, request, 'actual-only-individual');
  const location = await create('/locations/', { name: 'Beeren-Hof', width_m: 20, length_m: 20 });
  const field = await create('/fields/', { location: location.id, name: 'Beeren-Parzelle', width_m: 10, length_m: 10 });
  const bed = await create('/beds/', { field: field.id, name: 'Beeren-Beet', width_m: 1.5, length_m: 8 });
  const berry = await create<{ id: number }>('/crops/', {
    name: 'Brombeere Ist', life_cycle: 'perennial', planning_type: 'perennial',
    standing_time_years: 15, cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 200, row_spacing_cm: 200, estimated_canopy_diameter_m: 1,
    growth_duration_days: 60, harvest_duration_days: 10,
  });
  // Seed one plan so the date-view selector in the toolbar is visible.
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: '2026-05-01', area_usage_sqm: 1,
  });

  const openIndividualDraft = async (areaQuery: string, optionName: RegExp, dateText: string, countText: string) => {
    await page.getByRole('button', { name: 'Anbauplan hinzufügen', exact: true }).click();
    const draft = page.getByRole('grid').locator('[role="row"][data-id^="-"]');
    const cell = (f: string) => draft.locator(`[data-field="${f}"]`);
    await expect(draft).toBeVisible();
    await cell('crop').getByRole('combobox').fill('Brombeere Ist');
    await page.getByRole('option', { name: 'Brombeere Ist', exact: true }).click();
    await cell('cultivation_type').getByRole('combobox').click();
    await page.getByRole('option', { name: 'Pflanzung (eigene Anzucht)', exact: true }).click();
    await cell('bed').dblclick();
    await page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' }).fill(areaQuery);
    await page.getByRole('option', { name: optionName }).click();
    const start = cell('planting_date');
    await start.focus();
    await start.press('Enter');
    const dateInput = start.getByRole('textbox', { name: 'Ist-Pflanztermin', exact: true });
    await expect(dateInput).toBeFocused();
    await dateInput.fill(dateText);
    await dateInput.press('Enter');
    await expect(dateInput).toHaveCount(0);
    await cell('plants_count').dblclick();
    const countInput = cell('plants_count').getByRole('textbox');
    await countInput.fill(countText);
    return { draft, cell, countInput };
  };

  await openPlans(page, season.id);
  await selectMode(page, 'Plan mit Ist');

  // 1. Parcel with count 4 in "Plan mit Ist"
  const parcelDraft = await openIndividualDraft('Beeren-Parzelle', /Einzelpflanzen auf der Parzelle.*Beeren-Parzelle/i, '23.12.2026', '4');
  const parcelSave = planCreate(page);
  await parcelDraft.countInput.press('Enter');
  const parcelResp = await parcelSave;
  expect(parcelResp.status(), await parcelResp.text()).toBe(201);
  expect(parcelResp.request().postDataJSON()).toMatchObject({
    planting_date: null, actual_transplanting_date: '2026-12-23', individual_count: 4, placement_mode: 'individual_parcel',
  });
  const savedParcel = await parcelResp.json() as PlantingPlan & { id: number };
  await expect(parcelDraft.draft).toHaveCount(0);

  await page.reload();
  const parcelRow = (f: string) => page.locator(`[role="row"][data-id="${savedParcel.id}"] [data-field="${f}"]`);
  await expect(parcelRow('planting_date')).toHaveText('23.12.2026');
  await selectMode(page, 'Geplant');
  await expect(parcelRow('planting_date')).not.toContainText('23.12.2026');

  // 2. Bed with count 4 in "Tatsächlich"
  await selectMode(page, 'Tatsächlich');
  const bedDraft = await openIndividualDraft('Beeren-Beet', /Einzelpflanzen im Beet.*Beeren-Beet/i, '15.04.2026', '4');
  const bedSave = planCreate(page);
  await bedDraft.countInput.press('Enter');
  const bedResp = await bedSave;
  expect(bedResp.status(), await bedResp.text()).toBe(201);
  expect(bedResp.request().postDataJSON()).toMatchObject({
    planting_date: null, actual_transplanting_date: '2026-04-15', individual_count: 4, placement_mode: 'individual_bed',
  });
  await expect(bedDraft.draft).toHaveCount(0);

  // 3. Location with count 4 in "Tatsächlich"
  const siteDraft = await openIndividualDraft('Beeren-Hof', /Einzelpflanzen am Standort.*Beeren-Hof/i, '16.04.2026', '4');
  const siteSave = planCreate(page);
  await siteDraft.countInput.press('Enter');
  const siteResp = await siteSave;
  expect(siteResp.status(), await siteResp.text()).toBe(201);
  expect(siteResp.request().postDataJSON()).toMatchObject({
    planting_date: null, actual_transplanting_date: '2026-04-16', individual_count: 4, placement_mode: 'individual_site',
  });
  await expect(siteDraft.draft).toHaveCount(0);

  // 4. Actual date in another season opens the season choice dialog and saves there
  const crossDraft = await openIndividualDraft('Beeren-Parzelle', /Einzelpflanzen auf der Parzelle.*Beeren-Parzelle/i, '05.10.2025', '4');
  await crossDraft.countInput.press('Enter');
  const seasonDialog = page.getByRole('dialog', { name: 'Saison wählen' });
  await expect(seasonDialog).toBeVisible();
  const crossSave = planCreate(page);
  await seasonDialog.getByRole('button', { name: `In ${earlier.label} speichern` }).click();
  const crossResp = await crossSave;
  expect(crossResp.status(), await crossResp.text()).toBe(201);
  expect(await crossResp.json()).toMatchObject({
    season: earlier.id, planting_date: null, actual_transplanting_date: '2025-10-05', individual_count: 4,
  });
  await expect(crossDraft.draft).toHaveCount(0);

  // 5. Invalid count shows per-cell error, focuses the cell, and shows NO general message
  const incompleteDraft = await openIndividualDraft('Beeren-Parzelle', /Einzelpflanzen auf der Parzelle.*Beeren-Parzelle/i, '20.04.2026', '0');
  await incompleteDraft.countInput.press('Enter');
  await expect(incompleteDraft.cell('plants_count')).toHaveClass(/ofp-cell-save-error/);
  await expect(page.getByText('Wähle eine Kultur, eine Anbauart, einen Anbauort und einen Pflanztermin innerhalb der Saison.')).toHaveCount(0);
  await expect(incompleteDraft.cell('plants_count').getByRole('textbox')).toBeFocused();
  await expect(page.getByRole('tooltip')).toContainText('Gib eine positive ganze Zahl ein');

  // Fix count to "max" and verify generated positions save with planting_date: null
  await incompleteDraft.cell('plants_count').dblclick();
  const maxInput = incompleteDraft.cell('plants_count').getByRole('textbox');
  await maxInput.fill('max');
  await maxInput.press('Enter');
  const genDialog = page.getByRole('dialog');
  await expect(genDialog).toBeVisible();
  const maxSave = planCreate(page);
  await genDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  const maxResp = await maxSave;
  expect(maxResp.status(), await maxResp.text()).toBe(201);
  const maxSaved = await maxResp.json() as PlantingPlan & { id: number };
  expect(maxSaved.planting_date).toBeNull();
  expect(maxSaved.actual_transplanting_date).toBe('2026-04-20');
  expect(maxSaved.individual_positions?.length ?? 0).toBeGreaterThan(0);

  await expect(berry.id).toBeGreaterThan(0);
});

test('saves actual-only individual plants from mobile form at 375 px with inline field errors (#3105)', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { season, crop, create } = await seed(page, request, 'actual-only-individual-mobile');
  const location = await create('/locations/', { name: 'Mobil-Hof', width_m: 20, length_m: 20 });
  const field = await create('/fields/', { location: location.id, name: 'Mobil-Parzelle', width_m: 10, length_m: 10 });
  const bed = await create('/beds/', { field: field.id, name: 'Mobil-Beet', width_m: 1.5, length_m: 8 });
  await create('/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: '2026-05-01', area_usage_sqm: 1,
  });
  await create('/crops/', {
    name: 'Mobil-Brombeere', life_cycle: 'perennial', planning_type: 'perennial',
    standing_time_years: 15, cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'],
    growth_duration_days: 60, harvest_duration_days: 10,
  });

  await openPlans(page, season.id);
  await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  // Submitting empty form shows per-field errors instead of a general message.
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog.getByText('Kultur ist ein Pflichtfeld')).toBeVisible();
  await expect(dialog.getByText('Beet ist ein Pflichtfeld')).toBeVisible();
  await expect(dialog.getByText('Pflanztermin ist ein Pflichtfeld')).toBeVisible();

  const selects = dialog.getByRole('combobox');
  await selects.nth(0).click();
  await page.getByRole('option', { name: 'Mobil-Brombeere', exact: true }).click();
  await selects.nth(1).click();
  await page.getByRole('option', { name: /Einzelpflanzen auf der Parzelle.*Mobil-Parzelle/i }).click();
  await selects.nth(2).click();
  await page.getByRole('option', { name: 'Pflanzung (eigene Anzucht)', exact: true }).click();
  await dialog.getByRole('textbox', { name: 'Pflanztermin', exact: true }).fill('19.12.2022');
  await dialog.getByRole('textbox', { name: 'Anzahl oder max', exact: true }).fill('4');
  await dialog.locator('button[type="submit"]').click();

  await expect(recordButton(page)).toBeVisible();
  await recordButton(page).click();

  await dialog.locator('button[type="submit"]').click();
  const seasonDialog = page.getByRole('dialog', { name: 'Saison wählen' });
  await expect(seasonDialog).toBeVisible();
  const save = planCreate(page);
  await seasonDialog.getByRole('button', { name: `In ${season.label} behalten` }).click();
  const response = await save;
  expect(response.status(), await response.text()).toBe(201);
  expect(response.request().postDataJSON()).toMatchObject({
    planting_date: null,
    actual_transplanting_date: '2022-12-19',
    individual_count: 4,
    placement_mode: 'individual_parcel',
  });
});
