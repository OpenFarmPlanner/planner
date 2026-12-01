import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// Graphic edits the length and width of a location, parcel or bed with a live
// preview and one explicit save; a used area goes through the season
// preview/confirm dialog like the List (#1636).

test.use({ serviceWorkers: 'block' });

const LOCATION = 'Maßhof';

async function openGraphic(page: Page, locationId: number) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: LOCATION, exact: true }).click();
  await layouts;
  await page.waitForLoadState('networkidle');
}

const canvasRect = (page: Page, testId: string) => page.evaluate(id => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
    getAttr(name: string): unknown; getClientRect(): { x: number; y: number; width: number; height: number };
  }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  const rect = stage?.find('Rect').find(item => item.getAttr('data-testid') === id);
  return rect ? rect.getClientRect() : null;
}, testId);

async function openDimensions(page: Page, key: string, menuName: string) {
  await page.locator(`[data-graphical-object-target="${key}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: menuName }).getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
}

test('edits the dimensions of a parcel and a site with a live preview', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-dimensions', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  await openGraphic(page, location.id);

  await openDimensions(page, `field:${field.id}`, 'Bestandsparzelle');
  const panel = page.getByRole('region', { name: 'Abmessungen von „Bestandsparzelle“' });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('20');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('10');
  await expect(panel.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  const before = (await canvasRect(page, `field-rect-${field.id}`))!;
  // The default view runs the length across the screen; the preview follows before saving.
  await panel.getByRole('textbox', { name: 'Länge (m)' }).fill('22,5');
  // Two decimals of area are still saved: the area takes the List's one decimal.
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('10,1');
  await expect(panel.getByRole('status')).toHaveText('Fläche: 227,25 m²');
  await expect.poll(async () => (await canvasRect(page, `field-rect-${field.id}`))!.width / before.width)
    .toBeCloseTo(22.5 / 20, 1);
  await expect.poll(() => canvasRect(page, 'graphical-dimension-preview')).not.toBeNull();
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === `/api/fields/${field.id}/`
    && response.request().method() === 'PUT');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  expect((await saved).status()).toBe(200);
  await expect(panel).toBeHidden();
  await expect(page.getByText('Abmessungen von „Bestandsparzelle“ gespeichert.')).toBeVisible();
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 22.5, width_m: 10.1 });
  await expect(page.locator(`[data-graphical-object-target="field:${field.id}"]`)).toBeFocused();

  // A site without measurements gets them here, and with them its boundary.
  await openDimensions(page, `location:${location.id}`, LOCATION);
  const site = page.getByRole('region', { name: `Abmessungen von „${LOCATION}“` });
  await expect(site).toContainText('Noch keine Maße erfasst.');
  await expect.poll(() => canvasRect(page, `location-boundary-${location.id}`)).toBeNull();
  await site.getByRole('textbox', { name: 'Länge (m)' }).fill('40');
  await site.getByRole('textbox', { name: 'Breite (m)' }).fill('30');
  await expect.poll(() => canvasRect(page, `location-boundary-${location.id}`)).not.toBeNull();
  await site.getByRole('button', { name: 'Speichern' }).click();
  await expect(site).toBeHidden();
  expect(await apiRequest(page, 'GET', `/locations/${location.id}/`)).toMatchObject({ length_m: 40, width_m: 30 });

  // Escape first drops the unsaved values, then leaves; nothing is written (#1776).
  let writes = 0;
  page.on('request', item => { if (item.method() === 'PUT') writes += 1; });
  await openDimensions(page, `field:${field.id}`, 'Bestandsparzelle');
  const again = page.getByRole('region', { name: 'Abmessungen von „Bestandsparzelle“' });
  const width = (await canvasRect(page, `field-rect-${field.id}`))!.width;
  await again.getByRole('textbox', { name: 'Länge (m)' }).fill('30');
  await expect.poll(async () => (await canvasRect(page, `field-rect-${field.id}`))!.width).toBeGreaterThan(width);
  await again.getByRole('textbox', { name: 'Länge (m)' }).press('Escape');
  await expect(again.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('22,5');
  await expect.poll(async () => Math.abs((await canvasRect(page, `field-rect-${field.id}`))!.width - width)).toBeLessThan(1);
  await again.getByRole('textbox', { name: 'Länge (m)' }).press('Escape');
  await expect(again).toHaveCount(0);
  await expect(page.locator(`[data-graphical-object-target="field:${field.id}"]`)).toBeFocused();
  expect(writes).toBe(0);
});

test('a used bed changes its dimensions only through the season preview', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-dimensions-used', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Genutztes Beet', field: field.id, length_m: 10, width_m: 1,
  });
  await apiRequest(page, 'POST', '/planting-plans/', { bed: bed.id, season: season.id });
  await page.evaluate(id => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, season.id);
  await openGraphic(page, location.id);

  await openDimensions(page, `bed:${bed.id}`, 'Genutztes Beet');
  const panel = page.getByRole('region', { name: 'Abmessungen von „Genutztes Beet“' });
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('1,5');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Maße von „Genutztes Beet“ ändern' });
  await expect(dialog).toContainText('Neu: 10 × 1,5 m (15 m²)');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  // Cancelling the preview writes nothing and keeps the form for another try.
  await expect(panel.getByRole('alert')).toHaveText('Die Maße wurden nicht geändert.');
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ width_m: 1 });

  await panel.getByRole('button', { name: 'Speichern' }).click();
  await dialog.getByRole('radio', { name: 'Maße korrigieren' }).check();
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(panel).toBeHidden();
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 10, width_m: 1.5 });
});

test('undoes and redoes typed measurements as one step each (#1780)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-dimensions-undo', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Rückgängigparzelle', location: location.id, length_m: 20, width_m: 10,
  });
  await openGraphic(page, location.id);
  await openDimensions(page, `field:${field.id}`, 'Rückgängigparzelle');
  const panel = page.getByRole('region', { name: 'Abmessungen von „Rückgängigparzelle“' });
  const length = panel.getByRole('textbox', { name: 'Länge (m)' });
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  const undo = panel.getByRole('button', { name: 'Rückgängig' });
  await expect(undo).toHaveCount(0);

  // Two typed values: each field's typing burst is one step once the focus leaves the inputs.
  await length.fill('22');
  await length.press('Tab');
  await width.fill('12');
  await undo.focus();
  await expect(undo).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect(length).toHaveValue('22');
  await expect(width).toHaveValue('10');
  await undo.click();
  await expect(length).toHaveValue('20');
  await expect(undo).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect(length).toHaveValue('22');
  await panel.getByRole('button', { name: 'Wiederholen' }).click();
  await expect(width).toHaveValue('12');
  // A new value after an undo clears the redo branch.
  await page.keyboard.press('ControlOrMeta+Z');
  await width.fill('11');
  await length.focus();
  await expect(panel.getByRole('button', { name: 'Wiederholen' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Speichern' })).toBeEnabled();
});
