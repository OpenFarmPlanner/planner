import { expect, test, type CDPSession, type Page } from '@playwright/test';
import type Konva from 'konva';
import { openPlanningDestination } from './planning-navigation';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, graphicSelectionKeys,
  loginWithDeterministicProject, selectGraphicDisplay, toggleGraphicEdit, waitForGraphicWriteIdle,
} from './utils';

interface CanvasNodeBox {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  screenX: number;
  screenY: number;
  points?: number[];
  stageScale: number;
}

async function nodeBox(page: Page, testId: string): Promise<CanvasNodeBox | null> {
  return page.evaluate(id => {
    const konva = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva;
    const stage = konva?.stages.find(item => item.container()?.isConnected);
    if (!stage) return null;
    const node = stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === id);
    if (!node) return null;
    const container = stage.container().getBoundingClientRect();
    const bounds = node.getClientRect();
    const points = node.getClassName() === 'Line' ? (node as Konva.Line).points() : undefined;
    return {
      id,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      screenX: container.left + bounds.x + bounds.width / 2,
      screenY: container.top + bounds.y + bounds.height / 2,
      points,
      stageScale: stage.scaleX(),
    };
  }, testId);
}

async function bedNameTextPoint(page: Page, bedId: number): Promise<{ x: number; y: number; rightOfTextX: number } | null> {
  return page.evaluate(id => {
    const konva = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva;
    const stage = konva?.stages.find(item => item.container()?.isConnected);
    if (!stage) return null;
    const label = stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === `bed-label-${id}`) as Konva.Text | undefined;
    const bed = stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === `bed-rect-${id}`);
    if (!label || !bed) return null;
    const container = stage.container().getBoundingClientRect();
    const labelBounds = label.getClientRect();
    const bedBounds = bed.getClientRect();
    const textWidth = Math.min(labelBounds.width, Math.max(12, label.measureSize(label.text()).width));
    return {
      x: container.left + labelBounds.x + textWidth / 2,
      y: container.top + labelBounds.y + labelBounds.height / 2,
      rightOfTextX: container.left + Math.min(bedBounds.x + bedBounds.width - 8, labelBounds.x + textWidth + 32),
    };
  }, bedId);
}

async function stageContainerCursor(page: Page): Promise<string> {
  return page.evaluate(() => {
    const konva = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva;
    const stage = konva?.stages.find(item => item.container()?.isConnected);
    return stage?.container().style.cursor ?? '';
  });
}

