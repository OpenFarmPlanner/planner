import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, continueIndividualPlacement, emptyCanvasPoint, expandCompactCanvasTools, expectGraphicDisplayMode, graphicSelectionKeys, graphicSelectionMarker, graphicZoom, individualPlantsPanel, loginWithDeterministicProject, placementTool, selectGraphicDisplay, setGraphicViewportSize, toggleGraphicEdit,
  transformerAnchorPoint, waitForGraphicWriteIdle,
} from './utils';

// A placed crop layout (#1582) appears in its bed: crop views draw the
// generated rows and points at their spacing.

const shapes = (page: Page, prefix: string) => page.evaluate(start => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
    getAttr(name: string): unknown; getClientRect(): { x: number; y: number; width: number; height: number };
  }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  return (stage?.find('Rect, Line') ?? [])
    .filter(node => String(node.getAttr('data-testid') ?? '').startsWith(start))
    .map(node => ({ id: String(node.getAttr('data-testid')), kind: node.getAttr('data-layout-kind'),
      urgency: node.getAttr('data-task-urgency'), fill: node.getAttr('fill'), ...node.getClientRect() }));
}, prefix);

const cropLayoutNames = (page: Page, id: number) => page.evaluate(planId => {
  const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
    .find(item => item.container().isConnected);
  return stage?.find<import('konva').default.Text>('Text')
    .filter(node => node.getAttr('data-testid') === `crop-layout-label-${planId}`).map(node => node.text()) ?? [];
}, id);

const offsetFields = (toolbar: import('@playwright/test').Locator) =>
  toolbar.getByRole('textbox', { name: /Abstand (längs|quer)/ });

async function openPlacedLayoutGroup(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1],
  scenario: string, { snap = false, staggered = false } = {}) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Musterhof', snap_to_path_spacing: snap,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Musterparzelle', location: location.id, length_m: 8, width_m: 6,
  });
  const createBed = (name: string) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name, field: field.id, length_m: 5, width_m: 2,
  });
  const bed = await createBed('Gemeinsames Beet');
  const other = await createBed('Anderes Beet');
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Mustermöhre', cultivation_type: 'direct_sowing', growth_duration_days: 180,
    row_spacing_m: 0.25, distance_within_row_m: 0.1,
  });
  type Plan = {
    id: number; layout: { x_m: number | string; y_m: number | string; kind: string };
    plants_count: number; area_usage_sqm: string; row_count: number;
  };
  const createPlan = (kind: 'area' | 'rows', bedId: number, y: number, date = `${year}-01-02`, length = 0.75) =>
    apiRequest<Plan>(page, 'POST', '/planting-plans/', {
      crop: crop.id, bed: bedId, season: season.id, planting_date: date, cultivation_type: 'direct_sowing',
      layout: { kind, x_m: 0.2, y_m: y, width_m: 0.6, length_m: length },
  });
  const plans = [await createPlan('area', bed.id, 0.3),
    await createPlan('rows', bed.id, 1.25, staggered ? `${year}-04-01` : undefined)];
  const otherPlan = await createPlan('area', other.id, 0.3);
  if (staggered) await createPlan('area', bed.id, 0.92, `${year}-08-01`, 0.06);
  await page.clock.setFixedTime(new Date(year, staggered ? 4 : 0, 15, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Musterhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  const region = (id: number) => `crop-layout-region-${id}`;
  const readPlans = () => Promise.all(plans.map(({ id }) => apiRequest<Plan>(page, 'GET', `/planting-plans/${id}/`)));
  const offset = async (metres: number) => {
    const first = await canvasInteractionPoint(page, region(plans[0].id));
    const second = await canvasInteractionPoint(page, region(plans[1].id));
    // Initial references are 95 cm apart along the bed, whatever its rotation on screen.
    return { first, dx: (second.x - first.x) * metres / 0.95, dy: (second.y - first.y) * metres / 0.95 };
  };
  const getGeometry = async () => Promise.all(plans.map(async plan => {
    const [shape] = await shapes(page, region(plan.id));
    return shape && { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
  }));
  const toolbar = page.getByRole('region', { name: 'Ausgewählte Pflanzmuster' });
  return { plans, otherPlan, region, readPlans, offset, getGeometry, toolbar, field, season, bed };
}

const layoutMovePath = /\/planting-plans\/layout-move\/$/;

async function openWholeLayoutTransfer(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], scenario: string, proposal = false) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Wechselgarten', width_m: 18, length_m: 12, snap_to_path_spacing: proposal,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Südparzelle', width_m: 12, length_m: 9,
  });
  const createBed = (name: string) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: field.id, name, width_m: 2, length_m: 4,
  });
  const source = await createBed('Frühbeet');
  const target = await createBed('Spätbeet');
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 18, y: 18 }],
    bed_layouts: [{ bed: source.id, x: 15, y: 12 }, { bed: target.id, x: 90, y: 12 }],
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Karotte', cultivation_type: 'direct_sowing', growth_duration_days: 180,
    row_spacing_m: 0.25, distance_within_row_m: 0.1,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: source.id, crop: crop.id, planting_date: `${year}-04-20`, cultivation_type: 'direct_sowing',
    ...(proposal ? { area_usage_sqm: 4 } : { layout: { kind: 'rows', x_m: 0.5, y_m: 1, width_m: 1, length_m: 2 } }),
  });
  const read = () => apiRequest<{ id: number; bed: number; layout: { kind: string; width_m: string; length_m: string };
    plants_count: number; row_count: number }>(page, 'GET', `/planting-plans/${plan.id}/`);
  const original = await read();
  await page.clock.setFixedTime(new Date(year, 4, 15, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Wechselgarten', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await expect(page.getByRole('menu')).toHaveCount(0);
  return { plan, source, target, original, read };
}

test('drags a saved four-row layout straight to another bed and reverses the transfer', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan, source, target, original, read } = await openWholeLayoutTransfer(page, request, 'graphic-whole-layout-transfer');
  expect(original).toMatchObject({ plants_count: 80, row_count: 4 });
  const from = await canvasInteractionPoint(page, `crop-layout-region-${plan.id}`);
  const to = await canvasInteractionPoint(page, `bed-rect-${target.id}`);
  await page.mouse.click(from.x, from.y);
  await expect(page.getByTestId('graphical-object-preview')).toContainText('Karotte');
  // The footprint follows the pointer across the gap. Cancelling leaves the plan in its source bed.
  const shapeId = `crop-layout-region-${plan.id}`;
  const [initialShape] = await shapes(page, shapeId);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await expect.poll(async () => {
    const [preview] = await shapes(page, shapeId);
    return Math.hypot(preview.x - initialShape.x - (to.x - from.x), preview.y - initialShape.y - (to.y - from.y));
  }).toBeLessThan(3);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await read()).toMatchObject({ bed: source.id, layout: original.layout });
  const moved = page.waitForResponse(item => item.request().method() === 'POST' && layoutMovePath.test(item.url()));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await page.mouse.up();
  const response = await moved;
  expect(response.status(), await response.text()).toBe(200);
  expect(response.request().postDataJSON().destination_bed).toBe(target.id);
  await expect(page.getByTestId('graphical-crop-layout')).toHaveCount(0);
  const movedPlan = await read();
  expect(movedPlan).toMatchObject({ id: plan.id, bed: target.id, row_count: 4, plants_count: 80,
    layout: { kind: 'rows', width_m: original.layout.width_m, length_m: original.layout.length_m } });
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(read).toMatchObject({ bed: source.id, layout: original.layout, plants_count: 80 });
  await waitForGraphicWriteIdle(page, 'redo');
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(read).toMatchObject({ bed: target.id, layout: movedPlan.layout, plants_count: 80 });
  await page.reload();
  await expect.poll(read).toMatchObject({ id: plan.id, bed: target.id, layout: movedPlan.layout });
});

test('drags an automatic area directly into another bed and restores its unplaced state', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan, source, target, original, read } = await openWholeLayoutTransfer(page, request, 'graphic-whole-layout-proposal', true);
  expect(original.layout).toBeNull();
  const from = await canvasInteractionPoint(page, `crop-layout-region-${plan.id}`);
  const to = await canvasInteractionPoint(page, `bed-rect-${target.id}`);
  const moved = page.waitForResponse(item => item.request().method() === 'POST' && layoutMovePath.test(item.url()));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 14 });
  await page.mouse.up();
  const response = await moved;
  expect(response.status(), await response.text()).toBe(200);
  expect(await read()).toMatchObject({ id: plan.id, bed: target.id, layout: { kind: 'area' }, plants_count: original.plants_count });
  await expect(page.getByTestId('graphical-crop-layout')).toHaveCount(0);
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(read).toMatchObject({ id: plan.id, bed: source.id, layout: null, plants_count: original.plants_count });
});

test('moves focus one action at a time in the crop menu and the planting-plan table', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan, source } = await openWholeLayoutTransfer(page, request, 'graphic-layout-menu-navigation');
  const menu = page.getByRole('menu');
  const enabled = menu.locator('[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)');
  const walkMenu = async () => {
    const count = await enabled.count();
    expect(count).toBeGreaterThan(2);
    await enabled.last().hover();
    await page.keyboard.press('Home');
    await expect(enabled.first()).toBeFocused();
    await expect(enabled.last()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await enabled.nth(1).hover();
    await expect(enabled.nth(1)).toBeFocused();
    await page.keyboard.press('Home');
    for (let index = 1; index <= count; index++) {
      await page.keyboard.press('ArrowDown');
      await expect(enabled.nth(index % count)).toBeFocused();
    }
    await page.keyboard.press('ArrowUp');
    await expect(enabled.last()).toBeFocused();
    await page.keyboard.press('Home');
    await expect(enabled.first()).toBeFocused();
  };
  const id = `crop-layout-region-${plan.id}`;
  const point = await canvasInteractionPoint(page, id);
  const original = await shapes(page, id);
  await page.mouse.click(point.x, point.y, { button: 'right' });
  await expect(menu).toBeVisible();
  await walkMenu();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.locator(`[data-graphical-object-target="bed:${source.id}"]`)).toBeFocused();
  expect(await shapes(page, id)).toEqual(original);

  await page.mouse.click(point.x, point.y, { button: 'right' });
  await expect(menu).toBeVisible();
  const edit = menu.getByRole('menuitem', { name: 'Zur Kultur zoomen' });
  await page.keyboard.press('Home');
  for (let index = 0; index < await enabled.count() && !await edit.evaluate(el => el === document.activeElement); index++) {
    await page.keyboard.press('ArrowDown');
  }
  await expect(edit).toBeFocused();
  const clicks = await edit.evaluateHandle(el => {
    const activations = { count: 0 };
    el.addEventListener('click', () => { activations.count++; });
    return activations;
  });
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  expect(await clicks.jsonValue()).toEqual({ count: 1 });

  await page.goto('/app/planting-plans');
  const cell = page.locator(`[role="row"][data-id="${plan.id}"] [data-field="crop"]`);
  await cell.click({ button: 'right' });
  await expect(menu).toBeVisible();
  await walkMenu();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect.poll(() => cell.evaluate(el => el.closest('[role="row"]')?.contains(document.activeElement))).toBe(true);
});

test('starts at the first or last action after a mouse opening and shows keyboard focus at once (#2350)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan, source } = await openWholeLayoutTransfer(page, request, 'graphic-layout-menu-start');
  const menu = page.getByRole('menu');
  const enabled = menu.locator('[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)');
  const highlighted = menu.locator('[role="menuitem"].Mui-focusVisible');
  // The entry with keyboard focus is the one that looks active, and no other one does.
  const expectActive = async (entry: Locator) => {
    await expect(entry).toBeFocused();
    await expect(entry).toHaveClass(/Mui-focusVisible/);
    await expect(highlighted).toHaveCount(1);
  };
  // The pointer stays where it opened the menu: no entry is focused or highlighted before the first arrow.
  const openByMouse = async (open: () => Promise<void>) => {
    await open();
    await expect(menu).toBeVisible();
    await expect(menu).toBeFocused();
    await expect(highlighted).toHaveCount(0);
  };
  // Escape closes the menu and returns the focus to where it was opened. The next opening waits until the
  // closing menu has left the page, as a person reopening it would.
  const close = async (expectReturned: () => Promise<void>) => {
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expectReturned();
  };
  // A second mouse opening right after closing with Escape still starts without a preselected entry.
  const checkMouseOpenings = async (open: () => Promise<void>, expectReturned: () => Promise<void>) => {
    await openByMouse(open);
    expect(await enabled.count()).toBeGreaterThan(2);
    await page.keyboard.press('ArrowDown');
    await expectActive(enabled.first());
    await page.keyboard.press('ArrowDown');
    await expectActive(enabled.nth(1));
    await close(expectReturned);
    await openByMouse(open);
    await page.keyboard.press('ArrowUp');
    await expectActive(enabled.last());
    await page.keyboard.press('ArrowUp');
    await expectActive(enabled.nth(await enabled.count() - 2));
    await close(expectReturned);
  };
  const checkKeyboardOpening = async (expectReturned: () => Promise<void>) => {
    await page.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await expectActive(enabled.first());
    await page.keyboard.press('ArrowDown');
    await expectActive(enabled.nth(1));
    await close(expectReturned);
  };

  const point = await canvasInteractionPoint(page, `crop-layout-region-${plan.id}`);
  const bedFocused = () => expect(page.locator(`[data-graphical-object-target="bed:${source.id}"]`)).toBeFocused();
  await checkMouseOpenings(() => page.mouse.click(point.x, point.y, { button: 'right' }), bedFocused);
  // Escape returned the focus to the bed; Shift+F10 reopens a menu from the keyboard.
  await checkKeyboardOpening(bedFocused);

  await page.goto('/app/planting-plans');
  const cell = page.locator(`[role="row"][data-id="${plan.id}"] [data-field="crop"]`);
  const rowFocused = () => expect.poll(() => cell.evaluate(el => el.closest('[role="row"]')?.contains(document.activeElement))).toBe(true);
  await checkMouseOpenings(() => cell.click({ button: 'right' }), rowFocused);
  await cell.click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await checkKeyboardOpening(rowFocused);
});

test('moves layouts in separate beds by one checked gesture', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plans, otherPlan, region, offset, toolbar } = await openPlacedLayoutGroup(page, request, 'graphic-layout-cross-bed');
  const points = [plans[0].id, otherPlan.id];
  const read = () => Promise.all(points.map(id => apiRequest<{ layout: { x_m: number; y_m: number } }>(
    page, 'GET', `/planting-plans/${id}/`,
  ).then(plan => plan.layout)));
  const before = await read();
  for (const id of points) {
    const point = await canvasInteractionPoint(page, region(id));
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  }
  await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
  const { dx, dy } = await offset(0.1);
  const arrow = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : (dy > 0 ? 'ArrowDown' : 'ArrowUp');
  const applied = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/planting-plans/graphic-group/'));
  await page.keyboard.press(arrow);
  const response = await applied;
  expect(response.status(), await response.text()).toBe(200);
  expect(response.request().postDataJSON().operations).toHaveLength(2);
  expect(await read()).not.toEqual(before);
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(read).toEqual(before);
});

test('moves and removes a mixed Planning selection in single checked steps', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plans, region, offset, toolbar, field, season } = await openPlacedLayoutGroup(page, request, 'graphic-layout-and-stem');
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Apfel am Rand', life_cycle: 'perennial', standing_time_years: 15, cultivation_types: ['pre_cultivation'],
  });
  const stems = [{ x_m: 3.5, y_m: 7 }, { x_m: 4.5, y_m: 7 }];
  const planting = await apiRequest<{ id: number; individual_positions: { id: string }[] }>(page, 'POST', '/planting-plans/', {
    crop: crop.id, parcel: field.id, season: season.id, planting_date: `${new Date().getFullYear()}-01-02`,
    cultivation_type: 'pre_cultivation', individual_count: 2, individual_positions: stems,
  });
  await page.reload();
  await selectGraphicDisplay(page, 'Kulturen');
  const selectionWrites: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/api\/(planting-plans|locations|fields|beds)\//.test(request.url())) {
      selectionWrites.push(request.url());
    }
  });
  const plant = planting.individual_positions[0].id;
  const layout = plans[0].id;
  for (const id of [region(layout), `individual-stem-${plant}`]) {
    const point = await canvasInteractionPoint(page, id);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  }
  await expect(toolbar.getByRole('heading')).toContainText('1 Pflanzmuster');
  await expect(toolbar.getByRole('heading')).toContainText('1 Einzelpflanze');
  const outlineStyle = { width: 3, scalesStroke: false, listening: false, dash: [] };
  await expect.poll(() => graphicSelectionMarker(page, `graphical-layout-selection-${layout}`)).toMatchObject(outlineStyle);
  await expect.poll(() => graphicSelectionMarker(page, `graphical-stem-selection-${plant}`)).toMatchObject(outlineStyle);
  expect(await graphicSelectionMarker(page, `graphical-stem-selection-${planting.individual_positions[1].id}`)).toBeNull();
  await expect.poll(() => graphicSelectionMarker(page, 'graphical-selection-group-outline'))
    .toMatchObject({ scalesStroke: false, listening: false });
  await page.screenshot({ path: testInfo.outputPath('mixed-layout-and-stem-1440.png'), animations: 'disabled' });
  const overview = await graphicZoom(page);
  await activateCanvasTool(page, 'Hineinzoomen', 'mouse');
  await expect.poll(() => graphicZoom(page)).toBeGreaterThan(overview);
  await expect.poll(() => graphicSelectionMarker(page, `graphical-layout-selection-${layout}`)).toMatchObject(outlineStyle);
  await expect.poll(async () => (await graphicSelectionMarker(page, `graphical-stem-selection-${plant}`))?.rect.width)
    .toBeCloseTo(16);
  await activateCanvasTool(page, 'Alles einpassen', 'mouse');
  await activateCanvasTool(page, 'Vollbild öffnen', 'mouse');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect.poll(() => graphicSelectionMarker(page, `graphical-stem-selection-${plant}`)).toMatchObject(outlineStyle);
  await activateCanvasTool(page, 'Vollbild schließen', 'mouse');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  expect(selectionWrites).toEqual([]);
  const { dx, dy } = await offset(0.1);
  const arrow = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : (dy > 0 ? 'ArrowDown' : 'ArrowUp');
  const move = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/planting-plans/graphic-group/'));
  await page.keyboard.press(arrow);
  const moved = await move;
  expect(moved.status(), await moved.text()).toBe(200);
  expect(moved.request().postDataJSON().operations.map((operation: { type: string }) => operation.type)).toEqual([
    'layout_move', 'stem_translation',
  ]);
  await toolbar.getByRole('button', { name: 'Auswahl entfernen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Auswahl entfernen' });
  await expect(dialog).toContainText('Die Anbaupläne bleiben erhalten');
  const removal = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/planting-plans/graphic-group/'));
  await dialog.getByRole('button', { name: 'Auswahl entfernen' }).click();
  const saved = await removal;
  expect(saved.status(), await saved.text()).toBe(200);
  expect(await apiRequest(page, 'GET', `/planting-plans/${layout}/`)).toMatchObject({ layout: {} });
  const remaining = await apiRequest<{ individual_positions: { id: string }[] }>(page, 'GET', `/planting-plans/${planting.id}/`);
  expect(remaining.individual_positions.map(stem => stem.id)).toEqual([planting.individual_positions[1].id]);
  const history = page.getByTestId('graphical-history-tools');
  const layoutKind = async () => (await apiRequest<{ layout: { kind?: string } | null }>(
    page, 'GET', `/planting-plans/${layout}/`)).layout?.kind ?? null;
  const stemIds = async () => (await apiRequest<{ individual_positions: { id: string }[] }>(
    page, 'GET', `/planting-plans/${planting.id}/`)).individual_positions.map(stem => stem.id);
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(layoutKind).toBe('area');
  await expect.poll(stemIds).toEqual(planting.individual_positions.map(stem => stem.id));
  // The linked step redoes both removals together and undoes them again (#2303).
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(layoutKind).toBeNull();
  await expect.poll(stemIds).toEqual([planting.individual_positions[1].id]);
  await waitForGraphicWriteIdle(page, 'undo');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(layoutKind).toBe('area');
  await expect.poll(stemIds).toEqual(planting.individual_positions.map(stem => stem.id));
});

test('removes the placements of two selected layouts at once with checked Undo and Redo (#2303, #2304)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plans, region, readPlans, toolbar } = await openPlacedLayoutGroup(page, request, 'graphic-group-layout-removal');
  const kinds = async () => (await readPlans()).map(plan => plan.layout?.kind ?? null);
  const initial = await readPlans();
  for (const [index, plan] of plans.entries()) {
    const point = await canvasInteractionPoint(page, region(plan.id));
    await page.keyboard.down(index ? 'Control' : 'Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up(index ? 'Control' : 'Shift');
  }
  await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
  const removal = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/planting-plans/graphic-group/'));
  await toolbar.getByRole('button', { name: 'Auswahl entfernen' }).click();
  const saved = await removal;
  expect(saved.status(), await saved.text()).toBe(200);
  expect(saved.request().postDataJSON().operations.map((operation: { type: string; plan: number }) => [operation.type, operation.plan]))
    .toEqual(plans.map(plan => ['layout_removal', plan.id]));
  // Layouts alone have no consequences to decide: no confirmation, only an Undo offer.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const toast = page.getByRole('alert').filter({ hasText: 'Platzierung von 2 Pflanzmustern entfernt.' });
  await expect(toast).toBeVisible();
  await expect.poll(kinds).toEqual([null, null]);
  for (const [index, plan] of (await readPlans()).entries()) {
    expect(plan).toMatchObject({ id: initial[index].id, area_usage_sqm: initial[index].area_usage_sqm,
      plants_count: initial[index].plants_count });
  }
  await toast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(kinds).toEqual(initial.map(plan => plan.layout.kind));
  // The history shortcuts work once the notice has closed (its button no longer holds the focus)
  // and Graphic has refreshed after the step, which the enabled Redo button shows.
  await expect(toast).toBeHidden();
  const history = page.getByTestId('graphical-history-tools');
  await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(kinds).toEqual([null, null]);
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await readPlans()).map(plan => plan.layout))
    .toEqual(initial.map(plan => plan.layout));
});

