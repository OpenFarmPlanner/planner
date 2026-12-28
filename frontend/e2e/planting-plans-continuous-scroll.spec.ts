import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PaginatedResponse, PlantingPlan, PlantingPlanImportApplyResponse } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

async function createPlantingPlanFixtures(
  page: Page,
  request: APIRequestContext,
  scenario: string,
  rowCount: number,
): Promise<void> {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });

  await test.step('Fixture: scroll data', async () => {
    // Past dates can become actual-only history on import. Keep these rows planned.
    const year = new Date().getUTCFullYear() + 1;
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const projectId = await page.evaluate(id => {
      const project = localStorage.getItem('activeProjectId');
      localStorage.setItem(`activeSeasonId:${project}`, String(id));
      return Number(project);
    }, season.id);
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Scroll location' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Scrollfeld', location: location.id });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Scrollbeet', field: field.id, length_m: 120, width_m: 1,
    });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Scrollkultur',
      variety: 'Sorte A',
      propagation_duration_days: 21,
      cultivation_type: 'pre_cultivation',
      cultivation_types: ['pre_cultivation'],
      plants_per_m2: 4,
    });

    await test.step('Fixture: scroll plans', async () => {
      // The importer deduplicates matching crop, bed and planting date in a season.
      const dateFromApril = (offset: number) => new Date(Date.UTC(year, 3, 1 + offset)).toISOString().slice(0, 10);
      const plans = Array.from({ length: rowCount }, (_, index) => ({
        bed_id: bed.id,
        crop_id: crop.id,
        cultivation_type: 'pre_cultivation',
        planned_planting_date: dateFromApril(index),
        planned_harvest_start: dateFromApril(index + 30),
        area_usage_sqm: 1,
      }));
      const applied = await apiRequest<PlantingPlanImportApplyResponse>(
        page, 'POST', '/planting-plan-imports/apply/', { source_project_id: projectId, plans }, season.id,
      );
      expect(applied).toMatchObject({
        project: { id: projectId },
        created_count: rowCount,
        error_count: 0,
        duplicate_count: 0,
        history_count: 0,
      });

      // Exercise the same default pagination as the grid, including its second page.
      const pageSize = 100;
      const rows: PlantingPlan[] = [];
      for (let n = 1; n <= Math.ceil(rowCount / pageSize); n++) {
        const result = await apiRequest<PaginatedResponse<PlantingPlan>>(
          page, 'GET', `/planting-plans/?page=${n}`, undefined, season.id,
        );
        expect(result.count).toBe(rowCount);
        expect(result.results).toHaveLength(Math.min(pageSize, rowCount - rows.length));
        rows.push(...result.results);
        if (rows.length < rowCount) expect(result.next).toContain(`page=${n + 1}`);
        else expect(result.next).toBeNull();
      }
      expect(rows).toHaveLength(rowCount);
      expect(new Set(rows.map(row => row.id)).size).toBe(rowCount);
      const misplaced = rows.filter(row => row.season !== season.id || row.bed !== bed.id || row.crop !== crop.id);
      expect(misplaced).toEqual([]);
      expect(rows.map(row => row.planting_date).sort()).toEqual(plans.map(plan => plan.planned_planting_date));
    });
  });
}

async function getVirtualScrollerMetrics(page: Page, options: { attemptScroll?: boolean } = {}): Promise<{
  clientHeight: number;
  firstRenderedRowId: string | null;
  scrollHeight: number;
  scrollTopAfterScrollAttempt: number;
}> {
  const virtualScroller = page.locator('.MuiDataGrid-virtualScroller').first();
  await expect(virtualScroller).toBeVisible();

  return virtualScroller.evaluate(async (element, attemptScroll) => {
    if (attemptScroll) {
      element.scrollTop = 32;
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    }
    return {
      clientHeight: element.clientHeight,
      firstRenderedRowId: element.querySelector('[role="row"][data-id]')?.getAttribute('data-id') ?? null,
      scrollHeight: element.scrollHeight,
      scrollTopAfterScrollAttempt: element.scrollTop,
    };
  }, Boolean(options.attemptScroll));
}

