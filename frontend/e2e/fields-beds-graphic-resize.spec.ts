import { expect, test, type Page } from '@playwright/test';
import { activateCanvasTool, apiRequest, loginWithDeterministicProject } from './utils';

// In Edit graphic a selected parcel, bed or site gets resize handles. Dragging
// an edge changes that dimension in 10 cm steps; the form follows, contained
// beds keep their size, and Save stores the measurements with the new
// position in one request (#1636).

test.use({ serviceWorkers: 'block' });

const LOCATION = 'Griffhof';

async function openGraphicEditor(page: Page, locationId: number) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: LOCATION, exact: true }).click();
  await layouts;
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Flächen bearbeiten' }).click();
}

type Box = { x: number; y: number; width: number; height: number };

/** A Konva shape's box on the page, or null while it is not drawn. */
const shapeBox = (page: Page, testId: string) => page.evaluate(id => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
    getAttr(name: string): unknown; getClientRect(): Box;
  }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  const shape = stage?.find('Rect').find(item => item.getAttr('data-testid') === id);
  if (!stage || !shape) return null;
  const frame = stage.container().getBoundingClientRect();
  const rect = shape.getClientRect();
  return { x: frame.left + rect.x, y: frame.top + rect.y, width: rect.width, height: rect.height };
}, testId);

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

async function dragHandle(page: Page, name: string, metersX: number, metersY: number) {
  await expect.poll(() => handle(page, name)).not.toBeNull();
  const point = (await handle(page, name))!;
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + metersX * point.meter, point.y + metersY * point.meter, { steps: 6 });
  await page.mouse.up();
}

/** A dragged handle lands within one 10 cm step of the intended edge. */
async function expectMeters(input: ReturnType<Page['getByRole']>, expected: number) {
  await expect.poll(async () => Math.abs(Number((await input.inputValue()).replace(',', '.')) - expected))
    .toBeLessThanOrEqual(0.1 + 1e-9);
}

async function setup(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], project: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, project, { loginAsAdmin: true });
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

test('resizes a parcel with edge handles, keeps its beds and saves with the new position', async ({ page, request }) => {
  const { location, field, bed } = await setup(page, request, 'graphic-resize');
  await openGraphicEditor(page, location.id);

  const parcel = (await shapeBox(page, `field-rect-${field.id}`))!;
  const bedBefore = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  // A plain click on the parcel, away from its bed, selects it for resizing.
  await page.mouse.click(parcel.x + parcel.width * 0.85, parcel.y + parcel.height * 0.85);
  const panel = page.getByRole('region', { name: 'Abmessungen von „Griffparzelle“' });
  await expect(panel).toContainText('Ziehe die Griffe an Ecken und Kanten');
  await expect(panel.getByRole('button', { name: 'Speichern' })).toBeDisabled();

  // The default view runs the length across the screen.
  const length = panel.getByRole('textbox', { name: 'Länge (m)' });
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  await dragHandle(page, 'middle-right', 2, 0);
  await expectMeters(length, 22);
  await expect(width).toHaveValue('10');
  await dragHandle(page, 'top-center', 0, -1);
  await expectMeters(width, 11);
  const savedWidth = Number((await width.inputValue()).replace(',', '.'));
  await page.getByRole('button', { name: 'Liste', exact: true }).click();
  await page.getByRole('dialog', { name: 'Änderungen verwerfen?' })
    .getByRole('button', { name: 'Weiter bearbeiten' }).click();
  await expectMeters(width, savedWidth);
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 20, width_m: 10 });
  // Only the parcel grows; its bed keeps its size.
  const bedAfter = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  expect(Math.abs(bedAfter.width - bedBefore.width)).toBeLessThan(1);
  expect(Math.abs(bedAfter.height - bedBefore.height)).toBeLessThan(1);
  // The numeric inputs and the handles edit the same draft.
  await length.fill('22,5');
  await expect.poll(async () => (await shapeBox(page, `field-rect-${field.id}`))!.width / parcel.width)
    .toBeCloseTo(22.5 / 20, 1);

  const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/fields/${field.id}/`
    && response.request().method() === 'PATCH');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const body = (await saved).request().postDataJSON() as { layout?: { x: number; y: number } };
  expect(body.layout).toBeDefined();
  await expect(panel).toBeHidden();
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 22.5, width_m: savedWidth });
  const layouts = await apiRequest<{ field_layouts: Array<{ field: number; x: number; y: number }> }>(
    page, 'GET', `/locations/${location.id}/layouts/`);
  expect(layouts.field_layouts.find(item => item.field === field.id)).toMatchObject(body.layout!);

  // After a reload the parcel keeps its measured proportions.
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect.poll(async () => {
    const box = await shapeBox(page, `field-rect-${field.id}`);
    return box ? box.width / box.height : 0;
  }).toBeCloseTo(22.5 / savedWidth, 1);
});

test('resizes a bed and a site, and Cancel restores the original size', async ({ page, request }) => {
  const { location, field, bed } = await setup(page, request, 'graphic-resize-bed');
  await openGraphicEditor(page, location.id);

  const bedBox = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  await page.mouse.click(bedBox.x + bedBox.width / 2, bedBox.y + bedBox.height / 2);
  const bedPanel = page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' });
  await expect(bedPanel).toBeVisible();
  await dragHandle(page, 'bottom-right', 1, 0.5);
  await expectMeters(bedPanel.getByRole('textbox', { name: 'Länge (m)' }), 6);
  await expectMeters(bedPanel.getByRole('textbox', { name: 'Breite (m)' }), 1.7);
  let writes = 0;
  page.on('request', item => { if (['PUT', 'PATCH'].includes(item.method())) writes += 1; });
  await bedPanel.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(bedPanel).toHaveCount(0);
  await expect.poll(async () => Math.abs((await shapeBox(page, `bed-rect-${bed.id}`))!.width - bedBox.width))
    .toBeLessThan(1);
  expect(writes).toBe(0);

  // The site is selected on its boundary line.
  const boundary = (await shapeBox(page, `location-boundary-${location.id}`))!;
  await page.mouse.click(boundary.x + boundary.width / 2, boundary.y + 1);
  const sitePanel = page.getByRole('region', { name: `Abmessungen von „${LOCATION}“` });
  await expect(sitePanel).toBeVisible();
  await dragHandle(page, 'middle-right', 5, 0);
  const siteLength = sitePanel.getByRole('textbox', { name: 'Länge (m)' });
  await expectMeters(siteLength, 65);
  const savedLength = Number((await siteLength.inputValue()).replace(',', '.'));
  await sitePanel.getByRole('button', { name: 'Speichern' }).click();
  await expect(sitePanel).toBeHidden();
  expect(await apiRequest(page, 'GET', `/locations/${location.id}/`)).toMatchObject({ length_m: savedLength, width_m: 40 });
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 20, width_m: 10 });
});

test('in a rotated view an edge handle changes the dimension that runs along it', async ({ page, request }) => {
  const { location, field } = await setup(page, request, 'graphic-resize-rotated');
  await openGraphicEditor(page, location.id);
  await page.getByTestId('graphical-canvas-tools').getByRole('button', { name: 'Weitere Grafikwerkzeuge' }).click();
  await page.getByRole('menu', { name: 'Weitere Grafikwerkzeuge' })
    .getByRole('menuitem', { name: 'Ansicht um 90° nach rechts drehen' }).click();

  // Keyboard route: the Edit graphic menu offers the same measurements.
  await page.locator(`[data-graphical-object-target="field:${field.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Griffparzelle' }).getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
  const panel = page.getByRole('region', { name: 'Abmessungen von „Griffparzelle“' });
  // After a quarter turn the length runs down the screen.
  await dragHandle(page, 'bottom-center', 0, 2);
  const length = panel.getByRole('textbox', { name: 'Länge (m)' });
  await expectMeters(length, 22);
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('10');
  const savedLength = Number((await length.inputValue()).replace(',', '.'));
  await panel.getByRole('button', { name: 'Speichern' }).click();
  await expect(panel).toBeHidden();
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: savedLength, width_m: 10 });
});

