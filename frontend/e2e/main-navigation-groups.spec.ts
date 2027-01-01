import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';
import de from '../src/i18n/locales/de/navigation.json' with { type: 'json' };
import en from '../src/i18n/locales/en/navigation.json' with { type: 'json' };
import es from '../src/i18n/locales/es/navigation.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/navigation.json' with { type: 'json' };
import it from '../src/i18n/locales/it/navigation.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/navigation.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/navigation.json' with { type: 'json' };

type Navigation = typeof de;
const LOCALES: Record<string, Navigation> = { de, en, fr, es, it, pt, nl };
const GROUPS = [
  ['masterData', ['fieldsAndBeds', 'crops', 'cropLibrary']],
  ['planning', ['plantingPlans', 'ganttChart', 'graphicPlanning']],
  ['harvest', ['yieldOverview', 'harvests']],
  ['procurement', ['seedDemand', 'youngPlantDemand', 'suppliers']],
] as const;

const planningName = (navigation: Navigation, leaf: 'plantingPlans' | 'ganttChart' | 'graphicPlanning') =>
  `${navigation.groups.planning} · ${navigation.short[leaf]}`;
/** The Graphic is marked Beta (#2341), in its link name as well as on screen. */
const withBeta = (navigation: Navigation, name: string) => navigation.stage.betaName.replace('{{name}}', name);
const graphicName = (navigation: Navigation) => withBeta(navigation, planningName(navigation, 'graphicPlanning'));

