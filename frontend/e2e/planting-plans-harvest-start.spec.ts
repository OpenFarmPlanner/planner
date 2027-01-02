import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { loginWithDeterministicProject } from './utils';

const apiBase = `http://127.0.0.1:${process.env.BACKEND_PORT ?? '8000'}/api`;

interface HarvestFixture {
  createCrop: (values: Record<string, unknown>) => Promise<number>;
  bedId: number;
  cropId: number;
  methodId: number;
  createPlan: (values?: Record<string, unknown>) => Promise<number>;
  getPlan: (id: number) => Promise<PlantingPlan>;
  getMethodIds: (cropId: number) => Promise<number[]>;
}

/** A lettuce with 60 days of growth, 28 of propagation and 14 of harvest, and a slower growing method. */
async function createHarvestFixture(page: Page, request: APIRequestContext, scenario: string): Promise<HarvestFixture> {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
  const csrfToken = await page.evaluate(() =>
    document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '');
  const api = async <T,>(path: string, data: Record<string, unknown>): Promise<T> => {
    const response = await page.request.post(`${apiBase}${path}`, {
      headers: { 'X-CSRFToken': csrfToken, 'X-Project-Id': String(projectId) },
      data: { ...data, project: projectId },
    });
    expect(response.ok(), `${path} -> ${response.status()}: ${await response.text()}`).toBeTruthy();
    return response.json() as Promise<T>;
  };

  const season = await api<{ id: number }>('/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await api<{ id: number }>('/locations/', { name: 'Erntehof' });
  const field = await api<{ id: number }>('/fields/', { name: 'Erntefeld', location: location.id });
  const bed = await api<{ id: number }>('/beds/', { name: 'Erntebeet', field: field.id, area_sqm: 40 });
  const crop = await api<{ id: number; growing_methods: { id: number }[] }>('/crops/', {
    name: 'Erntesalat', cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation', 'direct_sowing'],
    propagation_duration_days: 28, growth_duration_days: 60, harvest_duration_days: 14, plants_per_m2: 10,
    growing_methods: [{ name: 'Langsam', cultivation_type: 'pre_cultivation', growth_duration_days: 90 }],
  });

  return {
    createCrop: async (values) => (await api<{ id: number }>('/crops/', values)).id,
    bedId: bed.id,
    cropId: crop.id,
    methodId: crop.growing_methods[0].id,
    createPlan: async (values = {}) => (await api<{ id: number }>('/planting-plans/', {
      bed: bed.id, crop: crop.id, season: season.id, cultivation_type: 'pre_cultivation',
      planting_date: '2026-04-10', area_usage_sqm: 1, ...values,
    })).id,
    getPlan: async (id) => {
      const response = await page.request.get(`${apiBase}/planting-plans/${id}/`, {
        headers: { 'X-Project-Id': String(projectId) },
      });
      expect(response.ok()).toBeTruthy();
      return response.json() as Promise<PlantingPlan>;
    },
    getMethodIds: async (cropId) => {
      const response = await page.request.get(`${apiBase}/crops/${cropId}/`, {
        headers: { 'X-Project-Id': String(projectId) },
      });
      expect(response.ok()).toBeTruthy();
      return (await response.json() as { growing_methods: { id: number }[] }).growing_methods.map((item) => item.id);
    },
  };
}

const rowOf = (page: Page, planId: number): Locator => page.locator(`[role="row"][data-id="${planId}"]`);
const cellOf = (row: Locator, field: string): Locator => row.locator(`[data-field="${field}"]`);
const inputOf = (row: Locator, field: string): Locator => cellOf(row, field).getByRole('textbox');

async function enterHarvestStart(row: Locator, value: string): Promise<void> {
  await cellOf(row, 'harvest_date').dblclick();
  await expect(inputOf(row, 'harvest_date')).toBeFocused();
  await inputOf(row, 'harvest_date').fill(value);
}

test.describe('planning from the harvest start (#3212)', () => {
  test('moves planting and sowing date with the entered harvest start, and Escape restores them all', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-table');
    const planId = await fixture.createPlan();
    await page.goto('/app/planting-plans');
    const row = rowOf(page, planId);
    const shownDates = () => Promise.all(
      ['sowing_date', 'planting_date', 'harvest_date', 'harvest_end_date'].map((field) => cellOf(row, field).innerText()),
    );
    const before = ['13.3.2026', '10.4.2026', '9.6.2026', '23.6.2026'];
    await expect.poll(shownDates).toEqual(before);

    await enterHarvestStart(row, '10.08.2026');
    await expect(inputOf(row, 'planting_date')).toHaveValue('11.06.2026');
    await expect(inputOf(row, 'sowing_date')).toHaveValue('14.05.2026');
    for (const field of ['planting_date', 'sowing_date']) {
      await expect(cellOf(row, field)).toHaveClass(/ofp-cell-linked-highlight/);
    }
    await expect(cellOf(row, 'harvest_end_date')).toHaveText('24.8.2026');
    await expect(inputOf(row, 'harvest_end_date')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect.poll(shownDates).toEqual(before);
    expect(await fixture.getPlan(planId)).toMatchObject({ planting_date: '2026-04-10' });

    const write = page.waitForRequest((sent) => sent.method() === 'PUT' && sent.url().includes(`/planting-plans/${planId}/`));
    await enterHarvestStart(row, '10.08.2026');
    await inputOf(row, 'harvest_date').press('Enter');
    const payload = (await write).postDataJSON() as Record<string, unknown>;
    expect(payload).toMatchObject({ planting_date: '2026-06-11' });
    expect(Object.keys(payload).filter((key) => key.includes('harvest'))).toEqual([]);
    await expect.poll(shownDates).toEqual(['14.5.2026', '11.6.2026', '10.8.2026', '24.8.2026']);
    expect(await fixture.getPlan(planId)).toMatchObject({
      planting_date: '2026-06-11', harvest_date: '2026-08-10', harvest_end_date: '2026-08-24', harvest_date_is_explicit: false,
    });
  });

  test('saves the entered harvest start for every cultivation type and a growing method', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-types');
    const cases = [
      { values: { cultivation_type: 'direct_sowing' }, planting: '2026-06-11' },
      { values: { cultivation_type: 'purchased_transplant' }, planting: '2026-06-11' },
      { values: { growing_method: fixture.methodId }, planting: '2026-05-12' },
    ];
    const plans = [];
    for (const { values, planting } of cases) plans.push({ id: await fixture.createPlan(values), planting });
    await page.goto('/app/planting-plans');
    for (const { id, planting } of plans) {
      const row = rowOf(page, id);
      await enterHarvestStart(row, '10.08.2026');
      await inputOf(row, 'harvest_date').press('Enter');
      await expect(inputOf(row, 'harvest_date')).toHaveCount(0);
      await expect.poll(async () => {
        const plan = await fixture.getPlan(id);
        return [plan.planting_date, plan.harvest_date];
      }).toEqual([planting, '2026-08-10']);
    }
  });

  test('plans a new row from its harvest start', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-new-row');
    await page.goto(`/app/planting-plans?bedId=${fixture.bedId}&cropId=${fixture.cropId}`);
    const row = page.locator('.MuiDataGrid-row--editing');
    await cellOf(row, 'cultivation_type').getByRole('combobox').click();
    await page.getByRole('option', { name: 'Pflanzung · ohne Verfahren', exact: true }).click();
    await inputOf(row, 'harvest_date').fill('10.08.2026');
    await expect(inputOf(row, 'planting_date')).toHaveValue('11.06.2026');
    await expect(inputOf(row, 'sowing_date')).toHaveValue('14.05.2026');
    const created = page.waitForResponse((response) => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/planting-plans/');
    await inputOf(row, 'harvest_date').press('Enter');
    expect(await (await created).json()).toMatchObject({
      planting_date: '2026-06-11', harvest_date: '2026-08-10', harvest_date_is_explicit: false,
    });
  });

  test('opens the harvest start with the chosen crop and keeps the keyboard focus', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-unlock');
    const untimed = await fixture.createCrop({
      name: 'Zeitlos', cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'], plants_per_m2: 10,
    });
    const planId = await fixture.createPlan({ crop: untimed });
    await page.goto('/app/planting-plans');
    const row = rowOf(page, planId);
    await expect(cellOf(row, 'harvest_date')).toHaveAttribute('aria-readonly', 'true');
    await cellOf(row, 'crop').dblclick();
    const crop = cellOf(row, 'crop').getByRole('combobox');
    const cultivation = cellOf(row, 'cultivation_type').getByRole('combobox');
    const chooseCrop = async (name: string) => {
      await expect(crop).toBeFocused();
      await crop.fill(name);
      await expect(page.getByRole('option', { name })).toBeVisible();
      await page.keyboard.press('Enter');
    };

    await chooseCrop('Erntesalat');
    await page.keyboard.press('Tab');
    await expect(inputOf(row, 'harvest_date')).toHaveValue('09.06.2026');
    await expect(cultivation).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    await chooseCrop('Zeitlos');
    await expect(inputOf(row, 'harvest_date')).toHaveCount(0);
    await expect(crop).toBeFocused();
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(cultivation).toBeFocused();
  });

  test('reports a planting date outside the season and saves nothing', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-season');
    const planId = await fixture.createPlan();
    await page.goto('/app/planting-plans');
    const row = rowOf(page, planId);
    await enterHarvestStart(row, '20.03.2027');
    await expect(inputOf(row, 'planting_date')).toHaveValue('19.01.2027');
    await inputOf(row, 'harvest_date').press('Enter');
    await expect(page.getByText('Pflanztermin muss innerhalb der Saison liegen (1.1.2026 – 31.12.2026).').first()).toBeVisible();
    await expect(inputOf(row, 'planting_date')).toHaveAttribute('aria-invalid', 'true');
    await expect(row).toHaveClass(/MuiDataGrid-row--editing/);
    expect(await fixture.getPlan(planId)).toMatchObject({ planting_date: '2026-04-10', harvest_date: '2026-06-09' });
  });

  test('locks a fixed harvest date and a recorded start with their reason', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-locks');
    const locks = [
      { id: await fixture.createPlan({ planned_harvest_start_date: '2026-06-20' }), reason: /Fest eingetragen\. Der Erntebeginn wandert nicht mit/ },
      { id: await fixture.createPlan({ actual_transplanting_date: '2026-04-11' }), reason: /weil Anzucht, Aussaat oder Pflanzung schon erfasst ist/ },
    ];
    await page.goto('/app/planting-plans');
    for (const { id, reason } of locks) {
      const cell = cellOf(rowOf(page, id), 'harvest_date');
      await expect(cell).toHaveAttribute('aria-readonly', 'true');
      await cell.hover();
      await expect(page.getByRole('tooltip').filter({ hasText: reason })).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page.getByRole('tooltip')).toHaveCount(0);
    }
  });

  test('calculates a fixed harvest date again from the locked cell, with one step of undo (#3371)', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-release');
    const planId = await fixture.createPlan({
      planned_harvest_start_date: '2026-06-20', planned_harvest_end_date: '2026-07-20',
    });
    await page.goto('/app/planting-plans');
    const row = rowOf(page, planId);
    const start = cellOf(row, 'harvest_date');
    const end = cellOf(row, 'harvest_end_date');
    const lock = (cell: Locator) => cell.getByRole('img', { name: 'Fest eingetragen' });
    await expect(lock(start)).toBeVisible();
    await expect(lock(end)).toBeVisible();
    await expect(start).toHaveText('20.6.2026');

    // Keyboard: Enter explains the lock, Tab reaches its button.
    await start.click();
    await page.keyboard.press('Enter');
    const bubble = page.getByTestId('locked-cell-reason-bubble');
    await expect(bubble).toContainText('Fest eingetragen. Der Erntebeginn wandert nicht mit, wenn du die Pflanzung verschiebst.');
    await page.keyboard.press('Tab');
    await expect(bubble.getByRole('button', { name: 'Wieder berechnen' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(start).toHaveText('9.6.2026');
    await expect(lock(start)).toHaveCount(0);
    await expect(start).not.toHaveAttribute('aria-readonly', 'true');
    await expect(start).toBeFocused();
    await expect(end).toHaveText('20.7.2026');
    expect(await fixture.getPlan(planId)).toMatchObject({ harvest_date: '2026-06-09', harvest_date_is_explicit: false });

    await page.getByTestId('harvest-release-snackbar').getByRole('button', { name: /^Rückgängig/ }).click();
    await expect(lock(start)).toBeVisible();
    await expect(start).toHaveText('20.6.2026');
    expect(await fixture.getPlan(planId)).toMatchObject({ harvest_date: '2026-06-20', harvest_date_is_explicit: true });

    // The end of harvest works the same; the released start is entered like any other.
    await end.dblclick();
    await expect(bubble).toContainText('Fest eingetragen. Das Ernteende wandert nicht mit');
    await bubble.getByRole('button', { name: 'Wieder berechnen' }).click();
    await expect(lock(end)).toHaveCount(0);
    await expect(end).toHaveText('4.7.2026');
    await start.dblclick();
    await bubble.getByRole('button', { name: 'Wieder berechnen' }).click();
    await expect(lock(start)).toHaveCount(0);
    await enterHarvestStart(row, '10.08.2026');
    await expect(inputOf(row, 'planting_date')).toHaveValue('11.06.2026');
    await page.keyboard.press('Escape');
  });

  test('plans from the harvest start in the phone form', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const fixture = await createHarvestFixture(page, request, 'harvest-start-form');
    const planId = await fixture.createPlan();
    const fixedId = await fixture.createPlan({ planned_harvest_start_date: '2026-06-20' });
    await page.goto('/app/planting-plans');
    const openForm = async (id: number): Promise<Locator> => {
      await page.locator(`[data-mobile-card-id="${id}"]`).getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
      await page.getByRole('menuitem', { name: 'Bearbeiten', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
      await expect(dialog).toBeVisible();
      return dialog;
    };

    const dialog = await openForm(planId);
    await expect(dialog.getByRole('textbox', { name: 'Erntebeginn' })).toHaveValue('09.06.2026');
    await dialog.getByRole('textbox', { name: 'Erntebeginn' }).fill('10.08.2026');
    await expect(dialog.getByRole('textbox', { name: 'Pflanztermin' })).toHaveValue('11.06.2026');
    await expect(dialog.getByRole('textbox', { name: 'Aussaattermin' })).toHaveValue('14.05.2026');
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect(dialog).toBeHidden();
    expect(await fixture.getPlan(planId)).toMatchObject({
      planting_date: '2026-06-11', harvest_date: '2026-08-10', harvest_date_is_explicit: false,
    });

    const fixedForm = await openForm(fixedId);
    const locked = fixedForm.getByRole('textbox', { name: 'Erntebeginn' });
    await expect(locked).toBeDisabled();
    await expect(locked).toHaveValue('20.06.2026');
    await expect(locked).toHaveAccessibleDescription(/Fest eingetragen\. Der Erntebeginn wandert nicht mit/);
    // The date is calculated again, and can be taken back before saving (#3371).
    await fixedForm.getByRole('button', { name: 'Wieder berechnen' }).click();
    await expect(locked).toBeEnabled();
    await expect(locked).toHaveValue('09.06.2026');
    await fixedForm.getByRole('button', { name: 'Rückgängig', exact: true }).click();
    await expect(locked).toBeDisabled();
    await expect(locked).toHaveValue('20.06.2026');
    await fixedForm.getByRole('button', { name: 'Wieder berechnen' }).click();
    await fixedForm.getByRole('button', { name: 'Speichern' }).click();
    await expect(fixedForm).toBeHidden();
    expect(await fixture.getPlan(fixedId)).toMatchObject({ harvest_date: '2026-06-09', harvest_date_is_explicit: false });
  });
});

/** The onion of the issue: sown directly, or planted out with other durations and spacing. */
async function createOnionPlan(fixture: HarvestFixture) {
  const cropId = await fixture.createCrop({
    name: 'Methodenzwiebel', cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing', 'pre_cultivation'],
    growing_methods: [
      {
        name: 'Saatzwiebel', cultivation_type: 'direct_sowing', growth_duration_days: 150, harvest_duration_days: 21,
        row_spacing_cm: 10, distance_within_row_cm: 25,
      },
      {
        name: 'Jungpflanzen', cultivation_type: 'pre_cultivation', growth_duration_days: 100,
        propagation_duration_days: 50, harvest_duration_days: 21, row_spacing_cm: 20, distance_within_row_cm: 25,
      },
    ],
  });
  const [seedOnion] = await fixture.getMethodIds(cropId);
  const planId = await fixture.createPlan({
    crop: cropId, cultivation_type: 'direct_sowing', growing_method: seedOnion,
    planting_date: '2026-04-01', area_usage_sqm: 5,
  });
  return { cropId, planId };
}

test.describe('another growing method updates the open plan (#3227)', () => {
  test('shows dates and plant count before saving, restores them with Escape and saves what it showed', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'method-change-table');
    const { planId } = await createOnionPlan(fixture);
    await page.goto('/app/planting-plans');
    const row = rowOf(page, planId);
    const chooseTransplant = async (): Promise<void> => {
      await cellOf(row, 'cultivation_type').dblclick();
      await page.getByRole('option', { name: 'Pflanzung · Jungpflanzen', exact: true }).click();
      await expect(inputOf(row, 'sowing_date')).toHaveValue('10.02.2026');
      await expect(inputOf(row, 'harvest_date')).toHaveValue('10.07.2026');
      await expect(cellOf(row, 'harvest_end_date')).toContainText('31.7.2026');
      await expect(cellOf(row, 'plants_count').locator('input')).toHaveValue('100');
      for (const field of ['sowing_date', 'harvest_date', 'harvest_end_date', 'plants_count']) {
        await expect(cellOf(row, field)).toHaveClass(/ofp-cell-linked-highlight/);
      }
    };

    await expect(cellOf(row, 'plants_count')).toContainText('200');
    await chooseTransplant();
    await page.keyboard.press('Escape');
    await expect(row).not.toHaveClass(/MuiDataGrid-row--editing/);
    await expect(cellOf(row, 'sowing_date')).toContainText('1.4.2026');
    await expect(cellOf(row, 'harvest_date')).toContainText('29.8.2026');
    await expect(cellOf(row, 'plants_count')).toContainText('200');

    await chooseTransplant();
    const saved = page.waitForResponse((response) => response.request().method() === 'PUT'
      && new URL(response.url()).pathname === `/api/planting-plans/${planId}/`);
    await cellOf(row, 'plants_count').locator('input').press('Enter');
    expect(await (await saved).json()).toMatchObject({
      planting_date: '2026-04-01', harvest_date: '2026-07-10', harvest_end_date: '2026-07-31', plants_count: 100,
    });
    await expect(cellOf(row, 'sowing_date')).toContainText('10.2.2026');
    await expect(cellOf(row, 'harvest_end_date')).toContainText('31.7.2026');
    await expect(cellOf(row, 'plants_count')).toContainText('100');
  });

  test('shows the chosen crop’s planning type and, with a planting date, the harvest of a new row', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'method-change-new-row');
    const { cropId } = await createOnionPlan(fixture);
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: 'Spalten' }).click();
    await page.getByRole('checkbox', { name: 'Planungsart' }).check();
    await page.keyboard.press('Escape');
    await page.goto(`/app/planting-plans?bedId=${fixture.bedId}&cropId=${cropId}`);
    const row = page.locator('.MuiDataGrid-row--editing');
    await expect(cellOf(row, 'planning_type')).toContainText('Satzkultur');
    await cellOf(row, 'cultivation_type').getByRole('combobox').click();
    await page.getByRole('option', { name: 'Pflanzung · Jungpflanzen', exact: true }).click();
    await inputOf(row, 'planting_date').fill('01.04.2026');
    await expect(inputOf(row, 'harvest_date')).toHaveValue('10.07.2026');
    await expect(cellOf(row, 'harvest_end_date')).toContainText('31.7.2026');
  });

  test('shows the same values in the phone form', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const fixture = await createHarvestFixture(page, request, 'method-change-form');
    const { planId } = await createOnionPlan(fixture);
    await page.goto('/app/planting-plans');
    await page.locator(`[data-mobile-card-id="${planId}"]`).getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
    await page.getByRole('menuitem', { name: 'Bearbeiten', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
    await expect(dialog.getByRole('textbox', { name: 'Pflanzen (≈)' })).toHaveValue('200');
    await dialog.getByRole('combobox').filter({ hasText: 'Saatzwiebel' }).click();
    await page.getByRole('option', { name: 'Pflanzung · Jungpflanzen', exact: true }).click();
    await expect(dialog.getByRole('textbox', { name: 'Aussaattermin' })).toHaveValue('10.02.2026');
    await expect(dialog.getByRole('textbox', { name: 'Erntebeginn' })).toHaveValue('10.07.2026');
    await expect(dialog.getByRole('textbox', { name: 'Pflanzen (≈)' })).toHaveValue('100');
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect(dialog).toBeHidden();
    expect(await fixture.getPlan(planId)).toMatchObject({ harvest_date: '2026-07-10', plants_count: 100 });
  });
});

