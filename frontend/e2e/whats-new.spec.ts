import { expect, test, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test';
import {
  fillLoginForm, invokeE2EAction, resetE2EScenario, submitLoginFormAndAwaitApp, type LoginCredentials,
} from './utils';
import crops from '../src/i18n/locales/de/crops.json' with { type: 'json' };

// Synthetic publication timeline through the real activation service
// (accounts/e2e_whats_new.py); two accounts and two browser contexts.
const SCENARIO = 'whats-new-timeline';
const OVERVIEW_WAIT_MS = 4_000;
const highlights = ['alpha', 'beta', 'gamma', 'delta'].map(key => ({ key }));
const fix = { key: 'fix', category: 'fixed', highlight: false };
const epsilon = { key: 'epsilon' };

test.describe.configure({ mode: 'serial' });

/** `version` is the application version the synthetic deployment runs. */
async function publish(
  request: APIRequestContext, release: string, entries: object[], version: string, activatedAt?: Date,
  summaries: object[] = [],
) {
  await invokeE2EAction(request, 'whats_new_publish', {
    scenario_id: SCENARIO, release, entries, version, activated_at: activatedAt?.toISOString(), summaries,
  });
}

/** Localised date with optional hours, minutes, seconds and an occurrence number. */
const releaseName = (version: string) =>
  new RegExp(`^Version ${version.replaceAll('.', '[.]')} · \\d{1,2}\\. \\p{L}+ \\d{4}(?: um \\d{2}:\\d{2}(?::\\d{2}(?: \\([1-9]\\d*\\))?)?)?$`, 'u');

/** Date-first history section heading with secondary vX.Y.Z version label. */
const historyHeadingName = (version: string) =>
  new RegExp(`^\\d{1,2}\\. \\p{L}+ \\d{4}(?: um \\d{2}:\\d{2}(?::\\d{2}(?: \\([1-9]\\d*\\))?)?)? v${version.replaceAll('.', '[.]')}$`, 'u');

async function signIn(browser: Browser, user: LoginCredentials): Promise<Page> {
  const context = await browser.newContext({ locale: 'de-DE', timezoneId: 'UTC' });
  const page = await context.newPage();
  await page.goto('/login');
  await fillLoginForm(page, user);
  await submitLoginFormAndAwaitApp(page, user);
  return page;
}

const overview = (page: Page) => page.getByRole('dialog', { name: 'OpenFarmPlanner wurde aktualisiert' });
const history = (page: Page) => page.getByRole('dialog', { name: 'Was ist neu?' });
const menuButton = (page: Page) => page.getByRole('button', { name: /^Mehr(, neue Updates verfügbar)?$/ });

async function expectNoOverview(page: Page) {
  await page.waitForTimeout(OVERVIEW_WAIT_MS);
  await expect(overview(page)).toHaveCount(0);
}

async function openHistory(page: Page) {
  await menuButton(page).click();
  await page.getByRole('menuitem', { name: /Was ist neu\?/ }).click();
  return history(page);
}

async function expectFocusAndTab(page: Page, target: Locator) {
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect.poll(() => target.evaluate(element => element instanceof HTMLButtonElement
    ? getComputedStyle(element).outlineStyle === 'solid'
    : Boolean(element.closest('.Mui-focused')))).toBe(true);
  await page.keyboard.press('Tab');
  await expect(target).not.toBeFocused();
  await expect.poll(() => page.evaluate(() => {
    const active = document.activeElement;
    return active !== document.body && Boolean(active?.getClientRects().length)
      && !active?.closest('[role="dialog"]');
  })).toBe(true);
}

test('overview, history and account isolation follow the activated timeline', async ({ browser, request }) => {
  test.setTimeout(240_000);
  await resetE2EScenario(request, SCENARIO);
  const fixture = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials; invitee: LoginCredentials };
  try {
    await publish(request, 'r1', [...highlights, fix], '1.8.0');

    const first = await signIn(browser, fixture.admin);
    const dialog = overview(first);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toHaveAccessibleDescription(releaseName('1.8.0'));
    await expect(dialog.getByRole('heading', { name: /^Version / })).toHaveCount(0);
    await expect(dialog.getByRole('listitem')).toHaveCount(3);
    await expect(dialog.getByText('Neuerung fix (de)')).toHaveCount(0);
    // 5 unread entries published, 3 shown -> 2 additional unread remain.
    await expect(dialog.getByRole('button', { name: '2 weitere Neuerungen ansehen' })).toBeFocused();
    await first.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(menuButton(first)).toHaveAccessibleName('Mehr, neue Updates verfügbar');
    // Until the dashboard finishes its first load, no main controls follow the menu button, so Tab would leave the document (#2328).
    await expect(first.getByRole('button', { name: 'Aufgabe hinzufügen' })).toBeVisible();
    await expectFocusAndTab(first, menuButton(first));

    // A restored session and a second browser context of the same account see no repeat.
    await first.reload();
    await expectNoOverview(first);
    const second = await signIn(browser, fixture.admin);
    await expectNoOverview(second);

    const firstHistory = await openHistory(second);
    await expect(firstHistory.getByRole('heading', { level: 3 })).toHaveCount(1);
    await expect(firstHistory.getByRole('region')).toHaveAccessibleName(historyHeadingName('1.8.0'));
    await expect(firstHistory.getByRole('heading', { name: 'Behoben' })).toBeVisible();
    await expect(firstHistory.getByText('Neuerung delta (de)')).toBeVisible();
    await expect(firstHistory.getByText('Ungelesen')).toHaveCount(2);
    await firstHistory.getByRole('button', { name: 'Schließen' }).press('Enter');
    await expect(menuButton(second)).toHaveAccessibleName('Mehr');
    await expectFocusAndTab(second, menuButton(second));
    await first.reload();
    await expect(menuButton(first)).toHaveAccessibleName('Mehr');

    // An unchanged-version hotfix with a new highlight opens its own overview at once.
    await publish(request, 'r2', [...highlights, fix, epsilon], '1.8.0');
    await first.reload();
    await expect(overview(first)).toBeVisible({ timeout: 15_000 });
    await expect(overview(first)).toHaveAccessibleDescription(releaseName('1.8.0'));
    await expect(overview(first).getByRole('listitem')).toHaveCount(1);
    await expect(overview(first).getByText('Neuerung epsilon (de)')).toBeVisible();
    // Zero additional unread entries remain -> unnumbered Read more label.
    await overview(first).getByRole('button', { name: 'Mehr lesen' }).click();
    // The hotfix keeps its own section although it kept the version.
    const sections = history(first).getByRole('region');
    await expect(sections).toHaveCount(2);
    await expect(sections.nth(0)).toHaveAccessibleName(historyHeadingName('1.8.0'));
    await expect(sections.nth(1)).toHaveAccessibleName(historyHeadingName('1.8.0'));
    await expect(sections.nth(0).getByText('Neuerung epsilon (de)')).toBeVisible();
    await expect(sections.nth(0).getByText('Neuerung alpha (de)')).toHaveCount(0);
    await expect(sections.nth(1).getByText('Neuerung alpha (de)')).toBeVisible();

    // The other account missed both: one overview attributes each highlight to its own update.
    const other = await signIn(browser, fixture.invitee);
    const combined = overview(other);
    await expect(combined).toBeVisible({ timeout: 15_000 });
    await expect(combined).toHaveAccessibleDescription(/^Version 1\.8\.0 · /);
    const groups = combined.getByRole('region');
    await expect(groups).toHaveCount(2);
    await expect(groups.nth(0)).toHaveAccessibleName(releaseName('1.8.0'));
    await expect(groups.nth(0).getByRole('listitem')).toHaveCount(1);
    await expect(groups.nth(0).getByText('Neuerung epsilon (de)')).toBeVisible();
    await expect(groups.nth(1).getByRole('listitem')).toHaveCount(2);
    await expect(groups.nth(1).getByText('Neuerung alpha (de)')).toBeVisible();
    await expect(combined.getByRole('button', { name: '3 weitere Neuerungen ansehen' })).toBeVisible();
    await other.getByRole('button', { name: 'Schließen' }).last().click();

    // Switching the language keeps the account state; the history follows the new language.
    await other.goto('/app/account-settings#whats-new');
    await other.getByRole('combobox', { name: 'Sprache' }).click();
    await other.getByRole('option', { name: 'English', exact: true }).click();
    await expect(other.locator('html')).toHaveAttribute('lang', 'en');
    const toggle = other.getByRole('switch', { name: 'Show updates automatically' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await other.reload();
    await expect(other.getByRole('switch', { name: 'Show updates automatically' })).not.toBeChecked();
    await other.getByRole('button', { name: 'More, new updates available' }).click();
    await other.getByRole('menuitem', { name: /What's new\?/ }).click();
    const englishHistory = other.getByRole('dialog', { name: "What's new?" });
    await expect(englishHistory.getByRole('region')).toHaveCount(2);
    await expect(englishHistory.getByRole('region').first())
      .toHaveAccessibleName(/^\p{L}+ \d{1,2}, \d{4}.* v1\.8\.0$/u);
    // gamma, delta and the fix were neither in the overview nor in an opened history.
    await expect(englishHistory.getByText('Unread')).toHaveCount(3);
    await englishHistory.getByRole('button', { name: 'Close' }).click();
    await expect(overview(other)).toHaveCount(0);

    // A rollback keeps the entry in the history, marked as no longer available.
    await publish(request, 'r3-rollback', [highlights[0], fix], '1.8.0');
    const rolledBack = await openHistory(second);
    await expect(rolledBack.getByText('Nicht mehr verfügbar')).toHaveCount(4);
    await rolledBack.getByRole('button', { name: 'Schließen' }).click();

    // A redeploy restores them in their original sections and announces nothing.
    await publish(request, 'r4-redeploy', [...highlights, fix, epsilon], '1.8.0');
    const redeployed = await openHistory(second);
    await expect(redeployed.getByRole('region')).toHaveCount(2);
    await expect(redeployed.getByText('Nicht mehr verfügbar')).toHaveCount(0);
    await expect(redeployed.getByRole('region').nth(0).getByText('Neuerung epsilon (de)')).toBeVisible();
    await redeployed.getByRole('button', { name: 'Schließen' }).click();

    // A new version is named in the overview and gets its own section.
    await publish(request, 'r5', [...highlights, fix, epsilon, { key: 'zeta' }], '1.9.0');
    await first.reload();
    await expect(overview(first)).toBeVisible({ timeout: 15_000 });
    await expect(overview(first)).toHaveAccessibleDescription(releaseName('1.9.0'));
    await overview(first).getByRole('button', { name: 'Mehr lesen' }).click();
    const latest = history(first).getByRole('region');
    await expect(latest).toHaveCount(3);
    await expect(latest.nth(0)).toHaveAccessibleName(historyHeadingName('1.9.0'));
    await expect(latest.nth(0).getByText('Neuerung zeta (de)')).toBeVisible();
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('restored sessions return focus to an existing control after the overview and history', async ({ browser, request }) => {
  test.setTimeout(100_000);
  await resetE2EScenario(request, SCENARIO);
  const { admin } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials };
  try {
    const page = await signIn(browser, admin);
    await page.goto('/app/crops');
    const search = page.getByPlaceholder(crops.searchPlaceholder, { exact: true });
    const entries: { key: string }[] = [];
    async function openRestored(key: string, priorFocus?: Locator) {
      entries.push({ key });
      await publish(request, key, entries, '1.8.0');
      if (priorFocus) {
        let resume!: () => void;
        const gate = new Promise<void>(resolve => { resume = resolve; });
        await page.route(/\/auth\/account\/whats-new\/summary\/$/, async route => {
          await gate;
          await route.continue();
        }, { times: 1 });
        try {
          await page.reload();
          await expect(priorFocus).toBeVisible();
          await priorFocus.focus();
          await expect(priorFocus).toBeFocused();
        } finally {
          resume();
        }
      } else {
        await page.reload();
      }
      const dialog = overview(page);
      await expect(dialog).toBeVisible({ timeout: 15_000 });
      await expect(dialog.getByRole('button', { name: 'Mehr lesen' })).toBeFocused();
      return dialog;
    }

    const withPrior = await openRestored('close', search);
    const before = await page.evaluate(() => window.scrollY);
    await withPrior.getByRole('button', { name: 'Schließen', exact: true }).last().press('Enter');
    await expect(withPrior).toBeHidden();
    await expect(search).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    await expectFocusAndTab(page, search);

    await page.setViewportSize({ width: 375, height: 800 });
    const withoutPrior = await openRestored('icon');
    await withoutPrior.getByRole('button', { name: 'Schließen', exact: true }).first().press('Enter');
    await expect(withoutPrior).toBeHidden();
    await expectFocusAndTab(page, menuButton(page));

    await page.setViewportSize({ width: 1280, height: 800 });
    const withHistory = await openRestored('history', search);
    await withHistory.getByRole('button', { name: 'Mehr lesen' }).press('Enter');
    await expect(withHistory).toBeHidden();
    const timeline = history(page);
    await expect(timeline).toBeVisible();
    await expect.poll(() => timeline.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Tab');
    await expect.poll(() => timeline.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(timeline).toBeHidden();
    await expectFocusAndTab(page, search);

    await page.goto('/app/planting-plans');
    const planSearch = page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' });
    const withLink = await openRestored('link', planSearch);
    await withLink.getByRole('button', { name: 'Mehr lesen' }).press('Enter');
    await timeline.getByRole('link', { name: 'Meine Kulturen öffnen' }).first().press('Enter');
    await expect(page).toHaveURL(/\/app\/crops$/);
    await expect(timeline).toBeHidden();
    await expect(planSearch).toHaveCount(0);
    // Until its first load ends, the crop list shows a loading card without controls, so Tab would leave
    // the document (#2328).
    await expect(search).toBeVisible();
    await expectFocusAndTab(page, menuButton(page));

    const manualHistory = await openHistory(page);
    await expect(manualHistory).toBeVisible();
    await page.setViewportSize({ width: 375, height: 800 });
    await manualHistory.getByRole('button', { name: 'Schließen' }).press('Enter');
    await expect(manualHistory).toBeHidden();
    await expectFocusAndTab(page, menuButton(page));
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('distinguishes publications in the same day, minute and second', async ({ browser, request }) => {
  await resetE2EScenario(request, SCENARIO);
  const { admin } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials };
  const day = new Date();
  day.setUTCDate(day.getUTCDate() - 1);
  const at = (hours: number, minutes: number, seconds: number, milliseconds = 0) => {
    const date = new Date(day);
    date.setUTCHours(hours, minutes, seconds, milliseconds);
    return date;
  };
  const version = '1.8.0';
  const date = new Intl.DateTimeFormat('de-DE', { dateStyle: 'long', timeZone: 'UTC' }).format(day);
  const label = `Version ${version} · ${date}`;
  const publications = [
    { key: 'alpha', time: at(9, 59, 15), label: `${label} um 09:59`, historyLabel: `${date} um 09:59 v${version}` },
    { key: 'beta', time: at(10, 0, 11), label: `${label} um 10:00:11`, historyLabel: `${date} um 10:00:11 v${version}` },
    { key: 'gamma', time: at(10, 0, 35, 100), label: `${label} um 10:00:35 (1)`, historyLabel: `${date} um 10:00:35 (1) v${version}` },
    { key: 'omega', time: at(10, 0, 35, 400), label: `${label} um 10:00:35 (2)`, historyLabel: `${date} um 10:00:35 (2) v${version}` },
    { key: 'zeta', time: at(10, 0, 35, 400), label: `${label} um 10:00:35 (3)`, historyLabel: `${date} um 10:00:35 (3) v${version}` },
  ];
  try {
    for (const [index, publication] of publications.entries()) {
      await publish(request, `precision-${index}`, publications.slice(0, index + 1).map(({ key }) => ({ key })),
        version, publication.time);
    }

    const page = await signIn(browser, admin);
    const dialog = overview(page);
    await expect(dialog).toHaveAccessibleDescription(label, { timeout: 15_000 });
    const groups = dialog.getByRole('region');
    await expect(groups).toHaveCount(3);
    // The first two share the exact instant, but gamma sorts first by entry name.
    await expect(groups.nth(2)).toHaveAccessibleName(publications[2].label);
    for (const publication of publications.slice(2)) {
      const group = dialog.getByRole('region', { name: publication.label, exact: true });
      await expect(group.getByRole('listitem')).toHaveCount(1);
      await expect(group.getByText(`Neuerung ${publication.key} (de)`)).toBeVisible();
    }

    await dialog.getByRole('button', { name: '2 weitere Neuerungen ansehen' }).click();
    const timeline = history(page);
    const sections = timeline.getByRole('region');
    await expect(sections).toHaveCount(5);
    for (const [index, publication] of publications.slice(0, 3).reverse().entries()) {
      await expect(sections.nth(index + 2)).toHaveAccessibleName(publication.historyLabel);
    }
    for (const publication of publications) {
      const section = timeline.getByRole('region', { name: publication.historyLabel, exact: true });
      await expect(section).toHaveAccessibleName(historyHeadingName(version));
      await expect(section.getByText(`Neuerung ${publication.key} (de)`)).toBeVisible();
    }
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('shows 12 remaining unread updates in the overview and renders the compact activity feed (#2392)', async ({ browser, request }) => {
  test.setTimeout(120_000);
  await resetE2EScenario(request, SCENARIO);
  const { admin } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials };
  try {
    const firstBatch = [
      { key: 'hl-1', category: 'new', highlight: true, title: true, link: '/app/graphic-planning' },
      { key: 'hl-2', category: 'new', highlight: true, title: true, link: '/app/crops' },
      ...Array.from({ length: 5 }, (_, i) => ({
        key: `imp-${i + 1}`,
        category: 'improved',
        highlight: false,
        title: i < 3,
        details: i < 2,
        link: i === 0 ? '/app/suppliers' : '/app/crops',
      })),
    ];
    await publish(request, 'batch-1', firstBatch, '1.8.0');
    const secondBatch = [
      ...firstBatch,
      { key: 'hl-3', category: 'new', highlight: true, title: true, link: '/app/graphic-planning' },
      { key: 'hl-4', category: 'new', highlight: true, title: true, link: '/app/planting-plans' },
      { key: 'hl-5', category: 'new', highlight: true, title: false, link: '/app/fields-beds' },
      ...Array.from({ length: 5 }, (_, i) => ({
        key: `fix-${i + 1}`,
        category: 'fixed',
        highlight: false,
        title: i < 2,
        details: i === 0,
        link: i === 0 ? '/app/harvests' : null,
      })),
    ];
    await publish(request, 'batch-2', secondBatch, '1.9.0');

    const page = await signIn(browser, admin);
    const dialog = overview(page);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByRole('listitem')).toHaveCount(3);
    // 5 highlights + 10 other unread = 15; 3 shown -> 12 remaining.
    await expect(dialog.getByRole('button', { name: '12 weitere Neuerungen ansehen' })).toBeVisible();
    // Dismissing leaves the 12 omitted entries unread.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(menuButton(page)).toHaveAccessibleName('Mehr, neue Updates verfügbar');
    await page.reload();
    await expectNoOverview(page);

    const timeline = await openHistory(page);
    await expect(timeline.getByRole('region')).toHaveCount(2);
    await expect(timeline.getByText('Beta')).toHaveCount(2);
    await expect(timeline.getByText('Ungelesen')).toHaveCount(12);
    // Routine entry with details expands inline via its chevron and exposes its secondary link.
    const routineToggle = timeline.getByRole('button', { name: 'Details zu Titel imp-1 (de) anzeigen' });
    await expect(routineToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(timeline.getByRole('link', { name: 'Lieferanten öffnen' })).toHaveCount(0);
    await routineToggle.click();
    await expect(timeline.getByRole('button', { name: 'Details zu Titel imp-1 (de) ausblenden' }))
      .toHaveAttribute('aria-expanded', 'true');
    await expect(timeline.getByRole('link', { name: 'Lieferanten öffnen' })).toBeVisible();
    // Entry without details has no disclosure button.
    await expect(timeline.getByRole('button', { name: /Details zu Titel imp-3/ })).toHaveCount(0);
    // Check no horizontal overflow across desktop, phone portrait and phone landscape.
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 375, height: 800 },
      { width: 800, height: 375 },
    ]) {
      await page.setViewportSize(viewport);
      const overflows = await timeline.evaluate((node) => node.scrollWidth > node.clientWidth + 1);
      expect(overflows, `overflow at ${viewport.width}x${viewport.height}`).toBe(false);
    }
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('shows the release summary by area and keeps moderator-only entries from other accounts (#2718)', async ({ browser, request }) => {
  test.setTimeout(120_000);
  await resetE2EScenario(request, SCENARIO);
  const { admin, invitee } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted', library_moderator: true,
  }) as { admin: LoginCredentials; invitee: LoginCredentials };
  try {
    await publish(request, 'summary-1', [
      { key: 'import' },
      { key: 'graphic' },
      { key: 'tweak', category: 'improved', highlight: false },
      { key: 'queue', category: 'improved', highlight: false, audience: 'moderators' },
    ], '1.8.0', undefined, [{ key: 'release', covers: ['import', 'graphic'], areas: 3 }]);

    const page = await signIn(browser, invitee);
    const dialog = overview(page);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toHaveAccessibleDescription(releaseName('1.8.0'));
    const areas = dialog.getByRole('list').getByRole('listitem');
    await expect(areas).toHaveCount(3);
    await expect(areas.nth(0)).toHaveText('Bereich 1 release: Zusammenfassung 1 von release (de).');
    await expect(areas.nth(2)).toHaveText('Bereich 3 release: Zusammenfassung 3 von release (de).');
    await expect(dialog.getByText('Neuerung import (de)')).toHaveCount(0);
    await expect(dialog.getByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).toBeVisible();
    const seeAll = dialog.getByRole('button', { name: 'Alle Änderungen ansehen' });
    await expect(seeAll).toBeFocused();
    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      const overflows = await dialog.evaluate(node => [...node.querySelectorAll('.MuiDialog-paper, .MuiDialogContent-root')]
        .some(element => element.scrollWidth > element.clientWidth + 1));
      expect(overflows, `overflow at ${viewport.width}x${viewport.height}`).toBe(false);
      await expect(seeAll).toBeFocused();
    }
    await page.setViewportSize({ width: 375, height: 800 });
    await page.screenshot({ path: test.info().outputPath('summary-overview-375.png') });
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Schließen', exact: true }).last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // Showing the summary marks nothing as read.
    await expect(menuButton(page)).toHaveAccessibleName('Mehr, neue Updates verfügbar');
    await page.setViewportSize({ width: 1440, height: 900 });

    const timeline = await openHistory(page);
    await expect(timeline.getByRole('heading', { name: 'Auf einen Blick' })).toBeVisible();
    await expect(timeline.getByText('Bereich 2 release:')).toBeVisible();
    await expect(timeline.getByText('Ungelesen')).toHaveCount(3);
    await expect(timeline.getByText('Neuerung queue (de)')).toHaveCount(0);
    await timeline.getByRole('button', { name: 'Schließen' }).click();
    await expect(menuButton(page)).toHaveAccessibleName('Mehr');

    // The moderator sees the moderation entry; a reload never repeats the summary.
    const moderator = await signIn(browser, admin);
    await expect(overview(moderator)).toBeVisible({ timeout: 15_000 });
    await overview(moderator).getByRole('button', { name: 'Alle Änderungen ansehen' }).click();
    await expect(history(moderator).getByText('Neuerung queue (de)')).toBeVisible();
    await expect(history(moderator).getByText('Ungelesen')).toHaveCount(4);
    await page.reload();
    await expectNoOverview(page);
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('shows the summaries of every missed release, three at most, under the legal block (#2869)', async ({ browser, request }) => {
  test.setTimeout(180_000);
  await resetE2EScenario(request, SCENARIO);
  const { invitee } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { invitee: LoginCredentials };
  const releases = ['1.8.0', '1.9.0', '1.10.0', '1.11.0'];
  const entries: object[] = [];
  const summaries: object[] = [];
  try {
    for (const [index, version] of releases.entries()) {
      const key = `rel-${index + 1}`;
      entries.push({ key: `${key}-a` }, { key: `${key}-fix`, category: 'fixed', highlight: false });
      summaries.push({ key, covers: [`${key}-a`], areas: index === 3 ? 2 : 1 });
      const notices = index === 3
        ? [{ key: 'privacy-one', legal: 'privacy', category: 'improved', link: null, details: false }] : [];
      await publish(request, `missed-${index + 1}`, [...entries, ...notices], version, undefined, [...summaries]);
    }

    const page = await signIn(browser, invitee);
    const dialog = overview(page);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    // Four missed summaries: the newest three, newest first, each under its own version and date.
    const headings = dialog.getByRole('heading', { name: /^Version / });
    await expect(headings).toHaveCount(3);
    await expect(headings.nth(0)).toHaveText(releaseName('1.11.0'));
    await expect(headings.nth(1)).toHaveText(releaseName('1.10.0'));
    await expect(headings.nth(2)).toHaveText(releaseName('1.9.0'));
    await expect(dialog).toHaveAccessibleDescription(/^Versionen 1\.9\.0, 1\.10\.0 und 1\.11\.0 · /);
    await expect(dialog.getByText('Bereich 1 rel-1:')).toHaveCount(0);
    await expect(dialog.getByText('Bereich 1 rel-2:')).toBeVisible();
    await expect(dialog.getByText('Bereich 2 rel-4:')).toBeVisible();
    await expect(dialog.getByText('Dazu kommen viele kleinere Verbesserungen und Korrekturen.')).toHaveCount(1);
    // The legal block stays above every summary.
    const block = dialog.getByRole('region', { name: 'Rechtliche Änderungen' });
    const blockBox = await block.boundingBox();
    const firstBox = await headings.nth(0).boundingBox();
    expect(blockBox && firstBox && blockBox.y + blockBox.height <= firstBox.y).toBe(true);
    const seeAll = dialog.getByRole('button', { name: 'Alle Änderungen ansehen' });
    await expect(seeAll).toBeFocused();
    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      const overflows = await dialog.evaluate(node => [...node.querySelectorAll('.MuiDialog-paper, .MuiDialogContent-root')]
        .some(element => element.scrollWidth > element.clientWidth + 1));
      expect(overflows, `overflow at ${viewport.width}x${viewport.height}`).toBe(false);
      // The content scrolls inside the dialog; both buttons stay reachable.
      await expect(seeAll).toBeInViewport();
      await expect(dialog.getByRole('button', { name: 'Schließen', exact: true }).last()).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath(`summaries-overview-${viewport.width}x${viewport.height}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Presented once; the fourth summary stays in the history, reachable from "Alle Änderungen ansehen".
    await page.reload();
    await expectNoOverview(page);
    const timeline = await openHistory(page);
    await expect(timeline.getByRole('heading', { name: 'Auf einen Blick' })).toHaveCount(4);
    await expect(timeline.getByText('Bereich 1 rel-1:')).toBeVisible();
    await timeline.getByRole('button', { name: 'Schließen' }).click();

    // A later release shows only its own summary beside the highlights of a still newer release
    // without a summary; the earlier summaries were already presented.
    const later = [...summaries, { key: 'rel-5', covers: ['rel-5-a'], areas: 1 }];
    await publish(request, 'missed-5', [...entries, { key: 'rel-5-a' }], '1.12.0', undefined, later);
    await publish(request, 'missed-6', [...entries, { key: 'rel-5-a' }, { key: 'rel-6-a' }], '1.13.0',
      undefined, later);
    await page.goto('/app/dashboard');
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const sectionHeadings = dialog.getByRole('heading', { name: /^Version / });
    await expect(sectionHeadings).toHaveCount(2);
    await expect(sectionHeadings.nth(0)).toHaveText(releaseName('1.13.0'));
    await expect(sectionHeadings.nth(1)).toHaveText(releaseName('1.12.0'));
    await expect(dialog.getByText('Neuerung rel-6-a (de)')).toBeVisible();
    await expect(dialog.getByText('Bereich 1 rel-5:')).toBeVisible();
    await expect(dialog.getByText('Bereich 1 rel-4:')).toHaveCount(0);
    await expect(dialog.getByText('Neuerung rel-5-a (de)')).toHaveCount(0);
    await page.setViewportSize({ width: 800, height: 375 });
    await expect(dialog.getByRole('button', { name: 'Alle Änderungen ansehen' })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath('summaries-and-highlights-800x375.png') });
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('announces privacy policy and terms changes in their own overview block, also with automatic updates off (#2868)', async ({ browser, request }) => {
  test.setTimeout(240_000);
  await resetE2EScenario(request, SCENARIO);
  const { invitee } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { invitee: LoginCredentials };
  const legal = (key: string, document: 'privacy' | 'terms') => ({
    key, legal: document, category: 'improved', link: null, details: false,
  });
  const overviewIn = (page: Page, name: string) => page.getByRole('dialog', { name });
  const expectNoDialog = async (page: Page) => {
    await page.waitForTimeout(OVERVIEW_WAIT_MS);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  const switchLanguage = async (page: Page, option: string) => {
    await page.goto('/app/account-settings#whats-new');
    await page.getByRole('combobox', { name: /^(Sprache|Language|Taal)$/ }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  const summaries = [
    { key: 'release', covers: ['a', 'b'], areas: 2 },
    { key: 'release-2', covers: ['c'], areas: 2 },
  ];
  try {
    // The release summary ignores the privacy change; the overview still announces it, above the summary.
    await publish(request, 'legal-1', [{ key: 'a' }, { key: 'b' }, legal('privacy-one', 'privacy')], '1.8.0',
      undefined, [summaries[0]]);
    const page = await signIn(browser, invitee);
    const dialog = overview(page);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const block = dialog.getByRole('region', { name: 'Rechtliche Änderungen' });
    await expect(block.getByText('Neuerung privacy-one (de)')).toBeVisible();
    const blockBox = await block.boundingBox();
    const areaBox = await dialog.getByText('Bereich 1 release:').boundingBox();
    expect(blockBox && areaBox && blockBox.y + blockBox.height <= areaBox.y).toBe(true);
    const privacyLink = block.getByRole('link', { name: 'Datenschutzerklärung lesen' });
    await expect(privacyLink).toHaveAttribute('href', /\/datenschutz$/);
    await expect(privacyLink).toHaveAttribute('target', '_blank');

    // Keyboard: the link is reachable, opens the policy in a new tab and leaves the overview untouched.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(privacyLink).toBeFocused();
    const popupPromise = page.context().waitForEvent('page');
    await page.keyboard.press('Enter');
    const popup = await popupPromise;
    await expect(popup).toHaveURL(/\/datenschutz$/);
    await popup.close();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Alle Änderungen ansehen' })).toBeVisible();
    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      const overflows = await dialog.evaluate(node => [...node.querySelectorAll('.MuiDialog-paper, .MuiDialogContent-root')]
        .some(element => element.scrollWidth > element.clientWidth + 1));
      expect(overflows, `overflow at ${viewport.width}x${viewport.height}`).toBe(false);
      await expect(privacyLink).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath(`legal-overview-${viewport.width}x${viewport.height}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    // Shown once: a reload does not repeat it, and the history keeps it (still unread) with its link.
    await page.reload();
    await expectNoOverview(page);
    const timeline = await openHistory(page);
    await expect(timeline.getByRole('link', { name: 'Datenschutzerklärung lesen' })).toHaveAttribute('href', /\/datenschutz$/);
    await timeline.getByRole('button', { name: 'Schließen' }).click();

    // English, updates switched off: only the legal block, never the summary or highlights.
    await switchLanguage(page, 'English');
    const toggle = page.getByRole('switch', { name: 'Show updates automatically' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await publish(request, 'legal-2', [
      { key: 'a' }, { key: 'b' }, legal('privacy-one', 'privacy'), legal('terms-two', 'terms'), { key: 'c' },
    ], '1.9.0', undefined, summaries);
    // The account settings are a project-independent route, which never opens an overview by itself.
    await page.goto('/app/dashboard');
    const english = overviewIn(page, 'OpenFarmPlanner has been updated');
    await expect(english).toBeVisible({ timeout: 15_000 });
    await expect(english.getByRole('region', { name: 'Legal changes' }).getByText('Neuerung terms-two (en)')).toBeVisible();
    await expect(english.getByRole('link', { name: 'Read the terms of use' })).toHaveAttribute('href', /\/en\/terms$/);
    await expect(english.getByText('Neuerung privacy-one (en)')).toHaveCount(0);
    await expect(english.getByText('Neuerung c (en)')).toHaveCount(0);
    await expect(english.getByText(/Zusammenfassung/)).toHaveCount(0);
    await expect(english.getByRole('button', { name: /^See \d+ more updates?$/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(english).toBeHidden();
    await page.reload();
    await expectNoDialog(page);

    // Opening the history first marks a notice read but does not remove it from the next overview.
    await publish(request, 'legal-3', [
      { key: 'a' }, { key: 'b' }, legal('privacy-one', 'privacy'), legal('terms-two', 'terms'), { key: 'c' },
      legal('privacy-three', 'privacy'),
    ], '1.10.0', undefined, summaries);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: 'More, new updates available' }).click();
    await page.getByRole('menuitem', { name: /What's new\?/ }).click();
    const englishHistory = page.getByRole('dialog', { name: "What's new?" });
    await expect(englishHistory.getByText('Neuerung privacy-three (en)')).toBeVisible();
    await englishHistory.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible();
    await page.reload();
    const again = overviewIn(page, 'OpenFarmPlanner has been updated');
    await expect(again).toBeVisible({ timeout: 15_000 });
    await expect(again.getByRole('region', { name: 'Legal changes' }).getByText('Neuerung privacy-three (en)')).toBeVisible();
    await expect(again.getByRole('link', { name: 'Read the privacy policy' })).toHaveAttribute('href', /\/en\/privacy$/);
    await page.keyboard.press('Escape');
    await page.reload();
    await expectNoDialog(page);

    // Dutch: the link follows the UI language.
    await switchLanguage(page, 'Nederlands');
    await publish(request, 'legal-4', [
      { key: 'a' }, { key: 'b' }, legal('privacy-one', 'privacy'), legal('terms-two', 'terms'), { key: 'c' },
      legal('privacy-three', 'privacy'), legal('terms-four', 'terms'),
    ], '1.11.0', undefined, summaries);
    await page.goto('/app/dashboard');
    const dutch = overviewIn(page, 'OpenFarmPlanner is bijgewerkt');
    await expect(dutch).toBeVisible({ timeout: 15_000 });
    await expect(dutch.getByRole('link', { name: 'De gebruiksvoorwaarden lezen' })).toHaveAttribute('href', /\/nl\/voorwaarden$/);
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('explains a terms change on the consent page and does not announce it again (#2925)', async ({ browser, request }) => {
  test.setTimeout(120_000);
  await resetE2EScenario(request, SCENARIO);
  const { admin } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials };
  const notice = (key: string, document: 'privacy' | 'terms', consent_version?: string) => ({
    key, legal: document, consent_version, category: 'improved', link: null,
  });
  try {
    await invokeE2EAction(request, 'outdate_terms_consent', { scenario_id: SCENARIO, accepted_version: '2000-01-01' });
    await publish(request, 'consent-1', [
      notice('terms-earlier', 'terms', '2026-01-31'),
      notice('terms-current', 'terms', '2026-07-15'),
      notice('privacy-one', 'privacy'),
    ], '1.8.0');

    const context = await browser.newContext({ locale: 'de-DE', timezoneId: 'UTC' });
    const page = await context.newPage();
    await page.goto('/login');
    await fillLoginForm(page, admin);
    await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
    const heading = page.getByRole('heading', { level: 1, name: 'Die Nutzungsbedingungen wurden aktualisiert' });
    await expect(heading).toBeFocused({ timeout: 15_000 });
    const changes = page.getByRole('region', { name: 'Was sich geändert hat' });
    await expect(changes.getByRole('heading', { level: 3 }))
      .toHaveText(['Fassung vom 15. Juli 2026', 'Fassung vom 31. Januar 2026']);
    await expect(changes.getByText('Details zu terms-current (de).')).toBeVisible();
    await expect(changes.getByText('Neuerung privacy-one (de)')).toHaveCount(0);

    const link = page.getByRole('link', { name: 'Nutzungsbedingungen lesen' });
    const accept = page.getByRole('button', { name: 'Akzeptieren' });
    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(viewport);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `overflow at ${viewport.width}x${viewport.height}`).toBe(true);
      await page.getByRole('button', { name: 'Abmelden' }).scrollIntoViewIfNeeded();
      await expect(accept).toBeInViewport();
      await page.screenshot({
        path: test.info().outputPath(`consent-${viewport.width}x${viewport.height}.png`), fullPage: true,
      });
    }

    // Keyboard: the link follows the summary, then "Akzeptieren".
    await heading.focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(accept).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = overview(page);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog.getByText('Neuerung privacy-one (de)')).toBeVisible();
    await expect(dialog.getByText(/Neuerung terms-/)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.reload();
    await expectNoOverview(page);
    const timeline = await openHistory(page);
    await expect(timeline.getByText('Neuerung terms-current (de)')).toBeVisible();
    await expect(timeline.getByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveCount(2);
    await context.close();
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});

test('groups legal changes by document and targets language news to matching browsers (#3133)', async ({ browser, request }) => {
  test.setTimeout(180_000);
  await resetE2EScenario(request, SCENARIO);
  const { admin, invitee } = await invokeE2EAction(request, 'setup_demo', {
    scenario_id: SCENARIO, invitation_state: 'accepted',
  }) as { admin: LoginCredentials; invitee: LoginCredentials };
  const legalItem = (key: string, document: 'privacy' | 'terms') => ({
    key, legal: document, category: 'improved', link: null, details: false,
  });
  try {
    await publish(request, 'grouped-1', [legalItem('privacy-one', 'privacy')], '1.8.0');
    await publish(request, 'grouped-2', [
      legalItem('privacy-one', 'privacy'),
      legalItem('terms-one', 'terms'),
      legalItem('privacy-two', 'privacy'),
    ], '1.9.0');
    await publish(request, 'grouped-3', [
      legalItem('privacy-one', 'privacy'),
      legalItem('terms-one', 'terms'),
      legalItem('privacy-two', 'privacy'),
      legalItem('privacy-three', 'privacy'),
      { key: 'sv-ui', category: 'new', highlight: true, languages: ['sv'], details: false },
    ], '1.10.0');

    // German account + German browser: sees 2 grouped legal documents (privacy first, 1 link each),
    // does NOT see the Swedish-only entry in the overview.
    const german = await signIn(browser, admin);
    const dialog = overview(german);
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    const block = dialog.getByRole('region', { name: 'Rechtliche Änderungen' });
    await expect(block.getByRole('heading', { level: 4 })).toHaveText(['Datenschutzerklärung', 'Nutzungsbedingungen']);
    const lists = block.getByRole('list');
    await expect(lists).toHaveCount(2);
    await expect(lists.nth(0).getByRole('listitem')).toHaveCount(3);
    await expect(lists.nth(1).getByRole('listitem')).toHaveCount(1);
    await expect(block.getByRole('link', { name: 'Datenschutzerklärung lesen' })).toHaveCount(1);
    await expect(block.getByRole('link', { name: 'Nutzungsbedingungen lesen' })).toHaveCount(1);
    await expect(dialog.getByText('Neuerung sv-ui (de)')).toHaveCount(0);

    for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
      await german.setViewportSize(viewport);
      const overflows = await dialog.evaluate(node => [...node.querySelectorAll('.MuiDialog-paper, .MuiDialogContent-root')]
        .some(element => element.scrollWidth > element.clientWidth + 1));
      expect(overflows, `overflow at ${viewport.width}x${viewport.height}`).toBe(false);
      await german.screenshot({ path: test.info().outputPath(`grouped-legal-${viewport.width}x${viewport.height}.png`) });
    }
    await german.setViewportSize({ width: 1440, height: 900 });
    await german.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await german.reload();
    await expectNoOverview(german);

    // Full history still contains the Swedish-only entry and individual legal entries.
    const timeline = await openHistory(german);
    await expect(timeline.getByText('Neuerung sv-ui (de)')).toBeVisible();
    await expect(timeline.getByRole('link', { name: 'Datenschutzerklärung lesen' })).toHaveCount(3);
    await german.context().close();

    // English UI with a Swedish regional browser (`sv-SE`): sees the Swedish-only entry in the overview.
    const swedishContext = await browser.newContext({ locale: 'sv-SE', timezoneId: 'UTC' });
    const swedish = await swedishContext.newPage();
    await swedish.addInitScript(() => {
      window.localStorage.setItem('ui.language', 'en');
      window.localStorage.setItem('ui.language.pendingChoice', 'en');
    });
    await swedish.goto('/login');
    await swedish.getByLabel('Email').fill(invitee.email);
    await swedish.locator('input[type="password"]').fill(invitee.password);
    await swedish.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(swedish).toHaveURL(/\/app\//, { timeout: 20_000 });
    const englishOverview = swedish.getByRole('dialog', { name: 'OpenFarmPlanner has been updated' });
    await expect(englishOverview).toBeVisible({ timeout: 15_000 });
    await expect(englishOverview.getByText('Neuerung sv-ui (en)')).toBeVisible();
    await expect(englishOverview.getByRole('heading', { level: 4 })).toHaveText(['Privacy policy', 'Terms of use']);
    await swedishContext.close();
  } finally {
    await resetE2EScenario(request, SCENARIO);
  }
});
