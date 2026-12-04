import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  apiRequest,
  expectNoHorizontalPageOverflow,
  expectTopbarControlsSeparate,
  loginWithDeterministicProject,
  waitForPageStable,
} from './utils';

// #930: page actions that do not fit beside the title, help and global
// controls move together into a left-aligned second topbar row. The compact
// phone topbar and Growing Areas (#1884) keep their single row.

const PHONE = { width: 375, height: 800 };
const LANDSCAPE = { width: 800, height: 375 };
const TABLET = { width: 768, height: 900 };
const SMALL_DESKTOP = { width: 1024, height: 900 };
const DESKTOP = { width: 1440, height: 900 };
const LONG_PROJECT_NAME = 'Solidarische Landwirtschaft Sonnenacker am Lindenhof';

const banner = (page: Page) => page.getByRole('banner');
const actionRow = (page: Page) => banner(page).getByTestId('topbar-workspace-row');
const importExport = (page: Page, name = 'Import/Export öffnen') => banner(page).getByRole('button', { name, exact: true });
const addCrop = (page: Page, name: RegExp = /^Kultur hinzufügen/) => banner(page).getByRole('button', { name });

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  expect(rect).not.toBeNull();
  return rect!;
}

async function openRoute(page: Page, path: string, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.goto(path);
  await waitForPageStable(page);
  await expect(page.locator('main').getByRole('progressbar')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
}

async function renameActiveProject(page: Page, name: string) {
  const projectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
  await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { name });
}

/** Both actions sit side by side, either in the title row or in the second row. */
async function expectActionsTogether(page: Page, first: Locator, second: Locator, wrapped: boolean) {
  const [left, right, title] = await Promise.all([box(first), box(second), box(banner(page).getByRole('heading', { level: 1 }))]);
  expect(right.x - (left.x + left.width)).toBeGreaterThanOrEqual(0);
  expect(right.x - (left.x + left.width)).toBeLessThanOrEqual(16);
  expect(Math.abs((left.y + left.height / 2) - (right.y + right.height / 2))).toBeLessThanOrEqual(1);
  const inActionRow = (node: Element) => Boolean(node.closest('[data-testid="topbar-workspace-row"]'));
  expect([await first.evaluate(inActionRow), await second.evaluate(inActionRow)]).toEqual([wrapped, wrapped]);
  if (wrapped) {
    expect(left.y).toBeGreaterThan(title.y + title.height);
  } else {
    await expect(actionRow(page)).toHaveCount(0);
    expect(Math.abs((left.y + left.height / 2) - (title.y + title.height / 2))).toBeLessThanOrEqual(2);
  }
}