test('emptied durations are saved as not set: the variety inherits and an empty crop plans no harvest (#3508)', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await createHarvestFixture(page, request, `empty-durations-${testInfo.workerIndex}`);
  const varietyId = await fixture.createCrop({
    name: 'Erntesalat', variety: 'Spaet', propagation_duration_days: 40,
    growth_duration_days: 90, harvest_duration_days: 30,
  });
  const planId = await fixture.createPlan({ crop: varietyId });
  const dates = async () => {
    const plan = await fixture.getPlan(planId);
    return [plan.harvest_date, plan.harvest_end_date];
  };
  expect(await dates()).toEqual(['2026-07-09', '2026-08-08']);

  const openEditor = async (cropId: number, title: string) => {
    await page.goto(`/app/crops?cropId=${cropId}&action=edit`);
    const dialog = page.getByRole('dialog', { name: title });
    await expect(dialog).toBeVisible();
    return {
      dialog,
      growth: dialog.getByLabel('Pflanzung: Wachstumsdauer (Tage)', { exact: true }),
      harvest: dialog.getByLabel('Erntedauer (Tage)', { exact: true }),
      propagation: dialog.getByLabel('Anzuchtdauer (Tage)', { exact: true }),
    };
  };
  const save = async (dialog: Locator, cropId: number): Promise<unknown> => {
    const response = page.waitForResponse((candidate) => candidate.url().includes(`/api/crops/${cropId}/`)
      && candidate.request().method() === 'PUT');
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    const saved = await response;
    expect(saved.status()).toBe(200);
    await expect(dialog).toBeHidden();
    return saved.request().postDataJSON();
  };

  const variety = await openEditor(varietyId, 'Sorte bearbeiten');
  for (const field of [variety.propagation, variety.growth, variety.harvest]) {
    await field.fill('');
    await expect(field).toHaveValue('');
  }
  expect(await save(variety.dialog, varietyId)).toMatchObject({
    propagation_duration_days: null, growth_duration_pre_cultivation_days: null, harvest_duration_days: null,
  });
  expect(await dates()).toEqual(['2026-06-09', '2026-06-23']);

  const inherited = await openEditor(varietyId, 'Sorte bearbeiten');
  await expect(inherited.propagation).toHaveValue('28');
  await expect(inherited.growth).toHaveValue('60');
  await expect(inherited.harvest).toHaveValue('14');
  await inherited.harvest.fill('0');
  expect(await save(inherited.dialog, varietyId)).toMatchObject({ harvest_duration_days: 0 });
  await expect((await openEditor(varietyId, 'Sorte bearbeiten')).harvest).toHaveValue('0');

  const crop = await openEditor(fixture.cropId, 'Kultur bearbeiten');
  await crop.growth.fill('');
  await crop.harvest.fill('');
  expect(await save(crop.dialog, fixture.cropId)).toMatchObject({
    growth_duration_pre_cultivation_days: null, harvest_duration_days: null,
  });
  expect(await dates()).toEqual([null, null]);
  const emptied = await openEditor(fixture.cropId, 'Kultur bearbeiten');
  await expect(emptied.growth).toHaveValue('');
  await expect(emptied.harvest).toHaveValue('');

  await page.goto('/app/planting-plans');
  await expect(cellOf(rowOf(page, planId), 'planting_date')).toContainText(/10\.0?4\.2026/);
});

