import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import type { PlantingPlan } from '../src/api/types';
import { at, drag, layoutInspector, layoutToolbar, plansOf, screenRect, settledTarget } from './graphic-planting-helpers';
import { openPlanningDestination } from './planning-navigation';
import {
  apiRequest, canvasInteractionPoint, continueIndividualPlacement, individualPlantsPanel, loginWithDeterministicProject, placementTool, toggleGraphicEdit,
} from './utils';

// Graphic in a project with US customary units (#3231, docs/units.md): sizes in ft, spacings in in,
// steps of 3 in and 1 ft, while every stored value stays metric.

type Area = { id: number; length_m: number; width_m: number; area_sqm: string };

const FOOT = 0.3048;
const layoutWrite = /\/api\/(planting-plans|locations|fields|beds|projects)\//;
const target = (page: Page, key: string) => page.locator(`[data-graphical-object-target="${key}"]`);
const field = (scope: ReturnType<Page['locator']>, name: string) => scope.getByRole('textbox', { name, exact: true });
const isWholeStep = (metres: number, step: number) => Math.abs(metres / step - Math.round(metres / step)) < 1e-4;

async function setUpFarm(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], scenario: string,
  units: 'metric' | 'us_customary' = 'us_customary') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Feet Farm' });
  const parcel = await apiRequest<Area>(page, 'POST', '/fields/', {
    name: 'North Field', location: location.id, length_m: 120 * FOOT, width_m: 50 * FOOT,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Inch Lettuce', cultivation_types: ['direct_sowing'], growth_duration_days: 60,
    row_spacing_m: 0.254, distance_within_row_m: 0.1016,
  });
  await setUnits(page, units);
  return { location, parcel, crop };
}

async function setUnits(page: Page, unitSystem: 'metric' | 'us_customary') {
  const projectId = Number(await page.evaluate(() => localStorage.getItem('activeProjectId')));
  await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { unit_system: unitSystem });
}

async function openGraphic(page: Page) {
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Feet Farm', exact: true }).click();
}

const createBed = (page: Page, parcel: Area, length_m: number, width_m: number) => apiRequest<Area>(page, 'POST', '/beds/', {
  name: 'Bed A', field: parcel.id, length_m, width_m,
});

async function openPlacement(page: Page, bed: { id: number }) {
  await target(page, `bed:${bed.id}`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bed A' }).getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
  await continueIndividualPlacement(page, 'Inch Lettuce');
  const panel = individualPlantsPanel(page);
  await panel.getByLabel('Pflanztermin').fill('2026-05-15');
  return panel;
}

async function selectLayout(page: Page, planId: number) {
  const { rect } = await settledTarget(page, `crop-layout-region-${planId}`);
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(layoutInspector(page)).toBeVisible();
  return layoutInspector(page);
}

const canvasTexts = (page: Page) => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
  .find(stage => stage.container().isConnected)!.find<Konva.Text>('Text').map(text => text.text()));

const stored = (plan: PlantingPlan) => [plan.layout, Number(plan.area_usage_sqm), plan.plants_count, plan.updated_at];

