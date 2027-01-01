import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type Konva from 'konva';
import { translatePage } from '../src/test-utils/translatePage';
import { screenRect } from './graphic-planting-helpers';
import { VIEWPORTS, apiRequest, loginWithDeterministicProject, setViewportPreset } from './utils';

type IdResponse = { id: number };
type Rect = { x: number; y: number; width: number; height: number };

/**
 * "Mehrere Beete anlegen" and "Parzelle duplizieren" at the standard
 * breakpoints (from the context menu on desktop, the sheet menu on mobile). Functional assertions plus a layout check (no horizontal
 * overflow, actions inside the viewport); the screenshots are attached for
 * manual review only, not compared against baselines.
 */
async function seedField(page: Page, prefix: string): Promise<{ fieldId: number; fieldName: string; locationId: number }> {
  const location = await apiRequest<IdResponse>(page, 'POST', '/locations/', { name: `${prefix} Standort` });
  const fieldName = `${prefix} Parzelle`;
  const field = await apiRequest<IdResponse>(page, 'POST', '/fields/', {
    name: fieldName,
    location: location.id,
    length_m: 20,
    width_m: 10,
  });
  const beds = [];
  for (const name of ['E 1 1', 'E 1 2']) {
    beds.push(await apiRequest<IdResponse>(page, 'POST', '/beds/', { name, field: field.id, length_m: 20, width_m: 1.2 }));
  }
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    bed_layouts: beds.map((bed, index) => ({ bed: bed.id, x: index * 24, y: 0 })),
    field_layouts: [],
  });
  return { fieldId: field.id, fieldName, locationId: location.id };
}

// The dialog role sits on the MUI Paper itself.
async function expectDialogFits(page: Page, dialog: Locator): Promise<void> {
  const overflow = await dialog.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const viewport = page.viewportSize()!;
  for (const button of await dialog.locator('.MuiDialogActions-root button').all()) {
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  }
}

async function attachScreenshot(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(`${name}.png`);
  // Let the dialog's fade-in finish so the capture shows the final state.
  await page.waitForTimeout(400);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: 'image/png' });
}

async function openFieldMenu(page: Page, fieldId: number): Promise<void> {
  const fieldRow = page.locator(`[role="row"][data-id="field-${fieldId}"]`);
  await expect(fieldRow).toBeVisible();
  await fieldRow.click({ button: 'right' });
}

function relativeBed(bed: Rect, parcel: Rect): Rect {
  return {
    x: (bed.x - parcel.x) / parcel.width, y: (bed.y - parcel.y) / parcel.height,
    width: bed.width / parcel.width, height: bed.height / parcel.height,
  };
}

async function readPreview(figure: Locator, names: string[]) {
  return figure.evaluate((svg, names) => {
    const parcel = svg.querySelector('[data-testid="bulk-bed-parcel"]')!.getBoundingClientRect();
    const beds = names.map(name => Array.from(svg.querySelectorAll('rect'))
      .find(rect => rect.querySelector('title')?.textContent === name)!.getBoundingClientRect().toJSON() as Rect);
    return { parcel: parcel.toJSON() as Rect, beds, frame: svg.getBoundingClientRect().toJSON() as Rect };
  }, names);
}

