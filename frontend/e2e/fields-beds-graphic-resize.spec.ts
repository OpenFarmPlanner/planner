import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import { activateCanvasTool, apiRequest, canvasInteractionPoint, expandCompactCanvasTools, loginWithDeterministicProject } from './utils';

// In Edit graphic a selected parcel, bed or site gets resize handles. Dragging
// an edge changes that dimension in 10 cm steps; the form follows, contained
// beds keep their size, and release commits the checked size and position.

test.use({ serviceWorkers: 'block' });

const LOCATION = 'Griffhof';

async function openGraphicEditor(page: Page, locationId: number) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: LOCATION, exact: true }).click();
  await layouts;
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Flächen bearbeiten' }).click();
}

type Box = { x: number; y: number; width: number; height: number };

/** Use page coordinates for pointer input and stage coordinates for checking stored geometry. */
const shapeBox = (page: Page, testId: string, coordinates: 'page' | 'stage' = 'page') =>
  page.evaluate(({ id, space }) => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container().isConnected);
    const shape = stage?.find('Rect').find(item => item.getAttr('data-testid') === id);
    if (!stage || !shape) return null;
    if (space === 'stage') return shape.getClientRect({ relativeTo: stage });
    const frame = stage.container().getBoundingClientRect();
    const rect = shape.getClientRect();
    return { x: frame.left + rect.x, y: frame.top + rect.y, width: rect.width, height: rect.height };
  }, { id: testId, space: coordinates });

/** The page position of a resize handle, and the screen pixels of one meter. */
const handle = (page: Page, name: string) => page.evaluate(anchorName => {
  const stage = (window as unknown as { Konva?: { stages: Array<{
    container(): HTMLElement; scaleX(): number;
    findOne(selector: string): { findOne(selector: string): { getClientRect(): Box } | undefined } | undefined;
  }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  const anchor = stage?.findOne('Transformer')?.findOne(`.${anchorName}`);
  if (!stage || !anchor) return null;
  const frame = stage.container().getBoundingClientRect();
  const rect = anchor.getClientRect();
  return { x: frame.left + rect.x + rect.width / 2, y: frame.top + rect.y + rect.height / 2, meter: 18 * stage.scaleX() };
}, name);

async function dragHandle(page: Page, name: string, metersX: number, metersY: number, cancel = false) {
  await expect.poll(() => handle(page, name)).not.toBeNull();
  const point = (await handle(page, name))!;
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + metersX * point.meter, point.y + metersY * point.meter, { steps: 6 });
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
}

/** A dragged handle lands within one 10 cm step of the intended edge. */
async function expectMeters(input: ReturnType<Page['getByRole']>, expected: number) {
  await expect.poll(async () => Math.abs(Number((await input.inputValue()).replace(',', '.')) - expected))
    .toBeLessThanOrEqual(0.1 + 1e-9);
}

async function setup(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], project: string, withSeason = true) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, project, { loginAsAdmin: true });
  if (withSeason) {
    const today = new Date();
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: today.toISOString().slice(0, 10),
      end_date: new Date(today.getTime() + 90 * 86400_000).toISOString().slice(0, 10),
    });
    await page.evaluate(id => {
      localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
    }, season.id);
  }
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, length_m: 60, width_m: 40,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Griffparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Griffbeet', field: field.id, length_m: 5, width_m: 1.2,
  });
  return { location, field, bed };
}

const waitForDimensionCommit = (page: Page) => page.waitForResponse(response =>
  response.url().endsWith('/growing-area-geometry/confirm/') && response.request().method() === 'POST');

test('keeps an automatically positioned neighbor in place during a checked resize', async ({ page, request }) => {
  const { location, field } = await setup(page, request, 'graphic-resize-inferred-neighbor');
  const neighbor = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Nachbarparzelle', length_m: 12, width_m: 8,
  });
  await openGraphicEditor(page, location.id);
  await page.locator(`[data-graphical-object-target="field:${field.id}"]`).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
  const panel = page.getByTestId('graphical-area-dimensions');
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  const neighborBox = () => shapeBox(page, `field-rect-${neighbor.id}`, 'stage');
  const before = await neighborBox();
  expect(before).not.toBeNull();
  await width.fill('10,4');
  await width.press('Enter');
  await expect.poll(() => apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ width_m: 10.4 });
  await expect.poll(neighborBox).toEqual(before);
});

