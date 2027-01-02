import { expect, test, type Locator, type Page } from '@playwright/test';
import de from '../src/i18n/locales/de/notifications.json' with { type: 'json' };
import en from '../src/i18n/locales/en/notifications.json' with { type: 'json' };
import es from '../src/i18n/locales/es/notifications.json' with { type: 'json' };
import fr from '../src/i18n/locales/fr/notifications.json' with { type: 'json' };
import it from '../src/i18n/locales/it/notifications.json' with { type: 'json' };
import nl from '../src/i18n/locales/nl/notifications.json' with { type: 'json' };
import pt from '../src/i18n/locales/pt/notifications.json' with { type: 'json' };
import sv from '../src/i18n/locales/sv/notifications.json' with { type: 'json' };
import { e2eBaseURL } from '../playwright.webservers';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, waitForPageStable } from './utils';

/**
 * Guards the interaction between MUI's modal scroll lock and the page's own
 * overflow rules. When a `Menu`/`Popover`/`Dialog` opens, MUI hides the page
 * scrollbar and compensates its width with `padding-right` on `<body>`. That
 * only nets out when `<body>` really is the element whose overflow the viewport
 * uses — an `overflow-x` on `<html>` silently breaks it, and the page then
 * shrinks by the scrollbar width on every menu open.
 *
 * Functional/geometric assertions rather than screenshots: what matters is that
 * boxes keep their exact coordinates, which a pixel diff would only cover
 * indirectly while needing a re-baseline for every unrelated visual tweak.
 *
 * Runs in the `chromium-scrollbars` project, which keeps the classic scrollbar
 * that the default headless run hides — without it there is no scrollbar to
 * compensate and the regression is invisible. See playwright.config.ts. The
 * same holds for the data-grid checks below, which depend on a real scrollbar
 * size.
 */

const AUTH_ROUTES = [
  { key: 'login', path: '/login', heading: /Anmelden/i },
  { key: 'register', path: '/register', heading: /Registrieren|Konto erstellen/i },
];

// Deliberately short: every page under test has to overflow vertically, or
// there is no scrollbar for the scroll lock to compensate.
const VIEWPORT = { width: 1280, height: 600 };

function languageButton(page: Page): Locator {
  return page.getByRole('button', { name: /Sprache|language/i }).first();
}

async function box(locator: Locator) {
  const value = await locator.boundingBox();
  expect(value).not.toBeNull();
  return value!;
}

// A prerendered public page shows static markup until the app replaces it
// (build/prerender.ts). A box measured across that swap is null, and both
// versions match the same locators, so the static nodes are tagged before any
// app script runs.
async function gotoRenderedByApp(page: Page, path: string): Promise<void> {
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      for (const node of document.querySelectorAll('#root > *')) node.setAttribute('data-e2e-prerendered', '');
    });
  });
  await page.goto(path);
  await expect(page.locator('#root > *').first()).toBeAttached();
  await expect(page.locator('[data-e2e-prerendered]')).toHaveCount(0);
}

async function pageMetrics(page: Page) {
  return page.evaluate(() => ({
    innerWidth: window.innerWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyPaddingRight: getComputedStyle(document.body).paddingRight,
  }));
}

async function waitForClassicScrollbarAndStableBox(page: Page, locator: Locator) {
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(async () => {
    const metrics = await pageMetrics(page);
    return metrics.innerWidth - metrics.clientWidth;
  }).toBeGreaterThan(0);
  let last: { x: number; width: number } | null = null;
  let settled: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const current = await locator.boundingBox();
    if (!current) {
      last = null;
      return false;
    }
    const stable = last !== null && last.x === current.x && last.width === current.width;
    last = { x: current.x, width: current.width };
    if (stable) settled = current;
    return stable;
  }).toBe(true);
  return settled!;
}