for (const mobile of [false, true]) {
  const device = mobile ? 'mobile' : 'desktop';
  test.describe(`bulk layout geometry on ${device}`, () => {
    test.use(mobile ? { hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } }
      : { viewport: { width: 1440, height: 900 } });

    test('keeps both preview orientations proportional and draws the saved layout after reload', async ({ page, request }) => {
      await loginWithDeterministicProject(page, request, `bulk-bed-geometry-${device}`, { loginAsAdmin: true });
      const locationName = 'Teststandort';
      const location = await apiRequest<IdResponse>(page, 'POST', '/locations/', { name: locationName });
      const testParcels = [];
      for (const [width, length] of [[8, 18], [18, 8], [12, 12]]) {
        const fieldName = `Parzelle ${width} × ${length}`;
        const field = await apiRequest<IdResponse>(page, 'POST', '/fields/', {
          name: fieldName, location: location.id, width_m: width, length_m: length,
        });
        const bed = await apiRequest<IdResponse>(page, 'POST', '/beds/', {
          name: 'Bestand', field: field.id, length_m: 3, width_m: 1.2,
        });
        testParcels.push({ fieldId: field.id, fieldName, width, length, existingId: bed.id });
      }
      await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
        bed_layouts: testParcels.map(({ existingId }) => ({ bed: existingId, x: 22, y: 10 })), field_layouts: [],
      });
      await page.goto('/app/fields-beds');

      const names = ['Bestand', 'Neuanlage 1', 'Neuanlage 2'];
      const expected = [];
      for (const { fieldId, fieldName, width, length, existingId } of testParcels) {
        if (mobile) {
          const row = page.locator(`[data-hierarchy-mobile-row-id="field-${fieldId}"]`);
          if (!(await row.isVisible())) await page.getByRole('button', { name: `Aufklappen: ${locationName}` }).click();
          await row.getByRole('button', { name: new RegExp(`^${fieldName}`) }).click();
          await page.getByRole('dialog').getByRole('button', { name: 'Weitere Aktionen' }).click();
        } else {
          await openFieldMenu(page, fieldId);
        }
        await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
        const dialog = page.getByRole('dialog', { name: `Mehrere Beete anlegen in ${fieldName}` });
        const lengthField = dialog.getByRole('textbox', { name: 'Länge (m)' });
        const widthField = dialog.getByRole('textbox', { name: 'Breite (m)', exact: true });
        const gap = dialog.getByRole('textbox', { name: 'Wegbreite (m)' });
        await lengthField.fill('3');
        await widthField.fill('1,2');
        await gap.fill('0,45');
        await dialog.getByRole('spinbutton', { name: 'Anzahl Beete' }).fill('2');
        await dialog.getByRole('textbox', { name: 'Name des ersten Beets' }).fill(names[1]);
        await expect(dialog.getByText('Abstand zwischen den Beeten', { exact: true })).toHaveCount(0);
        const preview = dialog.getByRole('img', { name: 'Parzellenlayout mit 2 vorgeschlagenen Beeten' });
        await expect(preview).toHaveAccessibleDescription(/Vorhandene Beete.*Neue Beete.*Außerhalb der Parzelle/);
        const alongLength = await readPreview(preview, names);
        // The main Graphic starts at 90°. The displayed parcel width is its physical length.
        expect(alongLength.parcel.width / alongLength.parcel.height).toBeCloseTo(length / width);
        expect(alongLength.parcel.width).toBeLessThanOrEqual(alongLength.frame.width);
        expect(alongLength.parcel.height).toBeLessThanOrEqual(alongLength.frame.height);
        expect(relativeBed(alongLength.beds[0], alongLength.parcel).x).toBeGreaterThan(0.5);
        expect(alongLength.beds[1].width / alongLength.beds[1].height).toBeCloseTo(2.5);

        await dialog.getByRole('radio', { name: 'Beete verlaufen entlang der Breite' }).check();
        await expect(lengthField).toHaveValue('3');
        await expect(widthField).toHaveValue('1,2');
        await expect(gap).toHaveValue('0,45');
        const alongWidth = await readPreview(preview, names);
        expect(alongWidth.parcel.width).toBeCloseTo(alongLength.parcel.width);
        expect(alongWidth.parcel.height).toBeCloseTo(alongLength.parcel.height);
        expect(relativeBed(alongWidth.beds[0], alongWidth.parcel)).toEqual(relativeBed(alongLength.beds[0], alongLength.parcel));
        expect(alongWidth.beds[1].width / alongWidth.beds[1].height).toBeCloseTo(0.4);

        if (!mobile) await dialog.getByRole('radio', { name: 'Beete verlaufen entlang der Länge' }).check();
        const selected = mobile ? alongWidth : alongLength;
        await dialog.getByRole('button', { name: '2 Beete anlegen' }).click();
        await expect(dialog).not.toBeVisible();
        const { results } = await apiRequest<{ results: (IdResponse & { name: string; field: number; length_m: number; width_m: number })[] }>(page, 'GET', '/beds/');
        const created = names.slice(1).map(name => results.find(bed => bed.field === fieldId && bed.name === name)!);
        for (const bed of created) expect(bed).toMatchObject({ length_m: 3, width_m: 1.2 });
        expected.push({ fieldId, ids: [existingId, ...created.map(bed => bed.id)],
          beds: selected.beds.map(rect => relativeBed(rect, selected.parcel)) });
      }

      await openPlanningDestination(page, 'graphic-planning');
      await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
      await page.getByRole('option', { name: locationName, exact: true }).click();
      await page.reload();
      const shapes = () => page.evaluate(fields => {
        const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
          .find(item => item.container()?.isConnected);
        if (!stage) return [];
        const rects = stage.find('Rect');
        const read = (testId: string): Rect | undefined => {
          const shape = rects.find(rect => rect.getAttr('data-testid') === testId) as Konva.Rect | undefined;
          return shape && { ...shape.getAbsolutePosition(stage), width: shape.width(), height: shape.height() };
        };
        return fields.map(({ fieldId, ids }) => ({ parcel: read(`field-usable-area-${fieldId}`),
          beds: ids.map(id => read(`bed-rect-${id}`)) }));
      }, expected);
      await expect.poll(async () => (await shapes()).filter(row => row.parcel && row.beds.every(Boolean)).length)
        .toBe(expected.length);
      (await shapes()).forEach(({ parcel, beds }, index) => {
        beds.forEach((bed, bedIndex) => {
          const relative = relativeBed(bed!, parcel!);
          for (const key of ['x', 'y', 'width', 'height'] as const) {
            expect(relative[key]).toBeCloseTo(expected[index].beds[bedIndex][key], 4);
          }
          expect(bed!.width / bed!.height).toBeCloseTo(mobile && bedIndex > 0 ? 0.4 : 2.5);
        });
      });
    });
  });
}

