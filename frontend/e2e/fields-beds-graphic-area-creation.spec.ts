import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// A parcel or bed is created in Graphic with exact dimensions, placed as a
// measured rectangle before an explicit save, and saved with its position (#1635).

test.use({ serviceWorkers: 'block' });

const LOCATION = 'Planungshof';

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
  const bedLayouts = await apiRequest<{ bed_layouts: Array<{ bed: number }> }>(page, 'GET', `/locations/${location.id}/layouts/`);
  expect(bedLayouts.bed_layouts.map(layout => layout.bed)).toContain(bed.id);

  // Escape discards a draft without writing anything.
  await page.locator(`[data-graphical-object-target="field:${existing.id}"]`).press('Shift+F10');
  await page.getByRole('menu', { name: 'Bestandsparzelle' }).getByRole('menuitem', { name: 'Beet hinzufügen' }).click();
  await page.getByRole('region', { name: 'Neues Beet' }).getByRole('textbox', { name: 'Name' }).press('Escape');
  await expect(page.getByRole('region', { name: 'Neues Beet' })).toHaveCount(0);
  await expect.poll(() => canvasRect(page, 'bed-rect--1')).toBeNull();
});