test.describe('scroll lock does not reshape the page', () => {
  test('the test environment actually renders a classic scrollbar', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await page.goto('/register');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Without this the remaining assertions would pass vacuously. The page only
    // overflows once its content below the heading has rendered (#2592).
    await expect.poll(async () => {
      const metrics = await pageMetrics(page);
      return metrics.innerWidth - metrics.clientWidth;
    }).toBeGreaterThan(0);
  });

  for (const route of AUTH_ROUTES) {
    test(`keeps the ${route.key} card and hero backdrop in place while the language menu is open`, async ({
      page,
    }) => {
      await page.setViewportSize(VIEWPORT);
      await page.goto(route.path);
      await expect(page.getByRole('heading', { level: 1, name: route.heading })).toBeVisible();

      // CSS rather than a role query: an open Modal marks the whole app root
      // `aria-hidden`, so role-based locators stop resolving inside it exactly
      // when this test needs to measure.
      const card = page.locator('.MuiPaper-root:has(h1)').first();
      const before = await waitForClassicScrollbarAndStableBox(page, card);

      await languageButton(page).click();
      await expect(page.getByRole('menuitemradio', { name: 'English (UK)' })).toBeVisible();

      // The scroll lock has to remove the scrollbar it compensates for,
      // otherwise the compensation padding is pure loss and shifts the page.
      await expect.poll(async () => {
        const open = await pageMetrics(page);
        return open.innerWidth - open.clientWidth;
      }).toBe(0);
      const open = await pageMetrics(page);

      // No layout shift: the card must not move by so much as a pixel.
      await expect.poll(async () => {
        const during = await card.boundingBox();
        if (!during) return false;
        return Math.abs(during.x - before.x) <= 1 && Math.abs(during.width - before.width) <= 1;
      }).toBe(true);

      // No bare strip: the dimming overlay has to reach the viewport edges,
      // exactly like the hero image it sits on.
      await expect.poll(async () => {
        const overlay = await page.getByTestId('hero-image-overlay').boundingBox();
        if (!overlay) return false;
        return overlay.x <= 1 && Math.abs(overlay.x + overlay.width - open.innerWidth) <= 1;
      }).toBe(true);

      await page.keyboard.press('Escape');
      await expect(page.getByRole('menuitemradio', { name: 'English (UK)' })).toHaveCount(0);

      await expect.poll(async () => {
        const after = await card.boundingBox();
        if (!after) return false;
        return Math.abs(after.x - before.x) <= 1 && Math.abs(after.width - before.width) <= 1;
      }).toBe(true);
    });
  }

  test('keeps the landing page header in place while the language menu is open', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await gotoRenderedByApp(page, '/');
    // CSS rather than a role query: an open Menu marks the whole app root
    // `aria-hidden`, so role-based locators stop resolving inside it exactly
    // when this test needs to measure (see the auth-route case above).
    const logo = page.locator('header a[aria-label="Zum Seitenanfang"]');
    await expect(logo).toHaveText('OpenFarmPlanner');

    const before = await waitForClassicScrollbarAndStableBox(page, logo);

    await languageButton(page).click();
    await expect(page.getByRole('menuitemradio', { name: 'English (UK)' })).toBeVisible();

    await expect.poll(async () => {
      const during = await logo.boundingBox();
      if (!during) return false;
      return Math.abs(during.x - before.x) <= 1;
    }).toBe(true);
  });
});

