import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';
import de from '../src/i18n/locales/de/navigation.json' with { type: 'json' };
import en from '../src/i18n/locales/en/navigation.json' with { type: 'json' };
import es from '../src/i18n/locales/es/navigation.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/navigation.json' with { type: 'json' };
import it from '../src/i18n/locales/it/navigation.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/navigation.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/navigation.json' with { type: 'json' };

test.use({ serviceWorkers: 'block' });

type Navigation = typeof de;
const LOCALES: Record<string, Navigation> = { de, en, fr, es, it, pt, nl };
const GROUPS = [
  ['masterData', ['fieldsAndBeds', 'crops', 'cropLibrary']],
  ['planning', ['plantingPlans', 'ganttChart', 'graphicPlanning']],
  ['harvest', ['yieldOverview', 'harvests']],
  ['procurement', ['seedDemand', 'youngPlantDemand', 'suppliers']],
] as const;

/** The accessible link names of each section, as the sidebar and the drawer expose them. */
const expectedSections = (navigation: Navigation) => GROUPS.map(([group, leaves]) => ({
  name: navigation.groups[group],
  links: leaves.map(leaf => (group === 'planning'
    ? `${navigation.groups.planning} · ${navigation.short[leaf]}`
    : navigation.short[leaf])),
}));

async function useLanguage(page: Page, code: string) {
  await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: code });
  await page.evaluate((language) => {
    localStorage.setItem('ui.language', language);
    localStorage.setItem('ui.language.pendingChoice', language);
  }, code);
}

/** Every section is a list named by its heading and holds exactly its leaves, in order. */
async function expectSections(scope: Locator, navigation: Navigation) {
  for (const section of expectedSections(navigation)) {
    const list = scope.getByRole('list', { name: section.name, exact: true });
    await expect(list.getByRole('link')).toHaveCount(section.links.length);
    for (const [index, link] of section.links.entries()) {
      await expect(list.getByRole('link').nth(index)).toHaveAccessibleName(link);
    }
  }
}

/** Headings are plain text: no link, button or focus stop, and readable without overlap. */
async function expectPlainHeadings(scope: Locator, navigation: Navigation) {
  for (const [group] of GROUPS) {
    const list = scope.getByRole('list', { name: navigation.groups[group], exact: true });
    const heading = scope.locator(`[id="${await list.getAttribute('aria-labelledby')}"]`);
    const facts = await heading.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const firstLeaf = node.parentElement!.querySelector('a, [aria-disabled="true"]')!.getBoundingClientRect();
      const style = getComputedStyle(node);
      return {
        interactive: node.hasAttribute('tabindex') || Boolean(node.closest('a, button, [role="button"], [role="link"]')),
        fits: node.scrollWidth <= node.clientWidth && box.right <= node.parentElement!.getBoundingClientRect().right,
        aboveLeaves: box.bottom <= firstLeaf.top + 0.5,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
      };
    });
    expect(facts).toEqual({ interactive: false, fits: true, aboveLeaves: true, fontSize: '14px', fontWeight: '600' });
  }
}

