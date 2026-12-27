import { expect, test, type Locator, type Page } from '@playwright/test';
import de from '../src/i18n/locales/de/notifications.json' with { type: 'json' };
import { e2eBaseURL } from '../playwright.webservers';
import { expectNoHorizontalPageOverflow, loginWithDeterministicProject } from './utils';

interface SyntheticNotification {
  id: number;
  notification_type: string;
  message: string;
  context: Record<string, unknown>;
  target_type: string;
  target_id: number | null;
  is_read: boolean;
  created_at: string;
}

const LONG_NAME = 'Sehr lange Gurkensorte mit einem außergewöhnlich ausführlichen Handelsnamen für den Zeilenumbruch';
const SHOW_ALL = de.bell.showAll;
const MARK_ALL = de.markAllRead.label;

function syntheticNotifications(count: number): SyntheticNotification[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    notification_type: 'crop_species_proposal_accepted',
    message: 'Your proposal was accepted.',
    // Distinct names keep each row separate, so no moderation grouping can shrink the list.
    context: { name: index % 4 === 0 ? `${LONG_NAME} ${index + 1}` : `Sorte ${index + 1}` },
    target_type: 'public_crop',
    target_id: index + 1,
    is_read: false,
    created_at: new Date(Date.now() - (index + 1) * 60 * 60 * 1000).toISOString(),
  }));
}

/** Serves the notification API from a synthetic, mutable list; "mark all" flips every row. */
async function mockNotifications(page: Page, count: number): Promise<SyntheticNotification[]> {
  const rows = syntheticNotifications(count);
  await page.route(/\/api\/notifications\//, async (route) => {
    const request = route.request();
    const origin = (await request.allHeaders()).origin ?? e2eBaseURL;
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': (await request.allHeaders())['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers });
      return;
    }
    if (request.method() === 'POST' && request.url().includes('/read-all/')) {
      const unread = rows.filter((row) => !row.is_read).length;
      rows.forEach((row) => { row.is_read = true; });
      await route.fulfill({ status: 200, headers, json: { marked_read: unread } });
      return;
    }
    if (request.method() === 'GET') {
      const unreadOnly = new URL(request.url()).searchParams.get('is_read') === 'false';
      const results = unreadOnly ? rows.filter((row) => !row.is_read) : rows;
      await route.fulfill({
        status: 200,
        headers,
        json: {
          count: results.length,
          next: null,
          previous: null,
          results,
          unread_count: rows.filter((row) => !row.is_read).length,
        },
      });
      return;
    }
    await route.fulfill({ status: 200, headers, json: {} });
  });
  return rows;
}

