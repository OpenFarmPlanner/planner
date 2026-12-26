import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import { activateCanvasTool, apiRequest, graphicModeButton, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

// A parcel or bed is created in Graphic with exact dimensions, placed as a
// measured rectangle before an explicit save, and saved with its position (#1635).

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

test('draws a parcel and a bed directly inside the creation form, refined before saving', async ({ page, request }) => {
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
  const locationMenu = page.getByRole('menu', { name: LOCATION });
  await expect(locationMenu.getByRole('menuitem', { name: 'Parzelle zeichnen' })).toHaveCount(0);
  await locationMenu.getByRole('menuitem', { name: /^Parzelle hinzufügen/ }).click();
  const panel = page.getByRole('region', { name: 'Neue Parzelle' });
  await expect(panel).toBeVisible();
  const parcel = (await canvasRect(page, `field-rect-${existing.id}`))!;
  let frame = await stageFrame(page);
  const start = { x: frame.left + parcel.x + parcel.width + 2 * frame.meter, y: frame.top + parcel.y + frame.meter };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 6 * frame.meter, start.y + 3 * frame.meter, { steps: 4 });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('6');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('3');
  await expect(panel.getByRole('status')).toHaveText('Fläche: 18 m²');
  await page.mouse.move(start.x + 12 * frame.meter, start.y + 6 * frame.meter, { steps: 4 });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('12');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('6');
  await expect(panel.getByRole('status')).toHaveText('Fläche: 72 m²');
  await page.mouse.up();
  await expect(panel).toBeVisible();
  // Pointer release retains the draft without writing anything yet.
  expect((await apiRequest<{ results: unknown[] }>(page, 'GET', `/fields/?location=${location.id}`)).results).toHaveLength(1);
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
  const parcelMenu = page.getByRole('menu', { name: 'Bestandsparzelle' });
  await expect(parcelMenu.getByRole('menuitem', { name: 'Beet zeichnen' })).toHaveCount(0);
  await parcelMenu.getByRole('menuitem', { name: /^Beet hinzufügen/ }).click();
  const bedPanel = page.getByRole('region', { name: 'Neues Beet' });
  await expect(bedPanel).toBeVisible();
  const rotated = (await canvasRect(page, `field-rect-${existing.id}`))!;
  frame = await stageFrame(page);
  const corner = {
    x: frame.left + rotated.x + rotated.width - 3 * frame.meter, y: frame.top + rotated.y + rotated.height - 5 * frame.meter,
  };
  await page.mouse.click(corner.x, corner.y);
  await page.mouse.move(corner.x + frame.meter, corner.y + 3 * frame.meter, { steps: 3 });
  await expect(bedPanel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('3');
  await expect(bedPanel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('1');
  await expect(bedPanel.getByRole('status')).toHaveText('Fläche: 3 m²');
  await page.mouse.click(corner.x + frame.meter, corner.y + 3 * frame.meter);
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

  // Escape leaves creation without a write and returns focus to the parent.
  await page.locator(`[data-graphical-object-target="field:${existing.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bestandsparzelle' }).getByRole('menuitem', { name: /^Beet hinzufügen/ }).click();
  await expect(bedPanel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bedPanel).toHaveCount(0);
  await expect(page.locator(`[data-graphical-object-target="field:${existing.id}"]`)).toBeFocused();
  const beds = await apiRequest<{ results: Array<{ field: number }> }>(page, 'GET', `/beds/?field=${existing.id}`);
  expect(beds.results.filter(item => item.field === existing.id)).toHaveLength(1);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('two corner taps draw a parcel inside the creation form without opening previews', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'graphic-area-drawing-touch', { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
    const existing = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10,
    });
    await openGraphic(page, location.id);
    await page.locator(`[data-graphical-object-target="location:${location.id}"]`).press('Shift+F10');
    await page.getByRole('menu', { name: LOCATION }).getByRole('menuitem', { name: /^Parzelle hinzufügen/ }).click();
    const panel = page.getByRole('region', { name: 'Neue Parzelle' });
    await expect(panel).toBeVisible();
    // Below the existing parcel, clear of the floating form at the top.
    const parcel = (await canvasRect(page, `field-rect-${existing.id}`))!;
    const panelBox = (await panel.boundingBox())!;
    const frame = await stageFrame(page);
    const corner = {
      x: frame.left + parcel.x,
      y: Math.max(panelBox.y + panelBox.height + 24, frame.top + parcel.y + parcel.height + 2 * frame.meter),
    };
    await page.touchscreen.tap(corner.x, corner.y);
    await expect(panel).toBeVisible();
    await page.touchscreen.tap(corner.x + 5 * frame.meter, corner.y + 2 * frame.meter);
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
  const saveButton = panel.getByRole('button', { name: 'Speichern' });
  const nameInput = panel.getByRole('textbox', { name: 'Name' });
  const lengthInput = panel.getByRole('textbox', { name: 'Länge (m)' });
  const widthInput = panel.getByRole('textbox', { name: 'Breite (m)' });
  await expect(saveButton).toBeEnabled();
  await expect(nameInput).toHaveAttribute('aria-invalid', 'false');
  let emptyDraftWrites = 0;
  const trackEmptyDraft = (req: { method(): string; url(): string }) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/fields/') emptyDraftWrites += 1;
  };
  page.on('request', trackEmptyDraft);
  await saveButton.click();
  await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
  await expect(lengthInput).toHaveAttribute('aria-invalid', 'true');
  await expect(widthInput).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByText('Gib einen Namen ein.')).toBeVisible();
  await expect(panel.getByText('Gib eine Länge ein.')).toBeVisible();
  await expect(panel.getByText('Gib eine Breite ein.')).toBeVisible();
  await expect(nameInput).toBeFocused();
  expect(emptyDraftWrites).toBe(0);
  page.off('request', trackEmptyDraft);
  await nameInput.fill('Gezeichnete Parzelle');
  await expect(nameInput).toHaveAttribute('aria-invalid', 'false');
  await lengthInput.fill('12');
  await expect(lengthInput).toHaveAttribute('aria-invalid', 'false');
  await widthInput.fill('4,5');
  await expect(widthInput).toHaveAttribute('aria-invalid', 'false');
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

test('keeps new areas within a measured 20 × 15 m parent, handles no-fit, and draws/pans cleanly (#2486)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-inbounds-2486', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, length_m: 20, width_m: 15,
  });
  // Persist a fixed boundary origin on the empty location (the exact case that previously placed drafts outside).
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 10000, y: 10000 }, field_layouts: [], bed_layouts: [],
  });
  await openGraphic(page, location.id);

  const expectInside = (inner: { x: number; y: number; width: number; height: number },
    outer: { x: number; y: number; width: number; height: number }) => {
    expect(inner.x).toBeGreaterThanOrEqual(outer.x - PIXEL_TOLERANCE);
    expect(inner.y).toBeGreaterThanOrEqual(outer.y - PIXEL_TOLERANCE);
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + PIXEL_TOLERANCE);
    expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + PIXEL_TOLERANCE);
  };

  // 1. Empty 20 × 15 m location: numeric creation places "esf" strictly inside the location boundary.
  await page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Parzelle hinzufügen' }).click();
  const panel = page.getByRole('region', { name: 'Neue Parzelle' });
  await expect(panel).toBeVisible();
  await panel.getByRole('textbox', { name: 'Name' }).fill('esf');
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('8,5');
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('4,2');
  await expect.poll(() => canvasRect(page, 'field-rect--1')).not.toBeNull();
  const boundaryBox = (await canvasRect(page, `location-boundary-${location.id}`))!;
  const draftBox = (await canvasRect(page, 'field-rect--1'))!;
  expectInside(draftBox, boundaryBox);
  await expect(page.getByTestId('location-boundary-overflow-hint')).toHaveCount(0);

  const firstCreated = page.waitForResponse(response => new URL(response.url()).pathname === '/api/fields/'
    && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const firstParcel = await (await firstCreated).json() as { id: number };
  await expect(revealed(page)).toHaveText('esf');
  await expect(page.getByTestId('location-boundary-overflow-hint')).toHaveCount(0);
  const firstSavedBox = (await canvasRect(page, `field-rect-${firstParcel.id}`))!;
  expectInside(firstSavedBox, (await canvasRect(page, `location-boundary-${location.id}`))!);

  // 2. Oversized draft shows no-fit without placing an out-of-bounds fallback; reverse drag in free space recovers.
  await page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Parzelle hinzufügen' }).click();
  await expect(panel).toBeVisible();
  await panel.getByRole('textbox', { name: 'Name' }).fill('Gezeichnete Parzelle 2');
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('25');
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('5');
  await expect(panel.getByTestId('graphical-area-draft-no-fit')).toBeVisible();
  await expect.poll(() => canvasRect(page, 'field-rect--1')).toBeNull();
  const parcelSave = panel.getByRole('button', { name: 'Speichern' });
  await expect(parcelSave).toBeEnabled();
  let oversizedParcelWrites = 0;
  const trackOversizedParcel = (req: { method(): string; url(): string }) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/fields/') oversizedParcelWrites += 1;
  };
  page.on('request', trackOversizedParcel);
  await parcelSave.click();
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toBeFocused();
  expect(oversizedParcelWrites).toBe(0);
  page.off('request', trackOversizedParcel);

  // Reverse drag (bottom-right -> top-left) in free space inside the location boundary.
  const bound = (await canvasRect(page, `location-boundary-${location.id}`))!;
  const frame = await stageFrame(page);
  const endCorner = { x: frame.left + bound.x + bound.width - frame.meter, y: frame.top + bound.y + bound.height - frame.meter };
  await page.mouse.move(endCorner.x, endCorner.y);
  await page.mouse.down();
  await page.mouse.move(endCorner.x - 6 * frame.meter, endCorner.y - 4 * frame.meter, { steps: 5 });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('6');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('4');
  await expect(panel.getByTestId('graphical-area-draft-no-fit')).toHaveCount(0);
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveAttribute('aria-invalid', 'false');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveAttribute('aria-invalid', 'false');
  await page.mouse.up();
  // Name entered before drawing is preserved, and Save creates the parcel inside bounds.
  await expect(panel.getByRole('textbox', { name: 'Name' })).toHaveValue('Gezeichnete Parzelle 2');
  const secondCreated = page.waitForResponse(response => new URL(response.url()).pathname === '/api/fields/'
    && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const secondParcel = await (await secondCreated).json() as { id: number };
  await expect(revealed(page)).toHaveText('Gezeichnete Parzelle 2');
  await expect(page.getByTestId('location-boundary-overflow-hint')).toHaveCount(0);
  expectInside((await canvasRect(page, `field-rect-${secondParcel.id}`))!, (await canvasRect(page, `location-boundary-${location.id}`))!);
  // First parcel stays untouched.
  const firstAfterSecond = (await canvasRect(page, `field-rect-${firstParcel.id}`))!;
  expectNear(firstAfterSecond.x, firstSavedBox.x);
  expectNear(firstAfterSecond.y, firstSavedBox.y);

  // 3. Nested bed inside "esf" (8.5 × 4.2 m): oversized bed shows no-fit, middle-button pan works, direct draw works.
  await page.locator(`[data-graphical-object-target="field:${firstParcel.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'esf' }).getByRole('menuitem', { name: /^Beet hinzufügen/ }).click();
  const bedPanel = page.getByRole('region', { name: 'Neues Beet' });
  await expect(bedPanel).toBeVisible();
  await bedPanel.getByRole('textbox', { name: 'Länge (m)' }).fill('12');
  await bedPanel.getByRole('textbox', { name: 'Breite (m)' }).fill('1,2');
  await expect(bedPanel.getByTestId('graphical-area-draft-no-fit')).toBeVisible();
  const bedSave = bedPanel.getByRole('button', { name: 'Speichern' });
  await expect(bedSave).toBeEnabled();
  let oversizedBedWrites = 0;
  const trackOversizedBed = (req: { method(): string; url(): string }) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/beds/') oversizedBedWrites += 1;
  };
  page.on('request', trackOversizedBed);
  await bedSave.click();
  await expect(bedPanel.getByRole('textbox', { name: 'Name' })).toHaveAttribute('aria-invalid', 'true');
  await expect(bedPanel.getByRole('textbox', { name: 'Länge (m)' })).toHaveAttribute('aria-invalid', 'true');
  await expect(bedPanel.getByRole('textbox', { name: 'Breite (m)' })).toHaveAttribute('aria-invalid', 'true');
  await expect(bedPanel.getByRole('textbox', { name: 'Name' })).toBeFocused();
  expect(oversizedBedWrites).toBe(0);
  page.off('request', trackOversizedBed);

  // Zoom in so panning has slack, then middle-button pan over the parcel without dismissing the draft.
  await activateCanvasTool(page, 'Hineinzoomen');
  await activateCanvasTool(page, 'Hineinzoomen');
  const beforePan = (await canvasRect(page, `field-rect-${firstParcel.id}`))!;
  const panFrame = await stageFrame(page);
  const panOrigin = { x: panFrame.left + beforePan.x + beforePan.width / 2, y: panFrame.top + beforePan.y + beforePan.height / 2 };
  await page.mouse.move(panOrigin.x, panOrigin.y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(panOrigin.x - 40, panOrigin.y - 25, { steps: 4 });
  await page.mouse.up({ button: 'middle' });
  await expect(bedPanel).toBeVisible();
  await expect.poll(async () => (await canvasRect(page, `field-rect-${firstParcel.id}`))!.x).toBeLessThan(beforePan.x - 20);

  // Draw a 4 × 1.2 m bed directly inside "esf" at non-default zoom and pan, refine width to 1,5, name and save.
  const esfRect = (await canvasRect(page, `field-rect-${firstParcel.id}`))!;
  const afterPanFrame = await stageFrame(page);
  const bedStart = {
    x: afterPanFrame.left + Math.max(16, esfRect.x + 0.5 * afterPanFrame.meter),
    y: afterPanFrame.top + Math.max(16, esfRect.y + 0.5 * afterPanFrame.meter),
  };
  await page.mouse.move(bedStart.x, bedStart.y);
  await page.mouse.down();
  await page.mouse.move(bedStart.x + 4 * afterPanFrame.meter, bedStart.y + 1.2 * afterPanFrame.meter, { steps: 4 });
  await expect(bedPanel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('4');
  await expect(bedPanel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('1,2');
  await page.mouse.up();
  await bedPanel.getByRole('textbox', { name: 'Breite (m)' }).fill('1,5');
  await bedPanel.getByRole('textbox', { name: 'Name' }).fill('Beet 1');
  const bedCreated = page.waitForResponse(response => new URL(response.url()).pathname === '/api/beds/'
    && response.request().method() === 'POST');
  await bedPanel.getByRole('button', { name: 'Speichern' }).click();
  const createdBed = await (await bedCreated).json() as { id: number };
  await expect(revealed(page)).toHaveText('Beet 1');
  expect(await apiRequest(page, 'GET', `/beds/${createdBed.id}/`)).toMatchObject({ length_m: 4, width_m: 1.5 });
  expectInside((await canvasRect(page, `bed-rect-${createdBed.id}`))!, (await canvasRect(page, `field-rect-${firstParcel.id}`))!);

  // 4. Reload keeps both parcels and the nested bed in bounds and synchronized.
  await page.reload();
  await expect(page.locator(`[data-graphical-object-target="bed:${createdBed.id}"]`)).toBeAttached();
  await expect(page.getByTestId('location-boundary-overflow-hint')).toHaveCount(0);
  expectInside((await canvasRect(page, `field-rect-${firstParcel.id}`))!, (await canvasRect(page, `location-boundary-${location.id}`))!);
  expectInside((await canvasRect(page, `field-rect-${secondParcel.id}`))!, (await canvasRect(page, `location-boundary-${location.id}`))!);
  expectInside((await canvasRect(page, `bed-rect-${createdBed.id}`))!, (await canvasRect(page, `field-rect-${firstParcel.id}`))!);
});

// The list checks names in the browser; Graphic relies on the server's answer (#3011).
for (const viewport of [{ width: 1440, height: 900 }, { width: 375, height: 800 }]) {
  test(`explains a taken parcel and bed name at the name field of the draft at ${viewport.width}px (#3011)`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, `graphic-taken-name-${viewport.width}`, { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION, width_m: 40, length_m: 30 });
    const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'A', location: location.id, length_m: 20, width_m: 10,
    });
    await apiRequest(page, 'POST', '/beds/', { name: 'Beet 1', field: parcel.id, length_m: 5, width_m: 1 });
    await openGraphic(page, location.id);
    await page.setViewportSize(viewport);

    const cases = [
      {
        target: `location:${location.id}`, menu: LOCATION, action: /^Parzelle hinzufügen/, title: 'Neue Parzelle',
        endpoint: '/api/fields/', taken: 'A', free: 'B', length: '8', width: '4',
        message: 'Eine Parzelle mit diesem Namen existiert in diesem Standort bereits.',
      },
      {
        target: `field:${parcel.id}`, menu: 'A', action: /^Beet hinzufügen/, title: 'Neues Beet',
        endpoint: '/api/beds/', taken: 'Beet 1', free: 'Beet 2', length: '5', width: '1',
        message: 'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.',
      },
    ];
    for (const item of cases) {
      await page.locator(`[data-graphical-object-target="${item.target}"]`).press('Shift+F10');
      await page.getByRole('menu', { name: item.menu }).getByRole('menuitem', { name: item.action }).click();
      const panel = page.getByRole('region', { name: item.title });
      const name = panel.getByRole('textbox', { name: 'Name' });
      const length = panel.getByRole('textbox', { name: 'Länge (m)' });
      const width = panel.getByRole('textbox', { name: 'Breite (m)' });
      await name.fill(item.taken);
      await length.fill(item.length);
      await width.fill(item.width);
      const save = panel.getByRole('button', { name: 'Speichern' });
      const isWrite = (url: string, method: string) => method === 'POST' && new URL(url).pathname.endsWith(item.endpoint);
      const rejected = page.waitForRequest(req => isWrite(req.url(), req.method()));
      await save.click();
      const rejectedBody = (await rejected).postDataJSON() as Record<string, unknown>;

      await expect(name).toHaveAccessibleDescription(item.message);
      await expect(name).toHaveAttribute('aria-invalid', 'true');
      await expect(name).toBeFocused();
      await expect(length).toHaveValue(item.length);
      await expect(width).toHaveValue(item.width);
      await expect(save).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath(`taken-name-${viewport.width}-${item.free}.png`) });

      await name.fill(item.free);
      await expect(name).toHaveAttribute('aria-invalid', 'false');
      const saved = page.waitForRequest(req => isWrite(req.url(), req.method()));
      await save.click();
      expect((await saved).postDataJSON()).toEqual({ ...rejectedBody, name: item.free });
      await expect(panel).toBeHidden();
      await expect(revealed(page)).toHaveText(item.free);
    }
  });
}
