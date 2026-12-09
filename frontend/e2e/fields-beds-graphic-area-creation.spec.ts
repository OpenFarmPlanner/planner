import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import { activateCanvasTool, apiRequest, graphicModeButton, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

// A parcel or bed is created in Graphic with exact dimensions, placed as a
// measured rectangle before an explicit save, and saved with its position (#1635).

test.use({ serviceWorkers: 'block' });

const LOCATION = 'Planungshof';

const chooseLocation = async (page: Page, name: string) => {
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name, exact: true }).click();
};

async function openGraphic(page: Page, locationId: number, editAreas = true) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await chooseLocation(page, LOCATION);
  await layouts;
  await page.waitForLoadState('networkidle');
  if (editAreas) await toggleGraphicEdit(page);
}

const canvasRect = (page: Page, testId: string) => page.evaluate(id => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
    getAttr(name: string): unknown; getClientRect(): { x: number; y: number; width: number; height: number };
  }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  const rect = stage?.find('Rect').find(item => item.getAttr('data-testid') === id);
  return rect ? rect.getClientRect() : null;
}, testId);

// Client rects include the outline stroke.
const PIXEL_TOLERANCE = 3;
const expectNear = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThan(PIXEL_TOLERANCE);

// A saved area is selected once the reload is done; wait for it before the next menu.
const revealed = (page: Page) => page.getByTestId('graphical-area-dimensions').getByRole('heading');

/** Page position of a stage point, and the screen pixels of one meter at the current zoom. */
const stageFrame = (page: Page) => page.evaluate(() => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; scaleX(): number }> } })
    .Konva?.stages.find(item => item.container()?.isConnected);
  const box = stage!.container().getBoundingClientRect();
  return { left: box.left, top: box.top, meter: 18 * stage!.scaleX() };
});