test('previews with the keyboard, retries a failed save and draws the saved orientation', async ({ page, request }) => {
  await setViewportPreset(page, VIEWPORTS.find(preset => preset.key === 'desktop')!);
  await loginWithDeterministicProject(page, request, 'bed-dialogs-positioned-keyboard', { loginAsAdmin: true });
  const { fieldId, fieldName, locationId } = await seedField(page, 'Keyboard Bulk');
  const path = `/locations/${locationId}/layouts/`;
  const before = await apiRequest(page, 'GET', path);
  await page.goto('/app/fields-beds');
  const open = async () => {
    await openFieldMenu(page, fieldId);
    await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
    return page.getByRole('dialog', { name: `Mehrere Beete anlegen in ${fieldName}` });
  };
  let dialog = await open();
  await dialog.getByRole('textbox', { name: 'Wegbreite (m)' }).fill('0');
  await expect(dialog.getByRole('img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  expect(await apiRequest(page, 'GET', path)).toEqual(before);

  dialog = await open();
  await expect(dialog.getByRole('textbox', { name: 'Wegbreite (m)' })).toHaveValue('0,3');
  const length = dialog.getByRole('textbox', { name: 'Länge (m)' });
  const submit = dialog.getByRole('button', { name: '3 Beete anlegen' });
  await dialog.getByRole('spinbutton', { name: 'Anzahl Beete' }).fill('3');
  await length.fill('invalid');
  await expect(submit).toBeEnabled();
  let invalidRequestSent = false;
  await page.route('**/beds/bulk-create/', route => {
    invalidRequestSent = true;
    return route.continue();
  });
  await submit.click();
  await expect(length).toHaveAttribute('aria-invalid', 'true');
  await expect(length).toBeFocused();
  expect(invalidRequestSent).toBe(false);
  await page.unroute('**/beds/bulk-create/');
  await length.fill('4');
  await dialog.getByRole('radio', { name: 'Beete verlaufen entlang der Länge' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(dialog.getByRole('radio', { name: 'Beete verlaufen entlang der Breite' })).toBeChecked();
  await expect(length).toHaveValue('4');
  await expect(dialog.getByRole('img', { name: 'Parzellenlayout mit 3 vorgeschlagenen Beeten' })).toBeVisible();
  await page.route('**/beds/bulk-create/', route => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert').filter({ hasText: /konnte nicht bestätigt werden/ })).toBeVisible();
  expect(await apiRequest(page, 'GET', path)).toEqual(before);

  await submit.click();
  await expect(dialog).not.toBeVisible();
  const after = await apiRequest<{ bed_layouts: { bed: number; runs_across_parcel: boolean }[] }>(page, 'GET', path);
  const newLayouts = after.bed_layouts.slice(2);
  expect(newLayouts).toHaveLength(3);
  expect(newLayouts.every(layout => layout.runs_across_parcel)).toBe(true);
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: 'Standort', exact: true }).click();
  await page.getByRole('option', { name: 'Keyboard Bulk Standort', exact: true }).click();
  await expect.poll(() => page.evaluate(ids => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    if (!stage) return 0;
    // The Graphic opens at a quarter turn, so crosswise beds run vertically on screen.
    return stage.find('Rect').filter(rect => ids.some(id => rect.getAttr('data-testid') === `bed-rect-${id}`)
      && rect.height() > rect.width()).length;
  }, newLayouts.map(layout => layout.bed))).toBe(3);
});

test('suggests only the beds that fit around an existing bed (#3317)', async ({ page, request }) => {
  await setViewportPreset(page, VIEWPORTS.find(preset => preset.key === 'desktop')!);
  await loginWithDeterministicProject(page, request, 'bed-dialogs-fitting-count', { loginAsAdmin: true });
  const location = await apiRequest<IdResponse>(page, 'POST', '/locations/', { name: 'Fitting Standort' });
  const field = await apiRequest<IdResponse>(page, 'POST', '/fields/', {
    name: 'Fitting Parzelle', location: location.id, length_m: 40, width_m: 12.5,
  });
  await apiRequest(page, 'POST', '/beds/', { name: 'Beet 1', field: field.id, length_m: 12, width_m: 0.75 });
  await page.goto('/app/fields-beds');
  await openFieldMenu(page, field.id);
  await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mehrere Beete anlegen in Fitting Parzelle' });
  const count = dialog.getByRole('spinbutton', { name: 'Anzahl Beete' });
  const width = dialog.getByRole('textbox', { name: 'Breite (m)', exact: true });
  const outside = dialog.getByRole('alert').filter({ hasText: /außerhalb/ });

  await expect(count).toHaveValue('9');
  await expect(dialog.getByRole('img', { name: 'Parzellenlayout mit 9 vorgeschlagenen Beeten' })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await width.fill('1,5');
  await expect(count).toHaveValue('5');
  await count.fill('9');
  await expect(outside).toBeVisible();
  await width.fill('0,75');
  await expect(count).toHaveValue('9');
  await expect(outside).toHaveCount(0);
  await dialog.getByRole('button', { name: '9 Beete anlegen' }).click();
  await expect(dialog).not.toBeVisible();
  const { results } = await apiRequest<{ results: { field: number }[] }>(page, 'GET', `/beds/?field=${field.id}`);
  expect(results.filter(bed => bed.field === field.id)).toHaveLength(10);
});

test('creating several beds survives a page translated by the browser (#2921)', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'bed-dialogs-translated', { loginAsAdmin: true });
  const { fieldId } = await seedField(page, 'Translated');
  await page.goto('/app/fields-beds');
  await openFieldMenu(page, fieldId);
  await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('spinbutton', { name: 'Anzahl Beete' })).toHaveValue('4');
  await page.evaluate(translatePage, { observe: true });

  await dialog.getByRole('button', { name: /anlegen$/ }).click();

  await expect(dialog).not.toBeVisible();
  await expect(page.locator('[role="row"][data-id]').filter({ hasText: 'E 1 3' })).toHaveCount(1);
});