test('records an undo step for an unused setup resize without a season', async ({ page, request }) => {
  const { location, field } = await setup(page, request, 'seasonless-graphic-resize', false);
  await openGraphicEditor(page, location.id);
  const point = await canvasInteractionPoint(page, `field-rect-${field.id}`);
  await page.mouse.click(point.x, point.y);
  const width = page.getByTestId('graphical-area-dimensions').getByRole('textbox', { name: 'Breite (m)' });
  await width.fill('10,4');
  const saved = waitForDimensionCommit(page);
  await width.press('Enter');
  expect((await saved).ok(), await (await saved).text()).toBe(true);
  await expect(width).toBeEditable();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(width).toHaveValue('10');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect(width).toHaveValue('10,4');
});

test('commits a handle resize and immediately selects the next numeric editor', async ({ page, request }) => {
  const { location, field, bed } = await setup(page, request, 'graphic-resize');
  await openGraphicEditor(page, location.id);

  const parcel = (await shapeBox(page, `field-rect-${field.id}`))!;
  const bedBefore = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  // A plain click on the parcel, away from its bed, selects it for resizing.
  await page.mouse.click(parcel.x + parcel.width * 0.85, parcel.y + parcel.height * 0.85);
  const panel = page.getByRole('region', { name: 'Abmessungen von „Griffparzelle“' });
  await expect(panel.getByRole('button', { name: 'Speichern' })).toHaveCount(0);
  await expect(panel).not.toContainText('Ziehe die Griffe an Ecken und Kanten');

  // The default view runs the length across the screen.
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let confirms = 0;
  await page.route('**/growing-area-geometry/confirm/', async route => {
    confirms += 1;
    await delayed;
    await route.continue();
  });
  const before = await apiRequest<{ field_layouts: unknown[] }>(page, 'GET', `/locations/${location.id}/layouts/`);
  const saved = waitForDimensionCommit(page);
  const bedPanel = page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' });
  let previewWidth: number;
  try {
    await dragHandle(page, 'top-center', 0, 1);
    await expect.poll(() => confirms).toBe(1);
    previewWidth = Number((await width.inputValue()).replace(',', '.'));
    expect(previewWidth).toBeLessThan(9.9);
    expect(previewWidth).toBeGreaterThan(8);
    expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 20, width_m: 10 });
    const bedAfter = (await shapeBox(page, `bed-rect-${bed.id}`))!;
    expect(Math.abs(bedAfter.width - bedBefore.width)).toBeLessThan(1);
    expect(Math.abs(bedAfter.height - bedBefore.height)).toBeLessThan(1);
    await page.mouse.click(bedAfter.x + bedAfter.width / 2, bedAfter.y + bedAfter.height / 2);
    await expect(bedPanel).toBeVisible();
    await expect(panel).toHaveCount(0);
  } finally { release(); }
  expect((await saved).status(), await (await saved).text()).toBe(200);
  const bedLength = bedPanel.getByRole('textbox', { name: 'Länge (m)' });
  const bedWidth = bedPanel.getByRole('textbox', { name: 'Breite (m)' });
  await expect(bedLength).toBeEditable();
  await bedLength.fill('5,2');
  await bedLength.press('Tab');
  await expect(bedWidth).toBeFocused();
  expect(confirms).toBe(1);
  await bedWidth.fill('1,4');
  const typed = waitForDimensionCommit(page);
  await bedWidth.press('Enter');
  await bedWidth.blur();
  expect((await typed).ok(), await (await typed).text()).toBe(true);
  await expect(bedWidth).toBeEditable();
  expect(confirms).toBe(2);
  const savedField = await apiRequest<{ width_m: number }>(page, 'GET', `/fields/${field.id}/`);
  expect(savedField.width_m).toBe(previewWidth!);
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 5.2, width_m: 1.4 });
  const layouts = await apiRequest<{ field_layouts: Array<{ field: number; x: number; y: number }> }>(
    page, 'GET', `/locations/${location.id}/layouts/`);
  expect(layouts.field_layouts).not.toEqual(before.field_layouts);

  await bedWidth.press('Escape');
  await expect(bedPanel).toHaveCount(0);
  const history = page.getByTestId('graphical-history-tools');
  const undo = history.getByRole('button', { name: 'Rückgängig' });
  const redo = history.getByRole('button', { name: 'Wiederholen' });
  for (const [control, fieldWidth, bedWidth] of [
    [undo, savedField.width_m, 1.2], [undo, 10, 1.2],
    [redo, savedField.width_m, 1.2], [redo, savedField.width_m, 1.4],
  ] as const) {
    const reversal = page.waitForResponse(response => response.url().endsWith('/revert/'));
    await control.click();
    expect((await reversal).ok(), await (await reversal).text()).toBe(true);
    expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ width_m: fieldWidth });
    expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ width_m: bedWidth });
  }

  // After a reload the parcel keeps its measured proportions.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect.poll(async () => {
    const box = await shapeBox(page, `field-rect-${field.id}`);
    return box ? box.width / box.height : 0;
  }).toBeCloseTo(20 / savedField.width_m, 1);
});

