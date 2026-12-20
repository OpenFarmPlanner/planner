import { expect, test, type Page } from '@playwright/test';
import { loginWithDeterministicProject } from './utils';

// A bed save rejected with a message the UI cannot localize. The API reports
// it to the operator itself, so a blocked browser report loses nothing (#2594).
async function saveBedRejectedWithUncodedMessage(page: Page) {
  // The editor never sends a negative length; the backend's uncoded message for it has no localization.
  await page.route('**/api/beds/', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), length_m: -1 }) });
  });
  const fieldRow = page.locator('[role="row"][data-id]')
    .filter({ has: page.getByRole('button', { name: /^Beet.*hinzufügen/ }) }).first();
  await fieldRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Beet hinzufügen/ }).click();
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);
  const rejected = page.waitForResponse(response => new URL(response.url()).pathname === '/api/beds/'
    && response.request().method() === 'POST');
  await page.locator('h1', { hasText: 'Anbauflächen' }).click();
  const response = await rejected;
  expect(response.status()).toBe(400);
  expect(await response.headerValue('x-save-validation')).toBe('bed_create');
  await expect(page.getByText(
    'Speichern fehlgeschlagen. Das hätte nicht passieren dürfen – wir wurden automatisch benachrichtigt.',
  ).first()).toBeVisible();
}

test.describe('unexplained growing-area rejection', () => {
  test.beforeEach(async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-unexplained-rejection-0', {
      loginAsAdmin: true, demoProject: true,
    });
  });

  test('shows the reported-error notice when a content blocker drops the browser report', async ({ page }) => {
    const blocked: string[] = [];
    await page.route('**/api/client-errors/**', async route => {
      blocked.push(route.request().postDataJSON().action);
      await route.abort('blockedbyclient');
    });
    await page.goto('/app/fields-beds');
    await saveBedRejectedWithUncodedMessage(page);
    await expect.poll(() => blocked).toEqual(['bed_create']);
  });

  test('sends the browser report, which the API absorbs as the same event', async ({ page }) => {
    await page.goto('/app/fields-beds');
    const report = page.waitForResponse(response => response.url().endsWith('/api/client-errors/application/'));
    await saveBedRejectedWithUncodedMessage(page);
    const delivered = await report;
    expect(delivered.status()).toBe(204);
    expect(delivered.request().postDataJSON()).toMatchObject({
      operation: 'area_save', action: 'bed_create', source_field: 'length_m', rule: 'unavailable',
    });
  });
});