test('moves two layouts with one checked keyboard or mouse write and exact Undo and Redo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plans, otherPlan, region, readPlans, offset, getGeometry, toolbar } =
    await openPlacedLayoutGroup(page, request, 'graphic-group-layout-keyboard');
  const positions = async () => (await readPlans()).map(plan => Number(plan.layout.y_m));
  const initial = await positions();
  const first = await canvasInteractionPoint(page, region(plans[0].id));
  await page.keyboard.down('Shift');
  await page.mouse.click(first.x, first.y);
  await page.keyboard.up('Shift');
  // One selected layout shows its own details, however it was selected (#2336).
  await expect(toolbar).toHaveCount(0);
  await expect(page.getByTestId('graphical-object-preview')).toContainText('Mustermöhre');
  const second = await canvasInteractionPoint(page, region(plans[1].id));
  await page.keyboard.down('Control');
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up('Control');
  await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
  const foreign = await canvasInteractionPoint(page, region(otherPlan.id));
  await page.keyboard.down('Shift');
  await page.mouse.click(foreign.x, foreign.y);
  await page.keyboard.up('Shift');
  await expect(toolbar).toContainText('3 Pflanzmuster ausgewählt');
  await expect(page.getByRole('alert').filter({ hasText: 'im selben Beet' })).toHaveCount(0);
  await page.keyboard.down('Shift');
  await page.mouse.click(foreign.x, foreign.y);
  await page.keyboard.up('Shift');
  await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');

  const writes: unknown[] = [];
  page.on('request', item => { if (layoutMovePath.test(item.url())) writes.push(item.postDataJSON()); });
  const before = await getGeometry();
  const direction = await offset(0.4);
  const arrow = Math.abs(direction.dx) > Math.abs(direction.dy)
    ? (direction.dx > 0 ? 'ArrowRight' : 'ArrowLeft') : (direction.dy > 0 ? 'ArrowDown' : 'ArrowUp');
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'layout-move-check-input';
    document.body.append(input);
    input.focus();
  });
  await page.keyboard.press(arrow);
  expect(await getGeometry()).toEqual(before);
  await page.evaluate(() => document.getElementById('layout-move-check-input')?.remove());
  await toolbar.getByRole('button', { name: 'Auswahl aufheben' }).focus();
  await page.keyboard.down(arrow);
  await expect.poll(getGeometry).not.toEqual(before);
  await page.keyboard.press('Escape');
  await page.keyboard.up(arrow);
  await expect.poll(getGeometry).toEqual(before);
  expect(writes).toHaveLength(0);

  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(layoutMovePath, async route => { await held; await route.continue(); }, { times: 1 });
  const saved = page.waitForResponse(layoutMovePath);
  try {
    await page.keyboard.down(arrow);
    await page.keyboard.down(arrow);
    await page.keyboard.down(arrow);
    await expect.poll(getGeometry).not.toEqual(before);
    expect(writes).toHaveLength(0);
    await page.keyboard.up(arrow);
    await expect.poll(() => writes.length).toBe(1);
    await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
    await expect(toolbar.getByRole('button', { name: 'Auswahl aufheben' })).toBeDisabled();
    expect(await positions()).toEqual(initial);
  } finally {
    release();
  }
  const response = await saved;
  expect(response.ok(), await response.text()).toBe(true);
  const shifted = [0.6, 1.55];
  expect(await positions()).toEqual(shifted);
  expect(writes).toEqual([expect.objectContaining({ dx_m: 0, dy_m: 0.3, members: plans.map(plan =>
    expect.objectContaining({ id: plan.id, updated_at: expect.any(String) })) })]);
  await waitForGraphicWriteIdle(page);

  const drag = await offset(0.4);
  const dragged = page.waitForResponse(layoutMovePath);
  await page.mouse.move(drag.first.x, drag.first.y);
  await page.mouse.down();
  await page.mouse.move(drag.first.x + drag.dx, drag.first.y + drag.dy, { steps: 8 });
  expect(writes).toHaveLength(1);
  await page.mouse.up();
  const moved = await dragged;
  expect(moved.ok(), await moved.text()).toBe(true);
  expect(writes).toHaveLength(2);
  const finalPlans = await readPlans();
  const final = finalPlans.map(plan => Number(plan.layout.y_m));
  expect(final[0] - shifted[0]).toBeCloseTo(0.4, 1);
  expect(final[1] - shifted[1]).toBeCloseTo(final[0] - shifted[0], 8);
  for (const [index, plan] of finalPlans.entries()) {
    expect(plan).toMatchObject({
      area_usage_sqm: plans[index].area_usage_sqm, row_count: plans[index].row_count,
      plants_count: plans[index].plants_count, layout: { kind: plans[index].layout.kind },
    });
  }
  // Saved history lives in the workspace toolbar, not in the selection bar (#1993).
  const history = page.getByTestId('graphical-history-tools');
  await waitForGraphicWriteIdle(page, 'undo');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(positions).toEqual(shifted);
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(positions).toEqual(final);
  // The database can already report the new positions while Graphic is still
  // finishing the checked Redo and refreshing its layout.
  await waitForGraphicWriteIdle(page, 'undo');
  await expect.poll(async () => (await getGeometry()).every(Boolean)).toBe(true);

  const restored = await getGeometry();
  expect(restored).not.toEqual(before);
  await page.keyboard.down('Shift');
  for (let step = 0; step < 5; step += 1) await page.keyboard.down(arrow);
  await page.keyboard.up(arrow);
  await page.keyboard.up('Shift');
  await expect(page.getByRole('alert').filter({ hasText: 'im Beet bleiben' })).toBeVisible();
  await expect.poll(getGeometry).toEqual(restored);
  expect(writes).toHaveLength(2);

  await page.route(layoutMovePath, async route => {
    await apiRequest(page, 'PATCH', `/planting-plans/${plans[1].id}/`, { notes: 'Parallel geändert' });
    await route.continue();
  }, { times: 1 });
  const rejected = page.waitForResponse(layoutMovePath);
  await page.keyboard.press(arrow);
  const rejectedMove = await rejected;
  expect(rejectedMove.status()).toBe(409);
  expect(await rejectedMove.json()).toMatchObject({ conflict: { subject: 'crop_layout', actor: 'self' } });
  const moveError = page.getByRole('alert').filter({ hasText: 'Die Verschiebung wurde nicht gespeichert.' });
  await expect(moveError).toContainText('Das Pflanzmuster wurde über dein Benutzerkonto geändert');
  await expect(moveError.getByRole('button', { name: 'Aktuelle Daten laden' })).toBeVisible();
  await expect.poll(getGeometry).toEqual(restored);
  expect(await positions()).toEqual(final);
  await page.reload();
  await expect.poll(positions).toEqual(final);
});

test.describe('rectangle selection on hybrid hardware', () => {
  test.use({ hasTouch: true, viewport: { width: 1440, height: 900 } });

  test('selects placed layouts with a plain mouse drag or the one-finger box tool', async ({ page, request }, info) => {
    const { plans, region, toolbar, readPlans } = await openPlacedLayoutGroup(page, request, 'graphic-layout-box');
    const before = await readPlans();
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'GET' && request.url().includes('/planting-plans/')) writes.push(request.url());
    });
    const touch = await page.context().newCDPSession(page);
    for (const input of ['mouse', 'touch'] as const) {
      // The mouse needs no tool (#2115); touch keeps the one-shot box tool on the same device.
      if (input === 'touch') await activateCanvasTool(page, 'Mit Rahmen auswählen', 'touch');
      const points = await Promise.all(plans.map(async plan => {
        const [shape] = await shapes(page, region(plan.id));
        const canvas = (await page.locator('.konvajs-content').boundingBox())!;
        return { x: canvas.x + shape.x, y: canvas.y + shape.y, width: shape.width, height: shape.height };
      }));
      const start = { x: Math.min(...points.map(p => p.x)) - 3, y: Math.min(...points.map(p => p.y)) - 3 };
      const end = { x: Math.max(...points.map(p => p.x + p.width)) + 3, y: Math.max(...points.map(p => p.y + p.height)) + 3 };
      await expect.poll(() => page.evaluate(p => document.elementFromPoint(p.x, p.y)?.tagName, start)).toBe('CANVAS');
      if (input === 'touch') {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] });
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(end.x, end.y, { steps: 5 });
        await page.mouse.up();
      }
      await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
      await page.screenshot({ path: info.outputPath(`hybrid-layout-selection-${input}.png`), animations: 'disabled' });
      await toolbar.getByRole('button', { name: 'Auswahl aufheben' }).click();
      await expect(toolbar).toBeHidden();
    }
    expect(writes).toEqual([]);
    expect(await readPlans()).toEqual(before);
  });
});

test.describe('grouped planting layouts on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test('moves a selected whole layout between beds by touch', async ({ browserName, page, request }) => {
    test.skip(browserName !== 'chromium', 'The touch drag uses Chromium CDP.');
    const { plan, target, read } = await openWholeLayoutTransfer(page, request, 'graphic-whole-layout-touch');
    await activateCanvasTool(page, 'Vollbild öffnen', 'touch');
    // At fit-to-view on a 375px phone the bed name "Frühbeet" spans the layout center and is now a bed target (#2742).
    // Zoom in so the layout center lies clear of the bed's drawn name before tapping the planting.
    await activateCanvasTool(page, 'Hineinzoomen', 'touch');
    await activateCanvasTool(page, 'Hineinzoomen', 'touch');
    const id = `crop-layout-region-${plan.id}`;
    const from = await canvasInteractionPoint(page, id);
    await page.touchscreen.tap(from.x, from.y);
    await expect(page.getByTestId('graphical-object-preview').getByRole('heading', { level: 2 })).toHaveText('Karotte');
    const origin = await canvasInteractionPoint(page, id);
    const destination = await canvasInteractionPoint(page, `bed-rect-${target.id}`);
    const touch = await page.context().newCDPSession(page);
    const moved = page.waitForResponse(item => item.request().method() === 'POST' && layoutMovePath.test(item.url()));
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
    for (let step = 1; step <= 12; step++) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
        x: origin.x + (destination.x - origin.x) * step / 12, y: origin.y + (destination.y - origin.y) * step / 12,
      }] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const result = await moved;
    expect(result.status(), await result.text()).toBe(200);
    expect(await read()).toMatchObject({ id: plan.id, bed: target.id, plants_count: 80, row_count: 4 });
  });

  for (const staggered of [false, true]) {
    test(staggered ? 'rejects a shared snap blocked during a different member’s occupancy'
      : 'adds a second outline by tapping and snaps both layouts with one touch drag', async ({ browserName, page, request }, info) => {
      test.skip(browserName !== 'chromium', 'The touch drag uses Chromium CDP.');
      const { plans, otherPlan, region, readPlans, offset, getGeometry, toolbar } =
        await openPlacedLayoutGroup(page, request, staggered ? 'graphic-group-layout-periods' : 'graphic-group-layout-touch',
          { snap: true, staggered });
      await activateCanvasTool(page, 'Vollbild öffnen', 'touch');
      await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
      const initial = await readPlans();
      const first = await canvasInteractionPoint(page, region(plans[0].id));
      const touch = await page.context().newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
      const menu = page.getByRole('menu', { name: 'Mustermöhre' });
      await expect(menu).toBeVisible();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await menu.getByRole('menuitem', { name: 'Mehrere auswählen' }).tap();
      await expect(page.getByTestId('graphical-object-preview')).toContainText('Mustermöhre');
      await expect(toolbar).toHaveCount(0);
      const second = await canvasInteractionPoint(page, region(plans[1].id));
      await page.touchscreen.tap(second.x, second.y);
      await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
      const third = await canvasInteractionPoint(page, region(otherPlan.id));
      await page.touchscreen.tap(third.x, third.y);
      await expect(toolbar).toContainText('3 Pflanzmuster ausgewählt');
      await page.touchscreen.tap(third.x, third.y);
      await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
      await expect(page.getByTestId('graphical-crop-layout')).toHaveCount(0);
      const before = await getGeometry();
      const drag = await offset(-0.25);
      const approach = await offset(0.5);
      const saved = page.waitForResponse(layoutMovePath);
      const destination = { x: drag.first.x + drag.dx, y: drag.first.y + drag.dy };
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [drag.first] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
        x: drag.first.x + approach.dx, y: drag.first.y + approach.dy,
      }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [destination] });
      await expect.poll(getGeometry).not.toEqual(before);
      const preview = await getGeometry();
      expect(preview[0].x - before[0].x).toBeCloseTo(preview[1].x - before[1].x, 6);
      expect(preview[0].y - before[0].y).toBeCloseTo(preview[1].y - before[1].y, 6);
      expect(await readPlans()).toEqual(initial);
      expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, destination)).toBe('CANVAS');
      await page.screenshot({ path: info.outputPath('graphic-group-layout-drag.png'), animations: 'disabled' });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      const response = await saved;
      expect(response.ok(), await response.text()).toBe(true);
      await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
      const moved = await readPlans();
      const firstDelta = Number(moved[0].layout.y_m) - Number(initial[0].layout.y_m);
      expect(firstDelta).toBeCloseTo(staggered ? -0.25 : -0.3, 8);
      expect(Number(moved[1].layout.y_m) - Number(initial[1].layout.y_m)).toBeCloseTo(firstDelta, 8);
      // Phones reach saved history through the canvas tools disclosure (#1993).
      await activateCanvasTool(page, 'Rückgängig', 'touch');
      await expect.poll(async () => (await readPlans()).map(plan => plan.layout)).toEqual(initial.map(plan => plan.layout));
    });
  }
});

async function whileTasksRefresh(page: Page, check: () => Promise<void>) {
  const tasksUrl = /\/api\/tasks\/(?:\?|$)/;
  let release = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(tasksUrl, async route => {
    await held;
    await route.continue();
  }, { times: 1 });
  const requested = page.waitForRequest(tasksUrl);
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await requested;
    await check();
  } finally {
    release();
  }
}

/** Two automatically arranged strips in one bed, shown at their date, with every write recorded (#2671). */
async function openAutomaticStrips(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], scenario: string,
  viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  const { field, season } = await openPlacedLayoutGroup(page, request, scenario);
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Streifenbeet', field: field.id, length_m: 5, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Streifenmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 100,
    row_spacing_m: 0.25, distance_within_row_m: 0.1,
  });
  const input = { season: season.id, bed: bed.id, crop: crop.id, planting_date: `${new Date().getFullYear()}-01-02` };
  const make = (area: number) => apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', { ...input, area_usage_sqm: area });
  const first = await make(2.4);
  const second = await make(1.2);
  type Strip = { id: number; layout: { kind: string; y_m: string; length_m: string } | null; plants_count: number;
    area_usage_sqm: string; row_count: number | null };
  const read = (id = first.id) => apiRequest<Strip>(page, 'GET', `/planting-plans/${id}/`);
  const original = await read();
  const writes: string[] = [];
  page.on('request', sent => {
    if (sent.method() !== 'GET' && sent.url().includes('/api/planting-plans/')) writes.push(`${sent.method()} ${new URL(sent.url()).pathname}`);
  });
  await page.reload();
  const region = (id: number) => `crop-layout-region-${id}`;
  await expect.poll(async () => (await shapes(page, region(second.id))).length).toBe(1);
  expect(await read()).toMatchObject({ layout: null, plants_count: original.plants_count });
  const inspector = page.getByTestId('graphical-object-preview');
  return { field, bed, first, second, read, original, writes, region, inspector, make,
    editor: inspector.getByTestId('graphical-crop-layout-inspector') };
}

test('shows automatic strips on opening Graphic and promotes a dragged strip on the same plan', async ({ page, request }, info) => {
  const { first, second, read, original, make, region, inspector, editor } = await openAutomaticStrips(
    page, request, 'graphic-automatic-strips');
  const a = await canvasInteractionPoint(page, region(first.id));
  const b = await canvasInteractionPoint(page, region(second.id));
  await page.mouse.click(a.x, a.y);
  // The selection is the editor (#2671): no draft, Save or Cancel, and the first change is announced.
  await expect(editor).toBeVisible();
  await expect(inspector).toContainText('Automatisch angeordnet');
  await expect(inspector).toContainText('Die erste Änderung legt die Position fest.');
  await expect(inspector.getByRole('button', { name: /^(Pflanzmuster bearbeiten|Speichern|Abbrechen)$/ })).toHaveCount(0);
  await expect(page.getByTestId('graphical-crop-layout')).toHaveCount(0);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + (b.x - a.x) / 3, a.y + (b.y - a.y) / 3, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Number((await read()).layout?.y_m)).toBeGreaterThan(0);
  const saved = await read();
  expect(saved).toMatchObject({ plants_count: original.plants_count, area_usage_sqm: original.area_usage_sqm });
  await expect(inspector).not.toContainText('Automatisch angeordnet');
  await expect(inspector).not.toContainText('Die erste Änderung legt die Position fest.');
  await make(0.6);
  await page.reload();
  await expect.poll(async () => (await shapes(page, region(first.id))).length).toBe(1);
  expect((await read()).layout).toEqual(saved.layout);
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(async () => (await shapes(page, region(second.id))).length).toBe(1);
    await page.screenshot({ path: info.outputPath(`automatic-strips-${width}.png`), animations: 'disabled' });
  }
});

test('selects an automatic strip like a saved layout and writes nothing until it is changed (#2671)', async ({ page, request }, info) => {
  const { field, first, second, read, writes, region, inspector, editor } = await openAutomaticStrips(
    page, request, 'graphic-automatic-selection');
  const select = async (id: number) => {
    const point = await canvasInteractionPoint(page, region(id));
    await page.mouse.click(point.x, point.y);
  };
  await select(first.id);
  await expect(editor).toBeVisible();
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
  await expect.poll(() => transformerAnchorPoint(page, 'bottom-right')).not.toBeNull();

  // Another area replaces the selection: one outline, and the inspector describes that object.
  const parcel = await exposedPoint(page, `field-rect-${field.id}`);
  await page.mouse.click(parcel.x, parcel.y);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`field:${field.id}`]);
  await expect(inspector).toContainText('Musterparzelle');
  await expect(editor).toHaveCount(0);
  await expect.poll(() => transformerAnchorPoint(page, 'bottom-right')).toBeNull();

  // Another planting takes the selection with its own handles.
  await select(second.id);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${second.id}`]);
  await expect(inspector).toContainText('Streifenmöhre');
  await expect(inspector).toContainText('Automatisch angeordnet');
  await select(first.id);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);

  // Zooming keeps the selection; Escape and a click on empty canvas clear it.
  const empty = await emptyCanvasPoint(page);
  await page.mouse.move(empty.x, empty.y);
  for (let step = 0; step < 3; step++) await page.mouse.wheel(0, -120);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
  // The compact notice fits beside the selection at every layout, in the sidebar and in the phone sheet.
  for (const [width, height] of [[1440, 900], [1024, 900], [768, 900], [375, 800], [800, 375]]) {
    await setGraphicViewportSize(page, { width, height });
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
    await expect(inspector).toContainText('Die erste Änderung legt die Position fest.');
    await page.waitForTimeout(500);
    expect(await inspector.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath(`automatic-strip-selected-${width}x${height}.png`), animations: 'disabled' });
  }
  await setGraphicViewportSize(page, { width: 1440, height: 900 });
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
  const clear = await emptyCanvasPoint(page);
  await page.mouse.click(clear.x, clear.y);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([]);
  await expect(inspector).toHaveCount(0);
  await select(second.id);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${second.id}`]);
  await page.keyboard.press('Escape');
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([]);

  // Nothing was written, also across a reload.
  await select(first.id);
  await expect(editor).toBeVisible();
  await page.reload();
  await expect.poll(async () => (await shapes(page, region(second.id))).length).toBe(1);
  expect(writes).toEqual([]);
  expect((await read()).layout).toBeNull();
  expect((await read(second.id)).layout).toBeNull();
});

