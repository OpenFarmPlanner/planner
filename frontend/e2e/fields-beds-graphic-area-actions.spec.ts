import { openPlanningDestination } from './planning-navigation';
import type Konva from 'konva';
import { expect, test, type Page, type Route } from '@playwright/test';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, continueIndividualPlacement, emptyCanvasPoint, graphicZoom, individualPlantsPanel,
  loginWithDeterministicProject, toggleGraphicEdit, waitForGraphicWriteIdle,
} from './utils';

// Graphic uses the shared area actions, with physical changes in Edit areas.

const LOCATION = 'Aktionshof';
const PARCEL = 'Aktionsparzelle';

async function openGraphic(page: Page, locationId: number) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: LOCATION, exact: true }).click();
  await layouts;
  await page.waitForLoadState('networkidle');
}

const menuLabels = (page: Page, name: string) => page.getByRole('menu', { name })
  .getByRole('menuitem').allTextContents();

test('parcel and bed menus share the List actions and create beds without leaving Graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-actions', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Aktionsbeet', field: field.id, length_m: 5, width_m: 1.2,
  });
  await openGraphic(page, location.id);

  const parcelTarget = page.locator(`[data-graphical-object-target="field:${field.id}"]`);
  const addLocation = page.getByRole('banner').getByRole('button', { name: /^Standort hinzufügen/ });
  await expect(addLocation).toHaveCount(0);
  await parcelTarget.press('Shift+F10');
  const viewMenu = await menuLabels(page, PARCEL);
  expect(viewMenu).toEqual(expect.arrayContaining(['Parzellendetails', 'Auf Auswahl zoomen1']));
  expect(viewMenu.join(' ')).not.toMatch(/Abmessungen|korrigieren|Beete anlegen|Beet hinzufügen|zeichnen|duplizieren|Entfernen/);
  await page.keyboard.press('Escape');
  await toggleGraphicEdit(page);
  await expect(addLocation).toBeVisible();
  await parcelTarget.press('Shift+F10');
  const parcelMenu = await menuLabels(page, PARCEL);
  expect(parcelMenu[0]).toBe('Parzellendetails');
  expect(parcelMenu).toContain('Auf Auswahl zoomen1');
  expect(parcelMenu.indexOf('Mehrere Beete anlegen')).toBeGreaterThan(parcelMenu.indexOf('Auf Auswahl zoomen1'));
  // List-only clipboard actions stay in the List.
  expect(parcelMenu.join(' ')).not.toMatch(/Zeile kopieren|Tabelle kopieren/);
  await page.keyboard.press('Escape');
  await expect(parcelTarget).toBeFocused();

  const bedTarget = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await bedTarget.press('Shift+F10');
  const bedMenu = await menuLabels(page, 'Aktionsbeet');
  expect(bedMenu.slice(0, 2)).toEqual(['Beetdetails', 'Auf Auswahl zoomen1']);
  await page.keyboard.press('Escape');

  const url = page.url();
  await parcelTarget.press('Shift+F10');
  await page.getByRole('menu', { name: PARCEL }).getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
  const dialog = page.getByRole('dialog', { name: `Mehrere Beete anlegen in ${PARCEL}` });
  const count = dialog.getByRole('spinbutton', { name: 'Anzahl Beete' });
  // The suggested number arrives with the layout; typing while it does would add to it.
  await expect(count).not.toHaveValue('');
  await count.fill('2');
  await dialog.getByRole('button', { name: '2 Beete anlegen', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-graphical-object-target^="bed:"]')).toHaveCount(3);
  expect(page.url()).toBe(url);
  await expect(page.getByRole('region', { name: `Standort: ${LOCATION}`, exact: true })).toBeVisible();
  const beds = await apiRequest<{ results: Array<{ field: number }> }>(page, 'GET', `/beds/?field=${field.id}`);
  expect(beds.results.filter(item => item.field === field.id)).toHaveLength(3);
});

test('removes an unused bed with Delete and removes a late-observed bed from the season', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-removal', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const previous = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year - 1}-01-01`, end_date: `${year - 1}-12-31`,
  });
  const current = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const unused = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Leeres Beet', field: field.id, length_m: 5, width_m: 1.2,
  });
  const used = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Genutztes Beet', field: field.id, length_m: 5, width_m: 1.2,
  });
  await apiRequest(page, 'POST', '/planting-plans/', { bed: used.id, season: previous.id });
  await page.goto('/app/fields-beds');
  await page.evaluate((id) => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, current.id);
  await openGraphic(page, location.id);

  const unusedTarget = page.locator(`[data-graphical-object-target="bed:${unused.id}"]`);
  const selectUnused = async () => {
    const point = await canvasInteractionPoint(page, `bed-rect-${unused.id}`);
    await page.mouse.click(point.x, point.y);
  };
  const removal = page.getByRole('dialog', { name: '„Leeres Beet“ entfernen?' });
  await selectUnused();
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview).toHaveAccessibleName('Leeres Beet');
  await expect(preview.getByRole('button', { name: 'Löschen', exact: true })).toHaveCount(0);
  const writes: string[] = [];
  page.on('request', item => {
    const path = new URL(item.url()).pathname;
    if (path.startsWith('/api/') && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(item.method())) writes.push(path);
  });
  await page.keyboard.press('Delete');
  await page.keyboard.press('ControlOrMeta+d');
  await expect(removal).toHaveCount(0);
  await expect(unusedTarget).toHaveCount(1);
  expect(writes).toEqual([]);

  await toggleGraphicEdit(page);
  await selectUnused();
  const dimensions = page.getByRole('region', { name: 'Abmessungen von „Leeres Beet“' });
  await expect(dimensions).toBeVisible();
  const length = dimensions.getByRole('textbox', { name: 'Länge (m)' });
  await length.press('Home');
  await length.press('Delete');
  await expect(length).toHaveValue('');
  await expect(removal).toHaveCount(0);
  await length.press('Escape');
  await expect(length).toHaveValue('5');
  await selectUnused();
  await page.getByRole('region', { name: `Standort: ${LOCATION}`, exact: true }).evaluate(element => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', repeat: true, bubbles: true }));
  });
  await page.keyboard.press('Shift+Delete');
  await expect(removal).toHaveCount(0);
  await page.keyboard.press('Delete');
  await expect(unusedTarget).toHaveCount(0);
  await expect(removal).toHaveCount(0);
  await expect(page.getByText('„Leeres Beet“ entfernt.')).toBeVisible();
  expect(writes.filter(path => path.endsWith('/growing-area-removal/confirm/'))).toHaveLength(1);
  await page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(unusedTarget).toHaveCount(1);
  expect(await page.getByText('Entfernen rückgängig gemacht.').count()).toBe(0);
  await expect(page.getByText('„Leeres Beet“ entfernt.')).toBeHidden();

  const usedTarget = page.locator(`[data-graphical-object-target="bed:${used.id}"]`);
  await usedTarget.press('Shift+F10');
  await page.getByRole('menu', { name: 'Genutztes Beet' }).getByRole('menuitem', { name: 'Entfernen' }).click();
  const retirement = page.getByRole('dialog', { name: '„Genutztes Beet“ entfernen?' });
  await expect(usedTarget).toHaveCount(0);
  await expect(retirement).toHaveCount(0);
  await expect(page.getByText(`„Genutztes Beet“ ab Saison ${year} entfernt.`)).toBeVisible();
  const saved = await apiRequest(page, 'GET', `/growing-area-geometry/?season=${current.id}&kind=bed&ids=${used.id}`);
  expect(saved).toMatchObject({ results: [{ id: used.id, status: 'retired' }] });
  await expect(page.getByRole('combobox', { name: /^Standort/ })).toHaveText(LOCATION);
  await openPlanningDestination(page, 'fields-beds');
  await expect(page.getByText('Genutztes Beet', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Genutztes Beet', { exact: true })).toHaveCount(0);
  await page.evaluate(id => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, previous.id);
  await page.reload();
  await expect(page.getByText('Genutztes Beet', { exact: true })).toBeVisible();
});

test('Delete uses the parcel or site picked on the rotated canvas', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-exact-area-delete');
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, length_m: 36, width_m: 30,
  });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: site.id, length_m: 12, width_m: 8,
  });
  await openGraphic(page, site.id);
  await toggleGraphicEdit(page);
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await activateCanvasTool(page, 'Vollbild öffnen');
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  for (const [testId, name] of [[`field-rect-${parcel.id}`, PARCEL], [`location-boundary-${site.id}`, LOCATION]]) {
    const point = await canvasInteractionPoint(page, testId);
    await page.mouse.click(point.x, point.y);
    await expect(page.getByTestId('graphical-area-dimensions').getByRole('heading')).toHaveText(name);
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('dialog', { name: `„${name}“ entfernen?` });
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(element => document.fullscreenElement?.contains(element))).toBe(true);
    await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(dialog).toBeHidden();
  }
  expect(await apiRequest(page, 'GET', `/fields/${parcel.id}/`)).toMatchObject({ location: site.id });
});

test('selects beds of one kind with Shift and removes them together with one Undo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-multi-removal', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2,
    }));
  }
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const target = (id: number, kind = 'bed') => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  await target(beds[0].id).press('Shift+Enter');
  await target(beds[1].id).press('Shift+Enter');
  const bar = page.getByTestId('graphical-move-selection');
  await expect(bar.getByRole('heading')).toHaveText('2 Beete ausgewählt');
  await expect(target(beds[0].id)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('graphical-object-preview')).toHaveCount(0);

  await expect(bar.getByRole('button', { name: 'Flächen entfernen' })).toBeVisible();
  await page.keyboard.press('Delete');
  const removal = page.getByRole('dialog', { name: '2 Anbauflächen entfernen?' });
  await expect(page.getByText('2 Anbauflächen entfernt.')).toBeVisible();
  await expect(removal).toHaveCount(0);
  await expect(target(beds[0].id)).toHaveCount(0);
  await expect(target(beds[1].id)).toHaveCount(0);
  await expect(target(beds[2].id)).toHaveCount(1);
  await expect(bar).toHaveCount(0);

  await expect(page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true })).toBeVisible();
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(target(beds[0].id)).toHaveCount(1);
  await expect(target(beds[1].id)).toHaveCount(1);
  await expect(page.getByText('2 Anbauflächen entfernt.')).toBeHidden({ timeout: 1000 });
  expect(await page.getByText('Gespeicherte Änderung rückgängig gemacht.').count()).toBe(0);
});

test('undoes a saved removal with Ctrl+Z through the checked revert, and only once (#1780)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-committed-undo', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const removed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Kurzes Beet', field: field.id, length_m: 5, width_m: 1.2,
  });
  const kept = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Bleibendes Beet', field: field.id, length_m: 5, width_m: 1.2,
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  await target(removed.id).press('Delete');
  const dialog = page.getByRole('dialog', { name: '„Kurzes Beet“ entfernen?' });
  const snackbarUndo = page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true });
  // Keep the five-second notification visible while the keyboard changes edit mode.
  await page.getByRole('alert').filter({ hasText: '„Kurzes Beet“ entfernt.' }).hover();
  await expect(snackbarUndo).toBeVisible();
  await expect(target(removed.id)).toHaveCount(0);
  await expect(dialog).toHaveCount(0);

  const reverts: string[] = [];
  page.on('request', item => { if (item.url().includes('/history/batch/')) reverts.push(item.url()); });
  await target(kept.id).focus();
  await page.keyboard.press('Alt+e');
  await expect(page.getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(snackbarUndo).toHaveCount(0);
  await expect(page.getByText('„Kurzes Beet“ entfernt.')).toBeVisible();
  await target(kept.id).focus();
  await page.keyboard.press('ControlOrMeta+Z');
  expect(reverts).toHaveLength(0);
  await toggleGraphicEdit(page);
  await target(kept.id).focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(removed.id)).toHaveCount(1);
  expect(await page.getByText('Gespeicherte Änderung rückgängig gemacht.').count()).toBe(0);
  await expect(page.getByText('„Kurzes Beet“ entfernt.')).toBeHidden();
  await expect(snackbarUndo).toHaveCount(0);
  expect(reverts).toHaveLength(1);
  // There is no second change to undo. The checked revert did create a Redo receipt (#2217).
  const history = page.getByTestId('graphical-history-tools');
  await expect(history.getByRole('button', { name: 'Rückgängig' })).toBeDisabled();
  await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Z');
  expect(reverts).toHaveLength(1);
  await expect(target(removed.id)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Y');
  await expect(target(removed.id)).toHaveCount(0);
  expect(reverts).toHaveLength(2);
  expect(reverts[1]).not.toBe(reverts[0]);
});

