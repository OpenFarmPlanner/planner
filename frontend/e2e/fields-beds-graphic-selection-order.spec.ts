import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import { activateCanvasTool, apiRequest, graphicSelectionMarker, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

test.use({ serviceWorkers: 'block' });

type Point = { x: number; y: number };
type Probe = Point & { owner: string | null };

/**
 * A synthetic, deliberately invalid layout (#2127): two partially overlapping beds in one parcel and two
 * partially overlapping parcels. All positions are world pixels (18 px per metre).
 */
async function seedOverlaps(page: Page) {
  const { id: location } = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Überlappungshof', length_m: 16, width_m: 16, snap_to_path_spacing: false,
  });
  const fields = [];
  for (const name of ['Nordparzelle', 'Südparzelle']) {
    fields.push(await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      location, name, length_m: 8, width_m: 8,
    }));
  }
  const beds = [];
  for (const [name, field] of [
    ['Beet mit Frühlingsernte', 0], ['Ungenutztes neues Beet', 0], ['Südbeet', 1],
  ] as const) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: fields[field].id, length_m: 3, width_m: 3,
    }));
  }
  const path = `/locations/${location}/layouts/`;
  await apiRequest(page, 'PUT', path, {
    location_boundary: { x: 20, y: 20 },
    field_layouts: [{ field: fields[0].id, x: 30, y: 30 }, { field: fields[1].id, x: 130, y: 130 }],
    bed_layouts: [
      { bed: beds[0].id, x: 10, y: 10 }, { bed: beds[1].id, x: 37, y: 37 }, { bed: beds[2].id, x: 80, y: 80 },
    ],
  });
  return { covered: beds[0].id, covering: beds[1].id, other: beds[2].id, north: fields[0].id, south: fields[1].id, path };
}

/**
 * The most central screen point that lies inside every `inside` shape and outside every `outside` shape,
 * with the bed or parcel group that owns Konva's hit there. Positions come from the rendered shapes, so
 * the probe also works in a rotated view. The node tree changes on React's commit, but Konva redraws the
 * hit canvas that `getIntersection` reads only on the next animation frame (#2356), so the probe lets
 * two frames pass first.
 */
async function probe(page: Page, inside: string[], outside: string[] = []): Promise<Probe> {
  let result: Probe | string = 'not probed';
  await expect.poll(async () => {
    result = await page.evaluate(async ({ inside, outside }) => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
        .find(item => item.container()?.isConnected);
      if (!stage) return 'stage has not rendered';
      const canvas = stage.getContent().getBoundingClientRect();
      const rectOf = (id: string) => stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === id)
        ?.getClientRect({ skipStroke: true });
      const including = inside.map(rectOf);
      const excluding = outside.map(rectOf);
      if (including.some(rect => !rect)) return 'shapes have not rendered';
      const contains = (rect: { x: number; y: number; width: number; height: number } | undefined, point: Point) => (
        Boolean(rect) && point.x > rect!.x && point.x < rect!.x + rect!.width && point.y > rect!.y && point.y < rect!.y + rect!.height);
      const [first] = including;
      const points: Point[] = [];
      for (let row = 1; row < 20; row += 1) for (let column = 1; column < 20; column += 1) {
        const point = { x: first!.x + first!.width * column / 20, y: first!.y + first!.height * row / 20 };
        if (!including.every(rect => contains(rect, point)) || excluding.some(rect => contains(rect, point))) continue;
        if (document.elementFromPoint(canvas.x + point.x, canvas.y + point.y)?.tagName !== 'CANVAS') continue;
        points.push(point);
      }
      if (!points.length) return 'no uncovered point matches';
      const center = { x: points.reduce((sum, item) => sum + item.x, 0) / points.length,
        y: points.reduce((sum, item) => sum + item.y, 0) / points.length };
      const point = points.reduce((best, item) => (Math.hypot(item.x - center.x, item.y - center.y)
        < Math.hypot(best.x - center.x, best.y - center.y) ? item : best));
      let hit: Konva.Node | null = stage.getIntersection(point);
      while (hit && !/^(bed|field)-group-\d+$/.test(String(hit.getAttr('data-testid') ?? ''))) hit = hit.getParent();
      return { x: Math.round(canvas.x + point.x), y: Math.round(canvas.y + point.y),
        owner: hit ? String(hit.getAttr('data-testid')) : null };
    }, { inside, outside });
    return typeof result === 'string' ? result : 'ready';
  }, { message: `a point inside ${inside.join(', ')} can be probed` }).toBe('ready');
  return result as unknown as Probe;
}