test('saves the first resize of an automatic strip once on the same plan, with Undo and Redo (#2671)', async ({ page, request }, info) => {
  const { first, read, original, writes, region, inspector, editor } = await openAutomaticStrips(
    page, request, 'graphic-automatic-resize');
  const point = await canvasInteractionPoint(page, region(first.id));
  await page.mouse.click(point.x, point.y);
  await expect(editor).toBeVisible();
  await expect(inspector).toContainText('Automatisch angeordnet');
  const values = editor.getByTestId('crop-layout-values');
  const valueCell = (key: string) => values.locator(`[data-value-key="${key}"] dd`);
  await expect(valueCell('plants')).toHaveText(String(original.plants_count));
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(() => transformerAnchorPoint(page, 'bottom-right')).not.toBeNull();
  const corner = (await transformerAnchorPoint(page, 'bottom-right'))!;
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x - corner.meter / 4, corner.y - corner.meter / 4, { steps: 8 });
  // The values follow the handle while it is held, and nothing is written yet.
  await expect(values.locator('[data-changed]').first()).toBeVisible();
  expect(writes).toEqual([]);
  await page.screenshot({ path: info.outputPath('automatic-resize-dragging.png'), animations: 'disabled' });
  await page.mouse.up();
  await expect.poll(async () => (await read()).layout).not.toBeNull();
  const resized = await read();
  expect(resized.plants_count).not.toBe(original.plants_count);
  expect(writes.filter(write => write.startsWith('POST') && write.endsWith('/layout-placement/'))).toHaveLength(2);
  // One checked write on the same plan: no second plan was created.
  expect(writes.filter(write => write === 'POST /api/planting-plans/')).toEqual([]);
  await expect(inspector).not.toContainText('Automatisch angeordnet');
  await expect(inspector).not.toContainText('Die erste Änderung legt die Position fest.');
  await expect(inspector.getByRole('button', { name: /^(Pflanzmuster bearbeiten|Speichern|Abbrechen)$/ })).toHaveCount(0);
  await expect(valueCell('plants')).toHaveText(String(resized.plants_count));

  // Undo returns to the automatic arrangement with the previous area and quantities; Redo restores the layout.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await read()).layout).toBeNull();
  expect(await read()).toMatchObject({ plants_count: original.plants_count, area_usage_sqm: original.area_usage_sqm });
  await expect(inspector).toContainText('Automatisch angeordnet');
  await expect(valueCell('plants')).toHaveText(String(original.plants_count));
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
  // The shortcut is ignored while the Undo's refresh is still running; the button shows when Redo is ready.
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(async () => (await read()).layout).not.toBeNull();
  expect(await read()).toMatchObject({ plants_count: resized.plants_count, layout: resized.layout });
  await expect(inspector).not.toContainText('Automatisch angeordnet');
  await expect(valueCell('plants')).toHaveText(String(resized.plants_count));
});

test('saves a pending typed value of an automatic strip when the selection moves on, never an invalid one (#2671)', async ({ page, request }) => {
  const { field, first, second, read, writes, region, inspector, editor } = await openAutomaticStrips(
    page, request, 'graphic-automatic-typed');
  const select = async (id: number) => {
    const point = await canvasInteractionPoint(page, region(id));
    await page.mouse.click(point.x, point.y);
  };
  const lengthField = () => editor.getByRole('textbox', { name: 'Länge (m)' });
  const openDimensions = async () => {
    await expect(editor).toBeVisible();
    if (!(await lengthField().isVisible())) await editor.getByRole('button', { name: 'Position und Maße' }).click();
  };

  // An invalid value (outside the bed) is not saved; the strip stays automatically arranged.
  await select(first.id);
  await openDimensions();
  await lengthField().fill('50');
  await expect(editor.getByRole('alert')).toBeVisible();
  const parcel = await exposedPoint(page, `field-rect-${field.id}`);
  await page.mouse.click(parcel.x, parcel.y);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`field:${field.id}`]);
  await expect(inspector).toContainText('Musterparzelle');
  await page.waitForTimeout(500);
  expect(writes).toEqual([]);
  expect((await read()).layout).toBeNull();
  await select(first.id);
  await expect(inspector).toContainText('Automatisch angeordnet');

  // A valid typed value is saved first when another object is selected.
  await openDimensions();
  const initial = Number(await lengthField().inputValue().then(value => value.replace(',', '.')));
  await lengthField().fill(String(initial - 0.5).replace('.', ','));
  expect(writes).toEqual([]);
  await select(second.id);
  await expect.poll(async () => Number((await read()).layout?.length_m)).toBeCloseTo(initial - 0.5, 2);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${second.id}`]);
  await expect(inspector).toContainText('Automatisch angeordnet');
  expect((await read(second.id)).layout).toBeNull();
  expect(writes.filter(write => write.endsWith('/layout-placement/') && write.startsWith('POST'))).toHaveLength(2);
});

test('restores the automatic arrangement after a rejected first change (#2671)', async ({ page, request }) => {
  const { first, read, original, region, inspector, editor } = await openAutomaticStrips(page, request, 'graphic-automatic-rejected');
  const point = await canvasInteractionPoint(page, region(first.id));
  await page.mouse.click(point.x, point.y);
  await expect(editor).toBeVisible();
  await editor.getByRole('button', { name: 'Position und Maße' }).click();
  const length = editor.getByRole('textbox', { name: 'Länge (m)' });
  const initial = await length.inputValue();
  const placementPath = `**/api/planting-plans/${first.id}/layout-placement/`;
  await page.route(placementPath, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 400, json: {} }) : route.fallback());
  const rejected = page.waitForResponse(response => response.url().endsWith(`/api/planting-plans/${first.id}/layout-placement/`)
    && response.request().method() === 'POST');
  await length.fill('1');
  await length.press('Enter');
  expect((await rejected).status()).toBe(400);
  await expect(editor.getByRole('alert')).toContainText(
    'Speichern fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
  );
  await expect(length).toHaveValue(initial);
  await expect(inspector).toContainText('Automatisch angeordnet');
  expect(await read()).toMatchObject({ layout: null, plants_count: original.plants_count });
  // The same plan can still be changed once the write is accepted.
  await page.unroute(placementPath);
  await length.fill('1');
  await length.press('Enter');
  await expect.poll(async () => Number((await read()).layout?.length_m)).toBe(1);
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await expect(inspector).not.toContainText('Automatisch angeordnet');
});

test('edits an automatic strip chosen from the bed menu by keyboard (#2671)', async ({ page, request }) => {
  const { bed, first, read, writes, inspector, editor } = await openAutomaticStrips(page, request, 'graphic-automatic-keyboard');
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Streifenbeet' });
  await expect(menu.getByRole('menuitem', { name: /^Anordnung von „Streifenmöhre/ })).toHaveCount(2);
  await expect(menu.getByRole('menuitem', { name: 'Pflanzmuster bearbeiten' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: new RegExp(`Anbauplan ${first.id}“`) }).press('Enter');
  await expect(editor).toBeVisible();
  await expect(inspector).toContainText('Automatisch angeordnet');
  expect(writes).toEqual([]);
  await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
  // The command moves the focus to the strip's first field once the menu has closed; pressing the
  // disclosure earlier would lose that focus move's race and leave the section collapsed.
  await expect(editor.getByRole('checkbox', { name: 'Reihen festlegen' })).toBeFocused();
  await editor.getByRole('button', { name: 'Position und Maße' }).press('Enter');
  const length = editor.getByRole('textbox', { name: 'Länge (m)' });
  await expect(length).toBeVisible();
  await length.fill('1,5');
  await length.press('Enter');
  await expect.poll(async () => Number((await read()).layout?.length_m)).toBe(1.5);
  await expect(inspector).not.toContainText('Automatisch angeordnet');
});

test('moves a selected automatic strip with the arrow keys and saves on release (#2671)', async ({ page, request }) => {
  const { first, read, original, writes, region, inspector, editor } = await openAutomaticStrips(page, request, 'graphic-automatic-nudge');
  const point = await canvasInteractionPoint(page, region(first.id));
  await page.mouse.click(point.x, point.y);
  await expect(editor).toBeVisible();
  await expect(inspector).toContainText('Automatisch angeordnet');
  // The strip spans its bed's width and the bed runs left to right on screen; the strip lies at the bed's far end.
  await page.keyboard.down('ArrowLeft');
  await page.keyboard.up('ArrowLeft');
  await expect.poll(async () => (await read()).layout).not.toBeNull();
  const moved = await read();
  expect(moved).toMatchObject({ plants_count: original.plants_count, area_usage_sqm: original.area_usage_sqm });
  expect(writes.filter(write => write === 'POST /api/planting-plans/')).toEqual([]);
  await expect(inspector).not.toContainText('Automatisch angeordnet');
});

test.describe('automatic strips on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test('selects a tapped automatic strip in the bottom sheet and saves its typed value when another object is tapped (#2671)', async ({
    page, request,
  }, info) => {
    const { field, first, read, writes, region, inspector, editor } = await openAutomaticStrips(
      page, request, 'graphic-automatic-phone', { width: 375, height: 700 });
    const point = await canvasInteractionPoint(page, region(first.id));
    await page.touchscreen.tap(point.x, point.y);
    await expect(editor).toBeVisible();
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${first.id}`]);
    await expect(inspector).toContainText('Automatisch angeordnet');
    await expect(inspector).toContainText('Die erste Änderung legt die Position fest.');
    await expect(inspector.getByRole('button', { name: /^(Pflanzmuster bearbeiten|Speichern|Abbrechen)$/ })).toHaveCount(0);
    expect(writes).toEqual([]);
    await page.waitForTimeout(600);
    await page.screenshot({ path: info.outputPath('automatic-strip-phone-375.png'), animations: 'disabled' });
    await editor.getByRole('button', { name: 'Position und Maße' }).click();
    const length = editor.getByRole('textbox', { name: 'Länge (m)' });
    await expect(length).toBeVisible();
    await length.fill('1,5');
    const parcel = await exposedPoint(page, `field-rect-${field.id}`);
    await page.touchscreen.tap(parcel.x, parcel.y);
    await expect.poll(async () => Number((await read()).layout?.length_m)).toBe(1.5);
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`field:${field.id}`]);
    await expect(inspector).toContainText('Musterparzelle');
    await expect(inspector).not.toContainText('Automatisch angeordnet');
  });
});

const bedCapacityState = (page: Page, bedId: number) => page.evaluate(id => {
  const stage = (window as unknown as { Konva?: { stages: import('konva').default.Stage[] } }).Konva?.stages
    .find(item => item.container().isConnected);
  const testId = (name: string) => (node: import('konva').default.Node) => node.getAttr('data-testid') === name;
  return {
    capacity: stage?.find(testId(`bed-rect-${id}`))[0]?.getAttr('data-capacity') ?? null,
    marker: stage?.find(testId(`bed-capacity-warning-${id}`)).length ?? 0,
  };
}, bedId);

test('tells a genuine bed over-allocation from a permitted harvest overlap and a fragmented strip (#2313)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { field, season } = await openPlacedLayoutGroup(page, request, 'graphic-bed-capacity');
  const year = new Date().getFullYear();
  const projectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
  // A follow-up may start the day after the predecessor's harvest start.
  await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { succession_min_days_after_harvest_start: 0 });
  // Dated from the season start, so the recorded 6 m² apply on the Graphic's January date.
  const { location } = await apiRequest<{ location: number }>(page, 'GET', `/fields/${field.id}/`);
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Kapazitätsparzelle', location, length_m: 8, width_m: 8,
  }, season.id);
  const createBed = (name: string) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name, field: parcel.id, length_m: 5, width_m: 1.2,
  }, season.id);
  const overfull = await createBed('Überbelegtes Beet');
  const succession = await createBed('Folgebeet');
  const fragmented = await createBed('Geteiltes Beet');
  const createCrop = (name: string, days: Record<string, number>) => apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name, cultivation_type: 'direct_sowing', row_spacing_m: 0.25, distance_within_row_m: 0.1, ...days,
  });
  const main = await createCrop('Kapazitätsmöhre', { growth_duration_days: 100 });
  const early = await createCrop('Frühsalat', { growth_duration_days: 7, harvest_duration_days: 30 });
  const plan = (bed: number, crop: number, area: number, day: string, layout?: Record<string, unknown>) =>
    apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed, crop, planting_date: `${year}-01-${day}`, cultivation_type: 'direct_sowing',
      area_usage_sqm: area, ...(layout && { layout }),
    });
  // Synthetic legacy data: two concurrent firm 4 m² plans on 6 m².
  const tooMuch = [await plan(overfull.id, main.id, 4, '02'), await plan(overfull.id, main.id, 4, '05')];
  // Harvest from 9 January: firm until 8 January, then soft until the harvest end.
  await plan(succession.id, early.id, 6, '02');
  await plan(succession.id, main.id, 6, '10');
  await plan(fragmented.id, main.id, 1.2, '02', { kind: 'area', x_m: 0, y_m: 2, width_m: 1.2, length_m: 1 });
  const split = await plan(fragmented.id, main.id, 3.6, '02');
  type Snapshot = { id: number; updated_at: string; layout: unknown; area_usage_sqm: string; planting_date: string };
  const snapshot = () => apiRequest<Snapshot[] | { results: Snapshot[] }>(page, 'GET', '/planting-plans/')
    .then(body => (Array.isArray(body) ? body : body.results)
      .map(({ id, updated_at, layout, area_usage_sqm, planting_date }) => ({ id, updated_at, layout, area_usage_sqm, planting_date }))
      .sort((a, b) => a.id - b.id));
  const before = await snapshot();
  const writes: string[] = [];
  page.on('request', item => {
    if (item.method() !== 'GET' && /\/api\/(planting-plans|locations|fields|beds|projects)\//.test(item.url())) writes.push(item.url());
  });
  await page.reload();
  await expect.poll(() => bedCapacityState(page, overfull.id)).toEqual({ capacity: 'overAllocated', marker: 1 });
  expect(await bedCapacityState(page, succession.id)).toEqual({ capacity: 'succession', marker: 0 });
  expect(await bedCapacityState(page, fragmented.id)).toEqual({ capacity: null, marker: 0 });
  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  const warning = 'Beet überbelegt (5.1.2026 bis 11.4.2026): 8 m² geplant, 6 m² verfügbar, 2 m² zu viel.'
    .replaceAll('2026', String(year));
  await expect.poll(async () => (await target(overfull.id).getAttribute('aria-description'))?.startsWith(warning))
    .toBe(true);
  await expect(target(succession.id)).not.toHaveAttribute('aria-description', /überbelegt|Ernteüberlappung/);

  const preview = page.getByTestId('graphical-object-preview');
  const summary = preview.getByTestId('bed-capacity-summary');
  await target(overfull.id).press('Enter');
  await expect(summary).toHaveText(warning);
  await expect(summary).toHaveClass(/MuiAlert-colorWarning/);
  await expect(preview.getByText('Nicht automatisch angeordnet')).toHaveCount(tooMuch.length);
  await expect(preview.getByText(/überbelegt/)).toHaveCount(1);
  // The inspector moves between the wide sidebar (aside) and the compact sheet (section) on resize;
  // waiting for it in its new container avoids touching the copy that is being replaced.
  const settledSummary = async (container: 'aside' | 'section') => {
    const placed = page.locator(`${container}[data-graphical-sidebar]`).getByTestId('bed-capacity-summary');
    await expect(placed).toBeVisible();
    await placed.scrollIntoViewIfNeeded();
    await expect(placed).toBeInViewport();
    return placed;
  };
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 800 });
    const box = await (await settledSummary(width > 900 ? 'aside' : 'section')).boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width + 0.5).toBe(true);
    const rows = preview.getByRole('listitem').filter({ hasText: 'Kapazitätsmöhre' });
    for (const row of await rows.all()) {
      expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    await page.screenshot({ path: info.outputPath(`bed-capacity-overfull-${width}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 812, height: 375 });
  await settledSummary('section');
  await page.screenshot({ path: info.outputPath('bed-capacity-overfull-landscape.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Escape');

  await target(succession.id).press('Enter');
  await expect(summary).toHaveText(`Erlaubte Ernteüberlappung (10.1.${year} bis 8.2.${year}): nominell 12 von 6 m².`);
  await expect(summary).toHaveClass(/MuiAlert-colorInfo/);
  await page.keyboard.press('Escape');
  await target(fragmented.id).press('Enter');
  await expect(summary).toHaveCount(0);
  const splitRow = preview.getByRole('listitem').filter({ hasText: 'Die Fläche reicht, aber kein durchgehender Streifen ist frei.' });
  await expect(splitRow).toHaveCount(1);
  await expect(splitRow.getByRole('button', { name: 'Pflanzmuster bearbeiten' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('bed-capacity-fragmented-1440.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');

  // Layer and date changes: Tasks hide the crop status, a later date has none.
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect.poll(() => bedCapacityState(page, overfull.id)).toEqual({ capacity: null, marker: 0 });
  await selectGraphicDisplay(page, 'Kulturen');
  await page.keyboard.press('Escape');
  await expect.poll(() => bedCapacityState(page, overfull.id)).toEqual({ capacity: 'overAllocated', marker: 1 });
  await page.clock.setFixedTime(new Date(year, 6, 15, 12));
  await page.reload();
  await expect(page.locator(`[data-graphical-object-target="bed:${overfull.id}"]`)).toBeAttached();
  await expect.poll(() => bedCapacityState(page, overfull.id)).toEqual({ capacity: null, marker: 0 });
  expect(await bedCapacityState(page, succession.id)).toEqual({ capacity: null, marker: 0 });
  expect(writes).toEqual([]);
  expect(await snapshot()).toEqual(before);
  expect(split.id).toBeGreaterThan(0);
});

test('places the exact existing area and numeric row plans from details and bed preview', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 800, height: 375 });
  await loginWithDeterministicProject(page, request, 'graphic-place-existing-layout', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Platzierungshof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Platzierungsparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Platzierungsbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Platzierungsmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 50,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const planData = {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
  };
  type Plan = { id: number; layout: { kind: string } | null; plants_count: number; area_usage_sqm: string; notes: string };
  const areaPlan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    ...planData, area_usage_sqm: '1.50', notes: 'Bestehende Notiz',
  });
  const rowPlan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    ...planData, planting_date: `${year}-03-01`, area_usage_sqm: '2.00', row_count: 10, row_length_m: '2.700',
  });
  const getPlan = (id: number) => apiRequest<Plan>(page, 'GET', `/planting-plans/${id}/`);

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto(`/app/planting-plans/${areaPlan.id}`);
  const detailsLink = page.getByRole('link', { name: 'Pflanzmuster bearbeiten', exact: true });
  await detailsLink.click();
  // An automatically arranged plan drawn at the shown date is selected and edited in the inspector, like a saved one (#2671).
  const editor = page.getByTestId('graphical-crop-layout');
  const automatic = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  await expect(automatic).toBeVisible();
  await expect(offsetFields(automatic)).toHaveCount(0);
  await expectGraphicDisplayMode(page, 'Kulturen & Aufgaben');
  await expect(automatic.getByRole('textbox', { name: 'Länge (m)' })).toBeHidden();
  await automatic.getByRole('button', { name: 'Position und Maße' }).click();
  await expect(automatic.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('1,25');
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${areaPlan.id}`)).length).toBe(1);
  await expect.poll(async () => {
    const [region] = await shapes(page, `crop-layout-region-${areaPlan.id}`);
    const canvas = await page.locator('.konvajs-content').boundingBox();
    return Boolean(region && canvas && region.y >= 0 && region.y + region.height <= canvas.height);
  }).toBe(true);
  expect((await getPlan(areaPlan.id)).layout).toBeNull();
  await page.goto(`/app/planting-plans/${areaPlan.id}`);
  await detailsLink.click();
  await automatic.getByRole('button', { name: 'Position und Maße' }).click();
  await automatic.getByRole('textbox', { name: 'Y (m)' }).fill('0,1');
  await automatic.getByRole('textbox', { name: 'Y (m)' }).press('Enter');
  await expect.poll(async () => (await getPlan(areaPlan.id)).layout?.kind).toBe('area');
  expect(await getPlan(areaPlan.id)).toMatchObject({
    id: areaPlan.id, layout: { kind: 'area' }, area_usage_sqm: '1.50', plants_count: areaPlan.plants_count,
    notes: 'Bestehende Notiz',
  });

  await selectGraphicDisplay(page, 'Kulturen');
  await page.keyboard.press('Escape');
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Grafisch platzieren', exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(offsetFields(editor)).toHaveCount(0);
  // Placing shows how the plan's values change before Save, which commits without a second dialog (#2348).
  await expect(editor.getByTestId('crop-layout-values').locator('[data-value-key="plants"] dd')).toHaveText('670 → 300');
  expect((await getPlan(rowPlan.id)).layout).toBeNull();
  await editor.getByRole('button', { name: 'Speichern' }).click();
  await expect(editor).toBeHidden();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectGraphicDisplayMode(page, 'Kulturen');
  expect(await getPlan(rowPlan.id)).toMatchObject({ id: rowPlan.id, layout: { kind: 'rows' }, plants_count: 300 });
  const plans = await apiRequest<{ results: Plan[] }>(page, 'GET', `/planting-plans/?bed=${bed.id}`);
  expect(plans.results.map(plan => plan.id).sort()).toEqual([areaPlan.id, rowPlan.id].sort());
  // A layout outside the shown date opens its editor, compact below the canvas. Neither resizing the
  // viewport nor opening the sheet commits its localized field draft.
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`/app/fields-beds?cropLayoutPlan=${areaPlan.id}&locationId=${location.id}`);
  await expect(page.getByText('im aktiven Projekt nicht verfügbar')).toHaveCount(0);
  const disclosure = editor.getByRole('button', { name: 'Platzierungsmöhre', exact: true });
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  const areaBefore = await getPlan(areaPlan.id);
  const areaLength = editor.getByRole('textbox', { name: 'Länge (m)' });
  await expect(areaLength).toBeHidden();
  await expect(editor.getByRole('status')).toContainText('Pflanzen');
  await expect.poll(async () => {
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    return canvas.height > 400 && canvas.y + canvas.height <= (await editor.boundingBox())!.y + 1;
  }).toBe(true);
  await disclosure.press('Enter');
  await editor.getByRole('button', { name: 'Position und Maße' }).click();
  await areaLength.fill('0,8');
  await disclosure.press('Enter');
  await page.setViewportSize({ width: 800, height: 375 });
  await expect(areaLength).toBeHidden();
  await disclosure.press('Enter');
  await expect(areaLength).toHaveValue('0,8');
  await editor.getByRole('button', { name: 'Abbrechen' }).click();
  expect((await getPlan(areaPlan.id)).layout).toEqual(areaBefore.layout);

  // A layout drawn at the shown date opens selected and is edited in the inspector's sheet (#2349).
  // Resizing the viewport keeps a typed value unsaved; Escape drops it.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto(`/app/fields-beds?cropLayoutPlan=${rowPlan.id}&locationId=${location.id}`);
  const direct = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  const rowBefore = await getPlan(rowPlan.id);
  const rowLength = direct.getByRole('textbox', { name: 'Länge (m)' });
  await expect(direct.getByTestId('crop-layout-values')).toContainText('Pflanzen');
  await expect(rowLength).toBeHidden();
  await expect.poll(async () => (await page.locator('.konvajs-content').boundingBox())!.height).toBeGreaterThan(300);
  await page.screenshot({ path: info.outputPath('direct-phone.png'), animations: 'disabled' });
  await direct.getByRole('button', { name: 'Position und Maße' }).click();
  await rowLength.fill('0,8');
  await page.setViewportSize({ width: 800, height: 375 });
  await expect(rowLength).toHaveValue('0,8');
  await page.screenshot({ path: info.outputPath('direct-phone-landscape.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(rowLength).toHaveValue('0,8');
  await rowLength.press('Escape');
  await expect(rowLength).not.toHaveValue('0,8');
  expect((await getPlan(rowPlan.id)).layout).toEqual(rowBefore.layout);
});

test('draws a generated row layout at its spacing in both crop views', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-layouts', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Reihenmöhre', variety: 'Nantaise', cultivation_type: 'direct_sowing', growth_duration_days: 300,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const plan = await apiRequest<{ id: number; plants_count: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 0.8 },
  });
  expect(plan.plants_count).toBe(80);

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await expect.poll(async () => (await shapes(page, `crop-layout-row-${plan.id}`)).length).toBe(4);
  const [region] = await shapes(page, `crop-layout-region-${plan.id}`);
  expect(region.kind).toBe('rows');
  const rows = await shapes(page, `crop-layout-row-${plan.id}`);
  // Four rows 25 cm apart across a 1.2 m wide bed, each 20 plants × 4 cm = 0.8 m long.
  const across = rows.map(row => (row.width > row.height ? row.y : row.x)).sort((a, b) => a - b);
  const gaps = across.slice(1).map((value, index) => value - across[index]);
  expect(Math.min(...gaps)).toBeGreaterThan(1);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1);

  expect((await shapes(page, `crop-layout-region-${plan.id}`))[0].urgency).toBeUndefined();
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`))[0]?.urgency).toBe('overdue');
  expect(await shapes(page, `crop-layout-row-${plan.id}`)).toHaveLength(4);
  await expect(page.getByRole('menu')).toHaveCount(0);
  const centre = await canvasInteractionPoint(page, `crop-layout-region-${plan.id}`);
  await page.mouse.move(centre.x, centre.y);
  for (let step = 0; step < 32 && !(await proceduralPoints(page, plan.id)); step += 1) {
    const before = await graphicZoom(page);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => graphicZoom(page)).not.toBe(before);
  }
  for (const mode of ['Kulturen', 'Kulturen & Aufgaben']) {
    await selectGraphicDisplay(page, mode);
    await expect.poll(async () => (await proceduralPoints(page, plan.id))?.points.length).toBe(80);
    await expect.poll(() => cropLayoutNames(page, plan.id)).toEqual(['Reihenmöhre (Nantaise)']);
  }
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect.poll(() => proceduralPoints(page, plan.id)).toBeNull();
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`))[0]?.urgency).toBe('overdue');
  expect(await shapes(page, `crop-layout-row-${plan.id}`)).toHaveLength(0);
  await whileTasksRefresh(page, async () => {
    expect((await shapes(page, `crop-layout-region-${plan.id}`))[0]?.urgency).toBe('overdue');
  });
});