/** A location with free canvas around its parcel and the helpers for history without a selection (#2129). */
async function openHistoryWorkspace(page: Page, request: Parameters<typeof loginWithDeterministicProject>[1], scenario: string,
  bedNames: string[]) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 30, length_m: 36,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of bedNames) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', { name, field: field.id, length_m: 5, width_m: 1.2 }));
  }
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 130, y: 105 }], bed_layouts: [],
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const workspace = page.getByRole('region', { name: `Standort: ${LOCATION}`, exact: true });
  const reverts: string[] = [];
  page.on('request', item => { if (item.url().includes('/history/batch/')) reverts.push(item.url()); });
  const pick = async (testId: string) => {
    const point = await canvasInteractionPoint(page, testId);
    await page.mouse.click(point.x, point.y);
  };
  const expectNothingSelected = async () => {
    await expect(page.getByTestId('graphical-move-selection')).toHaveCount(0);
    await expect(page.getByTestId('graphical-area-dimensions')).toBeHidden();
    await expect(page.locator('[data-graphical-object-target][aria-pressed="true"]')).toHaveCount(0);
  };
  /** Clicks canvas that no area covers: the focus stays in the drawing, on no surviving object. */
  const clickEmptyCanvas = async () => {
    let point: { x: number; y: number } | null = null;
    await expect.poll(async () => {
      point = await page.evaluate(() => {
        const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
          .find(item => item.container()?.isConnected);
        if (!stage) return null;
        const canvas = stage.getContent().getBoundingClientRect();
        for (let y = 12; y < canvas.height - 12; y += 12) {
          for (let x = 12; x < canvas.width - 12; x += 12) {
            if (document.elementFromPoint(canvas.x + x, canvas.y + y)?.tagName === 'CANVAS'
              && !stage.getIntersection({ x, y })) return { x: canvas.x + x, y: canvas.y + y };
          }
        }
        return null;
      });
      return point;
    }).not.toBeNull();
    await page.mouse.click(point!.x, point!.y);
    expect(await workspace.evaluate(region => region.contains(document.activeElement)
      && !document.activeElement?.closest('[data-graphical-object-target]'))).toBe(true);
    await expectNothingSelected();
  };
  const history = page.getByTestId('graphical-history-tools');
  return {
    location, field, beds, workspace, reverts, pick, expectNothingSelected, clickEmptyCanvas,
    undoButton: history.getByRole('button', { name: 'Rückgängig', exact: true }),
    redoButton: history.getByRole('button', { name: 'Wiederholen', exact: true }),
  };
}

test('undoes and redoes checked removals in order and independently of the Graphic selection', async ({ page, request }) => {
  const {
    field, beds: [north, south], workspace, reverts, pick, expectNothingSelected, clickEmptyCanvas, undoButton, redoButton,
  } = await openHistoryWorkspace(page, request, 'graphic-area-undo-without-selection', ['Beet Nord', 'Beet Süd']);
  const target = (id: number, kind = 'bed') => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  // A mouse pick hands the keyboard focus to the workspace region itself.
  const remove = async (testId: string, name: string) => {
    await pick(testId);
    await expect(workspace).toBeFocused();
    await page.keyboard.press('Delete');
    await expect(page.getByText(`„${name}“ entfernt.`)).toBeVisible();
  };
  const snackbarUndo = page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true });
  // Undo selects the restored area again when nothing else is selected; one area shows its measurements (#2336).
  const restoredSelection = (name: string) => page.getByRole('region', { name: `Abmessungen von „${name}“`, exact: true });

  // Right after a removal the workspace keeps the focus and nothing is selected.
  await remove(`bed-rect-${north.id}`, 'Beet Nord');
  await expect(target(north.id)).toHaveCount(0);
  await expectNothingSelected();
  await expect(workspace).toBeFocused();
  await expect(undoButton).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(north.id)).toHaveCount(1);
  expect(reverts).toHaveLength(1);
  // The snackbar offered the same checked revert and is withdrawn, so nothing is undone twice.
  await expect(snackbarUndo).toHaveCount(0);
  await expect(undoButton).toBeDisabled();
  await expect(redoButton).toBeEnabled();
  await expect(restoredSelection('Beet Nord')).toBeVisible();
  await expect(page.getByText('1 Anbaufläche ausgewählt', { exact: true })).toHaveCount(0);

  // Escape, selecting and deselecting, and a different selected object keep the history as it is.
  await page.keyboard.press('Escape');
  await expectNothingSelected();
  await remove(`bed-rect-${north.id}`, 'Beet Nord');
  // A new checked removal after Undo replaces the redo branch.
  await expect(redoButton).toBeDisabled();
  await pick(`bed-rect-${south.id}`);
  await page.keyboard.press('Escape');
  await expectNothingSelected();
  await pick(`bed-rect-${south.id}`);
  await expect(page.getByRole('region', { name: 'Abmessungen von „Beet Süd“' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(north.id)).toHaveCount(1);
  expect(reverts).toHaveLength(2);
  // The area reappears before the write has finished, and until then a click on an area is ignored.
  await waitForGraphicWriteIdle(page, 'redo');

  // Removing the last bed and then the last parcel still undoes, newest first.
  await clickEmptyCanvas();
  await remove(`bed-rect-${north.id}`, 'Beet Nord');
  await remove(`bed-rect-${south.id}`, 'Beet Süd');
  await remove(`field-rect-${field.id}`, PARCEL);
  await expect(target(field.id, 'field')).toHaveCount(0);
  await expectNothingSelected();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(field.id, 'field')).toHaveCount(1);
  await expect(target(south.id)).toHaveCount(0);
  await expect(restoredSelection(PARCEL)).toBeVisible();
  await page.keyboard.press('Escape');
  // Closing the measurements returns the focus to the parcel, as after a click (#2336).
  await expect(target(field.id, 'field')).toBeFocused();
  await clickEmptyCanvas();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(south.id)).toHaveCount(1);
  await expect(target(north.id)).toHaveCount(0);
  await expect(restoredSelection('Beet Süd')).toBeVisible();
  await page.keyboard.press('Escape');
  await expectNothingSelected();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(north.id)).toHaveCount(1);
  expect(reverts).toHaveLength(5);
  await expect(undoButton).toBeDisabled();
  await waitForGraphicWriteIdle(page, 'redo');
  await page.keyboard.press('Escape');
  await expectNothingSelected();
  await page.keyboard.press('ControlOrMeta+Y');
  await expect(target(north.id)).toHaveCount(0);
  await expect(target(south.id)).toHaveCount(1);
  await waitForGraphicWriteIdle(page, 'redo');
  await pick(`bed-rect-${south.id}`);
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect(target(south.id)).toHaveCount(0);
  await expect(target(field.id, 'field')).toHaveCount(1);
  await clickEmptyCanvas();
  await redoButton.click();
  await expect(target(field.id, 'field')).toHaveCount(0);
  await expect(redoButton).toBeDisabled();
  expect(reverts).toHaveLength(8);
  await undoButton.click();
  await expect(target(field.id, 'field')).toHaveCount(1);
  await expect(target(south.id)).toHaveCount(0);
  await redoButton.click();
  await expect(target(field.id, 'field')).toHaveCount(0);
  await page.reload();
  await expect(target(field.id, 'field')).toHaveCount(0);
});

test('Delete after an Undo removes the focused bed, not the restored one (#2180)', async ({ page, request }) => {
  const { beds: [first, second, third], pick } = await openHistoryWorkspace(page, request, 'graphic-area-delete-after-undo',
    ['Beet A', 'Beet B', 'Beet C']);
  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  await pick(`bed-rect-${first.id}`);
  await page.keyboard.press('Delete');
  await expect(target(first.id)).toHaveCount(0);
  await page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(target(first.id)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'Abmessungen von „Beet A“', exact: true })).toBeVisible();

  await target(second.id).focus();
  await page.keyboard.press('Delete');
  await expect(page.getByText('„Beet B“ entfernt.')).toBeVisible();
  await expect(target(second.id)).toHaveCount(0);
  await expect(target(first.id)).toHaveCount(1);
  await expect(target(third.id)).toHaveCount(1);
});

