import { expect, test } from '@playwright/test';
import { translatePage } from '../src/test-utils/translatePage';
import { apiRequest, waitForPageStable } from './utils';

for (const locale of [
  { language: 'fr', start: 'Voir la démo sans inscription', project: 'AMAP du Champ ensoleillé',
    location: 'Champ du ruisseau', field: 'Légumes-racines', expand: 'Déplier',
    bed: 'Carottes 1', task: 'Désherber les planches',
    tag: 'Légumes-fruits', companionNote: "Exemple d'association de cultures propre à la ferme." },
  { language: 'es', start: 'Ver la demo sin registrarse', project: 'Huerta comunitaria Soleada',
    location: 'Campo del arroyo', field: 'Hortalizas de raíz', expand: 'Desplegar',
    bed: 'Zanahorias 1', task: 'Desherbar los bancales',
    tag: 'Hortalizas de fruto', companionNote: 'Ejemplo de asociación de cultivos propia de la finca.' },
]) {
  test.describe(`localized ${locale.language} demo`, () => {
    test.use({ locale: locale.language });
    for (const viewport of [{ width: 375, height: 800 }, { width: 1440, height: 900 },
      { width: 800, height: 375 }]) {
      test(`shows translated project data at ${viewport.width}x${viewport.height}`, async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await page.goto(`/${locale.language}`);
        await page.getByRole('button', { name: locale.start, exact: true }).click();
        await expect(page).toHaveURL(/\/app\/fields-beds/);
        await expect(page.getByText(locale.location, { exact: true })).toBeVisible();
        const user = await apiRequest<{ memberships: { project_name: string }[] }>(
          page, 'GET', '/auth/me/',
        );
        expect(user.memberships.map((membership) => membership.project_name)).toContain(locale.project);
        if (viewport.width === 375 || viewport.height === 375) {
          for (const name of [locale.location, locale.field]) {
            await page.getByRole('button', {
              name: new RegExp(`^${locale.expand}\\s*:\\s*${name}$`),
            }).click();
          }
        }
        await expect(page.getByText(locale.bed, { exact: true })).toBeVisible();
        await waitForPageStable(page);
        await page.screenshot({ path: testInfo.outputPath('localized-fields.png') });

        await page.goto('/app/dashboard');
        await expect(page.getByRole('article', { name: locale.task, exact: true })).toBeVisible();
        await waitForPageStable(page);
        await page.screenshot({ path: testInfo.outputPath('localized-tasks.png') });

        const crops = await apiRequest<{ results: { id: number; name: string; variety: string }[] }>(
          page, 'GET', `/crops/?page_size=100&language=${locale.language}`,
        );
        const tomato = crops.results.find((crop) => crop.name === 'Tomate' && !crop.variety);
        expect(tomato).toBeDefined();
        await page.goto(`/app/crops?cropId=${tomato!.id}`);
        await expect(page.getByText('Solanum lycopersicum', { exact: true })).toBeVisible();
        await expect(page.getByText(locale.tag, { exact: true }).first()).toBeVisible();
        await expect(page.getByText(locale.companionNote, { exact: true }).first()).toBeVisible();
        await waitForPageStable(page);
        await page.screenshot({ path: testInfo.outputPath('localized-crop.png') });
        await page.getByText(locale.companionNote, { exact: true }).first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath('localized-companions.png') });
      });
    }
  });
}

test('starts the public guest demo and keeps the user in the app', async ({ page }) => {
  const authProbeStatuses: number[] = [];

  page.on('response', (response) => {
    if (response.url().endsWith('/api/auth/me/')) {
      authProbeStatuses.push(response.status());
    }
  });

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Demo ohne Registrierung ansehen' })).toBeVisible();
  // #2929 checks /api/auth/me/ once on public pages to show "Go to app" for signed-in visitors,
  // receiving 200 { authenticated: false } without 401 noise or touching activeProjectId.
  await expect.poll(() => authProbeStatuses.length).toBeLessThanOrEqual(1);
  expect(authProbeStatuses.every((status) => status === 200)).toBe(true);
  expect(await page.evaluate(() => window.localStorage.getItem('activeProjectId'))).toBeNull();

  await page.getByRole('button', { name: 'Demo ohne Registrierung ansehen' }).click();

  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();
});

test('returns guest demo sessions to the public landing page when leaving the demo', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ohne Registrierung ansehen' }).click();

  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();

  // `exact` matters here: role-name matching is substring-based, and the
  // hierarchy toolbar's "Eine Hierarchieebene mehr anzeigen" button also
  // contains "mehr". Without it the locator resolves to two elements as soon
  // as that toolbar has rendered, which is a race rather than a stable pass.
  await page.getByRole('button', { name: 'Mehr', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Demo verlassen' }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: 'Demo ohne Registrierung ansehen' })).toBeVisible();
  // "Anmelden" appears both in the sticky topbar and in the hero actions.
  await expect(page.getByRole('link', { name: 'Anmelden' })).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Registrieren' })).toBeVisible();
});

test('keeps the guest demo after an older login-page auth refresh finishes', async ({ page }) => {
  let releaseAuthRefresh: () => void = () => {};
  const authRefreshReleased = new Promise<void>((resolve) => {
    releaseAuthRefresh = resolve;
  });
  let authRefreshCount = 0;

  await page.route('**/api/auth/me/', async (route) => {
    authRefreshCount += 1;
    if (authRefreshCount === 1) {
      await authRefreshReleased;
    }
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ detail: 'Authentication credentials were not provided.' }),
    });
  });

  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ohne Registrierung ansehen' }).click();

  await expect(page).toHaveURL(/\/app\/fields-beds/);
  releaseAuthRefresh();
  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('openfarmplanner:authentication-expired', {
      detail: { requestStartedAt: Date.now() - 10_000 },
    }));
  });

  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();
});