test('cancels a bed resize gesture without a write and commits a measured site resize', async ({ page, request }) => {
  const { location, field, bed } = await setup(page, request, 'graphic-resize-bed');
  await openGraphicEditor(page, location.id);

  const bedBox = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  await page.mouse.click(bedBox.x + bedBox.width / 2, bedBox.y + bedBox.height / 2);
  const bedPanel = page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' });
  await expect(bedPanel).toBeVisible();
  let writes = 0;
  page.on('request', item => { if (['PUT', 'PATCH'].includes(item.method())) writes += 1; });
  await dragHandle(page, 'bottom-right', 1, 0.5, true);
  await expectMeters(bedPanel.getByRole('textbox', { name: 'Länge (m)' }), 5);
  await page.keyboard.press('Escape');
  await expect(bedPanel).toHaveCount(0);
  await expect.poll(async () => Math.abs((await shapeBox(page, `bed-rect-${bed.id}`))!.width - bedBox.width))
    .toBeLessThan(1);
  expect(writes).toBe(0);

  // The site is selected on its boundary line.
  const boundary = (await shapeBox(page, `location-boundary-${location.id}`))!;
  await page.mouse.click(boundary.x + boundary.width / 2, boundary.y + 1);
  const sitePanel = page.getByRole('region', { name: `Abmessungen von „${LOCATION}“` });
  await expect(sitePanel).toBeVisible();
  const committed = waitForDimensionCommit(page);
  await dragHandle(page, 'middle-right', 5, 0);
  const siteLength = sitePanel.getByRole('textbox', { name: 'Länge (m)' });
  await expectMeters(siteLength, 65);
  const savedLength = Number((await siteLength.inputValue()).replace(',', '.'));
  expect((await committed).ok(), await (await committed).text()).toBe(true);
  expect(await apiRequest(page, 'GET', `/locations/${location.id}/`)).toMatchObject({ length_m: savedLength, width_m: 40 });
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 20, width_m: 10 });
});

