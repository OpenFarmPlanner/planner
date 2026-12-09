import { expect, test, type Page } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, expectTopbarControlsSeparate, loginWithDeterministicProject } from './utils';

/**
 * Requests that would change data; selecting a search result must not send
 * any. Using the shortcut retires the first-use shortcut hint, which is an
 * account hint event rather than a settings change.
 */
function trackMutations(page: Page): string[] {
  const mutations: string[] = [];
  page.on('request', (request) => {
    const isHintEvent = new URL(request.url()).pathname.endsWith('/auth/account/hints/');
    if (request.url().includes('/api/') && !isHintEvent && !['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      mutations.push(`${request.method()} ${new URL(request.url()).pathname}`);
    }
  });
  return mutations;
}

const searchResult = (page: Page, label: string) => page.locator('[data-command-palette] [role="button"]', {
  has: page.getByText(label, { exact: true }),
});

test('the topbar magnifier opens the global search for actions, settings and documentation', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, 'global-search-desktop', { loginAsAdmin: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app/planting-plans');

  const magnifier = page.getByRole('button', { name: 'Globale Suche', exact: true });
  const bell = page.getByRole('button', { name: /^Benachrichtigungen/ });
  await expect(magnifier).toBeVisible();
  const [magnifierBox, bellBox] = [await magnifier.boundingBox(), await bell.boundingBox()];
  expect(magnifierBox && bellBox).toBeTruthy();
  // Immediately left of the bell, on the same line.
  expect(bellBox!.x - (magnifierBox!.x + magnifierBox!.width)).toBeGreaterThanOrEqual(0);
  expect(bellBox!.x - (magnifierBox!.x + magnifierBox!.width)).toBeLessThan(16);
  expect(Math.abs((bellBox!.y + bellBox!.height / 2) - (magnifierBox!.y + magnifierBox!.height / 2))).toBeLessThan(2);

  // No tooltip on the icon, neither on hover nor on keyboard focus.
  await magnifier.hover();
  await page.waitForTimeout(1_000);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await magnifier.focus();
  await page.waitForTimeout(500);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('topbar-1440.png'), animations: 'disabled' });

  await magnifier.click();
  const input = page.getByRole('textbox', { name: 'Globale Suche' });
  await expect(input).toBeFocused();
  await input.fill('API');
  const palette = page.locator('[data-command-palette]');
  await expect(palette.getByText('Einstellungen', { exact: true })).toBeVisible();
  await expect(searchResult(page, 'API-Tokens für externe Tools')).toContainText('Kontoeinstellungen › API-Zugriff');
  await expect(searchResult(page, 'API-Dokumentation öffnen')).toBeVisible();
  await expect(searchResult(page, 'Kulturen und Sorten per API importieren')).toBeVisible();
  await expect(searchResult(page, 'Programmierschnittstelle')).toContainText('Handbuch › Import und Export');
  // Platform-admin and project-admin-only extras stay hidden from this user.
  await expect(searchResult(page, 'API-Token für die Kulturbibliothek')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('results-1440.png'), animations: 'disabled' });

  // Escape returns focus to the magnifier (#2136).
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(magnifier).toBeFocused();

  // Ctrl+K opens the same search; a settings result scrolls to and focuses its section.
  const mutations = trackMutations(page);
  await page.locator('body').click({ position: { x: 700, y: 600 } });
  await page.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await input.fill('api token');
  await searchResult(page, 'API-Tokens für externe Tools').click();
  await expect(page).toHaveURL(/\/app\/account-settings#api-access$/);
  const apiHeading = page.getByRole('heading', { level: 2, name: 'API-Zugriff', exact: true });
  await expect(apiHeading).toBeFocused();
  await expect(apiHeading).toBeInViewport();

  // Alt+K and a project setting found through an alias.
  await page.keyboard.press('Alt+k');
  await expect(input).toBeFocused();
  await input.fill('season');
  await expect(searchResult(page, 'Saison-Muster')).toContainText('Projekteinstellungen');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/app\/project-settings#season-pattern$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Saison-Muster', exact: true })).toBeFocused();
  // The project admin also finds the deletion section, still without any change.
  await page.keyboard.press('Control+k');
  await input.fill('projekt löschen');
  await searchResult(page, 'Projekt löschen').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Projekt löschen', exact: true })).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(mutations).toEqual([]);

  // A manual section opens in a new tab at its anchor.
  await page.keyboard.press('Control+k');
  await input.fill('Programmierschnittstelle');
  const [manualTab] = await Promise.all([
    page.context().waitForEvent('page'),
    searchResult(page, 'Programmierschnittstelle').click(),
  ]);
  await expect(manualTab).toHaveURL(/\/handbuch\/import-und-export#programmierschnittstelle$/);
  await manualTab.close();

  // The page search keeps "/" and the shortcut overview keeps "?".
  await page.goto('/app/crop-library');
  const cropSearch = page.getByLabel('Kulturen suchen', { exact: true });
  await expect(cropSearch).toBeVisible();
  await page.locator('body').click({ position: { x: 700, y: 600 } });
  await page.keyboard.press('/');
  await expect(cropSearch).toBeFocused();
  await page.locator('body').click({ position: { x: 700, y: 600 } });
  await page.keyboard.press('?');
  const overview = page.getByRole('dialog', { name: 'Tastenkürzel (?)' });
  await expect(overview.getByText('Globale Suche', { exact: true })).toBeVisible();
});

test('the compact topbar keeps the magnifier and the search respects the member role', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, 'global-search-phone');
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'en' });

  for (const [width, height] of [[375, 800], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto('/app/planting-plans');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    const magnifier = page.getByRole('button', { name: 'Global search', exact: true });
    await expect(magnifier).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalPageOverflow(page);
    await expectTopbarControlsSeparate(page);
    await page.screenshot({ path: info.outputPath(`topbar-${width}x${height}.png`), animations: 'disabled' });
  }

  await page.setViewportSize({ width: 375, height: 800 });
  await page.getByRole('button', { name: 'Global search', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Global search' });
  await expect(input).toBeFocused();
  await input.fill('delete project');
  // The manual explains deleting projects; the project-admin setting itself stays hidden from a member.
  await expect(searchResult(page, 'Projects')).toContainText('Manual › Projects and seasons');
  await expect(searchResult(page, 'Delete project')).toHaveCount(0);
  await expect(page.locator('[data-command-palette]').getByText('Settings', { exact: true })).toHaveCount(0);

  await input.fill('password');
  await expect(searchResult(page, 'Change password')).toContainText('Account settings › Sign-in & security');
  await page.screenshot({ path: info.outputPath('results-375.png'), animations: 'disabled' });
  await searchResult(page, 'Change password').click();
  await expect(page).toHaveURL(/\/app\/account-settings#security$/);
  await expect(page.getByRole('heading', { level: 2, name: 'Sign-in & security', exact: true })).toBeFocused();
});