test('an empty-canvas click clears the selection restored by an Undo (#2180)', async ({ page, request }) => {
  const {
    beds: [first, second, third], pick, clickEmptyCanvas,
  } = await openHistoryWorkspace(page, request, 'graphic-area-undo-empty-click', ['Beet A', 'Beet B', 'Beet C']);
  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  await pick(`bed-rect-${first.id}`);
  await page.keyboard.press('Delete');
  await expect(target(first.id)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(target(first.id)).toHaveAttribute('aria-pressed', 'true');
  await clickEmptyCanvas();

  // Several restored areas stay one group for Delete, and the same click ends it.
  await target(first.id).press('Shift+Enter');
  await target(second.id).press('Shift+Enter');
  await page.keyboard.press('Delete');
  await expect(target(second.id)).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Z');
  const restoredGroup = page.getByText('2 Anbauflächen ausgewählt', { exact: true });
  await expect(restoredGroup).toBeVisible();
  await target(third.id).focus();
  await page.keyboard.press('Delete');
  await expect(page.getByText('2 Anbauflächen entfernt.')).toBeVisible();
  await expect(target(first.id)).toHaveCount(0);
  await expect(target(second.id)).toHaveCount(0);
  await expect(target(third.id)).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(restoredGroup).toBeVisible();
  await clickEmptyCanvas();
  await expect(restoredGroup).toHaveCount(0);

  // The copies of a duplicated group are held the same way.
  await target(first.id).press('Shift+Enter');
  await target(second.id).press('Shift+Enter');
  await page.keyboard.press('ControlOrMeta+D');
  await expect(page.getByText('2 Beete angelegt.')).toBeVisible();
  await expect(restoredGroup).toBeVisible();
  await clickEmptyCanvas();
  await expect(restoredGroup).toHaveCount(0);
});

test.describe('selection restored by an Undo on touch', () => {
  test.use({ hasTouch: true });

  test('an empty-canvas tap clears it (#2180)', async ({ page, request }) => {
    const {
      beds: [first], expectNothingSelected,
    } = await openHistoryWorkspace(page, request, 'graphic-area-undo-empty-tap', ['Beet A', 'Beet B']);
    const bed = page.locator(`[data-graphical-object-target="bed:${first.id}"]`);
    const point = await canvasInteractionPoint(page, `bed-rect-${first.id}`);
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.getByRole('region', { name: 'Abmessungen von „Beet A“', exact: true })).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(bed).toHaveCount(0);
    await page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true }).tap();
    await expect(bed).toHaveAttribute('aria-pressed', 'true');
    const empty = await emptyCanvasPoint(page);
    await page.touchscreen.tap(empty.x, empty.y);
    await expectNothingSelected();
  });

  test('a one-finger pan keeps selected beds and a tap clears them (#3287)', async ({ page, request }) => {
    const { beds } = await openHistoryWorkspace(page, request, 'graphic-area-pan-selection', ['Beet A', 'Beet B']);
    const targets = beds.map(bed => page.locator(`[data-graphical-object-target="bed:${bed.id}"]`));
    for (const target of targets) await target.press('Shift+Enter');
    for (const target of targets) await expect(target).toHaveAttribute('aria-pressed', 'true');
    // The overview fits the canvas, where there is nothing to pan to: zoom in one wheel step.
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    const zoom = await graphicZoom(page);
    await page.mouse.wheel(0, -60);
    await expect.poll(() => graphicZoom(page)).toBeGreaterThan(zoom);

    // The finger stays beside the drawing, so the release is one on empty canvas.
    const edge = { x: canvas.x + canvas.width - 20, y: canvas.y + canvas.height / 2 };
    const before = await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [edge] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: edge.x - 40, y: edge.y + 10 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`)).x).not.toBe(before.x);
    // A tap selects or clears only after the double-click window; wait that out before asserting it stayed.
    await page.waitForTimeout(600);
    for (const target of targets) await expect(target).toHaveAttribute('aria-pressed', 'true');

    await page.touchscreen.tap(edge.x, edge.y);
    for (const target of targets) await expect(target).toHaveAttribute('aria-pressed', 'false');
  });

  test('panning, two fingers and a right-click keep a restored group, a tap ends it (#2180)', async ({ page, request }) => {
    const {
      beds: [first, second], expectNothingSelected,
    } = await openHistoryWorkspace(page, request, 'graphic-area-undo-touch-pan', ['Beet A', 'Beet B']);
    for (const bed of [first, second]) {
      await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+Enter');
    }
    await page.keyboard.press('Delete');
    await expect(page.getByText('2 Anbauflächen entfernt.')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Z');
    const restoredGroup = page.getByText('2 Anbauflächen ausgewählt', { exact: true });
    await expect(restoredGroup).toBeVisible();

    const empty = await emptyCanvasPoint(page);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [empty] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: empty.x + 60, y: empty.y + 30 }] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    // A tap selects or clears only after the double-click window; wait that out before asserting it stayed.
    await page.waitForTimeout(600);
    await expect(restoredGroup).toBeVisible();

    const fingers = [{ x: empty.x, y: empty.y, id: 0 }, { x: empty.x + 20, y: empty.y, id: 1 }];
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(600);
    await expect(restoredGroup).toBeVisible();

    await page.mouse.click(empty.x, empty.y, { button: 'right' });
    await page.waitForTimeout(600);
    await expect(restoredGroup).toBeVisible();

    const after = await emptyCanvasPoint(page);
    await page.touchscreen.tap(after.x, after.y);
    await expect(restoredGroup).toHaveCount(0);
    await expectNothingSelected();
  });
});

test('keeps checked history when removing the open site shows another site', async ({ page, request }) => {
  const { location, workspace, undoButton, redoButton } = await openHistoryWorkspace(
    page, request, 'graphic-site-removal-redo', [],
  );
  const site = page.locator(`[data-graphical-object-target="location:${location.id}"]`);
  const removed = page.waitForResponse(response => response.url().endsWith('/growing-area-removal/confirm/')
    && response.request().method() === 'POST');
  await site.press('Delete');
  const response = await removed;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(workspace).toHaveCount(0);
  await expect(undoButton).toBeEnabled();
  await undoButton.click();
  await expect(workspace).toBeVisible();
  await expect(redoButton).toBeEnabled();
  await redoButton.click();
  await expect(workspace).toHaveCount(0);
  await expect(undoButton).toBeEnabled();
});

test('reports stale removal Redo and leaves the newer bed intact', async ({ page, request }) => {
  const { beds: [bed], undoButton, redoButton } = await openHistoryWorkspace(
    page, request, 'graphic-stale-removal-redo', ['Beet Süd'],
  );
  const target = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await target.press('Delete');
  await expect(target).toHaveCount(0);
  await undoButton.click();
  await expect(target).toHaveCount(1);
  await expect(redoButton).toBeEnabled();

  await apiRequest(page, 'PATCH', `/beds/${bed.id}/`, { name: 'Beet neu benannt' });
  const refused = page.waitForResponse(item => item.url().endsWith('/revert/') && item.status() === 409);
  await redoButton.click();
  expect(await (await refused).json()).toMatchObject({ code: 'geometry_undo_changed' });
  await expect(page.getByRole('alert')).toContainText('Wiederholen ist nach weiteren Änderungen gesperrt.');
  await expect(redoButton).toBeDisabled();
  await expect(target).toHaveCount(1);
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ name: 'Beet neu benannt' });
});

test('steps a saved move with shortcuts and buttons without a selection, but not from fields, menus or dialogs (#2129)', async ({ page, request }) => {
  const {
    beds: [bed], workspace, reverts, pick, expectNothingSelected, clickEmptyCanvas, undoButton, redoButton,
  } = await openHistoryWorkspace(page, request, 'graphic-area-redo-without-selection', ['Beet Süd']);
  const position = () => screenRect(page, `bed-rect-${bed.id}`, true);
  const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.keyboard.down('Shift');
  await page.mouse.click(point.x, point.y);
  await page.keyboard.up('Shift');
  // One Shift-selected bed shows its measurements, as a click does (#2336).
  await expect(page.getByRole('region', { name: 'Abmessungen von „Beet Süd“', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ausgewählte Beete' })).toHaveCount(0);
  const before = await position();
  const saved = page.waitForResponse(response => response.url().endsWith('/layouts/') && response.request().method() === 'PATCH');
  await page.keyboard.press('ArrowDown');
  expect((await saved).ok()).toBe(true);
  await expect(undoButton).toBeEnabled();
  await expect.poll(async () => (await position()).y).toBeGreaterThan(before.y);
  const moved = await position();

  // Escape clears the selection and leaves the focus in the workspace region.
  await page.keyboard.press('Escape');
  await expectNothingSelected();
  await expect.poll(() => workspace.evaluate(region => region.contains(document.activeElement))).toBe(true);
  await expect(redoButton).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(position).toEqual(before);
  await expect(redoButton).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(position).toEqual(moved);
  await expect(redoButton).toBeDisabled();
  // The toolbar steps the same history and returns the focus to the workspace for the next shortcut.
  await undoButton.click();
  await expect.poll(position).toEqual(before);
  await expect(workspace).toBeFocused();
  await waitForGraphicWriteIdle(page, 'redo');
  await page.keyboard.press('ControlOrMeta+Y');
  await expect.poll(position).toEqual(moved);
  await waitForGraphicWriteIdle(page, 'undo');
  await clickEmptyCanvas();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(position).toEqual(before);
  await waitForGraphicWriteIdle(page, 'redo');
  await redoButton.click();
  await expect.poll(position).toEqual(moved);
  await expect(undoButton).toBeEnabled();
  await expect(redoButton).toBeDisabled();
  const steps = reverts.length;
  expect(steps).toBeGreaterThanOrEqual(6);

  // A text field keeps its native undo, and an open menu or dialog keeps the shortcut from the drawing.
  await pick(`bed-rect-${bed.id}`);
  const width = page.getByRole('region', { name: 'Abmessungen von „Beet Süd“' })
    .getByRole('textbox', { name: 'Breite (m)' });
  await width.focus();
  await width.press('ControlOrMeta+Z');
  await clickEmptyCanvas();
  const menuPoint = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
  await page.mouse.click(menuPoint.x, menuPoint.y, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Beet Süd' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Z');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await clickEmptyCanvas();
  await page.keyboard.press('?');
  const help = page.getByRole('dialog', { name: /Tastenkürzel/ });
  await expect(help).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Z');
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  expect(reverts).toHaveLength(steps);
  expect(await position()).toEqual(moved);
  await expect(undoButton).toBeEnabled();
});

test('keeps the remaining areas where Graphic showed them through removal, Undo, List and reload (#2128)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-removal-positions', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const post = (path: string, data: Record<string, unknown>, season?: number) =>
    apiRequest<{ id: number }>(page, 'POST', path, data, season);
  const season = (value: number) => post('/seasons/', { start_date: `${value}-01-01`, end_date: `${value}-12-31` });
  const previous = await season(year - 1);
  const current = await season(year);
  const later = await season(year + 1);
  // The beds of the seed_season_geometry_acceptance parcel "Nord", none with a saved position.
  const location = await post('/locations/', { name: LOCATION, length_m: 30, width_m: 24 });
  const north = await post('/fields/', { name: 'Nord', location: location.id, length_m: 20, width_m: 10 });
  const bed = (name: string, at?: number) => post('/beds/', { name, field: north.id, length_m: 10, width_m: 1 }, at);
  await bed('Spät erfasstes Beet');
  const harvested = await bed('Beet mit Frühlingsernte');
  await bed('Beet mit Herbstplanung');
  const perennial = await bed('Beet mit Dauerkultur');
  await bed('Ungenutztes neues Beet', current.id);
  await bed('Beet der nächsten Saison', later.id);
  const crop = await post('/crops/', {
    name: 'Salat', growth_duration_days: 45, harvest_duration_days: 14, cultivation_types: ['direct_sowing'],
  });
  const plan = (data: Record<string, unknown>) => post('/planting-plans/', {
    crop: crop.id, cultivation_type: 'direct_sowing', area_usage_sqm: '4', ...data,
  });
  const earlyPlan = await plan({ bed: harvested.id, season: previous.id, planting_date: `${year - 1}-04-01` });
  const recordedPlan = await plan({ bed: harvested.id, season: current.id, planting_date: `${year}-04-01`, actual_sowing_date: `${year}-01-01` });
  const latePlan = await plan({ bed: harvested.id, season: later.id, planting_date: `${year + 1}-09-01` });
  const south = await post('/fields/', { name: 'Süd', location: location.id, length_m: 10, width_m: 6 });
  const southBeds = [];
  for (const name of ['Süd 1', 'Süd 2', 'Süd 3']) {
    southBeds.push(await post('/beds/', { name, field: south.id, length_m: 5, width_m: 1 }));
  }
  await page.goto('/app/fields-beds');
  await page.evaluate(id => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, current.id);
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);

  const target = (kind: 'bed' | 'field', id: number) => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  const selectAndDelete = async (testId: string, position?: { xRatio?: number; yRatio?: number }) => {
    const point = await canvasInteractionPoint(page, testId, position);
    await page.mouse.click(point.x, point.y);
    await page.keyboard.press('Delete');
  };
  const shownRects = (world: boolean) => page.evaluate(async world => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    return Object.fromEntries((stage?.find('Rect') ?? [])
      .filter(node => /^(bed|field)-rect-\d+$|^location-boundary-\d+$/.test(String(node.getAttr('data-testid') ?? '')))
      .map(node => {
        const rect = node.getClientRect({ ...(world && { relativeTo: stage }), skipStroke: true });
        return [String(node.getAttr('data-testid')),
          [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 100) / 100)];
      }));
  }, world);
  const expectShown = async (expected: Record<string, number[]>, world = true) => {
    await page.waitForLoadState('networkidle');
    await expect.poll(() => shownRects(world)).toEqual(expected);
  };
  const without = (rects: Record<string, number[]>, ...ids: string[]) =>
    Object.fromEntries(Object.entries(rects).filter(([id]) => !ids.includes(id)));
  await expect.poll(async () => Object.keys(await shownRects(true)).filter(id => id.startsWith('bed-')).length).toBe(8);
  const before = await shownRects(true);
  const beforeOnScreen = await shownRects(false);
  const writes: string[] = [];
  page.on('request', item => {
    const path = new URL(item.url()).pathname;
    if (path.startsWith('/api/') && item.method() !== 'GET') writes.push(path);
  });

  // An ordinary deletion of the first unused bed, then its Undo in one step.
  await target('bed', southBeds[0].id).press('Delete');
  await page.getByRole('alert').filter({ hasText: '„Süd 1“ entfernt.' }).hover();
  await expectShown(without(before, `bed-rect-${southBeds[0].id}`));
  await expectShown(without(beforeOnScreen, `bed-rect-${southBeds[0].id}`), false);
  await page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(target('bed', southBeds[0].id)).toHaveCount(1);
  await expectShown(before);
  expect(writes.filter(path => path.includes('/history/batch/'))).toHaveLength(1);
  expect(writes.filter(path => path.endsWith('/layouts/'))).toEqual([]);

  // A cancelled removal saves nothing and moves nothing.
  writes.length = 0;
  await selectAndDelete(`bed-rect-${harvested.id}`);
  const removal = page.getByRole('dialog', { name: '„Beet mit Frühlingsernte“ entfernen?' });
  await expect(removal.getByRole('button', { name: 'Entfernen', exact: true })).toBeEnabled();
  await removal.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(removal).toHaveCount(0);
  await expectShown(before);
  expect(writes.filter(path => !path.endsWith('/growing-area-removal/preview/'))).toEqual([]);

  // The seasonal removal of a middle bed keeping its entries. Another writer changes the scene
  // after the check, so the first confirmation is stale and is rechecked with the new layout.
  await selectAndDelete(`bed-rect-${harvested.id}`);
  await expect(removal.getByRole('button', { name: 'Entfernen', exact: true })).toBeEnabled();
  await apiRequest(page, 'PATCH', `/beds/${perennial.id}/`, { name: 'Beet mit Dauerkultur (alt)' });
  await removal.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(removal.getByText('Die Fläche oder ihre Anbaudaten wurden geändert. Die Prüfung wurde aktualisiert.'))
    .toBeVisible();
  await expect(removal.getByText('Die Prüfung ist abgelaufen. Prüfe die Änderung erneut.')).toHaveCount(0);
  await removal.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(target('bed', harvested.id)).toHaveCount(0);
  const remaining = without(before, `bed-rect-${harvested.id}`);
  await expectShown(remaining);
  await expectShown(without(beforeOnScreen, `bed-rect-${harvested.id}`), false);
  const plans = [[previous, earlyPlan], [current, recordedPlan], [later, latePlan]];
  const planStates = () => Promise.all(plans.map(async ([season, saved]) => {
    const { id, bed } = await apiRequest<{ id: number; bed: number | null }>(
      page, 'GET', `/planting-plans/${saved.id}/`, undefined, season.id,
    );
    return { id, bed };
  }));
  const retained = await planStates();
  expect(retained).toEqual([
    { id: earlyPlan.id, bed: harvested.id }, { id: recordedPlan.id, bed: harvested.id }, { id: latePlan.id, bed: null },
  ]);
  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expectShown(before);
  expect(await planStates()).toEqual(plans.map(([, saved]) => ({ id: saved.id, bed: harvested.id })));
  await waitForGraphicWriteIdle(page, 'redo');
  await page.keyboard.press('Escape');
  await history.getByRole('button', { name: 'Wiederholen', exact: true }).click();
  await expectShown(remaining);
  expect(await planStates()).toEqual(retained);
  await openPlanningDestination(page, 'fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await expectShown(remaining);
  await page.reload();
  await openGraphic(page, location.id);
  await expectShown(remaining);

  // Removing a parcel keeps the other parcel, its beds and the site boundary in place.
  // Süd's non-overlapping 5 m beds sit on the right half after #2478, so (25%, 50%) is open parcel space away from the top-left label.
  await toggleGraphicEdit(page);
  await selectAndDelete(`field-rect-${south.id}`, { xRatio: 0.25, yRatio: 0.5 });
  await expect(page.getByText('„Süd“ entfernt.')).toBeVisible();
  await expect(target('field', south.id)).toHaveCount(0);
  await expectShown(without(remaining, `field-rect-${south.id}`, ...southBeds.map(item => `bed-rect-${item.id}`)));
});

test('List removal preserves Graphic positions and rechecks a layout changed in another tab (#2205)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'list-removal-graphic-positions', { loginAsAdmin: true });
  const post = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
  const year = new Date().getFullYear();
  await post('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const site = await post('/locations/', { name: LOCATION, length_m: 30, width_m: 24 });
  const parcel = await post('/fields/', { name: PARCEL, location: site.id, length_m: 15, width_m: 10 });
  const bed = (name: string) => post('/beds/', { name, field: parcel.id, length_m: 3, width_m: 1 });
  const removed = await bed('Beet A automatisch');
  const survivor = await bed('Beet B automatisch');
  const manual = await bed('Beet C gespeichert');
  const layoutPath = `/locations/${site.id}/layouts/`;
  const manualPosition = (bedId: number, x: number) => ({ bed: bedId, x, y: 170 });
  await apiRequest(page, 'PUT', layoutPath, { field_layouts: [], bed_layouts: [manualPosition(manual.id, 100)] });
  const readLayouts = () => apiRequest<{ bed_layouts: { bed: number; x: number; y: number }[] }>(page, 'GET', layoutPath);

  await openGraphic(page, site.id);
  const drawn = (id: number) => screenRect(page, `bed-rect-${id}`, true);
  await canvasInteractionPoint(page, `bed-rect-${survivor.id}`);
  const before = await drawn(survivor.id);
  const removedBefore = await drawn(removed.id);
  const layoutBefore = await readLayouts();
  expect(layoutBefore.bed_layouts.map(row => row.bed)).toEqual([manual.id]);

  const otherTab = await page.context().newPage();
  try {
    await otherTab.goto('/app/fields-beds');
    await openPlanningDestination(page, 'fields-beds');
    let changed = false;
    await page.route('**/growing-area-removal/confirm/', async route => {
      if (!changed) {
        changed = true;
        await apiRequest(otherTab, 'PUT', layoutPath, { field_layouts: [], bed_layouts: [manualPosition(manual.id, 105)] });
      }
      await route.continue();
    });
    const stale = page.waitForResponse(item => item.url().endsWith('/growing-area-removal/confirm/') && item.status() === 409);
    const row = page.locator(`[role="row"][data-id="${removed.id}"]`);
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Entfernen', exact: true }).click();
    expect((await stale).status()).toBe(409);
    await expect(row).toBeVisible();
    const dialog = page.getByRole('dialog', { name: '„Beet A automatisch“ entfernen?' });
    await expect(dialog.getByText('Die Fläche oder ihre Anbaudaten wurden geändert. Die Prüfung wurde aktualisiert.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click();

    await expect(row).toHaveCount(0);
    await openPlanningDestination(page, 'graphic-planning');
    await expect(page.locator(`[data-graphical-object-target="bed:${survivor.id}"]`)).toHaveCount(1);
    await expect.poll(() => drawn(survivor.id)).toEqual(before);
    const persisted = await readLayouts();
    expect(persisted.bed_layouts.find(row => row.bed === manual.id)).toMatchObject(manualPosition(manual.id, 105));
    expect(persisted.bed_layouts.some(row => row.bed === survivor.id)).toBe(true);
    expect(persisted.bed_layouts.some(row => row.bed === removed.id)).toBe(false);

    await page.getByRole('alert').getByRole('button', { name: 'Rückgängig', exact: true }).click();
    await expect(page.locator(`[data-graphical-object-target="bed:${removed.id}"]`)).toHaveCount(1);
    await expect.poll(() => drawn(removed.id)).toEqual(removedBefore);
    await expect.poll(() => drawn(survivor.id)).toEqual(before);
    expect((await readLayouts()).bed_layouts.find(row => row.bed === manual.id)).toMatchObject(manualPosition(manual.id, 105));
  } finally {
    await otherTab.close();
  }
});

for (const listEntry of ['after reloading List', 'without first opening Graphic']) {
  test(`List removal pins parcels and the site boundary ${listEntry} (#2205)`, async ({ page, request }) => {
    const viewport = { width: 1250, height: 760 };
    await page.setViewportSize(viewport);
    const listFirst = listEntry === 'without first opening Graphic';
    await loginWithDeterministicProject(page, request, `list-parcel-removal-${listFirst ? 'list-first' : 'reload'}`, {
      loginAsAdmin: true,
    });
    const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
      name: LOCATION, length_m: 30, width_m: 40,
    });
    const parcel = (name: string, width_m: number) => apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name, location: site.id, length_m: 8, width_m,
    });
    const removed = await parcel('Parzelle A', 6);
    const remaining = [await parcel('Parzelle B', 7), await parcel('Parzelle C', 5)];

    const list = listFirst ? await page.context().newPage() : page;
    const row = list.locator(`[role="row"][data-id="field-${removed.id}"]`);
    if (listFirst) {
      await list.setViewportSize(viewport);
      await list.goto('/app/fields-beds');
      await expect(row).toBeVisible();
    }
    await openGraphic(page, site.id);
    const areaIds = [...remaining.map(area => `field-rect-${area.id}`), `location-boundary-${site.id}`];
    const drawn = (tab: Page) => Promise.all(areaIds.map(id => screenRect(tab, id, true)));
    await expect(page.locator(`[data-graphical-object-target="field:${removed.id}"]`)).toHaveCount(1);
    const before = await drawn(page);

    if (!listFirst) {
      await openPlanningDestination(list, 'fields-beds');
      await expect(row).toBeVisible();
      await list.reload();
    }
    await row.click({ button: 'right' });
    await list.getByRole('menuitem', { name: 'Entfernen', exact: true }).click();
    await expect(row).toHaveCount(0);
    if (listFirst) await openGraphic(list, site.id);
    else await openPlanningDestination(list, 'graphic-planning');
    await expect(list.locator(`[data-graphical-object-target="field:${remaining[0].id}"]`)).toHaveCount(1);
    await expect.poll(() => drawn(list)).toEqual(before);
    const layouts = await apiRequest<{ field_layouts: { field: number }[]; location_boundary: object }>(
      list, 'GET', `/locations/${site.id}/layouts/`,
    );
    expect(layouts.field_layouts.map(row => row.field).sort()).toEqual(remaining.map(area => area.id).sort());
    expect(layouts.location_boundary).toMatchObject({ x: expect.any(Number), y: expect.any(Number) });
  });
}