/** The accessible link names of each section, as the sidebar and the drawer expose them. */
const expectedSections = (navigation: Navigation) => GROUPS.map(([group, leaves]) => ({
  name: navigation.groups[group],
  links: leaves.map(leaf => (leaf === 'graphicPlanning' ? graphicName(navigation)
    : group === 'planning' ? planningName(navigation, leaf) : navigation.short[leaf])),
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
  await scope.page().evaluate(() => document.fonts.ready);
  for (const [group] of GROUPS) {
    const list = scope.getByRole('list', { name: navigation.groups[group], exact: true });
    const heading = scope.locator(`[id="${await list.getAttribute('aria-labelledby')}"]`);
    await expect.poll(async () => heading.evaluate((node) => {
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
    })).toEqual({ interactive: false, fits: true, aboveLeaves: true, fontSize: '14px', fontWeight: '600' });
  }
}

/** The Beta pill's own look (#2365): theme green with white 12 px text above WCAG AA, fully rounded, no border. */
async function badgeStyle(badge: Locator) {
  return badge.evaluate((node) => {
    const style = getComputedStyle(node);
    const channels = (color: string) => (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
    const luminance = (color: string) => {
      const [r, g, b] = channels(color).map(value => value / 255)
        .map(value => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [light, dark] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
    return {
      background: style.backgroundColor, color: style.color, fontSize: style.fontSize, fontWeight: style.fontWeight,
      border: style.borderTopWidth, rounded: parseFloat(style.borderTopLeftRadius) >= node.getBoundingClientRect().height / 2,
      contrastAA: (light + 0.05) / (dark + 0.05) >= 4.5,
    };
  });
}

/**
 * "Grafik" is followed by its Beta pill on one row, as high as its neighbour and unclipped (#2341, #2365).
 * The link keeps its name and is described by the localized Beta help.
 */
async function expectBetaLeaf(scope: Locator, navigation: Navigation) {
  await scope.page().evaluate(() => document.fonts.ready);
  const leaf = scope.getByRole('link', { name: graphicName(navigation), exact: true });
  const badge = leaf.getByText(navigation.stage.beta, { exact: true });
  await expect(badge).toBeVisible();
  const neighbour = scope.getByRole('link', { name: planningName(navigation, 'ganttChart'), exact: true });
  const text = leaf.locator('.MuiListItemText-primary');
  await expect.poll(async () => {
    const [leafBox, badgeBox, neighbourBox] = await Promise.all([leaf.boundingBox(), badge.boundingBox(), neighbour.boundingBox()]);
    if (!leafBox || !badgeBox || !neighbourBox) return 'missing bounding box';
    if (Math.abs(leafBox.height - neighbourBox.height) >= 1) return `height diff ${Math.abs(leafBox.height - neighbourBox.height)}`;
    if (badgeBox.x + badgeBox.width > leafBox.x + leafBox.width) return 'badge overflows leaf';
    if (Math.abs((badgeBox.y + badgeBox.height / 2) - (leafBox.y + leafBox.height / 2)) > 1.5) return 'badge not vertically centered';
    // A small, consistent gap between the visible label and the pill.
    const gap = await badge.evaluate((node) => {
      const label = document.createRange();
      label.setStart(node.parentElement!, 0);
      label.setEndBefore(node);
      return node.getBoundingClientRect().left - label.getBoundingClientRect().right;
    });
    if (gap < 6 || gap > 10) return `badge gap ${gap}`;
    if (!(await text.evaluate(node => node.scrollWidth <= node.clientWidth))) return 'label overflows';
    return 'ok';
  }).toBe('ok');
  expect(await badgeStyle(badge)).toEqual({
    background: 'rgb(37, 111, 42)', color: 'rgb(255, 255, 255)', fontSize: '12px', fontWeight: '600',
    border: '0px', rounded: true, contrastAA: true,
  });
  await expect(text).toContainText(navigation.short.graphicPlanning);
  await expect(leaf).toHaveAccessibleDescription(navigation.stage.betaHelp);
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
  await expect(sidebar.locator('[aria-current="page"]')).toHaveAccessibleName(graphicName(de));
  await expectBetaLeaf(sidebar, de);
  await page.screenshot({ path: testInfo.outputPath('navigation-groups-1440.png'), animations: 'disabled' });

  // The Beta help shows on hover; the pill keeps its colours on the hovered active row (#2365).
  const graphicLeaf = sidebar.getByRole('link', { name: graphicName(de), exact: true });
  await graphicLeaf.hover();
  await expect(page.getByRole('tooltip')).toHaveText(de.stage.betaHelp);
  expect(await badgeStyle(graphicLeaf.getByText(de.stage.beta, { exact: true }))).toMatchObject({
    background: 'rgb(37, 111, 42)', color: 'rgb(255, 255, 255)', contrastAA: true,
  });
  await page.screenshot({ path: testInfo.outputPath('navigation-beta-help-1440.png'), animations: 'disabled' });
  await page.mouse.move(720, 450);
  await expect(page.getByRole('tooltip')).toHaveCount(0);

  // Tab moves from Overview through every leaf in display order without stopping on a heading.
  await overview.focus();
  const expectedOrder = expectedSections(de).flatMap(section => section.links);
  for (const name of expectedOrder) {
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAccessibleName(name);
    // Keyboard users get the same help on the Graphic leaf, without an extra focus stop.
    if (name === graphicName(de)) await expect(page.getByRole('tooltip')).toHaveText(de.stage.betaHelp);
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
  // The icon row stays as it was; the link name and the tooltip still say Beta.
  await expect(collapsed.getByText(de.stage.beta, { exact: true })).toHaveCount(0);
  const collapsedLeaf = collapsed.getByRole('link', { name: graphicName(de), exact: true });
  await expect(collapsedLeaf).toHaveAccessibleDescription('');
  await collapsedLeaf.hover();
  await expect(page.getByRole('tooltip')).toHaveText(withBeta(de, de.graphicPlanning));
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
    await expectBetaLeaf(drawer, navigation);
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
    await expect(sidebar).toBeVisible();
    await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(239);
    await expectSections(sidebar, navigation);
    await expectPlainHeadings(sidebar, navigation);
    await expectBetaLeaf(sidebar, navigation);
    await page.screenshot({ path: testInfo.outputPath(`navigation-sidebar-${code}-1440.png`), animations: 'disabled' });

    await page.setViewportSize({ width: 1024, height: 900 });
    const narrow = page.getByRole('complementary')
      .filter({ has: page.getByRole('list', { name: navigation.groups.masterData, exact: true }) });
    // Below the large breakpoint the sidebar collapses by itself; expand it to read the leaf.
    const expand = narrow.getByRole('button', { name: navigation.globalMenu.expandSidebar });
    await expect(expand).toBeVisible();
    await expand.click();
    await expect(narrow.getByRole('button', { name: navigation.globalMenu.collapseSidebar })).toBeVisible();
    await expect.poll(async () => (await narrow.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(239);
    await expectBetaLeaf(narrow, navigation);
    await page.screenshot({ path: testInfo.outputPath(`navigation-sidebar-${code}-1024.png`), animations: 'disabled' });
  });
}

test('keeps the Beta label on the Graphic row in the phone drawer, portrait and landscape', async ({ page, request }, testInfo) => {
  await loginWithDeterministicProject(page, request, 'main-navigation-beta', { loginAsAdmin: true });
  for (const [width, height] of [[375, 800], [812, 375]]) {
    await page.setViewportSize({ width, height });
    await page.goto('/app/graphic-planning');
    await page.getByTestId('mobile-navigation-trigger').click();
    const drawer = page.locator('.MuiDrawer-paper').filter({ has: page.getByRole('list', { name: de.groups.planning, exact: true }) });
    const leaf = drawer.getByRole('link', { name: graphicName(de), exact: true });
    await leaf.scrollIntoViewIfNeeded();
    await expect(leaf).toHaveAttribute('aria-current', 'page');
    await expectBetaLeaf(drawer, de);
    await page.screenshot({ path: testInfo.outputPath(`navigation-drawer-beta-${width}x${height}.png`), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
  }
});

test('keeps the collapsed choice of a large screen across a reload and a season switch', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'main-navigation-collapsed', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  for (const [offset, label] of [[0, 'Saison A'], [1, 'Saison B']] as const) {
    await apiRequest(page, 'POST', '/seasons/', {
      start_date: `${year + offset}-01-01`, end_date: `${year + offset}-12-31`, custom_label: label,
    });
  }
  await page.goto('/app/dashboard');
  const collapse = page.getByRole('button', { name: de.globalMenu.collapseSidebar });
  const expand = page.getByRole('button', { name: de.globalMenu.expandSidebar });

  await collapse.click();
  await page.reload();
  await expect(expand).toBeVisible();
  await page.getByRole('button', { name: de.seasonSwitcher.ariaLabel }).click();
  await page.getByRole('menuitem', { name: /Saison B/ }).click();
  await expect(page.getByRole('button', { name: de.seasonSwitcher.ariaLabel })).toContainText('Saison B');
  await expect(expand).toBeVisible();

  // Changes on a narrower window are not stored.
  await page.setViewportSize({ width: 1024, height: 768 });
  await expand.click();
  await expect(collapse).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(expand).toBeVisible();

  await page.keyboard.press('Control+b');
  await expect(collapse).toBeVisible();
  await page.reload();
  await expect(collapse).toBeVisible();
});
