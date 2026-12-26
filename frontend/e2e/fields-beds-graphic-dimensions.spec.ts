import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

// Graphic edits the length and width of a location, parcel or bed with a live
// preview and one explicit save; a used area goes through the season
// preview/confirm dialog like the List (#1636).

const LOCATION = 'Maßhof';

async function openGraphic(page: Page, locationId: number) {
  await page.goto('/app/fields-beds');
  const layouts = page.waitForResponse(response => response.url().endsWith(`/locations/${locationId}/layouts/`));
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: LOCATION, exact: true }).click();
  await layouts;
  await page.waitForLoadState('networkidle');
  await toggleGraphicEdit(page);
}

const canvasRect = (page: Page, testId: string) => page.evaluate(id => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
    getAttr(name: string): unknown; getClientRect(): { x: number; y: number; width: number; height: number };
  }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  const rect = stage?.find('Rect').find(item => item.getAttr('data-testid') === id);
  return rect ? rect.getClientRect() : null;
}, testId);

async function openDimensions(page: Page, key: string, menuName: string) {
  const edit = page.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await toggleGraphicEdit(page);
  await page.locator(`[data-graphical-object-target="${key}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: menuName }).getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
  const panel = page.getByRole('region', { name: `Abmessungen von „${menuName}“` });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toBeFocused();
}

test('edits the dimensions of a parcel and a site with a live preview', async ({ page, request, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-dimensions', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: LOCATION });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Bestandsparzelle', location: location.id, length_m: 20, width_m: 10, notes: 'Bestand',
  });
  await openGraphic(page, location.id);
  const secondTab = await context.newPage();
  await secondTab.setViewportSize({ width: 1440, height: 900 });
  await secondTab.goto('/app/fields-beds');
  await openPlanningDestination(secondTab, 'graphic-planning');
  await secondTab.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await secondTab.getByRole('option', { name: LOCATION, exact: true }).click();
  await toggleGraphicEdit(secondTab);
  await openDimensions(secondTab, `field:${field.id}`, 'Bestandsparzelle');
  const stalePanel = secondTab.getByRole('region', { name: 'Abmessungen von „Bestandsparzelle“' });
  await stalePanel.getByRole('textbox', { name: 'Breite (m)' }).fill('10,2');

  await page.bringToFront();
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
    && response.request().method() === 'PATCH');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  expect((await saved).status()).toBe(200);
  await expect(panel).toBeHidden();
  // The toolbar's save status confirms the write instead of a success toast (#1993).
  await expect(page.getByTestId('graphical-save-status')).toHaveAttribute('data-status', 'saved');
  await expect(page.getByText('Abmessungen von „Bestandsparzelle“ gespeichert.')).toHaveCount(0);
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 22.5, width_m: 10.1 });
  await expect(page.locator(`[data-graphical-object-target="field:${field.id}"]`)).toBeFocused();

  await apiRequest(page, 'PATCH', `/fields/${field.id}/`, { notes: 'Ergänzte Notiz' });
  const rejected = secondTab.waitForResponse(response => new URL(response.url()).pathname === `/api/fields/${field.id}/`
    && response.request().method() === 'PATCH');
  const unintendedWrites: string[] = [];
  secondTab.on('request', item => {
    if (item.method() === 'PUT' && new URL(item.url()).pathname.endsWith('/layouts/')) unintendedWrites.push(item.url());
  });
  await secondTab.bringToFront();
  await stalePanel.getByRole('button', { name: 'Speichern' }).click();
  const conflict = await rejected;
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toMatchObject({ conflict: { subject: 'field', actor: 'self' } });
  await expect(stalePanel.getByRole('alert')).toContainText('Die Parzelle wurde über dein Benutzerkonto geändert');
  await expect(stalePanel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('10,2');
  await expect(stalePanel.getByRole('button', { name: 'Speichern' })).toBeDisabled();
  await expect(secondTab.getByTestId('graphical-save-status')).toHaveAttribute('data-status', 'failed');
  expect(unintendedWrites).toEqual([]);
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({
    length_m: 22.5, width_m: 10.1, notes: 'Ergänzte Notiz',
  });
  await stalePanel.getByRole('button', { name: 'Aktuelle Maße prüfen' }).click();
  await expect(stalePanel).toContainText('Gespeichert sind 22,5 × 10,1 m.');
  await expect(stalePanel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('22,5');
  await expect(stalePanel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('10,2');
  await stalePanel.getByRole('button', { name: 'Speichern' }).click();
  await expect(stalePanel).toBeHidden();
  await secondTab.reload();
  expect(await apiRequest(secondTab, 'GET', `/fields/${field.id}/`)).toMatchObject({
    length_m: 22.5, width_m: 10.2, area_sqm: '229.5', notes: 'Ergänzte Notiz',
  });

  // A site without measurements gets them here, and with them its boundary.
  await page.bringToFront();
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
  page.on('request', item => { if (['PUT', 'PATCH'].includes(item.method())) writes += 1; });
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

test('explicit Graphic correction previews consequences and preserves a stale draft', async ({ page, request }) => {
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
  await page.waitForLoadState('networkidle');
  await page.evaluate(id => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, season.id);
  await expect.poll(() => page.evaluate(() => (
    localStorage.getItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`)
  ))).toBe(String(season.id));
  await openGraphic(page, location.id);

  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Falsche Maße berichtigen' }).click();
  const panel = page.getByRole('region', { name: 'Falsche Maße berichtigen' });
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toBeFocused();
  await panel.getByRole('textbox', { name: 'Breite (m)' }).fill('1,5');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('1,5');
  await panel.getByRole('button', { name: 'Speichern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Falsche Maße berichtigen' });
  await expect(dialog).toContainText('Neu: 10 × 1,5 m (15 m²)');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  // Cancelling the preview writes nothing and keeps the form for another try.
  await expect(panel.getByRole('alert')).toHaveText('Die Maße wurden nicht geändert.');
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ width_m: 1 });

  await panel.getByRole('button', { name: 'Speichern' }).click();
  await expect(dialog.getByRole('button', { name: 'Maße speichern' })).toBeEnabled();
  const savedBed = await apiRequest<{ geometry: { version_id: number; revision: number } }>(
    page, 'GET', `/beds/${bed.id}/`,
  );
  const otherPreview = await apiRequest<{ token: string }>(page, 'POST', '/growing-area-geometry/preview/', {
    kind: 'bed', id: bed.id, action: 'correction', length_m: 11,
    version_id: savedBed.geometry.version_id, revision: savedBed.geometry.revision,
  });
  await apiRequest(page, 'POST', '/growing-area-geometry/confirm/', {
    token: otherPreview.token, request_id: crypto.randomUUID(),
  });
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.getByRole('button', { name: 'Aktuelle Maße prüfen' })).toBeVisible();
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 11, width_m: 1 });
  await panel.getByRole('button', { name: 'Aktuelle Maße prüfen' }).click();
  await expect(panel.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('11');
  await expect(panel.getByRole('textbox', { name: 'Breite (m)' })).toHaveValue('1,5');
  await expect(panel.getByRole('button', { name: 'Speichern' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Speichern' }).click();
  await dialog.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(panel).toBeHidden();
  expect(await apiRequest(page, 'GET', `/beds/${bed.id}/`)).toMatchObject({ length_m: 11, width_m: 1.5 });
});

test('corrects a partial parcel measurement without filling in the missing side', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-correct-partial-measurement', { loginAsAdmin: true });
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: LOCATION, length_m: 25, width_m: 10,
  });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Teilweise vermessen', location: site.id, length_m: 9,
  });
  await openGraphic(page, site.id);
  await page.locator(`[data-graphical-object-target="field:${parcel.id}"]`).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Falsche Maße berichtigen' }).click();
  const panel = page.getByRole('region', { name: 'Falsche Maße berichtigen' });
  const length = panel.getByRole('textbox', { name: 'Länge (m)' });
  await expect(length).toBeFocused();
  await length.fill('10');
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  const save = panel.getByRole('button', { name: 'Speichern', exact: true });
  await expect(width).toHaveValue('');
  await width.fill('ungültig');
  await expect(save).toBeEnabled();
  let invalidDimensionWrites = 0;
  const trackDimensionWrite = (req: { method(): string; url(): string }) => {
    if (['PATCH', 'POST', 'PUT'].includes(req.method()) && new URL(req.url()).pathname.includes('/api/')) {
      invalidDimensionWrites += 1;
    }
  };
  page.on('request', trackDimensionWrite);
  await save.click();
  await expect(width).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByText('Muss größer als 0 sein.')).toBeVisible();
  await expect(width).toBeFocused();
  await expect(width).toHaveValue('ungültig');
  expect(invalidDimensionWrites).toBe(0);
  page.off('request', trackDimensionWrite);
  await panel.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(width).toHaveValue('');
  await expect(width).toHaveAttribute('aria-invalid', 'false');
  await panel.getByRole('button', { name: 'Wiederholen' }).click();
  await expect(save).toBeEnabled();
  await save.click();
  const correction = page.getByRole('dialog', { name: 'Falsche Maße berichtigen' });
  await correction.getByRole('button', { name: 'Maße speichern' }).click();
  await expect(correction).toHaveCount(0);
  expect(await apiRequest(page, 'GET', `/fields/${parcel.id}/`)).toMatchObject({
    length_m: 10, width_m: null, area_sqm: null, geometry: { measurement_basis: 'unknown' },
  });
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
  const list = page.locator('a[href="/app/fields-beds"][aria-label]:not([tabindex="-1"])');
  const graphic = page.getByRole('link', { name: 'Anbauplanung · Grafik' });
  const edit = page.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  const planning = page.getByRole('button', { name: 'Anbauplanung', exact: true });
  const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
  await expect(undo).toHaveCount(0);

  await list.click();
  await expect(list).toHaveAttribute('aria-current', 'page');
  await expect(discard).toHaveCount(0);
  await page.keyboard.press('g');
  await expect(graphic).toHaveAttribute('aria-current', 'page');
  await openDimensions(page, `field:${field.id}`, 'Rückgängigparzelle');

  await length.fill('17,5');
  await planning.click();
  await expect(discard).toBeVisible();
  await discard.getByRole('button', { name: 'Weiter bearbeiten' }).click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  await expect(length).toHaveValue('17,5');
  await list.click();
  await expect(discard.getByRole('button', { name: 'Weiter bearbeiten' })).toBeFocused();
  await discard.getByRole('button', { name: 'Weiter bearbeiten' }).press('Enter');
  await expect(discard).toBeHidden();
  await expect(length).toHaveValue('17,5');
  await expect(panel.getByRole('status')).toHaveText('Fläche: 175 m²');
  await list.focus();
  await page.keyboard.press('l');
  await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(list).toHaveAttribute('aria-current', 'page');
  await expect(panel).toHaveCount(0);
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ length_m: 20, width_m: 10 });
  await graphic.click();
  await openDimensions(page, `field:${field.id}`, 'Rückgängigparzelle');
  await expect(length).toHaveValue('20');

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
  await panel.getByRole('button', { name: 'Abbrechen' }).click();
  await list.click();
  await expect(list).toHaveAttribute('aria-current', 'page');
  await expect(discard).toHaveCount(0);
});