test('adds beds with Ctrl+click and selects beds and parcels with Ctrl+A in Edit areas', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-select-all', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2,
    }));
  }
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const target = (id: number, kind = 'bed') => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  const bar = page.getByTestId('graphical-move-selection');

  // Ctrl/Cmd+click on the canvas adds and removes, like Shift+click.
  const ctrlClick = async (id: number) => {
    const point = await canvasInteractionPoint(page, `bed-rect-${id}`);
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('ControlOrMeta');
  };
  const measurements = page.getByTestId('graphical-area-dimensions');
  await ctrlClick(beds[0].id);
  // One bed shows its measurements and actions as after a click, two or more the group (#2336).
  await expect(measurements).toHaveAccessibleName('Abmessungen von „Beet Nord“');
  await expect(bar).toHaveCount(0);
  await ctrlClick(beds[1].id);
  await expect(bar.getByRole('heading')).toHaveText('2 Beete ausgewählt');
  await expect(measurements).toHaveCount(0);
  await ctrlClick(beds[1].id);
  await expect(measurements).toHaveAccessibleName('Abmessungen von „Beet Nord“');
  await expect(bar).toHaveCount(0);

  // Every eligible area in the active location participates, including the parent parcel.
  await target(beds[0].id).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await expect(bar.getByRole('heading')).toContainText('3 Beete');
  await expect(bar.getByRole('heading')).toContainText('1 Parzelle');
  for (const bed of beds) await expect(target(bed.id)).toHaveAttribute('aria-pressed', 'true');
  await expect(target(field.id, 'field')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);

  // Outside the canvas the browser's own select-all stays.
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await expect(bar).toHaveCount(0);
});

test('moves a mixed area selection across parents and deletes it with one checked Undo and Redo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-mixed-areas', { loginAsAdmin: true });
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 38, length_m: 36,
  });
  const fields = [];
  const beds = [];
  for (const name of ['Nord', 'Süd']) {
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name, location: site.id, length_m: 12, width_m: 8,
    });
    fields.push(field);
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: `Beet ${name}`, field: field.id, length_m: 3, width_m: 1.2,
    }));
  }
  const layouts = `/locations/${site.id}/layouts/`;
  await apiRequest(page, 'PUT', layouts, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: fields.map((field, index) => ({ field: field.id, x: 100 + index * 205, y: 120 })),
    bed_layouts: beds.map(bed => ({ bed: bed.id, x: 30, y: 30 })),
  });
  await openGraphic(page, site.id);
  await toggleGraphicEdit(page);
  const target = (kind: 'bed' | 'field', id: number) => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  for (const bed of beds) await target('bed', bed.id).press('Shift+Enter');
  const bar = page.getByTestId('graphical-move-selection');
  await expect(bar.getByRole('heading')).toHaveText('2 Beete ausgewählt');
  await target('field', fields[0].id).press('Shift+Enter');
  await expect(bar.getByRole('heading')).toContainText('2 Beete');
  await expect(bar.getByRole('heading')).toContainText('1 Parzelle');

  const moved = page.waitForResponse(item => item.request().method() === 'PATCH' && item.url().endsWith(layouts));
  await page.keyboard.press('ArrowRight');
  const move = await moved;
  expect(move.status(), await move.text()).toBe(200);
  const groups = move.request().postDataJSON().groups;
  expect(groups.map((group: { kind: string; ids: number[] }) => [group.kind, group.ids])).toEqual(
    expect.arrayContaining([['field', [fields[0].id]], ['bed', [beds[1].id]]]),
  );
  expect(groups).toHaveLength(2);
  const movedLayouts = await move.json();
  expect(movedLayouts.bed_layouts.find((bed: { bed: number }) => bed.bed === beds[0].id)).toMatchObject({ x: 30, y: 30 });

  const removed = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/growing-area-removal/confirm-group/'));
  await bar.getByRole('button', { name: 'Flächen entfernen' }).click();
  const removal = await removed;
  expect(removal.status(), await removal.text()).toBe(200);
  await expect(target('field', fields[0].id)).toHaveCount(0);
  await expect(target('bed', beds[1].id)).toHaveCount(0);
  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(target('field', fields[0].id)).toHaveCount(1);
  await expect(target('bed', beds[0].id)).toHaveCount(1);
  await expect(target('bed', beds[1].id)).toHaveCount(1);
  await waitForGraphicWriteIdle(page, 'undo');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => {
    const saved = await apiRequest<{ field_layouts: { field: number; x: number }[] }>(page, 'GET', layouts);
    return saved.field_layouts.find(row => row.field === fields[0].id)?.x;
  }).toBe(100);
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => {
    const saved = await apiRequest<{ field_layouts: { field: number; x: number }[] }>(page, 'GET', layouts);
    return saved.field_layouts.find(row => row.field === fields[0].id)?.x;
  }).toBe(movedLayouts.field_layouts.find((row: { field: number }) => row.field === fields[0].id)?.x);
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect(target('field', fields[0].id)).toHaveCount(0);
  await expect(target('bed', beds[1].id)).toHaveCount(0);
  await expect(target('field', fields[1].id)).toHaveCount(1);
});

