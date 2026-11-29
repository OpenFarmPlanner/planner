import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// The manual start of a season that bridges a gap is month-first; an exact
// date is the exception, and a seamless start inside a month stays exact
// instead of being rounded (#1728).

test.use({ serviceWorkers: 'block' });

type SeasonRow = { start_date: string; end_date: string };

async function openCreateDialog(page: Page, label: string) {
  await page.goto('/app/planting-plans');
  await page.getByRole('button', { name: 'Aktive Saison wechseln' }).click();
  await page.getByRole('menuitem').filter({ hasText: `Saison ${label} anlegen` }).click();
  return page.getByRole('dialog', { name: `Saison ${label} anlegen?` });
}

const seasonPeriods = async (page: Page) =>
  (await apiRequest<{ results: SeasonRow[] }>(page, 'GET', '/seasons/')).results
    .map(season => `${season.start_date}–${season.end_date}`);

test('a seamless start inside a month stays exact and is saved as such', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'season-transition-exact', { loginAsAdmin: true });
  await apiRequest(page, 'POST', '/seasons/', {
    start_date: '2025-09-15', end_date: '2026-09-14', custom_label: 'Altsaison',
  });
  await apiRequest(page, 'PATCH', '/season-pattern/', { start_day: 1, start_month: 1 });

  const dialog = await openCreateDialog(page, '2027');
  await expect(dialog.getByRole('alert')).toContainText('Lücke');
  await dialog.getByRole('radio', { name: /Beginn manuell wählen/ }).check();
  const exact = dialog.getByRole('checkbox', { name: 'Exaktes Startdatum (nicht am Monatsersten)' });
  const date = dialog.getByLabel('Startdatum', { exact: true });
  await expect(exact).toBeChecked();
  await expect(date).toHaveValue('2026-09-15');
  await expect(dialog.getByText(/Die letzte Saison endet am 14\.0?9\.2026/)).toBeVisible();
  await expect(dialog.getByText('Die Lücke wird vollständig geschlossen.')).toBeVisible();

  // The month alternative is the next first of month; nothing is rounded silently.
  await exact.uncheck();
  await expect(dialog.getByRole('combobox', { name: 'Startmonat' })).toHaveText('Oktober');
  await expect(dialog.getByRole('textbox', { name: 'Startjahr' })).toHaveValue('2026');
  await expect(dialog.getByText(/^Es bleibt eine Restlücke: /)).toBeVisible();
  await exact.check();
  await expect(date).toHaveValue('2026-09-15');

  await dialog.getByRole('button', { name: 'Anlegen', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await seasonPeriods(page)).toContain('2026-09-15–2027-12-31');
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 800 } });

  test('a changed pattern month gives a month-first start without a day', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'season-transition-month', { loginAsAdmin: true });
    await apiRequest(page, 'POST', '/seasons/', {
      start_date: '2025-01-01', end_date: '2025-12-31', custom_label: 'Kalenderjahr',
    });
    await apiRequest(page, 'PATCH', '/season-pattern/', { start_day: 1, start_month: 10 });

    const dialog = await openCreateDialog(page, '26/27');
    await dialog.getByRole('radio', { name: /Beginn manuell wählen/ }).tap();
    await expect(dialog.getByRole('checkbox', { name: /Exaktes Startdatum/ })).not.toBeChecked();
    await expect(dialog.locator('input[type="date"]')).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: 'Startjahr' })).toHaveValue('2026');
    await expect(dialog.getByRole('combobox', { name: 'Startmonat' })).toHaveText('Januar');
    await dialog.getByRole('combobox', { name: 'Startmonat' }).tap();
    await page.getByRole('option', { name: 'März' }).tap();
    await expect(dialog.getByText(/^Zeitraum: 0?1\.0?3\.2026 – 30\.0?9\.2027$/)).toBeVisible();
    await expect(dialog.getByText(/^Es bleibt eine Restlücke: /)).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    await test.info().attach('season-transition-phone', {
      body: await page.screenshot({ animations: 'disabled' }), contentType: 'image/png',
    });

    await dialog.getByRole('button', { name: 'Anlegen', exact: true }).tap();
    await expect(dialog).toHaveCount(0);
    expect(await seasonPeriods(page)).toContain('2026-03-01–2027-09-30');
  });
});