/**
 * Each crop label's text and the lines Konva actually draws, where one complete line means nothing was
 * cut, and whether it covers a bed name (#2347).
 */
const renderedCropLabels = (page: Page) => page.evaluate(() => {
  const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
    .find(item => item.container().isConnected);
  const texts = stage?.find<import('konva').default.Text>('Text') ?? [];
  const withPrefix = (prefix: string) => texts.filter(node => String(node.getAttr('data-testid') ?? '').startsWith(prefix));
  const bedNames = withPrefix('bed-label-').map(node => node.getClientRect());
  return withPrefix('crop-layout-label-').map(node => {
    const box = node.getClientRect();
    return {
      id: Number(String(node.getAttr('data-testid')).slice('crop-layout-label-'.length)),
      text: node.text(),
      lines: (node as unknown as { textArr: { text: string }[] }).textArr.map(line => line.text),
      coversBedName: bedNames.some(name => name.x < box.x + box.width && box.x < name.x + name.width
        && name.y < box.y + box.height && box.y < name.y + name.height),
    };
  });
});

test('hides crop labels at overview zoom and shows only complete names as space allows (#2347)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-label-visibility', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  // A small garden on a large site: the fitted overview leaves its layouts only a few pixels wide.
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Etikettenhof', width_m: 80, length_m: 50,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Etikettenparzelle', location: location.id, length_m: 6, width_m: 5,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Etikettenbeet', field: field.id, length_m: 3, width_m: 3.6,
  });
  // The parcel sits in the middle of the site, at 18 world pixels per metre.
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 37 * 18, y: 22 * 18 }], bed_layouts: [],
  });
  const names = [
    ['Karotte', 'Nantaise'], ['Salat', 'Maikönig'], ['Rote Rübe', 'Tondo di Chioggia'],
  ] as const;
  const plans = new Map<number, readonly [string, string]>();
  for (const [index, [name, variety]] of names.entries()) {
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name, variety, cultivation_type: 'direct_sowing', growth_duration_days: 300,
      row_spacing_m: 0.3, distance_within_row_m: 0.1,
    });
    // Three neighbouring layouts, 1.2 m wide each.
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
      layout: { kind: 'rows', x_m: index * 1.2, y_m: 0, width_m: 1.2, length_m: 2.5 },
    });
    plans.set(plan.id, [`${name} (${variety})`, name]);
  }

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Etikettenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await expect.poll(async () => (await shapes(page, 'crop-layout-region-')).length).toBe(3);
  await expect.poll(() => renderedCropLabels(page)).toEqual([]);

  const beetroot = [...plans].find(([, [, name]]) => name === 'Rote Rübe')![0];
  const seen = new Map<number, Set<string>>([...plans.keys()].map(id => [id, new Set()]));
  const complete = () => [...plans].every(([id, [full]]) => seen.get(id)!.has(full));
  for (let step = 0; step < 40 && !complete(); step += 1) {
    // Zoom in around the beetroot layout, aiming at it again after every step.
    const centre = await canvasInteractionPoint(page, `crop-layout-region-${beetroot}`);
    await page.mouse.move(centre.x, centre.y);
    const before = await graphicZoom(page);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => graphicZoom(page)).not.toBe(before);
    await page.waitForTimeout(50);
    for (const label of await renderedCropLabels(page)) {
      // Only the full name or the crop alone, always drawn whole on one line.
      expect(plans.get(label.id)).toContain(label.text);
      expect(label.lines).toEqual([label.text]);
      expect(label.coversBedName).toBe(false);
      seen.get(label.id)!.add(label.text);
    }
  }
  expect(complete()).toBe(true);
  await page.screenshot({ path: info.outputPath('crop-labels-complete.png'), animations: 'disabled' });
  // The long beetroot name first appears as the crop alone before the variety has room.
  expect([...seen.get(beetroot)!]).toEqual(['Rote Rübe', 'Rote Rübe (Tondo di Chioggia)']);
  expect(await shapes(page, 'crop-layout-region-')).toHaveLength(3);

  for (let step = 0; step < 40 && (await renderedCropLabels(page)).length; step += 1) {
    const before = await graphicZoom(page);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => graphicZoom(page)).not.toBe(before);
  }
  await expect.poll(() => renderedCropLabels(page)).toEqual([]);
  expect(await shapes(page, 'crop-layout-region-')).toHaveLength(3);
});

test('keeps crop labels complete and collision-free in English, selected, phone, fullscreen and read-only views (#2426)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-labels-2426', { loginAsAdmin: true, languageCode: 'en' });
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'en' });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Label Yard', width_m: 80, length_m: 50,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Label Plot', location: location.id, length_m: 6, width_m: 5,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Label Bed', field: field.id, length_m: 3, width_m: 2.4,
  });
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 37 * 18, y: 22 * 18 }], bed_layouts: [],
  });
  const plans = new Map<number, readonly [string, string]>();
  for (const [index, [name, variety]] of ([['Carrot', 'Nantaise'], ['Beetroot', 'Tondo di Chioggia']] as const).entries()) {
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name, variety, cultivation_type: 'direct_sowing', growth_duration_days: 300,
      row_spacing_m: 0.3, distance_within_row_m: 0.1,
    });
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
      layout: { kind: 'rows', x_m: index * 1.2, y_m: 0, width_m: 1.2, length_m: 2.5 },
    });
    plans.set(plan.id, [`${name} (${variety})`, name]);
  }
  const assertLabelsValid = async () => {
    for (const label of await renderedCropLabels(page)) {
      expect(plans.get(label.id)).toContain(label.text);
      expect(label.lines).toEqual([label.text]);
      expect(label.coversBedName).toBe(false);
    }
  };

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/graphic-planning');
  await page.getByRole('combobox', { name: /^Location(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Label Yard', exact: true }).click();
  await page.getByRole('button', { name: /^Layers · / }).press('Enter');
  await page.getByRole('menuitemradio', { name: 'Crops', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Layers · Crops' })).toBeVisible();
  await expect.poll(async () => (await shapes(page, 'crop-layout-region-')).length).toBe(2);
  await expect.poll(() => renderedCropLabels(page)).toEqual([]);

  const beetroot = [...plans].find(([, [, name]]) => name === 'Beetroot')![0];
  const seen = new Set<string>();
  for (let step = 0; step < 40 && !seen.has('Beetroot (Tondo di Chioggia)'); step += 1) {
    const centre = await canvasInteractionPoint(page, `crop-layout-region-${beetroot}`);
    await page.mouse.move(centre.x, centre.y);
    const before = await graphicZoom(page);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => graphicZoom(page)).not.toBe(before);
    await page.waitForTimeout(50);
    await assertLabelsValid();
    const current = (await renderedCropLabels(page)).find(label => label.id === beetroot);
    if (current) seen.add(current.text);
  }
  expect([...seen]).toEqual(['Beetroot', 'Beetroot (Tondo di Chioggia)']);

  // Selected layout keeps its full name in the toolbar and never forces overlap or clipping.
  const beetrootCentre = await canvasInteractionPoint(page, `crop-layout-region-${beetroot}`);
  await page.mouse.click(beetrootCentre.x, beetrootCentre.y);
  await expect(page.getByTestId('graphical-object-preview')).toContainText('Beetroot (Tondo di Chioggia)');
  await assertLabelsValid();

  // Fullscreen and representative phone viewport keep labels whole and collision-free.
  await activateCanvasTool(page, 'Enter fullscreen', 'mouse');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await assertLabelsValid();
  await activateCanvasTool(page, 'Exit fullscreen', 'mouse');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);

  await page.setViewportSize({ width: 375, height: 812 });
  await assertLabelsValid();

  // Read-only view hides edit controls and preserves the same label visibility contract.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/auth/me/', async route => {
    const response = await route.fetch();
    const user = await response.json();
    const memberships = user.memberships.map((membership: { project_id: number }) => ({ ...membership, project_id: -1 }));
    await route.fulfill({ response, json: { ...user, memberships } });
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Edit areas' })).toHaveCount(0);
  await expect.poll(async () => (await shapes(page, 'crop-layout-region-')).length).toBe(2);
  await assertLabelsValid();
});

function proceduralPoints(page: Page, planId: number) {
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
      .find(item => item.container().isConnected);
    const shape = stage?.find<import('konva').default.Shape>('Shape')
      .find(item => item.getAttr('data-testid') === `crop-layout-points-${id}`);
    if (!shape) return null;
    const points: { x: number; y: number }[] = [];
    const transform = shape.getAbsoluteTransform();
    // Read the same drawing commands the non-listening shape emits to the canvas.
    const context = {
      beginPath() {}, moveTo() {}, fillShape() {},
      arc(x: number, y: number) { points.push(transform.point({ x, y })); },
    };
    shape.sceneFunc()(context as unknown as import('konva').default.Context, shape);
    return { points, listening: shape.listening() };
  }, planId);
}

test('zooms between footprint, row lines and visible planned plant centres', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-planned-row-centres', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Punktgarten', length_m: 120, width_m: 60,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Punktparzelle', location: location.id, length_m: 42, width_m: 8,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Punktbeet', field: field.id, length_m: 24, width_m: 1.4,
  });
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [{ field: field.id, x: 450, y: 700 }],
    bed_layouts: [],
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Punktmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 300,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const planPath = '/planting-plans/';
  const plan = await apiRequest<{ id: number; plants_count: number }>(page, 'POST', planPath, {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0.1, y_m: 1, width_m: 0.75, length_m: 20 },
  });
  expect(plan.plants_count).toBe(1500);
  const readPlan = () => apiRequest<{ layout: unknown; plants_count: number; individual_positions: unknown[] }>(
    page, 'GET', `${planPath}${plan.id}/`,
  );
  const initial = await readPlan();
  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Punktgarten', exact: true }).click();
  // Collapse the sidebar so the drawing keeps the width these zoom levels were measured with (#1993).
  await page.getByTestId('graphical-sidebar-toggle').click();
  await expect(page.getByTestId('graphical-sidebar')).toHaveAttribute('data-expanded', 'false');
  await selectGraphicDisplay(page, 'Kulturen');
  await page.keyboard.press('Escape');
  const regionId = `crop-layout-region-${plan.id}`;
  const lines = () => shapes(page, `crop-layout-row-${plan.id}`);
  const points = () => proceduralPoints(page, plan.id);
  const canvas = page.locator('.konvajs-content');
  const level = async () => await points() ? 'points' : (await lines()).length ? 'lines' : 'footprint';
  const scale = () => page.evaluate(() => (window as unknown as { Konva: { stages: import('konva').default.Stage[] } })
    .Konva.stages.find(stage => stage.container().isConnected)!.scaleX());
  const writes: string[] = [];
  page.on('request', item => {
    if (item.method() !== 'GET' && item.url().includes(planPath)) writes.push(item.method());
  });

  await expect.poll(async () => (await shapes(page, regionId)).length).toBe(1);
  expect(await level()).toBe('footprint');
  const pointAtCrop = async () => {
    await expect(page.getByRole('menu')).toHaveCount(0);
    const centre = await canvasInteractionPoint(page, regionId);
    await page.mouse.move(centre.x, centre.y);
  };
  const zoomTo = async (target: string, delta: number) => {
    for (let step = 0; step < 32 && await level() !== target; step += 1) {
      const currentScale = await scale();
      if (delta < 0) await page.mouse.wheel(0, delta);
      else await activateCanvasTool(page, 'Herauszoomen');
      await expect.poll(scale).not.toBe(currentScale);
    }
    expect(await level()).toBe(target);
  };
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect.poll(level).toBe('footprint');
  await pointAtCrop();
  await zoomTo('lines', -100);
  await expect.poll(() => cropLayoutNames(page, plan.id)).toEqual(['Punktmöhre']);
  await selectGraphicDisplay(page, 'Kulturen');
  await expect.poll(level).toBe('lines');
  await pointAtCrop();
  expect(await lines()).toHaveLength(3);
  await zoomTo('points', -100);
  expect(await lines()).toHaveLength(0);
  await expect.poll(() => cropLayoutNames(page, plan.id)).toEqual(['Punktmöhre']);
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect.poll(level).toBe('points');
  await expect.poll(() => cropLayoutNames(page, plan.id)).toEqual(['Punktmöhre']);
  const drawing = (await points())!;
  expect(drawing.listening).toBe(false);
  expect(drawing.points.length).toBeGreaterThan(30);
  expect(drawing.points.length).toBeLessThan(1500);
  const orderedRows = [...new Set(drawing.points.map(point => point.y.toFixed(5)))].map(Number).sort((a, b) => a - b);
  expect(orderedRows).toHaveLength(3);
  const [region] = await shapes(page, regionId);
  const pxPerMetre = (region.width - 1.5) / 20;
  expect(orderedRows[1] - orderedRows[0]).toBeCloseTo(0.25 * pxPerMetre, 3);
  const firstGap = Math.abs(drawing.points[1].x - drawing.points[0].x);
  expect(firstGap).toBeCloseTo(0.04 * pxPerMetre, 3);

  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await points())?.points).not.toEqual(drawing.points);
  const panned = (await points())!.points;
  expect(Math.abs(panned[1].x - panned[0].x)).toBeCloseTo(firstGap, 5);
  expect(panned.length).toBeLessThan(1500);
  await page.screenshot({ path: info.outputPath('planned-centres-close.png'), animations: 'disabled' });
  const box = (await canvas.boundingBox())!;
  const point = panned.find(({ x, y }) => Math.abs(x - box.width / 2) < firstGap
    && y > 45 && y < box.height - 65)!;
  await page.mouse.click(box.x + point.x, box.y + point.y);
  const inspector = page.getByRole('region', { name: 'Punktmöhre', exact: true });
  // A selection keeps the sidebar collapsed; expanding it shows the selection's inspector.
  await expect(page.getByTestId('graphical-object-preview')).toHaveCount(1);
  await expect(inspector).toBeHidden();
  await page.getByTestId('graphical-sidebar-toggle').click();
  await expect(inspector).toBeVisible();
  // The inspector edits the selected layout directly (#2349); typed values only preview.
  const toolbar = inspector.getByTestId('graphical-crop-layout-inspector');
  const plantsValue = toolbar.getByTestId('crop-layout-values').locator('[data-value-key="plants"] dd');
  await expect(plantsValue).toHaveText('1.500');
  await expectGraphicDisplayMode(page, 'Kulturen & Aufgaben');
  await expect.poll(() => cropLayoutNames(page, plan.id)).toEqual(['Punktmöhre']);
  await toolbar.getByRole('textbox', { name: 'Pflanzabstand (m)' }).fill('0,08');
  await expect(plantsValue).toHaveText('1.500 → 750');
  await expect.poll(async () => {
    const [first, second] = (await points())?.points ?? [];
    return first && second ? Math.abs(second.x - first.x) : 0;
  }).toBeCloseTo(2 * firstGap, 4);
  await toolbar.getByRole('button', { name: 'Position und Maße' }).click();
  await toolbar.getByRole('textbox', { name: 'Länge (m)' }).fill('10');
  await expect(plantsValue).toHaveText('1.500 → 375');
  const margin = toolbar.getByRole('textbox', { name: 'Randabstand (m, optional)' });
  await margin.fill('0,5');
  await expect.poll(points).toBeNull();
  await margin.press('Escape');
  await expect(plantsValue).toHaveText('1.500');
  expect(await readPlan()).toMatchObject({
    layout: initial.layout, plants_count: 1500, individual_positions: initial.individual_positions,
  });

  for (const mode of ['Kulturen', 'Kulturen & Aufgaben', 'Aufgaben']) {
    await selectGraphicDisplay(page, mode);
    await expect.poll(level).toBe(mode === 'Aufgaben' ? 'footprint' : 'points');
    await page.keyboard.press('Escape');
  }
  await selectGraphicDisplay(page, 'Kulturen');
  await page.keyboard.press('Escape');
  await expect.poll(level).toBe('points');
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await expect.poll(async () => {
    const [first, second] = (await points())?.points ?? [];
    return first && second ? Math.abs(second.y - first.y) : 0;
  }).toBeCloseTo(firstGap, 4);
  await activateCanvasTool(page, 'Ansicht um 90° nach links drehen');
  await expect.poll(level).toBe('points');

  const stageWidth = () => page.locator('.konvajs-content').evaluate(canvas => canvas.clientWidth);
  const desktopStageWidth = await stageWidth();
  await page.setViewportSize({ width: 375, height: 800 });
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expect.poll(level).toBe('points');
  await page.screenshot({ path: info.outputPath('planned-centres-phone-fullscreen.png'), animations: 'disabled' });
  await activateCanvasTool(page, 'Vollbild schließen');
  await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(stageWidth).toBe(desktopStageWidth);
  await zoomTo('lines', 100);
  await zoomTo('footprint', 100);
  expect(writes).toEqual([]);
  await page.reload();
  await expectGraphicDisplayMode(page, 'Kulturen');
  expect(await readPlan()).toMatchObject({ layout: initial.layout, plants_count: 1500 });
});

