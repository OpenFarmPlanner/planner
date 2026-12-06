import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { MAIN_ROUTES, submitLoginFormAndAwaitApp, waitForPageStable } from './utils';

const backendPort = process.env.BACKEND_PORT ?? '8000';
const e2eToken = process.env.E2E_TEST_TOKEN || 'openfarmplanner-e2e-token';
const apiBase = `http://127.0.0.1:${backendPort}/api`;

const ROUTE_KEYS = ['dashboard', 'kulturen', 'anbauplaene', 'saatgutbedarf', 'lieferanten'] as const;
const routes = MAIN_ROUTES.filter((route) => ROUTE_KEYS.includes(route.key));

type OutlineSnapshot = {
  boxShadow: string;
  focusRegionVisible: string | null;
  outlineColor: string;
  outlineStyle: string;
};

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') {
      return;
    }
    const text = message.text();
    if (text.includes('Failed to load resource')) {
      return;
    }
    errors.push(`console.error: ${text}`);
  });
  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  return errors;
}

async function loginWithFreshProject(
  page: Page,
  request: APIRequestContext,
  scenarioPrefix: string,
): Promise<void> {
  const scenario = `${scenarioPrefix}-${Date.now()}`;
  const setupResponse = await request.post(`${apiBase}/__e2e__/invite-flow/`, {
    headers: { 'X-E2E-Token': e2eToken },
    data: { action: 'setup', scenario_id: scenario, invitation_state: 'pending' },
  });
  const setupText = await setupResponse.text();
  expect(setupResponse.ok(), `fixture setup -> ${setupResponse.status()}: ${setupText}`).toBeTruthy();
  const setup = JSON.parse(setupText) as { admin: { email: string; password: string } };

  await page.goto('/login');
  await page.getByLabel('E-Mail').fill(setup.admin.email);
  await page.locator('input[type="password"]').fill(setup.admin.password);
  await submitLoginFormAndAwaitApp(page);
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('activeProjectId'))).toBeTruthy();
}

async function readMainOutline(page: Page): Promise<OutlineSnapshot> {
  return page.locator('main').evaluate((main) => {
    const style = window.getComputedStyle(main);
    return {
      boxShadow: style.boxShadow,
      focusRegionVisible: main.getAttribute('data-ofp-focus-region-visible'),
      outlineColor: style.outlineColor,
      outlineStyle: style.outlineStyle,
    };
  });
}

test.describe('layout focus regions', () => {
  test('does not show a main-content focus line after clicking empty space', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await loginWithFreshProject(page, request, `focus-region-outline-${testInfo.workerIndex}`);

    for (const route of routes) {
      await page.goto(route.path);
      await waitForPageStable(page, route.ready);

      const main = page.locator('main');
      await expect(main).toBeVisible();
      const box = await main.boundingBox();
      expect(box).toBeTruthy();
      await main.click({
        position: {
          x: Math.max(1, Math.floor((box?.width ?? 2) - 2)),
          y: Math.max(1, Math.floor((box?.height ?? 2) - 2)),
        },
      });

      await expect.poll(() => readMainOutline(page)).toMatchObject({
        boxShadow: 'none',
        focusRegionVisible: null,
        outlineStyle: 'none',
      });
    }

    expect(errors).toEqual([]);
  });

  test('does not show a main-content focus line after a client-side route change', async ({ page, request }, testInfo) => {
    // Regression test: unlike the scenario above (which reloads via page.goto
    // for every route), the sidebar's <Link>-based navigation swaps the page
    // content without remounting the shared <main> region. If the previously
    // focused descendant unmounts as part of that swap, the browser can
    // implicitly move DOM focus back onto the (still mounted) <main>
    // container itself, which is exactly the case the CSS override in
    // theme.ts's MuiCssBaseline needs to suppress.
    const errors = trackConsoleErrors(page);
    await loginWithFreshProject(page, request, `focus-region-outline-nav-${testInfo.workerIndex}`);

    const first = routes[0];
    const second = routes[1];

    await page.goto(first.path);
    await waitForPageStable(page, first.ready);

    const main = page.locator('main');
    await expect(main).toBeVisible();
    const box = await main.boundingBox();
    expect(box).toBeTruthy();
    await main.click({
      position: {
        x: Math.max(1, Math.floor((box?.width ?? 2) - 2)),
        y: Math.max(1, Math.floor((box?.height ?? 2) - 2)),
      },
    });

    await page.locator(`a[href="${second.path}"]`).first().click();
    await waitForPageStable(page, second.ready);

    await expect.poll(() => readMainOutline(page)).toMatchObject({
      boxShadow: 'none',
      focusRegionVisible: null,
      outlineStyle: 'none',
    });

    expect(errors).toEqual([]);
  });
});