test.describe('a growth duration meant for the other cultivation type (#3500)', () => {
  const note = 'Der Erntebeginn ist mit der Wachstumsdauer für Pflanzung berechnet. In der Kultur fehlt die Wachstumsdauer für Direktsaat.';
  /** The crop's only growth duration is for transplanting, its default; a method supplies one for direct sowing. */
  const createSalad = (fixture: HarvestFixture) => fixture.createCrop({
    name: 'Pflanzsalat', cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation', 'direct_sowing'],
    propagation_duration_days: 28, growth_duration_days: 60, harvest_duration_days: 14, plants_per_m2: 10,
    growing_methods: [{ name: 'Gesät', cultivation_type: 'direct_sowing', growth_duration_days: 80 }],
  });

  test('is named at the harvest start and in the details until a growing method supplies the missing one', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'growth-duration-note-table');
    const planId = await fixture.createPlan({ crop: await createSalad(fixture), cultivation_type: 'direct_sowing' });
    await page.goto('/app/planting-plans');
    const row = rowOf(page, planId);
    const harvestStart = cellOf(row, 'harvest_date');
    await expect(harvestStart).toHaveText('9.6.2026');
    await harvestStart.hover();
    await expect(page.getByRole('tooltip').filter({ hasText: note })).toBeVisible();
    await page.mouse.move(0, 0);

    await page.goto(`/app/planting-plans/${planId}`);
    await expect(page.getByText(note, { exact: true })).toBeVisible();

    await page.goto('/app/planting-plans');
    const chooseCultivation = async (option: string): Promise<void> => {
      await cellOf(row, 'cultivation_type').getByRole('combobox').click();
      await page.getByRole('option', { name: option, exact: true }).click();
    };
    await cellOf(row, 'harvest_date').dblclick();
    await expect(inputOf(row, 'harvest_date')).toHaveAccessibleDescription(note);
    await chooseCultivation('Pflanzung · ohne Verfahren');
    await expect(inputOf(row, 'harvest_date')).toHaveValue('09.06.2026');
    await expect(inputOf(row, 'harvest_date')).toHaveAccessibleDescription('');
    await chooseCultivation('Direktsaat · ohne Verfahren');
    await expect(inputOf(row, 'harvest_date')).toHaveAccessibleDescription(note);
    await chooseCultivation('Direktsaat · Gesät');
    await expect(inputOf(row, 'harvest_date')).toHaveValue('29.06.2026');
    await expect(inputOf(row, 'harvest_date')).toHaveAccessibleDescription('');
    await inputOf(row, 'harvest_date').press('Enter');
    await expect(inputOf(row, 'harvest_date')).toHaveCount(0);
    await expect(harvestStart).toHaveText('29.6.2026');
    await expect(harvestStart.getByTestId('cell-hint')).toHaveCount(0);

    await page.goto(`/app/planting-plans/${planId}`);
    await expect(page.getByText('29.6.2026', { exact: true })).toBeVisible();
    await expect(page.getByText(note, { exact: true })).toHaveCount(0);
  });

  test('disappears once the crop has the missing one, and the harvest dates follow except fixed ones', async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const fixture = await createHarvestFixture(page, request, 'growth-duration-per-type');
    const crop = await createSalad(fixture);
    const sown = await fixture.createPlan({ crop, cultivation_type: 'direct_sowing' });
    const fixed = await fixture.createPlan({
      crop, cultivation_type: 'direct_sowing', planned_harvest_start_date: '2026-06-20',
    });
    const planted = await fixture.createPlan({ crop });
    const harvestStart = (id: number) => cellOf(rowOf(page, id), 'harvest_date');
    await page.goto('/app/planting-plans');
    await expect(harvestStart(sown).getByTestId('cell-hint')).toHaveText('9.6.2026');

    await page.goto(`/app/crops?cropId=${crop}&action=edit`);
    const dialog = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
    await expect(dialog.getByLabel('Pflanzung: Wachstumsdauer (Tage)', { exact: true })).toHaveValue('60');
    const sowing = dialog.getByLabel('Direktsaat: Wachstumsdauer (Tage)', { exact: true });
    await expect(sowing).toHaveValue('');
    await sowing.fill('75');
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    const sections = page.getByTestId('crop-detail-sections');
    await expect(sections.getByText('Direktsaat: Wachstumsdauer (Tage)', { exact: true })).toBeVisible();

    await page.goto('/app/planting-plans');
    await expect(harvestStart(sown)).toHaveText('24.6.2026');
    await expect(harvestStart(sown).getByTestId('cell-hint')).toHaveCount(0);
    await expect(harvestStart(fixed)).toContainText('20.6.2026');
    await expect(harvestStart(planted)).toHaveText('9.6.2026');
  });

  test('is named on the card and follows the phone form', async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const fixture = await createHarvestFixture(page, request, 'growth-duration-note-phone');
    const planId = await fixture.createPlan({ crop: await createSalad(fixture), cultivation_type: 'direct_sowing' });
    await page.goto('/app/planting-plans');
    const card = page.locator(`[data-mobile-card-id="${planId}"]`);
    await card.getByRole('button', { name: 'Details anzeigen' }).click();
    await expect(card.getByText(note)).toBeVisible();

    await card.getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
    await page.getByRole('menuitem', { name: 'Bearbeiten', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
    await expect(dialog.getByText(note)).toBeVisible();
    const chooseCultivation = async (option: string): Promise<void> => {
      await dialog.getByRole('combobox', { name: 'Anbauart' }).click();
      await page.getByRole('option', { name: option, exact: true }).click();
    };
    await chooseCultivation('Pflanzung · ohne Verfahren');
    await expect(dialog.getByText(note)).toHaveCount(0);
    await chooseCultivation('Direktsaat · ohne Verfahren');
    await expect(dialog.getByText(note)).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Erntebeginn' })).toHaveValue('09.06.2026');
    await chooseCultivation('Direktsaat · Gesät');
    await expect(dialog.getByText(note)).toHaveCount(0);
  });
});
