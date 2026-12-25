import {
  boxOf,
  expect,
  expectNoBrokenValues,
  expectNoHorizontalPageOverflow,
  gotoAppPage,
  isMobileProject,
  LAYOUT_TOLERANCE_PX,
  loginToFixtureProject,
  test,
} from './fixtures';

// The fixture project's 2026 season holds twelve planting plans: enough for
// the grid to scroll in the header test below.
const CURRENT_SEASON_PLAN_COUNT = 12;

test.describe('Anbaupläne table', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    await loginToFixtureProject(page, testInfo);
    await gotoAppPage(page, '/app/planting-plans', 'Anbaupläne');
  });

  test('renders the season\'s plans without horizontal page overflow', async ({ page }, testInfo) => {
    await expect(page.getByRole('status').filter({ hasText: 'Anbaupläne' }))
      .toHaveText(`${CURRENT_SEASON_PLAN_COUNT} Anbaupläne`);

    if (isMobileProject(testInfo)) {
      // Phones get one card per plan instead of the grid.
      await expect(page.getByRole('button', { name: 'Details anzeigen' })).toHaveCount(CURRENT_SEASON_PLAN_COUNT);
    } else {
      const rows = page.locator('[role="row"][data-id]');
      await expect(rows.first()).toBeVisible();
      // The grid virtualizes rows below the fold, so count through its
      // aria-rowcount (every plan plus the header row).
      await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', String(CURRENT_SEASON_PLAN_COUNT + 1));
    }

    await expectNoHorizontalPageOverflow(page);
    await expectNoBrokenValues(page);
  });

  test('keeps the column headers visible while the grid scrolls', async ({ page }, testInfo) => {
    test.skip(isMobileProject(testInfo), 'Phones render plan cards without a grid header.');
    // A shorter window makes sure the
    // grid's own body scrolls.
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: viewport.width, height: 480 });

    const header = page.getByRole('columnheader', { name: 'Kultur (Sorte)' });
    await expect(header).toBeVisible();
    // The body only scrolls once the season's plans are rendered.
    await expect(page.locator('[role="row"][data-id]').first()).toBeVisible();
    const scroller = page.locator('.MuiDataGrid-virtualScroller');
    await expect.poll(
      () => scroller.evaluate(element => element.scrollHeight - element.clientHeight),
      { message: 'the grid has nothing to scroll at this viewport' },
    ).toBeGreaterThan(0);
    let before = await boxOf(header);
    await expect.poll(async () => {
      const first = await boxOf(header);
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
      const next = await boxOf(header);
      before = next;
      return Math.abs(next.y - first.y);
    }).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);

    const scrolled = await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(scrolled, 'the grid has nothing to scroll at this viewport').toBeGreaterThan(0);
    // The last plan must now be on screen, proving the grid itself scrolled.
    await expect(page.locator('[role="row"][data-id]').last()).toBeInViewport();

    await expect(header).toBeInViewport();
    await expect.poll(
      async () => Math.abs((await boxOf(header)).y - before.y),
      { message: 'column header moved with the rows' },
    ).toBeLessThanOrEqual(LAYOUT_TOLERANCE_PX);
  });
});