test('stays on the demo project instead of bouncing back to login after a few seconds', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Demo ohne Registrierung ansehen' }).click();

  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();

  // Regression guard: the demo previously bounced back to /login a fraction
  // of a second after landing, once background requests fired by the newly
  // mounted app shell (deleted-projects count, language promotion, etc.)
  // resolved. Give those a few seconds to settle and assert we are still on
  // the demo project, not redirected to /login.
  await page.waitForTimeout(3_000);
  await expect(page).toHaveURL(/\/app\/fields-beds/);
  await expect(page.getByRole('heading', { name: 'Anbauflächen' })).toBeVisible();
});

for (const language of [
  { code: 'pt', browser: 'pt-BR', start: 'Ver demonstração sem registo', heading: 'Áreas de cultivo' },
  { code: 'it', browser: 'it-IT', start: 'Guarda la demo senza registrarti', heading: 'Superfici coltivate' },
  { code: 'nl', browser: 'nl-BE', start: 'Demo bekijken zonder registratie', heading: 'Teeltoppervlakken' },
]) {
  test.describe(`${language.code} demo with English content fallback`, () => {
    test.use({ locale: language.browser });
    for (const width of [375, 1440]) {
      test(`keeps the UI language after the landing CTA and reload at ${width}px`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: width === 375 ? 800 : 900 });
        await page.goto(`/${language.code}`);
        await page.getByRole('button', { name: language.start, exact: true }).click();
        await expect(page).toHaveURL(/\/app\/fields-beds/);
        await expect(page.locator('html')).toHaveAttribute('lang', language.code);
        await expect(page.getByRole('banner').getByRole('heading', { level: 1 })).toHaveText(language.heading);
        const account = await apiRequest<{ ui_language: string; memberships: { project_name: string }[] }>(page, 'GET', '/auth/me/');
        expect(account.ui_language).toBe(language.code);
        expect(account.memberships[0].project_name).toBe('Sunny Acre CSA');
        await page.reload();
        await waitForPageStable(page);
        await expect(page.locator('html')).toHaveAttribute('lang', language.code);
        await expect(page.getByRole('banner').getByRole('heading', { level: 1 })).toHaveText(language.heading);
        await expect(page.getByText('Creekside Field', { exact: true }).first()).toBeVisible();
        await page.screenshot({ path: testInfo.outputPath(`locale-${language.code}-guest-demo-${width}.png`), animations: 'disabled' });
      });
    }
  });
}

// A translating browser replaces the text nodes React still holds (#2909).
for (const width of [390, 1440]) {
  test.describe(`translated English landing page at ${width}px`, () => {
    test.use({ locale: 'en-US', viewport: { width, height: width === 390 ? 844 : 900 } });
    for (const section of ['hero', 'closing'] as const) {
      const name = section === 'hero' ? 'View demo without registration' : 'Start demo';

      test(`starts the demo from the ${section} button`, async ({ page }) => {
        await page.goto('/en');
        const button = page.getByRole('button', { name, exact: true });
        await expect(button).toBeVisible();
        await page.evaluate(translatePage, { observe: true });
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        await page.route('**/api/auth/guest-demo/start/', async (route) => {
          await held;
          await route.continue();
        });
        const pressed = page.locator('main button:disabled');
        await button.click();
        await expect(pressed.filter({ hasText: 'Starting demo' })).toHaveCount(2);
        release();
        await expect(page).toHaveURL(/\/app\/fields-beds/);
      });

      for (const failure of [
        { state: 'blocked', status: 429, body: { retry_after: 125 }, message: 'was started recently' },
        { state: 'failed', status: 500, body: {}, message: 'server error' },
      ]) {
        test(`explains a ${failure.state} start from the ${section} button`, async ({ page }, testInfo) => {
          await page.route('**/api/auth/guest-demo/start/', (route) => route.fulfill({
            status: failure.status, contentType: 'application/json', body: JSON.stringify(failure.body),
          }));
          await page.goto('/en');
          const button = page.getByRole('button', { name, exact: true });
          await expect(button).toBeVisible();
          await page.evaluate(translatePage, { observe: true });
          await button.click();
          await expect(page.getByRole('alert')).toContainText(failure.message);
          const countdown = page.locator('main button').filter({ hasText: 'Demo available again in 3 min' });
          await expect(countdown).toHaveCount(failure.state === 'blocked' ? 2 : 0);
          await expect(page.getByText('could not be displayed')).toHaveCount(0);
          await page.screenshot({ path: testInfo.outputPath(`translated-${section}-${failure.state}.png`) });
        });
      }
    }
  });
}