test('draws a parcel and a bed as measured rectangles, refined before saving', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-drawing', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const existing = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  await openGraphic(page, location.id);
  // Zoomed out far enough that free space beside the parcel is on screen.
  const stageWidth = (await page.locator('.konvajs-content').first().boundingBox())!.width;
  for (let step = 0; step < 8 && (await canvasRect(page, `field-rect-${existing.id}`))!.width > stageWidth * 0.4; step += 1) {
    await activateCanvasTool(page, 'Herauszoomen');
  }

  // Default view: the length runs across the screen, so a 12 × 6 m drag is 12 m long.
  await page.locator(`[data-graphical-object-target="location:${location.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: LOCATION }).getByRole('menuitem', { name: 'Parzelle zeichnen' }).click();
  const banner = page.getByRole('region', { name: `Parzelle in „${LOCATION}“ aufziehen` });
  await expect(banner).toBeVisible();
  const parcel = (await canvasRect(page, `field-rect-${existing.id}`))!;
  let frame = await stageFrame(page);
  const start = { x: frame.left + parcel.x + parcel.width + 2 * frame.meter, y: frame.top + parcel.y + frame.meter };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 6 * frame.meter, start.y + 3 * frame.meter, { steps: 4 });
  await expect(banner.getByRole('status')).toHaveText('6 × 3 m (18 m²)');
  await page.mouse.move(start.x + 12 * frame.meter, start.y + 6 * frame.meter, { steps: 4 });
  await expect(banner.getByRole('status')).toHaveText('12 × 6 m (72 m²)');
  await page.mouse.up();
  await expect(banner).toBeHidden();
  const panel = page.getByRole('region', { name: 'Neue Parzelle' });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('12');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('6');
  // Refining the measurements resizes the rectangle without moving it.
  await expect.poll(() => canvasRect(page, 'field-rect--1')).not.toBeNull();
  const drawn = (await canvasRect(page, 'field-rect--1'))!;
  expectNear(drawn.x, start.x - frame.left);
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('12,5');
  await expect.poll(async () => Math.abs((await canvasRect(page, 'field-rect--1'))!.width - 12.5 * frame.meter))
    .toBeLessThan(PIXEL_TOLERANCE);
  await panel.getByRole('textbox', { name: 'Name' }).fill('Gezeichnete Parzelle');
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/fields/'
    && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const field = await (await created).json() as { id: number };
  await expect(revealed(page)).toHaveText('Gezeichnete Parzelle');
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 12.5, width_m: 6 });
  await expect.poll(() => canvasRect(page, `field-rect-${field.id}`)).not.toBeNull();
  expectNear((await canvasRect(page, `field-rect-${field.id}`))!.x, drawn.x);
  // The parcel drawn against keeps its place, although it had none saved.
  const after = (await canvasRect(page, `field-rect-${existing.id}`))!;
  const savedFrame = await stageFrame(page);
  expectNear(after.x + savedFrame.left, parcel.x + frame.left);
  expectNear(after.y + savedFrame.top, parcel.y + frame.top);

  // After a quarter turn the length runs down the screen; two corner clicks draw a 3 × 1 m bed.
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await page.locator(`[data-graphical-object-target="field:${existing.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bestandsparzelle' }).getByRole('menuitem', { name: 'Beet zeichnen' }).click();
  const bedBanner = page.getByRole('region', { name: 'Beet in „Bestandsparzelle“ aufziehen' });
  await expect(bedBanner).toBeVisible();
  const rotated = (await canvasRect(page, `field-rect-${existing.id}`))!;
  frame = await stageFrame(page);
  // The lower right of the parcel stays clear of the instruction in the upper left.
  const corner = {
    x: frame.left + rotated.x + rotated.width - 3 * frame.meter, y: frame.top + rotated.y + rotated.height - 5 * frame.meter,
  };
  await page.mouse.click(corner.x, corner.y);
  await page.mouse.move(corner.x + frame.meter, corner.y + 3 * frame.meter, { steps: 3 });
  await expect(bedBanner.getByRole('status')).toHaveText('3 × 1 m (3 m²)');
  await page.mouse.click(corner.x + frame.meter, corner.y + 3 * frame.meter);
  const bedPanel = page.getByRole('region', { name: 'Neues Beet' });
  await expect(bedPanel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('3');
  await expect(bedPanel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('1');
  await bedPanel.getByRole('textbox', { name: 'Name' }).fill('Gezeichnetes Beet');
  const bedCreated = page.waitForResponse(response => new URL(response.url()).pathname === '/api/beds/'
    && response.request().method() === 'POST');
  await bedPanel.getByRole('button', { name: 'Speichern' }).click();
  const bed = await (await bedCreated).json() as { id: number };
  await expect(revealed(page)).toHaveText('Gezeichnetes Beet');
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 3, width_m: 1 });
  await expect.poll(() => canvasRect(page, `bed-rect-${bed.id}`)).not.toBeNull();
  // The 3 m length runs down the screen (the outline adds the same to both sides).
  const savedBed = (await canvasRect(page, `bed-rect-${bed.id}`))!;
  frame = await stageFrame(page);
  expectNear(savedBed.height - savedBed.width, 2 * frame.meter);

  // Escape leaves drawing without a write and returns focus to the parent.
  await page.locator(`[data-graphical-object-target="field:${existing.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bestandsparzelle' }).getByRole('menuitem', { name: 'Beet zeichnen' }).click();
  await expect(bedBanner).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bedBanner).toHaveCount(0);
  await expect(page.locator(`[data-graphical-object-target="field:${existing.id}"]`)).toBeFocused();
  const beds = await apiRequest<{ results: Array<{ field: number }> }>(page, 'GET', `/beds/?field=${existing.id}`);
  expect(beds.results.filter(item => item.field === existing.id)).toHaveLength(1);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('two corner taps draw a parcel without opening anything else', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'graphic-area-drawing-touch', { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
    const existing = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10,
    });
    await openGraphic(page, location.id);
    await page.locator(`[data-graphical-object-target="location:${location.id}"]`).press('Shift+F10');
    await page.getByRole('menu', { name: LOCATION }).getByRole('menuitem', { name: 'Parzelle zeichnen' }).click();
    const banner = page.getByRole('region', { name: `Parzelle in „${LOCATION}“ aufziehen` });
    await expect(banner).toBeVisible();
    // Below the existing parcel, clear of the instruction at the top.
    const parcel = (await canvasRect(page, `field-rect-${existing.id}`))!;
    const frame = await stageFrame(page);
    const corner = { x: frame.left + parcel.x, y: frame.top + parcel.y + parcel.height + 2 * frame.meter };
    await page.touchscreen.tap(corner.x, corner.y);
    await expect(banner).toBeVisible();
    await page.touchscreen.tap(corner.x + 5 * frame.meter, corner.y + 2 * frame.meter);
    const panel = page.getByRole('region', { name: 'Neue Parzelle' });
    await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('5');
    await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('2');
    await expect(page.getByTestId('graphical-object-preview')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(panel).toHaveCount(0);
    expect((await apiRequest<{ results: unknown[] }>(page, 'GET', `/fields/?location=${location.id}`)).results).toHaveLength(1);
  });
});

test('creates a parcel and a bed with exact dimensions, placed before saving', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-creation', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const existing = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  await openGraphic(page, location.id);

  await page.locator(`[data-graphical-object-target="location:${location.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: LOCATION }).getByRole('menuitem', { name: 'Parzelle hinzufügen' }).click();
  const panel = page.getByRole('region', { name: 'Neue Parzelle' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  await panel.getByRole('textbox', { name: 'Name' }).fill('Gezeichnete Parzelle');
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('12');
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('4,5');
  await expect(panel.getByRole('status')).toHaveText('Fläche: 54 m²');
  await expect.poll(() => canvasRect(page, 'field-rect--1')).not.toBeNull();
  const before = (await canvasRect(page, 'field-rect--1'))!;
  await panel.getByRole('button', { name: 'Position verschieben' }).press('ArrowRight');
  await expect.poll(async () => (await canvasRect(page, 'field-rect--1'))!.x).toBeGreaterThan(before.x);
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/fields/'
    && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const field = await response.json() as { id: number };
  await expect(panel).toBeHidden();
  await expect(revealed(page)).toHaveText('Gezeichnete Parzelle');
  await expect(page.getByText('„Gezeichnete Parzelle“ angelegt.')).toBeVisible();
  const layouts = await apiRequest<{ field_layouts: Array<{ field: number }> }>(page, 'GET', `/locations/${location.id}/layouts/`);
  expect(layouts.field_layouts.map(layout => layout.field)).toContain(field.id);
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 12, width_m: 4.5 });
  await expect.poll(() => canvasRect(page, `field-rect-${field.id}`)).not.toBeNull();

  await page.locator(`[data-graphical-object-target="field:${existing.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bestandsparzelle' }).getByRole('menuitem', { name: 'Beet hinzufügen' }).click();
  const bedPanel = page.getByRole('region', { name: 'Neues Beet' });
  await bedPanel.getByRole('textbox', { name: 'Name' }).fill('Neues Maßbeet');
  await bedPanel.getByRole('textbox', { name: 'Länge (m)' }).fill('5');
  await bedPanel.getByRole('textbox', { name: 'Breite (m)' }).fill('1,2');
  await expect.poll(() => canvasRect(page, 'bed-rect--1')).not.toBeNull();
  const bedCreated = page.waitForResponse(response => new URL(response.url()).pathname === '/api/beds/'
    && response.request().method() === 'POST');
  await bedPanel.getByRole('button', { name: 'Speichern' }).click();
  const bed = await (await bedCreated).json() as { id: number };
  await expect(bedPanel).toBeHidden();
  await expect(revealed(page)).toHaveText('Neues Maßbeet');
  const bedLayouts = await apiRequest<{ bed_layouts: Array<{ bed: number }> }>(page, 'GET', `/locations/${location.id}/layouts/`);
  expect(bedLayouts.bed_layouts.map(layout => layout.bed)).toContain(bed.id);

  // Escape discards a draft without writing anything.
  await page.locator(`[data-graphical-object-target="field:${existing.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bestandsparzelle' }).getByRole('menuitem', { name: 'Beet hinzufügen' }).click();
  await page.getByRole('region', { name: 'Neues Beet' }).getByRole('textbox', { name: 'Name' }).press('Escape');
  await expect(page.getByRole('region', { name: 'Neues Beet' })).toHaveCount(0);
  await expect.poll(() => canvasRect(page, 'bed-rect--1')).toBeNull();
});

test('guides an empty location to a parcel draft in Edit areas and to its row in the list (#2358)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-empty-location', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION, width_m: 40, length_m: 30 });
  const neighbour = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Nachbarhof' });
  await apiRequest(page, 'POST', '/fields/', { name: 'Nachbarparzelle', location: neighbour.id, length_m: 20, width_m: 10 });
  await openGraphic(page, location.id, false);

  const card = page.locator('.MuiPaper-root', { has: page.getByText('Noch keine Parzellen', { exact: true }) });
  const addParcel = card.getByRole('button', { name: 'Parzelle hinzufügen', exact: true });
  const growingAreas = card.getByRole('link', { name: 'Zu den Anbauflächen', exact: true });
  await expect(card).toContainText('Plane direkt am Standort oder füge Parzellen hinzu, um ihn aufzuteilen.');
  await expect(page.getByText(/Wechsle zur Liste/)).toHaveCount(0);
  await expect(growingAreas).toHaveAttribute('href', `/app/fields-beds?highlight=location:${location.id}`);
  // The canvas stays below the card, so planting directly at the location remains possible.
  await expect(page.locator(`[data-graphical-object-target="location:${location.id}"]`)).toBeAttached();

  // The guidance follows the selected location.
  await chooseLocation(page, 'Nachbarhof');
  await expect(card).toHaveCount(0);
  await chooseLocation(page, LOCATION);
  await expect(card).toBeVisible();

  await page.setViewportSize({ width: 375, height: 800 });
  for (const action of [addParcel, growingAreas]) {
    const box = (await action.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(box.height).toBeGreaterThanOrEqual(30);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await growingAreas.click();
  // The list focuses the location's row, then drops the one-off highlight request from the URL.
  await expect(page.locator(`[role="row"][data-id="location-${location.id}"] [data-field="name"]`)).toBeFocused();
  await expect(page).toHaveURL(url => url.pathname === '/app/fields-beds' && !url.searchParams.has('highlight'));
  await page.goBack();
  await expect(card).toBeVisible();

  await addParcel.focus();
  await page.keyboard.press('Enter');
  await expect(graphicModeButton(page, 'Flächen bearbeiten')).toHaveAttribute('aria-pressed', 'true');
  const panel = page.getByRole('region', { name: 'Neue Parzelle' });
  await expect(panel).toBeVisible();
  await panel.getByRole('textbox', { name: 'Name' }).fill('Erste Parzelle');
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('12');
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('8');
  await expect.poll(() => canvasRect(page, 'field-rect--1')).not.toBeNull();
  await panel.getByRole('button', { name: 'Speichern' }).click();
  await expect(panel).toBeHidden();
  await expect(card).toHaveCount(0);
  const { results: fields } = await apiRequest<{ results: Array<{ location: number; name: string }> }>(page, 'GET', '/fields/');
  expect(fields.filter(field => field.location === location.id).map(field => field.name)).toEqual(['Erste Parzelle']);
});
