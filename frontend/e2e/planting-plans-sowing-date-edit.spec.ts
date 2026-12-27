import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { loginWithDeterministicProject } from './utils';

const backendPort = process.env.BACKEND_PORT ?? '8000';
const apiBase = `http://127.0.0.1:${backendPort}/api`;

interface SowingDateEditFixture {
  planId: number;
  bedId: number;
  cropId: number;
  seasonId: number;
  propagationDurationDays: number;
  api: <T>(path: string, data: Record<string, unknown>) => Promise<T>;
  getPlan: () => Promise<PlantingPlan>;
}

async function createSowingDateEditFixture(
  page: Page,
  request: APIRequestContext,
  scenario: string,
  plannedPropagationStart?: string,
): Promise<SowingDateEditFixture> {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });

  const activeProjectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
  const projectId = Number(activeProjectId);
  const csrfToken = await page.evaluate(() =>
    document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '');

  const api = async <T,>(path: string, data: Record<string, unknown>): Promise<T> => {
    const response = await page.request.post(`${apiBase}${path}`, {
      headers: {
        'X-CSRFToken': csrfToken,
        'Content-Type': 'application/json',
        'X-Project-Id': String(projectId),
      },
      data: { ...data, project: projectId },
    });
    expect(response.ok(), `${path} -> ${response.status()}: ${await response.text()}`).toBeTruthy();
    return response.json() as Promise<T>;
  };

  const propagationDurationDays = 20;
  const season = await api<{ id: number }>('/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await api<{ id: number }>('/locations/', { name: 'Aussaat-Edit-Hof' });
  const field = await api<{ id: number }>('/fields/', { name: 'Aussaat-Edit-Feld', location: location.id });
  const bed = await api<{ id: number }>('/beds/', { name: 'Aussaat-Edit-Beet', field: field.id, area_sqm: 10 });
  const crop = await api<{ id: number }>('/crops/', {
    name: 'Aussaat-Edit-Kultur',
    variety: 'Sorte A',
    propagation_duration_days: propagationDurationDays,
    cultivation_type: 'pre_cultivation',
    cultivation_types: ['pre_cultivation'],
    plants_per_m2: 4,
  });
  const plan = await api<{ id: number }>('/planting-plans/', {
    bed: bed.id,
    crop: crop.id,
    season: season.id,
    cultivation_type: 'pre_cultivation',
    planting_date: '2026-05-01',
    planned_propagation_start_date: plannedPropagationStart,
    area_usage_sqm: 1,
    notes: 'Synthetic propagation note',
  });

  const getPlan = async (): ReturnType<SowingDateEditFixture['getPlan']> => {
    const response = await page.request.get(`${apiBase}/planting-plans/${plan.id}/`, {
      headers: { 'X-Project-Id': String(projectId) },
    });
    expect(response.ok(), `GET plan -> ${response.status()}: ${await response.text()}`).toBeTruthy();
    return response.json();
  };

  return {
    planId: plan.id, bedId: bed.id, cropId: crop.id, seasonId: season.id,
    propagationDurationDays, api, getPlan,
  };
}

async function selectPlannedDates(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Terminansicht / }).click();
  await page.getByRole('menuitemradio', { name: 'Geplant', exact: true }).click();
}