test('groups the sidebar into four sections with one active leaf and no heading focus stops', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'main-navigation-groups', { loginAsAdmin: true });
  await page.goto('/app/graphic-planning');
  const sidebar = page.locator('aside').filter({ has: page.getByRole('button', { name: de.globalMenu.collapseSidebar }) });
  await expectSections(sidebar, de);
  await expectPlainHeadings(sidebar, de);

  // Overview stands alone above the sections; only the current leaf is marked.
  const overview = sidebar.getByRole('link', { name: de.short.dashboard, exact: true });
  await expect(overview.locator('xpath=ancestor::ul[@aria-labelledby]')).toHaveCount(0);
  await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(sidebar.locator('[aria-current="page"]')).toHaveAccessibleName(`${de.groups.planning} · ${de.short.graphicPlanning}`);
  await page.screenshot({ path: testInfo.outputPath('navigation-groups-1440.png'), animations: 'disabled' });

  // Tab moves from Overview through every leaf in display order without stopping on a heading.
  await overview.focus();
  const expectedOrder = expectedSections(de).flatMap(section => section.links);
  for (const name of expectedOrder) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAccessibleName(name);
  }

  // A detail route keeps its leaf as the single active one.
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Nordgarten' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { location: site.id, name: 'Kräuter' });
  await page.goto(`/app/fields-beds/fields/${field.id}`);
  await expect(sidebar.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(sidebar.locator('[aria-current="page"]')).toHaveAccessibleName(de.short.fieldsAndBeds);

  // Collapsed: icons only, no heading rows, and the lists keep their names.
  await sidebar.getByRole('button', { name: de.globalMenu.collapseSidebar }).click();
  const collapsed = page.locator('aside').filter({ has: page.getByRole('button', { name: de.globalMenu.expandSidebar }) });
  await expectSections(collapsed, de);
  for (const [group] of GROUPS) {
    const list = collapsed.getByRole('list', { name: de.groups[group], exact: true });
    const heading = collapsed.locator(`[id="${await list.getAttribute('aria-labelledby')}"]`);
    expect((await heading.boundingBox())?.height ?? 0).toBeLessThanOrEqual(1);
  }
  await page.screenshot({ path: testInfo.outputPath('navigation-groups-collapsed-1440.png'), animations: 'disabled' });
  await collapsed.getByRole('button', { name: de.globalMenu.expandSidebar }).click();
  await expectPlainHeadings(sidebar, de);
});

test('keeps every leaf reachable in a short desktop sidebar, collapsed and expanded', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 560 });
  await loginWithDeterministicProject(page, request, 'main-navigation-short', { loginAsAdmin: true });
  await page.goto('/app/dashboard');
  const sidebar = page.getByRole('complementary')
    .filter({ has: page.getByRole('list', { name: de.groups.masterData, exact: true }) });
  const last = sidebar.getByRole('link', { name: de.short.suppliers, exact: true });
  const expand = sidebar.getByRole('button', { name: de.globalMenu.expandSidebar });
  await expect(sidebar.getByRole('button', { name: new RegExp(`^(${de.globalMenu.expandSidebar}|${de.globalMenu.collapseSidebar})$`) })).toBeVisible();
  for (const state of ['collapsed', 'expanded']) {
    if (state === 'expanded') await expand.click();
    else if (await expand.count() === 0) await sidebar.getByRole('button', { name: de.globalMenu.collapseSidebar }).click();
    await expectSections(sidebar, de);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath(`navigation-${state}-1024x560.png`), animations: 'disabled' });
  }
  await expectPlainHeadings(sidebar, de);
  await last.click();
  await expect(page).toHaveURL(url => url.pathname === '/app/suppliers');
});

for (const [code, navigation] of Object.entries(LOCALES)) {
  test(`shows the sections in ${code} in the phone drawer and the desktop sidebar`, async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await loginWithDeterministicProject(page, request, `main-navigation-${code}`, { loginAsAdmin: true });
    await useLanguage(page, code);
    await page.goto('/app/harvests');
    await page.getByTestId('mobile-navigation-trigger').click();
    const drawer = page.locator('.MuiDrawer-paper').filter({ has: page.getByRole('list', { name: navigation.groups.masterData, exact: true }) });
    await expectSections(drawer, navigation);
    await expectPlainHeadings(drawer, navigation);
    await expect(drawer.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(drawer.locator('[aria-current="page"]')).toHaveAccessibleName(navigation.short.harvests);
    await page.screenshot({ path: testInfo.outputPath(`navigation-drawer-${code}-320.png`), animations: 'disabled' });
    const last = drawer.getByRole('link', { name: navigation.short.suppliers, exact: true });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.click();
    await expect(page).toHaveURL(url => url.pathname === '/app/suppliers');
    await expect(drawer).toBeHidden();

    await page.setViewportSize({ width: 1440, height: 900 });
    const sidebar = page.locator('aside').filter({ has: page.getByRole('button', { name: navigation.globalMenu.collapseSidebar }) });
    await expectSections(sidebar, navigation);
    await expectPlainHeadings(sidebar, navigation);
    await page.screenshot({ path: testInfo.outputPath(`navigation-sidebar-${code}-1440.png`), animations: 'disabled' });
  });
}