async function selectLocation(page: Page, name: string) {
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

const waitForLayoutPatch = (page: Page, locationId: number) =>
  page.waitForResponse(res => res.request().method() === 'PATCH' && res.url().endsWith(`/locations/${locationId}/layouts/`));

async function touchTap(cdp: CDPSession, x: number, y: number) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function touchDrag(cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, steps = 10) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from.x, y: from.y, id: 1 }] });
  for (let step = 1; step <= steps; step += 1) {
    const x = from.x + ((to.x - from.x) * step) / steps;
    const y = from.y + ((to.y - from.y) * step) / steps;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 1 }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function setupCoveredParcelFixture(
  page: Page,
  request: Parameters<typeof loginWithDeterministicProject>[1],
  scenario: string,
) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'VolleFlächeHof', width_m: 30, length_m: 20, snap_to_path_spacing: false,
  });
  const coveredParcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Volle Parzelle', location: location.id, width_m: 9, length_m: 10,
  });
  const fullBed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Vollbeet', field: coveredParcel.id, width_m: 9, length_m: 10,
  });
  const partialParcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Teilparzelle', location: location.id, width_m: 8, length_m: 10,
  });
  const partialBed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Halbbeet', field: partialParcel.id, width_m: 3, length_m: 4,
  });
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [
      { field: coveredParcel.id, x: 40, y: 60 },
      { field: partialParcel.id, x: 300, y: 60 },
    ],
    bed_layouts: [
      { bed: fullBed.id, x: 0, y: 0 },
      { bed: partialBed.id, x: 0, y: 0 },
    ],
  });
  await page.goto('/app/fields-beds');
  const layoutsLoaded = page.waitForResponse(res => res.url().endsWith(`/locations/${location.id}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'VolleFlächeHof');
  await layoutsLoaded;
  await page.waitForLoadState('networkidle');
  return { location, coveredParcel, fullBed, partialParcel, partialBed };
}

async function setupCoveredBedFixture(
  page: Page,
  request: Parameters<typeof loginWithDeterministicProject>[1],
  scenario: string,
  options: { withTargetBed?: boolean } = {},
) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'PflanzbeetHof', width_m: 20, length_m: 15, snap_to_path_spacing: false,
  });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Gemüseparzelle', location: location.id, width_m: options.withTargetBed ? 16 : 6, length_m: options.withTargetBed ? 9 : 8,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Salatbeet', field: parcel.id, width_m: 6, length_m: 8,
  });
  const targetBed = options.withTargetBed
    ? await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name: 'Zielbeet', field: parcel.id, width_m: 7, length_m: 9,
      })
    : null;
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Kopfsalat', cultivation_type: 'direct_sowing', growth_duration_days: 90,
    row_spacing_m: 0.3, distance_within_row_m: 0.25,
  });
  const plan = await apiRequest<{ id: number; layout: { x_m: string; y_m: string; width_m: string; length_m: string } }>(
    page, 'POST', '/planting-plans/', {
      crop: crop.id, bed: bed.id, season: season.id,
      planting_date: `${year}-04-10`, cultivation_type: 'direct_sowing',
      layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 6, length_m: 8 },
    },
  );
  await apiRequest(page, 'POST', '/tasks/', {
    title: 'Salatbeet gießen', bed: bed.id, season: season.id, due_date: `${year}-05-15`,
  });
  await page.clock.setFixedTime(new Date(year, 4, 15, 12));
  await page.goto('/app/fields-beds');
  const layoutsLoaded = page.waitForResponse(res => res.url().endsWith(`/locations/${location.id}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await selectLocation(page, 'PflanzbeetHof');
  await layoutsLoaded;
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await page.waitForLoadState('networkidle');
  return { location, parcel, bed, targetBed, plan };
}

test('covered parcel in Edit areas: select and drag by outside name, selected-parcel bed drag, link up, undo (#2742)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, coveredParcel, fullBed, partialParcel, partialBed } = await setupCoveredParcelFixture(
    page, request, 'covered-parcel-desktop',
  );
  await toggleGraphicEdit(page, 'mouse');

  const label = await nodeBox(page, `field-label-${coveredParcel.id}`);
  expect(label).not.toBeNull();

  // Hovering the parcel name shows move cursor.
  await page.mouse.move(label!.screenX, label!.screenY);
  await expect.poll(() => stageContainerCursor(page)).toBe('move');

  // Clicking the parcel name selects the parcel and opens its measurements.
  await page.mouse.click(label!.screenX, label!.screenY);
  const toolbar = page.getByTestId('graphical-area-dimensions');
  await expect(toolbar.getByRole('heading')).toHaveText('Volle Parzelle');

  // Leader line is never a target: clear selection then click leader midpoint — it passes through to the location, not the parcel.
  const leader = await nodeBox(page, `field-label-${coveredParcel.id}-leader`);
  if (leader?.points && leader.points.length >= 4) {
    await page.keyboard.press('Escape');
    await expect(toolbar).toHaveCount(0);
    await page.mouse.click(leader.screenX, leader.screenY);
    expect(await graphicSelectionKeys(page)).not.toContain(`field:${coveredParcel.id}`);
    if (await toolbar.count()) {
      await expect(toolbar.getByRole('heading')).not.toHaveText('Volle Parzelle');
    }
  }

  // Dragging the covered parcel by its name moves parcel + bed together and saves the dropped position.
  const parcelBefore = (await nodeBox(page, `field-rect-${coveredParcel.id}`))!;
  const bedBefore = (await nodeBox(page, `bed-rect-${fullBed.id}`))!;
  const nameBefore = (await nodeBox(page, `field-label-${coveredParcel.id}`))!;
  const moveSave = waitForLayoutPatch(page, location.id);
  await page.mouse.move(nameBefore.screenX, nameBefore.screenY);
  await page.mouse.down();
  await page.mouse.move(nameBefore.screenX + 48, nameBefore.screenY + 32, { steps: 10 });
  await page.mouse.up();
  expect((await moveSave).ok()).toBe(true);

  const parcelAfter = (await nodeBox(page, `field-rect-${coveredParcel.id}`))!;
  const bedAfter = (await nodeBox(page, `bed-rect-${fullBed.id}`))!;
  expect(parcelAfter.x - parcelBefore.x).toBeGreaterThan(25);
  expect(parcelAfter.y - parcelBefore.y).toBeGreaterThan(15);
  // Bed keeps its exact position inside the parcel.
  expect(Math.abs((bedAfter.x - parcelAfter.x) - (bedBefore.x - parcelBefore.x))).toBeLessThan(2);
  expect(Math.abs((bedAfter.y - parcelAfter.y) - (bedBefore.y - parcelBefore.y))).toBeLessThan(2);

  // Undo restores the parcel position in one step. Ctrl+Z is ignored until the save has finished.
  await waitForGraphicWriteIdle(page, 'undo');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Math.abs(((await nodeBox(page, `field-rect-${coveredParcel.id}`))!).x - parcelBefore.x)).toBeLessThan(2);
  // The checked undo keeps the workspace busy until its refreshes finish (#2873).
  await waitForGraphicWriteIdle(page, 'redo');

  // Partly filled parcel: select parcel -> drag starting on its bed moves parcel; plain click selects bed, next drag moves bed.
  const partialLabel = (await nodeBox(page, `field-label-${partialParcel.id}`))!;
  await page.mouse.click(partialLabel.screenX, partialLabel.screenY);
  await expect(toolbar.getByRole('heading')).toHaveText('Teilparzelle');

  const partialParcelBefore = (await nodeBox(page, `field-rect-${partialParcel.id}`))!;
  const partialBedPoint = await canvasInteractionPoint(page, `bed-rect-${partialBed.id}`);
  const parcelMoveByBed = waitForLayoutPatch(page, location.id);
  await page.mouse.move(partialBedPoint.x, partialBedPoint.y);
  await page.mouse.down();
  await page.mouse.move(partialBedPoint.x, partialBedPoint.y + 36, { steps: 10 });
  await page.mouse.up();
  expect((await parcelMoveByBed).ok()).toBe(true);
  const partialParcelAfter = (await nodeBox(page, `field-rect-${partialParcel.id}`))!;
  expect(partialParcelAfter.y - partialParcelBefore.y).toBeGreaterThan(15);
  // The area is in place before the save has finished, and until then a click on an area is ignored.
  await waitForGraphicWriteIdle(page, 'undo');

  // Plain click on bed inside selected parcel selects the bed and shows the parent parcel link.
  const partialBedNow = await canvasInteractionPoint(page, `bed-rect-${partialBed.id}`);
  await page.mouse.click(partialBedNow.x, partialBedNow.y);
  await expect(toolbar.getByRole('heading')).toHaveText('Halbbeet');
  const parentLink = toolbar.getByRole('button', { name: 'Parzelle: Teilparzelle' });
  await expect(parentLink).toBeVisible();

  // Keyboard activation of the parcel link selects the parcel.
  await parentLink.focus();
  await page.keyboard.press('Enter');
  await expect(toolbar.getByRole('heading')).toHaveText('Teilparzelle');
});