test.describe('planting plans sowing date edit', () => {
  test('a no-op edit makes no request and a changed date refreshes only its bed', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createSowingDateEditFixture(page, request, 'planned-date-save-requests');
    await page.goto('/app/planting-plans');
    await selectPlannedDates(page);
    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const cell = row.locator('[data-field="planting_date"]');
    const input = cell.getByRole('textbox');
    await expect(cell).toHaveText('1.5.2026');

    const requests: Array<{ method: string; pathname: string; bed: string | null }> = [];
    page.on('request', request => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname.startsWith('/api/planting-plans/')) {
        requests.push({ method: request.method(), pathname, bed: searchParams.get('bed') });
      }
    });
    await cell.dblclick();
    await expect(input).toBeFocused();
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    expect(requests).toEqual([]);

    const retained = {
      bed: fixture.bedId, crop: fixture.cropId, season: fixture.seasonId,
      cultivation_type: 'pre_cultivation', notes: 'Synthetic propagation note',
    };
    expect(await fixture.getPlan()).toMatchObject({ ...retained, planting_date: '2026-05-01' });
    const write = page.waitForRequest(request =>
      new URL(request.url()).pathname === `/api/planting-plans/${fixture.planId}/` && request.method() === 'PUT',
    );
    await cell.dblclick();
    await expect(input).toBeFocused();
    await input.fill('10.05.2026');
    let releaseCapacity!: () => void;
    const capacityGate = new Promise<void>(resolve => { releaseCapacity = resolve; });
    await page.route(/\/api\/planting-plans\/remaining-area\//, async route => {
      await capacityGate;
      await route.continue();
    }, { times: 1 });
    const pendingCapacity = page.waitForRequest(request => new URL(request.url()).pathname.endsWith('/remaining-area/'));
    const refreshed = page.waitForResponse(response =>
      new URL(response.url()).searchParams.has('bed') && response.request().method() === 'GET',
    );
    try {
      await input.press('Enter');
      await pendingCapacity;
      await expect(row).toHaveAttribute('aria-busy', 'true');
    } finally {
      releaseCapacity();
    }
    const scopedResponse = await refreshed;
    expect(scopedResponse.ok()).toBe(true);
    const refreshedBed = String(fixture.bedId);
    await expect(cell).toHaveText('10.5.2026');
    await expect(row).not.toHaveAttribute('aria-busy', 'true');
    expect(requests).toEqual([
      { method: 'GET', pathname: '/api/planting-plans/remaining-area/', bed: null },
      { method: 'PUT', pathname: `/api/planting-plans/${fixture.planId}/`, bed: null },
      { method: 'GET', pathname: '/api/planting-plans/', bed: refreshedBed },
    ]);
    expect((await write).postDataJSON()).toMatchObject({ planting_date: '2026-05-10' });
    expect(await fixture.getPlan()).toMatchObject({ ...retained, planting_date: '2026-05-10' });
  });

  test('editing Aussaattermin on an existing row persists the shifted Pflanztermin on save', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createSowingDateEditFixture(page, request, 'planting-plans-sowing-date-edit');

    await page.goto('/app/planting-plans');
    await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();
    await selectPlannedDates(page);

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    await expect(row).toBeVisible();
    const sowingCell = row.locator('[data-field="sowing_date"]');
    // Anzucht with a 20-day propagation duration: planting_date 2026-05-01
    // implies a sowing date of 2026-04-11.
    await expect(sowingCell).toContainText('11.4.2026');

    await sowingCell.dblclick();
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);
    const sowingInput = row.locator('[data-field="sowing_date"] input[type="text"]');
    await expect(sowingInput).toBeFocused();
    await sowingInput.fill('20.04.2026');
    await sowingInput.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });

    // Pflanztermin must have moved with it — 20.04.2026 + 20 days.
    await expect(row.locator('[data-field="planting_date"]')).toContainText('10.5.2026');
    await expect(sowingCell).toContainText('20.4.2026');

    const persisted = await fixture.getPlan();
    expect(persisted.planting_date).toBe('2026-05-10');

    // Reloading from the server must show the same, persisted values —
    // not just an optimistic client-side state.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();
    const reloadedRow = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    await expect(reloadedRow.locator('[data-field="sowing_date"]')).toContainText('20.4.2026');
    await expect(reloadedRow.locator('[data-field="planting_date"]')).toContainText('10.5.2026');
  });

  test('editing Pflanztermin on an existing row keeps the recomputed Aussaattermin on save', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createSowingDateEditFixture(page, request, 'planting-plans-planting-date-edit');

    await page.goto('/app/planting-plans');
    await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();
    await selectPlannedDates(page);

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    await expect(row).toBeVisible();
    const plantingCell = row.locator('[data-field="planting_date"]');

    await plantingCell.dblclick();
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);
    const plantingInput = row.locator('[data-field="planting_date"] input[type="text"]');
    await expect(plantingInput).toBeFocused();
    await plantingInput.fill('15.06.2026');
    await plantingInput.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });

    // Aussaattermin must follow — 15.06.2026 minus 20 days.
    await expect(row.locator('[data-field="sowing_date"]')).toContainText('26.5.2026');

    const persisted = await fixture.getPlan();
    expect(persisted.planting_date).toBe('2026-06-15');
  });

  test('edits an independently planned propagation date without moving the transplant date', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createSowingDateEditFixture(page, request, 'independent-propagation-date', '2026-04-15');
    await page.goto('/app/planting-plans');
    await selectPlannedDates(page);

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const sowingCell = row.locator('[data-field="sowing_date"]');
    await expect(sowingCell).toContainText('15.4.2026');
    await sowingCell.dblclick();
    const sowingInput = sowingCell.getByRole('textbox');
    await expect(sowingInput).toBeFocused();
    await sowingInput.fill('17.04.2026');
    await sowingInput.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);

    expect(await fixture.getPlan()).toMatchObject({
      planned_propagation_start_date: '2026-04-17', planting_date: '2026-05-01',
    });
    await page.reload();
    await expect(sowingCell).toContainText('17.4.2026');
    await expect(row.locator('[data-field="planting_date"]')).toContainText('1.5.2026');
  });

  test('recomputes propagation timing when the grid changes the crop', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    const fixture = await createSowingDateEditFixture(page, request, 'replace-propagation-crop', '2026-04-15');
    const replacement = await fixture.api<{ id: number }>('/crops/', {
      name: 'Ersatzkultur',
      propagation_duration_days: 30,
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      plants_per_m2: 4,
    });
    await page.goto('/app/planting-plans');

    const row = page.locator(`[role="row"][data-id="${fixture.planId}"]`);
    const sowingCell = row.locator('[data-field="sowing_date"]');
    await expect(sowingCell).toContainText('15.4.2026');
    const cropCell = row.locator('[data-field="crop"]');
    await cropCell.dblclick();
    await cropCell.getByRole('combobox').fill('Ersatzkultur');
    await page.getByRole('option', { name: 'Ersatzkultur' }).click();
    await page.getByRole('heading', { name: 'Anbaupläne' }).click();

    await expect(sowingCell).toContainText('1.4.2026');
    expect(await fixture.getPlan()).toMatchObject({
      crop: replacement.id,
      planned_propagation_start_date: null,
      planting_date: '2026-05-01',
    });
  });

  test('keeps the planned propagation date when duplicating on mobile', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const fixture = await createSowingDateEditFixture(page, request, 'duplicate-mobile-propagation', '2026-04-15');
    await page.goto('/app/planting-plans');

    const card = page.locator(`[data-mobile-card-id="${fixture.planId}"]`);
    await card.getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
    await page.getByRole('menuitem', { name: 'Duplizieren' }).click();
    const dialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
    await expect(dialog.getByRole('textbox', { name: 'Aussaattermin' })).toHaveValue('15.04.2026');

    const created = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/planting-plans/' && response.request().method() === 'POST'
    );
    await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({
      planned_propagation_start_date: '2026-04-15',
      planting_date: '2026-05-01',
      actual_propagation_start_date: null,
    });
    await expect(dialog).toBeHidden();
  });
});