type FocusSnapshot = {
  inListbox: boolean;
  label: string;
  region: 'sidebar' | 'topbar' | 'main' | 'dialog' | 'none';
  role: string | null;
  visibleRing: boolean;
};

async function readFocus(page: Page): Promise<FocusSnapshot | null> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element || element === document.body) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    const onScreen = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
      && rect.top < window.innerHeight && rect.left < window.innerWidth;
    const region = element.closest('[role="dialog"], .MuiModal-root') ? 'dialog'
      : element.closest('aside') ? 'sidebar'
        : element.closest('header') ? 'topbar'
          : element.closest('main') ? 'main' : 'none';
    return {
      inListbox: Boolean(element.closest('[role="listbox"]')),
      label: (element.getAttribute('aria-label') ?? element.textContent ?? '').trim(),
      region,
      role: element.getAttribute('role'),
      // Each component draws its own ring (outline, shadow or MUI's focus
      // ripple); the browser's keyboard-focus state on an on-screen element
      // is what they all key off. The visual review checks the drawing.
      visibleRing: onScreen
        && (element.matches(':focus-visible') || element.classList.contains('Mui-focusVisible')),
    };
  });
}

async function expectFocusIn(page: Page, region: FocusSnapshot['region']): Promise<void> {
  await expect.poll(() => readFocus(page)).toMatchObject({ region, visibleRing: true });
}

async function pressUntil(
  page: Page,
  key: 'Tab' | 'Shift+Tab',
  reached: (focus: FocusSnapshot | null) => boolean,
  maxPresses: number,
): Promise<FocusSnapshot | null> {
  for (let press = 0; press < maxPresses; press += 1) {
    await page.keyboard.press(key);
    const focus = await readFocus(page);
    if (reached(focus)) {
      return focus;
    }
  }
  throw new Error(`${key} did not reach the expected control within ${maxPresses} presses`);
}

async function createCrop(page: Page, name: string, variety?: string): Promise<number> {
  const projectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
  const csrfToken = await page.evaluate(() =>
    document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '');
  const response = await page.request.post(`${apiBase}/crops/`, {
    headers: { 'X-CSRFToken': csrfToken, 'Content-Type': 'application/json', 'X-Project-Id': String(projectId) },
    data: {
      name,
      variety,
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing'],
      project: Number(projectId),
    },
  });
  expect(response.ok(), `POST /crops/ -> ${response.status()}: ${await response.text()}`).toBeTruthy();
  return (await response.json() as { id: number }).id;
}

