import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { maintenanceStateDir } from '../playwright.webservers';
import { apiRequest, loginWithDeterministicProject } from './utils';

// The deploy announcement end to end (docs/realtime-updates.md#deploy-announcement):
// the backend reads the sentinel file the operator command writes and pushes it
// over the notification socket; REST is the fallback. The suite runs with one
// worker, so the shared file cannot disturb other specs while it is removed
// again after every test.

const BANNER = '[data-testid="deploy-announcement"]';
const ANNOUNCEMENT_FILE = join(maintenanceStateDir, 'deploy-announcement');

function announce(secondsFromNow: number): void {
  const deployAt = new Date(Date.now() + secondsFromNow * 1000);
  mkdirSync(maintenanceStateDir, { recursive: true });
  writeFileSync(ANNOUNCEMENT_FILE, JSON.stringify({
    deploy_at: deployAt.toISOString(),
    announced_at: new Date().toISOString(),
    expires_at: new Date(deployAt.getTime() + 600_000).toISOString(),
  }));
}

const withdraw = (): void => rmSync(ANNOUNCEMENT_FILE, { force: true });

async function openDashboard(page: Page): Promise<void> {
  await page.goto('/app/dashboard');
  await page.waitForLoadState('networkidle');
}

test.describe('deploy announcement', () => {
  // Playwright cannot stub requests that a service worker mediates, and the
  // update test stubs the server's version.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ page, request }) => {
    withdraw();
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'deploy-announcement-0', { loginAsAdmin: true });
  });

  test.afterEach(withdraw);

  test('an open tab shows the banner within seconds, saving still works, withdrawing removes it', async ({ page }) => {
    await openDashboard(page);
    await expect(page.locator(BANNER)).toHaveCount(0);

    announce(300);
    await expect(page.locator(BANNER)).toContainText(
      'OpenFarmPlanner wird in 5 Minuten aktualisiert. Bitte speichere deine Eingaben.',
      { timeout: 20_000 },
    );
    await expect(page.getByRole('status').filter({ hasText: 'wird in 5 Minuten aktualisiert' })).toHaveCount(1);

    const created = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Waehrend des Countdowns' });
    expect(created.id).toBeGreaterThan(0);

    withdraw();
    await expect(page.locator(BANNER)).toHaveCount(0, { timeout: 20_000 });
  });

  test('a tab opened two minutes in shows about three minutes remaining', async ({ page }) => {
    announce(180);
    await openDashboard(page);
    await expect(page.locator(BANNER)).toContainText('in 3 Minuten aktualisiert');
  });

  test('with the socket down the banner still appears through the REST read', async ({ page }) => {
    await page.routeWebSocket(/\/ws\/notifications\//, socket => { void socket.close(); });
    announce(240);
    await openDashboard(page);
    await expect(page.locator(BANNER)).toContainText('in 4 Minuten aktualisiert');
  });

  test('an announcement that ran out disappears without any action', async ({ page }) => {
    await openDashboard(page);
    mkdirSync(maintenanceStateDir, { recursive: true });
    const expiresAt = new Date(Date.now() + 8_000).toISOString();
    writeFileSync(ANNOUNCEMENT_FILE, JSON.stringify({
      deploy_at: new Date(Date.now() + 5_000).toISOString(),
      announced_at: new Date().toISOString(),
      expires_at: expiresAt,
    }));
    await expect(page.locator(BANNER)).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(BANNER)).toHaveCount(0, { timeout: 30_000 });
  });

  test('after the update the page stays until the next page change, which loads the new version', async ({ page }) => {
    // The one automatic reload per server version must still be unclaimed when
    // the page change below happens (#2691). The signed-in document left by the
    // login must not see the stubbed version, and this test is about the
    // visible-tab path, not the hidden-tab one.
    await page.goto('about:blank');
    await page.addInitScript(() => {
      Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => 'visible' });
      Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => false });
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'openFarmPlanner.deployReloadVersion') {
          console.log(`deploy reload claimed for ${value} on ${location.pathname}: ${new Error().stack ?? ''}`);
        }
        setItem.call(this, key, value);
      };
    });
    const claims: string[] = [];
    page.on('console', message => {
      if (message.text().startsWith('deploy reload claimed')) claims.push(message.text());
    });
    // The server reports another build than the one this tab runs.
    await page.route('**/api/deploy-announcement/', route => route.fulfill({
      json: { announcement: null, version: '999.0.0' },
    }));
    await openDashboard(page);
    const banner = page.locator(BANNER);
    await expect(banner).toContainText('Eine neue Version von OpenFarmPlanner ist verfügbar.');
    await expect(banner.getByRole('button', { name: 'Neu laden' })).toBeVisible();

    // Reading the page is not interrupted: the document survives, a marker on it proves that.
    const mark = (): Promise<void> => page.evaluate(() => {
      (window as unknown as { __sameDocument?: boolean }).__sameDocument = true;
    });
    const sameDocument = (): Promise<boolean | undefined> => page.evaluate(
      () => (window as unknown as { __sameDocument?: boolean }).__sameDocument,
    );
    await mark();
    await page.waitForTimeout(2_000);
    expect(await sameDocument()).toBe(true);

    expect(claims, 'no automatic reload may have happened before the page change').toEqual([]);

    // Wait for the reload itself: reading the marker while the old document
    // unloads would fail on a destroyed execution context.
    const reloaded = page.waitForEvent('load');
    await page.getByRole('link', { name: /Anbaupläne|Anbauplanung/ }).first().click();
    await reloaded;
    await expect(page).toHaveURL(/\/app\/planting-plans/);
    expect(await sameDocument()).toBeUndefined();
    await page.waitForLoadState('networkidle');
    await expect(banner).toContainText('Eine neue Version');

    // Once per server version: the next page change stays in the app.
    await mark();
    await page.getByRole('link', { name: /Kulturen/ }).first().click();
    await expect(page).toHaveURL(/\/app\/crops/);
    await page.waitForTimeout(1_500);
    expect(await sameDocument()).toBe(true);
  });
});