test('duplicates the selected beds with Ctrl+D in one batch and selects the copies', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-duplicate', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2, ...(name === 'Beet Nord' ? { light_condition: 'sunny' } : {}),
    }));
  }
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  const bar = page.getByTestId('graphical-area-selection');
  const ctrlClick = async (id: number) => {
    const point = await canvasInteractionPoint(page, `bed-rect-${id}`);
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('ControlOrMeta');
  };
  await ctrlClick(beds[0].id);
  await ctrlClick(beds[1].id);
  await expect(page.getByTestId('graphical-move-selection').getByRole('heading')).toHaveText('2 Beete ausgewählt');

  const batch = page.waitForResponse(response => response.url().endsWith('/beds/bulk-create/')
    && response.request().method() === 'POST');
  await page.keyboard.press('ControlOrMeta+D');
  const sent = (await batch).request().postDataJSON() as {
    field: number; beds: { name: string; light_condition: string | null }[];
  };
  expect(sent.field).toBe(field.id);
  expect(sent.beds.map(bed => bed.name)).toEqual(['Beet Nord 2', 'Beet Mitte 2']);
  expect(sent.beds[0].light_condition).toBe('sunny');
  await expect(page.getByText('2 Beete angelegt.')).toBeVisible();
  // The copies are the selection now, placed beside the existing beds.
  await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');
  await expect(page.getByRole('button', { name: 'Beet · Beet Nord 2' })).toHaveAttribute('aria-pressed', 'true');
  await expect(target(beds[0].id)).not.toHaveAttribute('aria-pressed', 'true');

  // One selected bed is duplicated in place, as from its menu.
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  const point = await canvasInteractionPoint(page, `bed-rect-${beds[2].id}`);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId('graphical-area-dimensions').getByRole('heading')).toHaveText('Beet Süd');
  await page.keyboard.press('ControlOrMeta+D');
  await expect(page.getByText('„Beet Süd 2“ angelegt und auf einem freien Platz angeordnet.')).toBeVisible();
});

test('keeps physical areas out of a Planning marquee while retaining single-bed inspection', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-box-browse', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2,
    }));
  }
  await openGraphic(page, location.id);
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  const rects = (await Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`)))).sort((a, b) => a.y - b.y);
  const parcel = await screenRect(page, `field-rect-${field.id}`);
  const from = { x: parcel.x - 12, y: rects[0].y - 8 };
  const to = { x: Math.max(...rects.map(rect => rect.x + rect.width)) + 8, y: (rects[1].y + rects[1].height + rects[2].y) / 2 };
  await expect.poll(() => page.evaluate(point => document.elementFromPoint(point.x, point.y)?.tagName, from)).toBe('CANVAS');
  await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const bar = page.getByTestId('graphical-area-selection');
  await expect(bar).toHaveCount(0);
  await expect(page.getByTestId('graphical-move-selection')).toHaveCount(0);
  await expect(page.locator(`[data-graphical-object-target="field:${field.id}"]`)).not.toHaveAttribute('aria-pressed', 'true');
  const point = await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId('graphical-object-preview')).toContainText('Beet Nord');
});

test('coalesces keyboard repeats into one checked bed move with undo and redo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-move-together', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2,
    }));
  }
  const route = `/locations/${location.id}/layouts/`;
  const writes: unknown[] = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && request.url().endsWith(route)) writes.push(request.postDataJSON());
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const toolbar = page.getByRole('region', { name: 'Ausgewählte Beete' });
  for (const [index, { id }] of beds.slice(0, 2).entries()) {
    const point = await canvasInteractionPoint(page, `bed-rect-${id}`);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
    if (index === 0) await expect(page.getByTestId('graphical-area-dimensions')).toBeVisible();
    else await expect(toolbar).toContainText('2 Beete ausgewählt');
  }
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: 'Abbrechen' })).toHaveCount(0);
  const drawn = () => Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`, true)));
  const before = await drawn();
  const beforeLayouts = await apiRequest(page, 'GET', route);
  expect(writes).toEqual([]);

  await page.keyboard.down('ArrowDown');
  await expect.poll(async () => (await drawn())[0].y - before[0].y).toBeGreaterThan(0.5);
  await page.keyboard.press('Escape');
  await page.keyboard.up('ArrowDown');
  await expect.poll(drawn).toEqual(before);
  expect(await apiRequest(page, 'GET', route)).toEqual(beforeLayouts);

  for (let step = 0; step < 3; step++) await page.keyboard.down('ArrowDown');
  const during = await drawn();
  expect(during[0].y - before[0].y).toBeGreaterThan(1);
  expect(during[0].y - before[0].y).toBeCloseTo(during[1].y - before[1].y, 4);
  expect(during[2]).toEqual(before[2]);
  expect(writes).toEqual([]);
  const nextWrite = page.waitForResponse(response => response.url().endsWith(route) && response.request().method() === 'PATCH');
  await page.keyboard.up('ArrowDown');
  expect((await nextWrite).ok()).toBe(true);
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
  expect(writes).toEqual([expect.objectContaining({ kind: 'bed', ids: [beds[0].id, beds[1].id] })]);
  await expect(toolbar).toContainText('2 Beete ausgewählt');
  await expect.poll(drawn).toEqual(during);

  let releaseUndo!: () => void;
  const pendingUndo = new Promise<void>(resolve => { releaseUndo = resolve; });
  const isUndo = (url: string) => /\/history\/batch\/\d+\/revert\/$/.test(new URL(url).pathname);
  await page.route(url => isUndo(url.href), async route => {
    await pendingUndo;
    await route.continue();
  });
  const undoStarted = page.waitForRequest(item => isUndo(item.url()));
  try {
    await page.keyboard.press('ControlOrMeta+Z');
    await undoStarted;
    await expect(toolbar.getByRole('button', { name: 'Auswahl aufheben' })).toBeDisabled();
    const point = await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
    await page.mouse.click(point.x, point.y);
    expect(writes).toHaveLength(1);
  } finally {
    releaseUndo();
  }
  await expect.poll(drawn).toEqual(before);
  await waitForGraphicWriteIdle(page, 'redo');
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(drawn).toEqual(during);
  const persisted = await apiRequest(page, 'GET', route);
  await page.reload();
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  expect(await apiRequest(page, 'GET', route)).toEqual(persisted);
});

test('saves a parcel group on release, retains its pending preview and rejects a stale move', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-move-parcels', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 40, length_m: 30, parcel_path_spacing_cm: 75, snap_to_path_spacing: true,
  });
  const parcels = [];
  for (const name of ['Parzelle West', 'Parzelle Ost', 'Parzelle Rand']) {
    parcels.push(await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name, location: location.id, length_m: 4, width_m: 4,
    }));
  }
  const path = `/locations/${location.id}/layouts/`;
  await apiRequest(page, 'PUT', path, {
    bed_layouts: [], location_boundary: { x: 0, y: 0 },
    field_layouts: parcels.map((parcel, index) => ({ field: parcel.id, x: 120 + 125 * index, y: 160 })),
  });
  let release!: () => void;
  const pendingWrite = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  await page.route(url => url.pathname.endsWith(path), async route => {
    if (route.request().method() === 'PATCH') {
      writes += 1;
      if (writes === 1) await pendingWrite;
    }
    await route.continue();
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  for (const { id } of parcels.slice(0, 2)) {
    const target = await canvasInteractionPoint(page, `field-rect-${id}`);
    await page.keyboard.down('Shift');
    await page.mouse.click(target.x, target.y);
    await page.keyboard.up('Shift');
  }
  const toolbar = page.getByRole('region', { name: 'Ausgewählte Parzellen' });
  await expect(toolbar).toContainText('2 Parzellen ausgewählt');
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toHaveCount(0);
  const drawn = () => Promise.all(parcels.map(parcel => screenRect(page, `field-rect-${parcel.id}`)));
  const before = await drawn();
  const startDrag = async (dx: number, dy = 0, id = parcels[0].id) => {
    const target = await canvasInteractionPoint(page, `field-rect-${id}`);
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await page.mouse.move(target.x + dx, target.y + dy, { steps: 6 });
  };
  // The scene starts a quarter turn from the stored frame. Move the second plot
  // towards the stationary third plot to land near the configured path gap.
  const gap = before[2].y - before[1].y - before[1].height;
  await startDrag(0, Math.sign(gap) * (Math.abs(gap) - before[1].height * 0.75 / 4 + 2), parcels[1].id);
  await expect.poll(() => page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: import('konva/lib/Stage').Stage[] } }).Konva.stages
      .find(item => item.container()?.isConnected);
    return stage?.find('Text').flatMap(node => node.getAttr('data-testid') === 'graphical-snap-gap' ? [node.getAttr('text')] : []);
  })).toContain('75 cm');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(drawn).toEqual(before);
  expect(writes).toBe(0);

  await startDrag(38);
  const preview = await drawn();
  expect(preview[0].x - before[0].x).toBeGreaterThan(10);
  expect(preview[0].x - before[0].x).toBeCloseTo(preview[1].x - before[1].x, 4);
  expect(preview[2]).toEqual(before[2]);
  expect(writes).toBe(0);
  await page.screenshot({ path: testInfo.outputPath('group-move-preview.png'), animations: 'disabled' });
  const saved = page.waitForResponse(response => response.url().endsWith(path) && response.request().method() === 'PATCH');
  await page.mouse.up();
  await expect.poll(() => writes).toBe(1);
  expect(await drawn()).toEqual(preview);
  release();
  const response = await saved;
  expect(response.ok()).toBe(true);
  expect(response.request().postDataJSON()).toMatchObject({ kind: 'field', ids: [parcels[0].id, parcels[1].id] });
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
  await expect.poll(drawn).toEqual(preview);

  await apiRequest(page, 'PATCH', `/fields/${parcels[2].id}/`, { name: 'Umbenannte Parzelle' });
  const persisted = await apiRequest(page, 'GET', path);
  await startDrag(-20);
  const stale = page.waitForResponse(item => item.url().endsWith(path) && item.request().method() === 'PATCH');
  await page.mouse.up();
  expect((await stale).status()).toBe(409);
  const conflict = page.getByRole('region', { name: `Standort: ${LOCATION}` }).getByRole('alert');
  await expect(conflict).toContainText('Die Verschiebung wurde nicht gespeichert.');
  await expect(conflict.getByRole('button', { name: 'Aktuelle Daten laden' })).toBeVisible();
  expect(await apiRequest(page, 'GET', path)).toEqual(persisted);
  await expect.poll(async () => (await drawn()).map(rect => rect.x)).toEqual(preview.map(rect => rect.x));
});