test('adding a location survives a page translated by the browser (#2921)', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'add-location-translated', { loginAsAdmin: true });
  await seedField(page, 'Translated location');
  await page.route('**/api/locations/', async (route) => {
    // Long enough for the saving spinner to be rendered next to the label.
    if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 1500));
    await route.continue();
  });
  const errors: Error[] = [];
  page.on('pageerror', (error) => errors.push(error));
  const fallback = page.getByText('Dieser Bereich konnte nicht angezeigt werden');
  await page.goto('/app/fields-beds');
  await page.getByRole('banner').getByRole('button', { name: /^Standort hinzufügen/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Weiteren Standort hinzufügen' });
  await dialog.getByRole('textbox', { name: 'Name des Standorts' }).fill('Neuer Acker');
  await page.evaluate(translatePage, { observe: true });
  const submit = dialog.getByRole('button', { name: 'Standort anlegen' });
  const idleBox = await submit.boundingBox();

  await submit.click();

  await expect(submit.getByRole('progressbar')).toBeVisible();
  // The spinner sits in the button's side padding, so the button keeps its size (#2946).
  expect(await submit.boundingBox()).toEqual(idleBox);
  await expect(dialog).not.toBeVisible();
  await expect(fallback).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const viewport of VIEWPORTS.filter((preset) => preset.key !== 'mobile')) {
  test.describe(`bed dialogs at ${viewport.key}`, () => {
    test.beforeEach(async ({ page }) => {
      await setViewportPreset(page, viewport);
    });

    test('"Mehrere Beete anlegen" suggests the count and continues the names', async ({ page, request }) => {
      await loginWithDeterministicProject(page, request, `bed-dialogs-bulk-${viewport.key}`, { loginAsAdmin: true });
      const { fieldId, fieldName, locationId } = await seedField(page, `Bulk ${viewport.key}`);
      await page.goto('/app/fields-beds');

      await openFieldMenu(page, fieldId);
      await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
      const dialog = page.getByRole('dialog', { name: `Mehrere Beete anlegen in ${fieldName}` });
      await expect(dialog).toBeVisible();

      const length = dialog.getByRole('textbox', { name: 'Länge (m)' });
      await expect(length).toBeFocused();
      await expect(length).toHaveValue('20');
      await expect(dialog.getByRole('textbox', { name: 'Breite (m)', exact: true })).toHaveValue('1,2');
      await expect(dialog.getByRole('radio', { name: 'Beete verlaufen entlang der Länge' })).toBeChecked();
      const count = dialog.getByRole('spinbutton', { name: 'Anzahl Beete' });
      await expect(count).toHaveValue('4');
      const gap = dialog.getByRole('textbox', { name: 'Wegbreite (m)' });
      await expect(gap).toHaveValue('0,3');
      await expect(dialog.getByRole('img', { name: 'Parzellenlayout mit 4 vorgeschlagenen Beeten' })).toBeVisible();
      await expect(dialog.getByText('Beetfläche 144 m² · Freie Bodenfläche 56 m²')).toBeVisible();
      await expect(dialog.getByRole('textbox', { name: 'Name des ersten Beets' })).toHaveValue('E 1 3');

      const outside = dialog.getByText(/Beet außerhalb der Parzellengrenze \(1\)/);
      await gap.fill('0,75');
      await expect(dialog.getByText('Passende Beete in dieser Anordnung (3)')).toBeVisible();
      await expect(count).toHaveValue('3');
      await expect(outside).toHaveCount(0);
      await count.fill('4');
      await expect(outside).toBeVisible();
      await dialog.getByRole('button', { name: '3 übernehmen' }).click();
      await expect(count).toHaveValue('3');
      await expect(dialog.getByRole('button', { name: '3 übernehmen' })).toHaveCount(0);

      await expect(dialog.getByRole('list', { name: 'Namen der neuen Beete' })).toContainText('E 1 5');
      await expect(dialog.getByText('3 Beete, je 24 m², gesamt 72 m²')).toBeVisible();
      const path = `/locations/${locationId}/layouts/`;
      const before = await apiRequest<{ bed_layouts: unknown[] }>(page, 'GET', path);
      expect(before.bed_layouts).toHaveLength(2);
      await expectDialogFits(page, dialog);
      await attachScreenshot(page, `bulk-dialog-${viewport.key}`);

      await dialog.getByRole('button', { name: '3 Beete anlegen' }).click();
      await expect(dialog).not.toBeVisible();
      for (const name of ['E 1 3', 'E 1 5']) {
        await expect(page.locator('[role="row"][data-id]').filter({ hasText: name })).toHaveCount(1);
      }
      const after = await apiRequest<{ bed_layouts: { x: number; y: number }[] }>(page, 'GET', path);
      expect(after.bed_layouts).toHaveLength(5);
      expect(after.bed_layouts.slice(0, 2)).toEqual(before.bed_layouts);
      expect(after.bed_layouts[2].x).toBeCloseTo(3.45 * 16);
      expect(after.bed_layouts[2].y).toBe(0);
    });

    test('"Parzelle duplizieren" copies the field with renamed beds', async ({ page, request }) => {
      await loginWithDeterministicProject(page, request, `bed-dialogs-duplicate-${viewport.key}`, { loginAsAdmin: true });
      const { fieldId, fieldName } = await seedField(page, `Dup ${viewport.key}`);
      await page.goto('/app/fields-beds');

      await openFieldMenu(page, fieldId);
      await page.getByRole('menuitem', { name: 'Parzelle duplizieren' }).click();
      const dialog = page.getByRole('dialog', { name: 'Parzelle duplizieren' });
      await expect(dialog).toBeVisible();

      const newName = `${fieldName} 2`;
      await expect(dialog.getByRole('textbox', { name: 'Name der neuen Parzelle' })).toHaveValue(newName);
      await expect(dialog.getByRole('checkbox', { name: 'Beete mitkopieren (2)' })).toBeChecked();
      await dialog.getByRole('textbox', { name: 'In Beetnamen ersetzen' }).fill('X');
      await expect(dialog.getByText('Kommt in keinem Beetnamen vor.')).toBeVisible();
      await dialog.getByRole('textbox', { name: 'In Beetnamen ersetzen' }).fill('E 1');
      await dialog.getByRole('textbox', { name: 'durch' }).fill('E 2');
      await expect(dialog.getByText(`Neue Parzelle ${newName}, 20 × 10 m, 2 Beete: E 2 1, E 2 2`)).toBeVisible();

      // A taken name blocks saving on submit and focuses the name field.
      const nameInput = dialog.getByRole('textbox', { name: 'Name der neuen Parzelle' });
      const duplicateButton = dialog.getByRole('button', { name: 'Duplizieren' });
      await nameInput.fill(fieldName);
      await expect(duplicateButton).toBeEnabled();
      await duplicateButton.click();
      await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
      await expect(nameInput).toBeFocused();
      await nameInput.fill(newName);
      await expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
      await expectDialogFits(page, dialog);
      await attachScreenshot(page, `duplicate-dialog-${viewport.key}`);

      await dialog.getByRole('button', { name: 'Duplizieren' }).click();
      await expect(dialog).not.toBeVisible();
      await expect(page.getByText(`Parzelle „${newName}“ mit 2 Beeten angelegt`)).toBeVisible();
      const rows = page.locator('[role="row"][data-id]');
      await expect(rows.filter({ hasText: 'E 2 1' })).toHaveCount(1);
      await expect(rows.filter({ hasText: 'E 2 2' })).toHaveCount(1);
      // The copy is the next field after its source.
      const rowIds = await rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-id')));
      const fieldRowIds = rowIds.filter((id) => id?.startsWith('field-'));
      const copyRowId = fieldRowIds[fieldRowIds.indexOf(`field-${fieldId}`) + 1];
      await expect(page.locator(`[role="row"][data-id="${copyRowId}"]`)).toContainText(newName);
    });
  });
}

test.describe('bed dialogs at mobile', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } });

  test('"Mehrere Beete anlegen" opens full screen from the sheet menu', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'bed-dialogs-bulk-mobile', { loginAsAdmin: true });
    const { fieldId, fieldName } = await seedField(page, 'Bulk mobile');
    await page.goto('/app/fields-beds');

    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${fieldId}"]`);
    if (!(await fieldRow.isVisible())) {
      await page.getByRole('button', { name: /^Aufklappen:/ }).first().click();
    }
    await fieldRow.getByRole('button', { name: new RegExp(`^${fieldName}`) }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Weitere Aktionen' }).click();
    await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();

    const dialog = page.getByRole('dialog', { name: `Mehrere Beete anlegen in ${fieldName}` });
    await expect(dialog).toBeVisible();
    expect(await dialog.boundingBox()).toMatchObject({ x: 0, y: 0, width: 375, height: 800 });
    await expect(dialog.getByRole('spinbutton', { name: 'Anzahl Beete' })).toHaveValue('4');
    await expect(dialog.getByRole('textbox', { name: 'Name des ersten Beets' })).toHaveValue('E 1 3');
    await expect(dialog.getByRole('img', { name: 'Parzellenlayout mit 4 vorgeschlagenen Beeten' })).toBeVisible();
    await expectDialogFits(page, dialog);
    await attachScreenshot(page, 'bulk-dialog-mobile');

    await dialog.getByRole('button', { name: '4 Beete anlegen' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText('4 Beete angelegt.')).toBeVisible();
    const created = page.locator('[data-hierarchy-mobile-row-id]').filter({ hasText: 'E 1 6' });
    await expect(created).toHaveCount(1);
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(created).toHaveCount(0);
  });

  test('"Parzelle duplizieren" opens full screen from the sheet menu', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'bed-dialogs-duplicate-mobile', { loginAsAdmin: true });
    const { fieldId, fieldName } = await seedField(page, 'Dup mobile');
    await page.goto('/app/fields-beds');

    const fieldRow = page.locator(`[data-hierarchy-mobile-row-id="field-${fieldId}"]`);
    if (!(await fieldRow.isVisible())) {
      await page.getByRole('button', { name: /^Aufklappen:/ }).first().click();
    }
    await fieldRow.getByRole('button', { name: new RegExp(`^${fieldName}`) }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Weitere Aktionen' }).click();
    await page.getByRole('menuitem', { name: 'Parzelle duplizieren' }).click();

    const dialog = page.getByRole('dialog', { name: 'Parzelle duplizieren' });
    await expect(dialog).toBeVisible();
    const paperBox = await dialog.boundingBox();
    expect(paperBox).toMatchObject({ x: 0, y: 0, width: 375, height: 800 });
    await expectDialogFits(page, dialog);
    await attachScreenshot(page, 'duplicate-dialog-mobile');

    await dialog.getByRole('button', { name: 'Duplizieren' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(page.getByText(`Parzelle „${fieldName} 2“ mit 2 Beeten angelegt`)).toBeVisible();
  });
});

