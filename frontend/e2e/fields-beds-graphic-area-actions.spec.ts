import { expect, test, type Page } from '@playwright/test';
import { apiRequest, canvasInteractionPoint, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

// Graphic's parcel and bed menus offer the List's actions from one shared
// definition (#1637); creation keeps the user in Graphic.

test.use({ serviceWorkers: 'block' });

const LOCATION = 'Aktionshof';
const PARCEL = 'Aktionsparzelle';

async function openGraphic(page: Page, locationId: number) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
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
  await parcelTarget.press('Shift+F10');
  const parcelMenu = await menuLabels(page, PARCEL);
  expect(parcelMenu[0]).toBe('Parzellendetails');
  expect(parcelMenu).toContain('Auf Auswahl zoomen');
  expect(parcelMenu.indexOf('Mehrere Beete anlegen')).toBeGreaterThan(parcelMenu.indexOf('Auf Auswahl zoomen'));
  // List-only clipboard actions stay in the List.
  expect(parcelMenu.join(' ')).not.toMatch(/Zeile kopieren|Tabelle kopieren/);
  await page.keyboard.press('Escape');
  await expect(parcelTarget).toBeFocused();

  const bedTarget = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await bedTarget.press('Shift+F10');
  const bedMenu = await menuLabels(page, 'Aktionsbeet');
  expect(bedMenu.slice(0, 2)).toEqual(['Beetdetails', 'Auf Auswahl zoomen']);
  await page.keyboard.press('Escape');

  const url = page.url();
  await parcelTarget.press('Shift+F10');
  await page.getByRole('menu', { name: PARCEL }).getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();
  const dialog = page.getByRole('dialog', { name: `Mehrere Beete anlegen in ${PARCEL}` });
  await dialog.getByRole('spinbutton', { name: 'Anzahl Beete' }).fill('2');
  await dialog.getByRole('button', { name: '2 Beete anlegen' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('[data-graphical-object-target^="bed:"]')).toHaveCount(3);
  expect(page.url()).toBe(url);
  await expect(page.getByRole('region', { name: `Standort: ${LOCATION}`, exact: true })).toBeVisible();
  const beds = await apiRequest<{ results: Array<{ field: number }> }>(page, 'GET', `/beds/?field=${field.id}`);
  expect(beds.results.filter(item => item.field === field.id)).toHaveLength(3);
});