test('parcel + bed selected together dragged by bed moves 1:1 without double-moving, across Escape, Undo and rotated view (#2742)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, partialParcel, partialBed } = await setupCoveredParcelFixture(
    page, request, 'parcel-bed-double-move-desktop',
  );
  await toggleGraphicEdit(page, 'mouse');

  const checkJointDrag = async (dx: number, dy: number) => {
    let lastTargets: { lx: number; ly: number; bx: number; by: number } | null = null;
    await expect.poll(async () => {
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const curLabel = await nodeBox(page, `field-label-${partialParcel.id}`);
      const curBedPt = await canvasInteractionPoint(page, `bed-rect-${partialBed.id}`).catch(() => null);
      if (!curLabel || !curBedPt) {
        lastTargets = null;
        return false;
      }
      const stable = lastTargets !== null
        && Math.abs(lastTargets.lx - curLabel.screenX) <= 0.5
        && Math.abs(lastTargets.ly - curLabel.screenY) <= 0.5
        && Math.abs(lastTargets.bx - curBedPt.x) <= 0.5
        && Math.abs(lastTargets.by - curBedPt.y) <= 0.5;
      lastTargets = { lx: curLabel.screenX, ly: curLabel.screenY, bx: curBedPt.x, by: curBedPt.y };
      return stable;
    }).toBe(true);
    const label = (await nodeBox(page, `field-label-${partialParcel.id}`))!;
    const bedPt = await canvasInteractionPoint(page, `bed-rect-${partialBed.id}`);
    await page.mouse.click(label.screenX, label.screenY);
    await page.keyboard.down('Shift');
    await page.mouse.click(bedPt.x, bedPt.y);
    await page.keyboard.up('Shift');

    await expect.poll(() => graphicSelectionKeys(page)).toEqual(
      expect.arrayContaining([`field:${partialParcel.id}`, `bed:${partialBed.id}`]),
    );

    let lastDrag: { px: number; py: number; bx: number; by: number; sx: number; sy: number } | null = null;
    await expect.poll(async () => {
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const curParcel = await nodeBox(page, `field-rect-${partialParcel.id}`);
      const curBed = await nodeBox(page, `bed-rect-${partialBed.id}`);
      const curFrom = await canvasInteractionPoint(page, `bed-rect-${partialBed.id}`).catch(() => null);
      if (!curParcel || !curBed || !curFrom) {
        lastDrag = null;
        return false;
      }
      const stable = lastDrag !== null
        && Math.abs(lastDrag.px - curParcel.x) <= 0.5
        && Math.abs(lastDrag.py - curParcel.y) <= 0.5
        && Math.abs(lastDrag.bx - curBed.x) <= 0.5
        && Math.abs(lastDrag.by - curBed.y) <= 0.5
        && Math.abs(lastDrag.sx - curFrom.x) <= 0.5
        && Math.abs(lastDrag.sy - curFrom.y) <= 0.5;
      lastDrag = { px: curParcel.x, py: curParcel.y, bx: curBed.x, by: curBed.y, sx: curFrom.x, sy: curFrom.y };
      return stable;
    }).toBe(true);
    const parcelStart = (await nodeBox(page, `field-rect-${partialParcel.id}`))!;
    const bedStart = (await nodeBox(page, `bed-rect-${partialBed.id}`))!;
    const dragFrom = await canvasInteractionPoint(page, `bed-rect-${partialBed.id}`);

    // Drag mid-flight: parcel follows 1:1, bed keeps exact relative position, bed selection outline stays visible.
    await page.mouse.move(dragFrom.x, dragFrom.y);
    await page.mouse.down();
    await page.mouse.move(dragFrom.x + dx, dragFrom.y + dy, { steps: 12 });

    await expect.poll(async () => {
      const parcelDuring = await nodeBox(page, `field-rect-${partialParcel.id}`);
      const bedDuring = await nodeBox(page, `bed-rect-${partialBed.id}`);
      if (!parcelDuring || !bedDuring) return false;
      return Math.abs((parcelDuring.x - parcelStart.x) - dx) < 6
        && Math.abs((parcelDuring.y - parcelStart.y) - dy) < 6
        && Math.abs((bedDuring.x - parcelDuring.x) - (bedStart.x - parcelStart.x)) < 2
        && Math.abs((bedDuring.y - parcelDuring.y) - (bedStart.y - parcelStart.y)) < 2;
    }).toBe(true);
    await expect.poll(() => graphicSelectionKeys(page)).toEqual(
      expect.arrayContaining([`field:${partialParcel.id}`, `bed:${partialBed.id}`]),
    );

    // Escape cancels cleanly and restores both rectangles.
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect.poll(async () => {
      const parcelEscaped = await nodeBox(page, `field-rect-${partialParcel.id}`);
      const bedEscaped = await nodeBox(page, `bed-rect-${partialBed.id}`);
      if (!parcelEscaped || !bedEscaped) return false;
      return Math.abs(parcelEscaped.x - parcelStart.x) < 2 && Math.abs(bedEscaped.x - bedStart.x) < 2;
    }).toBe(true);

    // Repeat and drop to save: saved position matches drop, and Undo restores in one step.
    const saved = waitForLayoutPatch(page, location.id);
    await page.mouse.move(dragFrom.x, dragFrom.y);
    await page.mouse.down();
    await page.mouse.move(dragFrom.x + dx, dragFrom.y + dy, { steps: 12 });
    await page.mouse.up();
    expect((await saved).ok()).toBe(true);

    await expect.poll(async () => {
      const parcelDropped = await nodeBox(page, `field-rect-${partialParcel.id}`);
      const bedDropped = await nodeBox(page, `bed-rect-${partialBed.id}`);
      if (!parcelDropped || !bedDropped) return false;
      return Math.abs((parcelDropped.x - parcelStart.x) - dx) < 6
        && Math.abs((bedDropped.x - parcelDropped.x) - (bedStart.x - parcelStart.x)) < 2;
    }).toBe(true);

    // Ctrl+Z is ignored until the save has finished.
    await waitForGraphicWriteIdle(page, 'undo');
    await page.keyboard.press('Control+z');
    await expect.poll(async () => Math.abs(((await nodeBox(page, `field-rect-${partialParcel.id}`))!).x - parcelStart.x)).toBeLessThan(3);
    // The area is back before the undo has finished, and until then clicks and drags on areas are ignored.
    await waitForGraphicWriteIdle(page, 'redo');
  };

  await checkJointDrag(0, 42);
  // Rotate 90° and verify the exact same 1:1 invariant in rotated view.
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await checkJointDrag(42, 0);
});