/** A parcel with six beds: two with a saved position in Graphic, the third with a plan. */
async function seedBedsToRemove(page: Page) {
  const year = new Date().getFullYear() + 1;
  const season = await apiRequest<IdResponse>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<IdResponse>(page, 'POST', '/locations/', { name: 'Auswahlstandort' });
  const field = await apiRequest<IdResponse>(page, 'POST', '/fields/', {
    name: 'Auswahlparzelle', location: location.id, length_m: 20, width_m: 12,
  });
  const beds: Array<{ id: number; name: string }> = [];
  for (const name of ['M 1', 'M 2', 'M 3', 'M 4', 'M 5', 'M 6']) {
    const bed = await apiRequest<IdResponse>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 20, width_m: 1.2,
    });
    beds.push({ id: bed.id, name });
  }
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    bed_layouts: beds.slice(0, 2).map((bed, index) => ({ bed: bed.id, x: index * 48, y: 0 })),
    field_layouts: [],
  });
  const crop = await apiRequest<IdResponse>(page, 'POST', '/crops/', {
    name: 'Möhren', growth_duration_days: 70, harvest_duration_days: 20,
  });
  await apiRequest(page, 'POST', '/planting-plans/', {
    crop: crop.id, bed: beds[2].id, season: season.id, planting_date: `${year}-05-01`, area_usage_sqm: '10',
  });
  await page.goto('/app/fields-beds');
  await page.evaluate((id) => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, season.id);
  await page.reload();
  const layouts = () => apiRequest<{ bed_layouts: Array<{ bed: number; x: number; y: number }> }>(
    page, 'GET', `/locations/${location.id}/layouts/`,
  ).then((response) => response.bed_layouts.map(({ bed, x, y }) => ({ bed, x, y })).sort((a, b) => a.bed - b.bed));
  /** Where Graphic draws each bed. */
  const drawn = async () => {
    await page.goto('/app/fields-beds');
    const loaded = page.waitForResponse((response) => response.url().endsWith(`/locations/${location.id}/layouts/`));
    await openPlanningDestination(page, 'graphic-planning');
    await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
    await page.getByRole('option', { name: 'Auswahlstandort', exact: true }).click();
    await loaded;
    await page.waitForLoadState('networkidle');
    const rects = [];
    for (const bed of beds) {
      const { x, y } = await screenRect(page, `bed-rect-${bed.id}`);
      rects.push({ x: Math.round(x), y: Math.round(y) });
    }
    return rects;
  };
  return { fieldId: field.id, beds, layouts, drawn };
}

