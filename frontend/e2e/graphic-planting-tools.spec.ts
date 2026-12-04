import type Konva from 'konva';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import {
  activateCanvasTool, apiRequest, individualPlantsPanel, loginWithDeterministicProject, openAddIndividualPlants,
  placementTool,
} from './utils';

// The direct Single, Row and Area tools of the Graphic planting editor (#2117).
test.use({ serviceWorkers: 'block' });

type ScreenRect = { x: number; y: number; width: number; height: number };

async function screenRect(page: Page, testId: string): Promise<ScreenRect> {
  await expect.poll(() => page.evaluate(id => Boolean((window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
    .find(item => item.container()?.isConnected)?.findOne((node: Konva.Node) => node.getAttr('data-testid') === id)), testId))
    .toBe(true);
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container()?.isConnected)!;
    const rect = stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === id)!.getClientRect({ skipStroke: true });
    const box = stage.container().getBoundingClientRect();
    return { x: box.x + rect.x, y: box.y + rect.y, width: rect.width, height: rect.height };
  }, testId);
}

const at = (rect: ScreenRect, x: number, y: number) => ({ x: rect.x + rect.width * x, y: rect.y + rect.height * y });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

async function setUp(page: Page, request: APIRequestContext, scenario: string) {
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { width_m: 24, length_m: 30 });
  const meadow = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Obstwiese', width_m: 12, length_m: 10,
  });
  const garden = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Gemüsegarten', width_m: 6, length_m: 8,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: garden.id, name: 'Salatbeet', width_m: 1.2, length_m: 6,
  });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const lettuce = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Kopfsalat', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 50, row_spacing_cm: 50,
  });
  const currant = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Johannisbeere', life_cycle: 'perennial', standing_time_years: 12, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 150, row_spacing_cm: 200, estimated_canopy_diameter_m: 1.2,
  });
  await page.goto('/app/fields-beds');
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await expect(page.locator(`[data-graphical-object-target="field:${meadow.id}"]`)).toBeAttached();
  return { location, meadow, garden, bed, lettuce, currant };
}

const plansOf = async (page: Page, crop: number) => (await apiRequest<{ results: PlantingPlan[] }>(
  page, 'GET', '/planting-plans/?page_size=200')).results.filter(plan => plan.crop === crop);
const plantCount = (page: Page) => individualPlantsPanel(page).getByText(/^\d+ Einzelpflanzen?$/);

const camera = (page: Page) => page.evaluate(() => {
  const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container()?.isConnected)!;
  return { scale: stage.scaleX(), x: stage.x(), y: stage.y() };
});

/** Waits until the target and the canvas stop moving, with the whole target on the canvas (#2145). */
async function fittedTarget(page: Page, testId: string) {
  let previous = '';
  let result: { rect: ScreenRect; canvas: ScreenRect } | null = null;
  await expect.poll(async () => {
    const rect = await screenRect(page, testId);
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    const settled = JSON.stringify([rect, canvas]) === previous;
    previous = JSON.stringify([rect, canvas]);
    result = { rect, canvas };
    return settled && rect.x >= canvas.x - 1 && rect.y >= canvas.y - 1
      && rect.x + rect.width <= canvas.x + canvas.width + 1 && rect.y + rect.height <= canvas.y + canvas.height + 1;
  }).toBe(true);
  // The sheet lies below the canvas, so all of the canvas stays visible.
  const sheet = (await individualPlantsPanel(page).boundingBox())!;
  expect(result!.canvas.y + result!.canvas.height).toBeLessThanOrEqual(sheet.y + 1);
  return result!;
}

async function scaleBarMeters(page: Page) {
  const text = await page.getByTestId('graphical-scale-indicator').innerText();
  const [, value, unit] = /([\d,]+)\s*(cm|m)/.exec(text)!;
  return Number(value.replace(',', '.')) / (unit === 'cm' ? 100 : 1);
}