test('covered bed in Planning: click bed name opens bed inspector, outside name clicks planting, drag on name moves planting, link up opens bed (#2742)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { parcel, bed, targetBed, plan } = await setupCoveredBedFixture(page, request, 'covered-bed-desktop', {
    withTargetBed: true,
  });

  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() !== 'GET' && /\/(planting-plans|beds|fields|layouts)\//.test(req.url())) {
      writes.push(`${req.method()} ${req.url()}`);
    }
  });

  const textPt = await bedNameTextPoint(page, bed.id);
  expect(textPt).not.toBeNull();

  // Clicking on the bed's drawn name selects the bed (not the planting) without writing data.
  await page.mouse.click(textPt!.x, textPt!.y);
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview).toBeVisible();
  await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Salatbeet');
  await expect(preview).toContainText('Direktsaat');
  await expect(preview.getByRole('button', { name: 'Beetdetails öffnen' })).toBeVisible();
  expect(writes).toEqual([]);

  // Clicking on the planting to the right of the bed's drawn text selects the planting.
  await page.mouse.click(textPt!.rightOfTextX, textPt!.y);
  await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Kopfsalat');

  // The parent area link on the selected planting leads to the same bed inspector.
  const bedLink = preview.getByRole('button', { name: 'Beet: Salatbeet' });
  await expect(bedLink).toBeVisible();
  await bedLink.click();
  await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Salatbeet');
  await expect(preview).toContainText('Direktsaat');

  // Clicking the parcel name selects the parcel.
  const parcelLabel = await nodeBox(page, `field-label-${parcel.id}`);
  if (parcelLabel) {
    await page.mouse.click(parcelLabel.screenX, parcelLabel.screenY);
    await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Gemüseparzelle');
  }
  expect(writes).toEqual([]);

  // Dragging starting on the bed name over a movable planting keeps moving the planting to targetBed (never moves the bed).
  const bedBefore = (await nodeBox(page, `bed-rect-${bed.id}`))!;
  const targetBox = (await nodeBox(page, `bed-rect-${targetBed!.id}`))!;
  const layoutBefore = (await nodeBox(page, `crop-layout-region-${plan.id}`))!;
  const layoutMove = page.waitForResponse(res => res.request().method() === 'POST' && /\/planting-plans\/layout-move\/$/.test(res.url()));
  await page.mouse.move(textPt!.x, textPt!.y);
  await page.mouse.down();
  await page.mouse.move(
    textPt!.x + (targetBox.x - bedBefore.x),
    textPt!.y + (targetBox.y - bedBefore.y),
    { steps: 14 },
  );
  await page.mouse.up();
  expect((await layoutMove).ok()).toBe(true);
  const bedAfter = (await nodeBox(page, `bed-rect-${bed.id}`))!;
  const layoutAfter = (await nodeBox(page, `crop-layout-region-${plan.id}`))!;
  expect(Math.abs(bedAfter.x - bedBefore.x)).toBeLessThan(1);
  expect(Math.abs(bedAfter.y - bedBefore.y)).toBeLessThan(1);
  expect(Math.hypot(layoutAfter.x - layoutBefore.x, layoutAfter.y - layoutBefore.y)).toBeGreaterThan(20);
});

