import { expect, test, type Browser, type Page } from '@playwright/test';
import type { AccountHintsState } from '../src/auth/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

const mouseHint = 'Tipp: Rechtsklick auf eine Tabellenzeile öffnet weitere Aktionen.';
const touchHint = 'Tipp: Zeile länger gedrückt halten für weitere Aktionen.';
const settingsPath = '/app/account-settings';
const hintsPath = '/auth/account/hints/';
const legacyImport = /\/api\/auth\/account\/legacy-hints\/$/;
const hintKey = (user: number, context: string) => `ofp.contextMenuHintDismissed:user:${user}:context:${context}`;

const readState = (page: Page) => apiRequest<AccountHintsState>(page, 'GET', hintsPath);
const currentAccount = async (page: Page) => (await apiRequest<{ id: number }>(page, 'GET', '/auth/me/')).id;

test.use({ serviceWorkers: 'block' });

async function anotherBrowser(browser: Browser, page: Page) {
  const { cookies } = await page.context().storageState();
  return browser.newContext({
    storageState: { cookies, origins: [] }, locale: 'de-DE', serviceWorkers: 'block',
    viewport: { width: 1440, height: 900 }, baseURL: new URL(page.url()).origin,
  });
}

async function resetFromSettings(page: Page) {
  await page.goto(settingsPath);
  const saved = page.waitForResponse(response => response.url().endsWith(hintsPath)
    && response.request().method() === 'POST' && response.request().postDataJSON().event === 'reset');
  await page.getByRole('button', { name: 'Hinweise erneut anzeigen' }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByText('Die Hinweise wurden zurückgesetzt.')).toBeVisible();
}

async function firstDataRow(page: Page) {
  const row = page.locator('[role="row"][data-id]').first();
  await expect(row).toBeVisible();
  return row;
}