/** The drawn rectangle of a canvas node in page coordinates. */
async function screenRect(page: Page, testId: string, world = false) {
  return page.evaluate(({ id, world }) => {
    const stage = (window as unknown as { Konva?: { stages: import('konva/lib/Stage').Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const node = stage?.findOne((item: { getAttr: (name: string) => unknown }) => item.getAttr('data-testid') === id);
    if (!stage || !node) throw new Error(`No canvas node ${id}`);
    const rect = node.getClientRect(world ? { relativeTo: stage } : undefined);
    if (world) return {
      x: Number(rect.x.toFixed(6)), y: Number(rect.y.toFixed(6)),
      width: Number(rect.width.toFixed(6)), height: Number(rect.height.toFixed(6)),
    };
    const container = stage.container().getBoundingClientRect();
    return { x: container.x + rect.x, y: container.y + rect.y, width: rect.width, height: rect.height };
  }, { id: testId, world });
}

test('selects beds or whole parcels with a selection box in Edit graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-selection-box', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 30, length_m: 36,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2,
    }));
  }
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 130, y: 105 }], bed_layouts: [],
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  const rects = (await Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`))))
    .sort((a, b) => a.y - b.y);
  const left = Math.min(...rects.map(rect => rect.x)) - 8;
  const parcel = await screenRect(page, `field-rect-${field.id}`);
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    // The closing tool menu keeps its backdrop over the canvas for its transition.
    await expect.poll(() => page.evaluate(point => document.elementFromPoint(point.x, point.y)?.tagName, from))
      .toBe('CANVAS');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
  };
  const writes: string[] = [];
  page.on('request', item => { if (item.url().includes('/layouts/') && item.method() !== 'GET') writes.push(item.method()); });

  // Mice draw the box with a plain drag from free space (#2115); the box tool is a touch route only.
  await expect(page.getByRole('button', { name: 'Mit Rahmen auswählen' })).toHaveCount(0);
  // The parcel itself drags in Edit graphic, so the box starts in the free location area beside it.
  expect(left).toBeGreaterThan(parcel.x);
  const anchor = { x: parcel.x - 12, y: rects[0].y - 8 };
  const lowerEdge = (rects[1].y + rects[1].height + rects[2].y) / 2;
  const canvas = (await page.locator('.konvajs-content:visible').boundingBox())!;
  const outside = { x: canvas.x + canvas.width + 20, y: lowerEdge };
  const boxVisible = () => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
    .some(stage => stage.container().isConnected && Boolean(stage.findOne(node => node.getAttr('data-testid') === 'graphical-selection-box'))));
  const bedToolbar = page.getByRole('region', { name: 'Ausgewählte Beete' });
  for (const reason of ['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'visibilitychange', 'release']) {
    await expect.poll(() => page.evaluate(p => document.elementFromPoint(p.x, p.y)?.tagName, anchor)).toBe('CANVAS');
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.down();
    await page.mouse.move(outside.x, outside.y, { steps: 4 });
    await expect.poll(boxVisible).toBe(true);
    if (reason === 'Escape') await page.keyboard.press('Escape');
    if (reason === 'pointercancel' || reason === 'lostpointercapture') {
      await page.evaluate(type => window.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse', isPrimary: true })), reason);
    }
    if (reason === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    if (reason === 'visibilitychange') await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      Reflect.deleteProperty(document, 'hidden');
    });
    if (reason !== 'release') {
      await expect.poll(boxVisible).toBe(false);
      await expect(bedToolbar).toHaveCount(0);
    }
    await page.mouse.up();
    await expect.poll(boxVisible).toBe(false);
  }
  await expect(bedToolbar).toContainText('2 Beete ausgewählt');
  await page.keyboard.press('Escape');
  await expect(bedToolbar).toHaveCount(0);

  // Shift+drag from empty canvas space keeps the whole parcel and its beds selected.
  // Closing the selection toolbar restores the drawing height on its next resize observation.
  await expect.poll(() => screenRect(page, `field-rect-${field.id}`)).toEqual(parcel);
  await page.keyboard.down('Shift');
  await drag({ x: parcel.x + parcel.width + 12, y: parcel.y - 12 },
    { x: parcel.x - 12, y: parcel.y + parcel.height + 12 });
  await page.keyboard.up('Shift');
  const parcelToolbar = page.getByRole('region', { name: 'Ausgewählte Parzellen' });
  await expect(parcelToolbar).toContainText('1 Parzelle');
  await expect(parcelToolbar).toContainText('3 Beete');
  expect(writes).toEqual([]);

  // Middle-button drag and Space + drag pan over a bed in both modes; nothing is selected, moved or saved.
  const camera = () => page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
      .find(item => item.container()?.isConnected)!;
    return { scale: stage.scaleX(), x: stage.x(), y: stage.y() };
  });
  const bedWorld = await screenRect(page, `bed-rect-${beds[0].id}`, true);
  const pan = async (button: 'middle' | 'left', verticalOnly = false) => {
    const from = await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
    const before = await camera();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button });
    await page.mouse.move(from.x - 30, from.y - 20, { steps: 4 });
    await page.mouse.up({ button });
    await expect.poll(async () => {
      const current = await camera();
      const vertical = Math.abs(current.y - before.y + 20);
      return verticalOnly ? vertical : Math.max(Math.abs(current.x - before.x + 30), vertical);
    }).toBeLessThan(0.1);
    expect((await camera()).scale).toBe(before.scale);
  };
  await activateCanvasTool(page, 'Hineinzoomen');
  await activateCanvasTool(page, 'Hineinzoomen');
  await pan('middle');
  await page.keyboard.down('Space');
  await pan('left');
  await page.keyboard.up('Space');
  for (const interruption of ['blur', 'visibilitychange'] as const) {
    const point = await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(point.x + 12, point.y + 8, { steps: 3 });
    await page.evaluate(event => {
      if (event === 'blur') window.dispatchEvent(new Event('blur'));
      else {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        Reflect.deleteProperty(document, 'visibilityState');
      }
    }, interruption);
    const released = await camera();
    await page.mouse.move(point.x + 32, point.y + 23, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    expect(await camera()).toEqual(released);
  }
  expect(await page.locator('canvas').first().evaluate(canvas => {
    const middle = new MouseEvent('mousedown', { button: 1, buttons: 4, cancelable: true, bubbles: true });
    return !canvas.dispatchEvent(middle) && middle.defaultPrevented;
  })).toBe(true);
  await expect(parcelToolbar).toContainText('1 Parzelle');
  await expect(parcelToolbar).toContainText('3 Beete');
  await toggleGraphicEdit(page);
  await pan('middle');
  // The zoom changes the non-scaling stroke in the measured box, not the bed's centre.
  const bedAfter = await screenRect(page, `bed-rect-${beds[0].id}`, true);
  expect(bedAfter.x + bedAfter.width / 2).toBeCloseTo(bedWorld.x + bedWorld.width / 2, 2);
  expect(bedAfter.y + bedAfter.height / 2).toBeCloseTo(bedWorld.y + bedWorld.height / 2, 2);
  await activateCanvasTool(page, 'Vollbild öffnen');
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await activateCanvasTool(page, 'Alles einpassen');
  await activateCanvasTool(page, 'Hineinzoomen');
  await activateCanvasTool(page, 'Hineinzoomen');
  // The rotated footprint can be narrower than the stage, locking the horizontal axis.
  await pan('middle', true);
  expect(writes).toEqual([]);
});

test('shows one bed the same after a click, a box or Ctrl+click in Edit areas (#2336)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-single-inspector', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 30, length_m: 36,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const name of ['Beet Nord', 'Beet Mitte', 'Beet Süd']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: 5, width_m: 1.2,
    }));
  }
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 130, y: 105 }], bed_layouts: [],
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const writes: string[] = [];
  page.on('request', item => {
    if (item.method() !== 'GET' && item.url().includes('/api/')) writes.push(`${item.method()} ${item.url()}`);
  });
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  const ordered = await Promise.all(beds.map(async bed => ({ bed, rect: await screenRect(page, `bed-rect-${bed.id}`) })));
  ordered.sort((a, b) => a.rect.y - b.rect.y);
  const [top, next] = ordered;
  const name = (await apiRequest<{ name: string }>(page, 'GET', `/beds/${top.bed.id}/`)).name;
  const measurements = page.getByRole('region', { name: `Abmessungen von „${name}“`, exact: true });
  const group = page.getByRole('region', { name: 'Ausgewählte Beete' });
  const target = page.locator(`[data-graphical-object-target="bed:${top.bed.id}"]`);
  // The measurements, values and actions the sidebar offers for the selected bed.
  const shown = () => page.getByTestId('graphical-area-dimensions').evaluate(node => ({
    name: node.getAttribute('aria-label'),
    actions: [...node.querySelectorAll('button')].map(button => button.getAttribute('aria-label') || button.textContent?.trim()),
    values: [...node.querySelectorAll('input')].map(input => (input as HTMLInputElement).value),
  }));
  const nothingSelected = async () => {
    await expect(page.getByTestId('graphical-area-dimensions')).toHaveCount(0);
    await expect(group).toHaveCount(0);
    await expect(page.locator('[data-graphical-object-target][aria-pressed="true"]')).toHaveCount(0);
  };

  const point = await canvasInteractionPoint(page, `bed-rect-${top.bed.id}`);
  await page.mouse.click(point.x, point.y);
  await expect(measurements).toBeVisible();
  const clicked = await shown();
  expect(clicked.actions).toEqual(expect.arrayContaining(['Beet duplizieren', 'Position bearbeiten', 'Löschen']));
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await nothingSelected();

  // A box from the free location area that encloses only this bed shows the same, not a summary of one.
  const parcel = await screenRect(page, `field-rect-${field.id}`);
  const from = { x: parcel.x - 12, y: top.rect.y - 8 };
  const to = { x: top.rect.x + top.rect.width + 8, y: (top.rect.y + top.rect.height + next.rect.y) / 2 };
  await expect.poll(() => page.evaluate(p => document.elementFromPoint(p.x, p.y)?.tagName, from)).toBe('CANVAS');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
  await expect(measurements).toBeVisible();
  await expect(group).toHaveCount(0);
  expect(await shown()).toEqual(clicked);
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: info.outputPath('bed-by-box-1440.png'), animations: 'disabled' });
  // Ctrl/Cmd+click adds a second bed, and removing it again restores the first bed's measurements.
  const second = await canvasInteractionPoint(page, `bed-rect-${next.bed.id}`);
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up('ControlOrMeta');
  await expect(group).toContainText('2 Beete ausgewählt');
  await expect(page.getByTestId('graphical-area-dimensions')).toHaveCount(0);
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up('ControlOrMeta');
  await expect(group).toHaveCount(0);
  expect(await shown()).toEqual(clicked);
  // One Escape closes the measurements and ends the selection, as after a click.
  await page.keyboard.press('Escape');
  await nothingSelected();
  expect(writes).toEqual([]);
});

test('edits an exact parcel position in its unrotated parent frame and rejects stale coordinates', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-exact-parcel-position', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 40, length_m: 30, parcel_path_spacing_cm: 75, snap_to_path_spacing: true,
  });
  const createParcel = (name: string) => apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name, location: location.id, length_m: 4, width_m: 4,
  });
  const moving = await createParcel('Parzelle West');
  const stationary = await createParcel('Parzelle Ost');
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Westbeet', field: moving.id, length_m: 1, width_m: 1,
  });
  const path = `/locations/${location.id}/layouts/`;
  await apiRequest(page, 'PUT', path, {
    location_boundary: { x: 80, y: 40 }, bed_layouts: [{ bed: bed.id, x: 6, y: 9 }],
    field_layouts: [{ field: moving.id, x: 120, y: 160 }, { field: stationary.id, x: 245, y: 160 }],
  });
  await openGraphic(page, location.id);
  const target = page.locator(`[data-graphical-object-target="field:${moving.id}"]`);
  const menu = page.getByRole('menu', { name: 'Parzelle West' });
  const positionAction = menu.getByRole('menuitem', { name: 'Position bearbeiten' });
  await target.press('Shift+F10');
  await expect(menu).toBeVisible();
  await expect(positionAction).toHaveCount(0);
  await page.keyboard.press('Escape');
  await toggleGraphicEdit(page);
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  const dialog = page.getByRole('dialog', { name: 'Position bearbeiten' });
  const x = dialog.getByRole('textbox', { name: 'X (m)', exact: true });
  const y = dialog.getByRole('textbox', { name: 'Y (m)', exact: true });
  const apply = dialog.getByRole('button', { name: 'Übernehmen' });
  const open = async () => {
    await target.press('Shift+F10');
    await positionAction.click();
    await expect(dialog).toBeVisible();
  };
  const writes: unknown[] = [];
  page.on('request', item => {
    if (item.url().endsWith(path) && item.method() === 'PATCH') writes.push(item.postDataJSON());
  });
  const read = () => apiRequest<{
    field_layouts: { field: number; x: number; y: number }[];
    bed_layouts: unknown[];
  }>(page, 'GET', path);
  const fieldPositions = (layout: Awaited<ReturnType<typeof read>>) =>
    layout.field_layouts.map(({ field, x, y }) => ({ field, x, y }));
  const initial = await read();
  await open();
  await expect(x).toBeFocused();
  await expect(x).toHaveValue('2,22');
  await expect(y).toHaveValue('6,67');
  await expect(dialog).toContainText('linken oberen Ecke des Standorts');
  await apply.click();
  await expect(dialog).toBeHidden();
  await open();
  await x.fill('4,23');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);

  await open();
  await x.fill('2,');
  await apply.click();
  await expect(dialog.getByRole('alert')).toContainText('zwei Nachkommastellen');
  await x.fill('90');
  await apply.click();
  await expect(dialog.getByRole('alert')).toContainText('innerhalb');
  await x.fill('9,17');
  await apply.click();
  await expect(dialog.getByRole('alert')).toContainText('überschneidet');
  expect(writes).toEqual([]);

  await x.fill('4,23');
  await y.fill('1,27');
  await page.screenshot({ path: testInfo.outputPath('exact-position-desktop.png'), animations: 'disabled' });
  const saved = page.waitForResponse(item => item.url().endsWith(path) && item.request().method() === 'PATCH');
  await apply.click();
  expect((await saved).ok()).toBe(true);
  await expect(dialog).toBeHidden();
  const after = await read();
  const parcel = after.field_layouts.find(row => row.field === moving.id)!;
  expect(parcel.x).toBeCloseTo(80 + 18 * 4.23, 8);
  expect(parcel.y).toBeCloseTo(40 + 18 * 1.27, 8);
  expect(after.bed_layouts).toEqual(initial.bed_layouts);
  expect(writes).toEqual([expect.objectContaining({ kind: 'field', ids: [moving.id] })]);

  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => fieldPositions(await read())).toEqual(fieldPositions(initial));
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => fieldPositions(await read())).toEqual(fieldPositions(after));
  await waitForGraphicWriteIdle(page, 'undo');

  await open();
  await apiRequest(page, 'PATCH', `/fields/${stationary.id}/`, { name: 'Parzelle Ost neu' });
  const stale = page.waitForResponse(item => item.url().endsWith(path) && item.request().method() === 'PATCH');
  await x.fill('3,21');
  await apply.click();
  expect((await stale).status()).toBe(409);
  await expect(x).toHaveValue('3,21');
  await expect(dialog.getByRole('alert')).toContainText('Die Verschiebung wurde nicht gespeichert.');
  await expect.poll(async () => fieldPositions(await read())).toEqual(fieldPositions(after));
  await dialog.getByRole('button', { name: 'Aktuelle Position laden' }).click();
  await expect(x).toHaveValue('4,23');
  await expect(y).toHaveValue('1,27');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();

  await target.press('Shift+F10');
  await expect(positionAction).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /Position (?:ent)?sperren/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(target).toBeVisible();
  expect(fieldPositions(await read())).toEqual(fieldPositions(after));
  expect((await read()).bed_layouts).toEqual(initial.bed_layouts);
});

test.describe('numeric position and group movement on touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 800 } });

  test('enters a bed position by long press and still drags several beds in fullscreen', async ({ browserName, page, request }, testInfo) => {
    test.skip(browserName !== 'chromium', 'Touch dispatch uses Chromium CDP');
    await loginWithDeterministicProject(page, request, 'graphic-exact-bed-touch', { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
      name: LOCATION, length_m: 32, width_m: 22, snap_to_path_spacing: true,
    });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: PARCEL, location: location.id, length_m: 18, width_m: 15,
    });
    const beds = [];
    for (const name of ['Beet Nord', 'Beet Mitte']) {
      beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name, field: field.id, length_m: 5, width_m: 1.2,
      }));
    }
    const path = `/locations/${location.id}/layouts/`;
    const sx = (15 * 18 - 20) / 15;
    const sy = (18 * 18 - 44) / 18;
    await apiRequest(page, 'PUT', path, {
      location_boundary: { x: 0, y: 0 },
      field_layouts: [{ field: field.id, x: 54, y: 60 }],
      bed_layouts: [{ bed: beds[0].id, x: sx, y: 1.25 * sy }, { bed: beds[1].id, x: 5 * sx, y: 1.25 * sy }],
    });
    await openGraphic(page, location.id);
    await toggleGraphicEdit(page, 'touch');
    await activateCanvasTool(page, 'Vollbild öffnen', 'touch');
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    const touch = await page.context().newCDPSession(page);
    const bedPoint = (id: number) => canvasInteractionPoint(page, `bed-rect-${id}`);
    const tap = async (id: number) => {
      const point = await bedPoint(id);
      await page.touchscreen.tap(point.x, point.y);
    };
    const dialog = page.getByRole('dialog', { name: 'Position bearbeiten' });
    const x = dialog.getByRole('textbox', { name: 'X (m)', exact: true });
    const y = dialog.getByRole('textbox', { name: 'Y (m)', exact: true });
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 800 });
      const point = await bedPoint(beds[0].id);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      const menu = page.getByRole('menu', { name: 'Beet Nord' });
      await expect(menu).toBeVisible();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await menu.getByRole('menuitem', { name: 'Position bearbeiten' }).tap();
      await expect(dialog).toBeVisible();
      await expect(x).toHaveValue(width === 320 ? '1' : '2,13');
      await expect(y).toHaveValue(width === 320 ? '1,25' : '2,21');
      await expect(dialog).toContainText('linken oberen Ecke der Parzelle');
      const bounds = (await dialog.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath(`exact-position-${width}.png`), animations: 'disabled' });
      if (width === 320) {
        await x.fill('2,13');
        await y.fill('2,21');
        const save = page.waitForResponse(item => item.url().endsWith(path) && item.request().method() === 'PATCH');
        await dialog.getByRole('button', { name: 'Übernehmen' }).tap();
        expect((await save).ok()).toBe(true);
        const layout = await apiRequest<{ bed_layouts: { bed: number; x: number; y: number }[] }>(page, 'GET', path);
        expect(layout.bed_layouts.find(row => row.bed === beds[0].id)?.x).toBeCloseTo(2.13 * sx, 8);
        expect(layout.bed_layouts.find(row => row.bed === beds[0].id)?.y).toBeCloseTo(2.21 * sy, 8);
        await expect(dialog).toBeHidden();
        // The placed bed stays selected and shows its measurements, as a tap on it does (#2336).
        await expect(page.getByRole('region', { name: 'Abmessungen von „Beet Nord“', exact: true })).toBeVisible();
        const empty = await emptyCanvasPoint(page);
        await page.touchscreen.tap(empty.x, empty.y);
        await expect(page.getByTestId('graphical-area-dimensions')).toBeHidden();
      } else {
        await dialog.getByRole('button', { name: 'Abbrechen' }).tap();
      }
      await expect(dialog).toBeHidden();
    }

    const first = await bedPoint(beds[0].id);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    const selectionMenu = page.getByRole('menu', { name: 'Beet Nord' });
    await expect(selectionMenu).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await selectionMenu.getByRole('menuitem', { name: 'Mehrere auswählen' }).tap();
    const toolbar = page.getByRole('region', { name: 'Ausgewählte Beete' });
    // The first bed of a touch selection shows its measurements; taps keep adding (#2336).
    const measurements = page.getByRole('region', { name: 'Abmessungen von „Beet Nord“', exact: true });
    await expect(measurements).toBeVisible();
    await expect(toolbar).toHaveCount(0);
    await tap(beds[1].id);
    await expect(toolbar).toContainText('2 Beete ausgewählt');
    const parcel = await canvasInteractionPoint(page, `field-rect-${field.id}`);
    await page.touchscreen.tap(parcel.x, parcel.y);
    await expect(page.getByTestId('graphical-move-selection').getByRole('heading')).toContainText('1 Parzelle');
    await page.touchscreen.tap(parcel.x, parcel.y);
    await expect(toolbar).toContainText('2 Beete ausgewählt');
    await tap(beds[1].id);
    await expect(measurements).toBeVisible();
    await tap(beds[1].id);
    await expect(toolbar).toContainText('2 Beete ausgewählt');
    const drawn = () => Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`, true)));
    const before = await drawn();
    const start = await bedPoint(beds[0].id);
    const parcelInterior = await screenRect(page, `field-usable-area-${field.id}`);
    const screenBeds = await Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`)));
    const roomLeft = Math.min(...screenBeds.map(bed => bed.x)) - parcelInterior.x;
    const roomRight = parcelInterior.x + parcelInterior.width - Math.max(...screenBeds.map(bed => bed.x + bed.width));
    const distance = Math.min(24, Math.floor(Math.max(roomLeft, roomRight) / 2));
    expect(distance).toBeGreaterThanOrEqual(16);
    const dx = roomLeft > roomRight ? -distance : distance;
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    for (const fraction of [1 / 3, 2 / 3, 1]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + dx * fraction, y: start.y }] });
    }
    await expect.poll(async () => (await drawn()).map((position, index) => position.x !== before[index].x))
      .toEqual([true, true]);
    const move = page.waitForResponse(item => item.url().endsWith(path) && item.request().method() === 'PATCH');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const moved = await move;
    expect(moved.ok()).toBe(true);
    expect(moved.request().postDataJSON()).toMatchObject({ kind: 'bed', ids: beds.map(bed => bed.id) });
    const after = await drawn();
    expect(after[0].x).not.toBe(before[0].x);
    expect(after[0].x - before[0].x).toBeCloseTo(after[1].x - before[1].x, 4);
    expect(after[0].y - before[0].y).toBeCloseTo(after[1].y - before[1].y, 4);
    await activateCanvasTool(page, 'Rückgängig', 'touch');
    await expect.poll(drawn).toEqual(before);
    await toolbar.getByRole('button', { name: 'Auswahl aufheben' }).tap();
    await expect(toolbar).toBeHidden();
    await tap(beds[0].id);
    await expect(page.getByTestId('graphical-area-dimensions').getByRole('heading')).toHaveText('Beet Nord');
    const committed = page.waitForResponse(item => item.url().endsWith('/growing-area-removal/confirm/') && item.ok());
    await page.keyboard.press('Delete');
    expect(await (await committed).json()).toMatchObject({ targets: [{ id: beds[0].id }] });
    await expect(page.locator(`[data-graphical-object-target="bed:${beds[0].id}"]`)).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '„Beet Nord“ entfernen?' })).toHaveCount(0);
    await activateCanvasTool(page, 'Rückgängig', 'touch');
    await expect(page.locator(`[data-graphical-object-target="bed:${beds[0].id}"]`)).toHaveCount(1);
  });
});

test('creates a planting plan for the exact bed from its Graphic menu without leaving Graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-plan-create', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Grafiksalat', cultivation_types: ['direct_sowing'], cultivation_type: 'direct_sowing',
    growth_duration_days: 50, harvest_duration_days: 10,
    // A multi-row area needs both spacings (#2298).
    row_spacing_m: 0.25, distance_within_row_m: 0.25,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Planbeet', field: field.id, length_m: 5, width_m: 1.2,
  });
  await openGraphic(page, location.id);
  const url = page.url();

  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Planbeet' }).getByRole('menuitem', { name: 'Pflanzen hinzufügen' }).click();
  // The planting editor opens on that bed (#2117); an area of a vegetable becomes its crop layout.
  const editor = individualPlantsPanel(page);
  await expect(editor.getByTestId('planting-target')).toHaveText('Ziel: Planbeet');
  await continueIndividualPlacement(page, 'Grafiksalat');
  await expect(editor.getByRole('combobox', { name: 'Anbauart' })).toContainText('Direktsaat');
  await editor.getByLabel('Aussaattermin').fill(`${year}-05-15`);
  await editor.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  const toolbar = page.getByTestId('graphical-crop-layout');
  await expect(toolbar.getByText(/6 m²/)).toBeVisible();
  // The whole-area fill saves the plan at once; Done ends drawing (#2670).
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(toolbar).toBeHidden();
  await expect(page.getByRole('img', { name: 'Alle Änderungen gespeichert' })).toBeVisible();
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
  expect(page.url()).toBe(url);
  const plans = await apiRequest<{ results: Array<{ bed: number; crop: number; cultivation_type: string }> }>(
    page, 'GET', `/planting-plans/?bed=${bed.id}`,
  );
  expect(plans.results).toEqual([expect.objectContaining({
    bed: bed.id, crop: crop.id, cultivation_type: 'direct_sowing',
  })]);
});

test('duplicates a bed and a parcel from Graphic and places the copies beside the originals', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-duplicate', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Vorlagebeet', field: field.id, length_m: 5, width_m: 1.2, light_condition: 'partial_shade',
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const url = page.url();
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Vorlagebeet' }).getByRole('menuitem', { name: 'Beet duplizieren' }).click();
  await expect(page.getByText('„Vorlagebeet 2“ angelegt und auf einem freien Platz angeordnet.')).toBeVisible();
  const beds = await apiRequest<{ results: Array<{ id: number; name: string; length_m: number; light_condition: string }> }>(
    page, 'GET', `/beds/?field=${field.id}`,
  );
  const copy = beds.results.find(item => item.name === 'Vorlagebeet 2')!;
  expect(copy).toMatchObject({ length_m: 5, light_condition: 'partial_shade' });
  await expect(page.getByTestId('graphical-area-dimensions').getByRole('heading')).toHaveText('Vorlagebeet 2');
  expect(overlaps(await screenRect(page, `bed-rect-${copy.id}`, true), await screenRect(page, `bed-rect-${bed.id}`, true))).toBe(false);

  await page.keyboard.press('Escape');
  // Closing the details returns focus to the copy after a tick; let it land before focusing the parcel.
  await expect(page.getByTestId('graphical-area-dimensions')).toHaveCount(0);
  await expect(page.locator(`[data-graphical-object-target="bed:${copy.id}"]`)).toBeFocused();
  await page.locator(`[data-graphical-object-target="field:${field.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: PARCEL }).getByRole('menuitem', { name: 'Parzelle duplizieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Parzelle duplizieren' });
  await dialog.getByRole('button', { name: 'Duplizieren' }).click();
  await expect(dialog).toBeHidden();
  const fields = await apiRequest<{ results: Array<{ id: number; name: string; location: number }> }>(page, 'GET', '/fields/');
  const parcelCopy = fields.results.find(item => item.location === location.id && item.id !== field.id)!;
  await expect(page.getByTestId('graphical-area-dimensions').getByRole('heading')).toHaveText(parcelCopy.name);
  expect(overlaps(await screenRect(page, `field-rect-${parcelCopy.id}`, true), await screenRect(page, `field-rect-${field.id}`, true))).toBe(false);
  expect(page.url()).toBe(url);
});