test('removes an unused bed with Delete and undoes it, and retires a used bed from the season', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-removal', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const current = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const later = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year + 1}-01-01`, end_date: `${year + 1}-12-31`,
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
  await apiRequest(page, 'POST', '/planting-plans/', { bed: used.id, season: current.id });
  await page.goto('/app/fields-beds');
  await page.evaluate((id) => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, later.id);
  await openGraphic(page, location.id);

  const unusedTarget = page.locator(`[data-graphical-object-target="bed:${unused.id}"]`);
  await unusedTarget.press('Delete');
  const removal = page.getByRole('dialog', { name: '„Leeres Beet“ entfernen?' });
  await expect(removal).toContainText('Leeres Beet · wird gelöscht');
  await removal.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(removal).toBeHidden();
  await expect(unusedTarget).toHaveCount(0);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByText('Entfernen rückgängig gemacht.')).toBeVisible();
  await expect(unusedTarget).toHaveCount(1);

  const usedTarget = page.locator(`[data-graphical-object-target="bed:${used.id}"]`);
  await usedTarget.press('Shift+F10');
  await page.getByRole('menu', { name: 'Genutztes Beet' }).getByRole('menuitem', { name: 'Löschen' }).click();
  const retirement = page.getByRole('dialog', { name: '„Genutztes Beet“ entfernen?' });
  await expect(retirement).toContainText(`Genutztes Beet · wird ab 1.1.${year + 1} stillgelegt`);
  await retirement.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(retirement).toBeHidden();
  await expect(page.getByText(`Genutztes Beet ab Saison ${year + 1} stillgelegt`)).toBeVisible();
  const saved = await apiRequest<{ id: number }>(page, 'GET', `/beds/${used.id}/`);
  expect(saved.id).toBe(used.id);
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
  const target = (id: number, kind = 'bed') => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  await target(beds[0].id).press('Shift+Enter');
  await target(beds[1].id).press('Shift+Enter');
  // A parcel would make the batch ambiguous; it is not added.
  await target(field.id, 'field').press('Shift+Enter');
  const bar = page.getByTestId('graphical-area-selection');
  await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');
  await expect(target(beds[0].id)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('graphical-object-preview')).toHaveCount(0);

  await bar.getByRole('button', { name: 'Flächen entfernen' }).click();
  const removal = page.getByRole('dialog', { name: '2 Anbauflächen entfernen?' });
  await expect(removal.getByRole('listitem')).toHaveCount(2);
  await removal.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(removal).toBeHidden();
  await expect(page.getByText('2 Anbauflächen entfernt.')).toBeVisible();
  await expect(target(beds[0].id)).toHaveCount(0);
  await expect(target(beds[1].id)).toHaveCount(0);
  await expect(target(beds[2].id)).toHaveCount(1);
  await expect(bar).toHaveCount(0);

  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(target(beds[0].id)).toHaveCount(1);
  await expect(target(beds[1].id)).toHaveCount(1);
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
  const target = (id: number) => page.locator(`[data-graphical-object-target="bed:${id}"]`);
  await target(removed.id).press('Delete');
  const dialog = page.getByRole('dialog', { name: '„Kurzes Beet“ entfernen?' });
  await dialog.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await expect(target(removed.id)).toHaveCount(0);
  const snackbarUndo = page.getByRole('button', { name: 'Rückgängig' });
  await expect(snackbarUndo).toBeVisible();

  const reverts: string[] = [];
  page.on('request', item => { if (item.url().includes('/history/batch/')) reverts.push(item.url()); });
  await target(kept.id).focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(page.getByText('Gespeicherte Änderung rückgängig gemacht.')).toBeVisible();
  await expect(target(removed.id)).toHaveCount(1);
  // The confirmation replaces the removal's snackbar, so its Undo cannot revert a second time.
  await expect(snackbarUndo).toHaveCount(0);
  expect(reverts).toHaveLength(1);
  // Nothing saved is left to undo, and saved changes are never redone.
  await page.keyboard.press('ControlOrMeta+Z');
  await page.keyboard.press('ControlOrMeta+Y');
  expect(reverts).toHaveLength(1);
  await expect(target(removed.id)).toHaveCount(1);
});

test('adds beds with Ctrl+click and selects all beds of the kind with Ctrl+A', async ({ page, request }) => {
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
  const target = (id: number, kind = 'bed') => page.locator(`[data-graphical-object-target="${kind}:${id}"]`);
  const bar = page.getByTestId('graphical-area-selection');

  // Ctrl/Cmd+click on the canvas adds and removes, like Shift+click.
  const ctrlClick = async (id: number) => {
    const point = await canvasInteractionPoint(page, `bed-rect-${id}`);
    await page.keyboard.down('ControlOrMeta');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('ControlOrMeta');
  };
  await ctrlClick(beds[0].id);
  await expect(bar.getByRole('status')).toHaveText('1 Anbaufläche ausgewählt');
  await ctrlClick(beds[1].id);
  await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');
  await ctrlClick(beds[1].id);
  await expect(bar.getByRole('status')).toHaveText('1 Anbaufläche ausgewählt');

  // All beds of the active location, never the parcel or location.
  await target(beds[0].id).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await expect(bar.getByRole('status')).toHaveText('3 Anbauflächen ausgewählt');
  for (const bed of beds) await expect(target(bed.id)).toHaveAttribute('aria-pressed', 'true');
  await expect(target(field.id, 'field')).not.toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);

  // Outside the canvas the browser's own select-all stays.
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).focus();
  await page.keyboard.press('ControlOrMeta+A');
  await expect(bar).toHaveCount(0);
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
  await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');

  const batch = page.waitForResponse(response => response.url().endsWith('/beds/bulk-create/')
    && response.request().method() === 'POST');
  await target(beds[0].id).focus();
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
  await target(beds[2].id).press('Enter');
  await expect(page.getByTestId('graphical-object-preview')).toBeVisible();
  await target(beds[2].id).focus();
  await page.keyboard.press('ControlOrMeta+D');
  await expect(page.getByText('„Beet Süd 2“ angelegt und auf einem freien Platz angeordnet.')).toBeVisible();
});

