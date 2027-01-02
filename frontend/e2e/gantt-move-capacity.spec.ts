import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

// #1519: shifting a plan in the field-occupancy calendar respects the bed's
// free area. A conflict shows up while dragging, and the drop reuses the
// planting-plan table's remaining-area dialog instead of saving the overlap.

interface PlanResponse {
  id: number;
  planting_date: string;
  area_usage_sqm: number | string;
  plants_count: number | null;
}

// Plans without a clearing date show a growth bar with a linked harvest bar.
const taskBar = (page: Page, planId: number): Locator =>
  page.locator(`[data-rmg-component="task"][data-task-id="plan-${planId}-growth"]`);

async function barLeft(bar: Locator): Promise<number> {
  const box = await bar.boundingBox();
  if (!box) throw new Error('task bar has no bounding box');
  return box.x;
}

/** Grabs the bar's middle (its edges resize), moves it by `deltaX` pixels and keeps the button held. */
async function startDrag(page: Page, bar: Locator, deltaX: number): Promise<void> {
  await bar.scrollIntoViewIfNeeded();
  const box = await bar.boundingBox();
  if (!box) throw new Error('task bar has no bounding box');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX / 2, y, { steps: 5 });
  await page.mouse.move(x + deltaX, y, { steps: 5 });
  // The bar eases toward the pointer and a release commits where it is, so
  // wait until it has arrived.
  let previous = Number.NaN;
  await expect.poll(async () => {
    const current = await bar.evaluate((el) => el.getBoundingClientRect().x, undefined, { timeout: 1_000 })
      .catch(() => Number.NaN);
    const settled = Math.abs(current - previous) < 0.5;
    previous = current;
    return settled;
  }, { intervals: [100] }).toBe(true);
}

test.describe('calendar move respects bed capacity (#1519)', () => {
  test.use({ hasTouch: true });

  test('valid move saves; a conflict offers the remaining area or only cancelling', async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'gantt-move-capacity', { loginAsAdmin: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    // Beds exist from today on, so the calendar knows their size only in a season that has not ended.
    const year = new Date().getFullYear();
    // The calendar opens at today: fix it so that the dragged bars are on screen.
    await page.clock.setFixedTime(new Date(year, 4, 1, 12));

    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      name: String(year), start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Standort Test' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Parzelle Test', location: location.id });
    const bed = async (name: string) => apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name, field: field.id, area_sqm: 30,
    });
    const roomyBed = await bed('Beet Rest');
    const fullBed = await bed('Beet Voll');
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Testsalat',
      growth_duration_days: 40,
      harvest_duration_days: 20,
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing'],
      distance_within_row_cm: 25,
      row_spacing_cm: 25,
    });
    const plan = async (bedId: number, plantingDate: string, area: number) => apiRequest<PlanResponse>(page, 'POST', '/planting-plans/', {
      bed: bedId,
      crop: crop.id,
      season: season.id,
      cultivation_type: 'direct_sowing',
      planting_date: plantingDate,
      area_usage_sqm: area,
    });
    const neighbour = await plan(roomyBed.id, `${year}-04-01`, 18);
    const moved = await plan(roomyBed.id, `${year}-08-01`, 20);
    const fullNeighbour = await plan(fullBed.id, `${year}-04-01`, 30);
    const fullMoved = await plan(fullBed.id, `${year}-08-01`, 10);
    const stored = (id: number) => apiRequest<PlanResponse>(page, 'GET', `/planting-plans/${id}/`);

    await page.goto('/app/gantt-chart?view=field');
    await expect(taskBar(page, moved.id)).toBeVisible({ timeout: 15_000 });
    await page.locator('h1').first().click();
    await page.keyboard.press('Alt+e');
    await expect(page.getByRole('button', { name: 'Zeitraum verschieben' })).toHaveAttribute('aria-pressed', 'true');

    // The two plans of a bed start 122 days apart, which gives the day width.
    const pxPerDay = ((await barLeft(taskBar(page, moved.id))) - (await barLeft(taskBar(page, neighbour.id)))) / 122;
    expect(pxPerDay).toBeGreaterThan(0);

    await test.step('a move into free area saves directly', async () => {
      const save = page.waitForResponse((response) => response.request().method() === 'PUT'
        && response.url().includes(`/planting-plans/${moved.id}/`));
      await startDrag(page, taskBar(page, moved.id), 10 * pxPerDay);
      await page.mouse.up();
      expect((await save).status()).toBe(200);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      const after = await stored(moved.id);
      expect(after.planting_date > `${year}-08-01`).toBeTruthy();
      expect(Number(after.area_usage_sqm)).toBe(20);
    });
    const validMove = await stored(moved.id);
    const movedBar = taskBar(page, moved.id);
    // Lands around the first days of May, while the neighbour still grows.
    const conflictDelta = -100 * pxPerDay;

    await test.step('the conflict is visible while dragging', async () => {
      await startDrag(page, movedBar, conflictDelta);
      await expect(page.locator(`[data-task-id^="plan-${moved.id}-"][data-conflict="true"]`).first()).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: '8,00 m² zu wenig verfügbar' })).toBeAttached();
    });

    await test.step('Escape in the dialog restores the previous dates', async () => {
      await page.mouse.up();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Verfügbare Restfläche: 12,00 m²');
      await expect(dialog).toContainText('Bereits belegt: 18,00 m²');
      await expect(dialog).toContainText('Angefragt: 20,00 m²');
      // Only the neighbour is named, not the moved plan.
      await expect(dialog.getByRole('listitem')).toHaveText([/^Testsalat · 1\.4\./]);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(await stored(moved.id)).toEqual(validMove);
      await expect(page.locator('[data-conflict="true"]')).toHaveCount(0);
    });

    await test.step('using the remaining area saves the dates and 12 m² together', async () => {
      await startDrag(page, taskBar(page, moved.id), conflictDelta);
      await page.mouse.up();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Übernommen wird: 12,00 m²');
      await dialog.getByRole('button', { name: 'Restfläche übernehmen' }).click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(async () => Number((await stored(moved.id)).area_usage_sqm)).toBe(12);
      const after = await stored(moved.id);
      expect(after.planting_date < `${year}-06-01`).toBeTruthy();
      // 16 plants per m² at 25 cm x 25 cm.
      expect(validMove.plants_count).toBe(320);
      expect(after.plants_count).toBe(192);
      expect(Number((await stored(neighbour.id)).area_usage_sqm)).toBe(18);
    });

    await test.step('without remaining area only cancelling is offered, also by touch', async () => {
      const before = await stored(fullMoved.id);
      await startDrag(page, taskBar(page, fullMoved.id), -100 * pxPerDay);
      await page.mouse.up();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.');
      await expect(dialog.getByRole('button', { name: /übernehmen$/ })).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Abbrechen' }).tap();
      await expect(dialog).toHaveCount(0);
      expect(await stored(fullMoved.id)).toEqual(before);
      expect(Number((await stored(fullNeighbour.id)).area_usage_sqm)).toBe(30);
    });
  });
});

