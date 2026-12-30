import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// US customary units as a project setting (#3231, docs/units.md): growing areas
// and planting plans show and accept ft, in and ft², while every stored value
// stays metric. The setting has no control yet, so the API switches it.

type Id = { id: number };
type SavedBed = Id & { length_m: number; width_m: number; area_sqm: string };
type SavedPlan = Id & { area_usage_sqm: number | string; plants_count: number; in_row_spacing_m: string | null; row_length_m: string | null };

const cell = (page: Page, rowId: number | string, field: string) => page.locator(`[role="row"][data-id="${rowId}"] [data-field="${field}"]`);
const editor = (page: Page, field: string) => page.locator(`.MuiDataGrid-row--editing [data-field="${field}"] input`);
const header = (page: Page, field: string) => page.locator(`[role="columnheader"][data-field="${field}"]`);
const written = (page: Page, path: string) => page.waitForResponse(response => (
  new URL(response.url()).pathname === `/api${path}` && ['PATCH', 'PUT', 'POST'].includes(response.request().method())
));

async function setUnits(page: Page, unitSystem: 'metric' | 'us_customary') {
  const projectId = Number(await page.evaluate(() => localStorage.getItem('activeProjectId')));
  await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { unit_system: unitSystem });
}

/** A season and a parcel of 400 x 50 ft with a bed of 100 x 2.5 ft, and a crop with 10 x 4 in spacing. */
async function seedFarm(page: Page) {
  const year = new Date().getFullYear();
  const season = await apiRequest<Id>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<Id>(page, 'POST', '/locations/', { name: 'Feet Farm' });
  await page.route(/\/api\/(fields|beds)\/$/, route => route.continue({
    headers: { ...route.request().headers(), 'x-season-id': String(season.id) },
  }), { times: 2 });
  const field = await apiRequest<Id>(page, 'POST', '/fields/', {
    name: 'North Field', location: location.id, length_m: 121.92, width_m: 15.24,
  });
  const bed = await apiRequest<SavedBed>(page, 'POST', '/beds/', {
    name: 'Bed A', field: field.id, length_m: 30.48, width_m: 0.762,
  });
  const crop = await apiRequest<Id>(page, 'POST', '/crops/', {
    name: 'Inch Lettuce', cultivation_type: 'direct_sowing', growth_duration_days: 60,
    row_spacing_m: 0.254, distance_within_row_m: 0.1016,
  });
  const plan = (areaSqm: number, month = '04') => apiRequest<SavedPlan>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-${month}-01`,
    cultivation_type: 'direct_sowing', area_usage_sqm: areaSqm,
  });
  return { season, field, bed, plan };
}

test('a bed of 100 x 2.5 ft keeps its numbers and has exactly 250 ft²', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-areas', { loginAsAdmin: true });
  const { field } = await seedFarm(page);
  await setUnits(page, 'us_customary');

  await page.goto('/app/fields-beds');
  await expect(header(page, 'length_m')).toContainText('Länge (ft)');
  await expect(header(page, 'area_sqm')).toContainText('Fläche (ft²)');
  const fieldRow = page.locator(`[role="row"][data-id="field-${field.id}"]`);
  await expect(fieldRow.locator('[data-field="area_sqm"]')).toHaveText('20.000');
  await fieldRow.hover();
  await fieldRow.getByRole('button', { name: 'Beet für diese Parzelle hinzufügen' }).click();
  await editor(page, 'name').fill('Bed B');
  await editor(page, 'length_m').fill('100');
  await editor(page, 'width_m').fill('2,5');
  const created = written(page, '/beds/');
  await editor(page, 'width_m').press('Enter');
  const bed = await (await created).json() as SavedBed;
  expect([bed.length_m, bed.width_m, Number(bed.area_sqm)]).toEqual([30.48, 0.762, 23.22576]);

  await page.reload();
  await expect(cell(page, bed.id, 'length_m')).toHaveText('100');
  await expect(cell(page, bed.id, 'width_m')).toHaveText('2,5');
  await expect(cell(page, bed.id, 'area_sqm')).toHaveText('250');
});

test('250 ft² with 10 x 4 in give the plant count of the metric project, and 2.5 in survive saving', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-plan-count', { loginAsAdmin: true });
  const { plan } = await seedFarm(page);
  const metric = await plan(23.22576);
  const typed = await plan(1, '08');
  const load = (id: number) => apiRequest<SavedPlan>(page, 'GET', `/planting-plans/${id}/`);
  expect((await load(metric.id)).plants_count).toBe(900);
  await setUnits(page, 'us_customary');

  await page.goto('/app/planting-plans');
  await expect(header(page, 'area_m2')).toContainText('Fläche (ft²)');
  await expect(cell(page, metric.id, 'area_m2')).toHaveText('250 ft²');
  await cell(page, typed.id, 'area_m2').dblclick();
  await editor(page, 'area_m2').fill('250');
  await expect(editor(page, 'plants_count')).toHaveValue('900');
  const saved = written(page, `/planting-plans/${typed.id}/`);
  await editor(page, 'area_m2').press('Enter');
  expect((await saved).status()).toBe(200);
  const afterArea = await load(typed.id);
  expect([Number(afterArea.area_usage_sqm), afterArea.plants_count]).toEqual([23.22576, 900]);

  await page.goto(`/app/planting-plans/${typed.id}`);
  await page.getByRole('checkbox', { name: 'Reihen festlegen' }).click();
  const form = page.getByRole('form', { name: 'Reihen festlegen' });
  await expect(form.getByRole('textbox', { name: 'Reihenlänge (ft)' })).toHaveValue('100');
  await form.getByRole('textbox', { name: 'Abstand in der Reihe (in)' }).fill('2,5');
  const rowsSaved = written(page, `/planting-plans/${typed.id}/`);
  await form.getByRole('button', { name: 'Speichern' }).click();
  expect((await rowsSaved).status()).toBe(200);
  expect(Number((await load(typed.id)).in_row_spacing_m)).toBe(0.0635);
  await page.reload();
  await expect(page.getByText('Abstand in der Reihe', { exact: true }).locator('..')).toHaveText('Abstand in der Reihe2,5 in');
  await expect(page.getByText('3 × 100 ft')).toBeVisible();
});

test('five plans of 50 ft² fill the bed, and one more square foot is too much', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-capacity', { loginAsAdmin: true });
  const { plan } = await seedFarm(page);
  for (let count = 0; count < 4; count += 1) await plan(4.645152);
  const last = await plan(0.9290304);
  await setUnits(page, 'us_customary');

  await page.goto('/app/planting-plans');
  await expect(cell(page, last.id, 'area_m2')).toHaveText('10 ft²');
  const enterArea = async (squareFeet: string) => {
    await cell(page, last.id, 'area_m2').dblclick();
    await editor(page, 'area_m2').fill(squareFeet);
    await editor(page, 'area_m2').press('Enter');
  };
  const saved = written(page, `/planting-plans/${last.id}/`);
  await enterArea('50');
  expect((await saved).status()).toBe(200);
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(cell(page, last.id, 'area_m2')).toHaveText('50 ft²');

  await enterArea('51');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('51 ft²');
  await expect(dialog).toContainText('50 ft²');
  await expect(dialog).not.toContainText('m²');
});

test('a crop keeps the inches, ounces and pounds typed into its form', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-crop', { loginAsAdmin: true });
  await setUnits(page, 'us_customary');
  await page.goto('/app/crops');
  await page.getByRole('button', { name: 'Kultur hinzufügen', exact: true }).click();
  const typed: Record<string, string> = {
    'Abstand in der Reihe (in)': '2,5', 'Reihenabstand (in)': '10',
    'Saattiefe von (in)': '0,125', 'Saattiefe bis (in)': '0,25',
    'Optimale Keimtemperatur von (°F)': '50',
    'Durchschnittsgewicht (oz je Stück)': '1,25',
  };
  const create = page.getByRole('dialog', { name: 'Kultur hinzufügen' });
  await create.getByLabel(/^Name/).fill('Inch Radish');
  await create.getByLabel(/^Name/).press('Escape');
  for (const [label, value] of Object.entries(typed)) await create.getByLabel(label, { exact: true }).fill(value);
  await expect(create).not.toContainText(/\bcm\b|°C|m²/);
  const created = written(page, '/crops/');
  await create.getByRole('button', { name: 'Erstellen', exact: true }).click();
  const { id } = await (await created).json() as Id;
  const load = () => apiRequest<Record<string, unknown>>(page, 'GET', `/crops/${id}/`);
  const stored = await load();
  expect([stored.distance_within_row_m, stored.row_spacing_m, stored.sowing_depth_m]).toEqual([0.0635, 0.254, 0.003175]);
  expect(stored.germination_temperature_optimal_min_c).toBe(10);

  await page.goto(`/app/crops?cropId=${id}`);
  await expect(page.getByText(/^2,5\sin$/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).first().click();
  const edit = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
  for (const [label, value] of Object.entries(typed)) await expect(edit.getByLabel(label, { exact: true })).toHaveValue(value);
  // Nothing was edited: closing asks nothing.
  await edit.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const unchanged = await load();
  for (const field of ['distance_within_row_m', 'row_spacing_m', 'sowing_depth_m', 'sowing_depth_max_m']) {
    expect(unchanged[field]).toBe(stored[field]);
  }
});

test('a metric library entry has no difference to its crop in a US customary project', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, `us-units-library-${Date.now()}`, { loginAsAdmin: true });
  const { results: [species] } = await apiRequest<{ results: (Id & { name: string })[] }>(page, 'GET', '/crop-species/');
  const crop = await apiRequest<Id>(page, 'POST', '/crops/', {
    name: species.name, variety: `Inch ${Date.now()}`, crop_species: species.id, cultivation_types: ['pre_cultivation'],
    growth_duration_days: 42, harvest_duration_days: 14, distance_within_row_m: 0.25, row_spacing_m: 0.3,
    sowing_depth_m: 0.01, harvest_method: 'per_sqm', expected_yield: 3.5,
  });
  await apiRequest(page, 'POST', `/crops/${crop.id}/publish-public/`, {
    accepted_public_library_terms: true, crop_species_id: species.id, original_language_code: 'de',
  });
  const load = () => apiRequest<Record<string, unknown>>(page, 'GET', `/crops/${crop.id}/`);
  await setUnits(page, 'us_customary');

  // Saving the form with the same shown number keeps the metric value and the state "up to date".
  await page.goto(`/app/crops?cropId=${crop.id}`);
  const status = page.getByTestId('crop-detail-library-status');
  await expect(status).toHaveText('Aktuell');
  const edit = async (changes: Record<string, string>) => {
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).first().click();
    const form = page.getByRole('dialog').filter({ has: page.getByLabel('Reihenabstand (in)', { exact: true }) });
    for (const [label, value] of Object.entries(changes)) await form.getByLabel(label, { exact: true }).fill(value);
    const saved = written(page, `/crops/${crop.id}/`);
    await form.getByRole('button', { name: 'Speichern', exact: true }).click();
    expect((await saved).status()).toBe(200);
    await expect(form).toBeHidden();
  };
  await edit({ 'Reihenabstand (in)': '12', 'Abstand in der Reihe (in)': '9,84' });
  await edit({ 'Reihenabstand (in)': '11,81' });
  expect([(await load()).row_spacing_m, (await load()).distance_within_row_m]).toEqual([0.3, 0.25]);
  await expect(status).toHaveText('Aktuell');

  // A value from elsewhere that only rounds differently is no difference next to a real one.
  await apiRequest(page, 'PATCH', `/crops/${crop.id}/`, { row_spacing_m: 0.29997, distance_within_row_m: 0.254 });
  await page.reload();
  await page.getByTestId('crop-detail-publish-action').click();
  const comparison = page.getByRole('dialog', { name: 'Mit Kulturbibliothek abgleichen' });
  const row = comparison.getByTestId('public-crop-sync-row-distance_within_row_m');
  await expect(row).toContainText('9,84');
  await expect(row).toContainText('10');
  await expect(comparison.locator('[data-testid^="public-crop-sync-row-"]')).toHaveCount(1);
});

test('seed demand is shown in ounces and pounds, packages as they were typed', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-seed-demand', { loginAsAdmin: true });
  const { bed, season } = await seedFarm(page);
  const supplier = await apiRequest<Id>(page, 'POST', '/suppliers/', { name: 'Ounce Seeds' });
  // 0.25 and 7 oz/100 ft² on 250 ft².
  for (const [name, rate, month] of [['Ounce Cress', 0.7628792, '05'], ['Pound Peas', 21.360618, '09']] as const) {
    const crop = await apiRequest<Id>(page, 'POST', '/crops/', {
      name, cultivation_types: ['direct_sowing'], growth_duration_days: 60,
      seed_rate_direct_value: rate, seed_rate_direct_unit: 'g_per_m2',
    });
    await apiRequest(page, 'POST', '/crop-supplier-data/', {
      crop: crop.id, supplier_id: supplier.id, packaging_sizes: [{ size_value: 35.437, size_unit: 'g' }],
    });
    await apiRequest(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop: crop.id, cultivation_type: 'direct_sowing', area_usage_sqm: 23.22576,
      planting_date: `${new Date().getFullYear()}-${month}-01`,
    });
  }
  await page.evaluate(id => localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id)), season.id);
  await setUnits(page, 'us_customary');

  await page.goto('/app/seed-demand');
  const cells = (name: string) => page.getByRole('row', { name: new RegExp(`^${name}`) }).getByRole('cell');
  await expect(cells('Ounce Cress').nth(1)).toHaveText(/^0,625\soz$/);
  await expect(cells('Ounce Cress').nth(3)).toContainText(/1,25\soz/);
  await expect(cells('Pound Peas').nth(1)).toHaveText(/^1,09\slb$/);
  await expect(page.getByRole('table')).not.toContainText(/\d\s?g\b/);
});

test('switching to US customary units and back changes no stored value', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-round-trip', { loginAsAdmin: true });
  const { field, bed, plan } = await seedFarm(page);
  // Metric sizes without an exact number in feet.
  const metricBed = await apiRequest<SavedBed>(page, 'POST', '/beds/', {
    name: 'Bed B', field: field.id, length_m: 10, width_m: 0.75,
  });
  const first = await plan(3.33);
  const values = async () => {
    const pick = (record: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map(key => [key, record[key]]));
    const get = (path: string) => apiRequest<Record<string, unknown>>(page, 'GET', path);
    const sides = ['length_m', 'width_m', 'area_sqm'];
    return {
      field: pick(await get(`/fields/${field.id}/`), sides),
      beds: [pick(await get(`/beds/${bed.id}/`), sides), pick(await get(`/beds/${metricBed.id}/`), sides)],
      plan: pick(await get(`/planting-plans/${first.id}/`), ['area_usage_sqm', 'plants_count']),
    };
  };
  const before = await values();

  await setUnits(page, 'us_customary');
  await page.goto('/app/fields-beds');
  await expect(cell(page, metricBed.id, 'length_m')).toHaveText('32,81');
  // Opening and saving a row without a change of its numbers keeps the metric values.
  await cell(page, metricBed.id, 'name').dblclick();
  await editor(page, 'length_m').fill('32,81');
  await editor(page, 'name').fill('Bed C');
  const bedSaved = page.waitForResponse(response => response.url().includes(`/beds/${metricBed.id}/`)
    && ['PATCH', 'PUT'].includes(response.request().method()));
  await editor(page, 'name').press('Enter');
  expect((await bedSaved).status()).toBe(200);

  await page.goto('/app/planting-plans');
  await expect(cell(page, first.id, 'area_m2')).toHaveText('35,84 ft²');
  await cell(page, first.id, 'area_m2').dblclick();
  await expect(editor(page, 'area_m2')).toHaveValue('35,84');
  await editor(page, 'area_m2').fill('35');
  await editor(page, 'area_m2').fill('35,84');
  await editor(page, 'area_m2').press('Enter');
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  expect(await values()).toEqual(before);

  await setUnits(page, 'metric');
  await page.reload();
  await expect(cell(page, first.id, 'area_m2')).toHaveText('3,33 m²');
  await page.goto('/app/fields-beds');
  await expect(cell(page, metricBed.id, 'length_m')).toHaveText('10');
  await expect(header(page, 'length_m')).toContainText('Länge (m)');
  expect(await values()).toEqual(before);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } });

  test('the plan form takes square feet and keeps an unchanged area', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'us-units-mobile', { loginAsAdmin: true });
    const { plan } = await seedFarm(page);
    const saved = await plan(3.33);
    await setUnits(page, 'us_customary');
    const load = () => apiRequest<SavedPlan>(page, 'GET', `/planting-plans/${saved.id}/`);
    const openForm = async () => {
      await page.getByRole('button', { name: /^Aktionen/ }).first().tap();
      await page.getByRole('menuitem', { name: 'Bearbeiten' }).tap();
      return page.getByRole('dialog');
    };

    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: 'Details anzeigen' }).tap();
    await expect(page.getByText('Fläche (ft²): 35,84 ft²')).toBeVisible();
    let form = await openForm();
    await expect(form.getByRole('textbox', { name: 'Fläche (ft²)' })).toHaveValue('35,84');
    let response = written(page, `/planting-plans/${saved.id}/`);
    await form.getByRole('button', { name: 'Speichern' }).tap();
    expect((await response).status()).toBe(200);
    expect(Number((await load()).area_usage_sqm)).toBe(3.33);

    form = await openForm();
    await form.getByRole('textbox', { name: 'Fläche (ft²)' }).fill('250');
    await expect(form.getByRole('textbox', { name: /^Pflanzen/ })).toHaveValue('900');
    response = written(page, `/planting-plans/${saved.id}/`);
    await form.getByRole('button', { name: 'Speichern' }).tap();
    expect((await response).status()).toBe(200);
    expect(Number((await load()).area_usage_sqm)).toBe(23.22576);
    await expect(page.getByText('Fläche (ft²): 250 ft²')).toBeVisible();
  });
});
