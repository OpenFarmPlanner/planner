import { expect, test, type Page } from '@playwright/test';

// The public user manual (#2346): reachable without an account from the public
// topbar, with chapter navigation, a search across all chapters, deep links to
// sections and the language switcher of the public pages. The suite's browser
// locale is German, so the German manual is served without a redirect.

function chapterNav(page: Page) {
  return page.getByRole('navigation', { name: 'Kapitel des Handbuchs' });
}

/** Opens a page and waits until the app has replaced its prerendered version. */
async function openLoaded(page: Page, path: string) {
  await page.goto(path, { waitUntil: 'networkidle' });
}

test.describe('user manual', () => {
  test('opens from the public topbar and moves between chapters', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await page.getByRole('banner').getByRole('link', { name: 'Handbuch' }).click();
    await expect(page).toHaveURL(/\/handbuch$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Handbuch' })).toBeVisible();

    await chapterNav(page).getByRole('link', { name: 'Anbauflächen' }).click();
    await expect(page).toHaveURL(/\/handbuch\/anbauflaechen$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Anbauflächen' })).toBeVisible();
    await expect(chapterNav(page).getByRole('link', { name: 'Anbauflächen' })).toHaveAttribute('aria-current', 'page');

    await page.getByRole('navigation', { name: 'Weitere Kapitel' })
      .getByRole('link', { name: /Kulturen und Kulturbibliothek/ })
      .click();
    await expect(page).toHaveURL(/\/handbuch\/kulturen$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Kulturen und Kulturbibliothek' })).toBeVisible();
  });

  test('follows a link to a section of another chapter', async ({ page }) => {
    await page.goto('/handbuch/anbauflaechen');

    await page.getByRole('article').getByRole('link', { name: 'Anbaupläne' }).click();

    await expect(page).toHaveURL(/\/handbuch\/anbauplaene#fruchtfolge-und-passende-beete$/);
    await expect(page.getByRole('heading', { level: 2, name: 'Fruchtfolge und passende Beete' })).toBeInViewport();
  });

  test('scrolls to the section of a deep link', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/handbuch/beschaffung#jungpflanzenbedarf');

    await expect(page.getByRole('heading', { level: 2, name: 'Jungpflanzenbedarf' })).toBeInViewport();
  });

  test('keeps the chapter on a malformed link fragment', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/handbuch/anbauflaechen#%E0%A4%A');

    await expect(page.getByRole('heading', { level: 2, name: 'Parzellen und Beete anlegen' })).toBeVisible();
    await chapterNav(page).getByRole('link', { name: 'Kulturen und Kulturbibliothek' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Kulturen und Kulturbibliothek' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('searches all chapters and opens a result at its section', async ({ page }) => {
    await page.goto('/handbuch');

    await page.getByRole('searchbox', { name: 'Handbuch durchsuchen' }).fill('beete anlegen');

    await expect(page.getByRole('heading', { level: 1, name: 'Suchergebnisse' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Treffer');
    await page.getByRole('link', { name: /Anbauflächen › Parzellen und Beete anlegen/ }).click();

    await expect(page).toHaveURL(/\/handbuch\/anbauflaechen#parzellen-und-beete-anlegen$/);
    await expect(page.getByRole('searchbox', { name: 'Handbuch durchsuchen' })).toHaveValue('');
    await expect(page.getByRole('heading', { level: 2, name: 'Parzellen und Beete anlegen' })).toBeInViewport();
  });

  test('keeps text typed into the search before the app has loaded (#3283)', async ({ page }) => {
    let release = () => {};
    const released = new Promise<void>((resolve) => { release = resolve; });
    await page.route('**/assets/*.js', async (route) => {
      await released;
      await route.continue();
    });
    await page.goto('/handbuch', { waitUntil: 'commit' });
    const search = page.getByRole('searchbox', { name: 'Handbuch durchsuchen' });
    await search.click();
    await page.keyboard.type('beete');
    await expect(search).toHaveValue('beete');
    await expect(page.getByRole('heading', { level: 1, name: 'Handbuch' })).toBeVisible();

    release();
    await expect(page.getByRole('heading', { level: 1, name: 'Suchergebnisse' })).toBeVisible();
    await expect(search).toHaveValue('beete');
    await expect(search).toBeFocused();
    await page.keyboard.type(' anlegen');
    await expect(search).toHaveValue('beete anlegen');
    await expect(page.getByRole('link', { name: /Anbauflächen › Parzellen und Beete anlegen/ })).toBeVisible();
  });

  test('says so when the search finds nothing', async ({ page }) => {
    await page.goto('/handbuch');

    await page.getByRole('searchbox', { name: 'Handbuch durchsuchen' }).fill('xylophonunterricht');

    await expect(page.getByRole('status')).toContainText('Keine Treffer für „xylophonunterricht“');
  });

  test('switches to the same chapter in another language', async ({ page }) => {
    await openLoaded(page, '/handbuch/anbauflaechen');

    await page.getByRole('banner').getByRole('button', { name: /Sprache ändern/ }).click();
    await page.getByRole('menuitemradio', { name: 'English (UK)' }).click();

    await expect(page).toHaveURL(/\/en\/manual\/growing-areas$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { level: 1, name: 'Growing areas' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Manual chapters' }).getByRole('link', { name: 'Growing areas' }))
      .toHaveAttribute('aria-current', 'page');
  });

  test('keeps the chapter list behind a contents button on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await openLoaded(page, '/handbuch');

    const contents = page.getByRole('button', { name: 'Inhalt' });
    const chapterLink = chapterNav(page).getByRole('link', { name: 'Häufige Fragen' });
    await expect(contents).toHaveAttribute('aria-expanded', 'false');
    await expect(chapterLink).toBeHidden();

    await contents.click();
    await expect(contents).toHaveAttribute('aria-expanded', 'true');
    await chapterLink.click();

    await expect(page).toHaveURL(/\/handbuch\/haeufige-fragen$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Häufige Fragen' })).toBeVisible();
    await expect(chapterLink).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('reaches the chapter navigation and the text with the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLoaded(page, '/handbuch');

    await page.getByRole('searchbox', { name: 'Handbuch durchsuchen' }).focus();
    await page.keyboard.press('Tab');
    await expect(chapterNav(page).getByRole('link', { name: 'Handbuch' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(chapterNav(page).getByRole('link', { name: 'Erste Schritte' })).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/handbuch\/erste-schritte$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Erste Schritte' })).toBeVisible();
  });
});