async function expectInsideViewport(page: Page, locator: Locator): Promise<void> {
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  expect(box, 'element has a box').not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(-1);
  expect(box!.x).toBeGreaterThanOrEqual(-1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height + 1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
}

const bellButton = (page: Page) => page.getByRole('button', { name: /^Benachrichtigungen/ });

async function openBell(page: Page): Promise<Locator> {
  await bellButton(page).click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const panel = scroller(menu);
  // Wait for MUI Menu's Grow transition to settle so boundingBox() measures the
  // real unscaled panel rather than a mid-animation frame (#2634).
  await expect
    .poll(async () =>
      panel.evaluate((el) => {
        const style = getComputedStyle(el);
        const unscaled = style.transform === 'none' || style.transform === 'matrix(1, 0, 0, 1, 0, 0)';
        return style.opacity === '1' && unscaled;
      }),
    )
    .toBe(true);
  return menu;
}

/** The scrolling element of the dropdown (the menu's paper). */
const scroller = (menu: Locator): Locator => menu.locator('xpath=..');

test.describe('notification dropdown', () => {
  test.beforeEach(async ({ page, request }) => {
    test.setTimeout(90_000);
    await mockNotifications(page, 22);
    await loginWithDeterministicProject(page, request, 'notification-dropdown');
  });

  test('stays compact with many entries and keeps the footer visible while scrolling', async ({ page }, info) => {
    for (const [width, height] of [[1440, 900], [1024, 900], [768, 900]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto('/app/crops');
      const menu = await openBell(page);
      const panel = scroller(menu);
      const footer = menu.getByRole('menuitem', { name: SHOW_ALL, exact: true });
      const markAll = menu.getByRole('menuitem', { name: MARK_ALL, exact: true });

      const panelBox = (await panel.boundingBox())!;
      expect(panelBox.height, 'panel height is capped').toBeLessThanOrEqual(481);
      await expectInsideViewport(page, panel);
      await expectInsideViewport(page, footer);
      await expect(markAll).toBeVisible();
      expect(await panel.evaluate((el) => el.scrollHeight > el.clientHeight), 'list overflows and scrolls').toBe(true);

      const lastRow = menu.getByRole('menuitem').filter({ hasText: 'Sorte 22' });
      await lastRow.scrollIntoViewIfNeeded();
      await expect(footer).toBeInViewport();
      await expect(markAll).toBeInViewport();
      await expectInsideViewport(page, footer);
      // The last row is fully visible above the footer, not covered by it.
      const lastBox = (await lastRow.boundingBox())!;
      const footerBox = (await footer.boundingBox())!;
      expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(footerBox.y + 1);
      await page.screenshot({ path: info.outputPath(`dropdown-${width}.png`), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  });

  test('the footer opens the full notifications page', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app/crops');
    const menu = await openBell(page);
    await menu.getByRole('menuitem', { name: SHOW_ALL, exact: true }).click();
    await expect(page).toHaveURL(/\/app\/notifications$/);
  });

  test('is reachable by keyboard and restores focus to the bell on Escape', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app/crops');
    await bellButton(page).focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    // ArrowUp from the top wraps to the last entry: the footer.
    await page.keyboard.press('ArrowUp');
    const footer = menu.getByRole('menuitem', { name: SHOW_ALL, exact: true });
    await expect(footer).toBeFocused();
    await expect(footer).toBeInViewport();
    await page.keyboard.press('ArrowUp');
    await expect(menu.getByRole('menuitem').filter({ hasText: 'Sorte 22' })).toBeFocused();
    await expect(menu.getByRole('menuitem').filter({ hasText: 'Sorte 22' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(bellButton(page)).toBeFocused();
  });

  test('mark all as read keeps the rows in read style until the next opening', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app/crops');
    const menu = await openBell(page);
    const row = menu.getByRole('menuitem').filter({ hasText: 'Sorte 2' }).first();
    await expect(row.locator('p').first()).toHaveCSS('font-weight', '600');
    await menu.getByRole('menuitem', { name: MARK_ALL, exact: true }).click();
    await expect(menu.getByRole('menuitem', { name: MARK_ALL, exact: true })).toHaveAttribute('aria-disabled', 'true');
    await expect(menu).toBeVisible();
    await expect(row).toBeVisible();
    await expect(row.locator('p').first()).toHaveCSS('font-weight', '400');
    await expect(menu.getByRole('menuitem', { name: SHOW_ALL, exact: true })).toBeInViewport();
    await page.keyboard.press('Escape');
    await bellButton(page).click();
    await expect(page.getByText(de.bell.noUnread)).toBeVisible();
  });

  test('compact topbar: the More menu leads with one notification row opening unread notifications', async ({ page }, info) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/app/crops');
    await expectNoHorizontalPageOverflow(page);
    // No separate bell: the unread count rides on the More button.
    await expect(page.getByRole('button', { name: 'Benachrichtigungen (22 ungelesen)' })).toHaveCount(1);
    await page.getByRole('button', { name: 'Benachrichtigungen (22 ungelesen)' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    const notificationsRow = menu.getByRole('menuitem', { name: 'Benachrichtigungen (22 ungelesen)', exact: true });
    await expect(notificationsRow).toBeInViewport();
    await expect(menu.getByRole('menuitem', { name: SHOW_ALL, exact: true })).toHaveCount(0);
    await expect(menu.getByRole('menuitem').filter({ hasText: 'Sorte 1' })).toHaveCount(0);
    await expectInsideViewport(page, scroller(menu));
    await page.screenshot({ path: info.outputPath('more-portrait.png'), animations: 'disabled' });
    await notificationsRow.click();
    await expect(page).toHaveURL(/\/app\/notifications\?filter=unread$/);
  });

  test('short phone landscape keeps the panel and its footer inside the viewport', async ({ page }, info) => {
    await page.setViewportSize({ width: 800, height: 375 });
    await page.goto('/app/crops');
    await page.getByRole('button', { name: 'Benachrichtigungen (22 ungelesen)' }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    const footer = menu.getByRole('menuitem', { name: SHOW_ALL, exact: true });
    await expectInsideViewport(page, scroller(menu));
    await expect(footer).toBeInViewport();
    await menu.getByRole('menuitem').filter({ hasText: 'Sorte 22' }).scrollIntoViewIfNeeded();
    await expect(footer).toBeInViewport();
    await page.screenshot({ path: info.outputPath('landscape.png'), animations: 'disabled' });
  });
});

test.describe('notification dropdown with few entries', () => {
  for (const count of [0, 2]) {
    test(`shrinks to its content with ${count} entries`, async ({ page, request }, info) => {
      test.setTimeout(90_000);
      await mockNotifications(page, count);
      await loginWithDeterministicProject(page, request, `notification-dropdown-${count}`);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto('/app/crops');
      const menu = await openBell(page);
      const panel = scroller(menu);
      await expect(menu.getByRole('menuitem', { name: SHOW_ALL, exact: true })).toBeVisible();
      if (count === 0) await expect(page.getByText(de.bell.noUnread)).toBeVisible();
      const box = (await panel.boundingBox())!;
      const menuBox = (await menu.boundingBox())!;
      expect(box.height, 'stays compact well below the 480px cap').toBeLessThan(count === 0 ? 180 : 320);
      expect(Math.abs(box.height - menuBox.height), 'panel hugs its menu with no artificial fill').toBeLessThanOrEqual(4);
      expect(await panel.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`short-${count}.png`), animations: 'disabled' });
    });
  }
});