async function getDesktopGridLayoutMetrics(page: Page): Promise<{
  footerContainerCount: number;
  gridLeft: number;
  gridWidth: number;
  hasVisibleMuiHorizontalScrollbar: boolean;
  outerScrollClientWidth: number;
  outerScrollWidth: number;
  workspaceCenter: number;
  viewportWidth: number;
}> {
  const grid = page.locator('.MuiDataGrid-root').first();
  await expect(grid).toBeVisible();

  return grid.evaluate((element) => {
    const gridRect = element.getBoundingClientRect();
    const horizontalScrollbars = Array.from(element.querySelectorAll<HTMLElement>('.MuiDataGrid-scrollbar--horizontal'));
    const hasVisibleMuiHorizontalScrollbar = horizontalScrollbars.some((scrollbar) => {
      const styles = window.getComputedStyle(scrollbar);
      const rect = scrollbar.getBoundingClientRect();
      return styles.display !== 'none' && styles.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    });
    let outerScrollContainer = element;
    const workspace = element.closest('main')!.getBoundingClientRect();
    let ancestor = element.parentElement;
    while (ancestor) {
      const overflowX = window.getComputedStyle(ancestor).overflowX;
      if (overflowX === 'auto' || overflowX === 'scroll') {
        outerScrollContainer = ancestor;
        break;
      }
      ancestor = ancestor.parentElement;
    }
    return {
      footerContainerCount: element.querySelectorAll('.MuiDataGrid-footerContainer').length,
      gridLeft: gridRect.left,
      gridWidth: gridRect.width,
      hasVisibleMuiHorizontalScrollbar,
      outerScrollClientWidth: outerScrollContainer.clientWidth,
      outerScrollWidth: outerScrollContainer.scrollWidth,
      workspaceCenter: workspace.left + workspace.width / 2,
      viewportWidth: window.innerWidth,
    };
  });
}