test('selects beds with Shift+drag outside Edit graphic for the area selection', async ({ page, request }) => {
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
  await expect(bar.getByRole('status')).toHaveText('2 Anbauflächen ausgewählt');
  await expect(page.locator(`[data-graphical-object-target="field:${field.id}"]`)).not.toHaveAttribute('aria-pressed', 'true');
});

test('moves several beds together with the arrow keys in Edit graphic and saves them at once', async ({ page, request }) => {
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
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const shiftClick = async (id: number) => {
    const point = await canvasInteractionPoint(page, `bed-rect-${id}`);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  };
  const position = (id: number) => canvasInteractionPoint(page, `bed-rect-${id}`);
  await shiftClick(beds[0].id);
  await shiftClick(beds[1].id);
  const toolbar = page.getByRole('region', { name: 'Beete verschieben' });
  await expect(toolbar).toContainText('2 Beete verschieben');
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  const before = [await position(beds[0].id), await position(beds[1].id), await position(beds[2].id)];

  for (let step = 0; step < 3; step += 1) await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await position(beds[0].id)).x - before[0].x).toBeGreaterThan(1);
  const after = [await position(beds[0].id), await position(beds[1].id), await position(beds[2].id)];
  // One common delta: relative offsets stay, the unselected bed stays.
  expect(Math.abs((after[0].x - before[0].x) - (after[1].x - before[1].x))).toBeLessThan(0.5);
  expect(Math.abs(after[0].y - before[0].y)).toBeLessThan(0.5);
  expect(Math.abs(after[2].x - before[2].x)).toBeLessThan(0.5);

  // Dragging one selected bed moves the whole selection by the same delta.
  // Unrounded drawn positions: the pointer targets are rounded to whole pixels.
  const drawn = () => Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`)));
  // Ctrl/⌘+Z undoes one arrow step, Ctrl/⌘+Shift+Z and the toolbar redo it (#1780).
  const stepped = (await drawn())[0].x;
  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(async () => (await drawn())[0].x).toBeLessThan(stepped - 0.5);
  const undone = (await drawn())[0].x;
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(async () => Math.abs((await drawn())[0].x - stepped)).toBeLessThan(0.5);
  await toolbar.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => Math.abs((await drawn())[0].x - undone)).toBeLessThan(0.5);
  await toolbar.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => Math.abs((await drawn())[0].x - stepped)).toBeLessThan(0.5);
  await expect(toolbar.getByRole('button', { name: 'Wiederholen' })).toBeDisabled();
  const beforeDrag = await drawn();
  const grip = await position(beds[0].id);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x, grip.y + 40, { steps: 6 });
  await page.mouse.up();
  const dragged = await drawn();
  expect(dragged[0].y - beforeDrag[0].y).toBeGreaterThan(10);
  expect(Math.abs((dragged[0].y - beforeDrag[0].y) - (dragged[1].y - beforeDrag[1].y))).toBeLessThan(0.5);
  expect(Math.abs(dragged[2].y - beforeDrag[2].y)).toBeLessThan(0.5);

  const saved = page.waitForResponse(response => response.url().endsWith(`/locations/${location.id}/layouts/`)
    && response.request().method() === 'PUT');
  await toolbar.getByRole('button', { name: 'Speichern' }).click();
  const body = (await saved).request().postDataJSON() as { bed_layouts: { bed: number }[] };
  expect(body.bed_layouts.map(entry => entry.bed).sort()).toEqual([beds[0].id, beds[1].id].sort());
  await expect(page.getByText('2 Beete verschoben.')).toBeVisible();
  await expect(toolbar).toHaveCount(0);

  // Escape drops a draft without writing anything.
  const third = await position(beds[2].id);
  await shiftClick(beds[2].id);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => Math.abs((await position(beds[2].id)).x - third.x)).toBeGreaterThan(1);
  await page.keyboard.press('Escape');
  await expect(toolbar).toHaveCount(0);
  await expect.poll(async () => Math.abs((await position(beds[2].id)).x - third.x)).toBeLessThan(0.5);

  // A plain click while the draft has moved keeps the draft and its toolbar.
  await shiftClick(beds[2].id);
  await page.keyboard.press('ArrowLeft');
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toBeEnabled();
  const other = await position(beds[0].id);
  await page.mouse.click(other.x, other.y);
  await expect(toolbar).toContainText('1 Beet verschieben');
  await expect(toolbar.getByRole('button', { name: 'Speichern' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(toolbar).toHaveCount(0);
});

test('moves several parcels together in Edit graphic and saves them at once', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-move-parcels', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const parcels = [];
  for (const name of ['Parzelle West', 'Parzelle Ost', 'Parzelle Rand']) {
    parcels.push(await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name, location: location.id, length_m: 10, width_m: 6,
    }));
  }
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  const position = (id: number) => canvasInteractionPoint(page, `field-rect-${id}`);
  const shiftClick = async (id: number) => {
    const point = await position(id);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  };
  await shiftClick(parcels[0].id);
  await shiftClick(parcels[1].id);
  const toolbar = page.getByRole('region', { name: 'Parzellen verschieben' });
  await expect(toolbar).toContainText('2 Parzellen verschieben');
  const before = [await position(parcels[0].id), await position(parcels[1].id), await position(parcels[2].id)];

  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(async () => (await position(parcels[0].id)).y - before[0].y).toBeGreaterThan(1);
  const after = [await position(parcels[0].id), await position(parcels[1].id), await position(parcels[2].id)];
  expect(Math.abs((after[0].y - before[0].y) - (after[1].y - before[1].y))).toBeLessThan(0.5);
  expect(Math.abs(after[2].y - before[2].y)).toBeLessThan(0.5);

  const saved = page.waitForResponse(response => response.url().endsWith(`/locations/${location.id}/layouts/`)
    && response.request().method() === 'PUT');
  await toolbar.getByRole('button', { name: 'Speichern' }).click();
  const body = (await saved).request().postDataJSON() as { field_layouts: { field: number }[]; bed_layouts: unknown[] };
  expect(body.field_layouts.map(entry => entry.field).sort()).toEqual([parcels[0].id, parcels[1].id].sort());
  expect(body.bed_layouts).toEqual([]);
  await expect(page.getByText('2 Parzellen verschoben.')).toBeVisible();
  await expect(toolbar).toHaveCount(0);
});

/** The drawn rectangle of a canvas node in page coordinates. */
async function screenRect(page: Page, testId: string) {
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva?: { stages: import('konva/lib/Stage').Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const node = stage?.findOne((item: { getAttr: (name: string) => unknown }) => item.getAttr('data-testid') === id);
    if (!stage || !node) throw new Error(`No canvas node ${id}`);
    const rect = node.getClientRect();
    const container = stage.container().getBoundingClientRect();
    return { x: container.x + rect.x, y: container.y + rect.y, width: rect.width, height: rect.height };
  }, testId);
}

test('selects beds or whole parcels with a selection box in Edit graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-selection-box', { loginAsAdmin: true });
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
  await canvasInteractionPoint(page, `bed-rect-${beds[0].id}`);
  const rects = (await Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`))))
    .sort((a, b) => a.y - b.y);
  const left = Math.min(...rects.map(rect => rect.x)) - 8;
  const right = Math.max(...rects.map(rect => rect.x + rect.width)) + 8;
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

  // The tool box picks the two fully contained beds and writes nothing.
  await page.getByRole('button', { name: 'Weitere Grafikwerkzeuge' }).click();
  await page.getByRole('menuitem', { name: 'Mit Rahmen auswählen' }).click();
  await drag({ x: left, y: rects[0].y - 8 }, { x: right, y: (rects[1].y + rects[1].height + rects[2].y) / 2 });
  const bedToolbar = page.getByRole('region', { name: 'Beete verschieben' });
  await expect(bedToolbar).toContainText('2 Beete verschieben');
  await page.keyboard.press('Escape');
  await expect(bedToolbar).toHaveCount(0);

  // Shift+drag from empty canvas space around the whole parcel picks the parcel, not its beds.
  const parcel = await screenRect(page, `field-rect-${field.id}`);
  await page.keyboard.down('Shift');
  await drag({ x: parcel.x - 12, y: parcel.y - 12 },
    { x: parcel.x + parcel.width + 12, y: parcel.y + parcel.height + 12 });
  await page.keyboard.up('Shift');
  await expect(page.getByRole('region', { name: 'Parzellen verschieben' })).toContainText('1 Parzelle verschieben');
  expect(writes).toEqual([]);
});

