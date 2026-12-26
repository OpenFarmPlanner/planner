import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  expectNoHorizontalPageOverflow, expectTopbarControlsSeparate, loginWithDeterministicProject, MAIN_ROUTES, setViewportPreset,
  VIEWPORTS, waitForPageStable,
} from './utils';

// <main> has no gutter below `sm`; these pages add the shared mobile inset
// themselves (PageContainer `mobileInset`). `gutter` is the unchanged distance
// from main's content box from `sm` up; the young-plant demand surface is
// centred there instead, so only its alignment with the table is fixed.
const INSET_ROUTES: {
  path: string;
  first: (main: Locator) => Locator;
  gutter: Record<number, number> | null;
}[] = [
  { path: '/app/harvests', first: (main) => main.getByRole('button', { name: 'Ernte hinzufügen' }), gutter: { 800: 16, 1440: 0 } },
  {
    path: '/app/yield-overview',
    // The crop filter is a multi-select (#2216): its input sits inside the field padding, so measure the field.
    first: (main) => main.getByRole('button', { name: /^Filter/ }).or(main.locator('.MuiInputBase-root')
      .filter({ has: main.page().getByRole('combobox', { name: /^Kultur/ }) })).first(),
    gutter: { 800: 16, 1440: 0 },
  },
  { path: '/app/young-plant-demand', first: (main) => main.getByLabel('Reserve für Ausfälle'), gutter: null },
  { path: '/app/public-library-moderation', first: (main) => main.getByRole('region', { name: 'Beiträge zur Kulturbibliothek' }), gutter: { 800: 16, 1440: 16 } },
];

const mainContentLeft = (page: Page) => page.locator('main').evaluate(
  (main) => main.getBoundingClientRect().left + parseFloat(getComputedStyle(main).paddingLeft));

// Left edge of the leftmost visible text, button or field border in <main>.
const leftmostContentEdge = (page: Page) => page.locator('main').evaluate((main) => Math.min(
  ...Array.from(main.querySelectorAll<HTMLElement>('*'))
    .filter((element) => element.matches('button, input, fieldset')
      || Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
    .filter((element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 1 && rect.height > 1)
    .map((rect) => rect.left),
));

// Route-wide overflow coverage complements the focused dialog, grid and
// navigation tests without coupling ordinary UI changes to reference images.
test.describe('responsive layouts', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `responsive-${testInfo.workerIndex}`);
  });

  for (const viewport of VIEWPORTS) {
    test(`main routes fit at ${viewport.key}`, async ({ page }, testInfo) => {
      await setViewportPreset(page, viewport);
      for (const route of MAIN_ROUTES) {
        await test.step(route.key, async () => {
          await page.goto(route.path);
          await waitForPageStable(page, route.ready);
          // The shell heading can render before the route's lazy module and
          // project data. Inspect the loaded content rather than a blank frame.
          const main = page.locator('main, [role="main"]').first();
          await expect(main).toHaveText(/\S/);
          await expect(main).not.toHaveText(/^\s*(?:(?:Laden|Lädt)(?:\.{3}|…)?|Anbaupläne werden geladen\.{3})\s*$/);
          await expect(main.getByRole('progressbar')).toHaveCount(0);
          await page.evaluate(() => document.fonts.ready);
          await expect(page.getByRole('banner').getByRole('heading', { level: 1 })).toBeVisible();
          await expectNoHorizontalPageOverflow(page);
          await expectTopbarControlsSeparate(page);
          // Artifacts support human visual review; they never gate on pixels.
          const path = testInfo.outputPath(`${route.key}-${viewport.key}.png`);
          await page.screenshot({ path, animations: 'disabled' });
          await testInfo.attach(`${route.key}-${viewport.key}`, { path, contentType: 'image/png' });
        });
      }
    });
  }
});

test.describe('mobile page inset', () => {
  test.beforeEach(async ({ page, request }, testInfo) => {
    await loginWithDeterministicProject(page, request, `page-inset-${testInfo.workerIndex}`, {
      loginAsAdmin: true, libraryModerator: true, demoProject: true,
    });
  });

  for (const viewport of [{ width: 375, height: 800 }, { width: 800, height: 375 }, { width: 1440, height: 900 }]) {
    test(`pages keep their content inset at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const phone = viewport.width < 600;
      for (const route of INSET_ROUTES) {
        await test.step(route.path, async () => {
          await page.goto(route.path);
          const main = page.locator('main');
          const first = route.first(main);
          await expect(first).toBeVisible();
          await expect(main.getByRole('progressbar')).toHaveCount(0);
          await page.evaluate(() => document.fonts.ready);
          await expect.poll(async () => {
            const box = await first.boundingBox();
            if (!box) return `missing first content element on ${route.path}`;
            const inset = box.x - await mainContentLeft(page);
            if (phone) {
              if (Math.abs(inset - 16) > 0.5) return `phone inset ${inset}`;
              const edge = await leftmostContentEdge(page);
              if (edge < 8) return `phone leftmost edge ${edge}`;
            } else if (route.gutter) {
              if (Math.abs(inset - route.gutter[viewport.width]) > 0.5) {
                return `gutter inset ${inset} != ${route.gutter[viewport.width]}`;
              }
            }
            if (!route.gutter) {
              const table = await main.getByRole('table').first().boundingBox();
              if (!table || Math.abs(table.x - box.x) > 1) return `table x ${table?.x} vs box x ${box.x}`;
            }
            return 'ok';
          }).toBe('ok');
          await expectNoHorizontalPageOverflow(page);
        });
      }
      // The crop species table scrolls sideways on phones; its edit action stays in view.
      await page.goto('/app/public-library-moderation?tab=species');
      const edit = page.getByRole('table', { name: 'Kulturarten' })
        .getByRole('button', { name: 'Kulturart bearbeiten' }).first();
      await expect(edit).toBeVisible();
      await expect(page.locator('main').getByRole('progressbar')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(() => edit.evaluate((button) => {
        const visible = button.closest('.MuiTableContainer-root')!.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        return rect.left >= visible.left && rect.right <= visible.right;
      })).toBe(true);
      await expect(edit.getByText('Kulturart bearbeiten')).toBeVisible({ visible: !phone });
    });
  }
});
