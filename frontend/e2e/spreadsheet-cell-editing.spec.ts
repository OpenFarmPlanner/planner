import { expect, test, type Locator, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, selectProjectUnits, startNewFieldFromLocationRow } from './utils';

// The desktop spreadsheet edit model shared by the Anbauflächen and
// Anbaupläne tables (docs/datagrid-architecture.md, "Spreadsheet edit model").
// Unit tests cover the branches with mocked grids; this spec pins what only
// a real browser shows: native focus moves on a mouse press, so the
// post-save focus restore of the hierarchy could pull it back.

const EDIT_HINT = 'Doppelklick, Enter oder einfach lostippen zum Bearbeiten';
// The hint waits out the double-click interval before it shows.
const HINT_DELAY_MS = 700;

const editingRows = (page: Page): Locator => page.locator('.MuiDataGrid-row--editing');
const nameCell = (page: Page, rowName: string): Locator =>
  page.locator('[role="row"][data-id]').filter({ hasText: rowName }).locator('[role="gridcell"][data-field="name"]');

const focusedRowText = (page: Page): Promise<string> =>
  page.evaluate(() => document.activeElement?.closest('[role="row"]')?.textContent ?? '');

async function seedBeds(page: Page): Promise<void> {
  const locations = await apiRequest<{ results: Array<{ id: number }> }>(page, 'GET', '/locations/');
  const locationId = locations.results[0]?.id
    ?? (await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Hof' })).id;
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Tabellenparzelle',
    location: locationId,
  });
  for (const name of ['Tabellenbeet Eins', 'Tabellenbeet Zwei']) {
    await apiRequest(page, 'POST', '/beds/', { name, field: field.id, length_m: 10, width_m: 1.2 });
  }
}