test('a bed of 100 x 2.5 ft drawn up in Graphic is filled by a layout with exactly 250 ft²', async ({ page, request }) => {
  const { parcel, crop } = await setUpFarm(page, request, 'us-graphic-fill');
  await openGraphic(page);
  await toggleGraphicEdit(page);
  await target(page, `field:${parcel.id}`).press('Shift+F10');
  await page.getByRole('menu', { name: 'North Field' }).getByRole('menuitem', { name: 'Beet hinzufügen' }).click();
  const panel = page.getByRole('region', { name: 'Neues Beet' });
  await field(panel, 'Name').fill('Bed A');
  await field(panel, 'Länge (ft)').fill('100');
  await field(panel, 'Breite (ft)').fill('2,5');
  await expect(panel.getByRole('status')).toHaveText('Fläche: 250 ft²');
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/beds/'
    && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const bed = await (await created).json() as Area;
  expect([bed.length_m, bed.width_m, Number(bed.area_sqm)]).toEqual([30.48, 0.762, 23.22576]);
  await expect(panel).toBeHidden();
  await toggleGraphicEdit(page);

  const editor = await openPlacement(page, bed);
  await placementTool(editor, 'Bereich').click();
  await editor.getByRole('button', { name: 'Weitere Optionen' }).click();
  await expect(field(editor, 'Reihenabstand (in)')).toHaveValue('10');
  await expect(field(editor, 'Pflanzabstand (in)')).toHaveValue('4');
  await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  const toolbar = layoutToolbar(page);
  await expect(toolbar.getByTestId('crop-layout-rows')).toHaveText('3 Reihen à 100 ft · 900 Pflanzen');
  await expect(toolbar.getByText(/250 ft²/)).toBeVisible();
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await expect(toolbar.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();

  const [plan] = await plansOf(page, crop.id);
  expect([Number(plan.area_usage_sqm), plan.plants_count]).toEqual([23.22576, 900]);
  expect([plan.layout!.width_m, plan.layout!.length_m].map(Number)).toEqual([0.762, 30.48]);

  // Opening, selecting and confirming the shown values again writes nothing.
  await page.reload();
  const writes: string[] = [];
  page.on('request', item => { if (item.method() !== 'GET' && layoutWrite.test(item.url())) writes.push(item.url()); });
  const inspector = await selectLayout(page, plan.id);
  await expect(field(inspector, 'Länge (ft)')).toHaveValue('100');
  await expect(field(inspector, 'Breite (ft)')).toHaveValue('2,5');
  await field(inspector, 'Breite (ft)').press('Enter');
  await page.keyboard.press('Escape');
  expect(stored((await plansOf(page, crop.id))[0])).toEqual(stored(plan));
  expect(writes).toEqual([]);

  await page.goto('/app/planting-plans');
  await expect(page.locator(`[role="row"][data-id="${plan.id}"] [data-field="area_m2"]`)).toHaveText('250 ft²');
});

test('a layout is resized and moved in feet, and each step can be undone exactly', async ({ page, request }) => {
  const { parcel, crop } = await setUpFarm(page, request, 'us-graphic-edit');
  const bed = await createBed(page, parcel, 20 * FOOT, 10 * FOOT);
  await openGraphic(page);
  const editor = await openPlacement(page, bed);
  await expect.poll(() => canvasTexts(page)).toContain('Bed A (200 ft²)');
  await placementTool(editor, 'Bereich').click();
  await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  const load = async () => (await plansOf(page, crop.id))[0];
  const filled = await load();
  expect(Number(filled.area_usage_sqm)).toBe(18.580608);

  const inspector = await selectLayout(page, filled.id);
  await field(inspector, 'Länge (ft)').fill('7,35');
  await field(inspector, 'Länge (ft)').press('Enter');
  await expect.poll(async () => Number((await load()).layout!.length_m)).toBeCloseTo(7.35 * FOOT, 9);
  await field(inspector, 'Breite (ft)').fill('2,5');
  await field(inspector, 'Breite (ft)').press('Enter');
  await expect.poll(async () => Number((await load()).layout!.width_m)).toBe(0.762);
  await expect(field(inspector, 'Länge (ft)')).toHaveValue('7,35');
  // 7.35 × 2.5 ft are 18.375 ft².
  expect(Number((await load()).area_usage_sqm) / FOOT ** 2).toBeCloseTo(18.375, 6);
  await expect(page.getByTestId('graphical-scale-indicator')).toHaveText(/^\d+ (ft|in)$/);

  const before = await load();
  const { rect } = await settledTarget(page, `crop-layout-region-${filled.id}`);
  const moved = page.waitForResponse(item => item.request().method() === 'POST' && item.url().includes('layout'));
  await drag(page, at(rect, 0.5, 0.5), { x: rect.x + rect.width / 2 - 137, y: rect.y + rect.height / 2 + 83 });
  expect((await moved).status()).toBe(200);
  const after = (await load()).layout!;
  expect([Number(after.x_m), Number(after.y_m)]).not.toEqual([before.layout!.x_m, before.layout!.y_m].map(Number));
  for (const side of [after.x_m, after.y_m]) expect(isWholeStep(Number(side), 0.01 * FOOT)).toBe(true);
  expect([after.width_m, after.length_m]).toEqual([before.layout!.width_m, before.layout!.length_m]);

  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await load()).layout).toEqual(before.layout);
});