test('shares the mouse lesson between tables and browsers without moving an open menu', async ({ browser, page, request }) => {
  await loginWithDeterministicProject(page, request, 'account-table-hints', { demoProject: true, loginAsAdmin: true });
  await page.goto('/app/anbauplaene');
  const hint = page.getByText(mouseHint, { exact: true });
  await expect(hint).toBeVisible();
  const row = await firstDataRow(page);
  const initial = await row.boundingBox();
  await row.click({ button: 'right', position: { x: 24, y: 18 } });
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(hint).toBeVisible();
  expect((await row.boundingBox())?.y).toBeCloseTo(initial!.y, 1);
  await expect.poll(async () => (await readState(page)).retired).toEqual(['table-context-menu-mouse']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(hint).toBeHidden();
  await page.goto('/app/fields-beds');
  await expect(page.getByText(mouseHint)).toBeHidden();

  const second = await anotherBrowser(browser, page);
  try {
    const newDevice = await second.newPage();
    await newDevice.goto('/app/suppliers');
    await expect(newDevice.getByText('Reinsaat', { exact: true })).toBeVisible();
    await expect(newDevice.getByText(mouseHint)).toBeHidden();
    expect((await readState(newDevice)).retired).toEqual(['table-context-menu-mouse']);
    const { resolved_project_id: originalProject } = await apiRequest<{ resolved_project_id: number }>(
      newDevice, 'GET', '/auth/me/',
    );
    const otherProject = await apiRequest<{ id: number }>(newDevice, 'POST', '/projects/', { name: 'Zweiter Hinweishof' });
    await apiRequest(newDevice, 'POST', '/projects-switch/', { project_id: otherProject.id });
    await newDevice.evaluate(id => localStorage.setItem('activeProjectId', String(id)), otherProject.id);
    const year = new Date().getFullYear();
    await apiRequest(newDevice, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    await apiRequest(newDevice, 'POST', '/suppliers/', { name: 'Zweite Bezugsquelle' });
    await newDevice.goto('/app/suppliers');
    await expect(newDevice.getByText('Zweite Bezugsquelle')).toBeVisible();
    await expect(newDevice.getByText(mouseHint)).toBeHidden();
    expect((await readState(newDevice)).retired).toEqual(['table-context-menu-mouse']);
    const supplierRow = newDevice.getByRole('row').filter({ hasText: 'Zweite Bezugsquelle' });
    await supplierRow.focus();
    await supplierRow.press('Shift+F10');
    await expect(newDevice.getByRole('menu')).toBeVisible();
    await newDevice.keyboard.press('Escape');
    await expect(supplierRow).toBeFocused();
    await apiRequest(newDevice, 'POST', '/projects-switch/', { project_id: originalProject });
    await resetFromSettings(newDevice);
    await page.reload();
    await expect(page.getByText(mouseHint)).toBeVisible();
    await page.getByRole('note').filter({ hasText: mouseHint }).getByRole('button', { name: 'Schließen' }).click();
    await expect(page.getByText(mouseHint)).toBeHidden();
    await expect.poll(async () => (await readState(newDevice)).retired).toEqual(['table-context-menu-mouse']);
    await newDevice.goto('/app/anbauplaene');
    await expect(newDevice.getByText(mouseHint)).toBeHidden();

    // Another device resets and learns a gesture while this reset is in transit.
    await newDevice.goto(settingsPath);
    const { generation } = await readState(newDevice);
    const account = await currentAccount(newDevice);
    const statuses: number[] = [];
    newDevice.on('response', response => {
      if (response.url().endsWith(hintsPath) && response.request().method() === 'POST'
        && response.request().postDataJSON().event === 'reset') statuses.push(response.status());
    });
    await newDevice.route('**/api/auth/account/hints/', async route => {
      const changed = await apiRequest<AccountHintsState>(page, 'POST', hintsPath, {
        account, generation, event: 'reset',
      });
      await apiRequest(page, 'POST', hintsPath, {
        account, generation: changed.generation, event: 'used', hint: 'table-context-menu-mouse',
      });
      await route.continue();
    }, { times: 1 });
    await newDevice.getByRole('button', { name: 'Hinweise erneut anzeigen' }).click();
    await expect(newDevice.getByText('Die Hinweise wurden zurückgesetzt.')).toBeVisible();
    expect(statuses).toEqual([409, 200]);
    expect(await readState(newDevice)).toMatchObject({ generation: generation + 2, retired: [] });
  } finally {
    await second.close();
  }
});

test('imports recognized keys after acknowledgement and rejects a stale legacy browser after reset', async ({ browser, page, request }) => {
  await loginWithDeterministicProject(page, request, 'account-legacy-hints', { demoProject: true, loginAsAdmin: true });
  const user = await currentAccount(page);
  const legacy = [hintKey(user, 'plantingPlans'), hintKey(user, 'fieldsBeds'),
    hintKey(user, 'growing-areas-graphic:touch'), hintKey(user, 'growing-areas-graphic-optional-planning')];
  const ignored = [hintKey(user + 1000, 'plantingPlans'), hintKey(user, 'unknown'),
    'ofp.contextMenuHintDismissed:context:plantingPlans', 'ofp.shortcutHintSeen'];
  const seed = (keys: string[]) => page.evaluate(values => values.forEach(key => localStorage.setItem(key, '1')), keys);
  const stored = (keys: string[]) => page.evaluate(values => values.map(key => localStorage.getItem(key)), keys);
  await seed([...legacy, ...ignored]);
  await page.route(legacyImport, route => route.fulfill({ status: 503, body: '{}' }), { times: 1 });
  const failed = page.waitForResponse(legacyImport);
  await page.goto('/app/anbauplaene');
  expect((await failed).status()).toBe(503);
  await expect(page.getByText('Die Hinweise konnten nicht gespeichert werden. Versuche es erneut.')).toBeVisible();
  expect(await stored(legacy)).toEqual(legacy.map(() => '1'));
  await expect(page.getByText(mouseHint)).toBeHidden();
  const imported = page.waitForResponse(legacyImport);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect((await imported).ok()).toBe(true);
  await expect.poll(() => stored(legacy)).toEqual(legacy.map(() => null));
  expect(await stored(ignored)).toEqual(ignored.map(() => '1'));
  expect((await readState(page)).retired.sort()).toEqual([
    'graphic-context-menu-touch', 'graphic-optional-planning', 'table-context-menu-mouse',
  ]);

  const second = await anotherBrowser(browser, page);
  let release = () => {};
  try {
    const newDevice = await second.newPage();
    await seed([legacy[0]]);
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(legacyImport, async route => { await held; await route.continue(); }, { times: 1 });
    const pending = page.waitForRequest(legacyImport);
    const refused = page.waitForResponse(legacyImport);
    await page.reload();
    await pending;
    await resetFromSettings(newDevice);
    release();
    const response = await refused;
    expect(await response.json()).toMatchObject({ imported: false, state: { generation: 1, retired: [] } });
    expect(await stored([legacy[0]])).toEqual(['1']);
    await expect(page.getByText(mouseHint)).toBeVisible();
    expect((await readState(newDevice)).retired).toEqual([]);

    await apiRequest(page, 'POST', '/auth/logout/');
    await loginWithDeterministicProject(page, request, 'account-legacy-hints-second-user', {
      demoProject: true, loginAsAdmin: true,
    });
    expect(await currentAccount(page)).not.toBe(user);
    await page.goto('/app/anbauplaene');
    await expect(page.getByText(mouseHint)).toBeVisible();
    expect(await stored([legacy[0]])).toEqual(['1']);
    expect((await readState(page)).retired).toEqual([]);
  } finally {
    release();
    await second.close();
  }
});

test.describe('account table hints on touch', () => {
  test.use({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });

  test('retires only a successful long press and hides the tip after the menu closes', async ({ browserName, page, request }, info) => {
    test.skip(browserName !== 'chromium', 'The touch gesture uses Chromium CDP.');
    await loginWithDeterministicProject(page, request, 'account-touch-hints', { demoProject: true, loginAsAdmin: true });
    const account = await currentAccount(page);
    await apiRequest(page, 'POST', hintsPath, { account, generation: 0, event: 'dismissed', hint: 'table-context-menu-mouse' });
    await page.goto('/app/suppliers');
    const lesson = page.getByText(touchHint);
    await expect(lesson).toBeVisible();
    await expect(page.getByText(mouseHint)).toBeHidden();
    await page.screenshot({ path: info.outputPath('account-touch-hint.png'), animations: 'disabled' });
    const row = page.locator('tbody tr').first();
    await expect(row).toBeVisible();
    const box = (await row.boundingBox())!;
    const point = { x: box.x + 30, y: box.y + box.height / 2 };
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    expect((await readState(page)).retired).toEqual(['table-context-menu-mouse']);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await expect(page.getByRole('menu')).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(lesson).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(lesson).toBeHidden();
    await expect.poll(async () => (await readState(page)).retired).toEqual(['table-context-menu-mouse', 'table-context-menu-touch']);
    await page.goto('/app/fields-beds');
    await expect(page.getByText(touchHint)).toBeHidden();
  });
});