test.describe('removing several beds at once (#3330)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('selects with Ctrl and Shift, asks once and restores everything with one undo', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'remove-several-beds', { loginAsAdmin: true });
    const { fieldId, beds, layouts, drawn } = await seedBedsToRemove(page);
    const drawnBefore = await drawn();
    await page.goto('/app/fields-beds');
    const row = (id: number | string) => page.locator(`[role="row"][data-id="${id}"]`);
    const cell = (index: number, field = 'name') => row(beds[index].id).locator(`[data-field="${field}"]`);
    const bar = page.getByTestId('hierarchy-selection-bar');
    await expect(row(beds[5].id)).toBeVisible();
    const positionsBefore = await layouts();
    const confirms: string[] = [];
    page.on('request', (item) => {
      if (item.url().endsWith('/growing-area-removal/confirm/')) confirms.push(item.url());
    });

    // A plain click only selects a cell.
    await cell(0).click();
    await expect(cell(0)).toBeFocused();
    await expect(bar).toHaveCount(0);
    const top = (await row(beds[5].id).boundingBox())!.y;

    // The cell picked before counts as the first row, as in Graphic.
    await cell(1, 'width_m').click({ modifiers: ['Control'] });
    await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');
    await cell(3).click({ modifiers: ['Shift'] });
    await expect(bar.getByRole('status')).toHaveText('3 Anbauflächen ausgewählt');
    expect((await row(beds[5].id).boundingBox())!.y).toBe(top);
    await expect(page.locator('[role="grid"] input')).toHaveCount(0);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');

    // Parcels and beds are not removed in one step.
    await row(`field-${fieldId}`).locator('[data-field="width_m"]').click({ modifiers: ['Control'] });
    await expect(page.getByText('Gemeinsam auswählbar sind nur Beete oder nur Parzellen eines Standorts.')).toBeVisible();
    await expect(bar.getByRole('status')).toHaveText('3 Anbauflächen ausgewählt');

    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);

    // Delete on the focused cell still edits that cell.
    await cell(0).click();
    await cell(1).click({ modifiers: ['Control'] });
    await page.keyboard.press('Delete');
    await expect(row(beds[0].id).getByRole('textbox').first()).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="grid"] input')).toHaveCount(0);
    await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');

    // Without plans: no dialog, one request, one undo.
    await cell(1).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Flächen entfernen' }).click();
    await expect(row(beds[1].id)).toHaveCount(0);
    await expect(row(beds[0].id)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(confirms).toHaveLength(1);
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(row(beds[0].id)).toBeVisible();
    await expect(row(beds[1].id)).toBeVisible();
    await expect.poll(layouts).toEqual(expect.arrayContaining(positionsBefore));

    // Five beds, one of them planned: one confirmation that names them all.
    await cell(0).click();
    for (const index of [1, 2, 3, 4]) await cell(index).click({ modifiers: ['Control'] });
    await expect(bar.getByRole('status')).toHaveText('5 Anbauflächen ausgewählt');
    await attachScreenshot(page, 'several-beds-selected');
    await bar.getByRole('button', { name: 'Flächen entfernen' }).click();
    const dialog = page.getByRole('dialog', { name: '5 Anbauflächen entfernen?' });
    await expect(dialog).toBeVisible();
    for (const bed of beds.slice(0, 5)) await expect(dialog.getByText(bed.name, { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText('Möhren', { exact: false }).first()).toBeVisible();
    await expectDialogFits(page, dialog);
    await attachScreenshot(page, 'several-beds-confirmation');
    await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click();
    for (const bed of beds.slice(0, 5)) await expect(row(bed.id)).toHaveCount(0);
    await expect(row(beds[5].id)).toBeVisible();
    await expect(bar).toHaveCount(0);
    expect(confirms).toHaveLength(2);
    await page.getByRole('button', { name: 'Rückgängig' }).click();
    for (const bed of beds) await expect(row(bed.id)).toBeVisible();
    // The removal also saved the shown spot of beds that had none (#2128), so nothing moves.
    await expect.poll(layouts).toEqual(expect.arrayContaining(positionsBefore));
    expect(await drawn()).toEqual(drawnBefore);
  });
});