test.describe('moving several areas on touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } });

  test('starts a move selection from the size toolbar and adds beds by tapping', async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, 'graphic-area-move-touch', { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: PARCEL, location: location.id, length_m: 20, width_m: 10,
    });
    const beds = [];
    for (const name of ['Beet Nord', 'Beet Mitte']) {
      beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
        name, field: field.id, length_m: 5, width_m: 1.2,
      }));
    }
    await openGraphic(page, location.id);
    await toggleGraphicEdit(page, 'touch');
    const tap = async (id: number) => {
      const point = await canvasInteractionPoint(page, `bed-rect-${id}`);
      await page.touchscreen.tap(point.x, point.y);
    };
    await tap(beds[0].id);
    const sizes = page.getByTestId('graphical-area-dimensions');
    await sizes.getByRole('button', { name: 'Mehrere verschieben' }).tap();
    await expect(sizes).toHaveCount(0);
    const toolbar = page.getByRole('region', { name: 'Beete verschieben' });
    await expect(toolbar).toContainText('1 Beet verschieben');
    await page.screenshot({ path: testInfo.outputPath('move-several-touch.png'), animations: 'disabled' });
    await tap(beds[1].id);
    await expect(toolbar).toContainText('2 Beete verschieben');
    await tap(beds[1].id);
    await expect(toolbar).toContainText('1 Beet verschieben');
    await toolbar.getByRole('button', { name: 'Abbrechen' }).tap();
    await expect(toolbar).toHaveCount(0);
  });
});