test('a drawn parcel snaps to 3 in and moves by 3 in and 1 ft', async ({ page, request }) => {
  const { location, parcel } = await setUpFarm(page, request, 'us-graphic-draw');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 200 * FOOT, width_m: 200 * FOOT });
  await openGraphic(page);
  await toggleGraphicEdit(page);
  await target(page, `location:${location.id}`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Feet Farm' }).getByRole('menuitem', { name: /^Parzelle hinzufügen/ }).click();
  const panel = page.getByRole('region', { name: 'Neue Parzelle' });
  const existing = await screenRect(page, `field-rect-${parcel.id}`);
  const start = { x: existing.x + 20, y: existing.y + existing.height + 25 };
  await drag(page, start, { x: start.x + 143, y: start.y + 61 });
  const number = async (name: string) => Number((await field(panel, name).inputValue()).replace(',', '.'));
  for (const name of ['Länge (ft)', 'Breite (ft)']) {
    const feet = await number(name);
    expect(feet).toBeGreaterThan(1);
    expect(isWholeStep(feet, 0.25)).toBe(true);
  }
  const [length, width] = [await number('Länge (ft)'), await number('Breite (ft)')];
  const metresMoved = async (key: string) => {
    const before = await screenRect(page, 'field-rect--1');
    await panel.getByRole('button', { name: 'Position verschieben' }).press(key);
    await expect.poll(async () => (await screenRect(page, 'field-rect--1')).x).not.toBe(before.x);
    return ((await screenRect(page, 'field-rect--1')).x - before.x) / before.width * length * FOOT;
  };
  expect(await metresMoved('ArrowRight')).toBeCloseTo(FOOT, 3);
  expect(await metresMoved('Shift+ArrowRight')).toBeCloseTo(0.25 * FOOT, 3);
  await field(panel, 'Name').fill('South Field');
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/fields/'
    && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const saved = await (await created).json() as Area;
  expect(saved.length_m / FOOT).toBeCloseTo(length, 6);
  expect(saved.width_m / FOOT).toBeCloseTo(width, 6);
  expect(Number(saved.area_sqm) / FOOT ** 2).toBeCloseTo(length * width, 6);
});

test('single plants move by 3 in and keep their place after reloading', async ({ page, request }) => {
  const { location, parcel, crop } = await setUpFarm(page, request, 'us-graphic-single');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { length_m: 200 * FOOT, width_m: 100 * FOOT });
  const bed = await createBed(page, parcel, 20 * FOOT, 10 * FOOT);
  await openGraphic(page);
  const editor = await openPlacement(page, bed);
  await screenRect(page, 'individual-free-placement-surface');
  const { rect } = await settledTarget(page, `bed-rect-${bed.id}`);
  const load = async () => (await plansOf(page, crop.id))[0];
  const point = at(rect, 0.4, 0.4);
  await page.mouse.move(point.x, point.y, { steps: 3 });
  await expect(editor.getByText(/^Anbaufläche · /)).toBeVisible();
  await page.mouse.click(point.x, point.y);
  await expect.poll(async () => (await load())?.individual_positions?.length).toBe(1);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  const [placed] = (await load()).individual_positions!;
  await page.reload();
  await settledTarget(page, `bed-rect-${bed.id}`);
  expect((await load()).individual_positions).toEqual([placed]);

  const marker = await canvasInteractionPoint(page, `individual-stem-${placed.id}`);
  await page.mouse.click(marker.x, marker.y);
  await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' }).click();
  await expect(editor).toHaveAccessibleName('Positionen bearbeiten');
  const stem = await canvasInteractionPoint(page, `individual-stem-${placed.id}`);
  await page.mouse.click(stem.x, stem.y);
  const translated = page.waitForResponse(response => response.url().endsWith('/graphic-translation/'));
  await page.keyboard.press('ArrowRight');
  expect((await translated).status()).toBe(200);
  const [moved] = (await load()).individual_positions!;
  expect(Math.abs(moved.x_m - placed.x_m) + Math.abs(moved.y_m - placed.y_m)).toBeCloseTo(0.25 * FOOT, 3);
});

test('metric layouts stay untouched in a US project until they are edited', async ({ page, request }) => {
  const { parcel, crop } = await setUpFarm(page, request, 'us-graphic-metric-layout', 'metric');
  const bed = await createBed(page, parcel, 6, 1.2);
  await openGraphic(page);
  const editor = await openPlacement(page, bed);
  await placementTool(editor, 'Bereich').click();
  await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  const load = async () => (await plansOf(page, crop.id))[0];
  const metric = await load();
  expect(metric.layout).toMatchObject({ width_m: '1.20', length_m: '6.00' });

  await setUnits(page, 'us_customary');
  await page.reload();
  const inspector = await selectLayout(page, metric.id);
  const width = field(inspector, 'Breite (ft)');
  await expect(width).toHaveValue('3,94');
  await width.fill('3');
  await width.fill('3,94');
  await width.press('Enter');
  await page.keyboard.press('Escape');
  expect(stored(await load())).toEqual(stored(metric));
});
