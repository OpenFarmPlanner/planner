import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, expandCompactCanvasTools, loginWithDeterministicProject, transformerAnchorPoint,
  waitForGraphicWriteIdle,
} from './utils';

// In Edit graphic a selected parcel, bed or site gets resize handles. Dragging
// an edge changes that dimension in 10 cm steps; the form follows, and release
// commits the checked size and position. Beds follow the length of their parcel
// (#3364) and keep their size in every other resize.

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

/** Use page coordinates for pointer input and stage coordinates for checking stored geometry. */
const shapeBox = (page: Page, testId: string, coordinates: 'page' | 'stage' = 'page') =>
  page.evaluate(({ id, space }) => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container().isConnected);
    const shape = stage?.find('Rect').find(item => item.getAttr('data-testid') === id);
    if (!stage || !shape) return null;
    if (space === 'stage') return shape.getClientRect({ relativeTo: stage, skipStroke: true });
    const frame = stage.container().getBoundingClientRect();
    const rect = shape.getClientRect();
    return { x: frame.left + rect.x, y: frame.top + rect.y, width: rect.width, height: rect.height };
  }, { id: testId, space: coordinates });

const handle = transformerAnchorPoint;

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
  let season: { id: number } | undefined;
  if (withSeason) {
    const today = new Date();
    season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: today.toISOString().slice(0, 10),
      end_date: new Date(today.getTime() + 90 * 86400_000).toISOString().slice(0, 10),
    });
    await page.evaluate(id => {
      localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
    }, season!.id);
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
  return { location, field, bed, season };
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
  await waitForGraphicWriteIdle(page, 'redo');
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
    { language: 'de', width: 320, height: 800, site: 'Standort', mode: 'Flächen bearbeiten', edit: 'Abmessungen bearbeiten',
      length: 'Länge (m)', widthLabel: 'Breite (m)', area: 'Fläche: 200 m²', cancel: 'Abbrechen' },
    { language: 'fr', width: 375, height: 800, site: 'Site', mode: 'Modifier les surfaces', edit: 'Modifier les dimensions',
      length: 'Longueur (m)', widthLabel: 'Largeur (m)', area: 'Surface : 200 m²', cancel: 'Annuler' },
    { language: 'es', width: 375, height: 800, site: 'Ubicación', mode: 'Editar superficies', edit: 'Editar medidas',
      length: 'Longitud (m)', widthLabel: 'Anchura (m)', area: 'Superficie: 200 m²', cancel: 'Cancelar' },
    { language: 'de', width: 667, height: 320, site: 'Standort', mode: 'Flächen bearbeiten', edit: 'Abmessungen bearbeiten',
      length: 'Länge (m)', widthLabel: 'Breite (m)', area: 'Fläche: 200 m²', cancel: 'Abbrechen' },
  ];
  for (const profile of profiles) {
    await test.step(`${profile.language} ${profile.width} × ${profile.height}`, async () => {
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: profile.language });
      await page.setViewportSize({ width: profile.width, height: profile.height });
      await page.goto('/app/fields-beds');
      await openPlanningDestination(page, 'graphic-planning');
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

test.describe('beds follow the length of their parcel (#3364)', () => {
  const PARCEL = 'Griffparzelle';
  // Units of a saved bed position per metre in the padded frame of a 20 × 10 m parcel.
  const UNITS = { x: 16, y: 15.8 };

  /** The parcel of 20 m with bed A of 20 m and bed B of 12 m that starts at 5 m. */
  async function setupBeds(page: Page, request: Parameters<typeof setup>[1], project: string) {
    const { location, field, season, bed: first } = await setup(page, request, project);
    await apiRequest(page, 'DELETE', `/beds/${first.id}/`);
    const bed = (name: string, length: number) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: length, width_m: 2,
    });
    const a = await bed('Beet A', 20);
    const b = await bed('Beet B', 12);
    await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
      field_layouts: [{ field: field.id, x: 180, y: 360 }],
      bed_layouts: [{ bed: a.id, x: UNITS.x, y: 0 }, { bed: b.id, x: 5 * UNITS.x, y: 5 * UNITS.y }],
      location_boundary: { x: 0, y: 0 },
    });
    const shown = async () => {
      const [parcel, bedA, bedB] = await Promise.all([
        shapeBox(page, `field-rect-${field.id}`, 'stage'), shapeBox(page, `bed-rect-${a.id}`, 'stage'),
        shapeBox(page, `bed-rect-${b.id}`, 'stage'),
      ]);
      return { parcel: parcel!, a: bedA!, b: bedB! };
    };
    /** Lengths in metres, and where bed B starts from the origin of the parcel, as drawn. */
    const drawn = async (vertical = false) => {
      const rects = await shown();
      const round = (value: number) => Math.round(value / 18 * 10) / 10;
      if (vertical) {
        return { parcel: round(rects.parcel.height), a: round(rects.a.height), b: round(rects.b.height) };
      }
      return {
        parcel: round(rects.parcel.width), a: round(rects.a.width), b: round(rects.b.width),
        // In the default view the length runs from right to left.
        start: round(rects.parcel.x + rects.parcel.width - rects.b.x - rects.b.width),
      };
    };
    const saved = async () => {
      const [parcel, bedA, bedB] = await Promise.all([
        apiRequest<{ length_m: number }>(page, 'GET', `/fields/${field.id}/`),
        apiRequest<{ length_m: number }>(page, 'GET', `/beds/${a.id}/`),
        apiRequest<{ length_m: number }>(page, 'GET', `/beds/${b.id}/`),
      ]);
      return [parcel.length_m, bedA.length_m, bedB.length_m];
    };
    return { location, field, season, a, b, drawn, saved };
  }

  const panelOf = (page: Page) => page.getByRole('region', { name: `Abmessungen von „${PARCEL}“` });
  /** Selects the parcel beside its beds. */
  const selectParcel = async (page: Page, fieldId: number, touch = false, free: { xRatio?: number; yRatio?: number } = { yRatio: 0.9 }) => {
    const point = await canvasInteractionPoint(page, `field-rect-${fieldId}`, free);
    if (touch) await page.touchscreen.tap(point.x, point.y);
    else await page.mouse.click(point.x, point.y);
    await expect(panelOf(page)).toBeVisible();
  };
  /** Drags through the offsets in metres; the caller releases. */
  const holdHandle = async (page: Page, name: string, ...offsets: [number, number][]) => {
    await expect.poll(() => handle(page, name)).not.toBeNull();
    const point = (await handle(page, name))!;
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    for (const [x, y] of offsets) {
      await page.mouse.move(point.x + x * point.meter, point.y + y * point.meter, { steps: 6 });
    }
  };
  const undoLast = async (page: Page) => {
    await waitForGraphicWriteIdle(page, 'undo');
    const reverted = page.waitForResponse(response => response.url().endsWith('/revert/'));
    await page.keyboard.press('Control+z');
    expect((await reverted).ok(), await (await reverted).text()).toBe(true);
  };
  const START = { parcel: 20, a: 20, b: 12, start: 5 };

  /** Every request that saves something, from now on. */
  const recordWrites = (page: Page) => {
    const writes: string[] = [];
    page.on('request', item => {
      if (item.url().includes('/api/') && item.method() !== 'GET') writes.push(new URL(item.url()).pathname);
    });
    return writes;
  };
  const savedPositions = async (page: Page, locationId: number) => {
    type Placed = { field?: number; bed?: number; x: number; y: number };
    const layouts = await apiRequest<{ field_layouts: Placed[]; bed_layouts: Placed[] }>(
      page, 'GET', `/locations/${locationId}/layouts/`);
    const placed = ({ field, bed, x, y }: Placed) => [bed ?? field, x, y];
    return { fields: layouts.field_layouts.map(placed), beds: layouts.bed_layouts.map(placed).sort() };
  };
  /** Replaces the text of a size field with real key presses. */
  const typeInto = async (page: Page, input: ReturnType<Page['getByRole']>, text: string) => {
    await input.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type(text);
  };
  const pressEnterAndWait = async (page: Page) => {
    const committed = waitForDimensionCommit(page);
    await page.keyboard.press('Enter');
    expect((await committed).ok(), await (await committed).text()).toBe(true);
    await waitForGraphicWriteIdle(page, 'undo');
  };
  /** A history key in the field that holds the cursor, which keeps it. */
  const stepInField = async (page: Page, key: string, input: ReturnType<Page['getByRole']>, shown: string) => {
    const reverted = page.waitForResponse(response => response.url().endsWith('/revert/'));
    await page.keyboard.press(key);
    expect((await reverted).ok(), await (await reverted).text()).toBe(true);
    await expect(input).toHaveValue(shown);
    await expect(input).toBeFocused();
  };
  /** Clicks beside the fields, on the area below them. */
  const leaveField = async (page: Page, input: ReturnType<Page['getByRole']>) => {
    await page.getByTestId('graphical-area-dimensions').getByText(/^Fläche: /).click();
    await expect(input).not.toBeFocused();
  };

  test('Ctrl+Z in the field of a saved length undoes the change with its beds, and leaving saves nothing (#3600)', async ({ page, request }) => {
    const { location, field, drawn, saved } = await setupBeds(page, request, 'graphic-beds-field-undo');
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    const before = await savedPositions(page, location.id);
    const length = panelOf(page).getByRole('textbox', { name: 'Länge (m)' });
    await typeInto(page, length, '10');
    await pressEnterAndWait(page);
    await expect.poll(saved).toEqual([10, 10, 10]);
    await expect(length).toBeFocused();

    const writes = recordWrites(page);
    await stepInField(page, 'Control+z', length, '20');
    await expect.poll(saved).toEqual([20, 20, 12]);
    await expect.poll(drawn).toEqual(START);
    expect(await savedPositions(page, location.id)).toEqual(before);
    await waitForGraphicWriteIdle(page, 'redo');
    await leaveField(page, length);
    expect(await saved()).toEqual([20, 20, 12]);
    expect(writes).toEqual([expect.stringMatching(/\/revert\/$/)]);
  });

  test('Ctrl+Z in a length field changes only the text until it is saved (#3600)', async ({ page, request }) => {
    const { location, field, drawn, saved } = await setupBeds(page, request, 'graphic-beds-field-text-undo');
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    const length = panelOf(page).getByRole('textbox', { name: 'Länge (m)' });
    const writes = recordWrites(page);
    await typeInto(page, length, '10');
    await page.keyboard.press('Control+z');
    await expect(length).toHaveValue('1');
    await page.keyboard.press('Control+z');
    await expect(length).toHaveValue('20');
    await expect.poll(drawn).toEqual(START);
    await leaveField(page, length);
    expect(await saved()).toEqual([20, 20, 12]);
    expect(writes).toEqual([]);

    await typeInto(page, length, '10');
    await pressEnterAndWait(page);
    writes.length = 0;
    // Typed after the save: first the text goes back, only then the saved change.
    await page.keyboard.type('5');
    await expect(length).toHaveValue('105');
    await page.keyboard.press('Control+z');
    await expect(length).toHaveValue('10');
    expect(await saved()).toEqual([10, 10, 10]);
    expect(writes).toEqual([]);
    await stepInField(page, 'Control+z', length, '20');
    await expect.poll(saved).toEqual([20, 20, 12]);

    // Escape still drops typed text first, without a write.
    writes.length = 0;
    await expect(length).toBeEditable();
    await typeInto(page, length, '7');
    await page.keyboard.press('Escape');
    await expect(length).toHaveValue('20');
    expect(writes).toEqual([]);
  });

  test('two saved lengths are undone and redone one by one from the field (#3600)', async ({ page, request }) => {
    const { location, field, drawn, saved } = await setupBeds(page, request, 'graphic-beds-field-undo-twice');
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    const length = panelOf(page).getByRole('textbox', { name: 'Länge (m)' });
    for (const value of ['15', '10']) {
      await typeInto(page, length, value);
      await pressEnterAndWait(page);
    }
    await expect.poll(saved).toEqual([10, 10, 10]);

    const writes = recordWrites(page);
    for (const [key, shown, lengths] of [
      ['Control+z', '15', [15, 15, 12]], ['Control+z', '20', [20, 20, 12]],
      ['Control+y', '15', [15, 15, 12]], ['Control+Shift+z', '10', [10, 10, 10]],
      ['Control+z', '15', [15, 15, 12]], ['Control+z', '20', [20, 20, 12]],
    ] as const) {
      await stepInField(page, key, length, shown);
      await expect.poll(saved).toEqual(lengths);
      await expect(length).toBeEditable();
    }
    await expect.poll(drawn).toEqual(START);
    // Nothing is left to undo: the text stays as saved.
    await page.keyboard.press('Control+z');
    await expect(length).toHaveValue('20');
    await leaveField(page, length);
    expect(await saved()).toEqual([20, 20, 12]);
    expect(writes).toHaveLength(6);
  });

  test('a parcel width and a bed length and width are undone from their fields the same way (#3600)', async ({ page, request }) => {
    const { location, field, b } = await setupBeds(page, request, 'graphic-beds-field-undo-sides');
    await openGraphicEditor(page, location.id);
    const before = await savedPositions(page, location.id);
    const sizes = async () => {
      const [parcel, bed] = await Promise.all([
        apiRequest<{ length_m: number; width_m: number }>(page, 'GET', `/fields/${field.id}/`),
        apiRequest<{ length_m: number; width_m: number }>(page, 'GET', `/beds/${b.id}/`),
      ]);
      return { parcel: [parcel.length_m, parcel.width_m], bed: [bed.length_m, bed.width_m] };
    };
    const original = { parcel: [20, 10], bed: [12, 2] };
    const writes = recordWrites(page);

    for (const { target, name, typed, shown, changed } of [
      { target: 'field', name: 'Breite (m)', typed: '6', shown: '10', changed: { parcel: [20, 6], bed: [12, 2] } },
      { target: 'bed', name: 'Länge (m)', typed: '8', shown: '12', changed: { parcel: [20, 10], bed: [8, 2] } },
      { target: 'bed', name: 'Breite (m)', typed: '1', shown: '2', changed: { parcel: [20, 10], bed: [12, 1] } },
    ] as const) {
      await test.step(`${target} ${name}`, async () => {
        if (target === 'field') await selectParcel(page, field.id);
        else {
          const point = await canvasInteractionPoint(page, `bed-rect-${b.id}`);
          await page.mouse.click(point.x, point.y);
        }
        const input = page.getByTestId('graphical-area-dimensions').getByRole('textbox', { name });
        await expect(input).toHaveValue(shown);
        await typeInto(page, input, typed);
        await pressEnterAndWait(page);
        await expect.poll(sizes).toEqual(changed);
        await stepInField(page, 'Control+z', input, shown);
        await expect.poll(sizes).toEqual(original);
        expect(await savedPositions(page, location.id)).toEqual(before);
        await waitForGraphicWriteIdle(page, 'redo');
        writes.length = 0;
        await leaveField(page, input);
        expect(await sizes()).toEqual(original);
        expect(writes).toEqual([]);
      });
    }
  });

  test('Ctrl+Z while the length is still being saved neither loses nor repeats the save (#3600)', async ({ page, request }) => {
    const { location, field, saved } = await setupBeds(page, request, 'graphic-beds-field-undo-saving');
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    const length = panelOf(page).getByRole('textbox', { name: 'Länge (m)' });
    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/growing-area-geometry/confirm/', async route => {
      await held;
      await route.continue();
    });
    const writes = recordWrites(page);
    await typeInto(page, length, '10');
    const committed = waitForDimensionCommit(page);
    await page.keyboard.press('Enter');
    await expect(length).not.toBeEditable();
    await page.keyboard.press('Control+z');
    await expect(length).toHaveValue('10');
    release();
    expect((await committed).ok(), await (await committed).text()).toBe(true);
    await waitForGraphicWriteIdle(page, 'undo');
    await expect.poll(saved).toEqual([10, 10, 10]);
    expect(writes.filter(path => path.endsWith('/confirm/') || path.endsWith('/revert/'))).toHaveLength(1);
    await stepInField(page, 'Control+z', length, '20');
    await expect.poll(saved).toEqual([20, 20, 12]);
  });

  test('shows the result while dragging, saves it on release and restores it in one step', async ({ page, request }) => {
    const { location, field, drawn, saved } = await setupBeds(page, request, 'graphic-beds-follow');
    await openGraphicEditor(page, location.id);
    await expect.poll(drawn).toEqual(START);
    let requests = 0;
    page.on('request', item => { if (item.url().includes('/api/') && item.method() !== 'GET') requests += 1; });
    await selectParcel(page, field.id);

    for (const [name, metersX, expected] of [
      ['middle-left', 2, { parcel: 18, a: 18, b: 12, start: 5 }],
      ['middle-left', 5, { parcel: 15, a: 15, b: 12, start: 3 }],
      ['bottom-left', 10, { parcel: 10, a: 10, b: 10, start: 0 }],
      ['middle-left', -3.95, { parcel: 24, a: 24, b: 12, start: 5 }],
      // The edge at the origin: the beds keep their place in the parcel.
      ['middle-right', -1.95, { parcel: 18, a: 18, b: 12, start: 5 }],
      ['top-right', -4.95, { parcel: 15, a: 15, b: 12, start: 3 }],
    ] as const) {
      await test.step(`${name} to ${expected.parcel} m`, async () => {
        requests = 0;
        await holdHandle(page, name, [metersX, 0]);
        await expect.poll(drawn).toEqual(expected);
        expect(requests).toBe(0);
        const committed = waitForDimensionCommit(page);
        await page.mouse.up();
        expect((await committed).ok(), await (await committed).text()).toBe(true);
        await expect.poll(saved).toEqual([expected.parcel, expected.a, expected.b]);
        await waitForGraphicWriteIdle(page, 'undo');
        expect(await drawn()).toEqual(expected);
        const message = page.getByRole('alert').filter({ hasText: /Beet/ });
        await expect(message).toHaveCount(1);
        await expect(message.getByRole('button', { name: 'Rückgängig' })).toBeVisible();
        await undoLast(page);
        await expect.poll(saved).toEqual([20, 20, 12]);
        await expect.poll(drawn).toEqual(START);
        // The message of an undone change does not offer the same undo again.
        await expect(message).toHaveCount(0);
      });
    }
  });

  test('saves nothing for the original size or a cancelled gesture', async ({ page, request }) => {
    const { location, field, drawn, saved } = await setupBeds(page, request, 'graphic-beds-follow-cancel');
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    let writes = 0;
    page.on('request', item => { if (['PUT', 'PATCH', 'POST'].includes(item.method())) writes += 1; });
    await holdHandle(page, 'middle-left', [10, 0]);
    await expect.poll(drawn).toEqual({ parcel: 10, a: 10, b: 10, start: 0 });
    const point = (await handle(page, 'middle-left'))!;
    await page.mouse.move(point.x - 10 * point.meter, point.y, { steps: 6 });
    await expect.poll(drawn).toEqual(START);
    await page.mouse.up();
    await expect.poll(drawn).toEqual(START);

    for (const cancel of [
      () => page.keyboard.press('Escape'),
      () => page.evaluate(() => { window.dispatchEvent(new Event('pointercancel')); }),
      () => page.evaluate(() => { window.dispatchEvent(new Event('blur')); }),
    ]) {
      await holdHandle(page, 'middle-left', [5, 0]);
      await expect.poll(drawn).toEqual({ parcel: 15, a: 15, b: 12, start: 3 });
      await cancel();
      await expect.poll(drawn).toEqual(START);
      await page.mouse.up();
    }
    expect(writes).toBe(0);
    expect(await saved()).toEqual([20, 20, 12]);
  });

  test('the sidebar gives the same result, its message undoes the same step, and a width changes no bed', async ({ page, request }) => {
    const { location, field, b, drawn, saved } = await setupBeds(page, request, 'graphic-beds-follow-sidebar');
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    const length = panelOf(page).getByRole('textbox', { name: 'Länge (m)' });
    const typed = waitForDimensionCommit(page);
    await length.fill('15');
    await expect.poll(drawn).toEqual({ parcel: 15, a: 15, b: 12, start: 3 });
    await length.press('Enter');
    expect((await typed).ok(), await (await typed).text()).toBe(true);
    await expect.poll(saved).toEqual([15, 15, 12]);
    await waitForGraphicWriteIdle(page, 'undo');
    expect(await drawn()).toEqual({ parcel: 15, a: 15, b: 12, start: 3 });

    const undone = page.waitForResponse(response => response.url().endsWith('/revert/'));
    await page.getByRole('alert').getByRole('button', { name: 'Rückgängig' }).click();
    expect((await undone).ok()).toBe(true);
    await expect.poll(saved).toEqual([20, 20, 12]);
    await expect.poll(drawn).toEqual(START);
    const history = page.getByTestId('graphical-history-tools');
    await expect(history.getByRole('button', { name: 'Rückgängig' })).toBeDisabled();
    await waitForGraphicWriteIdle(page, 'redo');
    await history.getByRole('button', { name: 'Wiederholen' }).click();
    await expect.poll(saved).toEqual([15, 15, 12]);
    await undoLast(page);
    await expect.poll(drawn).toEqual(START);

    await expect(length).toBeEditable();
    const narrower = waitForDimensionCommit(page);
    const width = panelOf(page).getByRole('textbox', { name: 'Breite (m)' });
    await width.fill('6');
    await width.press('Enter');
    expect((await narrower).ok()).toBe(true);
    await waitForGraphicWriteIdle(page, 'undo');
    await expect.poll(saved).toEqual([20, 20, 12]);
    expect(await apiRequest(page, 'GET', `/beds/${b.id}/`)).toMatchObject({ length_m: 12, width_m: 2 });
    await page.getByRole('button', { name: /^\d+ Layout(problem|warnung)/ }).click();
    await expect(page.getByRole('dialog', { name: 'Layoutprüfung' })
      .getByText('Beet B ragt über die nutzbare Fläche von Griffparzelle hinaus.')).toBeVisible();
  });

  test('asks before planting plans get shorter and restores everything on cancel', async ({ page, request }) => {
    const { location, field, season, a, drawn, saved } = await setupBeds(page, request, 'graphic-beds-follow-plans');
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Griffsalat', growth_duration_days: 50, harvest_duration_days: 14,
    });
    const start = new Date(Date.now() + 10 * 86400_000).toISOString().slice(0, 10);
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      crop: crop.id, bed: a.id, season: season!.id, planting_date: start, area_usage_sqm: 40,
    });
    await openGraphicEditor(page, location.id);
    await selectParcel(page, field.id);
    const dialog = page.getByRole('dialog', { name: new RegExp(PARCEL) });
    await dragHandle(page, 'middle-left', 2, 0);
    await expect(dialog).toContainText('36');
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(drawn).toEqual(START);
    expect(await saved()).toEqual([20, 20, 12]);

    await dragHandle(page, 'middle-left', 2, 0);
    await dialog.getByRole('button', { name: 'Alles zusammen kürzen' }).click();
    await expect.poll(saved).toEqual([18, 18, 12]);
    const areaOf = async () => Number((await apiRequest<{ area_usage_sqm: string }>(
      page, 'GET', `/planting-plans/${plan.id}/`)).area_usage_sqm);
    expect(await areaOf()).toBe(36);
    await expect.poll(drawn).toEqual({ parcel: 18, a: 18, b: 12, start: 5 });
    await undoLast(page);
    await expect.poll(saved).toEqual([20, 20, 12]);
    await expect.poll(drawn).toEqual(START);
    expect(await areaOf()).toBe(40);
  });

  test('works in a rotated view', async ({ page, request }) => {
    const { location, field, a, drawn, saved } = await setupBeds(page, request, 'graphic-beds-follow-rotated');
    await openGraphicEditor(page, location.id);
    await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
    await selectParcel(page, field.id, false, { xRatio: 0.1 });
    await holdHandle(page, 'bottom-center', [0, -5]);
    await expect.poll(() => drawn(true)).toEqual({ parcel: 15, a: 15, b: 12 });
    const committed = waitForDimensionCommit(page);
    await page.mouse.up();
    expect((await committed).ok(), await (await committed).text()).toBe(true);
    await expect.poll(saved).toEqual([15, 15, 12]);

    // The message stays usable after leaving Graphic.
    await openPlanningDestination(page, 'fields-beds');
    await expect(page.getByTestId('graphical-canvas-tools')).toHaveCount(0);
    await page.getByRole('alert').getByRole('button', { name: 'Rückgängig' }).click();
    await expect.poll(saved).toEqual([20, 20, 12]);
    await expect(page.locator(`[role="row"][data-id="${a.id}"] [data-field="length_m"]`)).toContainText('20');
  });

  test.describe('on touchscreens', () => {
    test.use({ hasTouch: true });
    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }]) {
      test(`works with a finger at ${viewport.width} × ${viewport.height}`, async ({ page, request }) => {
        const { location, field, drawn, saved } = await setupBeds(page, request, `graphic-beds-follow-${viewport.width}`);
        await page.setViewportSize(viewport);
        await openGraphicEditor(page, location.id);
        await selectParcel(page, field.id, true);
        await expect.poll(() => handle(page, 'middle-left')).not.toBeNull();
        const point = (await handle(page, 'middle-left'))!;
        const client = await page.context().newCDPSession(page);
        const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', meters?: number) =>
          client.send('Input.dispatchTouchEvent', {
            type, touchPoints: meters === undefined ? [] : [{ x: point.x + meters * point.meter, y: point.y }],
          });
        const drag = async () => {
          await touch('touchStart', 0);
          for (const meters of [1, 2, 3, 4, 5]) await touch('touchMove', meters);
          await expect.poll(async () => (await drawn()).b).toBe(12);
          await expect.poll(async () => Math.abs((await drawn()).a - 15)).toBeLessThanOrEqual(0.2);
        };
        await drag();
        await touch('touchCancel');
        await expect.poll(drawn).toEqual(START);
        expect(await saved()).toEqual([20, 20, 12]);

        const committed = waitForDimensionCommit(page);
        await drag();
        await touch('touchEnd');
        expect((await committed).ok(), await (await committed).text()).toBe(true);
        const [parcel, a, b] = await saved();
        expect(parcel).toBeLessThan(16);
        expect([a, b]).toEqual([parcel, 12]);
        await waitForGraphicWriteIdle(page, 'undo');
        expect((await drawn()).start).toBeCloseTo(parcel - 12, 5);
      });
    }
  });
});
