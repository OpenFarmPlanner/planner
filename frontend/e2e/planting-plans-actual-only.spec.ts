import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

test.use({ serviceWorkers: 'block', timezoneId: 'America/Los_Angeles' });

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
  await page.evaluate(id => localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id)), seasonId);
  await page.goto(PLANS);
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

async function enterActualStart(page: Page, cell: (field: string) => ReturnType<Page['locator']>, date: string) {
  const start = cell('planting_date');
  await start.focus();
  await start.press('Enter');
  const input = start.getByRole('textbox', { name: 'Ist-Aussaattermin', exact: true });
  await expect(input).toBeFocused();
  await input.fill(date);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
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
  await expect(cell('sowing_date')).toHaveAttribute('aria-readonly', 'true');
  await enterActualStart(page, cell, '10.04.2026');
  await expect(cell('planting_date')).toHaveText('10.4.2026');

  // The planned date stays a separate draft: Planned mode shows none, the actual one returns.
  await selectMode(page, 'Geplant');
  await expect(cell('planting_date')).not.toContainText('10.4.2026');
  await selectMode(page, 'Tatsächlich');
  await expect(cell('planting_date')).toHaveText('10.4.2026');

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
  await expect(row('planting_date')).toHaveText('10.4.2026');
  await selectMode(page, 'Plan mit Ist');
  await expect(row('harvest_date')).toHaveText('9.6.2026');
  await selectMode(page, 'Geplant');
  await expect(row('planting_date')).not.toContainText('2026');
  // The empty Planned cell points to the recorded date instead of showing it as a planned one (#2659).
  const hint = row('planting_date').getByTestId('cell-hint');
  await expect(hint).toContainText('Ist-Termin erfasst');
  await row('planting_date').click();
  await expect(page.getByRole('tooltip')).toContainText('10.4.2026');
  await expect(page.getByRole('tooltip')).toContainText('Terminansichten „Tatsächlich“ und „Plan mit Ist“');
  // A plan with a planned date keeps showing it, without the hint.
  const plannedRow = page.locator(`[role="row"][data-id="${late.id}"] [data-field="planting_date"]`);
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