test.describe('spreadsheet edit model in the Anbauflächen table', () => {
  test.beforeEach(async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'spreadsheet-cell-editing-0', { loginAsAdmin: true });
    await page.goto('/app/fields-beds');
    await page.waitForLoadState('networkidle');
    await seedBeds(page);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(nameCell(page, 'Tabellenbeet Zwei')).toBeVisible();
  });

  test('a single click selects, a double click edits', async ({ page }) => {
    await nameCell(page, 'Tabellenbeet Eins').click();
    await expect(editingRows(page)).toHaveCount(0);
    expect(await focusedRowText(page)).toContain('Tabellenbeet Eins');

    await nameCell(page, 'Tabellenbeet Eins').dblclick();
    await expect(editingRows(page)).toHaveCount(1);
    await expect(editingRows(page).locator('[data-field="name"] input')).toBeFocused();
  });

  test('a click into another row saves without pulling focus back', async ({ page }) => {
    await nameCell(page, 'Tabellenbeet Eins').dblclick();
    const input = editingRows(page).locator('[data-field="name"] input');
    await expect(input).toBeFocused();
    await input.fill('Tabellenbeet Eins neu');
    // MUI's edit cell commits keystrokes after a short debounce.
    await page.waitForTimeout(300);

    await nameCell(page, 'Tabellenbeet Zwei').click();

    await expect(editingRows(page)).toHaveCount(0);
    await expect(nameCell(page, 'Tabellenbeet Eins neu')).toBeVisible();
    // The save resolves asynchronously; the focus must still be where the user clicked afterwards.
    await page.waitForTimeout(800);
    expect(await focusedRowText(page)).toContain('Tabellenbeet Zwei');
  });

  test('Enter edits, and Enter again closes an unchanged editor without writing', async ({ page }) => {
    const writes: string[] = [];
    page.on('request', request => {
      if (request.method() === 'PUT' && new URL(request.url()).pathname.startsWith('/api/beds/')) {
        writes.push(request.url());
      }
    });
    await nameCell(page, 'Tabellenbeet Zwei').click();
    await page.keyboard.press('Enter');
    await expect(editingRows(page)).toHaveCount(1);

    await page.keyboard.press('Enter');
    await expect(editingRows(page)).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('acknowledges a bed save while the write is pending and shows the confirmed row', async ({ page }) => {
    const cell = nameCell(page, 'Tabellenbeet Zwei');
    const id = await cell.locator('..').getAttribute('data-id');
    const row = page.locator(`[role="row"][data-id="${id}"]`);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(/\/api\/beds\/\d+\/$/, async route => {
      await gate;
      await route.continue();
    }, { times: 1 });
    await cell.dblclick();
    const input = editingRows(page).locator('[data-field="name"] input');
    await expect(input).toBeFocused();
    await input.fill('Tabellenbeet Zwei gespeichert');
    const requested = page.waitForRequest(request =>
      request.method() === 'PUT' && new URL(request.url()).pathname === `/api/beds/${id}/`,
    );
    try {
      await input.press('Enter');
      await requested;
      await expect(row).toHaveAttribute('aria-busy', 'true');
    } finally {
      release();
    }
    await expect(row).not.toHaveAttribute('aria-busy', 'true');
    await expect(nameCell(page, 'Tabellenbeet Zwei gespeichert')).toBeVisible();
    expect(await apiRequest<{ name: string }>(page, 'GET', `/beds/${id}/`))
      .toMatchObject({ name: 'Tabellenbeet Zwei gespeichert' });
  });

  test('shows a newly saved parcel from the write response without reloading the hierarchy', async ({ page }) => {
    const calls: string[] = [];
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (/^\/api\/(locations|fields|beds)\//.test(pathname)) {
        calls.push(`${request.method()} ${pathname}`);
      }
    });
    await startNewFieldFromLocationRow(page);
    const input = editingRows(page).locator('[data-field="name"] input');
    await expect(input).toBeFocused();
    await input.fill('Neue Tabellenparzelle');
    await input.press('Enter');
    await expect(input).toHaveCount(0);
    await expect(nameCell(page, 'Neue Tabellenparzelle')).toBeVisible();
    expect(calls).toEqual(['POST /api/fields/']);
    await expect(nameCell(page, 'Tabellenbeet Eins')).toBeVisible();
  });

  test('typing replaces the value', async ({ page }) => {
    await nameCell(page, 'Tabellenbeet Zwei').click();
    await page.keyboard.type('Hochbeet');
    await expect(editingRows(page).locator('[data-field="name"] input')).toHaveValue('Hochbeet');
  });

  test('a single click on a bed cell shows the edit hint until it is dismissed', async ({ page }) => {
    const cell = nameCell(page, 'Tabellenbeet Eins');
    await cell.click();

    const hint = page.getByRole('status').filter({ hasText: EDIT_HINT });
    await expect(hint).toBeVisible();
    await expect(editingRows(page)).toHaveCount(0);
    // The hint points at the clicked cell instead of sitting at the page bottom.
    const cellBox = await cell.boundingBox();
    const hintBox = await hint.boundingBox();
    expect(cellBox && hintBox).toBeTruthy();
    expect(Math.abs(hintBox!.x - cellBox!.x)).toBeLessThan(40);
    expect(hintBox!.y - (cellBox!.y + cellBox!.height)).toBeGreaterThanOrEqual(0);
    expect(hintBox!.y - (cellBox!.y + cellBox!.height)).toBeLessThan(24);

    await page.getByRole('button', { name: 'Hinweis schließen' }).click();
    await expect(hint).toHaveCount(0);

    await page.reload();
    await page.waitForLoadState('networkidle');
    await nameCell(page, 'Tabellenbeet Zwei').click();
    await page.waitForTimeout(HINT_DELAY_MS);
    await expect(page.getByText(EDIT_HINT)).toHaveCount(0);
  });

  test('a double click edits without flashing the edit hint', async ({ page }) => {
    await nameCell(page, 'Tabellenbeet Eins').dblclick();
    await expect(editingRows(page)).toHaveCount(1);
    await page.waitForTimeout(HINT_DELAY_MS);
    await expect(page.getByText(EDIT_HINT)).toHaveCount(0);
  });
});