test.describe('planting plan growing method (#2912)', () => {
  interface OnionFixture extends SowingDateEditFixture {
    onionPlanId: number;
    methodIds: Record<'Saatzwiebel' | 'Steckzwiebel', number>;
    getOnionPlan: () => Promise<PlantingPlan>;
  }

  async function createOnionFixture(page: Page, request: APIRequestContext, scenario: string): Promise<OnionFixture> {
    const fixture = await createSowingDateEditFixture(page, request, scenario);
    const onion = await fixture.api<{ id: number; growing_methods: { id: number; name: 'Saatzwiebel' | 'Steckzwiebel' }[] }>('/crops/', {
      name: 'Verfahren-Zwiebel',
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation', 'direct_sowing'],
      propagation_duration_days: 20,
      growth_duration_days: 90,
      harvest_duration_days: 10,
      plants_per_m2: 40,
      growing_methods: [
        { name: 'Saatzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 120 },
        { name: 'Steckzwiebel', cultivation_type: 'pre_cultivation', propagation_duration_days: 40, growth_duration_days: 60 },
      ],
    });
    const methodIds = Object.fromEntries(onion.growing_methods.map(method => [method.name, method.id])) as OnionFixture['methodIds'];
    const plan = await fixture.api<{ id: number }>('/planting-plans/', {
      bed: fixture.bedId,
      crop: onion.id,
      season: fixture.seasonId,
      cultivation_type: 'pre_cultivation',
      planting_date: '2026-05-01',
      area_usage_sqm: 1,
    });
    const getOnionPlan = async (): Promise<PlantingPlan> => {
      const projectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
      const response = await page.request.get(`${apiBase}/planting-plans/${plan.id}/`, {
        headers: { 'X-Project-Id': String(projectId) },
      });
      expect(response.ok()).toBeTruthy();
      return response.json();
    };
    return { ...fixture, onionPlanId: plan.id, methodIds, getOnionPlan };
  }

  test('chooses a method in the table, which sets the cultivation type, sowing date and harvest', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createOnionFixture(page, request, 'growing-method-grid');
    await page.goto('/app/planting-plans');
    await selectPlannedDates(page);

    const row = page.locator(`[role="row"][data-id="${fixture.onionPlanId}"]`);
    const cultivationCell = row.locator('[data-field="cultivation_type"]');
    const sowingCell = row.locator('[data-field="sowing_date"]');
    await expect(page.getByRole('columnheader', { name: 'Anbauverfahren' })).toHaveCount(0);
    await expect(sowingCell).toContainText('11.4.2026');

    const choose = async (option: string): Promise<void> => {
      await cultivationCell.dblclick();
      await page.getByRole('option', { name: option, exact: true }).click();
      await page.getByRole('heading', { name: 'Anbaupläne' }).click();
    };
    const savedPlan = async () => {
      const plan = await fixture.getOnionPlan();
      return [plan.growing_method, plan.cultivation_type, plan.harvest_date];
    };

    await cultivationCell.dblclick();
    await expect(page.getByRole('option')).toHaveText([
      'Direktsaat · Saatzwiebel', 'Pflanzung · Steckzwiebel', 'Pfl. Zukauf · Steckzwiebel',
      'Direktsaat · ohne Verfahren', 'Pflanzung · ohne Verfahren', 'Pfl. Zukauf · ohne Verfahren',
    ]);
    await page.getByRole('option', { name: 'Pflanzung · Steckzwiebel' }).click();
    await page.getByRole('heading', { name: 'Anbaupläne' }).click();
    await expect(cultivationCell).toHaveText('Pflanzung · Steckzwiebel');
    // The method's 40 days of propagation instead of the crop's 20.
    await expect(sowingCell).toContainText('22.3.2026');
    await expect.poll(savedPlan).toEqual([fixture.methodIds.Steckzwiebel, 'pre_cultivation', '2026-06-30']);

    await choose('Pfl. Zukauf · Steckzwiebel');
    await expect.poll(savedPlan).toEqual([fixture.methodIds.Steckzwiebel, 'purchased_transplant', '2026-06-30']);

    await choose('Direktsaat · Saatzwiebel');
    await expect(cultivationCell).toHaveText('Direktsaat · Saatzwiebel');
    await expect.poll(savedPlan).toEqual([fixture.methodIds.Saatzwiebel, 'direct_sowing', '2026-08-29']);

    await choose('Pflanzung · ohne Verfahren');
    await expect(cultivationCell).toHaveText('Pflanzung');
    await expect.poll(savedPlan).toEqual([null, 'pre_cultivation', '2026-07-30']);
  });

  test('chooses a method by keyboard in the phone form', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const fixture = await createOnionFixture(page, request, 'growing-method-mobile');
    await page.goto('/app/planting-plans');

    const card = page.locator(`[data-mobile-card-id="${fixture.onionPlanId}"]`);
    await card.getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
    await page.getByRole('menuitem', { name: 'Duplizieren' }).click();
    const dialog = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
    const cultivation = dialog.getByRole('combobox', { name: 'Anbauart' });
    await expect(dialog.getByRole('combobox', { name: 'Anbauverfahren' })).toHaveCount(0);
    await expect(cultivation).toHaveText('Pflanzung · ohne Verfahren');

    await cultivation.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('option', { name: 'Pflanzung · ohne Verfahren' })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('option', { name: 'Direktsaat · Saatzwiebel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cultivation).toHaveText('Direktsaat · Saatzwiebel');
    await expect(cultivation).toBeFocused();

    const created = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/planting-plans/' && response.request().method() === 'POST'
    );
    await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
    const response = await created;
    expect(response.status()).toBe(201);
    expect(await response.json()).toMatchObject({
      growing_method: fixture.methodIds.Saatzwiebel,
      growing_method_name: 'Saatzwiebel',
      cultivation_type: 'direct_sowing',
      harvest_date: '2026-08-29',
    });
    await expect(dialog).toBeHidden();
  });

  test('sizes the cultivation-type column for growing methods at default width and auto-fit (#3119)', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createSowingDateEditFixture(page, request, 'growing-method-width');
    const onion = await fixture.api<{ id: number; growing_methods: { id: number; name: string }[] }>('/crops/', {
      name: 'Breite-Zwiebel',
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing'],
      growth_duration_days: 90,
      harvest_duration_days: 10,
      plants_per_m2: 40,
      growing_methods: [
        { name: 'Säzwiebel', cultivation_type: 'direct_sowing' },
        { name: 'Einlegezwiebel', cultivation_type: 'direct_sowing' },
      ],
    });
    const methodIds = Object.fromEntries(onion.growing_methods.map(method => [method.name, method.id]));
    await fixture.api<{ id: number }>('/planting-plans/', {
      bed: fixture.bedId, crop: onion.id, season: fixture.seasonId,
      cultivation_type: 'direct_sowing', growing_method: methodIds['Säzwiebel'],
      planting_date: '2026-05-01', area_usage_sqm: 1,
    });
    const picklingPlan = await fixture.api<{ id: number }>('/planting-plans/', {
      bed: fixture.bedId, crop: onion.id, season: fixture.seasonId,
      cultivation_type: 'direct_sowing', growing_method: methodIds['Einlegezwiebel'],
      planting_date: '2026-05-08', area_usage_sqm: 1,
    });

    await page.goto('/app/planting-plans');
    const grid = page.locator('.MuiDataGrid-root');
    await expect(grid).toHaveAttribute('aria-busy', 'false');

    const cell = page.locator(`[role="row"][data-id="${picklingPlan.id}"] [data-field="cultivation_type"]`);
    await expect(cell).toHaveText('Direktsaat · Einlegezwiebel');
    const isNotClipped = () => cell.evaluate(el => el.scrollWidth <= el.clientWidth);
    expect(await isNotClipped()).toBe(true);

    // Narrow the column first so auto-fit proves it widens back for the longest shown label.
    const header = page.locator('[role="columnheader"][data-field="cultivation_type"]');
    const separator = header.locator('.MuiDataGrid-columnSeparator--resizable');
    const box = await separator.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x - 80, box!.y + box!.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect.poll(isNotClipped).toBe(false);

    await header.hover();
    await header.locator('.MuiDataGrid-menuIconButton').click();
    await page.getByRole('menuitem', { name: 'Spaltenbreite automatisch anpassen' }).click();
    await expect.poll(isNotClipped).toBe(true);
  });
});