/** The Import/Export menu opens fully inside the viewport and returns focus to its button. */
async function expectImportMenuReachable(page: Page, trigger: Locator) {
  await trigger.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const items = menu.getByRole('menuitem');
  await expect(items).toHaveCount(3);
  for (const item of await items.all()) {
    await expect(item).toBeInViewport({ ratio: 1 });
    const rect = await box(item);
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[role="menuitem"]')?.textContent,
      { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
    expect(hit).toBe(await item.textContent());
  }
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
}

test.describe('shared topbar action row', () => {
  for (const populated of [false, true]) {
    test(`Cultures keeps Import/Export and Add crop together (${populated ? 'populated' : 'empty'} project)`, async ({ page, request }) => {
      test.setTimeout(120_000);
      await loginWithDeterministicProject(page, request, `topbar-row-crops-${populated}`, {
        demoProject: populated, loginAsAdmin: true,
      });
      if (populated) await renameActiveProject(page, LONG_PROJECT_NAME);

      for (const viewport of [PHONE, LANDSCAPE, TABLET, SMALL_DESKTOP, DESKTOP]) {
        await test.step(`${viewport.width}x${viewport.height}`, async () => {
          await openRoute(page, '/app/crops', viewport);
          await expect(importExport(page)).toBeVisible();
          await expect(addCrop(page)).toBeVisible();
          await expectTopbarControlsSeparate(page);
          await expectNoHorizontalPageOverflow(page);
          if (viewport === PHONE) {
            // The compact topbar keeps its icon actions and its single row.
            await expect(actionRow(page)).toHaveCount(0);
            await expect(importExport(page)).toHaveText('');
          } else {
            // 1024px keeps the actions inline while they fit; that depends on the project name.
            const wrapped = viewport === SMALL_DESKTOP ? await actionRow(page).count() > 0 : viewport.width < 900;
            await expectActionsTogether(page, importExport(page), addCrop(page), wrapped);
          }
          if (viewport === TABLET || viewport === LANDSCAPE) {
            // Left-aligned with the navigation button above it.
            const menuButton = await box(banner(page).getByRole('button', { name: 'Menü öffnen' }));
            expect(Math.abs((await box(importExport(page))).x - menuButton.x)).toBeLessThanOrEqual(1);
          }
          if (!populated) {
            await expect(page.getByRole('main').getByRole('button', { name: 'Aus Bibliothek importieren' })).toBeVisible();
            await expect(page.getByRole('main').getByRole('button', { name: 'Aus Datei importieren' })).toBeVisible();
          }
          await expectImportMenuReachable(page, importExport(page));
        });
      }
    });
  }

  test('keyboard focus follows the visual order in both layouts', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'topbar-row-focus');
    for (const viewport of [TABLET, DESKTOP]) {
      await test.step(`${viewport.width}px`, async () => {
        await openRoute(page, '/app/crops', viewport);
        const first = banner(page).getByRole('button').first();
        await first.focus();
        const stops: Array<{ name: string; x: number; y: number }> = [];
        for (let step = 0; step < 20; step += 1) {
          const stop = await page.evaluate(() => {
            const active = document.activeElement as HTMLElement | null;
            if (!active || !document.querySelector('header')?.contains(active)) return null;
            const rect = active.getBoundingClientRect();
            return { name: active.getAttribute('aria-label') ?? active.textContent ?? '', x: rect.x, y: rect.y + rect.height / 2 };
          });
          if (!stop || (stops.length > 0 && stop.name === stops[0].name)) break;
          stops.push(stop);
          await page.keyboard.press('Tab');
        }
        const names = stops.map(stop => stop.name);
        expect(names).toContain('Import/Export öffnen');
        for (let index = 1; index < stops.length; index += 1) {
          const [previous, current] = [stops[index - 1], stops[index]];
          const nextRow = current.y > previous.y + 12;
          const sameRow = Math.abs(current.y - previous.y) <= 12;
          expect(nextRow || (sameRow && current.x > previous.x), `${previous.name} -> ${current.name}`).toBe(true);
        }
        const actionIndex = names.indexOf('Import/Export öffnen');
        const moreIndex = names.findIndex(name => name.startsWith('Mehr'));
        // The second row follows the global controls; inline actions precede them.
        expect(actionIndex > moreIndex).toBe(viewport === TABLET);
      });
    }
  });

  test('keeps keyboard focus on a page action that moves between the rows', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'topbar-row-refocus', { demoProject: true });
    await openRoute(page, '/app/crops', DESKTOP);
    for (const [viewport, wrapped] of [[TABLET, true], [DESKTOP, false]] as const) {
      await test.step(`open menu, resize to ${viewport.width}px`, async () => {
        await importExport(page).focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('menu')).toBeVisible();
        await page.setViewportSize(viewport);
        await expect(page.getByRole('menu')).toBeHidden();
        await expect(actionRow(page)).toHaveCount(wrapped ? 1 : 0);
        await expect(importExport(page)).toBeFocused();
      });
    }
    await test.step('focused trigger without a menu', async () => {
      await page.setViewportSize(TABLET);
      await expect(actionRow(page)).toHaveCount(1);
      await expect(importExport(page)).toBeFocused();
    });
    await test.step('focused calendar view switch', async () => {
      await openRoute(page, '/app/gantt-chart', DESKTOP);
      const viewSwitch = banner(page).getByRole('button', { name: 'Feldbelegung', exact: true });
      await viewSwitch.focus();
      await page.setViewportSize(TABLET);
      await expect(actionRow(page)).toContainText('Feldbelegung');
      await expect(viewSwitch).toBeFocused();
    });
  });

  test.describe('on a touch phone in landscape', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: LANDSCAPE });

    test('keeps the compact single-row topbar with reachable menus', async ({ page, request }) => {
      await loginWithDeterministicProject(page, request, 'topbar-row-touch', { demoProject: true, loginAsAdmin: true });
      for (const path of ['/app/crops', '/app/planting-plans']) {
        await openRoute(page, path, LANDSCAPE);
        await expect(actionRow(page)).toHaveCount(0);
        expect((await box(banner(page))).height).toBeLessThanOrEqual(64);
        await expectTopbarControlsSeparate(page);
        await expectNoHorizontalPageOverflow(page);
      }
      await openRoute(page, '/app/crops', LANDSCAPE);
      await expect(importExport(page)).toHaveText('');
      await expectImportMenuReachable(page, importExport(page));
      // The header leaves the crop content below it uncovered.
      const header = await box(banner(page));
      const content = await box(page.getByRole('main').getByRole('heading').first());
      expect(content.y).toBeGreaterThanOrEqual(header.y + header.height);
    });
  });

  for (const language of [
    { code: 'fr', importExport: "Ouvrir l'import/export", addCrop: /^Ajouter une culture/ },
    { code: 'es', importExport: 'Abrir importación/exportación', addCrop: /^Añadir cultivo/ },
  ]) {
    test(`long ${language.code} labels and a long project name stay separate`, async ({ page, request }) => {
      test.setTimeout(90_000);
      await loginWithDeterministicProject(page, request, `topbar-row-${language.code}`, { demoProject: true, loginAsAdmin: true });
      await renameActiveProject(page, LONG_PROJECT_NAME);
      await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: language.code });
      for (const viewport of [TABLET, SMALL_DESKTOP, DESKTOP]) {
        await test.step(`${viewport.width}px`, async () => {
          await openRoute(page, '/app/crops', viewport);
          await expect(page.locator('html')).toHaveAttribute('lang', language.code);
          const trigger = importExport(page, language.importExport);
          await expect(trigger).toBeVisible();
          await expectTopbarControlsSeparate(page);
          await expectNoHorizontalPageOverflow(page);
          const wrapped = viewport === TABLET || (viewport !== DESKTOP && await actionRow(page).count() > 0);
          await expectActionsTogether(page, trigger, addCrop(page, language.addCrop), wrapped);
          if (viewport.width >= 900) {
            // The split view fits below a taller header without outer scrolling.
            const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
            expect(overflow).toBeLessThanOrEqual(1);
          }
        });
      }
    });
  }

  test('Growing Areas keeps one row with Add location and both view options', async ({ page, request }) => {
    test.setTimeout(90_000);
    await loginWithDeterministicProject(page, request, 'topbar-row-growing-areas', { loginAsAdmin: true });
    await renameActiveProject(page, LONG_PROJECT_NAME);
    for (const width of [900, 1024, 1100, 1199, 1200, 1280]) {
      await test.step(`${width}px`, async () => {
        await openRoute(page, '/app/fields-beds', { width, height: 900 });
        await expect(actionRow(page)).toHaveCount(0);
        expect((await box(banner(page))).height).toBeLessThanOrEqual(64);
        for (const name of ['Liste', 'Grafik']) {
          await expect(banner(page).getByRole('button', { name, exact: true })).toBeVisible();
        }
        await expect(banner(page).getByRole('button', { name: /^Standort hinzufügen/ })).toBeVisible();
        await expectTopbarControlsSeparate(page);
        await expectNoHorizontalPageOverflow(page);
      });
    }
    await banner(page).getByRole('button', { name: 'Grafik', exact: true }).click();
    await expect(page.getByRole('main').getByTestId('graphical-workspace-controls')).toBeVisible();
    await expect(actionRow(page)).toHaveCount(0);
    await expectTopbarControlsSeparate(page);
  });

  test('other views wrap only their own controls', async ({ page, request }) => {
    test.setTimeout(120_000);
    await loginWithDeterministicProject(page, request, 'topbar-row-views', { demoProject: true, loginAsAdmin: true });
    await renameActiveProject(page, LONG_PROJECT_NAME);
    const views = [
      { path: '/app/planting-plans', control: /^Anbauplan hinzufügen/ },
      { path: '/app/gantt-chart', control: 'Feldbelegung' },
      { path: '/app/suppliers', control: /^Lieferant hinzufügen/ },
      { path: '/app/yield-overview', control: 'Saisonen vergleichen' },
      { path: '/app/dashboard', control: null },
      { path: '/app/seed-demand', control: null },
    ] as const;
    for (const viewport of [LANDSCAPE, TABLET, SMALL_DESKTOP]) {
      for (const view of views) {
        await test.step(`${view.path} at ${viewport.width}x${viewport.height}`, async () => {
          await openRoute(page, view.path, viewport);
          await expect(banner(page).getByRole('button', { name: /^Mehr/ })).toBeInViewport({ ratio: 1 });
          await expectTopbarControlsSeparate(page);
          await expectNoHorizontalPageOverflow(page);
          if (view.control === null) {
            // Views without page actions stay single-row.
            await expect(actionRow(page)).toHaveCount(0);
            expect((await box(banner(page))).height).toBeLessThanOrEqual(64);
          } else {
            await expect(banner(page).getByRole('button', { name: view.control, exact: typeof view.control === 'string' }))
              .toBeVisible();
          }
          if (view.path === '/app/planting-plans' && viewport.width < 900) {
            await expect(actionRow(page).getByRole('button', { name: view.control! })).toBeVisible();
          }
        });
      }
    }
  });
});