test('asks which succession layout to inspect and deletes only the selected planting plan', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-layout-overlap', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Überlappungshof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Überlappungsparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Überlappungsbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Zweifache Möhre', cultivation_type: 'direct_sowing', growth_duration_days: 20,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const planData = {
    season: season.id, bed: bed.id, crop: crop.id, cultivation_type: 'direct_sowing',
    layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 0.7, length_m: 1.8 },
  };
  const first = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', { ...planData, planting_date: `${year}-02-01` });
  const second = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', { ...planData, planting_date: `${year}-03-01` });
  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Überlappungshof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  const date = page.getByTestId('graphical-crop-date');
  await date.click();
  const dateDialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
  await dateDialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
  await dateDialog.getByLabel('Stichtag', { exact: true }).fill(`${year}-02-10`);
  const firstLayoutFill = async () => (await shapes(page, `crop-layout-region-${first.id}`))[0]?.fill;
  await expect.poll(firstLayoutFill).toBeTruthy();
  const dateFill = await firstLayoutFill();
  await dateDialog.getByRole('button', { name: 'Zeitraum', exact: true }).click();
  await expect(dateDialog.getByLabel('Von', { exact: true })).toHaveValue(`${year}-02-10`);
  await expect(dateDialog.getByLabel('Bis', { exact: true })).toHaveValue(`${year}-02-10`);
  await expect.poll(firstLayoutFill).toBe(dateFill);
  await dateDialog.getByRole('button', { name: 'Ganze Saison' }).click();
  await expect(date).toHaveAccessibleName('Stichtag für Kulturen · Ganze Saison');
  await expect.poll(async () => (await shapes(page, 'crop-layout-region-')).length).toBe(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(dateDialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Legende', exact: true }).click();
  const legend = page.getByRole('dialog', { name: 'Legende', exact: true });
  await expect(legend.getByText('Kulturflächen zu unterschiedlichen Zeiten in diesem Zeitraum.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(legend).toHaveCount(0);
  const layoutTarget = () => page.evaluate(planId => {
    const konva = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva;
    const stage = konva.stages.find(item => item.container()?.isConnected);
    const node = stage?.find('Rect').find(item => item.getAttr('data-crop-layout-plan') === planId);
    if (!stage || !node) return null;
    const rect = node.getClientRect();
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    const box = stage.container().getBoundingClientRect();
    const screen = { x: box.x + point.x, y: box.y + point.y };
    return stage.getIntersection(point)?.getAttr('data-crop-layout-plan') && document.elementFromPoint(screen.x, screen.y)?.tagName === 'CANVAS'
      ? screen : null;
  }, first.id);
  await expect.poll(layoutTarget).not.toBeNull();
  const target = (await layoutTarget())!;
  await page.mouse.click(target.x, target.y, { button: 'right' });
  const chooser = page.getByRole('menu', { name: 'Anbauplan auswählen' });
  await expect(chooser.getByRole('menuitem')).toHaveCount(2);
  await chooser.getByRole('menuitem', { name: new RegExp(`Anbauplan ${first.id}$`) }).click();

  const inspector = page.getByRole('region', { name: 'Zweifache Möhre', exact: true });
  await expect(inspector.getByText(new RegExp(`Aussaattermin 1\\.2\\.${year}$`))).toBeVisible();
  await expect(page.getByTestId('graphical-crop-layout')).toHaveCount(0);
  const moreActions = inspector.getByRole('button', { name: 'Weitere Aktionen' });
  await moreActions.click();
  const actions = page.getByRole('menu', { name: 'Zweifache Möhre', exact: true });
  await actions.getByRole('menuitem', { name: 'Zur Kultur zoomen' }).click();
  await expect(inspector).toBeVisible();
  await moreActions.click();
  const deleteName = 'Anbauplan löschen';
  await actions.getByRole('menuitem', { name: deleteName, exact: true }).click();
  const deleteDialog = page.getByRole('dialog', { name: deleteName });
  await expect(deleteDialog.getByRole('button', { name: 'Abbrechen' })).toBeFocused();
  await deleteDialog.getByRole('button', { name: 'Abbrechen' }).click();
  expect((await apiRequest<{ id: number }>(page, 'GET', `/planting-plans/${first.id}/`)).id).toBe(first.id);
  await moreActions.click();
  await actions.getByRole('menuitem', { name: deleteName, exact: true }).click();
  const deleted = page.waitForResponse(response => response.url().endsWith(`/api/planting-plans/${first.id}/`)
    && response.request().method() === 'DELETE');
  await deleteDialog.getByRole('button', { name: deleteName, exact: true }).click();
  expect((await deleted).status()).toBe(204);
  await expect.poll(async () => (await shapes(page, 'crop-layout-region-')).map(shape => shape.id))
    .toEqual([`crop-layout-region-${second.id}`]);
});

test('adds a planting plan as rows over the whole bed from its Graphic menu', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-layout-create', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Reihensalat', cultivation_types: ['direct_sowing'], cultivation_type: 'direct_sowing',
    growth_duration_days: 50, harvest_duration_days: 10, row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Aufgaben');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('graphical-crop-date')).toHaveCount(0);
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Reihenbeet' }).getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
  // The planting editor opens directly (#2117); filling a bed with a vegetable makes one rows layout.
  const editor = individualPlantsPanel(page);
  await expect(page.getByTestId('graphical-display-mode')).toHaveAttribute('aria-label', 'Ebenen · Kulturen');
  await expect(editor.getByTestId('planting-target')).toHaveText('Ziel: Reihenbeet');
  await continueIndividualPlacement(page, 'Reihensalat');
  await editor.getByLabel('Aussaattermin').fill(`${year}-05-15`);
  await placementTool(editor, 'Bereich').click();
  await editor.getByRole('button', { name: 'Weitere Optionen' }).click();
  await expect(editor.getByRole('textbox', { name: 'Reihenabstand (m)' })).toHaveValue('0,25');
  await expect(editor.getByRole('textbox', { name: 'Pflanzabstand (m)' })).toHaveValue('0,04');
  await editor.getByLabel('Reihenrichtung').selectOption('across_width');
  await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  const toolbar = page.getByTestId('graphical-crop-layout');
  await expect(toolbar.getByTestId('crop-layout-rows')).toHaveText('12 Reihen à 1,2 m · 360 Pflanzen');
  // The whole-area fill saves the plan at once; Done ends drawing (#2670).
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(toolbar).toBeHidden();
  await expectGraphicDisplayMode(page, 'Aufgaben');
  await expect(page.getByTestId('graphical-crop-date')).toHaveCount(0);
  const plans = await apiRequest<{ results: Array<{ plants_count: number; layout: { kind: string } | null }> }>(
    page, 'GET', `/planting-plans/?bed=${bed.id}`,
  );
  expect(plans.results).toEqual([expect.objectContaining({
    plants_count: 360, layout: expect.objectContaining({ kind: 'rows', direction: 'across_width' }),
  })]);
});

test('saves a new crop footprint on release and edits its margins and spacing like a saved pattern (#2670)', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-new-footprint', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Beetblocktomate', cultivation_types: ['direct_sowing'], growth_duration_days: 50,
    harvest_duration_days: 10, row_spacing_m: 0.6, distance_within_row_m: 0.6,
  });
  const blockerCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Vorbelegung', cultivation_types: ['direct_sowing'], growth_duration_days: 50,
    harvest_duration_days: 10,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Blockhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Blockparzelle', location: location.id, length_m: 5, width_m: 4,
  });
  const emptyParcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Freie Parzelle', location: location.id, length_m: 3, width_m: 2,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Blockbeet', field: field.id, length_m: 1.2, width_m: 1.2,
  });
  // Occupy 0.20 m² during the same window so a full-bed 1.44 m² layout genuinely exceeds the 1.44 m² bed
  // (after #3303 fixed rounded-down bed capacity), while shrinking to 1.1 × 1.1 m (1.21 m²) still fits.
  await apiRequest(page, 'POST', '/planting-plans/', {
    season: season.id, crop: blockerCrop.id, bed: bed.id, cultivation_type: 'direct_sowing',
    planting_date: `${year}-05-15`, area_usage_sqm: '0.20',
  });
  const plans = async () => {
    const response = await apiRequest<{ results: { id: number; crop: number }[] }>(page, 'GET', `/planting-plans/?bed=${bed.id}`);
    return { ...response, results: response.results.filter(plan => plan.crop === crop.id) };
  };

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Blockhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  const bedTarget = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  const editor = individualPlantsPanel(page);
  const toolbar = page.getByTestId('graphical-crop-layout');
  const chooseCrop = () => continueIndividualPlacement(page, 'Beetblocktomate');
  await page.locator(`[data-graphical-object-target="field:${emptyParcel.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Freie Parzelle' }).getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
  await chooseCrop();
  await expect(editor.getByRole('button', { name: 'Beet hinzufügen' })).toHaveCount(0);
  // Cancel sits in the sidebar header until the first plant is saved (#2715, #2716).
  await page.getByTestId('graphical-sidebar-header').getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(editor).toHaveCount(0);

  // Filling the bed with a vegetable opens its rows footprint in the crop layout editor (#2117).
  const openNewFootprint = async () => {
    await bedTarget.press('Shift+F10');
    await page.getByRole('menu', { name: 'Blockbeet' }).getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
    await chooseCrop();
    await editor.getByLabel('Aussaattermin').fill(`${year}-05-15`);
    await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
    await expect(toolbar).toBeVisible();
    await expect(offsetFields(toolbar)).toHaveCount(0);
    await expectGraphicDisplayMode(page, 'Kulturen');
  };
  const drawingStatus = toolbar.getByTestId('graphical-drawing-status');
  const history = page.getByTestId('graphical-history-tools');
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await openNewFootprint();
  await expect(toolbar.getByText(/1,44 m²/)).toBeVisible();
  expect(await toolbar.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
  // The footprint fills the whole bed, which the server refuses: it stays visible as unsaved and can be discarded (#2670).
  // The error box takes the place of the quiet status (#2715).
  await expect(drawingStatus).toHaveCount(0);
  await expect(toolbar.getByRole('alert')).toContainText('Die Beetfläche reicht in diesem Zeitraum nicht');
  expect((await plans()).results).toEqual([]);
  await toolbar.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(toolbar).toHaveCount(0);
  await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(editor).toHaveCount(0);
  await activateCanvasTool(page, 'Vollbild schließen');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  expect((await plans()).results).toEqual([]);

  const banner = page.getByRole('banner');
  const sharedControls = ['Aktive Saison wechseln', 'Mehr'].map(name => banner.getByRole('button', { name, exact: true }));
  // Playwright may horizontally scroll the application shell when it focuses a sidebar control.
  // Compare exact layout positions in that same shell, including the header and settings button.
  const layoutBox = (control: typeof banner) => control.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const shell = document.getElementById('root')!.firstElementChild!;
    return { x: x + shell.scrollLeft, y, width, height };
  });
  const sharedPositions = () => Promise.all([banner, ...sharedControls].map(layoutBox));
  const graphicControls = page.getByTestId('graphical-workspace-controls');
  const editAreas = graphicControls.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  const settings = graphicControls.getByRole('button', { name: 'Grafikeinstellungen', exact: true });
  const browsePositions = await sharedPositions();
  const settingsPosition = await layoutBox(settings);
  await openNewFootprint();
  // Edit areas stays in the mode selector, disabled while drawing is open (#1993).
  await expect(editAreas).toBeDisabled();
  await expect.poll(sharedPositions).toEqual(browsePositions);
  await expect.poll(() => layoutBox(settings)).toEqual(settingsPosition);

  // Fitting the footprint into the bed saves it: the unsaved layout is written again with its new size.
  await expect(toolbar.getByRole('alert')).toBeVisible();
  const length = toolbar.getByRole('textbox', { name: 'Länge (m)' });
  const width = toolbar.getByRole('textbox', { name: 'Breite (m)' });
  await length.fill('1,1');
  await length.blur();
  await width.fill('1,1');
  await width.blur();
  await expect(drawingStatus).toHaveAttribute('data-status', 'saved');
  await expect.poll(async () => (await plans()).results.length).toBe(1);

  await expect.poll(async () => (await shapes(page, 'crop-layout-drag-proxy')).length).toBe(1);
  const openSpacing = toolbar.getByRole('button', { name: 'Weitere Optionen', exact: true });
  await openSpacing.click();
  const rowSpacing = toolbar.getByRole('textbox', { name: 'Reihenabstand (m)' });
  await expect(rowSpacing).toHaveValue('0,60');
  await expect(toolbar.getByRole('textbox', { name: 'Pflanzabstand (m)' })).toHaveValue('0,60');
  await rowSpacing.fill('0,5');
  await rowSpacing.blur();
  const notice = toolbar.getByTestId('planting-spacing-notice');
  await expect(notice).toContainText('enger als empfohlen');
  await notice.getByRole('button', { name: 'Abstandsdetails' }).click();
  await expect(notice.getByText('Zwischen den Reihen', { exact: true })).toBeVisible();
  await expect(notice.getByText('Empfohlener Reihenabstand').locator('..').getByRole('definition')).toHaveText('0,6 m');
  await expect(notice.getByText('Gewählter Reihenabstand').locator('..').getByRole('definition')).toHaveText('0,5 m');
  await expect(toolbar.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(rowSpacing).toHaveValue('0,60');
  for (const name of ['Seitlicher Rand (m)', 'Rand an den Kopfenden (m)']) {
    const margin = toolbar.getByRole('textbox', { name });
    await margin.fill('0,29');
    await margin.blur();
  }
  await openSpacing.click();
  const rows = toolbar.getByTestId('crop-layout-rows');
  await length.fill('0,9');
  await length.blur();
  await width.fill('0,9');
  await width.blur();
  await expect(rows).toContainText('1 Pflanzen');
  await expect(drawingStatus).toHaveAttribute('data-status', 'saved');
  expect((await plans()).results).toHaveLength(1);
  for (const viewport of [{ width: 320, height: 800 }, { width: 375, height: 800 }, { width: 800, height: 375 }]) {
    await page.setViewportSize(viewport);
    await expect(openSpacing).toBeVisible();
    await expect(offsetFields(toolbar)).toHaveCount(0);
    expect(await toolbar.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(
      await toolbar.evaluate(element => element.clientWidth) + 1,
    );
    await expect.poll(async () => {
      const [footprint] = await shapes(page, 'crop-layout-drag-proxy');
      const canvas = await page.locator('.konvajs-content').boundingBox();
      return Boolean(footprint && canvas && footprint.x >= 0 && footprint.y >= 0 && footprint.height >= 24
        && footprint.x + footprint.width <= canvas.width && footprint.y + footprint.height <= canvas.height);
    }).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`new-footprint-row-${viewport.width}.png`), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: testInfo.outputPath('new-footprint-row-preview.png'), animations: 'disabled' });
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await openSpacing.click();
  await expect(rowSpacing).toHaveValue('0,60');
  expect(await rowSpacing.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('new-footprint-plant-spacing-fullscreen.png'), animations: 'disabled' });
  await openSpacing.click();
  await activateCanvasTool(page, 'Vollbild schließen');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  const saved = await apiRequest<{ results: Record<string, unknown>[] }>(page, 'GET', `/planting-plans/?bed=${bed.id}`);
  expect(saved.results.filter(plan => plan.crop === crop.id)).toEqual([expect.objectContaining({
    crop: crop.id, bed: bed.id, planting_date: `${year}-05-15`, plants_count: 1, area_usage_sqm: '0.81',
    layout: expect.objectContaining({
      kind: 'rows', length_m: '0.90', width_m: '0.90', margin_width_m: '0.290', margin_length_m: '0.290',
    }),
  })]);
  await expectGraphicDisplayMode(page, 'Kulturen');
  expect((await plans()).results).toHaveLength(1);
});

test('reviews recorded work before correcting a layout from plan details', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-layout-recorded-correction', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Korrekturhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Korrekturparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Korrekturbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Korrekturmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 100,
    row_spacing_m: 0.25, distance_within_row_m: 0.05,
  });
  const day = `${year}-01-01`;
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: day, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 0.75, length_m: 2 },
  });
  const planPath = `/planting-plans/${plan.id}/`;
  await apiRequest(page, 'PATCH', planPath, { actual_sowing_date: day });
  const readPlan = () => apiRequest<{ plants_count: number; actual_sowing_date: string }>(page, 'GET', planPath);
  await page.clock.setFixedTime(new Date(year, 3, 10, 12));
  await page.goto(`/app/planting-plans/${plan.id}`);
  // The link selects the layout in Graphic, whose inspector edits it directly (#2349).
  await page.getByRole('link', { name: 'Pflanzmuster bearbeiten' }).click();
  const editor = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  const dialog = page.getByRole('dialog', { name: 'Anbauplan nachträglich ändern?' });
  const width = editor.getByRole('textbox', { name: 'Breite (m)' });
  const dimensions = editor.getByRole('button', { name: 'Position und Maße' });
  const confirm = dialog.getByRole('button', { name: 'Änderung übernehmen' });
  await dimensions.click();
  await expect(width).toHaveValue('0,75');
  await width.fill('1');
  await width.press('Enter');
  await expect(dialog.getByText(/Ist-Aussaattermin .*1\.1\./)).toBeVisible();
  await expect(dialog.getByText(/120 → 160/)).toBeVisible();
  await expect(dialog.getByText(/Saatgutbedarf und Ernteprognose/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('correction-desktop.png'), animations: 'disabled' });
  // Declining keeps the saved layout.
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(width).toHaveValue('0,75');
  expect(await readPlan()).toMatchObject({ plants_count: 120, actual_sowing_date: day });

  await page.setViewportSize({ width: 375, height: 800 });
  await activateCanvasTool(page, 'Vollbild öffnen');
  if (await dimensions.getAttribute('aria-expanded') !== 'true') await dimensions.click();
  await width.fill('1');
  await width.press('Enter');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
  await apiRequest(page, 'POST', '/crop-losses/', {
    planting_plan: plan.id, date: day, loss_type: 'partial', cause: 'frost', extent_unit: 'plants', extent_value: 125,
  });
  await confirm.click();
  await expect(dialog.getByText(/Vorschau wurde aktualisiert/)).toBeVisible();
  await expect(dialog.getByText(/125 Pflanzen/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('correction-phone-fullscreen.png'), animations: 'disabled' });
  expect(await readPlan()).toMatchObject({ plants_count: 120, actual_sowing_date: day });
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect.poll(readPlan).toMatchObject({ plants_count: 160, actual_sowing_date: day });
  await expect(width).toHaveValue('1');

  // A correction below the recorded loss is refused with the reason, and the saved layout stays.
  await page.goto(`/app/planting-plans/${plan.id}`);
  await page.getByRole('link', { name: 'Pflanzmuster bearbeiten' }).click();
  await dimensions.click();
  await width.fill('0,5');
  await width.press('Enter');
  await expect(editor.getByRole('alert')).toContainText(/125 Pflanzen erfasst, neu geplant 80 Pflanzen/);
  await expect(dialog).toHaveCount(0);
  await expect(width).toHaveValue('1');
  expect(await readPlan()).toMatchObject({ plants_count: 160, actual_sowing_date: day });
});

test('edits a placed crop layout in its selection and removes it (#2349)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-layout-edit', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Reihenmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 300,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 3 },
  });

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`)).length).toBe(1);
  // The Layers menu stays open after the choice; close it before using the canvas.
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  const clickRegion = async (button: 'left' | 'right' = 'left') => {
    await expect(async () => {
      const point = await page.evaluate(testId => {
        const konva = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva;
        const stage = konva.stages.find(item => item.container()?.isConnected);
        const shape = stage?.find('Rect').find(node => node.getAttr('data-testid') === testId);
        if (!stage || !shape) return null;
        const region = shape.getClientRect();
        const hit = { x: region.x + region.width / 2, y: region.y + region.height / 3 };
        const box = stage.container().getBoundingClientRect();
        const screen = { x: box.x + hit.x, y: box.y + hit.y };
        return stage.getIntersection(hit) === shape && document.elementFromPoint(screen.x, screen.y)?.tagName === 'CANVAS'
          ? screen : null;
      }, `crop-layout-region-${plan.id}`);
      expect(point).not.toBeNull();
      if (point) await page.mouse.click(point.x, point.y, { button });
    }).toPass({ timeout: 10_000 });
  };
  const inspector = page.getByRole('region', { name: 'Reihenmöhre', exact: true });
  // The selection is the editor (#2349): its fields sit in the inspector and save on Enter, without Save.
  const toolbar = inspector.getByRole('region', { name: 'Anordnung von „Reihenmöhre“' });
  const plantsValue = toolbar.getByTestId('crop-layout-values').locator('[data-value-key="plants"] dd');
  const path = `/planting-plans/${plan.id}/layout-placement/`;
  const commits: unknown[] = [];
  page.on('request', sent => {
    if (sent.method() === 'POST' && sent.url().endsWith(path) && sent.postDataJSON().confirmed_allocation) commits.push(sent.url());
  });
  const isCommit = (response: import('@playwright/test').Response) => response.url().endsWith(path)
    && response.request().method() === 'POST' && response.request().postDataJSON().confirmed_allocation !== undefined;
  await clickRegion();
  await expect(inspector).toBeVisible();
  await expect(plantsValue).toHaveText('300');
  await expect(inspector.getByRole('button', { name: /^(Pflanzmuster bearbeiten|Speichern|Abbrechen)$/ })).toHaveCount(0);
  const layoutSnapshot = () => apiRequest<{ layout: { x_m: string; y_m: string } }>(
    page, 'GET', `/planting-plans/${plan.id}/`,
  );
  expect((await layoutSnapshot()).layout).toMatchObject({ x_m: '0.00', y_m: '0.00' });
  // Plain arrows belong to the selected layout like any editable object; one filling its bed cannot move.
  await activateCanvasTool(page, 'Hineinzoomen');
  await page.getByRole('region', { name: 'Standort: Reihenhof', exact: true }).press('ArrowLeft');
  await expect(toolbar).toBeVisible();
  expect((await layoutSnapshot()).layout).toMatchObject({ x_m: '0.00', y_m: '0.00' });
  await activateCanvasTool(page, 'Alles einpassen');
  await clickRegion();
  await toolbar.getByRole('button', { name: 'Position und Maße' }).click();
  const length = toolbar.getByRole('textbox', { name: 'Länge (m)' });
  await expect(length).toHaveValue('3');
  await expect(offsetFields(toolbar)).toHaveCount(0);
  const betweenRows = toolbar.getByRole('textbox', { name: 'Reihenabstand (m)' });
  await expect(betweenRows).toHaveValue('0,25');
  await expect(toolbar.getByRole('textbox', { name: 'Pflanzabstand (m)' })).toHaveValue('0,04');
  await betweenRows.fill('0');
  await expect(betweenRows).toHaveAttribute('aria-invalid', 'true');
  // Unsaved values block Edit areas until they are saved or dropped.
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toBeDisabled();
  await betweenRows.fill('0,4');
  await betweenRows.press('Tab');
  await expect(plantsValue).toHaveText('300 → 225');
  await page.keyboard.press('Escape');
  await expect(betweenRows).toHaveValue('0,25');
  await expect(plantsValue).toHaveText('300');
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toBeEnabled();
  // A value outside the bed is shown with its problem and never saved.
  await length.fill('3,5');
  await expect(toolbar.getByText('Die Anordnung muss im Beet liegen.')).toBeVisible();
  await length.press('Enter');
  await length.fill('1,5');
  await expect(plantsValue).toHaveText('300 → 148');
  const lengthSaved = page.waitForResponse(isCommit);
  await length.press('Enter');
  expect((await lengthSaved).status()).toBe(200);
  await expect(plantsValue).toHaveText('148');
  expect(commits).toHaveLength(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(toolbar).toBeVisible();
  type SavedPlan = { plants_count: number; layout: { y_m: string; length_m: string } };
  const readSaved = () => apiRequest<SavedPlan>(page, 'GET', `/planting-plans/${plan.id}/`);
  expect([(await readSaved()).plants_count, Number((await readSaved()).layout.length_m)]).toEqual([148, 1.5]);

  // Dragging the selected layout moves it with the selection and saves on release (#2295).
  const storedOffset = async () => Number((await readSaved()).layout.y_m);
  const start = await canvasInteractionPoint(page, `crop-layout-region-${plan.id}`);
  const [bedShape] = await shapes(page, `bed-rect-${bed.id}`);
  const canvas = (await page.locator('.konvajs-content').boundingBox())!;
  const moved = page.waitForResponse(item => item.request().method() === 'POST' && layoutMovePath.test(item.url()));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(canvas.x + bedShape.x + bedShape.width / 2, canvas.y + bedShape.y + bedShape.height / 2, { steps: 6 });
  expect(await storedOffset()).toBe(0);
  await page.mouse.up();
  expect((await moved).status()).toBe(200);
  await expect.poll(storedOffset).toBeGreaterThan(0.5);
  const saved = await readSaved();
  const movedOffset = Number(saved.layout.y_m);
  expect(movedOffset).toBeLessThanOrEqual(1.5);
  expect(movedOffset.toFixed(2)).toBe(saved.layout.y_m);
  expect([saved.plants_count, Number(saved.layout.length_m)]).toEqual([148, 1.5]);
  expect(commits).toHaveLength(1);
  // The saved move is undone from the workspace toolbar's history (#1993).
  const history = page.getByTestId('graphical-history-tools');
  await waitForGraphicWriteIdle(page, 'undo');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(storedOffset).toBe(0);
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(storedOffset).toBe(movedOffset);
  // The buttons keep the selection like the shortcuts and return once Graphic has refreshed (#2349).
  await waitForGraphicWriteIdle(page, 'undo');
  await expect(toolbar.getByRole('textbox', { name: 'Y (m)' })).toHaveValue(movedOffset.toLocaleString('de-DE'));
  // Edit areas ends the layout's selection and its editor.
  await clickRegion();
  await expect(toolbar).toBeVisible();
  const areasMode = page.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  await toggleGraphicEdit(page);
  await expect(areasMode).toHaveAttribute('aria-pressed', 'true');
  await expect(toolbar).toHaveCount(0);
  await toggleGraphicEdit(page);
  await expect(areasMode).toHaveAttribute('aria-pressed', 'false');

  // Switching the row direction from the menu is one saved, undoable change.
  await clickRegion('right');
  const directionSaved = page.waitForResponse(isCommit);
  await page.getByRole('menu', { name: 'Reihenmöhre' })
    .getByRole('menuitem', { name: 'Reihenrichtung wechseln' }).click();
  expect((await directionSaved).status()).toBe(200);
  await expect.poll(async () => (await shapes(page, `crop-layout-row-${plan.id}`)).length).toBe(6);
  const rotated = await apiRequest<{ plants_count: number; layout: { direction: string } }>(
    page, 'GET', `/planting-plans/${plan.id}/`,
  );
  expect(rotated).toMatchObject({ plants_count: 180, layout: { direction: 'across_width' } });
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await shapes(page, `crop-layout-row-${plan.id}`)).length).toBe(4);
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => (await shapes(page, `crop-layout-row-${plan.id}`)).length).toBe(6);
  await waitForGraphicWriteIdle(page, 'undo');
  await page.keyboard.press('Escape');

  const removeName = 'Grafische Platzierung entfernen';
  const removal = page.getByRole('dialog', { name: removeName });
  const cropMenu = page.getByRole('menu', { name: 'Reihenmöhre' });
  const regions = async () => (await shapes(page, `crop-layout-region-${plan.id}`)).length;
  const storedPlan = () => apiRequest<{ id: number; plants_count: number; layout: object | null; notes: string }>(
    page, 'GET', `/planting-plans/${plan.id}/`,
  );
  const toast = page.getByRole('alert').filter({ hasText: 'Platzierung von „Reihenmöhre“ entfernt.' });
  // A conflict-free removal is immediate and reversible: no routine confirmation (#2304).
  const removed = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api${path}` && Boolean(response.request().postDataJSON().confirmed_allocation));
  await clickRegion('right');
  await cropMenu.getByRole('menuitem', { name: removeName }).click();
  expect((await removed).status()).toBe(200);
  await expect(removal).toHaveCount(0);
  await expect(toast).toBeVisible();
  await expect.poll(regions).toBe(0);
  expect(await storedPlan()).toMatchObject({ id: plan.id, plants_count: 180 });
  expect((await storedPlan()).layout ?? {}).toEqual({});
  // Undo restores the exact placement; Redo removes the same placement again (#2303).
  await toast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(regions).toBe(1);
  expect(await storedPlan()).toMatchObject({ plants_count: 180, layout: { kind: 'rows', direction: 'across_width' } });
  await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(regions).toBe(0);
  await expect(removal).toHaveCount(0);
  // Repeated cycles use the same checked history from the keyboard after a blank-canvas click.
  // Like the toolbar buttons, a shortcut waits until the previous step has refreshed Graphic.
  const undoButton = history.getByRole('button', { name: 'Rückgängig' });
  const redoButton = history.getByRole('button', { name: 'Wiederholen' });
  const blank = await emptyCanvasPoint(page);
  await page.mouse.click(blank.x, blank.y);
  await page.keyboard.press('Escape');
  for (const [key, shown, ready] of [
    ['Control+z', 1, redoButton], ['Control+y', 0, undoButton],
    ['Control+z', 1, redoButton], ['Control+Shift+z', 0, undoButton],
  ] as const) {
    await expect(key === 'Control+z' ? undoButton : redoButton).toBeEnabled();
    await page.keyboard.press(key);
    await expect.poll(regions).toBe(shown);
    await expect(ready).toBeEnabled();
  }
  await expect(removal).toHaveCount(0);
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(regions).toBe(1);
  expect(await storedPlan()).toMatchObject({ plants_count: 180, layout: { kind: 'rows', direction: 'across_width' } });
  await waitForGraphicWriteIdle(page, 'redo');

  // A stale removal fails without writing and offers the current data in the removal dialog.
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await page.getByTestId('graphical-object-preview').getByRole('region', { name: 'Pflanzungen' }).getByRole('button', { name: /^Reihenmöhre/ }).click();
  await inspector.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.route(`**/api${path}`, async route => {
    await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { notes: 'Saved before removal' });
    await route.continue();
  }, { times: 1 });
  const staleRemoval = page.waitForResponse(response => new URL(response.url()).pathname === `/api${path}`);
  await cropMenu.getByRole('menuitem', { name: removeName }).click();
  expect((await staleRemoval).status()).toBe(409);
  const removalError = removal.getByRole('alert');
  await expect(removalError).toContainText('Das Entfernen wurde nicht gespeichert.');
  await expect(removalError).not.toContainText('Entwurf');
  await expect(removal.getByRole('button', { name: removeName })).toBeDisabled();
  expect(await regions()).toBe(1);
  await removalError.getByRole('button', { name: 'Aktuelle Daten laden' }).click();
  await removal.getByRole('button', { name: removeName }).click();
  await expect(removal).toHaveCount(0);
  await expect(toast).toBeVisible();
  await expect.poll(regions).toBe(0);
  expect(await storedPlan()).toMatchObject({ plants_count: 180, notes: 'Saved before removal' });
  await toast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(regions).toBe(1);
  await waitForGraphicWriteIdle(page, 'redo');
  await clickRegion();
  await expect(toolbar).toBeVisible();

  await page.goto(`/app/planting-plans/${plan.id}`);
  await page.getByRole('button', { name: removeName }).click();
  await removal.getByRole('button', { name: removeName }).click();
  await expect(page.getByRole('link', { name: 'Grafisch platzieren', exact: true })).toBeVisible();
  await toast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(page.getByRole('button', { name: removeName })).toBeVisible();
});

test('resizes a selected saved layout at its handles, saves on release and edits exact values in the inspector (#2348, #2349)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-layout-live-values', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Werthof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Wertparzelle', location: location.id, length_m: 8, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Wertbeet', field: field.id, length_m: 5, width_m: 2.4,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Wertmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 100,
    row_spacing_m: 0.25, distance_within_row_m: 0.1,
  });
  const plan = await apiRequest<{ id: number; plants_count: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-04-01`, cultivation_type: 'direct_sowing',
    // Away from the bed edges, so the handle can grow the layout whichever way the bed is drawn.
    layout: { kind: 'rows', x_m: 0.7, y_m: 1.5, width_m: 1, length_m: 2 },
  });
  expect(plan.plants_count).toBe(80);
  const readPlan = () => apiRequest<{ plants_count: number; area_usage_sqm: number; layout: { length_m: number } }>(
    page, 'GET', `/planting-plans/${plan.id}/`);
  const saves: unknown[] = [];
  const previews: unknown[] = [];
  page.on('request', sent => {
    if (sent.method() !== 'POST' || !sent.url().includes(`/planting-plans/${plan.id}/layout-placement/`)) return;
    const body = sent.postDataJSON() as { confirmed_allocation?: unknown };
    (body.confirmed_allocation ? saves : previews).push(body);
  });
  // A crop date within the culture, so the link selects the drawn layout instead of opening its editor.
  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto(`/app/fields-beds?cropLayoutPlan=${plan.id}&locationId=${location.id}`);
  // The selection itself is the editor: no edit command, no Save or Cancel, and nothing is written.
  const inspector = page.getByTestId('graphical-object-preview');
  const editor = inspector.getByTestId('graphical-crop-layout-inspector');
  const values = editor.getByTestId('crop-layout-values');
  const valueCell = (key: string) => values.locator(`[data-value-key="${key}"] dd`);
  await expect(valueCell('areaSqm')).toHaveText('2 m²');
  await expect(valueCell('rowCount')).toHaveText('4');
  await expect(valueCell('rowMetres')).toHaveText('8 m');
  await expect(valueCell('plants')).toHaveText('80');
  await expect(values.locator('[data-changed]')).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: 'Pflanzmuster bearbeiten' })).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: /^(Speichern|Abbrechen)$/ })).toHaveCount(0);
  await expect(inspector.getByRole('button', { name: 'In Einzelpflanzen umwandeln' })).toHaveCount(0);
  const openPlanButton = inspector.getByRole('button', { name: 'Anbauplan öffnen' });
  await expect(openPlanButton).toBeVisible();
  // Planting values sit directly below the heading/context, above pattern controls and secondary actions (#2485).
  const valuesBox = (await values.boundingBox())!;
  const controlsBox = (await editor.getByTestId('crop-layout-direction-row-pair').boundingBox())!;
  const openPlanBox = (await openPlanButton.boundingBox())!;
  expect(valuesBox.y + valuesBox.height).toBeLessThanOrEqual(controlsBox.y + 1);
  expect(controlsBox.y + controlsBox.height).toBeLessThanOrEqual(openPlanBox.y + 1);
  expect(previews).toEqual([]);

  // Expand Position and dimensions and scroll the lower controls; the top summary stays pinned while dragging (#2485).
  await editor.getByRole('button', { name: 'Position und Maße' }).click();
  await editor.getByTestId('graphic-planting-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  const pinnedValuesTop = (await values.boundingBox())!.y;

  // The values follow the handle while it is held; the release saves one checked edit.
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(() => transformerAnchorPoint(page, 'bottom-right')).not.toBeNull();
  const corner = (await transformerAnchorPoint(page, 'bottom-right'))!;
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.meter / 2, corner.y + corner.meter / 2, { steps: 8 });
  await expect(values.locator('[data-value-key="areaSqm"]')).toHaveAttribute('data-changed', 'true');
  await expect(valueCell('areaSqm')).toHaveText(/^2 → [\d,]+ m²$/);
  await expect(valueCell('plants')).toHaveText(/^80 → \d+$/);
  // Summary stays pinned at top without jumping during drag preview.
  expect(Math.abs((await values.boundingBox())!.y - pinnedValuesTop)).toBeLessThan(2);
  await page.screenshot({ path: info.outputPath('direct-resize-dragging.png'), animations: 'disabled' });
  expect(previews).toEqual([]);
  const proposed = Number((await valueCell('plants').textContent())!.split('→')[1].trim());
  expect(proposed).toBeGreaterThan(80);
  await page.mouse.up();
  await expect.poll(async () => (await readPlan()).plants_count).toBe(proposed);
  expect(saves).toHaveLength(1);
  await expect(values.locator('[data-changed]')).toHaveCount(0);
  await expect(valueCell('plants')).toHaveText(String(proposed));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(inspector).toBeVisible();
  await expect.poll(() => transformerAnchorPoint(page, 'bottom-right')).not.toBeNull();

  // The checked history undoes the resize in one step and redoes it; the selection shows each version.
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await readPlan()).plants_count).toBe(80);
  await expect(valueCell('plants')).toHaveText('80');
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(async () => (await readPlan()).plants_count).toBe(proposed);
  await expect(valueCell('plants')).toHaveText(String(proposed));

  // A typed value previews, Escape restores it, and Enter saves it once.
  const length = editor.getByRole('textbox', { name: 'Länge (m)' });
  const savedLength = await length.inputValue();
  await length.fill('3');
  await expect(values.locator('[data-changed]').first()).toBeVisible();
  await length.press('Escape');
  await expect(length).toHaveValue(savedLength);
  await expect(values.locator('[data-changed]')).toHaveCount(0);
  await expect(inspector).toBeVisible();
  const savesBefore = saves.length;
  await length.fill('3');
  await length.press('Enter');
  await expect.poll(async () => Number((await readPlan()).layout.length_m)).toBe(3);
  expect(saves).toHaveLength(savesBefore + 1);
  await expect(length).toBeFocused();
  await length.blur();
  await page.waitForTimeout(300);
  expect(saves).toHaveLength(savesBefore + 1);
  await page.screenshot({ path: info.outputPath('direct-inspector.png'), animations: 'disabled' });
});