// The default view, with a season that neither starts nor ends on a month boundary.
test('a drop stores the date under which the bar is dropped, and a click stores nothing (#3349)', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'gantt-move-dates', { loginAsAdmin: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  const create = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
  const season = await create('/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const location = await create('/locations/', { name: 'Hof' });
  const field = await create('/fields/', { name: 'Feld', location: location.id });
  const bed = await create('/beds/', { name: 'Beet', field: field.id, area_sqm: 30 });
  const crop = await create('/crops/', {
    name: 'Testsalat', growth_duration_days: 40, harvest_duration_days: 20,
    cultivation_type: 'direct_sowing', cultivation_types: ['direct_sowing'],
  });
  const plan = await create('/planting-plans/', {
    bed: bed.id, crop: crop.id, season: season.id, cultivation_type: 'direct_sowing',
    planting_date: '2026-04-15', area_usage_sqm: 5,
  });
  const storedStart = async () => (await apiRequest<PlanResponse>(page, 'GET', `/planting-plans/${plan.id}/`)).planting_date;
  let writes = 0;
  page.on('request', (sent) => {
    if (sent.method() === 'PUT' && sent.url().includes(`/planting-plans/${plan.id}/`)) writes += 1;
  });

  await page.goto('/app/gantt-chart?view=field');
  const bar = taskBar(page, plan.id);
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await page.locator('h1').first().click();
  await page.keyboard.press('Alt+e');
  await expect(page.getByRole('button', { name: 'Zeitraum verschieben' })).toHaveAttribute('aria-pressed', 'true');

  await bar.click();
  /** Drags the bar's left edge to the day `day` of the month column named `month`. */
  const dropUnder = async (month: string, day: number, daysInMonth: number) => {
    const column = await page.locator('[data-rmg-component="timeline-unit"]').filter({ hasText: month }).boundingBox();
    if (!column) throw new Error(`no column for ${month}`);
    const target = column.x + ((day - 1) / daysInMonth) * column.width;
    await startDrag(page, bar, target - await barLeft(bar));
    await page.mouse.up();
  };

  await dropUnder('Mai', 6, 31);
  await expect.poll(storedStart).toBe('2026-05-06');
  // Before the first date of the calendar's range, inside its first column.
  await expect(bar).toBeVisible();
  await dropUnder('Mai', 2, 31);
  await expect.poll(storedStart).toBe('2026-05-02');
  expect(writes).toBe(2);
});