test('fits the crop split view without document scrolling and keeps both panes scrollable', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  await loginWithDeterministicProject(page, request, `crop-scroll-${testInfo.workerIndex}`);
  const imported = await apiRequest<{ created_count: number; errors: unknown[] }>(page, 'POST', '/crops/import/apply/', {
    items: Array.from({ length: 45 }, (_, index) => ({ name: `Scroll crop ${String(index).padStart(2, '0')}` })),
  });
  expect(imported.errors).toEqual([]);
  expect(imported.created_count).toBe(45);
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Long scroll details',
    notes: Array.from({ length: 40 }, (_, index) => `Paragraph ${index}: synthetic notes for scrolling.`).join('\n\n'),
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 1024, height: 900 },
    { width: 1440, height: 450 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await waitForPageStable(page, /Kulturbibliothek/i);
    const list = page.getByRole('listbox', { name: 'Kulturen', exact: true });
    const details = page.getByTestId('crop-detail-header').locator('xpath=ancestor::div[contains(@class, "MuiCard-root")][1]');
    await expect(list.getByRole('option')).toHaveCount(46);
    await expect(details.getByText('Paragraph 39:', { exact: false })).toHaveCount(1);

    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1);
    await expect.poll(() => page.evaluate(() => window.innerWidth - document.documentElement.clientWidth)).toBe(0);
    for (const pane of [list, details]) {
      const otherPane = pane === list ? details : list;
      const otherScrollTop = await otherPane.evaluate(element => element.scrollTop);
      expect(await pane.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(100);
      await pane.hover();
      await page.mouse.wheel(0, 400);
      await expect.poll(() => pane.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      expect(await otherPane.evaluate(element => element.scrollTop)).toBe(otherScrollTop);
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await details.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(details.getByRole('heading', { name: 'Lieferantendaten', exact: true })).toBeInViewport();
    const screenshot = testInfo.outputPath(`crop-scroll-${viewport.width}-${viewport.height}.png`);
    await page.screenshot({ path: screenshot, animations: 'disabled' });
    await testInfo.attach(`crop-scroll-${viewport.width}-${viewport.height}`, { path: screenshot, contentType: 'image/png' });
  }

  for (const viewport of [
    { width: 1440, height: 900, fontSize: '200%' },
    { width: 1440, height: 300, fontSize: '100%' },
    { width: 375, height: 800, fontSize: '100%' },
    { width: 800, height: 375, fontSize: '100%' },
    // A 200% browser zoom leaves this CSS viewport on a 1440x900 display.
    { width: 720, height: 450, fontSize: '100%' },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.evaluate(fontSize => { document.documentElement.style.fontSize = fontSize; }, viewport.fontSize);
    const header = page.getByTestId('crop-detail-header');
    await header.getByRole('button', { name: 'Bearbeiten', exact: true }).scrollIntoViewIfNeeded();
    await expect(header.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeInViewport();
    const lastSection = page.getByRole('heading', { name: 'Lieferantendaten', exact: true });
    await lastSection.scrollIntoViewIfNeeded();
    await expect(lastSection).toBeInViewport();
    const screenshot = testInfo.outputPath(`crop-scroll-${viewport.width}-${viewport.height}-${viewport.fontSize}.png`);
    await page.screenshot({ path: screenshot, animations: 'disabled' });
    await testInfo.attach(`crop-scroll-${viewport.width}-${viewport.height}-${viewport.fontSize}`, { path: screenshot, contentType: 'image/png' });
  }

  // Return from a scrolled mobile/short view without reloading: document scroll
  // must not get added to the desktop height calculation.
  await page.setViewportSize({ width: 1440, height: 1600 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(1);
  const sparse = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Short details' });
  await page.goto(`/app/crops?cropId=${sparse.id}`);
  const details = page.getByTestId('crop-detail-header').locator('xpath=ancestor::div[contains(@class, "MuiCard-root")][1]');
  await expect(details.getByRole('heading', { name: 'Lieferantendaten', exact: true })).toBeVisible();
  await expect.poll(() => details.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
});

test('starts the crop details at the top for another crop and keeps the position for the same one', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  await loginWithDeterministicProject(page, request, `crop-scroll-selection-${testInfo.workerIndex}`);
  const notes = Array.from({ length: 40 }, (_, index) => `Paragraph ${index}: synthetic notes.`).join('\n\n');
  const imported = await apiRequest<{ created_count: number }>(page, 'POST', '/crops/import/apply/', {
    items: Array.from({ length: 45 }, (_, index) => ({
      name: `Scroll crop ${String(index).padStart(2, '0')}`, botanical_name: 'Scrollus primus', notes,
    })),
  });
  expect(imported.created_count).toBe(45);
  const parent = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Zz parent', notes });
  await apiRequest(page, 'POST', '/crops/', { name: 'Zz parent', variety: 'Zz variety', general_crop: parent.id, notes });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/app/crops?cropId=${parent.id}`);
  await waitForPageStable(page, /Kulturbibliothek/i);
  const list = page.getByRole('listbox', { name: 'Kulturen', exact: true });
  const header = page.getByTestId('crop-detail-header');
  const details = header.locator('xpath=ancestor::div[contains(@class, "MuiCard-root")][1]');
  const scrollTop = (pane: Locator) => pane.evaluate(element => element.scrollTop);
  const scrollDetails = async (top: number) => {
    await details.evaluate((element, value) => { element.scrollTop = value; }, top);
    await expect.poll(() => scrollTop(details)).toBe(top);
  };
  const expectFromTop = async (name: string) => {
    await expect(header.getByRole('heading', { name })).toBeInViewport();
    await expect.poll(() => scrollTop(details)).toBe(0);
  };

  // From the "Sorten" table, which is still in view after a short scroll.
  const varietyRow = page.getByTestId('varieties-comparison-table').getByRole('row', { name: /Zz variety/ });
  await scrollDetails(40);
  await varietyRow.click();
  await expectFromTop('Zz parent');
  await expect(header).toContainText('Zz variety');

  // Between a Sorte and its Kultur, then another crop, from the list.
  await scrollDetails(500);
  await list.getByRole('option', { name: 'Zz parent', exact: false }).first().click();
  await expectFromTop('Zz parent');
  await list.evaluate(element => { element.scrollTop = element.scrollHeight / 2; });
  const listTop = await scrollTop(list);
  await scrollDetails(500);
  await list.getByRole('option', { name: 'Scroll crop 30' }).click();
  await expectFromTop('Scroll crop 30');
  expect(await scrollTop(list)).toBe(listTop);

  // With the arrow keys.
  await scrollDetails(500);
  await page.keyboard.press('ArrowDown');
  await expectFromTop('Scroll crop 31');

  // Editing the same crop: dispatched clicks, so that Playwright does not scroll
  // the header's button into view itself.
  await scrollDetails(500);
  const edit = header.getByRole('button', { name: 'Bearbeiten', exact: true });
  const dialog = page.getByRole('dialog');
  await edit.dispatchEvent('click');
  await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(await scrollTop(details)).toBe(500);
  await edit.dispatchEvent('click');
  await dialog.getByRole('textbox', { name: 'Lateinischer Name' }).fill('Scrollus testus');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(details.getByText('Scrollus testus').first()).toBeAttached();
  await waitForPageStable(page);
  expect(await scrollTop(details)).toBe(500);
});

test('starts the library details at the top for another entry', async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const stamp = `${testInfo.workerIndex}-${Date.now()}`;
  await loginWithDeterministicProject(page, request, `library-scroll-${stamp}`, { loginAsAdmin: true, libraryModerator: true });
  const notes = Array.from({ length: 40 }, (_, index) => `Paragraph ${index}: synthetic notes.`).join('\n\n');
  const entries: { id: number; name: string }[] = [];
  for (const label of ['first', 'second']) {
    const name = `Synthetic scroll ${label} ${stamp}`;
    const species = await apiRequest<{ id: number }>(page, 'POST', '/crop-species/', { name });
    await apiRequest(page, 'POST', `/crop-species/${species.id}/approve/`, {
      translations: ['de', 'en', 'fr', 'es'].map((language_code) => ({ language_code, common_name: name })),
    });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name, variety: '', crop_species: species.id, growth_duration_days: 80, harvest_duration_days: 20, notes,
    });
    const published = await apiRequest<{ public_crop: { id: number } }>(page, 'POST', `/crops/${crop.id}/publish-public/`, {
      accepted_public_library_terms: true, crop_species_id: species.id, publish_as_general: true, original_language_code: 'de',
    });
    entries.push({ id: published.public_crop.id, name });
  }

  await page.setViewportSize({ width: 1440, height: 600 });
  await page.goto(`/app/crop-library?cropId=${entries[0].id}`);
  const header = page.getByTestId('public-crop-detail-header');
  const details = header.locator('xpath=ancestor::div[contains(@class, "MuiCard-root")][1]');
  await expect(details.getByText('Paragraph 39:', { exact: false })).toHaveCount(1);
  await details.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => details.evaluate(element => element.scrollTop)).toBeGreaterThan(100);

  await page.getByRole('option', { name: entries[1].name }).click();

  await expect(header).toContainText(entries[1].name);
  await expect(header.getByRole('heading').first()).toBeInViewport();
  await expect.poll(() => details.evaluate(element => element.scrollTop)).toBe(0);
});

// The growing-areas list hides MUI's vertical scrollbar for its own track. Hidden
// with display: none, MUI measured a 0px scrollbar and reserved no room for the
// horizontal one, which then covered the last row once the columns overflowed.
for (const bedCount of [4, 30]) {
  test(`keeps the last growing-area row above the horizontal scrollbar (${bedCount} beds)`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1024, height: 810 });
    await loginWithDeterministicProject(page, request, `scrollbar-hierarchy-last-row-${bedCount}`, { loginAsAdmin: true });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Acker' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
      name: 'Feld', location: location.id, length_m: 100, width_m: 50,
    });
    for (let index = 1; index <= bedCount; index += 1) {
      await apiRequest(page, 'POST', '/beds/', { name: `Beet ${index}`, field: field.id, length_m: 2, width_m: 1 });
    }
    await page.goto('/app/fields-beds');
    await expect(page.getByText('Beet 1', { exact: true })).toBeVisible();

    // The optional site-condition columns make the columns wider than the table.
    const toolbar = page.getByTestId('growing-area-search-toolbar');
    await toolbar.getByRole('button', { name: 'Spalten' }).click();
    for (const column of ['Licht', 'Feuchtigkeit', 'Bewässerung verfügbar']) {
      await page.getByRole('checkbox', { name: column }).check();
    }
    await page.keyboard.press('Escape');

    const scroller = page.locator('.MuiDataGrid-virtualScroller');
    await expect.poll(() => scroller.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    await scroller.evaluate((element) => { element.scrollTop = element.scrollHeight; });

    await expect.poll(() => page.evaluate(() => {
      const scrollbar = document.querySelector('.MuiDataGrid-scrollbar--horizontal');
      const rowBottoms = Array.from(document.querySelectorAll('[role="row"][data-id]'))
        .map((row) => row.getBoundingClientRect().bottom);
      if (!scrollbar || rowBottoms.length === 0) return Number.NaN;
      return Math.round(Math.max(...rowBottoms) - scrollbar.getBoundingClientRect().top);
    })).toBeLessThanOrEqual(0);
  });
}

test('growing-area columns fit when there is room and preserve a manual width', async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  await loginWithDeterministicProject(page, request, 'scrollbar-hierarchy-column-fit', {
    loginAsAdmin: true, demoProject: true, demoYear: 2026,
  });
  await page.goto('/app/fields-beds');
  const grid = page.getByRole('grid');
  const toolbar = page.getByTestId('growing-area-search-toolbar');
  const horizontal = grid.locator('.MuiDataGrid-scrollbar--horizontal');
  const header = (field: string) => grid.locator(`[role="columnheader"][data-field="${field}"]`);
  const setSiteColumns = async (visible: boolean) => {
    await toolbar.getByRole('button', { name: 'Spalten' }).click();
    for (const name of ['Licht', 'Feuchtigkeit', 'Bewässerung verfügbar']) {
      await page.getByRole('checkbox', { name, exact: true }).setChecked(visible);
    }
    await toolbar.getByRole('searchbox').click();
    await expect(page.getByRole('checkbox', { name: 'Licht', exact: true })).toBeHidden();
  };

  await expect(grid.getByText('Gründüngung Reserve', { exact: true })).toBeVisible();
  await expect(page.locator('.MuiDataGrid-root')).toHaveAttribute('aria-busy', 'false');
  await expect(horizontal).toBeHidden();
  await setSiteColumns(true);
  await expect(header('irrigation')).toBeVisible();
  await expect(horizontal).toBeHidden();
  const irrigationLabel = header('irrigation').locator('.MuiDataGrid-columnHeaderTitle');
  await expect.poll(() => irrigationLabel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

  // The site columns overflow at this width; the remaining content-sized columns, including the
  // demo's planned-plant rows in the name column, still fit.
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(horizontal).toBeVisible();
  const scroller = grid.locator('.MuiDataGrid-virtualScroller');
  await scroller.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await expect.poll(() => scroller.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  const note = grid.locator('[role="row"][data-id] [data-field="notes"]').first();
  await expect.poll(async () => Math.abs((await box(header('notes'))).x - (await box(note)).x)).toBeLessThanOrEqual(1);
  await expectNoHorizontalPageOverflow(page);
  await setSiteColumns(false);
  await expect(header('irrigation')).toHaveCount(0);
  await expect(horizontal).toBeHidden();
  await setSiteColumns(true);
  await expect(horizontal).toBeVisible();
  await page.setViewportSize({ width: 1920, height: 900 });
  await expect(horizontal).toBeHidden();

  const nameHeader = header('name');
  const before = (await box(nameHeader)).width;
  const grip = await box(nameHeader.locator('.MuiDataGrid-columnSeparator--resizable'));
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 430, y, { steps: 8 });
  await page.mouse.up();
  // A drag can exceed the automatic width limits.
  await expect.poll(async () => (await box(nameHeader)).width).toBeGreaterThanOrEqual(before + 429);
  const manualWidth = (await box(nameHeader)).width;
  await expect(horizontal).toBeVisible();
  await nameHeader.getByRole('button', { name: 'Eine Hierarchieebene ausblenden' }).click();
  await expect(grid.getByText('Gründüngung Reserve', { exact: true })).toHaveCount(0);
  await nameHeader.getByRole('button', { name: 'Eine Hierarchieebene mehr anzeigen' }).click();
  await expect(grid.getByText('Gründüngung Reserve', { exact: true })).toBeVisible();
  await expect.poll(async () => Math.abs((await box(nameHeader)).width - manualWidth)).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 768, height: 900 });
  await expect.poll(async () => Math.abs((await box(nameHeader)).width - manualWidth)).toBeLessThanOrEqual(1);
  await expect(horizontal).toBeVisible();
  const bedRow = grid.getByRole('row').filter({ hasText: 'Gründüngung Reserve' });
  const rowActions = bedRow.getByRole('button', { name: 'Aktionen', exact: true });
  await rowActions.scrollIntoViewIfNeeded();
  await expect.poll(async () => {
    const actionBox = await box(rowActions);
    const gridBox = await box(grid);
    return actionBox.x + actionBox.width - (gridBox.x + gridBox.width);
  }).toBeLessThanOrEqual(0);
  await rowActions.click();
  const bedDetails = page.getByRole('menuitem', { name: 'Beetdetails', exact: true });
  await expect(bedDetails).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(bedDetails).toBeHidden();

  await page.setViewportSize({ width: 1920, height: 900 });
  await expect.poll(async () => Math.abs((await box(nameHeader)).width - manualWidth)).toBeLessThanOrEqual(1);
  await expect(horizontal).toBeVisible();
  await setSiteColumns(false);
  await expect(horizontal).toBeHidden();
  await expect.poll(async () => Math.abs((await box(nameHeader)).width - manualWidth)).toBeLessThanOrEqual(1);
  await expectNoHorizontalPageOverflow(page);
});

test('keeps the notification title row clear of the classic scrollbar in every language (#3368)', async ({ page, request }, testInfo) => {
  test.setTimeout(120_000);
  const results = Array.from({ length: 22 }, (_, index) => ({
    id: index + 1,
    notification_type: 'crop_species_proposal_accepted',
    message: 'Your proposal was accepted.',
    context: { name: `Sorte ${index + 1}` },
    target_type: 'public_crop',
    target_id: index + 1,
    is_read: false,
    created_at: new Date().toISOString(),
  }));
  await page.route(/\/api\/notifications\//, async (route) => {
    const sent = await route.request().allHeaders();
    await route.fulfill({
      status: route.request().method() === 'OPTIONS' ? 204 : 200,
      headers: {
        'access-control-allow-origin': sent.origin ?? e2eBaseURL,
        'access-control-allow-credentials': 'true',
        'access-control-allow-headers': sent['access-control-request-headers'] ?? '*',
      },
      json: { count: results.length, next: null, previous: null, results, unread_count: results.length },
    });
  });
  await loginWithDeterministicProject(page, request, `scrollbar-notifications-${testInfo.workerIndex}`, { loginAsAdmin: true });

  for (const [code, texts] of Object.entries({ de, en, es, fr, it, nl, pt, sv })) {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: code });
    for (const [width, height] of code === 'de' ? [[1440, 900], [768, 900], [800, 375]] : [[1440, 900]]) {
      await page.setViewportSize({ width, height });
      await page.goto('/app/crops');
      await expect(page.locator('html')).toHaveAttribute('lang', code);
      await page.getByRole('button', { name: new RegExp(`^${texts.bell.title}`) }).click();
      const menu = page.getByRole('menu');
      const action = menu.getByRole('menuitem', { name: texts.markAllRead.label, exact: true });
      await expect(action).toBeVisible();
      const panel = menu.locator('xpath=..');
      await expect.poll(() => panel.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.opacity === '1' && ['none', 'matrix(1, 0, 0, 1, 0, 0)'].includes(style.transform);
      })).toBe(true);
      const metrics = await panel.evaluate((element) => ({
        scrollbar: element.offsetWidth - element.clientWidth,
        overflow: element.scrollWidth - element.clientWidth,
        right: element.getBoundingClientRect().left + element.clientWidth,
      }));
      expect(metrics.scrollbar, `${code}: classic scrollbar`).toBeGreaterThan(0);
      expect(metrics.overflow, `${code}: no sideways scrolling`).toBeLessThanOrEqual(0);
      const actionBox = await box(action);
      expect(actionBox.x + actionBox.width, `${code}: action before the scrollbar`).toBeLessThan(metrics.right);
      // One line: the action is no taller than a single body2 line with its padding.
      expect(actionBox.height, `${code}: one line`).toBeLessThan(36);
      const title = menu.getByText(texts.bell.title, { exact: true });
      expect((await box(title)).height, `${code}: title on one line`).toBeLessThan(36);
      const panelBox = await box(panel);
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(width);
      if (code === 'de' || code === 'es') {
        await page.screenshot({ path: testInfo.outputPath(`notifications-${code}-${width}.png`), animations: 'disabled' });
      }
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  }
});