test.describe('selecting several beds where a click starts editing (#3330)', () => {
  test.use({ viewport: { width: 768, height: 900 } });

  test('Ctrl+click on another row ends the edit and selects both', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'select-several-tablet', { loginAsAdmin: true });
    const { beds } = await seedBedsToRemove(page);
    const cell = (index: number) => page.locator(`[role="row"][data-id="${beds[index].id}"] [data-field="name"]`);

    await cell(0).click();
    await expect(cell(0).getByRole('textbox')).toBeVisible();
    await cell(3).click({ modifiers: ['Control'] });

    await expect(page.getByTestId('hierarchy-selection-bar').getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');
    await expect(page.locator('[role="grid"] input')).toHaveCount(0);
    await expect(cell(0)).toHaveText('M 1');
    await attachScreenshot(page, 'several-beds-tablet');
  });
});

for (const width of [768, 1024]) test.describe(`selecting several beds by touch at ${width}px (#3330)`, () => {
  test.use({ viewport: { width, height: 900 }, hasTouch: true });

  test('"Mehrere auswählen" in the row menu lets taps add and drop rows', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, `select-several-touch-${width}`, { loginAsAdmin: true });
    const { beds } = await seedBedsToRemove(page);
    const cell = (index: number) => page.locator(`[role="row"][data-id="${beds[index].id}"] [data-field="name"]`);
    const status = page.getByTestId('hierarchy-selection-bar').getByRole('status');

    await cell(0).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mehrere auswählen' }).click();
    await expect(status).toHaveText('1 Anbaufläche ausgewählt');
    await cell(1).tap();
    await cell(2).tap();
    await expect(status).toHaveText('3 Anbauflächen ausgewählt');
    await cell(1).tap();
    await expect(status).toHaveText('2 Anbauflächen ausgewählt');
    await attachScreenshot(page, 'several-beds-touch');
    await expect(page.locator('[role="grid"] input')).toHaveCount(0);
    await page.getByRole('button', { name: 'Auswahl aufheben' }).tap();
    await expect(status).toHaveCount(0);
  });
});