test('in a rotated view an edge handle changes the dimension that runs along it', async ({ page, request }) => {
  const { location, field } = await setup(page, request, 'graphic-resize-rotated');
  await openGraphicEditor(page, location.id);
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');

  // Keyboard route: the Edit graphic menu offers the same measurements.
  await page.locator(`[data-graphical-object-target="field:${field.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Griffparzelle' }).getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
  const panel = page.getByRole('region', { name: 'Abmessungen von „Griffparzelle“' });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  const point = await canvasInteractionPoint(page, `field-rect-${field.id}`);
  await page.mouse.click(point.x, point.y);
  await expect(panel).toBeVisible();
  const committed = waitForDimensionCommit(page);
  // After a quarter turn the length runs down the screen.
  await dragHandle(page, 'bottom-center', 0, 2);
  const length = panel.getByRole('textbox', { name: 'Länge (m)' });
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('10');
  const savedLength = Number((await length.inputValue()).replace(',', '.'));
  expect(savedLength).toBeCloseTo(22, 0);
  expect((await committed).ok(), await (await committed).text()).toBe(true);
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: savedLength, width_m: 10 });
});

// Selecting an area shows its measurements in a toolbar above the canvas: the
// area stays where it was and uncovered, the focus stays on the canvas and
// nothing is written until Save (#1776).
test('selecting an area opens the dimension editor in the sidebar without moving or covering it', async ({ page, request }) => {
  const { location, field, bed } = await setup(page, request, 'graphic-resize-toolbar');
  await openGraphicEditor(page, location.id);
  let writes = 0;
  page.on('request', item => { if (['PUT', 'PATCH', 'POST'].includes(item.method())) writes += 1; });

  const parcel = (await shapeBox(page, `field-rect-${field.id}`))!;
  await page.mouse.click(parcel.x + parcel.width * 0.85, parcel.y + parcel.height * 0.85);
  const toolbar = page.getByRole('region', { name: 'Abmessungen von „Griffparzelle“' });
  await expect(toolbar).toBeVisible();
  const length = toolbar.getByRole('textbox', { name: 'Länge (m)' });
  await expect(length).not.toBeFocused();
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toHaveCount(0);
  // Outside the drawing area: the wide layout shows the editor in the sidebar beside the drawing (#1993),
  // so the parcel neither moves nor gets covered.
  await expect(page.getByTestId('graphical-sidebar').getByRole('region', { name: 'Abmessungen von „Griffparzelle“' })).toBeVisible();
  const bar = (await toolbar.boundingBox())!;
  const canvas = (await page.locator('.konvajs-content').first().boundingBox())!;
  expect(bar.x).toBeGreaterThanOrEqual(canvas.x + canvas.width - 1);
  const selected = (await shapeBox(page, `field-rect-${field.id}`))!;
  expect(Math.abs(selected.y - parcel.y)).toBeLessThan(1);
  await expect.poll(() => handle(page, 'middle-right')).not.toBeNull();

  // An incomplete decimal is retained with feedback and never sent to the server.
  await length.fill('20,');
  const bedBox = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  await page.mouse.click(bedBox.x + bedBox.width / 2, bedBox.y + bedBox.height / 2);
  await expect(toolbar).toBeVisible();
  await expect(toolbar.getByRole('alert')).toContainText('Gib eine vollständige Länge und Breite');
  await expect(length).toHaveValue('20,');
  await expect(page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' })).toHaveCount(0);

  // Escape drops the unsaved size, a second Escape clears the selection.
  await page.keyboard.press('Escape');
  await expect(length).toHaveValue('20');
  await page.keyboard.press('Escape');
  await expect(toolbar).toHaveCount(0);
  await expect.poll(async () => Math.abs((await shapeBox(page, `field-rect-${field.id}`))!.y - parcel.y)).toBeLessThan(1);

  // Leaving Edit graphic clears an unchanged selection.
  const bedNow = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  await page.mouse.click(bedNow.x + bedNow.width / 2, bedNow.y + bedNow.height / 2);
  await expect(page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' })).toBeVisible();
  await page.getByRole('button', { name: 'Anbauplanung', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' })).toHaveCount(0);
  expect(writes).toBe(0);
});

test.describe('compact physical history', () => {
  test.use({ hasTouch: true });

  test('puts both history commands in the existing disclosure on phone, landscape and fullscreen', async ({ page, request }, info) => {
    const { location, field } = await setup(page, request, 'compact-dimension-history');
    await page.setViewportSize({ width: 375, height: 800 });
    await openGraphicEditor(page, location.id);
    const navigation = page.getByTestId('graphical-canvas-tools');
    const undo = navigation.getByRole('button', { name: 'Rückgängig' });
    const redo = navigation.getByRole('button', { name: 'Wiederholen' });
    const trigger = navigation.getByRole('button', { name: 'Weitere Grafikwerkzeuge' });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: 'Rückgängig' })).toHaveCount(0);
    await expandCompactCanvasTools(page, 'touch');
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    await trigger.tap();

    const point = await canvasInteractionPoint(page, `field-rect-${field.id}`);
    await page.touchscreen.tap(point.x, point.y);
    const panel = page.getByTestId('graphical-area-dimensions');
    const width = panel.getByRole('textbox', { name: 'Breite (m)' });
    await width.fill('10,2');
    const saved = waitForDimensionCommit(page);
    await width.press('Tab');
    expect((await saved).ok(), await (await saved).text()).toBe(true);
    await expect(width).toBeEditable();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    for (const viewport of [{ width: 320, height: 800 }, { width: 375, height: 800 }, { width: 667, height: 320 }]) {
      await page.setViewportSize(viewport);
      await expandCompactCanvasTools(page, 'touch');
      for (const control of [undo, redo]) {
        await expect(control).toBeVisible();
        const bounds = (await control.boundingBox())!;
        expect(bounds.width).toBe(44);
        expect(bounds.height).toBe(44);
      }
      await expect(undo).toBeEnabled();
      await page.screenshot({ path: info.outputPath(`dimension-history-${viewport.width}.png`), animations: 'disabled' });
      await undo.press('Escape');
      await expect(trigger).toBeFocused();
      await expect(undo).toHaveCount(0);
    }
    await activateCanvasTool(page, 'Vollbild öffnen', 'touch');
    await expandCompactCanvasTools(page, 'touch');
    await expect(undo).toBeEnabled();
    expect(await undo.evaluate(button => document.fullscreenElement?.contains(button))).toBe(true);
    await undo.tap();
    await expect(redo).toBeEnabled();
    await redo.tap();
    await expect(undo).toBeEnabled();
  });
});

test('keeps every measurement visible on narrow screens and in fullscreen', async ({ page, request }, testInfo) => {
  const { field } = await setup(page, request, 'graphic-resize-toolbar-phone');
  const profiles = [
    { language: 'de', width: 320, height: 800, graphic: 'Grafik', site: 'Standort', mode: 'Flächen bearbeiten', edit: 'Abmessungen bearbeiten',
      length: 'Länge (m)', widthLabel: 'Breite (m)', area: 'Fläche: 200 m²', cancel: 'Abbrechen' },
    { language: 'fr', width: 375, height: 800, graphic: 'Graphique', site: 'Site', mode: 'Modifier les surfaces', edit: 'Modifier les dimensions',
      length: 'Longueur (m)', widthLabel: 'Largeur (m)', area: 'Surface : 200 m²', cancel: 'Annuler' },
    { language: 'es', width: 375, height: 800, graphic: 'Gráfico', site: 'Ubicación', mode: 'Editar superficies', edit: 'Editar medidas',
      length: 'Longitud (m)', widthLabel: 'Anchura (m)', area: 'Superficie: 200 m²', cancel: 'Cancelar' },
    { language: 'de', width: 667, height: 320, graphic: 'Grafik', site: 'Standort', mode: 'Flächen bearbeiten', edit: 'Abmessungen bearbeiten',
      length: 'Länge (m)', widthLabel: 'Breite (m)', area: 'Fläche: 200 m²', cancel: 'Abbrechen' },
  ];
  for (const profile of profiles) {
    await test.step(`${profile.language} ${profile.width} × ${profile.height}`, async () => {
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: profile.language });
      await page.setViewportSize({ width: profile.width, height: profile.height });
      await page.goto('/app/fields-beds');
      await page.getByRole('button', { name: profile.graphic, exact: true }).click();
      await page.getByRole('combobox', { name: new RegExp(`^${profile.site}(?: · .+)?$`) }).click();
      await page.getByRole('option', { name: LOCATION, exact: true }).click();
      await page.getByRole('button', { name: profile.mode, exact: true }).click();
      const target = page.locator(`[data-graphical-object-target="field:${field.id}"]`);
      const toolbar = page.getByTestId('graphical-area-dimensions');
      const canvas = page.locator('.konvajs-content');
      const checkToolbar = async (mode: string) => {
        // Unlike ordinary selection, the explicit keyboard command focuses the first input.
        await target.press('Shift+F10');
        await page.getByRole('menu', { name: 'Griffparzelle' }).getByRole('menuitem', { name: profile.edit }).click();
        const length = toolbar.getByRole('textbox', { name: profile.length });
        await expect(length).toBeFocused();
        const width = toolbar.getByRole('textbox', { name: profile.widthLabel });
        await expect(width).toHaveValue('10');
        const area = toolbar.getByRole('status');
        await expect(area).toHaveText(profile.area);
        const bounds = (await toolbar.boundingBox())!;
        const canvasBounds = (await canvas.boundingBox())!;
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(canvasBounds.y + 1);
        expect(canvasBounds.height).toBeGreaterThan(0);
        for (const control of [length, width, ...await toolbar.locator('label').all(), ...await toolbar.getByRole('button').all()]) {
          const box = (await control.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(bounds.x);
          expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
        }
        // Measure the rendered text, including m², so visual overflow cannot pass on layout width alone.
        const textBounds = await area.evaluate(element => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const { left, right, bottom } = range.getBoundingClientRect();
          return { left, right, bottom };
        });
        expect(textBounds.left).toBeGreaterThanOrEqual(bounds.x);
        expect(textBounds.right).toBeLessThanOrEqual(Math.min(bounds.x + bounds.width, profile.width));
        expect(textBounds.bottom).toBeLessThanOrEqual(canvasBounds.y + 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(profile.width);
        await page.screenshot({ path: testInfo.outputPath(`${profile.language}-${profile.width}-${mode}.png`), animations: 'disabled' });
        if (profile.width === 320) {
          await length.fill('19,5');
          if (mode === 'fullscreen') {
            await toolbar.getByRole('button', { name: profile.cancel }).focus();
            await page.keyboard.press('l');
          } else {
            await openPlanningDestination(page, 'fields-beds');
          }
          const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
          await expect(discard).toBeVisible();
          if (mode === 'fullscreen') {
            expect(await discard.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
          }
          await discard.getByRole('button', { name: 'Weiter bearbeiten' }).click();
          await expect(length).toHaveValue('19,5');
        }
        await toolbar.getByRole('button', { name: profile.cancel }).click();
        await expect(toolbar).toHaveCount(0);
      };
      await checkToolbar('windowed');
      if (profile.width === 320) {
        await activateCanvasTool(page, 'Vollbild öffnen');
        await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
        await checkToolbar('fullscreen');
        await activateCanvasTool(page, 'Vollbild schließen');
      }
    });
  }
});