test('places rows and areas in the selected parcel without a modal and saves them once', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'planting-tools-parcel');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.getByTestId('planting-target')).toHaveText('Ziel: Obstwiese');
  const saved = await plansOf(page, lettuce.id);

  // Row: from start to end every 0,5 m. A row longer than the parcel stays inside it.
  const parcel = await screenRect(page, `field-rect-${meadow.id}`);
  await placementTool(panel, 'Reihe').click();
  await expect(placementTool(panel, 'Reihe')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByRole('textbox', { name: 'Pflanzabstand in der Reihe (m)' })).toHaveValue('0,50');
  const canvas = (await page.locator('.konvajs-content').boundingBox())!;
  const rowY = at(parcel, 0, 0.1).y;
  // Both ends lie outside the parcel: the row is clamped to its 10 m side minus half the spacing at
  // each edge (#2140), 20 plants at 0,5 m.
  await drag(page, { x: parcel.x - 10, y: rowY }, { x: Math.min(parcel.x + parcel.width + 40, canvas.x + canvas.width - 5), y: rowY });
  await expect(plantCount(page)).toHaveText('20 Einzelpflanzen');
  const afterRow = Number((await plantCount(page).textContent())!.split(' ')[0]);

  // Escape first drops an unfinished second point, then leaves the tool without discarding the draft.
  await page.mouse.click(at(parcel, 0.2, 0.3).x, at(parcel, 0.2, 0.3).y);
  await page.mouse.move(at(parcel, 0.4, 0.3).x, at(parcel, 0.4, 0.3).y);
  await expect.poll(() => screenRect(page, 'planting-tool-row').then(Boolean)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(placementTool(panel, 'Reihe')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(placementTool(panel, 'Reihe')).toHaveAttribute('aria-pressed', 'false');
  await expect(plantCount(page)).toHaveText(`${afterRow} Einzelpflanzen`);

  // Area: a drawn rectangle is filled at the effective spacing and stays adjustable.
  await placementTool(panel, 'Bereich').click();
  await drag(page, at(parcel, 0.2, 0.5), at(parcel, 0.4, 0.8));
  const summary = panel.getByTestId('planting-area-summary');
  await expect(summary).toHaveText(/^[\d,]+ × [\d,]+ m · \d+ Pflanzen$/);
  const areaCount = Number(/· (\d+) Pflanzen/.exec((await summary.textContent())!)![1]);
  await expect(plantCount(page)).toHaveText(`${afterRow + areaCount} Einzelpflanzen`);
  await page.screenshot({ path: info.outputPath('row-and-area.png'), animations: 'disabled' });

  // Typed dimensions refill the area as one step; Undo restores the drawn area.
  await panel.getByRole('button', { name: 'Weitere Optionen' }).click();
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('1');
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('1');
  await panel.getByRole('button', { name: 'Bereich übernehmen' }).click();
  // Half the 0,5 m spacing stays free at each edge (#2140): 2 × 2 plants.
  await expect(summary).toHaveText('1 × 1 m · 4 Pflanzen');
  await expect(plantCount(page)).toHaveText(`${afterRow + 4} Einzelpflanzen`);
  await panel.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(plantCount(page)).toHaveText(`${afterRow + areaCount} Einzelpflanzen`);
  expect(await plansOf(page, lettuce.id)).toEqual(saved);

  const save = page.waitForResponse(response => response.url().endsWith('/graphic-placement/') && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await save).ok()).toBe(true);
  const created = await plansOf(page, lettuce.id);
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({ parcel: meadow.id, bed: null });
  expect(created[0].individual_positions).toHaveLength(afterRow + areaCount);
  // Every 0,5 m canopy stays inside the 12 × 10 m parcel (#2140).
  expect(created[0].individual_positions!.every(stem => stem.x_m >= 0.25 && stem.x_m <= 11.75
    && stem.y_m >= 0.25 && stem.y_m <= 9.75)).toBe(true);
});

test('draws on a rotated canvas exactly where the area preview shows it', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'planting-tools-rotated');
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Johannisbeere');
  const panel = individualPlantsPanel(page);
  const parcel = await screenRect(page, `field-rect-${meadow.id}`);
  await placementTool(panel, 'Bereich').click();
  const from = at(parcel, 0.1, 0.1);
  const to = at(parcel, 0.6, 0.5);
  await drag(page, from, to);
  const area = await screenRect(page, 'planting-tool-area');
  // Centimetre snapping moves the corners by less than a few pixels.
  expect(Math.abs(area.x - from.x)).toBeLessThan(4);
  expect(Math.abs(area.y - from.y)).toBeLessThan(4);
  expect(Math.abs(area.x + area.width - to.x)).toBeLessThan(4);
  expect(Math.abs(area.y + area.height - to.y)).toBeLessThan(4);
  await expect(panel.getByTestId('planting-area-summary')).toHaveText(/· \d+ Pflanzen$/);
});