test('aligns and distributes beds of unequal sizes in Edit graphic and saves them at once (#1781)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-area-arrange', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: PARCEL, location: location.id, length_m: 20, width_m: 10,
  });
  const beds = [];
  for (const [name, length] of [['Beet Kurz', 3], ['Beet Mittel', 5], ['Beet Lang', 7]] as const) {
    beds.push(await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, length_m: length, width_m: 1.2,
    }));
  }
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  for (const bed of beds) {
    const point = await canvasInteractionPoint(page, `bed-rect-${bed.id}`);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  }
  const toolbar = page.getByRole('region', { name: 'Beete verschieben' });
  await expect(toolbar).toContainText('3 Beete verschieben');
  const drawn = () => Promise.all(beds.map(bed => screenRect(page, `bed-rect-${bed.id}`)));

  await toolbar.getByRole('button', { name: 'Ausrichten und verteilen' }).click();
  await page.getByRole('menuitem', { name: 'Links ausrichten' }).click();
  await expect.poll(async () => {
    const rects = await drawn();
    return Math.max(...rects.map(rect => rect.x)) - Math.min(...rects.map(rect => rect.x));
  }).toBeLessThan(0.5);

  // Distributing shows the equal gap in metres before it is applied, and keeps the outer extent.
  const before = await drawn();
  await toolbar.getByRole('button', { name: 'Ausrichten und verteilen' }).click();
  await expect(page.getByRole('menuitem', { name: /^Senkrecht gleich verteilen \(\d+(,\d+)? m Abstand\)$/ })).toBeVisible();
  await page.getByRole('menuitem', { name: /^Senkrecht gleich verteilen/ }).click();
  await expect.poll(async () => {
    const rects = (await drawn()).sort((a, b) => a.y - b.y);
    const gaps = [rects[1].y - rects[0].y - rects[0].height, rects[2].y - rects[1].y - rects[1].height];
    return Math.abs(gaps[0] - gaps[1]);
  }).toBeLessThan(0.5);
  const after = await drawn();
  expect(Math.min(...after.map(rect => rect.y))).toBeCloseTo(Math.min(...before.map(rect => rect.y)), 0);
  expect(Math.max(...after.map(rect => rect.y + rect.height)))
    .toBeCloseTo(Math.max(...before.map(rect => rect.y + rect.height)), 0);

  const saved = page.waitForResponse(response => response.url().endsWith(`/locations/${location.id}/layouts/`)
    && response.request().method() === 'PUT');
  await toolbar.getByRole('button', { name: 'Speichern' }).click();
  const body = (await saved).request().postDataJSON() as { bed_layouts: { bed: number }[] };
  expect(body.bed_layouts.map(entry => entry.bed).sort()).toEqual(beds.map(bed => bed.id).sort());
  await expect(page.getByText('3 Beete verschoben.')).toBeVisible();

  // Saving and rebuilding the geometry must preserve the aligned edges and equal gaps.
  await page.reload();
  await expect(page.locator(`[data-graphical-object-target="bed:${beds[0].id}"]`)).toBeAttached();
  await expect.poll(async () => {
    const rects = (await drawn()).sort((a, b) => a.y - b.y);
    const xs = rects.map(rect => rect.x);
    const gaps = [rects[1].y - rects[0].y - rects[0].height, rects[2].y - rects[1].y - rects[1].height];
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.abs(gaps[0] - gaps[1]));
  }).toBeLessThan(0.5);
});