/** The bed and parcel groups in drawing order, which is also Konva's hit order. */
function drawOrder(page: Page) {
  return page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    return (stage?.find('Group') ?? []).map(group => String(group.getAttr('data-testid') ?? ''))
      .filter(id => /^(bed|field)-group-\d+$/.test(id));
  });
}

/** How many canvas shapes carry a test id; Konva shapes are not in the DOM. */
function shapeCount(page: Page, testId: string) {
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    return stage?.find((item: Konva.Node) => item.getAttr('data-testid') === id).length ?? 0;
  }, testId);
}

function trackAreaWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/api\/(locations|fields|beds|planting-plans)\//.test(request.url())) {
      writes.push(`${request.method()} ${request.url()}`);
    }
  });
  return writes;
}

async function openOverlapGraphic(page: Page, input: 'mouse' | 'touch') {
  const activate = async (locator: ReturnType<Page['getByRole']>) => {
    if (input === 'touch') await locator.tap();
    else await locator.click();
  };
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await activate(page.getByRole('combobox', { name: /^Standort/ }));
  await activate(page.getByRole('option', { name: 'Überlappungshof' }));
  await activateCanvasTool(page, 'Alles einpassen', input);
}

test('raises selected overlapping beds and parcels with their content in both modes without saving', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-selection-order', { loginAsAdmin: true });
  const ids = await seedOverlaps(page);
  const covered = `bed-group-${ids.covered}`;
  const covering = `bed-group-${ids.covering}`;
  const north = `field-group-${ids.north}`;
  const south = `field-group-${ids.south}`;
  await openOverlapGraphic(page, 'mouse');
  const initialOrder = await drawOrder(page);
  expect(initialOrder).toEqual([north, covered, covering, south, `bed-group-${ids.other}`]);
  const writes = trackAreaWrites(page);
  const rects = { covered: `bed-rect-${ids.covered}`, covering: `bed-rect-${ids.covering}`,
    north: `field-usable-area-${ids.north}`, south: `field-usable-area-${ids.south}` };
  const overlap = () => probe(page, [rects.covered, rects.covering]);
  const preview = page.getByTestId('graphical-object-preview');
  expect((await overlap()).owner).toBe(covering);

  // Mouse: the covered bed is selected through its exposed corner and then drawn whole above its peer.
  const exposed = await probe(page, [rects.covered], [rects.covering]);
  expect(exposed.owner).toBe(covered);
  await page.mouse.click(exposed.x, exposed.y);
  await expect(preview).toHaveAccessibleName('Beet mit Frühlingsernte');
  await expect.poll(async () => (await overlap()).owner).toBe(covered);
  expect(await drawOrder(page)).toEqual([south, `bed-group-${ids.other}`, north, covering, covered]);
  await expect.poll(() => shapeCount(page, 'graphical-object-highlight')).toBe(1);
  await expect.poll(() => graphicSelectionMarker(page, 'graphical-object-highlight'))
    .toMatchObject({ width: 3, scalesStroke: false, listening: false, dash: [] });
  await page.screenshot({ path: testInfo.outputPath('selected-covered-bed-1440.png'), animations: 'disabled' });

  // Switching the selection raises the other bed; clearing it restores the deterministic order.
  const otherExposed = await probe(page, [rects.covering], [rects.covered]);
  await page.mouse.click(otherExposed.x, otherExposed.y);
  await expect(preview).toHaveAccessibleName('Ungenutztes neues Beet');
  await expect.poll(async () => (await overlap()).owner).toBe(covering);
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect.poll(() => drawOrder(page)).toEqual(initialOrder);

  // Keyboard: the canvas object list selects the same way.
  await page.getByRole('button', { name: 'Beet · Beet mit Frühlingsernte', exact: true }).press('Enter');
  await expect(preview).toHaveAccessibleName('Beet mit Frühlingsernte');
  await expect.poll(async () => (await overlap()).owner).toBe(covered);
  await page.keyboard.press('Escape');
  await expect.poll(() => drawOrder(page)).toEqual(initialOrder);

  // A selected parcel rises above its peer, and its own beds stay above its fill.
  const parcelOverlap = () => probe(page, [rects.north, rects.south], [rects.covered, rects.covering]);
  expect((await parcelOverlap()).owner).toBe(south);
  const parcel = await probe(page, [rects.north], [rects.south, rects.covered, rects.covering]);
  expect(parcel.owner).toBe(north);
  await page.mouse.click(parcel.x, parcel.y);
  await expect(preview).toHaveAccessibleName('Nordparzelle');
  await expect.poll(async () => (await parcelOverlap()).owner).toBe(north);
  expect((await probe(page, [rects.covered], [rects.covering])).owner).toBe(covered);
  expect((await overlap()).owner).toBe(covering);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await parcelOverlap()).owner).toBe(south);

  // Physical multi-selection uses Edit areas. Planning supports inspection of single areas.
  await toggleGraphicEdit(page);
  const undo = page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig', exact: true });
  await expect(undo).toBeDisabled();
  const multiExposed = await probe(page, [rects.covered], [rects.covering]);
  const multiOther = await probe(page, [rects.covering], [rects.covered]);
  await page.keyboard.down('Shift');
  await page.mouse.click(multiExposed.x, multiExposed.y);
  await page.mouse.click(multiOther.x, multiOther.y);
  await page.keyboard.up('Shift');
  await expect.poll(() => shapeCount(page, 'graphical-move-selection-highlight')).toBe(2);
  await expect.poll(() => graphicSelectionMarker(page, 'graphical-selection-group-outline'))
    .toMatchObject({ scalesStroke: false, listening: false });
  expect(await drawOrder(page)).toEqual([south, `bed-group-${ids.other}`, north, covered, covering]);
  await page.screenshot({ path: testInfo.outputPath('selected-overlap-beds-edit-1440.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect.poll(() => shapeCount(page, 'graphical-move-selection-highlight')).toBe(0);
  await expect.poll(() => drawOrder(page)).toEqual(initialOrder);

  // The selected parcel remains behind its selected bed. Its border already encloses the group.
  const parcelWithBed = await probe(page, [rects.north], [rects.south, rects.covered, rects.covering]);
  await page.keyboard.down('Shift');
  await page.mouse.click(multiExposed.x, multiExposed.y);
  await page.mouse.click(parcelWithBed.x, parcelWithBed.y);
  await page.keyboard.up('Shift');
  await expect.poll(() => shapeCount(page, 'graphical-move-selection-highlight')).toBe(2);
  expect(await shapeCount(page, 'graphical-selection-group-outline')).toBe(0);
  await page.keyboard.press('Escape');
  await expect.poll(() => drawOrder(page)).toEqual(initialOrder);

  // Edit areas: the raised bed owns a drag that starts in the overlap; Escape cancels it unsaved.
  const editExposed = await probe(page, [rects.covered], [rects.covering]);
  await page.mouse.click(editExposed.x, editExposed.y);
  await expect.poll(async () => (await overlap()).owner).toBe(covered);
  const originalOutline = await graphicSelectionMarker(page, 'graphical-dimension-preview');
  expect(originalOutline).toMatchObject({ width: 3, scalesStroke: false, listening: false });
  const groupPosition = (testId: string) => page.evaluate(id => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const node = stage?.findOne((item: Konva.Node) => item.getAttr('data-testid') === id);
    return node ? node.getAbsolutePosition() : null;
  }, testId);
  const [coveredStart, coveringStart] = [await groupPosition(covered), await groupPosition(covering)];
  const start = await overlap();
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 30, start.y + 10, { steps: 5 });
  await expect.poll(async () => (await groupPosition(covered))?.x).not.toBe(coveredStart?.x);
  expect(await groupPosition(covering)).toEqual(coveringStart);
  await expect.poll(async () => {
    const dimension = await graphicSelectionMarker(page, 'graphical-dimension-preview');
    const move = await graphicSelectionMarker(page, 'graphical-move-selection-highlight');
    return (move ?? dimension)?.rect.x;
  }).not.toBe(originalOutline?.rect.x);
  expect(await graphicSelectionMarker(page, 'graphical-selection-invalid-outline')).toBeNull();
  expect(coveredStart).not.toBeNull();
  expect(coveringStart).not.toBeNull();
  const towardSibling = { x: (coveringStart!.x - coveredStart!.x) * 0.6, y: (coveringStart!.y - coveredStart!.y) * 0.6 };
  await page.mouse.move(start.x + towardSibling.x, start.y + towardSibling.y, { steps: 5 });
  await expect.poll(async () => (await graphicSelectionMarker(page, 'graphical-selection-invalid-outline'))?.dash.length)
    .toBe(2);
  await page.screenshot({ path: testInfo.outputPath('invalid-overlap-preview-1440.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => groupPosition(covered)).toEqual(coveredStart);
  await expect.poll(() => shapeCount(page, 'graphical-selection-invalid-outline')).toBe(0);
  await expect(undo).toBeDisabled();

  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen', 'mouse');
  const rotated = await probe(page, [rects.covered], [rects.covering]);
  await page.mouse.click(rotated.x, rotated.y);
  await expect.poll(() => graphicSelectionMarker(page, 'graphical-dimension-preview'))
    .toMatchObject({ width: 3, scalesStroke: false, listening: false });
  expect(writes).toEqual([]);
});

test.describe('touch selection order', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true });

  test('raises a tapped covered bed on a narrow touch viewport', async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, 'graphic-selection-order-touch', { loginAsAdmin: true });
    const ids = await seedOverlaps(page);
    const covered = `bed-group-${ids.covered}`;
    const covering = `bed-group-${ids.covering}`;
    await openOverlapGraphic(page, 'touch');
    const initialOrder = await drawOrder(page);
    const writes = trackAreaWrites(page);
    await activateCanvasTool(page, 'Hineinzoomen', 'touch');
    const rects = [`bed-rect-${ids.covered}`, `bed-rect-${ids.covering}`];
    const overlap = () => probe(page, rects);
    expect((await overlap()).owner).toBe(covering);
    const exposed = await probe(page, [rects[0]], [rects[1]]);
    await page.touchscreen.tap(exposed.x, exposed.y);
    await expect(page.getByTestId('graphical-object-preview')).toHaveAccessibleName('Beet mit Frühlingsernte');
    await expect.poll(async () => (await overlap()).owner).toBe(covered);
    await expect.poll(() => graphicSelectionMarker(page, 'graphical-object-highlight'))
      .toMatchObject({ width: 3, scalesStroke: false, listening: false, dash: [] });
    await page.screenshot({ path: testInfo.outputPath('selected-covered-bed-375-touch.png'), animations: 'disabled' });
    const other = await probe(page, [rects[1]], [rects[0]]);
    await page.touchscreen.tap(other.x, other.y);
    await expect(page.getByTestId('graphical-object-preview')).toHaveAccessibleName('Ungenutztes neues Beet');
    await expect.poll(async () => (await overlap()).owner).toBe(covering);
    await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect.poll(() => drawOrder(page)).toEqual(initialOrder);
    expect(writes).toEqual([]);
  });
});