// The value entered last stays fixed and the other one adapts (#2662): a 1.93 m × 3.41 m carrot layout at
// 0.25 m and 0.1 m spacing holds seven rows (238 plants).
async function openRowSpreadLayout(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], scenario: string) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Spreizhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Spreizparzelle', location: location.id, length_m: 8, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Spreizbeet', field: field.id, length_m: 5, width_m: 2.4,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Spreizmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 100,
    row_spacing_m: 0.25, distance_within_row_m: 0.1,
  });
  const plan = await apiRequest<{ id: number; plants_count: number; row_count: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-04-01`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0.2, y_m: 0.5, width_m: 1.93, length_m: 3.41 },
  });
  expect([plan.row_count, plan.plants_count]).toEqual([7, 238]);
  const readPlan = () => apiRequest<{
    plants_count: number; row_count: number; row_spacing_m: string | null;
    layout: { width_m: string; plant_limit?: number };
  }>(page, 'GET', `/planting-plans/${plan.id}/`);
  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto(`/app/fields-beds?cropLayoutPlan=${plan.id}&locationId=${location.id}`);
  const inspector = page.getByTestId('graphical-object-preview');
  const editor = inspector.getByTestId('graphical-crop-layout-inspector');
  const values = editor.getByTestId('crop-layout-values');
  const field_ = (name: string) => editor.getByRole('textbox', { name });
  return {
    plan, readPlan, inspector, editor, values,
    valueCell: (key: string) => values.locator(`[data-value-key="${key}"] dd`),
    count: field_('Reihenanzahl'), spacing: field_('Reihenabstand (m)'), width: field_('Breite (m)'),
    marker: (input: Locator) => input.locator('xpath=ancestor::div[contains(@class, "MuiInputBase-root")]').getByText('auto', { exact: true }),
  };
}

test('spreads an entered row count over the pattern and keeps the entered value fixed on resizing (#2662)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { readPlan, editor, valueCell, count, spacing, width, marker } = await openRowSpreadLayout(page, request, 'graphic-row-count-spread');
  await editor.getByRole('button', { name: 'Position und Maße' }).click();
  await expect(count).toHaveValue('7');
  await expect(spacing).toHaveValue('0,25');
  await expect(marker(count)).toBeVisible();
  await expect(marker(spacing)).toHaveCount(0);
  await expect(count).toHaveAccessibleDescription('Wird automatisch berechnet');

  // The count is fixed: the rectangle stays and the rows spread evenly (1.93 m / 3 rows, rounded down).
  await count.fill('3');
  await expect(spacing).toHaveValue('0,643');
  await expect(valueCell('plants')).toHaveText(/→ 102$/);
  await expect(marker(spacing)).toBeVisible();
  await expect(marker(count)).toHaveCount(0);
  await expect(spacing).toHaveAccessibleDescription('Wird automatisch berechnet');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await count.press('Enter');
  await expect.poll(async () => (await readPlan()).plants_count).toBe(102);
  expect(await readPlan()).toMatchObject({ row_count: 3, row_spacing_m: '0.643', layout: { width_m: '1.93', plant_limit: 102 } });
  await page.screenshot({ path: info.outputPath('row-count-fixed.png'), animations: 'disabled' });

  // Count, spacing and size are one checked step for Undo and Redo.
  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await readPlan()).plants_count).toBe(238);
  expect(await readPlan()).toMatchObject({ row_count: 7, row_spacing_m: null });
  await expect(count).toHaveValue('7');
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => (await readPlan()).plants_count).toBe(102);
  await expect(count).toHaveValue('3');
  await expect(spacing).toHaveValue('0,643');
  await waitForGraphicWriteIdle(page, 'undo');

  // The direction follows the fixed count: the same three rows spread over the 3.41 m side.
  const direction = editor.getByRole('combobox', { name: 'Reihenrichtung' });
  await direction.selectOption('across_width');
  await expect(spacing).toHaveValue('1,136');
  await expect(count).toHaveValue('3');
  await expect.poll(async () => Number((await readPlan()).row_spacing_m)).toBe(1.136);
  await direction.selectOption('along_length');
  await expect(spacing).toHaveValue('0,643');
  await expect.poll(async () => Number((await readPlan()).row_spacing_m)).toBe(0.643);

  // An entered edge margin stays at the outer rows; a single row is centred at the unchanged spacing.
  const margin = editor.getByRole('textbox', { name: 'Randabstand (m, optional)' });
  await margin.fill('0,1');
  await expect(spacing).toHaveValue('0,865');
  await margin.fill('');
  await expect(spacing).toHaveValue('0,643');
  await count.fill('1');
  await expect(spacing).toHaveValue('0,643');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await count.fill('3');
  await expect(spacing).toHaveValue('0,643');

  // Resizing keeps the three rows and spreads them over the new width.
  await width.fill('1.9');
  await expect(spacing).toHaveValue('0,633');
  await width.press('Enter');
  await expect.poll(async () => Number((await readPlan()).row_spacing_m)).toBe(0.633);
  expect(await readPlan()).toMatchObject({ row_count: 3, plants_count: 102 });

  // A row count that cannot be placed names the problem, never "no row fits".
  await count.fill('5000');
  await expect(editor.getByRole('alert')).toContainText('Diese Reihenanzahl passt nicht in die Größe des Pflanzmusters.');
  await expect(editor.getByRole('alert')).not.toContainText('keine Reihe');
  await count.fill('8');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await expect(spacing).toHaveValue('0,237');
  await expect(editor.getByTestId('planting-spacing-notice')).toBeVisible();
  await count.press('Enter');
  await expect.poll(async () => (await readPlan()).plants_count).toBe(272);

  // An entered row spacing is kept exactly and the count is automatic again.
  await spacing.fill('0,25');
  await expect(count).toHaveValue('7');
  await expect(marker(count)).toBeVisible();
  await expect(marker(spacing)).toHaveCount(0);
  await spacing.press('Enter');
  await expect.poll(async () => (await readPlan()).plants_count).toBe(238);
  expect((await readPlan()).layout.plant_limit).toBeUndefined();
  await width.fill('2.2');
  await expect(count).toHaveValue('8');
  await expect(spacing).toHaveValue('0,25');
  await width.press('Enter');
  await expect.poll(async () => (await readPlan()).plants_count).toBe(272);

  // An emptied count is not an error: it returns to the automatic count at the current spacing.
  await count.fill('3');
  await expect(spacing).toHaveValue('0,733');
  await count.press('Enter');
  await expect.poll(async () => Number((await readPlan()).row_spacing_m)).toBe(0.733);
  await count.fill('');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await count.press('Enter');
  await expect(marker(count)).toBeVisible();
  await count.blur();
  await expect(count).toHaveValue('3');
  await width.fill('1.9');
  await width.press('Enter');
  await expect(count).toHaveValue('2');
  await expect(spacing).toHaveValue('0,733');
  await expect.poll(async () => (await readPlan()).row_count).toBe(2);

  // Reload: the saved plan keeps the same field fixed and the other one automatic.
  await count.fill('4');
  await count.press('Enter');
  await expect.poll(async () => (await readPlan()).row_count).toBe(4);
  await page.reload();
  const reloaded = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  await expect(reloaded.getByRole('textbox', { name: 'Reihenanzahl' })).toHaveValue('4');
  await expect(marker(reloaded.getByRole('textbox', { name: 'Reihenabstand (m)' }))).toBeVisible();
  await expect(marker(reloaded.getByRole('textbox', { name: 'Reihenanzahl' }))).toHaveCount(0);
});

test('shows the auto marker without layout shift in the phone inspector (#2662)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { editor, count, spacing, marker } = await openRowSpreadLayout(page, request, 'graphic-row-count-spread-phone');
  await expect(count).toBeVisible();
  await expect(marker(count)).toBeVisible();
  // The sheet settles before its fields are measured.
  await page.waitForTimeout(600);
  const fieldBox = async (input: Locator) => (await input.locator('xpath=ancestor::div[contains(@class, "MuiInputBase-root")]').boundingBox())!;
  const countBox = await fieldBox(count);
  const spacingBox = await fieldBox(spacing);
  await page.screenshot({ path: info.outputPath('row-count-auto-375.png'), animations: 'disabled' });
  await count.fill('3');
  await expect(spacing).toHaveValue('0,643');
  await expect(marker(spacing)).toBeVisible();
  // Width and height stay: the marker sits inside the input and moves nothing.
  const size = ({ width, height }: { width: number; height: number }) => ({ width, height });
  expect(size(await fieldBox(count))).toEqual(size(countBox));
  expect(size(await fieldBox(spacing))).toEqual(size(spacingBox));
  expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: info.outputPath('row-spacing-auto-375.png'), animations: 'disabled' });
});

test('edits a layout opened from the bed menu by keyboard and recovers from a failed save (#2349)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-layout-keyboard', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Reihenmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 300,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 3 },
  });

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`)).length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await selectGraphicDisplay(page, 'Aufgaben');
  await page.keyboard.press('Escape');

  // The bed menu selects the layout and focuses its fields; the direct edit keeps the view.
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Reihenbeet' })
    .getByRole('menuitem', { name: 'Anordnung von „Reihenmöhre“ bearbeiten' }).press('Enter');
  const editor = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  const length = editor.getByRole('textbox', { name: 'Länge (m)' });
  await expect(editor.getByRole('checkbox', { name: 'Reihen festlegen' })).toBeFocused();
  await editor.getByRole('button', { name: 'Position und Maße' }).press('Enter');
  await expect(length).toBeVisible();
  await expectGraphicDisplayMode(page, 'Aufgaben');

  // A failed save shows the shared localized error and restores the saved values on the canvas.
  const planPath = `**/api/planting-plans/${plan.id}/layout-placement/`;
  await page.route(planPath, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 400, json: {} }) : route.fallback());
  const failedSave = page.waitForResponse(response => response.url().endsWith(`/api/planting-plans/${plan.id}/layout-placement/`)
    && response.request().method() === 'POST');
  await length.fill('2');
  await length.press('Enter');
  expect((await failedSave).status()).toBe(400);
  await expect(editor.getByRole('alert')).toContainText(
    'Speichern fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
  );
  await expect(length).toHaveValue('3');
  await page.unroute(planPath);
  await length.fill('2');
  await length.press('Enter');
  await expect.poll(async () => Number((await apiRequest<{ layout: { length_m: string } }>(
    page, 'GET', `/planting-plans/${plan.id}/`)).layout.length_m)).toBe(2);
  await expect(editor.getByRole('alert')).toHaveCount(0);
  await expect(length).toHaveValue('2');
  await expectGraphicDisplayMode(page, 'Aufgaben');
});