// Selecting an area shows its measurements in a toolbar above the canvas: the
// area stays where it was and uncovered, the focus stays on the canvas and
// nothing is written until Save (#1776).
test('selecting an area opens the dimension toolbar above the canvas without moving or covering it', async ({ page, request }) => {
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
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  // Outside the drawing area. The parcel sits at the top of the site, so it moves down only
  // as far as needed to stay uncovered: at most by the toolbar's height.
  const bar = (await toolbar.boundingBox())!;
  const canvas = (await page.locator('.konvajs-content').first().boundingBox())!;
  expect(bar.y + bar.height).toBeLessThanOrEqual(canvas.y + 1);
  const selected = (await shapeBox(page, `field-rect-${field.id}`))!;
  expect(selected.y).toBeGreaterThanOrEqual(canvas.y);
  expect(selected.y - parcel.y).toBeLessThanOrEqual(bar.height + 1);
  await expect.poll(() => handle(page, 'middle-right')).not.toBeNull();

  // Unsaved measurements keep the selection: another area cannot be selected meanwhile.
  await dragHandle(page, 'middle-right', 1, 0);
  await expectMeters(length, 21);
  const bedBox = (await shapeBox(page, `bed-rect-${bed.id}`))!;
  await page.mouse.click(bedBox.x + bedBox.width / 2, bedBox.y + bedBox.height / 2);
  await expect(toolbar).toBeVisible();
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
  await page.getByRole('button', { name: 'Flächen bearbeiten' }).click();
  await expect(page.getByRole('region', { name: 'Abmessungen von „Griffbeet“' })).toHaveCount(0);
  expect(writes).toBe(0);
});

test('keeps every measurement visible on narrow screens and in fullscreen', async ({ page, request }, testInfo) => {
  const { field } = await setup(page, request, 'graphic-resize-toolbar-phone');
  const profiles = [
    { language: 'de', width: 320, height: 800, graphic: 'Grafik', site: 'Standort', edit: 'Abmessungen bearbeiten',
      length: 'Länge (m)', widthLabel: 'Breite (m)', area: 'Fläche: 200 m²', cancel: 'Abbrechen' },
    { language: 'fr', width: 375, height: 800, graphic: 'Graphique', site: 'Site', edit: 'Modifier les dimensions',
      length: 'Longueur (m)', widthLabel: 'Largeur (m)', area: 'Surface : 200 m²', cancel: 'Annuler' },
    { language: 'es', width: 375, height: 800, graphic: 'Gráfico', site: 'Ubicación', edit: 'Editar medidas',
      length: 'Longitud (m)', widthLabel: 'Anchura (m)', area: 'Superficie: 200 m²', cancel: 'Cancelar' },
    { language: 'de', width: 667, height: 320, graphic: 'Grafik', site: 'Standort', edit: 'Abmessungen bearbeiten',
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
            await page.getByRole('button', { name: 'Liste', exact: true }).click();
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
