import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import {
  fillLoginForm, invokeE2EAction, resetE2EScenario, submitLoginFormAndAwaitApp, type LoginCredentials,
} from './utils';

// Synthetic publication timeline through the real activation service
// (accounts/e2e_whats_new.py); two accounts and two browser contexts.
const SCENARIO = 'whats-new-timeline';
const OVERVIEW_WAIT_MS = 4_000;
const highlights = ['alpha', 'beta', 'gamma', 'delta'].map(key => ({ key }));
const fix = { key: 'fix', category: 'fixed', highlight: false };

test.describe.configure({ mode: 'serial' });

async function publish(request: APIRequestContext, release: string, entries: object[]) {
  await invokeE2EAction(request, 'whats_new_publish', { scenario_id: SCENARIO, release, entries });
}

async function signIn(browser: Browser, user: LoginCredentials): Promise<Page> {
  const context = await browser.newContext({ locale: 'de-DE' });
  const page = await context.newPage();
  await page.goto('/login');
  await fillLoginForm(page, user);
  await submitLoginFormAndAwaitApp(page, user);
  return page;
}

const overview = (page: Page) => page.getByRole('dialog', { name: 'Was ist neu?' });
const menuButton = (page: Page) => page.getByRole('button', { name: /^Mehr(, neue Updates verfügbar)?$/ });

async function expectNoOverview(page: Page) {
  await page.waitForTimeout(OVERVIEW_WAIT_MS);
  await expect(overview(page)).toHaveCount(0);
}

async function openHistory(page: Page) {
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: /Was ist neu\?/ }).click();
  return page.getByRole('dialog', { name: 'Was ist neu?' });
}

test('overview, history, cooldown and account isolation follow the activated timeline', async ({ browser, request }) => {
  test.setTimeout(180_000);
  await resetE2EScenario(request, SCENARIO);
  const fixture = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials; invitee: LoginCredentials };
  try {
    await publish(request, 'r1', [...highlights, fix]);

    const first = await signIn(browser, fixture.admin);
    const dialog = overview(first);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByRole('listitem')).toHaveCount(3);
    await expect(dialog.getByText('Neuerung fix (de)')).toHaveCount(0);
    await first.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(menuButton(first)).toHaveAccessibleName('Mehr, neue Updates verfügbar');

    // A restored session and a second browser context of the same account see no repeat.
    await first.reload();
    await expectNoOverview(first);
    const second = await signIn(browser, fixture.admin);
    await expectNoOverview(second);

    const history = await openHistory(second);
    await expect(history.getByRole('heading', { level: 3 })).toHaveCount(1);
    await expect(history.getByRole('heading', { name: 'Behoben' })).toBeVisible();
    await expect(history.getByText('Neuerung delta (de)')).toBeVisible();
    await expect(history.getByText('Ungelesen')).toHaveCount(2);
    await history.getByRole('button', { name: 'Schließen' }).click();
    await expect(menuButton(second)).toHaveAccessibleName('Mehr');
    await first.reload();
    await expect(menuButton(first)).toHaveAccessibleName('Mehr');

    // A second release within seven days updates the indicator but opens nothing.
    await publish(request, 'r2', [...highlights, fix, { key: 'epsilon' }]);
    await first.reload();
    await expectNoOverview(first);
    await expect(menuButton(first)).toHaveAccessibleName('Mehr, neue Updates verfügbar');

    await invokeE2EAction(request, 'whats_new_expire_cooldown', { scenario_id: SCENARIO });
    await first.reload();
    await expect(overview(first)).toBeVisible({ timeout: 15_000 });
    await expect(overview(first).getByRole('listitem')).toHaveCount(1);
    await expect(overview(first).getByText('Neuerung epsilon (de)')).toBeVisible();
    await overview(first).getByRole('button', { name: 'Mehr lesen' }).click();
    await expect(first.getByRole('dialog', { name: 'Was ist neu?' }).getByRole('heading', { level: 3 })).toHaveCount(2);

    // The other account inherits nothing and can opt out of the automatic overview.
    const other = await signIn(browser, fixture.invitee);
    await expect(overview(other)).toBeVisible({ timeout: 15_000 });
    await other.getByRole('button', { name: 'Schließen' }).last().click();
    await other.goto('/app/account-settings#whats-new');
    const toggle = other.getByRole('switch', { name: 'Updates automatisch anzeigen' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await other.reload();
    await expect(other.getByRole('switch', { name: 'Updates automatisch anzeigen' })).not.toBeChecked();

    // A rollback keeps the entry in the history, marked as no longer available.
    await publish(request, 'r3-rollback', [highlights[0], fix]);
    const rolledBack = await openHistory(second);
    await expect(rolledBack.getByText('Nicht mehr verfügbar')).toHaveCount(4);
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});
