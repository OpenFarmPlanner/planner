import { expect, test, type Page } from '@playwright/test';
import { apiRequest, expectGraphicDisplayMode, loginWithDeterministicProject, selectGraphicDisplay } from './utils';

// Graphic is optional: the first visit says so once, List never does, and the
// former Growing areas layer is now the date-aware Crops view (#1582).

test.use({ serviceWorkers: 'block' });

const NOTE = 'Die grafische Planung ist optional.';

async function seed(page: Page) {
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hinweishof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Hinweisparzelle', location: location.id, length_m: 10, width_m: 6,
  });
  await apiRequest(page, 'POST', '/beds/', { name: 'Hinweisbeet', field: field.id, length_m: 5, width_m: 1.2 });
}

const optionalNote = (page: Page) => page.getByRole('note').filter({ hasText: NOTE });

test('shows the optional-planning note once on the first visit to Graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-optional-planning', { loginAsAdmin: true });
  await seed(page);
  await page.goto('/app/fields-beds');
  await expect(page.getByRole('button', { name: 'Liste', exact: true })).toBeVisible();
  await expect(page.getByText(NOTE)).toHaveCount(0);

  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await expect(optionalNote(page)).toContainText('Du kannst deinen gesamten Anbau auch ohne grafische Ansicht planen.');
  // Above the drawing area, never over the geometry, legend or navigation (#1778).
  const canvas = page.locator('.konvajs-content').first();
  const noteBox = (await optionalNote(page).boundingBox())!;
  const canvasBefore = (await canvas.boundingBox())!;
  expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(canvasBefore.y);
  await expect(optionalNote(page)).not.toBeFocused();
  // The gesture hint waits until this note is gone, so the two never stack.
  await expect(page.getByText(/Rechtsklick auf einen Standort/)).toHaveCount(0);

  // The Crops view follows the chosen date.
  await selectGraphicDisplay(page, 'Kulturen');
  await expect(page.getByRole('button', { name: /^Stichtag für Kulturen · / })).toBeVisible();
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect(page.getByRole('button', { name: /^Stichtag für Kulturen · / })).toHaveCount(0);

  await optionalNote(page).getByRole('button', { name: 'Schließen' }).focus();
  await page.keyboard.press('Enter');
  await expect(optionalNote(page)).toHaveCount(0);
  await expect(page.getByText(/Rechtsklick auf einen Standort/)).toBeVisible();
  // Closing it gives the drawing area its space back.
  await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThan(canvasBefore.height);

  await page.reload();
  await expectGraphicDisplayMode(page, 'Aufgaben');
  await expect(page.getByText(NOTE)).toHaveCount(0);
  await page.getByRole('button', { name: 'Liste', exact: true }).click();
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await expect(page.getByText(NOTE)).toHaveCount(0);
});

test('a saved Growing areas preference opens as Crops', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-planting-details', { loginAsAdmin: true });
  await seed(page);
  const user = await apiRequest<{ id: number }>(page, 'GET', '/auth/me/');
  await page.evaluate(id => localStorage.setItem(`growingAreas.graphic.displayMode:user:${id}`, 'areas'), user.id);
  await page.goto('/app/fields-beds');
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await expectGraphicDisplayMode(page, 'Kulturen');
  expect(await page.evaluate(id => localStorage.getItem(`growingAreas.graphic.displayMode:user:${id}`), user.id)).toBe('crops');
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('the note fits the canvas and closes with a tap', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'graphic-optional-planning-phone', { loginAsAdmin: true });
    await seed(page);
    await page.goto('/app/fields-beds');
    await page.getByRole('button', { name: 'Grafik', exact: true }).tap();
    const note = optionalNote(page);
    await expect(note).toBeVisible();
    const box = (await note.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    expect(box.y + box.height).toBeLessThanOrEqual((await page.locator('.konvajs-content').first().boundingBox())!.y);
    await test.info().attach('graphic-optional-planning-phone', {
      body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
    });
    // Short landscape keeps its little height for the canvas: the note waits, unread, for a taller view.
    await page.setViewportSize({ width: 800, height: 375 });
    await expect(note).toBeHidden();
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(note).toBeVisible();
    await note.getByRole('button', { name: 'Schließen' }).tap();
    await expect(note).toHaveCount(0);
    await expect(page.getByText(/gedrückt halten, um das Kontextmenü zu öffnen/)).toBeVisible();
  });
});