test('shows no metric gap for schematic parcels', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-schematic-arrangement', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const parcels = [];
  for (const name of ['Nord', 'Mitte', 'Süd']) {
    parcels.push(await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name, location: location.id }));
  }
  await openGraphic(page, location.id);
  await toggleGraphicEdit(page);
  for (const parcel of parcels) {
    const point = await canvasInteractionPoint(page, `field-rect-${parcel.id}`);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  }
  await page.getByRole('button', { name: 'Ausrichten und verteilen' }).click();
  const menu = page.getByRole('menu', { name: 'Ausrichten und verteilen' });
  await expect(menu.getByRole('menuitem', { name: 'Waagrecht gleich verteilen', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Senkrecht gleich verteilen', exact: true })).toBeVisible();
});

test('creates a planting plan for the exact bed from its Graphic menu without leaving Graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-plan-create', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Grafiksalat', cultivation_types: ['direct_sowing'], cultivation_type: 'direct_sowing',
    growth_duration_days: 50, harvest_duration_days: 10,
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
  const dialog = page.getByRole('dialog', { name: 'Pflanzen hinzufügen' });
  await expect(dialog.getByRole('combobox').filter({ hasText: 'Planbeet' })).toBeVisible();
  await dialog.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'Grafiksalat' }).click();
  await dialog.getByRole('combobox').filter({ hasText: /Anzucht|Vorkultur/ }).click();
  await page.getByRole('option', { name: /Direktsaat/ }).click();
  await dialog.getByRole('textbox', { name: 'Pflanztermin', exact: true }).fill(`15.5.${year}`);
  await dialog.getByRole('textbox', { name: /Fläche/ }).first().fill('2');
  const created = page.waitForResponse(response => (
    new URL(response.url()).pathname === '/api/planting-plans/' && response.request().method() === 'POST'
  ));
  await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
  expect((await created).status()).toBe(201);
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Anbauplan für „Planbeet“ angelegt.')).toBeVisible();
  expect(page.url()).toBe(url);
  const plans = await apiRequest<{ results: Array<{ bed: number; crop: number }> }>(
    page, 'GET', `/planting-plans/?bed=${bed.id}`,
  );
  expect(plans.results).toEqual([expect.objectContaining({ bed: bed.id, crop: crop.id })]);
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
  const url = page.url();
  const box = async (key: string) => (await page.locator(`[data-graphical-object-target="${key}"]`).boundingBox())!;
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
  await expect(page.getByTestId('graphical-object-preview')).toHaveAccessibleName('Vorlagebeet 2');
  expect(overlaps(await box(`bed:${copy.id}`), await box(`bed:${bed.id}`))).toBe(false);

  await page.keyboard.press('Escape');
  await page.locator(`[data-graphical-object-target="field:${field.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: PARCEL }).getByRole('menuitem', { name: 'Parzelle duplizieren' }).click();
  const dialog = page.getByRole('dialog', { name: 'Parzelle duplizieren' });
  await dialog.getByRole('button', { name: 'Duplizieren' }).click();
  await expect(dialog).toBeHidden();
  const fields = await apiRequest<{ results: Array<{ id: number; name: string; location: number }> }>(page, 'GET', '/fields/');
  const parcelCopy = fields.results.find(item => item.location === location.id && item.id !== field.id)!;
  await expect(page.getByTestId('graphical-object-preview')).toHaveAccessibleName(parcelCopy.name);
  expect(overlaps(await box(`field:${parcelCopy.id}`), await box(`field:${field.id}`))).toBe(false);
  expect(page.url()).toBe(url);
});