test.describe('touch phone covered areas (#2742)', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('covered parcel drag by name, joint parcel+bed touch drag, and pinch-on-name protection on touch phone', async ({ page, request }) => {
    const { location, coveredParcel, fullBed } = await setupCoveredParcelFixture(
      page, request, 'covered-parcel-touch',
    );
    await toggleGraphicEdit(page, 'touch');
    const cdp = await page.context().newCDPSession(page);

    const label = (await nodeBox(page, `field-label-${coveredParcel.id}`))!;
    expect(label).not.toBeNull();

    // Tap parcel name selects parcel.
    await touchTap(cdp, label.screenX, label.screenY);
    const toolbar = page.getByTestId('graphical-area-dimensions');
    await expect(toolbar.getByRole('heading')).toHaveText('Volle Parzelle');

    // Pinch zoom starting on parcel name must NOT move the parcel.
    const labelForPinch = (await nodeBox(page, `field-label-${coveredParcel.id}`))!;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: labelForPinch.screenX, y: labelForPinch.screenY, id: 0 },
        { x: labelForPinch.screenX + 40, y: labelForPinch.screenY + 40, id: 1 },
      ],
    });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: labelForPinch.screenX - 15, y: labelForPinch.screenY - 15, id: 0 },
        { x: labelForPinch.screenX + 55, y: labelForPinch.screenY + 55, id: 1 },
      ],
    });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const afterPinchLayouts = await apiRequest<{ field_layouts: Array<{ field: number; x: number; y: number }> }>(
      page, 'GET', `/locations/${location.id}/layouts/`,
    );
    expect(afterPinchLayouts.field_layouts.find(item => item.field === coveredParcel.id)).toMatchObject({ x: 40, y: 60 });

    // Drag covered parcel by its name on touch phone.
    const labelForDrag = (await nodeBox(page, `field-label-${coveredParcel.id}`))!;
    const parcelBefore = (await nodeBox(page, `field-rect-${coveredParcel.id}`))!;
    const bedBefore = (await nodeBox(page, `bed-rect-${fullBed.id}`))!;
    const moved = waitForLayoutPatch(page, location.id);
    await touchDrag(cdp, { x: labelForDrag.screenX, y: labelForDrag.screenY }, {
      x: labelForDrag.screenX + 36, y: labelForDrag.screenY + 28,
    });
    expect((await moved).ok()).toBe(true);
    const parcelAfter = (await nodeBox(page, `field-rect-${coveredParcel.id}`))!;
    const bedAfter = (await nodeBox(page, `bed-rect-${fullBed.id}`))!;
    expect(parcelAfter.x - parcelBefore.x).toBeGreaterThan(15);
    expect(Math.abs((bedAfter.x - parcelAfter.x) - (bedBefore.x - parcelBefore.x))).toBeLessThan(2);
    // A drag is refused until the save has finished.
    await waitForGraphicWriteIdle(page);

    // With the parcel selected, dragging starting on its covering bed moves the parcel 1:1 (no double move).
    const bedPt = await canvasInteractionPoint(page, `bed-rect-${fullBed.id}`);
    const parcelBeforeBedDrag = (await nodeBox(page, `field-rect-${coveredParcel.id}`))!;
    const bedBeforeBedDrag = (await nodeBox(page, `bed-rect-${fullBed.id}`))!;
    const movedByBed = waitForLayoutPatch(page, location.id);
    await touchDrag(cdp, bedPt, { x: bedPt.x - 45, y: bedPt.y });
    expect((await movedByBed).ok()).toBe(true);
    const parcelAfterBedDrag = (await nodeBox(page, `field-rect-${coveredParcel.id}`))!;
    const bedAfterBedDrag = (await nodeBox(page, `bed-rect-${fullBed.id}`))!;
    expect(parcelBeforeBedDrag.x - parcelAfterBedDrag.x).toBeGreaterThan(15);
    expect(Math.abs((bedAfterBedDrag.x - parcelAfterBedDrag.x) - (bedBeforeBedDrag.x - parcelBeforeBedDrag.x))).toBeLessThan(2);
  });

  test('covered bed tap on name and parent area link on touch phone', async ({ page, request }) => {
    const { bed } = await setupCoveredBedFixture(page, request, 'covered-bed-touch');
    const cdp = await page.context().newCDPSession(page);

    const textPt = await bedNameTextPoint(page, bed.id);
    expect(textPt).not.toBeNull();

    // Tap bed name opens the bed inspector in the bottom sheet.
    await touchTap(cdp, textPt!.x, textPt!.y);
    const preview = page.getByTestId('graphical-object-preview');
    await expect(preview).toBeVisible();
    await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Salatbeet');

    // Tap outside drawn text selects the planting, then tapping the parent link returns to the bed.
    await touchTap(cdp, textPt!.rightOfTextX, textPt!.y);
    await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Kopfsalat');
    await preview.getByRole('button', { name: 'Beet: Salatbeet' }).tap();
    await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Salatbeet');
  });
});
