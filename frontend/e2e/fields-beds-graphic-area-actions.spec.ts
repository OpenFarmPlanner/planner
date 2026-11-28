import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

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