test.describe('planting plans continuous scroll', () => {
  test('does not leave a vertical scroll range when all rows fit', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await createPlantingPlanFixtures(page, request, 'planting-plans-short-scroll', 3);

    await page.goto('/app/planting-plans');
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });

    const metrics = await getVirtualScrollerMetrics(page, { attemptScroll: true });
    expect(metrics.scrollHeight - metrics.clientHeight).toBeLessThanOrEqual(1);
    expect(metrics.scrollTopAfterScrollAttempt).toBe(0);
    await expect(page.getByTestId('continuous-scrollbar-thumb')).toHaveCount(0);
  });

  test('keeps the virtual scroller active when rows exceed the available height', async ({ page, request }) => {
    await page.setViewportSize({ width: 2048, height: 900 });
    await createPlantingPlanFixtures(page, request, 'planting-plans-long-scroll', 120);

    await page.goto('/app/planting-plans');
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });
    await page.evaluate(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });

    const beforeScroll = await getVirtualScrollerMetrics(page);
    await expect(page.getByTestId('continuous-scrollbar-thumb')).toBeVisible();
    await expect(page.locator('.MuiDataGrid-root').first()).toHaveAttribute('aria-busy', 'false');
    const notes = page.locator('[role="columnheader"][data-field="notes"]');
    await notes.press('Enter');
    await expect(notes).toHaveAttribute('aria-sort', /ascending|descending/);
    await notes.hover();
    await expect(notes.getByRole('button', { name: 'Notizen Spaltenmenü' })).toBeVisible();
    const label = notes.locator('.MuiDataGrid-columnHeaderTitleContainerContent > span');
    await expect(label).toHaveText('Notizen');
    await expect.poll(() => label.evaluate(node => {
      const header = node.closest('[role="columnheader"]')!.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(node);
      // Allow the normal heading padding, sort and menu space, and font rounding.
      const headingAllowance = 22 + 30 + 24 + 6;
      return node.scrollWidth <= node.clientWidth + 1 && header.width >= 56
        && header.width <= Math.ceil(text.getBoundingClientRect().width) + headingAllowance;
    })).toBe(true);
    const layout = await getDesktopGridLayoutMetrics(page);
    expect(layout.footerContainerCount).toBe(0);
    expect(layout.hasVisibleMuiHorizontalScrollbar).toBe(false);
    // The localized columns should fit without stretching the grid to fill
    // the workspace or introducing a horizontal scrollbar at this width.
    expect(layout.gridLeft + layout.gridWidth).toBeLessThan(layout.viewportWidth - 20);
    expect(layout.outerScrollWidth).toBeLessThanOrEqual(layout.outerScrollClientWidth + 1);
    expect(Math.abs(layout.gridLeft + layout.gridWidth / 2 - layout.workspaceCenter)).toBeLessThanOrEqual(2);

    // On a wide screen the table is narrower than its (centered) container,
    // so the scrollbar track must hug the table's own right edge — not the
    // container's — or it visibly floats off in the empty space beside the
    // table.
    const gridRight = layout.gridLeft + layout.gridWidth;
    const wideTrackBox = await page.getByTestId('continuous-scrollbar-track').boundingBox();
    expect(wideTrackBox).not.toBeNull();
    expect(wideTrackBox!.x + wideTrackBox!.width).toBeGreaterThan(gridRight - 5);
    expect(wideTrackBox!.x + wideTrackBox!.width).toBeLessThan(gridRight + 5);

    await page.setViewportSize({ width: 1000, height: 900 });
    const narrowLayout = await getDesktopGridLayoutMetrics(page);
    expect(narrowLayout.hasVisibleMuiHorizontalScrollbar).toBe(false);
    expect(narrowLayout.outerScrollWidth).toBeGreaterThan(narrowLayout.outerScrollClientWidth);

    await page.locator('.MuiDataGrid-virtualScroller').first().hover();
    await page.mouse.wheel(0, 1400);

    await expect.poll(async () => {
      const afterScroll = await getVirtualScrollerMetrics(page);
      return afterScroll.scrollTopAfterScrollAttempt;
    }).toBeGreaterThan(beforeScroll.scrollTopAfterScrollAttempt);
  });

  test('keeps the scrollbar thumb inside its track after scrolling to the last internal page', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    // More than the 100-row internal page size, so the end of the list is a
    // short last page — where the thumb used to overflow past the bottom of
    // its track by the height of the column header row.
    await createPlantingPlanFixtures(page, request, 'planting-plans-end-of-list', 120);

    await page.goto('/app/planting-plans');
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('continuous-scrollbar-thumb')).toBeVisible();

    const gridHeightAtTop = await page.locator('.MuiDataGrid-root').first().evaluate(
      (element) => element.getBoundingClientRect().height,
    );

    await page.locator('.MuiDataGrid-virtualScroller').first().hover();
    await expect.poll(async () => {
      await page.mouse.wheel(0, 1200);
      return page.evaluate(() => {
        const rows = document.querySelectorAll('.MuiDataGrid-row');
        return rows[rows.length - 1]?.getAttribute('data-rowindex') ?? null;
      });
    }, { timeout: 20_000 }).toBe('119');

    // The grid sizes itself to the rows its current internal page holds, so an
    // unbalanced last page (100/100/... plus a remainder) collapsed the table
    // to a fraction of its height as soon as the user reached the end.
    const gridHeightAtEnd = await page.locator('.MuiDataGrid-root').first().evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    expect(Math.abs(gridHeightAtEnd - gridHeightAtTop)).toBeLessThanOrEqual(32);

    const track = await page.getByTestId('continuous-scrollbar-track').boundingBox();
    const thumb = await page.getByTestId('continuous-scrollbar-thumb').boundingBox();
    expect(track).not.toBeNull();
    expect(thumb).not.toBeNull();
    expect(thumb!.y).toBeGreaterThanOrEqual(track!.y - 1);
    expect(thumb!.y + thumb!.height).toBeLessThanOrEqual(track!.y + track!.height + 1);
  });

  test('Ctrl+End/Ctrl+Home jump to the actual start/end of the complete dataset, not just the internal page', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    // More than the 100-row internal page size, so the dataset's real last
    // row lives on a second internal page that isn't mounted yet when the
    // grid first renders.
    await createPlantingPlanFixtures(page, request, 'planting-plans-keyboard-paging', 120);

    await page.goto('/app/planting-plans');
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });

    // A single click starts row edit mode and puts focus inside the cell's
    // editor; Escape leaves edit mode with the cell itself focused, which is
    // the view-mode state these keys act on (edit mode has its own Tab/arrow
    // handling — see keyboard-architecture.md).
    const firstCell = page.locator('[role="row"][data-rowindex="0"] [role="gridcell"][data-field="planting_date"]');
    await firstCell.click();
    await page.keyboard.press('Escape');
    await expect(firstCell).toHaveAttribute('tabindex', '0');

    // Spreadsheet semantics: Ctrl+End lands on the last row's last navigable
    // column, Ctrl+Home on the first row's first one.
    await page.keyboard.press('Control+End');
    await expect.poll(async () => page.evaluate(() => {
      const rows = document.querySelectorAll('.MuiDataGrid-row');
      return rows[rows.length - 1]?.getAttribute('data-rowindex') ?? null;
    }), { timeout: 20_000 }).toBe('119');
    const lastRow = page.locator('[role="row"][data-rowindex="119"]');
    await expect(lastRow.locator('[role="gridcell"][data-field="notes"]')).toHaveAttribute('tabindex', '0');

    await page.keyboard.press('Control+Home');
    await expect.poll(async () => page.evaluate(() => {
      const rows = document.querySelectorAll('.MuiDataGrid-row');
      return rows[0]?.getAttribute('data-rowindex') ?? null;
    }), { timeout: 20_000 }).toBe('0');
    const firstRow = page.locator('[role="row"][data-rowindex="0"]');
    await expect(firstRow.locator('[role="gridcell"][data-field="crop"]')).toHaveAttribute('tabindex', '0');
  });

  test('PageDown/PageUp move a full visible page of rows, not a single row', async ({ page, request }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    // More than the 100-row internal page size, so a PageDown chain has to
    // cross the internal row-window boundary before reaching the end.
    await createPlantingPlanFixtures(page, request, 'planting-plans-page-keys', 120);

    await page.goto('/app/planting-plans');
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });

    const getFocusedRowIndex = (): Promise<number> => page.evaluate(() => {
      const cell = document.querySelector('[role="gridcell"][tabindex="0"]');
      const row = cell?.closest('[role="row"]');
      return Number(row?.getAttribute('data-rowindex') ?? '-1');
    });

    // See the Ctrl+End/Ctrl+Home test above: click, then Escape back out of
    // row edit mode so the cell itself carries focus.
    const firstCell = page.locator('[role="row"][data-rowindex="0"] [role="gridcell"][data-field="planting_date"]');
    await firstCell.click();
    await page.keyboard.press('Escape');
    await expect.poll(getFocusedRowIndex).toBe(0);

    // Crossing an internal row-window boundary re-mounts the grid's rows, so
    // each press gets its own settling time instead of firing a burst the grid
    // would coalesce. While the boundary is being crossed no rendered cell
    // carries the roving tabindex, so wait for a real row to own focus again
    // before pressing on — a press that lands in that gap simply repeats.
    const pressUntilRowIndex = async (key: 'PageDown' | 'PageUp', edgeRowIndex: number): Promise<void> => {
      for (let attempt = 0; attempt < 25; attempt += 1) {
        if (await getFocusedRowIndex() === edgeRowIndex) {
          return;
        }
        await page.keyboard.press(key);
        await expect.poll(getFocusedRowIndex, { timeout: 10_000 }).toBeGreaterThanOrEqual(0);
      }
    };

    await page.keyboard.press('PageDown');
    await expect.poll(getFocusedRowIndex, { timeout: 20_000 }).toBeGreaterThan(1);
    const rowIndexAfterOnePageDown = await getFocusedRowIndex();

    // A second PageDown must move at least as far again, proving the step is
    // a repeatable "screenful" rather than a one-off jump, and must cross
    // into the second internal ~100-row page once it goes far enough.
    await page.keyboard.press('PageDown');
    await expect.poll(getFocusedRowIndex, { timeout: 20_000 })
      .toBeGreaterThanOrEqual(Math.min(119, rowIndexAfterOnePageDown * 2 - 1));

    // Repeated PageDown clamps at the real last row instead of overshooting.
    await pressUntilRowIndex('PageDown', 119);
    await expect.poll(getFocusedRowIndex, { timeout: 20_000 }).toBe(119);

    // PageUp mirrors the same full-page step back toward the start.
    await page.keyboard.press('PageUp');
    await expect.poll(getFocusedRowIndex, { timeout: 20_000 }).toBeLessThan(118);

    await pressUntilRowIndex('PageUp', 0);
    await expect.poll(getFocusedRowIndex, { timeout: 20_000 }).toBe(0);
  });

  test('keeps the vertical scrollbar track on-screen after scrolling horizontally on a narrow viewport', async ({ page, request }) => {
    const viewportWidth = 1000;
    await page.setViewportSize({ width: viewportWidth, height: 900 });
    await createPlantingPlanFixtures(page, request, 'planting-plans-horizontal-scroll', 120);

    await page.goto('/app/planting-plans');
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('continuous-scrollbar-track')).toBeVisible();

    await page.locator('.MuiDataGrid-root').first().evaluate((element) => {
      let ancestor = element.parentElement;
      while (ancestor) {
        const overflowX = window.getComputedStyle(ancestor).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll') {
          ancestor.scrollLeft = ancestor.scrollWidth;
          return;
        }
        ancestor = ancestor.parentElement;
      }
      throw new Error('outer horizontal scroll container not found');
    });

    // The track must stay pinned to the right edge of the visible viewport,
    // not scroll away with the (wider than viewport) table content.
    const trackBox = await page.getByTestId('continuous-scrollbar-track').boundingBox();
    expect(trackBox).not.toBeNull();
    expect(trackBox!.x).toBeGreaterThanOrEqual(0);
    expect(trackBox!.x + trackBox!.width).toBeLessThanOrEqual(viewportWidth);
  });

  test('scrolls a new row opened during loading into view once plans arrive without changing scroll on normal reload (#3100)', async ({ page, request }) => {
    const viewport = { width: 1440, height: 900 };
    await page.setViewportSize(viewport);
    await createPlantingPlanFixtures(page, request, 'planting-plans-new-row-during-load', 26);

    let delayPlans = true;
    await page.route('**/api/planting-plans/**', async (route) => {
      if (delayPlans && route.request().method() === 'GET') {
        await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      await route.continue();
    });

    await page.goto('/app/planting-plans');
    await expect(page.locator('.MuiDataGrid-root').first()).toBeVisible({ timeout: 10_000 });

    // Open a new row while the delayed GET /api/planting-plans/ response is still in flight.
    await page.keyboard.press('Alt+Shift+N');
    const newRow = page.locator('[role="row"].ofp-row-editing').first();
    await expect(newRow).toBeVisible({ timeout: 5_000 });
    const newRowId = await newRow.getAttribute('data-id');
    expect(newRowId).not.toBeNull();

    const cropInput = newRow.locator('input').first();
    await expect(cropInput).toBeFocused();
    await cropInput.fill('Scrollkultur');

    // Wait for the delayed plans to arrive and render alongside the new row.
    const plansLoaded = page.waitForResponse((response) =>
      response.url().includes('/api/planting-plans/') && response.request().method() === 'GET',
    );
    await plansLoaded;
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });

    // Focus and typed input must remain intact.
    await expect(newRow).toHaveAttribute('data-id', newRowId!);
    await expect(cropInput).toBeFocused();
    await expect(cropInput).toHaveValue('Scrollkultur');

    // The entire new row must be inside both the virtual scroller and the viewport.
    await expect.poll(async () => {
      return page.evaluate((rowId) => {
        const scroller = document.querySelector<HTMLElement>('.MuiDataGrid-virtualScroller');
        const row = document.querySelector<HTMLElement>(`[role="row"][data-id="${rowId}"]`);
        if (!scroller || !row) return null;
        const scrollerRect = scroller.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        return {
          rowTop: rowRect.top,
          rowBottom: rowRect.bottom,
          scrollerTop: scrollerRect.top,
          scrollerBottom: scrollerRect.bottom,
          viewportHeight: window.innerHeight,
          scrollTop: scroller.scrollTop,
          overflows: scroller.scrollHeight > scroller.clientHeight,
          scrolled: scroller.scrollTop > 0,
          insideScroller: rowRect.top >= scrollerRect.top - 1 && rowRect.bottom <= scrollerRect.bottom + 1,
          insideViewport: rowRect.top >= 0 && rowRect.bottom <= window.innerHeight,
        };
      }, newRowId!);
    }, { timeout: 5_000 }).toMatchObject({
      overflows: true,
      scrolled: true,
      insideScroller: true,
      insideViewport: true,
    });

    // A normal reload without an open new row must not jump the scroll position.
    delayPlans = false;
    await page.reload();
    await expect(page.getByText('Scrollkultur (Sorte A)').first()).toBeVisible({ timeout: 10_000 });
    await page.evaluate(async () => {
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
      await new Promise((resolve) => window.requestAnimationFrame(resolve));
    });
    const scrollAfterReload = await page.locator('.MuiDataGrid-virtualScroller').first().evaluate((el) => el.scrollTop);
    expect(scrollAfterReload).toBe(0);
  });
});
