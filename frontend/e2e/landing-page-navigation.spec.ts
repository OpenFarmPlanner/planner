import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { expectNoHorizontalPageOverflow, loginWithDeterministicProject } from './utils';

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
    await expect(page.getByRole('button', { name: 'Demo ohne Registrierung testen' })).toHaveCount(0);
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

// Holds back the home page's session check, so both of its states can be measured.
async function holdSessionCheck(page: Page): Promise<() => void> {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/auth/me/', async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

async function offerInstallation(page: Page): Promise<void> {
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => {},
      userChoice: Promise.resolve({ outcome: 'accepted', platform: 'web' }),
    });
    window.dispatchEvent(event);
  });
}

async function box(locator: Locator): Promise<{ top: number; bottom: number; height: number; left: number }> {
  await expect(locator).toBeVisible();
  const rect = (await locator.boundingBox())!;
  return { top: rect.y, bottom: rect.y + rect.height, height: rect.height, left: rect.x };
}

async function expectStillHeroOnSignIn(page: Page, request: APIRequestContext, account: string, installable: boolean): Promise<void> {
  await loginWithDeterministicProject(page, request, account, { loginAsAdmin: true });
  for (const [width, height] of [[375, 800], [768, 900], [1024, 900], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.unrouteAll({ behavior: 'wait' });
    const release = await holdSessionCheck(page);
    await page.goto('/');
    const hero = page.locator('#top');
    const card = page.locator('#top > div').filter({ has: page.getByRole('heading', { level: 1 }) });
    const below = page.locator('#funktionen');
    const install = card.getByRole('button', { name: 'App installieren' });
    await expect(card.getByRole('link', { name: 'Registrieren' })).toBeVisible();
    await offerInstallation(page);
    await expect(install).toHaveCount(installable ? 1 : 0);
    await page.evaluate(() => document.fonts.ready);
    const before = { hero: await box(hero), card: await box(card), below: await box(below) };

    release();
    const goToApp = card.getByRole('link', { name: 'Zur App' });
    await expect(goToApp).toBeVisible();
    const after = { hero: await box(hero), card: await box(card), below: await box(below) };

    expect(after.hero.height, `hero height at ${width}px`).toBeCloseTo(before.hero.height, 0);
    expect(after.below.top, `content below at ${width}px`).toBeCloseTo(before.below.top, 0);
    expect(after.card.height).toBeLessThan(before.card.height);
    // Centered: as much photo above the card as below it.
    expect(Math.abs((after.card.top - after.hero.top) - (after.hero.bottom - after.card.bottom))).toBeLessThanOrEqual(1);

    let lastAction = await box(goToApp);
    if (installable) {
      const installBox = await box(install);
      expect(installBox.top - lastAction.bottom).toBeCloseTo(16, 0);
      lastAction = installBox;
    } else {
      await expect(install).toHaveCount(0);
    }
    const statusLine = await box(card.locator('p').last());
    expect(statusLine.top - lastAction.bottom, `gap above the status line at ${width}px`).toBeLessThanOrEqual(24);
  }
}

test('the language switcher stays put when the session check answers and on sign-out', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  await loginWithDeterministicProject(page, request, 'landing-topbar-still', { loginAsAdmin: true });
  const header = page.getByRole('banner');
  for (const [path, code, language] of [['/', 'de', 'Deutsch'], ['/fr', 'fr', 'Français'], ['/es', 'es', 'Español']] as const) {
    // A stored choice; without one the German browser is sent back to `/`.
    await page.evaluate((choice) => localStorage.setItem('ui.language', choice), code);
    for (const [width, height] of [[375, 800], [768, 900], [1024, 900], [1440, 900], [800, 375]]) {
      await page.setViewportSize({ width, height });
      await page.unrouteAll({ behavior: 'wait' });
      const release = await holdSessionCheck(page);
      await page.goto(path);
      const switcher = header.getByRole('button', { name: new RegExp(language) });
      // The lazy page has replaced the prerendered markup once it asks for the session.
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => undefined);
      await page.evaluate(() => document.fonts.ready);
      const before = await box(switcher);
      release();
      await expect(header.locator('a[href="/login"]')).not.toHaveAccessibleName(/^(Anmelden|Se connecter|Iniciar sesión)$/);
      expect((await box(switcher)).left, `${path} at ${width}px`).toBeCloseTo(before.left, 0);
      await expectNoHorizontalPageOverflow(page);
      await page.screenshot({ path: testInfo.outputPath(`topbar-in-${language}-${width}.png`) });
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  const switcher = header.getByRole('button', { name: /Español/ });
  const before = await box(switcher);
  await header.locator('button[aria-haspopup="menu"]').first().click();
  await page.getByRole('menuitem').last().click();
  await expect(header.locator('a[href="/login"]')).toHaveAccessibleName('Iniciar sesión');
  expect((await box(switcher)).left).toBeCloseTo(before.left, 0);
  await page.screenshot({ path: testInfo.outputPath('topbar-out-Español-1440.png') });
});

test.describe('signed-in hero', () => {
  test('has no gap or install button on desktop and moves nothing below it', async ({ page, request }) => {
    await expectStillHeroOnSignIn(page, request, 'landing-hero-desktop', false);
  });

  test.describe('on a touch device', () => {
    test.use({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
      hasTouch: true,
      isMobile: true,
    });

    test('shows Install app below Go to app and moves nothing below the hero', async ({ page, request }) => {
      await expectStillHeroOnSignIn(page, request, 'landing-hero-phone', true);
    });

    test('keeps the offer made on another page, and after leaving the home page', async ({ page }) => {
      await page.goto('/manual');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await offerInstallation(page);
      const install = page.getByRole('button', { name: 'App installieren' });
      // In-app navigation only: a reload would lose the event, as in the browser.
      await page.getByRole('banner').getByRole('link', { name: 'Zum Seitenanfang' }).click();
      await expect(install).toBeVisible();

      await page.getByRole('link', { name: 'Mehr über OpenFarmPlanner und wer dahintersteht' }).click();
      await expect(install).toHaveCount(0);
      await page.goBack();
      await expect(install).toBeVisible();

      await install.click();
      await expect(install).toHaveCount(0);
    });
  });
});