test('turns a vegetable area in a bed into its crop layout and keeps shrubs individual', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, lettuce, currant } = await setUp(page, request, 'planting-tools-bed');
  const target = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await target.press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await expect(panel.getByTestId('planting-target')).toHaveText('Ziel: Salatbeet');
  await placementTool(panel, 'Bereich').click();
  const rect = await screenRect(page, `bed-rect-${bed.id}`);
  await drag(page, at(rect, 0.02, 0.1), at(rect, 0.98, 0.9));
  // One editable group: the bed-bound crop layout editor takes over, nothing is saved yet.
  const toolbar = page.getByTestId('graphical-crop-layout');
  await expect(toolbar).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(await plansOf(page, lettuce.id)).toEqual([]);
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/planting-plans/'
    && response.request().method() === 'POST');
  await toolbar.getByRole('button', { name: 'Speichern' }).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  const [layoutPlan] = await plansOf(page, lettuce.id);
  expect(layoutPlan).toMatchObject({ bed: bed.id, layout: expect.objectContaining({ kind: 'rows' }) });
  expect(layoutPlan.individual_positions ?? []).toEqual([]);

  // A shrub with a plant diameter fills the same bed with individual plants.
  await target.press('Enter');
  await openAddIndividualPlants(page, 'Johannisbeere');
  await panel.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  await expect(panel.getByTestId('planting-area-summary')).toHaveText(/^1,2 × 6 m · \d+ Pflanzen?$/);
  const save = page.waitForResponse(response => response.url().endsWith('/graphic-placement/') && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await save).ok()).toBe(true);
  const [shrubs] = await plansOf(page, currant.id);
  expect(shrubs).toMatchObject({ bed: bed.id });
  expect(shrubs.individual_positions!.length).toBeGreaterThan(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

  test('sets a row with two taps and keeps one-finger panning', async ({ page, request }, info) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { meadow } = await setUp(page, request, 'planting-tools-phone');
    await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
    const panel = individualPlantsPanel(page);
    await placementTool(panel, 'Reihe').tap();
    await expect(panel.getByText('Anfang und Ende der Reihe setzen: ziehen oder zweimal klicken bzw. tippen.')).toBeVisible();
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    // Inside the visible part of the parcel, above the bottom sheet.
    const parcel = await screenRect(page, `field-rect-${meadow.id}`);
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    const left = Math.max(parcel.x, canvas.x) + 10;
    const top = Math.max(parcel.y, canvas.y) + canvas.height * 0.4;
    const start = { x: left, y: top };
    const end = { x: Math.min(parcel.x + parcel.width, canvas.x + canvas.width) - 60, y: top };
    await page.touchscreen.tap(start.x, start.y);
    await expect(plantCount(page)).toHaveText('0 Einzelpflanzen');
    await page.touchscreen.tap(end.x, end.y);
    await expect(plantCount(page)).not.toHaveText('0 Einzelpflanzen');
    await page.screenshot({ path: info.outputPath('phone-row.png'), animations: 'disabled' });
  });

  // The sheet shortens the canvas; the camera fits the target into what remains above it (#2145).
  for (const viewport of [{ width: 375, height: 800 }, { width: 320, height: 700 }]) {
    test(`fits the selected parcel above the sheet at ${viewport.width} × ${viewport.height} for a two-tap row`, async ({
      page, request,
    }, info) => {
      test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
      await page.setViewportSize(viewport);
      const { meadow, lettuce } = await setUp(page, request, `planting-fit-portrait-${viewport.width}`);
      await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
      await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
      const panel = individualPlantsPanel(page);
      await placementTool(panel, 'Reihe').tap();
      const { rect: parcel } = await fittedTarget(page, `field-rect-${meadow.id}`);
      await page.touchscreen.tap(at(parcel, 0.15, 0.5).x, at(parcel, 0.15, 0.5).y);
      await page.touchscreen.tap(at(parcel, 0.85, 0.5).x, at(parcel, 0.85, 0.5).y);
      await expect(plantCount(page)).not.toHaveText('0 Einzelpflanzen');
      // The fit changes the camera only: the target stays and nothing is saved.
      await expect(panel.getByTestId('planting-target')).toHaveText('Ziel: Obstwiese');
      expect(await plansOf(page, lettuce.id)).toEqual([]);
      await page.screenshot({ path: info.outputPath(`phone-fit-${viewport.width}.png`), animations: 'disabled' });
    });
  }

  for (const viewport of [{ width: 667, height: 375 }, { width: 800, height: 375 }, { width: 844, height: 390 }]) {
    test(`fits the whole location above the sheet in ${viewport.width} × ${viewport.height} landscape`, async ({
      page, request,
    }, info) => {
      test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
      await page.setViewportSize(viewport);
      const { location } = await setUp(page, request, `planting-fit-landscape-${viewport.width}`);
      await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
      const { rect, canvas } = await fittedTarget(page, `location-boundary-${location.id}`);
      // A 24 × 30 m location under a scale bar of its own size, not a dot under hundreds of metres.
      expect(rect.height).toBeGreaterThan(canvas.height / 2);
      expect(await scaleBarMeters(page)).toBeLessThanOrEqual(20);
      await page.screenshot({ path: info.outputPath(`phone-fit-${viewport.width}.png`), animations: 'disabled' });
    });
  }

  test('fits the target again as the sheet resizes or the phone rotates, until the grower pinches or pans', async ({ page, request }) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { meadow } = await setUp(page, request, 'planting-fit-rotation');
    await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
    const panel = individualPlantsPanel(page);
    const target = `field-rect-${meadow.id}`;
    const expanded = await fittedTarget(page, target);
    // Collapsing the sheet gives the canvas its height back, and the parcel grows with it.
    const disclosure = panel.getByRole('button', { name: 'Kopfsalat', exact: true });
    await disclosure.tap();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    const collapsed = await fittedTarget(page, target);
    expect(collapsed.canvas.height).toBeGreaterThan(expanded.canvas.height);
    expect(collapsed.rect.height).toBeGreaterThan(expanded.rect.height);
    await page.setViewportSize({ width: 800, height: 375 });
    await fittedTarget(page, target);
    expect(await scaleBarMeters(page)).toBeLessThanOrEqual(10);
    await page.setViewportSize({ width: 375, height: 800 });
    const { canvas } = await fittedTarget(page, target);

    // A pinch or pan is the grower's camera: a taller sheet no longer refits it.
    const before = await camera(page);
    const center = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
    const fingers = (separation: number) => [{ id: 0, x: center.x - separation, y: center.y },
      { id: 1, x: center.x + separation, y: center.y }];
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(20) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(35) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(50) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await camera(page)).scale).toBeGreaterThan(before.scale * 1.3);
    // One finger still pans; neither gesture places a plant.
    const pinched = await camera(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    for (const dx of [10, 20, 30]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: center.x + dx, y: center.y }] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Math.round((await camera(page)).x - pinched.x)).toBe(30);
    await expect(plantCount(page)).toHaveText('0 Einzelpflanzen');
    const zoomed = await camera(page);
    await disclosure.tap();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await page.locator('.konvajs-content').boundingBox())!.height).toBeLessThan(canvas.height);
    expect(await camera(page)).toEqual(zoomed);
  });
});

test('keeps the desktop camera of the planting editor when the window resizes', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'planting-fit-desktop');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await expect(individualPlantsPanel(page).getByTestId('planting-target')).toHaveText('Ziel: Obstwiese');
  const canvas = (await page.locator('.konvajs-content').boundingBox())!;
  const before = await camera(page);
  // The docked sidebar takes no height from the drawing: only the phone sheet refits the target (#2145).
  await page.setViewportSize({ width: 1280, height: 860 });
  await expect.poll(async () => (await page.locator('.konvajs-content').boundingBox())!.width).toBeLessThan(canvas.width);
  expect(await camera(page)).toEqual(before);
});