test.describe('keyboard traversal across layout regions', () => {
  const dashboard = MAIN_ROUTES.find((route) => route.key === 'dashboard')!;

  test('Tab and Shift+Tab cross sidebar, topbar and main content; F6 still jumps between regions', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, `tab-regions-desktop-${testInfo.workerIndex}`);
    await page.goto(dashboard.path);
    await waitForPageStable(page, dashboard.ready);

    const lastSidebarLink = page.locator('aside').getByRole('link').last();
    await lastSidebarLink.focus();
    await page.keyboard.press('Tab');
    await expectFocusIn(page, 'topbar');
    await page.keyboard.press('Shift+Tab');
    await expect(lastSidebarLink).toBeFocused();

    const lastTopbarControl = page.locator('header button:visible').last();
    await lastTopbarControl.focus();
    await page.keyboard.press('Tab');
    await expectFocusIn(page, 'main');
    await page.keyboard.press('Shift+Tab');
    await expect(lastTopbarControl).toBeFocused();

    await page.keyboard.press('Tab');
    await expectFocusIn(page, 'main');
    await page.keyboard.press('F6');
    await expectFocusIn(page, 'sidebar');
    await page.keyboard.press('F6');
    await expectFocusIn(page, 'topbar');
    await page.keyboard.press('Shift+F6');
    await expectFocusIn(page, 'sidebar');
    expect(errors).toEqual([]);
  });

  test('on a phone, Tab runs from the topbar into the page and back without hidden stops', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 375, height: 800 });
    await loginWithFreshProject(page, request, `tab-regions-phone-${testInfo.workerIndex}`);
    await page.goto(dashboard.path);
    await waitForPageStable(page, dashboard.ready);

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Menü öffnen' })).toBeFocused();
    await expectFocusIn(page, 'topbar');

    const lastTopbarControl = page.locator('header button:visible').last();
    await lastTopbarControl.focus();
    await page.keyboard.press('Tab');
    await expectFocusIn(page, 'main');
    await page.keyboard.press('Shift+Tab');
    await expect(lastTopbarControl).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('the account form is reachable from the topbar and walkable in both directions', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, `tab-regions-account-${testInfo.workerIndex}`);
    await page.goto('/app/account-settings');
    const changeName = page.getByRole('button', { name: 'Anzeigename ändern' });
    await expect(changeName).toBeVisible();

    const lastTopbarControl = page.locator('header button:visible').last();
    await lastTopbarControl.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: /^Zurück zu / })).toBeFocused();
    await expectFocusIn(page, 'main');
    await page.keyboard.press('Shift+Tab');
    await expect(lastTopbarControl).toBeFocused();

    await changeName.focus();
    await page.keyboard.press('Tab');
    await expectFocusIn(page, 'main');
    await expect(changeName).not.toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(changeName).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expectFocusIn(page, 'main');
    expect(errors).toEqual([]);
  });

  test('a dialog keeps Tab inside and returns focus to its opener on close', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, `tab-regions-dialog-${testInfo.workerIndex}`);
    await page.goto(dashboard.path);
    await waitForPageStable(page, dashboard.ready);

    const opener = page.locator('header button:visible').last();
    await opener.focus();
    await page.keyboard.press('?');
    const help = page.getByRole('dialog', { name: /Tastenkürzel/ });
    await expect(help).toBeVisible();
    await expect(help.getByText('Nächstes oder vorheriges Bedienelement', { exact: true })).toBeVisible();

    for (const key of ['Tab', 'Shift+Tab'] as const) {
      for (let press = 0; press < 6; press += 1) {
        await page.keyboard.press(key);
        await expect.poll(() => readFocus(page)).toMatchObject({ region: 'dialog' });
      }
    }

    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await expect(opener).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('Tab reaches and leaves the Kulturen list in both directions', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, `tab-regions-crops-${testInfo.workerIndex}`);
    await createCrop(page, 'Tabmangold');
    await createCrop(page, 'Tabrettich');
    await page.goto('/app/crops');
    const list = page.getByRole('listbox', { name: 'Kulturen' });
    await expect(list.getByRole('option')).toHaveCount(2);

    await page.getByLabel('Kulturen suchen').focus();
    const option = await pressUntil(page, 'Tab', (focus) => focus?.role === 'option', 6);
    expect(option).toMatchObject({ region: 'main', visibleRing: true });

    await page.keyboard.press('ArrowDown');
    await expect.poll(() => readFocus(page)).toMatchObject({ role: 'option', label: expect.stringContaining('Tabrettich') });

    const afterList = await pressUntil(page, 'Tab', (focus) => Boolean(focus && !focus.inListbox), 6);
    expect(afterList).toMatchObject({ region: 'main', visibleRing: true });

    const backInList = await pressUntil(page, 'Shift+Tab', (focus) => focus?.role === 'option', 6);
    expect(backInList).toMatchObject({ label: expect.stringContaining('Tabrettich'), visibleRing: true });
    expect(errors).toEqual([]);
  });

  test('Kulturen selects and expands rows directly on desktop and phone', async ({ page, request }, testInfo) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, `crop-row-actions-${testInfo.workerIndex}`);
    const mangold = await createCrop(page, 'Tastaturmangold');
    const rubin = await createCrop(page, 'Tastaturmangold', 'Rubin');
    const rettich = await createCrop(page, 'Tastaturrettich');
    await page.goto(`/app/crops?cropId=${rettich}`);

    const list = page.getByRole('listbox', { name: 'Kulturen' });
    const row = list.getByRole('option', { name: 'Tastaturmangold', exact: true });
    const status = row.getByTestId('crop-list-library-status');
    await expect(list.getByRole('button', { name: /^Weitere Aktionen/ })).toHaveCount(0);
    await expect(list.getByRole('columnheader', { name: 'Aktionen', exact: true })).toHaveCount(0);
    await expect(row.getByText('(1)', { exact: true })).toBeVisible();
    const unusedRowWidth = (element: HTMLElement) => element.parentElement!.clientWidth - element.offsetWidth;
    expect(await row.evaluate(unusedRowWidth)).toBeLessThanOrEqual(1);

    await row.focus();
    await page.keyboard.press('ArrowRight');
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(list.getByRole('option', { name: /Rubin/ })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`cropId=${rettich}$`));
    await page.keyboard.press('ArrowLeft');
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await row.getByRole('button', { name: 'Kultur aufklappen', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`cropId=${rettich}$`));
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`cropId=${mangold}$`));
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(status).toBeFocused();
    await expect.poll(() => readFocus(page)).toMatchObject({ inListbox: true, visibleRing: true });
    await page.keyboard.press('Enter');
    const publishCulture = page.getByRole('dialog', { name: 'Kultur veröffentlichen', exact: true });
    await expect(publishCulture).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(publishCulture).toBeHidden();
    await expect(status).toBeFocused();
    await page.keyboard.press('F6');
    await expectFocusIn(page, 'sidebar');

    await page.setViewportSize({ width: 375, height: 800 });
    const openPicker = page.getByRole('button', { name: 'Kultur auswählen', exact: true });
    await openPicker.click();
    const picker = page.getByRole('dialog', { name: 'Kultur auswählen', exact: true });
    const phoneGroup = picker.getByRole('option', { name: 'Tastaturmangold', exact: true });
    await expect(picker.getByRole('button', { name: /^Weitere Aktionen/ })).toHaveCount(0);
    expect(await phoneGroup.evaluate(unusedRowWidth)).toBeLessThanOrEqual(1);
    await phoneGroup.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(phoneGroup).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('ArrowRight');
    await expect(phoneGroup).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('ArrowDown');
    const phoneVariety = picker.getByRole('option', { name: /Rubin/ });
    await expect(phoneVariety).toBeFocused();
    await expect(phoneVariety).toHaveAttribute('tabindex', '0');
    await expect(page).toHaveURL(new RegExp(`cropId=${mangold}$`));
    await page.keyboard.press('Space');
    await expect(picker).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`cropId=${rubin}$`));
    await expect(openPicker).toBeFocused();

    const detailActions = page.getByTestId('crop-detail-header');
    await expect(detailActions.getByRole('button', { name: 'Weitere Aktionen', exact: true })).toBeVisible();
    const publish = detailActions.getByTestId('crop-detail-publish-action');
    await publish.focus();
    await page.keyboard.press('Enter');
    const publishVariety = page.getByRole('dialog', { name: 'Sorte „Rubin“ veröffentlichen', exact: true });
    await expect(publishVariety).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(publishVariety).toBeHidden();
    await expect(publish).toBeFocused();
    expect(errors).toEqual([]);
  });
});
