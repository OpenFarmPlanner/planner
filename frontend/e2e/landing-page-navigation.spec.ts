import { expect, test } from '@playwright/test';
import { loginWithDeterministicProject } from './utils';

// Functional checks for the public landing page's sticky topbar (anchor nav,
// mobile menu) and the closing call-to-action. Not a screenshot baseline -
// see docs/design-system.md on when a screenshot test is/isn't appropriate.

test.describe('landing page topbar anchors', () => {
  test('scrolls to a section and updates the hash when clicking an anchor link on desktop', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    await page.getByRole('banner').getByRole('link', { name: 'Kulturbibliothek' }).click();

    await expect(page).toHaveURL(/#kulturbibliothek$/);
    await expect(page.locator('#kulturbibliothek')).toBeInViewport();
  });

  test('scrolls to the right section on a deep link from another route', async ({ page }) => {
    await page.goto('/#open-source');

    await expect(page.locator('#open-source')).toBeInViewport();
  });

  test('moves the anchor links behind a labelled menu on mobile and closes it after a selection', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/');

    const header = page.getByRole('banner');
    await expect(header.getByRole('link', { name: 'Funktionen' })).toBeHidden();

    await header.getByRole('button', { name: 'Menü öffnen' }).click();
    const menu = page.getByRole('menu', { name: 'Hauptnavigation' });
    await menu.getByRole('menuitem', { name: 'Funktionen' }).click();

    await expect(menu).toBeHidden();
    await expect(page).toHaveURL(/#funktionen$/);
    await expect(page.locator('#funktionen')).toBeInViewport();
  });
});

test.describe('landing page topbar wordmark', () => {
  // Where the localized language and sign-in labels leave too little room,
  // the wordmark disappears completely instead of showing a cut-off "OpenF…".
  async function wordmarkState(page: import('@playwright/test').Page): Promise<'shown' | 'hidden' | 'cut'> {
    return page.getByRole('banner').getByText('OpenFarmPlanner', { exact: true }).evaluate((element) => {
      const clip = element.parentElement!.getBoundingClientRect();
      const text = element.getBoundingClientRect();
      if (text.top >= clip.bottom) {
        return 'hidden';
      }
      return text.right <= clip.right + 0.5 ? 'shown' : 'cut';
    });
  }

  for (const { language, path, width, expected } of [
    { language: 'fr', path: '/fr', width: 320, expected: 'hidden' },
    { language: 'es', path: '/es', width: 375, expected: 'hidden' },
    { language: 'en', path: '/en', width: 375, expected: 'shown' },
    { language: 'fr', path: '/fr', width: 1440, expected: 'shown' },
  ] as const) {
    test(`is ${expected} on ${path} at ${width}px, never cut off`, async ({ page }) => {
      // The suite's browser locale is German; without a stored choice the
      // first load would redirect to the German version of the page.
      await page.addInitScript((code) => window.localStorage.setItem('ui.language', code), language);
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      // Measure only once the page's language and fonts are in place: until
      // then the labels have other widths, and a single early measurement
      // read "hidden" at 1440px now and then.
      await expect(page.locator('html')).toHaveAttribute('lang', language);
      await page.evaluate(() => document.fonts.ready);

      await expect.poll(() => wordmarkState(page)).toBe(expected);
    });
  }
});

test.describe('landing page closing call-to-action', () => {
  test('starts the guest demo from the closing section', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'Demo starten' }).click();

    await expect(page).toHaveURL(/\/app\/fields-beds/);
    await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();
  });
});

test.describe('topbar sign-in for a visitor who is already signed in', () => {
  test('shows Go to app and account menu, hides demos, and opens the app directly', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'landing-signed-in-login', { loginAsAdmin: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const header = page.getByRole('banner');
    const goToApp = header.getByRole('link', { name: 'Zur App' });
    await expect(goToApp).toBeVisible();
    await expect(header.getByRole('link', { name: 'Anmelden' })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Account' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Demo starten' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Demo ohne Registrierung testen' })).toBeHidden();
    await expect(page.getByRole('link', { name: 'Zur App' })).toHaveCount(3);

    await goToApp.click();

    await expect(page).toHaveURL(/\/app(\/|$)/);
    await expect(page.getByLabel('E-Mail *')).toHaveCount(0);
  });

  test('signs out from the public page, stays on it, and moves focus to Sign in', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'landing-signed-in-signout', { loginAsAdmin: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');

    const header = page.getByRole('banner');
    await header.getByRole('button', { name: 'Account' }).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Kontoeinstellungen' })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Abmelden' }).click();

    await expect(page).toHaveURL(/\/$/);
    const signIn = header.getByRole('link', { name: 'Anmelden' });
    await expect(signIn).toBeVisible();
    await expect(signIn).toBeFocused();
    await expect(page.getByRole('button', { name: 'Demo starten' })).toBeVisible();
  });

  test('puts account entries into the main menu on narrow phones while keeping Go to app visible', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'landing-signed-in-phone', { loginAsAdmin: true });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/');

    const header = page.getByRole('banner');
    await expect(header.getByRole('link', { name: 'Zur App' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Account' })).toHaveCount(0);

    await header.getByRole('button', { name: 'Menü öffnen' }).click();
    const menu = page.getByRole('menu', { name: 'Hauptnavigation' });
    await expect(menu.getByRole('menuitem', { name: 'Kontoeinstellungen' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Abmelden' })).toBeVisible();
  });

  test('opening the home page in a second tab neither reloads the app tab nor changes activeProjectId', async ({ context, page, request }) => {
    await loginWithDeterministicProject(page, request, 'landing-signed-in-two-tabs', { loginAsAdmin: true });
    await page.goto('/app/fields-beds');
    await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();
    const initialProjectId = await page.evaluate(() => {
      (window as unknown as { __tab1Alive?: boolean }).__tab1Alive = true;
      return window.localStorage.getItem('activeProjectId');
    });

    const publicTab = await context.newPage();
    await publicTab.goto('/');
    await expect(publicTab.getByRole('banner').getByRole('link', { name: 'Zur App' })).toBeVisible();
    await publicTab.waitForTimeout(300);

    const state = await page.evaluate(() => ({
      alive: (window as unknown as { __tab1Alive?: boolean }).__tab1Alive === true,
      projectId: window.localStorage.getItem('activeProjectId'),
    }));
    expect(state.alive).toBe(true);
    expect(state.projectId).toBe(initialProjectId);
    await publicTab.close();
  });

  test('keeps the URL language on /en for a German account and does not open Whats New', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'landing-signed-in-en', { loginAsAdmin: true });
    // Bypass the pre-paint browser-locale redirect from the suite's de-DE Chrome
    // while keeping the backend account's preferred_language as German.
    await page.evaluate(() => window.localStorage.setItem('ui.language', 'en'));
    await page.goto('/en');

    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Go to app' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('keeps signed-out actions on / during a guest demo session', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Demo starten' }).click();
    await expect(page).toHaveURL(/\/app\/fields-beds/);

    await page.goto('/');
    await expect(page.getByRole('banner').getByRole('link', { name: 'Anmelden' })).toBeVisible();
    await expect(page.getByRole('banner').getByRole('link', { name: 'Zur App' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Demo starten' })).toBeVisible();
  });

  test('a direct visit to /login redirects into the app too', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'landing-signed-in-login-direct', { loginAsAdmin: true });
    await page.goto('/login');

    await expect(page).toHaveURL(/\/app(\/|$)/);
  });
});