// The other editable table: its typed cells are numbers with editors of their own (#3504).
test.describe('spreadsheet edit model in the Anbaupläne table', () => {
  const cell = (page: Page, planId: number, field: string): Locator =>
    page.locator(`[role="row"][data-id="${planId}"] [data-field="${field}"]`);

  async function seedPlan(page: Page, { withBed = true } = {}): Promise<number> {
    const year = new Date().getFullYear();
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: `${year}-01-01`, end_date: `${year}-12-31`,
    });
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Tipphof' });
    const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', { name: 'Tippfeld', location: location.id });
    const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
      name: 'Tippbeet', field: field.id, area_sqm: 40,
    });
    // 25 cm × 20 cm: 20 plants per m².
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Tippsalat', cultivation_type: 'direct_sowing', growth_duration_days: 60,
      row_spacing_m: 0.25, distance_within_row_m: 0.2,
    });
    const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      season: season.id, bed: withBed ? bed.id : null, crop: crop.id, planting_date: `${year}-05-01`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 2,
    });
    return plan.id;
  }

  async function typeOverCell(
    page: Page, planId: number, field: string, text: string, delay: number,
  ): Promise<{ area_usage_sqm: string | number; plants_count: number }> {
    const saved = page.waitForResponse(response => (
      new URL(response.url()).pathname === `/api/planting-plans/${planId}/`
      && ['PATCH', 'PUT'].includes(response.request().method())
    ));
    await cell(page, planId, field).click();
    await expect(editingRows(page)).toHaveCount(0);
    await page.keyboard.type(text, { delay });
    await page.keyboard.press('Enter');
    expect((await saved).status()).toBe(200);
    await expect(editingRows(page)).toHaveCount(0);
    await page.reload();
    await expect(cell(page, planId, field)).toBeVisible();
    return apiRequest(page, 'GET', `/planting-plans/${planId}/`);
  }

  test.beforeEach(async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'spreadsheet-cell-editing-plans', { loginAsAdmin: true });
  });

  for (const delay of [0, 80]) {
    test(`keeps numbers typed with ${delay} ms per key over selected cells (#3504)`, async ({ page }) => {
      const planId = await seedPlan(page);
      await page.goto('/app/planting-plans');
      await expect(cell(page, planId, 'plants_count')).toBeVisible();

      const byPlants = await typeOverCell(page, planId, 'plants_count', '125', delay);
      expect([byPlants.plants_count, Number(byPlants.area_usage_sqm)]).toEqual([125, 6.25]);

      const byArea = await typeOverCell(page, planId, 'area_m2', '12,5', delay);
      expect([byArea.plants_count, Number(byArea.area_usage_sqm)]).toEqual([250, 12.5]);
    });
  }

  // Bed metres are not stored: only the editor's own change handling turns them into an area.
  test('turns typed bed metres into the area (#3504)', async ({ page }) => {
    const projectId = Number(await page.evaluate(() => localStorage.getItem('activeProjectId')));
    await apiRequest(page, 'PATCH', `/projects/${projectId}/`, { default_bed_width_m: 1.2 });
    const planId = await seedPlan(page, { withBed: false });
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: 'Spalten', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Beetmeter', exact: true }).check();
    await page.keyboard.press('Escape');

    const stored = await typeOverCell(page, planId, 'bed_metres', '12,5', 0);
    expect([stored.plants_count, Number(stored.area_usage_sqm)]).toEqual([300, 15]);
  });

  test('reads an area typed over a selected cell in the units of the project (#3504)', async ({ page }) => {
    const planId = await seedPlan(page);
    await selectProjectUnits(page, 'us_customary');
    await page.goto('/app/planting-plans');
    await expect(cell(page, planId, 'area_m2')).toBeVisible();

    const stored = await typeOverCell(page, planId, 'area_m2', '20', 0);
    expect(Number(stored.area_usage_sqm)).toBeCloseTo(1.86, 1);
  });

  test('keeps a Backspace correction in a number cell (#3504)', async ({ page }) => {
    const planId = await seedPlan(page);
    await page.goto('/app/planting-plans');
    await cell(page, planId, 'plants_count').click();
    await page.keyboard.type('129', { delay: 80 });
    await page.keyboard.press('Backspace', { delay: 80 });
    await page.keyboard.type('5', { delay: 80 });
    await expect(editingRows(page).locator('[data-field="plants_count"] input')).toHaveValue('125');
  });
});