test('draws a box from inside an unselected parcel and moves a parcel by its edge or once selected (#2353)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-parcel-interior-box', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, width_m: 30, length_m: 36, snap_to_path_spacing: false,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds: { id: number }[] = [];
  for (const name of ['Beet West', 'Beet Ost']) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', { name, field: field.id, length_m: 5, width_m: 1.2 }));
  }
  const path = `/locations/${location.id}/layouts/`;
  await apiRequest(page, 'PUT', path, {
    location_boundary: { x: 0, y: 0 }, field_layouts: [{ field: field.id, x: 130, y: 105 }],
    bed_layouts: [{ bed: beds[0].id, x: 54, y: 72 }, { bed: beds[1].id, x: 108, y: 72 }],
  });
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  const writes: { kind?: string; ids?: number[] }[] = [];
  page.on('request', item => {
    if (new URL(item.url()).pathname === `/api${path}` && item.method() === 'PATCH') writes.push(item.postDataJSON());
  });
  const parcelRect = () => screenRect(page, `field-rect-${field.id}`);
  const bedRects = () => Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`)));
  const center = (rect: { x: number; y: number; width: number; height: number }) => ({
    x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
  });
  const parcel = await parcelRect();
  const originalBeds = await bedRects();
  const union = {
    x: Math.min(...originalBeds.map(rect => rect.x)), y: Math.min(...originalBeds.map(rect => rect.y)),
    right: Math.max(...originalBeds.map(rect => rect.x + rect.width)),
    bottom: Math.max(...originalBeds.map(rect => rect.y + rect.height)),
  };
  const interior = { x: union.x - 14, y: union.y - 14 };
  const beyond = { x: union.right + 14, y: union.bottom + 14 };
  // Both corners lie in free parcel space, well clear of its edge.
  for (const point of [interior, beyond]) {
    expect(Math.min(point.x - parcel.x, parcel.x + parcel.width - point.x,
      point.y - parcel.y, parcel.y + parcel.height - point.y)).toBeGreaterThan(20);
  }
  const edge = { x: parcel.x + 5, y: parcel.y + parcel.height - 30 };
  const cursorAt = async (point: { x: number; y: number }) => {
    await page.mouse.move(point.x, point.y);
    return page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
      .find(stage => stage.container().isConnected)!.container().style.cursor);
  };
  const hitAt = (point: { x: number; y: number }) => page.evaluate(({ x, y }) => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container().isConnected)!;
    const canvas = stage.getContent().getBoundingClientRect();
    if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') return 'covered';
    return String(stage.getIntersection({ x: x - canvas.x, y: y - canvas.y })?.getAttr('data-testid') ?? 'none');
  }, point);
  const parcelSurface = new RegExp(`^field-(rect|usable-area)-${field.id}$`);
  // After Undo or a closing panel the drawing re-renders; each press waits until it reaches the intended shape.
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, target: RegExp) => {
    await expect.poll(() => hitAt(from)).toMatch(target);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();
  };
  const parcelTarget = page.locator(`[data-graphical-object-target="field:${field.id}"]`);
  /** Escape closes the measurements and then returns the focus to the parcel. */
  const closeDimensions = async () => {
    await page.keyboard.press('Escape');
    await expect(dimensions).toHaveCount(0);
    await expect(parcelTarget).toBeFocused();
  };
  const bedToolbar = page.getByRole('region', { name: 'Ausgewählte Beete' });
  const dimensions = page.getByRole('region', { name: `Abmessungen von „${PARCEL}“` });
  const history = page.getByTestId('graphical-history-tools');
  const undo = async () => {
    const reverted = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
    await history.getByRole('button', { name: 'Rückgängig' }).click();
    expect((await reverted).ok()).toBe(true);
    await expect.poll(parcelRect).toEqual(parcel);
    await expect.poll(bedRects).toEqual(originalBeds);
    // The scene shows the restored geometry before the Undo has reread the open measurements;
    // areas drag again only once that ends, which re-enables Redo (#2524).
    await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  };

  // Cursors tell the box space from the parts that move before anything is pressed.
  expect(await cursorAt(interior)).toBe('crosshair');
  expect(await cursorAt(edge)).toBe('move');
  expect(await cursorAt(center(originalBeds[0]))).toBe('move');

  // A plain drag from the free interior of the unselected parcel selects both beds and moves nothing.
  await drag(interior, beyond, parcelSurface);
  await expect(bedToolbar).toContainText('2 Beete ausgewählt');
  expect(await parcelRect()).toEqual(parcel);
  expect(await bedRects()).toEqual(originalBeds);
  expect(writes).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(bedToolbar).toHaveCount(0);

  // Shift adds a box to a clicked bed; a press that moves less than the drag distance stays a click.
  await page.mouse.click(center(originalBeds[0]).x, center(originalBeds[0]).y);
  await page.keyboard.down('Shift');
  await drag({ x: originalBeds[1].x - 10, y: interior.y }, beyond, parcelSurface);
  await page.keyboard.up('Shift');
  await expect(bedToolbar).toContainText('2 Beete ausgewählt');
  await page.keyboard.press('Escape');
  await expect(bedToolbar).toHaveCount(0);
  await page.mouse.move(interior.x, interior.y);
  await page.mouse.down();
  await page.mouse.move(interior.x + 4, interior.y + 3, { steps: 2 });
  await page.mouse.up();
  await expect(dimensions).toBeVisible();
  expect(await parcelRect()).toEqual(parcel);
  expect(writes).toEqual([]);

  // Once selected, the parcel drags from its interior and takes its beds along exactly once.
  expect(await cursorAt(interior)).toBe('move');
  await drag(interior, { x: interior.x + 40, y: interior.y + 30 }, parcelSurface);
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ kind: 'field', ids: [field.id] });
  const moved = await parcelRect();
  const delta = { x: moved.x - parcel.x, y: moved.y - parcel.y };
  expect(Math.hypot(delta.x, delta.y)).toBeGreaterThan(20);
  for (const [index, rect] of (await bedRects()).entries()) {
    expect(Math.abs(rect.x - originalBeds[index].x - delta.x)).toBeLessThan(1);
    expect(Math.abs(rect.y - originalBeds[index].y - delta.y)).toBeLessThan(1);
  }
  // Escape while the Undo still reloads the parcel closes its measurements for good: once the
  // reload settles, the selection ends instead of reopening them (#2468). The parcel read is held
  // so the Escape lands inside that window every time.
  const fieldRead = (url: URL) => url.pathname === `/api/fields/${field.id}/`;
  let fieldReadStarted!: () => void;
  const fieldReadHeld = new Promise<void>(resolve => { fieldReadStarted = resolve; });
  let releaseFieldRead!: () => void;
  const fieldReadReleased = new Promise<void>(resolve => { releaseFieldRead = resolve; });
  const holdFieldRead = async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    fieldReadStarted();
    await fieldReadReleased;
    await route.fallback();
  };
  await page.route(fieldRead, holdFieldRead);
  const reverted = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  expect((await reverted).ok()).toBe(true);
  await fieldReadHeld;
  await page.keyboard.press('Escape');
  await expect(dimensions).toHaveCount(0);
  const fieldReadDone = page.waitForResponse(item => fieldRead(new URL(item.url())) && item.request().method() === 'GET');
  releaseFieldRead();
  await fieldReadDone;
  await page.unroute(fieldRead, holdFieldRead);
  await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await expect.poll(parcelRect).toEqual(parcel);
  await expect.poll(bedRects).toEqual(originalBeds);
  await page.waitForLoadState('networkidle');
  await expect(parcelTarget).toHaveAttribute('aria-pressed', 'false');
  await expect(dimensions).toHaveCount(0);
  await expect(parcelTarget).toBeFocused();

  // Unselected, the parcel still drags by its edge, and a bed drags itself.
  await drag(edge, { x: edge.x + 40, y: edge.y + 30 }, parcelSurface);
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ kind: 'field', ids: [field.id] });
  await expect.poll(async () => (await parcelRect()).x).not.toBe(parcel.x);
  await undo();
  await closeDimensions();
  const bedStart = center(originalBeds[0]);
  await drag(bedStart, { x: bedStart.x, y: bedStart.y + 40 }, new RegExp(`^bed-rect-${beds[0].id}$`));
  await expect.poll(() => writes.length).toBe(3);
  expect(writes[2]).toMatchObject({ kind: 'bed', ids: [beds[0].id] });
  await undo();

  // Space + drag from the interior pans the zoomed view instead of drawing a box or selecting.
  // A fresh view keeps the Undo selection restore above out of this check.
  await openGraphic(page, location.id);
  const editAreas = page.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  if (await editAreas.getAttribute('aria-pressed') !== 'true') await editAreas.click();
  await expect(editAreas).toHaveAttribute('aria-pressed', 'true');
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  await activateCanvasTool(page, 'Hineinzoomen');
  await activateCanvasTool(page, 'Hineinzoomen');
  await expect.poll(async () => (await parcelRect()).width).toBeGreaterThan(parcel.width * 1.2);
  const zoomed = await parcelRect();
  const canvas = (await page.locator('.konvajs-content').boundingBox())!;
  const press = { x: Math.max(zoomed.x, canvas.x) + 40, y: zoomed.y + zoomed.height / 2 };
  // Space belongs to the focused toolbar button until the workspace has the focus.
  await page.getByRole('region', { name: `Standort: ${LOCATION}`, exact: true }).focus();
  await page.keyboard.down('Space');
  await drag(press, { x: press.x + 30, y: press.y + 20 }, parcelSurface);
  await page.keyboard.up('Space');
  await expect.poll(async () => {
    const panned = await parcelRect();
    return [Math.round(panned.x - zoomed.x), Math.round(panned.y - zoomed.y)];
  }).toEqual([30, 20]);
  await expect(bedToolbar).toHaveCount(0);
  await expect(dimensions).toHaveCount(0);
  expect(writes).toHaveLength(3);
});