test('hands a crop chosen in Add plants to the individual plant editor', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-add-plants-individual', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Einzelkohl', cultivation_types: ['direct_sowing', 'pre_cultivation'], cultivation_type: 'pre_cultivation',
    growth_duration_days: 80, harvest_duration_days: 10,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Aufgaben');
  await page.keyboard.press('Escape');
  // The chooser and the individual editor both stay inside the fullscreen workspace.
  await activateCanvasTool(page, 'Vollbild öffnen');
  const collapse = await expandCompactCanvasTools(page);
  await expect(page.getByRole('button', { name: 'Vollbild schließen' })).toBeVisible();
  await collapse?.click();
  const menuTarget = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await menuTarget.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Reihenbeet' });
  // One entry for area, rows and individual plants on a bed.
  await expect(menu.getByRole('menuitem', { name: 'Anbauplan hinzufügen' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Einzelpflanzen hinzufügen' })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
  // No chooser dialog: the planting editor opens inside the fullscreen workspace (#2117).
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const panel = individualPlantsPanel(page);
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
  await continueIndividualPlacement(page, 'Einzelkohl');
  await expectGraphicDisplayMode(page, 'Kulturen');
  // Without the crop's spacing, a row needs an explicit value instead of an invented default.
  await placementTool(panel, 'Reihe').click();
  const spacing = panel.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  await expect(spacing).toHaveValue('');
  await expect(spacing).toHaveAccessibleDescription('Einen positiven Abstand in Metern eingeben.');
  await expect(panel.getByRole('combobox', { name: 'Kultur (Sorte)' })).toContainText('Einzelkohl');
  await expect(panel.getByRole('combobox', { name: 'Anbauart' })).toContainText('Pflanzung mit gekauften Pflanzen');
  const plans = await apiRequest<{ results: unknown[] }>(page, 'GET', `/planting-plans/?bed=${bed.id}`);
  expect(plans.results).toHaveLength(0);
  // With Row chosen the editor saves on release, so it offers only Cancel until the first row is drawn (#2670, #2715).
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fertig', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expectGraphicDisplayMode(page, 'Aufgaben');
});

test('plans a bed from its menu: crops, zoomed to that bed', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-plan-bed', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 30, width_m: 20,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="menu"]')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Standort: Reihenhof', exact: true })).toBeVisible();
  const zoom = () => graphicZoom(page);
  const before = await zoom();

  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Reihenbeet' }).getByRole('menuitem', { name: 'Beet planen' }).click();
  await expectGraphicDisplayMode(page, 'Kulturen');
  await expect.poll(zoom).toBeGreaterThan(before * 2);
  // Back to the whole site with the existing fit control.
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(zoom).toBeLessThan(before * 1.5);
  await expectGraphicDisplayMode(page, 'Kulturen');
  await page.reload();
  await expectGraphicDisplayMode(page, 'Kulturen');
});

test('draws dense individual plants of a plan as one count at low zoom and zooms in on it', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-dense-plants', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 30, width_m: 20,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Dichtsalat', growth_duration_days: 300, harvest_duration_days: 10,
  });
  // 40 plants 5 cm apart: genuine positions, dense at the whole-site zoom.
  const positions = Array.from({ length: 40 }, (_, index) => ({
    x_m: (30 + (index % 8) * 5) / 100, y_m: (100 + Math.floor(index / 8) * 5) / 100,
  }));
  type IndividualPlan = { id: number; individual_positions: { id: string }[] };
  const plan = await apiRequest<IndividualPlan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, planting_date: `${year}-01-02`,
    placement_mode: 'individual_bed', cultivation_type: 'direct_sowing', individual_positions: positions,
  });
  await apiRequest(page, 'POST', '/tasks/', {
    title: 'Dichtsalat pflegen', due_date: `${year}-04-01`, status: 'pending', season: season.id, planting_plan: plan.id,
  });
  const sparse = await apiRequest<IndividualPlan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, planting_date: `${year}-01-02`,
    placement_mode: 'individual_bed', cultivation_type: 'direct_sowing',
    individual_positions: [{ x_m: 0.9, y_m: 1.8 }, { x_m: 0.9, y_m: 2.5 }],
  });
  const orchardCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Kronenapfel', life_cycle: 'perennial', standing_time_years: 15,
    estimated_canopy_diameter_m: 3.8, cultivation_types: ['pre_cultivation'],
  });
  const orchard = await apiRequest<IndividualPlan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: orchardCrop.id, parcel: field.id, planting_date: `${year}-01-02`,
    cultivation_type: 'purchased_transplant', estimated_canopy_diameter_m: 3.8,
    individual_positions: [{ x_m: 6, y_m: 8 }, { x_m: 11, y_m: 8 }],
  });
  await apiRequest(page, 'POST', '/tasks/', {
    title: 'Apfel pflegen', due_date: `${year}-04-01`, season: season.id, planting_plan: orchard.id,
  });
  const separated = await apiRequest<IndividualPlan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, parcel: field.id, planting_date: `${year}-01-02`,
    cultivation_type: 'direct_sowing', individual_positions: [{ x_m: 0.25, y_m: 8.5 }, { x_m: 9, y_m: 8.5 }],
  });
  await apiRequest(page, 'POST', '/tasks/', {
    title: 'Parzellensalat pflegen', due_date: `${year}-04-01`, season: season.id, planting_plan: separated.id,
  });
  const areaOnly = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, planting_date: `${year}-01-03`, area_usage_sqm: '0.30',
  });

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  const groups = (prefix: string) => page.evaluate(start => {
    const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
      getAttr(name: string): unknown; getClientRect(): { x: number; y: number; width: number; height: number };
    }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
    if (!stage) return [];
    const box = stage.container().getBoundingClientRect();
    return stage.find('Group, Circle, Rect, Text').filter(node => String(node.getAttr('data-testid') ?? '').startsWith(start))
      .map(node => {
        const rect = node.getClientRect();
        return { id: node.getAttr('data-testid') as string, count: node.getAttr('data-count') as number | undefined,
          urgency: node.getAttr('data-task-urgency') as string | undefined,
          text: node.getAttr('text') as string | undefined,
          x: box.x + rect.x + rect.width / 2, y: box.y + rect.y + rect.height / 2 };
      });
  }, prefix);

  const denseStems = new Set(plan.individual_positions.map(stem => `individual-stem-${stem.id}`));
  const visibleDenseStems = async () => (await groups('individual-stem-')).filter(stem => denseStems.has(stem.id));
  for (const mode of ['Kulturen', 'Kulturen & Aufgaben', 'Aufgaben']) {
    await selectGraphicDisplay(page, mode);
    await expect.poll(async () => (await groups(`individual-aggregate-${plan.id}`)).map(item => item.count)).toEqual([40]);
    expect(await visibleDenseStems()).toHaveLength(0);
    expect(await shapes(page, `bed-rect-${bed.id}`)).toHaveLength(1);
    // The automatic area strip also has an overdue planting task. It never contributes individual stems.
    const areas = await shapes(page, `crop-layout-region-${areaOnly.id}`);
    expect(areas.map(area => area.kind)).toEqual(['area']);
    expect(areas[0].urgency).toBe(mode.includes('Aufgaben') ? 'overdue' : undefined);
    const canopyKeys = new Set(orchard.individual_positions.map(stem => `individual-canopy-${stem.id}`));
    expect((await groups('individual-canopy-')).filter(node => canopyKeys.has(node.id))).toHaveLength(2);
    const orchardStemKeys = new Set(orchard.individual_positions.map(stem => `individual-stem-${stem.id}`));
    await expect.poll(async () => (await groups('individual-stem-'))
      .filter(node => orchardStemKeys.has(node.id) && node.urgency).length)
      .toBe(mode.includes('Aufgaben') ? 1 : 0);
    const orchardTaskMarkers = await groups(`individual-task-count-${orchard.id}`);
    if (mode.includes('Aufgaben')) {
      expect(orchardTaskMarkers.map(marker => marker.text)).toEqual([expect.stringMatching(/^[!◷→…] [1-9]\d*$/)]);
    } else {
      expect(orchardTaskMarkers).toHaveLength(0);
    }
    if (mode !== 'Aufgaben') {
      for (const stem of sparse.individual_positions) expect(await groups(`individual-stem-${stem.id}`)).toHaveLength(1);
    }
    const [selectedStem, neighbour] = plan.individual_positions;
    const selected = page.locator(`[data-graphical-object-target="plant:${selectedStem.id}"]`);
    await selected.press('Enter');
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => graphicSelectionMarker(page, `graphical-stem-selection-${selectedStem.id}`))
      .toMatchObject({ width: 3, scalesStroke: false, listening: false, dash: [] });
    expect(await graphicSelectionMarker(page, `graphical-stem-selection-${neighbour.id}`)).toBeNull();
    if (mode === 'Aufgaben') {
      expect((await groups(`individual-aggregate-${plan.id}`)).map(item => item.count)).toEqual([40]);
      expect(await visibleDenseStems()).toHaveLength(0);
    } else {
      await expect.poll(() => groups(`individual-stem-${selectedStem.id}`)).toHaveLength(1);
      expect(await groups(`individual-aggregate-${plan.id}`)).toHaveLength(0);
    }
    await page.keyboard.press('Escape');
    await expect(selected).toHaveAttribute('aria-pressed', 'false');
  }
  await whileTasksRefresh(page, async () => {
    expect((await groups(`individual-aggregate-${plan.id}`)).map(item => item.count)).toEqual([40]);
    expect(await groups(`individual-task-count-${orchard.id}`)).toHaveLength(1);
  });
  await selectGraphicDisplay(page, 'Kulturen');
  // The crop views reveal the real stems as the spacing becomes legible. Tasks retains the grouped badge.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  for (let step = 0; step < 32 && !((await visibleDenseStems()).length); step += 1) {
    const marker = await canvasInteractionPoint(page, `individual-aggregate-marker-${plan.id}`);
    await page.mouse.move(marker.x, marker.y);
    const before = await graphicZoom(page);
    await page.mouse.wheel(0, -100);
    await expect.poll(() => graphicZoom(page)).not.toBe(before);
  }
  expect((await visibleDenseStems()).length).toBeGreaterThan(0);
  expect(await groups(`individual-aggregate-${plan.id}`)).toHaveLength(0);
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect.poll(async () => (await visibleDenseStems()).length).toBeGreaterThan(0);
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect.poll(async () => (await groups(`individual-aggregate-${plan.id}`)).map(item => item.count)).toEqual([40]);
  expect(await visibleDenseStems()).toHaveLength(0);
  const saved = await apiRequest<{ individual_positions: unknown[] }>(page, 'GET', `/planting-plans/${plan.id}/`);
  expect(saved.individual_positions).toHaveLength(40);

  // Zoom around the second tree until the first stem is clipped but its canopy is still drawn.
  await page.keyboard.press('Escape');
  await activateCanvasTool(page, 'Alles einpassen');
  const [firstTree, secondTree] = orchard.individual_positions;
  const treeCentres = async () => Promise.all([firstTree, secondTree].map(async stem =>
    (await groups(`individual-stem-${stem.id}`))[0]));
  await expect.poll(async () => (await treeCentres()).filter(Boolean).length).toBe(2);
  const bounds = (await page.locator('.konvajs-content').boundingBox())!;
  const onCanvas = (point: { x: number; y: number }) => point.x >= bounds.x && point.x <= bounds.x + bounds.width
    && point.y >= bounds.y && point.y <= bounds.y + bounds.height;
  let [earlier, later] = await treeCentres();
  for (let step = 0; step < 12 && onCanvas(earlier); step += 1) {
    const distance = Math.hypot(earlier.x - later.x, earlier.y - later.y);
    await page.mouse.move(later.x, later.y);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => {
      [earlier, later] = await treeCentres();
      return earlier && later ? Math.hypot(earlier.x - later.x, earlier.y - later.y) : 0;
    }).toBeGreaterThan(distance);
  }
  expect(onCanvas(earlier)).toBe(false);
  expect(onCanvas(later)).toBe(true);
  expect(await groups(`individual-canopy-${firstTree.id}`)).toHaveLength(1);
  const [visibleTaskBadge] = await groups(`individual-task-count-${orchard.id}`);
  expect(visibleTaskBadge.x).toBeCloseTo(later.x, 0);
  expect(visibleTaskBadge.y).toBeCloseTo(later.y, 0);
  const [wholePlan] = await groups(`individual-aggregate-${separated.id}`);
  expect(wholePlan.count).toBe(2);
  const [wholePlanMarker] = await groups(`individual-aggregate-marker-${separated.id}`);
  expect(onCanvas(wholePlanMarker)).toBe(true);
  await page.mouse.click(wholePlanMarker.x, wholePlanMarker.y, { button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.mouse.click(wholePlanMarker.x, wholePlanMarker.y);
  await expect(page).toHaveURL(new RegExp(`/app/planting-plans/${separated.id}$`));
});

/** A point where a press reaches the shape itself, beside anything drawn over its centre. */
const exposedPoint = async (page: Page, testId: string) => {
  const point = await page.evaluate(id => {
    const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
      .find(item => item.container().isConnected)!;
    const shape = stage.findOne((node: import('konva').default.Node) => node.getAttr('data-testid') === id);
    if (!shape) return null;
    const box = stage.container().getBoundingClientRect();
    const rect = shape.getClientRect();
    for (let y = 0.1; y < 1; y += 0.1) {
      for (let x = 0.1; x < 1; x += 0.1) {
        const local = { x: rect.x + rect.width * x, y: rect.y + rect.height * y };
        const element = document.elementFromPoint(box.x + local.x, box.y + local.y);
        if (stage.getIntersection(local) === shape && element?.tagName === 'CANVAS') return { x: box.x + local.x, y: box.y + local.y };
      }
    }
    return null;
  }, testId);
  expect(point, `an exposed point of ${testId}`).not.toBeNull();
  return point!;
};

/** The planting layouts the canvas outlines as selected. */
const selectedLayouts = (page: Page) => page.evaluate(() => {
  const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
    .find(item => item.container().isConnected)!;
  return stage.find((node: import('konva').default.Node) => /^graphical-layout-selection-\d+$/.test(String(node.getAttr('data-testid') ?? '')))
    .map(node => Number(String(node.getAttr('data-testid')).split('-').at(-1))).sort((a, b) => a - b);
});

test('keeps the selected layout through zoom and fit until it is deselected on purpose (#2300)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plans, region, toolbar } = await openPlacedLayoutGroup(page, request, 'graphic-selection-camera');
  const writes: string[] = [];
  page.on('request', item => {
    if (item.method() !== 'GET' && item.url().includes('/api/')) writes.push(item.url());
  });
  const layout = plans[1].id;
  const point = await canvasInteractionPoint(page, region(layout));
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
  // The selection is the layout's editor (#2349).
  const details = page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');
  await expect(details).toBeVisible();
  const keepsSelection = async () => {
    await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
    await expect(details).toBeVisible();
  };
  const overview = await graphicZoom(page);

  // The wheel zooms across the footprint, row and plant-point detail levels, also with the layout off-screen.
  const empty = await emptyCanvasPoint(page);
  await page.mouse.move(empty.x, empty.y);
  for (let step = 0; step < 6; step++) await page.mouse.wheel(0, -120);
  await expect.poll(() => graphicZoom(page)).toBeGreaterThan(overview * 1.5);
  await keepsSelection();
  for (let step = 0; step < 3; step++) await page.mouse.wheel(0, 120);
  await keepsSelection();
  await activateCanvasTool(page, 'Hineinzoomen');
  await activateCanvasTool(page, 'Herauszoomen');
  await keepsSelection();
  await page.keyboard.press('+');
  await page.keyboard.press('-');
  await keepsSelection();

  // Middle-button and Space + drag pans (#2115) move the camera, not the selection.
  const cameraPosition = () => page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
      .find(item => item.container().isConnected)!;
    return { x: stage.x(), y: stage.y() };
  });
  const pan = async (button: 'middle' | 'left') => {
    const from = await emptyCanvasPoint(page);
    const start = await cameraPosition();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    await page.mouse.move(from.x - 30, from.y - 20, { steps: 4 });
    await page.mouse.up({ button });
    await expect.poll(async () => {
      const current = await cameraPosition();
      return Math.hypot(current.x - start.x, current.y - start.y);
    }).toBeGreaterThan(10);
  };
  await pan('middle');
  await keepsSelection();
  await page.keyboard.down('Space');
  await pan('left');
  await page.keyboard.up('Space');
  await keepsSelection();

  // A plain mouse drag over free canvas draws a selection box (#1779) instead of panning.
  const before = await graphicZoom(page);
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(() => graphicZoom(page)).not.toBe(before);
  await keepsSelection();
  expect(writes).toEqual([]);

  // Only an intentional action ends the selection: Escape, then a click on the empty canvas.
  await page.keyboard.press('Escape');
  await expect.poll(() => selectedLayouts(page)).toEqual([]);
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
  const free = await emptyCanvasPoint(page);
  await page.mouse.click(free.x, free.y);
  await expect.poll(() => selectedLayouts(page)).toEqual([]);

  // A multi-selection keeps its members through the same camera moves.
  for (const plan of plans) {
    const member = await canvasInteractionPoint(page, region(plan.id));
    await page.keyboard.down('Shift');
    await page.mouse.click(member.x, member.y);
    await page.keyboard.up('Shift');
  }
  await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
  const members = plans.map(plan => plan.id).sort((a, b) => a - b);
  await expect.poll(() => selectedLayouts(page)).toEqual(members);
  await page.mouse.move(free.x, free.y);
  await page.mouse.wheel(0, -240);
  await activateCanvasTool(page, 'Herauszoomen');
  await page.keyboard.press('+');
  await activateCanvasTool(page, 'Alles einpassen');
  await expect(toolbar).toContainText('2 Pflanzmuster ausgewählt');
  await expect.poll(() => selectedLayouts(page)).toEqual(members);
  expect(writes).toEqual([]);
});

test('pans the view while a selected layout is edited directly, without changing it (#2345, #2349)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plans, region } = await openPlacedLayoutGroup(page, request, 'graphic-camera-hand-tool');
  const writes: string[] = [];
  page.on('request', item => {
    if (item.method() !== 'GET' && item.url().includes('/api/')) writes.push(`${item.method()} ${item.url()}`);
  });
  const canvas = page.getByRole('region', { name: 'Standort: Musterhof', exact: true });
  const camera = () => page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
      .find(item => item.container().isConnected)!;
    return { x: stage.x(), y: stage.y() };
  });
  const expectPanned = async (action: () => Promise<void>) => {
    const start = await camera();
    await action();
    await expect.poll(async () => {
      const current = await camera();
      return Math.hypot(current.x - start.x, current.y - start.y);
    }).toBeGreaterThan(10);
  };
  const expectStill = async (action: () => Promise<void>) => {
    const start = await camera();
    await action();
    // Let a frame pass so a pan would have been applied.
    await page.evaluate(() => new Promise(requestAnimationFrame));
    expect(await camera()).toEqual(start);
  };
  // Zoomed in, the location fills the drawing; a hand-tool drag may start anywhere on it.
  const canvasSpot = async () => {
    const box = (await page.locator('.konvajs-content').first().boundingBox())!;
    return { x: box.x + box.width * 0.6, y: box.y + box.height * 0.75 };
  };
  const drag = async (button: 'left' | 'middle', from: { x: number; y: number }) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    await page.mouse.move(from.x - 40, from.y - 24, { steps: 5 });
    await page.mouse.up({ button });
  };

  // The fitted overview cannot pan further; zoom in first. Without a selection the plain arrows move the view.
  await activateCanvasTool(page, 'Hineinzoomen');
  await activateCanvasTool(page, 'Hineinzoomen');
  await expectPanned(() => canvas.press('ArrowLeft'));

  // Select the row layout: it is edited directly in the inspector (#2349).
  const layout = plans[1].id;
  const layoutPoint = await canvasInteractionPoint(page, region(layout));
  await page.mouse.click(layoutPoint.x, layoutPoint.y);
  await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
  const editor = page.getByRole('region', { name: 'Mustermöhre', exact: true }).getByTestId('graphical-crop-layout-inspector');
  const betweenRows = editor.getByRole('textbox', { name: 'Reihenabstand (m)' });
  await expect(betweenRows).toHaveValue('0,25');
  const keepsEditor = async () => {
    await expect(editor).toBeVisible();
    await expect(betweenRows).toHaveValue('0,25');
    await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
  };

  // In a number field Ctrl + arrow stays the field's own key.
  await expectStill(() => betweenRows.press('Control+ArrowLeft'));
  // With canvas focus Ctrl/⌘ + arrow moves the view and leaves the selected layout alone.
  await canvas.focus();
  await expectPanned(() => canvas.press('Control+ArrowLeft'));
  await expectPanned(() => canvas.press('Meta+ArrowUp'));
  await keepsEditor();

  // Space + drag and the middle button pan over the selected layout itself.
  const overLayout = await canvasInteractionPoint(page, region(layout));
  await canvas.focus();
  await page.keyboard.down('Space');
  await expectPanned(() => drag('left', overLayout));
  await page.keyboard.up('Space');
  await expectPanned(async () => drag('middle', await canvasInteractionPoint(page, region(layout))));
  await keepsEditor();

  // The hand tool pans with a plain drag over objects and empty space; H switches back. Beside the
  // sidebar the canvas tools are compact, so the choice sits in the disclosed tools.
  const tools = page.getByTestId('graphical-canvas-tools');
  const select = tools.getByRole('button', { name: 'Auswählen', exact: true });
  const hand = tools.getByRole('button', { name: 'Ansicht verschieben', exact: true });
  const trigger = tools.getByRole('button', { name: 'Weitere Grafikwerkzeuge', exact: true });
  await expandCompactCanvasTools(page);
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await hand.hover();
  // The disclosure trigger's tooltip may still be fading out beside the new one.
  await expect(page.getByRole('tooltip').filter({ hasText: 'Ansicht verschieben' }))
    .toHaveText('Ansicht verschieben (H oder Leertaste halten + ziehen)');
  await hand.click();
  await expect(hand).toHaveAttribute('aria-pressed', 'true');
  await expect(select).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.konvajs-content').first()).toHaveCSS('cursor', 'grab');
  await expectPanned(async () => drag('left', await canvasInteractionPoint(page, region(layout))));
  // The press closed the disclosure; its trigger shows the active hand.
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toHaveAttribute('aria-description', 'Ansicht verschieben · Aktiv');
  await expectPanned(async () => drag('left', await canvasInteractionPoint(page, region(plans[0].id))));
  await expectPanned(async () => drag('left', await canvasSpot()));
  await keepsEditor();

  // Escape ends a hand-tool pan in progress; the selection and the tool stay.
  const from = await canvasSpot();
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x - 20, from.y - 10, { steps: 2 });
  await page.keyboard.press('Escape');
  const ended = await camera();
  await page.mouse.move(from.x - 60, from.y - 40, { steps: 3 });
  await page.mouse.up();
  expect(await camera()).toEqual(ended);
  await expect(trigger).toHaveAttribute('aria-description', 'Ansicht verschieben · Aktiv');
  await keepsEditor();

  await canvas.press('h');
  await expect(trigger).not.toHaveAttribute('aria-description');
  await expect(page.locator('.konvajs-content').first()).not.toHaveCSS('cursor', 'grab');
  await expandCompactCanvasTools(page);
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  // None of it changed the layout: nothing was saved.
  expect(writes).toEqual([]);
  // A plain arrow with canvas focus belongs to the selected layout, not to the view.
  await expectStill(async () => {
    await canvas.focus();
    await page.keyboard.down('ArrowLeft');
    await page.keyboard.up('ArrowLeft');
  });
});

test('keeps the selected bed in Edit areas through zoom and fit (#2300)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { field } = await openPlacedLayoutGroup(page, request, 'graphic-selection-camera-edit');
  await toggleGraphicEdit(page, true);
  const beds = await apiRequest<{ results: { id: number; name: string; field: number }[] }>(page, 'GET', '/beds/');
  const bed = beds.results.find(item => item.field === field.id && item.name === 'Anderes Beet')!;
  await expect.poll(() => page.evaluate(id => Boolean((window as unknown as { Konva: { stages: import('konva').default.Stage[] } })
    .Konva.stages.find(item => item.container().isConnected)?.findOne((node: import('konva').default.Node) => node.getAttr('data-testid') === id)),
  `bed-rect-${bed.id}`)).toBe(true);
  const point = await exposedPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.click(point.x, point.y);
  // A selected area shows its dimensions on the canvas and in the inspector.
  const marker = () => graphicSelectionMarker(page, 'graphical-dimension-preview');
  const inspector = page.getByRole('region', { name: 'Abmessungen von „Anderes Beet“', exact: true });
  await expect.poll(marker).not.toBeNull();
  await expect(inspector).toBeVisible();
  const empty = await emptyCanvasPoint(page);
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.wheel(0, -360);
  await page.mouse.wheel(0, 120);
  await activateCanvasTool(page, 'Hineinzoomen');
  await page.keyboard.press('-');
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(marker).not.toBeNull();
  await expect(inspector).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(marker).toBeNull();
});

test('fits a crop layout link bed and handles when plans resolve before layouts (#2391)', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'graphic-layout-link-zoom', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Linkzoomhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Linkzoomparzelle', location: location.id, length_m: 8, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Linkzoombeet', field: field.id, length_m: 5, width_m: 2.4,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Linkzoommöhre', cultivation_type: 'direct_sowing', growth_duration_days: 100,
    row_spacing_m: 0.25, distance_within_row_m: 0.1,
  });
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-04-01`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0.7, y_m: 1.5, width_m: 1, length_m: 2 },
  });

  await page.clock.setFixedTime(new Date(year, 4, 1, 12));
  const layoutsPath = `/api/locations/${location.id}/layouts/`;
  const matchLayouts = (url: URL) => url.pathname === layoutsPath;

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 900 },
    { width: 768, height: 900 },
    { width: 375, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    let releasePlans!: () => void;
    const plansResolved = new Promise<void>(resolve => { releasePlans = resolve; });
    const onResponse = (response: import('@playwright/test').Response) => {
      const url = new URL(response.url());
      if (url.pathname === '/api/planting-plans/' && url.searchParams.get('location') === String(location.id)) {
        releasePlans();
      }
    };
    const onLayouts = async (route: import('@playwright/test').Route) => {
      await plansResolved;
      await route.continue();
    };
    page.on('response', onResponse);
    await page.route(matchLayouts, onLayouts);
    try {
      await page.goto(`/app/fields-beds?cropLayoutPlan=${plan.id}&locationId=${location.id}`);
      await expect(page.getByTestId('graphical-crop-layout-inspector')).toBeVisible();
      await expect.poll(async () => page.evaluate(bedId => {
        const stage = (window as unknown as { Konva?: { stages: import('konva').default.Stage[] } }).Konva?.stages
          .find(item => item.container()?.isConnected);
        const bedNode = stage?.findOne((node: import('konva').default.Node) => node.getAttr('data-testid') === `bed-rect-${bedId}`);
        const transformer = stage?.findOne<import('konva').default.Transformer>('Transformer');
        if (!stage || !bedNode || !transformer) return { ready: false as const };
        const width = stage.width();
        const height = stage.height();
        const inside = (rect: { x: number; y: number; width: number; height: number }) => (
          rect.x >= -1 && rect.y >= -1 && rect.x + rect.width <= width + 1 && rect.y + rect.height <= height + 1
        );
        const anchors = ['top-left', 'top-right', 'bottom-left', 'bottom-right'].map(name => {
          const anchor = transformer.findOne(`.${name}`);
          return anchor ? inside(anchor.getClientRect()) : false;
        });
        return {
          ready: true as const,
          stageWidth: width,
          stageHeight: height,
          scale: stage.scaleX(),
          bedInside: inside(bedNode.getClientRect()),
          allHandlesInside: anchors.every(Boolean),
        };
      }, bed.id)).toMatchObject({ ready: true, bedInside: true, allHandlesInside: true });

      if (viewport.width === 1440) {
        const metrics = await page.evaluate(() => {
          const stage = (window as unknown as { Konva?: { stages: import('konva').default.Stage[] } }).Konva?.stages
            .find(item => item.container()?.isConnected);
          return stage ? { width: stage.width(), scale: stage.scaleX() } : null;
        });
        expect(metrics).not.toBeNull();
        // 5 m bed at 18 px/m = 90 world px; desktop horizontal fit padding = 24 + (24 + 120) = 168 px.
        const expectedScale = (metrics!.width - 168) / 90;
        expect(Math.abs(metrics!.scale - expectedScale)).toBeLessThan(0.15);
        expect(await graphicZoom(page)).toBeLessThan(10);
      }
    } finally {
      releasePlans();
      page.off('response', onResponse);
      await page.unroute(matchLayouts, onLayouts);
    }
  }
});

test('fills whole area of offset beds and parcels in a measured location without float noise (#3404)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-fill-offset-area', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'OffsetSalat', cultivation_types: ['direct_sowing'], growth_duration_days: 50,
    harvest_duration_days: 10, row_spacing_m: 0.3, distance_within_row_m: 0.25,
  });
  const blockerCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Belegung', cultivation_types: ['direct_sowing'], growth_duration_days: 50,
    harvest_duration_days: 10,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Versatzhof', width_m: 40, length_m: 30,
  });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Beetparzelle', location: location.id, width_m: 20, length_m: 20,
  });
  const emptyParcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Freie Parzelle', location: location.id, width_m: 12.6, length_m: 15.2,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Versatzbeet', field: parcel.id, width_m: 1.2, length_m: 10,
  });
  const occupiedBed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Belegtes Beet', field: parcel.id, width_m: 1.2, length_m: 1.2,
  });
  // Place parcels and beds away from the location origin so location-frame subtraction triggers IEEE-754 noise.
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 24, y: 36 },
    field_layouts: [
      { field: parcel.id, x: 54, y: 90 },
      { field: emptyParcel.id, x: 450, y: 90 },
    ],
    bed_layouts: [
      { bed: bed.id, x: 15, y: 12 },
      { bed: occupiedBed.id, x: 90, y: 48 },
    ],
  });
  await apiRequest(page, 'POST', '/planting-plans/', {
    season: season.id, crop: blockerCrop.id, bed: occupiedBed.id, cultivation_type: 'direct_sowing',
    planting_date: `${year}-05-15`, area_usage_sqm: '0.20',
  });

  await page.clock.setFixedTime(new Date(year, 4, 15, 12));
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Versatzhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen');
  await expect(page.getByRole('menu')).toHaveCount(0);

  const editor = individualPlantsPanel(page);
  const toolbar = page.getByTestId('graphical-crop-layout');
  const openFill = async (targetKey: string, menuName: string) => {
    await page.locator(`[data-graphical-object-target="${targetKey}"]`).press('Shift+F10');
    await page.getByRole('menu', { name: menuName }).getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
    await continueIndividualPlacement(page, 'OffsetSalat');
    await editor.getByLabel('Aussaattermin').fill(`${year}-05-15`);
    await placementTool(editor, 'Bereich').click();
    await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
    await expect(toolbar).toBeVisible();
  };

  // 1. Empty 10 × 1.2 m bed at non-zero offset saves cleanly with exact dimensions.
  await openFill(`bed:${bed.id}`, 'Versatzbeet');
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await expect(toolbar.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(toolbar).toBeHidden();
  const bedPlans = await apiRequest<{ results: Array<{ layout: { kind: string; x_m: string; y_m: string; width_m: string; length_m: string } }> }>(
    page, 'GET', `/planting-plans/?bed=${bed.id}`,
  );
  expect(bedPlans.results).toEqual([expect.objectContaining({
    layout: expect.objectContaining({ kind: 'rows', x_m: '0.00', y_m: '0.00', width_m: '1.20', length_m: '10.00' }),
  })]);

  // 2. Empty offset parcel saves cleanly with exact dimensions.
  await openFill(`field:${emptyParcel.id}`, 'Freie Parzelle');
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await expect(toolbar.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(toolbar).toBeHidden();
  const parcelPlans = await apiRequest<{ results: Array<{ parcel: number | null; layout: { kind: string; x_m: string; y_m: string; width_m: string; length_m: string } }> }>(
    page, 'GET', `/planting-plans/?crop=${crop.id}`,
  );
  expect(parcelPlans.results.find(plan => plan.parcel === emptyParcel.id)).toMatchObject({
    layout: { kind: 'rows', x_m: '0.00', y_m: '0.00', width_m: '12.60', length_m: '15.20' },
  });

  // 3. Already-occupied 1.2 × 1.2 m bed at non-zero offset is refused for bed capacity, not a generic error.
  await openFill(`bed:${occupiedBed.id}`, 'Belegtes Beet');
  const alert = toolbar.getByRole('alert');
  await expect(alert).toContainText('Die Beetfläche reicht in diesem Zeitraum nicht');
  await expect(alert).not.toContainText('Das hätte nicht passieren dürfen');
  await toolbar.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(toolbar).toBeHidden();
});

test.describe('selection and the camera on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true });

  test('keeps a tapped layout through pinch and one-finger pan until another object is tapped (#2300)', async ({
    browserName, page, request,
  }, info) => {
    test.skip(browserName !== 'chromium', 'The pinch uses Chromium CDP.');
    const { plans, region, field, bed } = await openPlacedLayoutGroup(page, request, 'graphic-selection-camera-touch');
    const layout = plans[1].id;
    const point = await canvasInteractionPoint(page, region(layout));
    await page.touchscreen.tap(point.x, point.y);
    const preview = page.getByTestId('graphical-object-preview');
    await expect(preview).toContainText('Mustermöhre');
    await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
    // Only the tapped layout is outlined; its bed and parcel stay unselected (#2305).
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${layout}`]);
    for (const key of [`bed:${bed.id}`, `field:${field.id}`]) {
      await expect(page.locator(`[data-graphical-object-target="${key}"]`)).toHaveAttribute('aria-pressed', 'false');
    }
    await page.screenshot({ path: info.outputPath('exact-layout-selection-phone.png'), animations: 'disabled' });
    const overview = await graphicZoom(page);
    const center = await emptyCanvasPoint(page);
    const fingers = (separation: number) => [{ id: 0, x: center.x - separation, y: center.y },
      { id: 1, x: center.x + separation, y: center.y }];
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(20) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(35) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(50) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => graphicZoom(page)).toBeGreaterThan(overview * 1.3);
    await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
    await expect(preview).toContainText('Mustermöhre');
    const from = await emptyCanvasPoint(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (const dx of [10, 20, 30]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + dx, y: from.y }] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await activateCanvasTool(page, 'Herauszoomen', 'touch');
    await expect.poll(() => selectedLayouts(page)).toEqual([layout]);
    await expect(preview).toContainText('Mustermöhre');
    // Tapping another object replaces the selection.
    const parcel = await exposedPoint(page, `field-rect-${field.id}`);
    await page.touchscreen.tap(parcel.x, parcel.y);
    await expect.poll(() => selectedLayouts(page)).toEqual([]);
    await expect(preview).toContainText('Musterparzelle');
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`field:${field.id}`]);
  });
});

for (const [when, offset] of [['future', 1], ['past', -1]] as const) {
  test(`opens a ${when} season with its planned crops visible (#3329)`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `graphic-default-date-${when}`, { loginAsAdmin: true });
    // The only season of the project, so it is the selected one although it does not contain today.
    const year = new Date().getFullYear() + offset;
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Zukunftshof' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Zukunftsparzelle', location: location.id, length_m: 6, width_m: 4,
    });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Zukunftsbeet', field: field.id, length_m: 3, width_m: 1.2,
    });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Maimöhre', cultivation_type: 'direct_sowing', growth_duration_days: 40,
      row_spacing_m: 0.25, distance_within_row_m: 0.04,
    });
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: bed.id, crop: crop.id, cultivation_type: 'direct_sowing',
      planting_date: `${year}-05-01`, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 0.7, length_m: 1.8 },
    });
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
    await page.getByRole('option', { name: 'Zukunftshof', exact: true }).click();
    await selectGraphicDisplay(page, 'Kulturen');

    const date = page.getByTestId('graphical-crop-date');
    await expect(date).toHaveAccessibleName('Stichtag für Kulturen · Ganze Saison');
    await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`)).length).toBeGreaterThan(0);

    // A day the user chooses stays, also after leaving Graphic and coming back.
    await date.click();
    const dialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
    await dialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
    await dialog.getByLabel('Stichtag', { exact: true }).fill(`${year}-02-10`);
    await page.keyboard.press('Escape');
    await expect(date).toHaveAccessibleName(new RegExp(`10\\.0?2\\.${year}`));
    await openPlanningDestination(page, 'planting-plans');
    await page.goBack();
    await expect(date).toHaveAccessibleName(new RegExp(`10\\.0?2\\.${year}`));
  });
}

test('says when a layout link leads outside the active project (#3441)', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'graphic-foreign-layout-link', { loginAsAdmin: true });
  const addLocation = async (name: string) => {
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name });
    await apiRequest(page, 'POST', '/fields/', { name: `${name} Parzelle`, location: location.id, length_m: 8, width_m: 6 });
    return location;
  };
  const linked = await addLocation('Verlinkter Hof');
  const other = await apiRequest<{ id: number }>(page, 'POST', '/projects/', { name: 'Zweiter Betrieb' });
  await page.evaluate(id => localStorage.setItem('activeProjectId', String(id)), other.id);
  await addLocation('Eigener Hof');

  for (const parameter of ['cropLayoutPlan', 'individualPlan']) {
    await page.goto(`/app/graphic-planning?${parameter}=999999&locationId=${linked.id}`);
    const notice = page.getByRole('alert').filter({ hasText: 'im aktiven Projekt nicht verfügbar' });
    await expect(notice).toHaveCount(1);
    await expect(page.locator('.konvajs-content')).toBeVisible();
    await expect(page.getByText('Verlinkter Hof')).toHaveCount(0);
  }
});
