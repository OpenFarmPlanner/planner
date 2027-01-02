import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

const cell = (page: Page, field: string) => page.locator(`[role="gridcell"][data-field="${field}"]`).first();
const picker = (page: Page) => page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' });
const beds = (page: Page) => page.getByRole('listbox', { name: 'Anbauflächen' });
const activeResult = (page: Page) => beds(page).locator('[data-highlighted="true"]');
const searchField = (page: Page) => page.getByTestId('inline-bed-picker');
const removeScope = (page: Page, name: string) => searchField(page).getByRole('button', { name: `Filter „${name}“ entfernen` });

async function seedBeds(
  page: Page, request: APIRequestContext, scenario: string, longPath = false, originalArea = 18.8,
) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const { id: season } = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const location = longPath
    ? 'Sonnenacker mit sehr langer Standortbezeichnung am Nordhang und schmalem Zugang'
    : 'Hofgarten';
  const field = longPath
    ? 'Folientunnel Süd mit langer Parzellenbezeichnung und mehreren getrennten Abschnitten'
    : 'Frühbeete Nord';
  const name = longPath ? 'Tomatenreihe West 2026' : 'Salat 1';
  const createBed = async (bedName: string, fieldId: number, area = 18.8) => (await apiRequest<{ id: number }>(
    page, 'POST', '/beds/', { name: bedName, field: fieldId, area_sqm: area },
  )).id;
  const createLocation = async (locationName: string) => (await apiRequest<{ id: number }>(
    page, 'POST', '/locations/', { name: locationName },
  )).id;
  const createField = async (fieldName: string, locationId: number) => (await apiRequest<{ id: number }>(
    page, 'POST', '/fields/', { name: fieldName, location: locationId },
  )).id;
  const home = await createLocation(location);
  const north = await createField(field, home);
  const south = await createField('Sommerbeete', home);
  const remote = await createLocation('Wiesenacker');
  const west = await createField('Westparzelle', remote);
  if (longPath) {
    const duplicate = await createField(field, remote);
    await createBed(name, duplicate);
  }
  const original = await createBed(name, north, originalArea);
  const nearby = await createBed('Salat 2', north);
  await createBed('Kohl 1', south);
  const alternative = await createBed('Salat 3', west);

  const { id: crop } = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Salat', propagation_duration_days: 21,
    cultivation_type: 'pre_cultivation', cultivation_types: ['pre_cultivation'],
    row_spacing_m: 0.5, distance_within_row_m: 0.5, growth_duration_days: 60, harvest_duration_days: 14,
    crop_family: 'Asteraceae', rotation_break_years: 3,
  });
  const { id: plan } = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    bed: original, crop, season, cultivation_type: 'pre_cultivation',
    planting_date: '2026-04-10', area_input_value: 2, area_input_unit: 'M2',
  });
  await page.goto('/app/planting-plans');
  await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();
  return { location, field, name, original, nearby, alternative, plan, crop };
}

test.describe('inline bed picker', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  /** A new table row with the crop chosen first, as from left to right. */
  async function addRow(page: Page) {
    await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
    const row = page.locator('.MuiDataGrid-row--editing');
    await row.locator('[data-field="crop"] input').fill('Salat');
    await page.getByRole('option', { name: /Salat/ }).click();
    return {
      row,
      input: (field: string) => row.locator(`[data-field="${field}"] input[type="text"]`),
      async chooseBed(name: string) {
        await row.locator('[data-field="bed"]').dblclick();
        await picker(page).fill(name);
        await beds(page).getByRole('option', { name: new RegExp(name) }).first().click();
        await expect(picker(page)).toHaveCount(0);
      },
    };
  }

  test('a new row suggests area and plants for its bed and date (#3348, #3353)', async ({ page, request }, testInfo) => {
    const { original } = await seedBeds(page, request, 'bed-picker-suggestion');
    const { row, input, chooseBed } = await addRow(page);
    const area = input('area_m2');
    const plants = input('plants_count');

    // 4 plants per m² on the whole bed, while no date says what is free.
    await chooseBed('Salat 1');
    await expect(area).toHaveValue('18,8');
    await expect(plants).toHaveValue('75');

    // The other plan takes 2 m² from 10 April on.
    await input('planting_date').fill('20.04.2026');
    await expect(area).toHaveValue('16,8');
    await expect(plants).toHaveValue('67');
    await page.screenshot({ path: testInfo.outputPath('suggested-area-1440.png'), animations: 'disabled' });

    await chooseBed('Salat 2');
    await expect(area).toHaveValue('18,8');
    await expect(plants).toHaveValue('75');
    await chooseBed('Salat 1');
    await expect(area).toHaveValue('16,8');

    const created = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/planting-plans/');
    await input('planting_date').press('Enter');
    const saved = await (await created).json();
    expect([saved.bed, Number(saved.area_usage_sqm), saved.plants_count]).toEqual([original, 16.8, 67]);
    await expect(row).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  for (const late of ['recalculation', 'save'] as const) {
    test(`Enter right after the date saves the suggested area when the ${late} answer is late (#3598)`, async ({ page, request }) => {
      await seedBeds(page, request, `bed-picker-fast-enter-${late}`);
      const { row, input, chooseBed } = await addRow(page);
      await chooseBed('Salat 1');
      await expect(input('area_m2')).toHaveValue('18,8');

      // The date asks the bed once for the suggestion, then saving asks it again.
      let asked = 0;
      await page.route('**/planting-plans/remaining-area/**', async route => {
        asked += 1;
        if (asked === (late === 'recalculation' ? 1 : 2)) await new Promise(resolve => setTimeout(resolve, 1000));
        await route.continue();
      });
      const created = page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === '/api/planting-plans/');
      await input('planting_date').fill('20.04.2026');
      await input('planting_date').press('Enter');

      const saved = await (await created).json();
      expect([Number(saved.area_usage_sqm), saved.plants_count]).toEqual([16.8, 67]);
      await expect(row).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  }

  test('saving a new row on a full bed explains it and returns to the area (#3457)', async ({ page, request }, testInfo) => {
    await seedBeds(page, request, 'bed-picker-full', false, 2);
    const { row, input, chooseBed } = await addRow(page);
    await chooseBed('Salat 1');
    await input('planting_date').fill('20.04.2026');
    await expect(input('area_m2')).toHaveValue('');

    for (const area of ['', 'max']) {
      await input('area_m2').fill(area);
      const dialog = page.getByRole('dialog');
      // Right after a dialog closed, a save is held back for a moment.
      await expect(async () => {
        await input('area_m2').press('Enter');
        await expect(dialog).toBeVisible({ timeout: 1000 });
      }).toPass();
      await expect(dialog).toContainText('Für dieses Beet ist im gewählten Zeitraum keine freie Fläche verfügbar.');
      await expect(dialog).toContainText(/Bereits belegt:\s*2,00\s*m²/);
      if (!area) await page.screenshot({ path: testInfo.outputPath('full-bed-1440.png'), animations: 'disabled' });
      await dialog.getByRole('button', { name: 'Abbrechen' }).click();
      await expect(input('area_m2')).toBeFocused();
      await expect(input('area_m2')).toHaveValue(area);
      await expect(input('planting_date')).toHaveValue('20.04.2026');
      await expect(row).toHaveCount(1);
    }
  });

  test('opens by double click, Enter, F2 and typing, with focus returned on cancel', async ({ page, request }) => {
    await seedBeds(page, request, 'bed-picker-entry');
    const bedCell = cell(page, 'bed');
    await bedCell.click();
    await expect(picker(page)).toHaveCount(0);
    await expect(page.locator('.MuiDataGrid-row.ofp-row-editing')).toHaveCount(0);

    await bedCell.dblclick();
    await expect(picker(page)).toBeFocused();
    await expect(beds(page).getByRole('option', { selected: true })).toContainText('Salat 1');
    await expect(beds(page).getByRole('option', { name: /Salat 2/ })).toContainText(/18,80\s*m²/);
    await page.keyboard.press('Escape');
    await expect(bedCell.locator('span[tabindex]')).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(cell(page, 'sowing_date')).toHaveAttribute('tabindex', '0');
    await page.keyboard.press('Shift+Tab');
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');

    await page.keyboard.press('F2');
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await page.keyboard.press('s');
    await expect(picker(page)).toHaveValue('s');
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
  });

  test('moves between location, plot and bed results and only assigns beds', async ({ page, request }, testInfo) => {
    const { plan, original, nearby, alternative } = await seedBeds(page, request, 'bed-picker-scope');
    const bedCell = cell(page, 'bed');
    const search = picker(page);
    const results = beds(page).getByRole('option');
    await bedCell.dblclick();
    const plotBadge = removeScope(page, 'Frühbeete Nord');
    await expect(plotBadge).toBeVisible();
    expect(await plotBadge.locator('span').first().evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true);
    await expect(beds(page).getByRole('option')).toHaveCount(2);
    await search.press('Backspace');
    await expect(results).toHaveCount(5);
    await expect(removeScope(page, 'Hofgarten')).toBeVisible();
    await search.press('Backspace');
    await expect(results).toHaveCount(10);
    await expect(search).toHaveAttribute('placeholder', 'Standort, Parzelle, Beet suchen');
    await search.fill('Hofg');
    await expect(results.first()).toHaveAccessibleName('Hofgarten Standort');
    await expect(results.nth(1)).toHaveAccessibleName('Frühbeete Nord Hofgarten Parzelle');
    await expect(activeResult(page)).toHaveCount(1);
    await expect(search).toHaveAttribute('aria-activedescendant', (await results.first().getAttribute('id'))!);
    await search.press('ArrowLeft');
    expect(await search.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(3);
    await search.press('ArrowRight');
    expect(await search.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(4);
    await expect(activeResult(page)).toHaveAccessibleName('Hofgarten Standort');
    await expect(page.getByText(/Enter Bereich eingrenzen/)).toBeVisible();
    await expect(beds(page)).toHaveAttribute('aria-busy', 'false');
    await page.screenshot({ path: testInfo.outputPath('locale-de-bed-picker-1440-unscoped.png'), animations: 'disabled' });
    await search.press('ArrowDown');
    await expect(activeResult(page)).toHaveAccessibleName('Frühbeete Nord Hofgarten Parzelle');
    await search.press('ArrowUp');
    await expect(activeResult(page)).toHaveAccessibleName('Hofgarten Standort');
    await search.press('Enter');
    await expect(removeScope(page, 'Hofgarten')).toBeVisible();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await expect(results).toHaveCount(5);
    await search.fill('früh');
    await expect(results.first()).toHaveAccessibleName('Frühbeete Nord Parzelle');
    await search.press('Enter');
    await expect(removeScope(page, 'Frühbeete Nord')).toBeVisible();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('');
    await expect(page.getByText(/Enter Aktuelles Beet behalten/)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('locale-de-bed-picker-1440-scoped.png'), animations: 'disabled' });

    await search.fill('wiesen sal');
    await expect(results).toHaveCount(0);
    await expect(page.getByText('Keine Treffer in Frühbeete Nord', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '1 Treffer außerhalb anzeigen' }).click();
    await expect(results).toHaveCount(1);
    await search.fill('hof fruh sal');
    await expect(results).toHaveCount(2);
    await expect(beds(page).locator('mark')).toHaveCount(6);
    expect(await beds(page).locator('mark').allTextContents()).toEqual(expect.arrayContaining(['Hof', 'Früh', 'Sal']));
    await search.press('Escape');
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: original });

    await bedCell.dblclick();
    await expect(beds(page).getByRole('option', { name: /Salat 2/ })).toBeEnabled();
    await search.press('ArrowDown');
    await expect(activeResult(page)).toContainText('Salat 2');
    await expect(page.getByText(/Enter Beet zuweisen/)).toBeVisible();
    await search.press('Enter');
    await expect(bedCell).toContainText('Salat 2');
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: nearby });

    await bedCell.dblclick();
    await page.getByRole('button', { name: 'An allen Standorten suchen' }).click();
    await search.fill('wiesen');
    await beds(page).getByRole('option', { name: 'Wiesenacker Standort' }).click();
    await expect(removeScope(page, 'Wiesenacker')).toBeVisible();
    await expect(search).toBeFocused();
    await beds(page).getByRole('option', { name: 'Westparzelle Parzelle', exact: true }).click();
    await expect(removeScope(page, 'Westparzelle')).toBeVisible();
    await expect(search).toBeFocused();
    await search.fill('sal');
    await beds(page).getByRole('option', { name: /Salat 3/ }).click();
    await expect(bedCell).toContainText('Salat 3');
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: alternative });
  });

  test('truncates the ancestors and exposes the full path on focus and hover', async ({ page, request }) => {
    const { location, field, name } = await seedBeds(page, request, 'bed-picker-path', true);
    const bedCell = cell(page, 'bed');
    const prefix = bedCell.getByText(`${location} › ${field}`, { exact: true });
    await expect(prefix).toBeVisible();
    // The text has its own inline span; the box around it is what truncates.
    expect(await prefix.evaluate((element) => element.parentElement!.scrollWidth > element.parentElement!.clientWidth)).toBe(true);
    expect(await bedCell.getByText(name, { exact: true }).evaluate((element) => {
      const cellBox = element.closest('[role="gridcell"]')!.getBoundingClientRect();
      return element.getBoundingClientRect().right <= cellBox.right;
    })).toBe(true);
    const path = `${location} › ${field} › ${name}`;
    await prefix.hover();
    await expect(page.getByRole('tooltip')).toHaveText(path);
    await page.mouse.move(2, 2);
    await expect(page.getByRole('tooltip')).toBeHidden();
    await cell(page, 'cultivation_type').focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('tooltip')).toHaveText(path);
  });

  test('shows no path tooltip while the whole path fits (#2373)', async ({ page, request }) => {
    const { location, field, name } = await seedBeds(page, request, 'bed-picker-path-fits');
    const bedCell = cell(page, 'bed');
    const prefix = bedCell.getByText(`${location} › ${field}`, { exact: true });
    await expect(prefix).toBeVisible();
    expect(await prefix.evaluate((element) => element.parentElement!.scrollWidth > element.parentElement!.clientWidth)).toBe(false);
    await prefix.hover();
    await page.waitForTimeout(800);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await cell(page, 'cultivation_type').focus();
    await page.keyboard.press('Tab');
    await expect.poll(() => bedCell.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.waitForTimeout(800);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expect(bedCell).toContainText(name);
  });

  test('keeps the saved bed and allows retry after a failed change', async ({ page, request }) => {
    const { plan, original, nearby } = await seedBeds(page, request, 'bed-picker-retry');
    const path = `/planting-plans/${plan}/`;
    let saveAttempts = 0;
    await page.route(`**/api${path}`, (route) => {
      if (route.request().method() === 'PUT' && ++saveAttempts === 1) {
        return route.fulfill({ status: 500, json: { detail: 'Simulated save error' } });
      }
      return route.continue();
    });
    await cell(page, 'bed').dblclick();
    const option = beds(page).getByRole('option', { name: /Salat 2/ });
    await option.click();
    await expect.poll(() => saveAttempts).toBe(1);
    await expect(picker(page)).toBeEditable();
    await expect(beds(page).getByRole('option', { selected: true })).toContainText('Salat 1');
    expect(await apiRequest(page, 'GET', path)).toMatchObject({ bed: original });

    await option.click();
    await expect(cell(page, 'bed')).toContainText('Salat 2');
    expect(await apiRequest(page, 'GET', path)).toMatchObject({ bed: nearby });
  });

  test('waits for capacity before allowing a different bed to be chosen', async ({ page, request }, testInfo) => {
    const { plan, original, nearby, crop } = await seedBeds(page, request, 'bed-picker-capacity');
    await apiRequest(page, 'PATCH', `/beds/${nearby}/`, { area_sqm: 0.5 });
    const { id: priorSeason } = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: '2025-01-01', end_date: '2025-12-31',
    });
    await apiRequest(page, 'POST', '/planting-plans/', {
      bed: nearby, crop, season: priorSeason, cultivation_type: 'pre_cultivation', planting_date: '2025-04-10',
      area_input_value: 0.5, area_input_unit: 'M2',
    });
    let releaseCheck = () => {};
    const capacityPending = new Promise<void>((resolve) => { releaseCheck = resolve; });
    let capacityRequested = false;
    await page.route(/\/planting-plans\/bed-suggestions\//, async (route) => {
      capacityRequested = true;
      await capacityPending;
      await route.continue();
    });
    await cell(page, 'bed').dblclick();
    const fullBed = beds(page).getByRole('option', { name: /Salat 2/ });
    try {
      await expect.poll(() => capacityRequested).toBe(true);
      await expect(beds(page)).toHaveAttribute('aria-busy', 'true');
      await expect(fullBed).toBeDisabled();
      await picker(page).fill('Salat 2');
      await picker(page).press('Enter');
      await expect(picker(page)).toBeVisible();
    } finally {
      releaseCheck();
    }
    await expect(beds(page)).toHaveAttribute('aria-busy', 'false');
    await expect(fullBed).toBeDisabled();
    await expect(fullBed).toContainText('0,5 m² frei · 2 m² benötigt');
    await expect(fullBed).toContainText('Korbblütler, frühestens 2029');
    await expect(activeResult(page)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('locale-de-bed-picker-capacity.png'), animations: 'disabled' });
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: original });
  });

  test('prevents a second selection during a save and preserves focus if the user moves on', async ({ page, request }) => {
    const { plan, nearby } = await seedBeds(page, request, 'bed-picker-save-in-flight');
    let releaseSave = () => {};
    const savePending = new Promise<void>((resolve) => { releaseSave = resolve; });
    let saveAttempts = 0;
    await page.route(`**/api/planting-plans/${plan}/`, async (route) => {
      if (route.request().method() === 'PUT') {
        saveAttempts += 1;
        await savePending;
      }
      await route.continue();
    });
    try {
      await cell(page, 'bed').dblclick();
      await beds(page).getByRole('option', { name: /Salat 2/ }).click();
      await expect.poll(() => saveAttempts).toBe(1);
      await expect(picker(page)).toHaveAttribute('readonly', '');
      await page.getByRole('heading', { name: 'Anbaupläne' }).click();
      await expect(picker(page)).toHaveCount(0);
      await cell(page, 'bed').dblclick();
      await expect(picker(page)).toHaveCount(0);
      await cell(page, 'sowing_date').click();
    } finally {
      releaseSave();
    }
    await expect(cell(page, 'bed')).toContainText('Salat 2');
    await expect(cell(page, 'sowing_date')).toHaveAttribute('tabindex', '0');
    expect(saveAttempts).toBe(1);
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: nearby });
  });

  test('can keep the current bed when it no longer has enough area', async ({ page, request }) => {
    // A used bed can no longer be shrunk with a plain PATCH (#1634), so it starts too small.
    const { plan, original } = await seedBeds(page, request, 'bed-picker-current-capacity', false, 0.5);
    const bedCell = cell(page, 'bed');
    await bedCell.dblclick();
    await expect(beds(page)).toHaveAttribute('aria-busy', 'false');
    await expect(activeResult(page)).toContainText('0,5 m² frei · 2 m² benötigt');
    await expect(activeResult(page)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(/Enter Aktuelles Beet behalten/)).toBeVisible();
    await picker(page).press('Enter');
    await expect(picker(page)).toHaveCount(0);
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: original });
  });

  test('opens on single click while editing a new or saved row, tolerates double click, and keeps the bed name uncut (#3320)', async ({ page, request }) => {
    const { plan, original, name } = await seedBeds(page, request, 'bed-picker-edited-click', true);
    const savedRow = page.locator(`[role="row"][data-id="${plan}"]`);
    const savedBedCell = savedRow.locator('[role="gridcell"][data-field="bed"]');

    // Non-edited row: unchanged look (no dropdown arrow) and single click only selects.
    await expect(savedBedCell.getByTestId('bed-cell-dropdown-arrow')).toHaveCount(0);
    await expect(savedBedCell).not.toHaveClass(/ofp-cell-dialog-editing/);
    await savedBedCell.click();
    await expect(picker(page)).toHaveCount(0);

    // New row: shows frame and dropdown arrow; one click opens the picker with focus in search.
    await page.getByRole('button', { name: 'Anbauplan hinzufügen', exact: true }).click();
    const editingRow = page.locator('.MuiDataGrid-row--editing');
    const newBedCell = editingRow.locator('[role="gridcell"][data-field="bed"]');
    await expect(newBedCell).toContainText('Anbaufläche wählen');
    await expect(newBedCell).toHaveClass(/ofp-cell-dialog-editing/);
    await expect(newBedCell.getByTestId('bed-cell-dropdown-arrow')).toBeVisible();

    await newBedCell.click();
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await expect(editingRow).toHaveCount(1);

    // Tab, Shift+Tab, Enter and Escape keep working in the new row.
    await page.keyboard.press('Tab');
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(editingRow).toHaveCount(0);

    // Saved row being edited: shows frame and dropdown arrow, bed name stays uncut, single click opens.
    await savedRow.locator('[role="gridcell"][data-field="area_m2"]').dblclick();
    await expect(savedRow).toHaveClass(/ofp-row-editing/);
    await expect(savedBedCell).toHaveClass(/ofp-cell-dialog-editing/);
    await expect(savedBedCell.getByTestId('bed-cell-dropdown-arrow')).toBeVisible();

    // Verify the bed name is not clipped inside the framed cell with its dropdown arrow.
    const bedNameFits = await savedBedCell.getByText(name, { exact: true }).evaluate((element) => {
      const cellEl = element.closest('[role="gridcell"]')!;
      const arrow = cellEl.querySelector('[data-testid="bed-cell-dropdown-arrow"]')!;
      const nameBox = element.getBoundingClientRect();
      const arrowBox = arrow.getBoundingClientRect();
      return element.scrollWidth <= element.clientWidth + 1 && nameBox.right <= arrowBox.left + 1;
    });
    expect(bedNameFits).toBe(true);

    await savedBedCell.click();
    await expect(picker(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);

    // Double-clicking the edited row's growing area out of habit opens the picker,
    // keeps it open with its scope intact, and selects no bed.
    await savedBedCell.dblclick();
    await expect(picker(page)).toBeFocused();
    await expect(beds(page)).toBeVisible();
    await expect(beds(page).getByRole('option', { selected: true })).toContainText(name);
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(savedRow).not.toHaveClass(/ofp-row-editing/);
    await expect(savedBedCell.getByTestId('bed-cell-dropdown-arrow')).toHaveCount(0);

    // Re-entering edit mode on the same row must immediately show the frame and dropdown arrow again.
    await savedRow.locator('[role="gridcell"][data-field="area_m2"]').dblclick();
    await expect(savedRow).toHaveClass(/ofp-row-editing/);
    await expect(savedBedCell).toHaveClass(/ofp-cell-dialog-editing/);
    await expect(savedBedCell.getByTestId('bed-cell-dropdown-arrow')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(savedRow).not.toHaveClass(/ofp-row-editing/);
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: original });
  });

  test('opens only rotation details when clicking the rotation icon in an edited row, and keeps locked cells without edit chrome (#3320)', async ({ page, request }) => {
    const { plan, original, crop } = await seedBeds(page, request, 'bed-picker-edited-rotation');
    // Create a prior-season plan on the same bed to trigger a crop rotation conflict,
    // and a carried-over plan whose growing area is locked in the active season.
    const { id: priorSeason } = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
      start_date: '2025-01-01', end_date: '2025-12-31',
    });
    await apiRequest(page, 'POST', '/planting-plans/', {
      bed: original, crop, season: priorSeason, cultivation_type: 'pre_cultivation',
      planting_date: '2025-04-10', area_input_value: 2, area_input_unit: 'M2',
    });
    const { id: individualPlan } = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
      bed: original, crop, season: (await apiRequest<{ results: Array<{ id: number; start_date: string }> }>(page, 'GET', '/seasons/')).results.find(s => s.start_date === '2026-01-01')!.id,
      placement_mode: 'individual_bed', cultivation_type: 'pre_cultivation',
      planting_date: '2026-05-01', individual_count: 5,
    });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();

    const conflictRow = page.locator(`[role="row"][data-id="${plan}"]`);
    const conflictBedCell = conflictRow.locator('[role="gridcell"][data-field="bed"]');
    await conflictRow.locator('[role="gridcell"][data-field="area_m2"]').dblclick();
    await expect(conflictRow).toHaveClass(/ofp-row-editing/);
    await expect(conflictBedCell.getByTestId('bed-cell-dropdown-arrow')).toBeVisible();

    const rotationIcon = conflictBedCell.getByTestId('rotation-status-button');
    await expect(rotationIcon).toBeVisible();
    await rotationIcon.click();
    const rotationDialog = page.getByRole('dialog', { name: 'Fruchtfolgekonflikt anzeigen' });
    await expect(rotationDialog).toBeVisible();
    await expect(picker(page)).toHaveCount(0);
    await expect(conflictRow).toHaveClass(/ofp-row-editing/);
    await page.keyboard.press('Escape');
    await expect(rotationDialog).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(conflictRow).not.toHaveClass(/ofp-row-editing/);

    // Locked growing area (individual placement): editing another field in the row gives the bed cell
    // neither edit frame nor dropdown arrow, and trying to edit it still explains why.
    const lockedRow = page.locator(`[role="row"][data-id="${individualPlan}"]`);
    const lockedBedCell = lockedRow.locator('[role="gridcell"][data-field="bed"]');
    await lockedRow.locator('[role="gridcell"][data-field="plants_count"]').dblclick();
    await expect(lockedRow).toHaveClass(/ofp-row-editing/);
    await expect(lockedBedCell).not.toHaveClass(/ofp-cell-dialog-editing/);
    await expect(lockedBedCell.getByTestId('bed-cell-dropdown-arrow')).toHaveCount(0);
    await lockedBedCell.click();
    await expect(picker(page)).toHaveCount(0);
    await lockedBedCell.dblclick();
    await expect(picker(page)).toHaveCount(0);
    await expect(page.getByTestId('locked-cell-reason-bubble')).toBeVisible();
  });
});

test('keeps long scopes inside an editable field at a narrow grid width', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 920, height: 850 });
  const { field, location, name, plan, original } = await seedBeds(page, request, 'bed-picker-narrow', true);
  await cell(page, 'bed').dblclick();
  const search = picker(page);
  const badge = removeScope(page, field);
  await expect(search).toBeFocused();
  await expect(search).toHaveAccessibleDescription(new RegExp(field));
  await expect(badge).toBeVisible();
  await expect(beds(page)).toHaveAttribute('aria-busy', 'false');
  await search.fill('Tomaten');
  await expect(beds(page).getByRole('option')).toHaveCount(1);
  const [boundary, input, chip] = await Promise.all([searchField(page).boundingBox(), search.boundingBox(), badge.boundingBox()]);
  expect(boundary && input && chip).toBeTruthy();
  expect(chip!.x).toBeGreaterThan(boundary!.x);
  expect(input!.x).toBeGreaterThanOrEqual(chip!.x + chip!.width);
  expect(input!.x + input!.width).toBeLessThanOrEqual(boundary!.x + boundary!.width);
  expect(input!.width).toBeGreaterThan(75);
  await page.screenshot({ path: testInfo.outputPath('locale-de-bed-picker-920-scoped.png'), animations: 'disabled' });

  await search.press('Tab');
  await expect(badge).toBeFocused();
  await badge.press('Enter');
  await expect(removeScope(page, location)).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('Tomaten');
  await removeScope(page, location).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('Tomaten');
  await expect(beds(page).getByRole('option', { name: new RegExp(name) })).toHaveCount(2);
  await search.fill('Folientunnel');
  const plots = beds(page).getByRole('option', { name: /Parzelle$/ });
  await expect(plots).toHaveCount(2);
  await expect(plots.first()).toContainText(location);
  await expect(plots.last()).toContainText('Wiesenacker');
  await page.screenshot({ path: testInfo.outputPath('locale-de-bed-picker-920-unscoped.png'), animations: 'disabled' });
  await search.press('Escape');
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: original });
});

test.describe('touch tablet bed picker', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test('opens with a tap and commits via a full-sized option', async ({ page, request }) => {
    const { plan, nearby } = await seedBeds(page, request, 'bed-picker-touch');
    await cell(page, 'bed').tap();
    await removeScope(page, 'Frühbeete Nord').tap();
    await expect(removeScope(page, 'Hofgarten')).toBeVisible();
    await beds(page).getByRole('option', { name: 'Frühbeete Nord Parzelle', exact: true }).tap();
    await expect(removeScope(page, 'Frühbeete Nord')).toBeVisible();
    const option = beds(page).getByRole('option', { name: /Salat 2/ });
    await expect(option).toBeVisible();
    expect((await option.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await option.tap();
    await expect(cell(page, 'bed')).toContainText('Salat 2');
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan}/`)).toMatchObject({ bed: nearby });
  });
});

test('preserves the mobile bed assignment when creating a plan', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { alternative, plan } = await seedBeds(page, request, 'bed-picker-mobile');
  await page.locator(`[data-mobile-card-id="${plan}"]`).getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
  await page.getByRole('menuitem', { name: 'Duplizieren' }).click();
  const form = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  await form.getByRole('combobox').filter({ hasText: 'Salat 1' }).click();
  await page.getByRole('option', { name: /^Wiesenacker \| Westparzelle \| Salat 3 \(/ }).click();
  await expect(picker(page)).toHaveCount(0);
  const created = page.waitForResponse(response => (
    new URL(response.url()).pathname === '/api/planting-plans/' && response.request().method() === 'POST'
  ));
  await form.getByRole('button', { name: 'Hinzufügen' }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  const saved = await response.json();
  expect(saved).toMatchObject({ bed: alternative });
  expect(await apiRequest(page, 'GET', `/planting-plans/${saved.id}/`)).toMatchObject({ bed: alternative });
  await expect(form).toBeHidden();
});

// #2130: a plan keeps its removed bed as recorded history (#1976); the picker
// shows it as the plan's current value only, never as a destination.
const HARVESTED = 'Beet mit Frühlingsernte';
const historicalEntry = (page: Page) => beds(page).locator('[data-historical-area]');
const planRow = (page: Page, id: number) => page.locator(`[role="row"][data-id="${id}"]`);
const planBedCell = (page: Page, id: number) => planRow(page, id).locator('[role="gridcell"][data-field="bed"]');

async function selectPlanSeason(page: Page, seasonId: number): Promise<void> {
  await page.evaluate((id) => {
    localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id));
  }, seasonId);
  await page.goto('/app/planting-plans');
  await expect(page.getByRole('heading', { name: 'Anbaupläne' })).toBeVisible();
}

async function removeBed(page: Page, bed: number, season: number): Promise<void> {
  const preview = await apiRequest<{ token: string }>(page, 'POST', '/growing-area-removal/preview/', {
    kind: 'bed', ids: [bed], season, resolution: 'keep',
  });
  await apiRequest(page, 'POST', '/growing-area-removal/confirm/', {
    token: preview.token, request_id: crypto.randomUUID(),
  });
}

async function seedRemovedBed(page: Page, request: APIRequestContext, scenario: string, harvestedName = HARVESTED) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const post = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
  const season = (value: number) => post('/seasons/', { start_date: `${value}-01-01`, end_date: `${value}-12-31` });
  const previous = await season(year - 1);
  const current = await season(year);
  const later = await season(year + 1);
  const site = await post('/locations/', { name: 'Saisongarten' });
  const parcel = await post('/fields/', { name: 'Nord', location: site.id });
  const bed = (name: string) => post('/beds/', { name, field: parcel.id, length_m: 10, width_m: 1 });
  const harvested = await bed(harvestedName);
  const herbs = await bed('Kräuterbeet');
  const south = await bed('Südbeet');
  const crop = await post('/crops/', {
    name: 'Salat', growth_duration_days: 45, harvest_duration_days: 14, cultivation_types: ['direct_sowing'],
  });
  const plan = (data: Record<string, unknown>) => post('/planting-plans/', {
    crop: crop.id, cultivation_type: 'direct_sowing', area_usage_sqm: '4', ...data,
  });
  const earlier = await plan({ bed: harvested.id, season: previous.id, planting_date: `${year - 1}-04-01` });
  await plan({ bed: herbs.id, season: previous.id, planting_date: `${year - 1}-05-01` });
  const spring = await plan({
    bed: harvested.id, season: current.id, planting_date: `${year}-04-01`,
    actual_sowing_date: `${year}-01-01`, area_usage_sqm: '8',
  });
  const neighbour = await plan({ bed: south.id, season: current.id, planting_date: `${year}-09-01` });
  const autumn = await plan({ bed: harvested.id, season: later.id, planting_date: `${year + 1}-09-01` });
  const harvest = await post('/harvests/', {
    date: `${year}-06-10`, crop: crop.id, quantity: '2', unit: 'kg',
    allocations: [{ planting_plan: spring.id, quantity: '2' }],
  });
  await removeBed(page, harvested.id, current.id);
  expect(await apiRequest(page, 'GET', `/planting-plans/${autumn.id}/`)).toMatchObject({ bed: null });
  return {
    seasons: { previous: previous.id, current: current.id, later: later.id },
    beds: { harvested: harvested.id, herbs: herbs.id, south: south.id },
    plans: { earlier: earlier.id, spring: spring.id, neighbour: neighbour.id, autumn: autumn.id },
    harvest: harvest.id,
  };
}

function recordPlanWrites(page: Page, plan: number): Array<Record<string, unknown>> {
  const writes: Array<Record<string, unknown>> = [];
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname === `/api/planting-plans/${plan}/` && sent.method() !== 'GET') {
      writes.push(sent.postDataJSON() as Record<string, unknown>);
    }
  });
  return writes;
}

const planSaved = (page: Page, plan: number) => page.waitForResponse((response) => (
  new URL(response.url()).pathname === `/api/planting-plans/${plan}/` && response.request().method() === 'PUT'
));

async function expectOnlyActiveBeds(page: Page, removed = /Frühlingsernte/): Promise<void> {
  await expect(beds(page)).toHaveAttribute('aria-busy', 'false');
  await expect(beds(page).getByRole('option', { name: /Südbeet/ })).toBeVisible();
  await expect(beds(page).locator('[role="option"]:not([data-historical-area])').filter({ hasText: removed })).toHaveCount(0);
}

test.describe('removed bed of a plan (#2130)', () => {
  test('marks the retained bed and keeps it through search, cancel, edits and reload until reassigned', async ({
    page, request,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const { seasons, beds: area, plans, harvest } = await seedRemovedBed(page, request, 'bed-picker-removed-bed');
    const writes = recordPlanWrites(page, plans.spring);
    await selectPlanSeason(page, seasons.current);
    const bedCell = planBedCell(page, plans.spring);
    await expect(bedCell).toContainText(`${HARVESTED} (entfernt)`);
    await bedCell.getByText(HARVESTED, { exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(`Saisongarten › Nord › ${HARVESTED} (entfernt)`);
    await page.mouse.move(2, 2);
    await page.screenshot({ path: testInfo.outputPath('removed-bed-grid-1440.png'), animations: 'disabled' });

    await bedCell.dblclick();
    const search = picker(page);
    await expect(search).toBeFocused();
    await expect(removeScope(page, 'Nord')).toBeVisible();
    await expect(historicalEntry(page)).toHaveCount(1);
    await expect(historicalEntry(page)).toHaveAccessibleName(`${HARVESTED} (entfernt)`);
    await expect(historicalEntry(page)).toHaveAttribute('aria-disabled', 'true');
    await expect(historicalEntry(page)).toHaveAttribute('aria-selected', 'true');
    await expectOnlyActiveBeds(page);
    await expect(activeResult(page)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('removed-bed-picker-1440.png'), animations: 'disabled' });
    await search.press('Enter');
    await historicalEntry(page).click({ force: true });
    await expect(search).toBeVisible();
    await search.fill('frühling');
    await expect(historicalEntry(page)).toHaveCount(1);
    await expect(beds(page).getByRole('option')).toHaveCount(1);
    await search.fill('');
    await search.press('ArrowDown');
    await expect(activeResult(page)).toContainText('Südbeet');
    await search.press('Escape');
    await expect(search).toHaveCount(0);

    // Another removed bed is offered neither to this plan, nor to a neighbour or a new plan.
    await removeBed(page, area.herbs, seasons.current);
    await page.reload();
    const bothRemoved = /Frühlingsernte|Kräuterbeet/;
    await bedCell.dblclick();
    await expect(historicalEntry(page)).toHaveCount(1);
    await expectOnlyActiveBeds(page, bothRemoved);
    await picker(page).fill('kräuter');
    await expect(beds(page).getByRole('option')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Treffer außerhalb anzeigen/ })).toHaveCount(0);
    await picker(page).press('Escape');
    await planBedCell(page, plans.neighbour).dblclick();
    await expect(historicalEntry(page)).toHaveCount(0);
    await expectOnlyActiveBeds(page, bothRemoved);
    await picker(page).press('Escape');
    await page.getByRole('button', { name: 'Anbauplan hinzufügen', exact: true }).click();
    await page.locator('.MuiDataGrid-row--editing [role="gridcell"][data-field="bed"]').dblclick();
    await expect(historicalEntry(page)).toHaveCount(0);
    await expectOnlyActiveBeds(page, bothRemoved);
    await picker(page).press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    expect(writes).toEqual([]);

    // An unrelated edit saves the same bed, never null, and the mark survives a reload.
    const edited = planSaved(page, plans.spring);
    await planRow(page, plans.spring).locator('[data-field="area_m2"]').dblclick();
    const areaInput = page.locator('.MuiDataGrid-row--editing [data-field="area_m2"] input');
    await areaInput.fill('7');
    await areaInput.press('Enter');
    expect((await edited).status()).toBe(200);
    expect(writes).toEqual([expect.objectContaining({ bed: area.harvested })]);
    await page.reload();
    await expect(bedCell).toContainText(`${HARVESTED} (entfernt)`);
    expect(await apiRequest(page, 'GET', `/planting-plans/${plans.spring}/`)).toMatchObject({
      bed: area.harvested, historical_area: true,
    });
    expect(await apiRequest(page, 'GET', `/harvests/${harvest}/`)).toMatchObject({
      allocations: [expect.objectContaining({ planting_plan: plans.spring })],
    });
    await page.goto(`/app/planting-plans/${plans.spring}`);
    await expect(page.getByText(`${HARVESTED} (entfernt)`, { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('removed-bed-detail-1440.png'), animations: 'disabled' });

    // An earlier season shows the bed normally; the cleared future plan stays unassigned.
    await selectPlanSeason(page, seasons.previous);
    await expect(planBedCell(page, plans.earlier)).toContainText(HARVESTED);
    await expect(planBedCell(page, plans.earlier)).not.toContainText('(entfernt)');
    await selectPlanSeason(page, seasons.later);
    await expect(planBedCell(page, plans.autumn)).toContainText('Anbaufläche wählen');
    await expect(planBedCell(page, plans.autumn)).not.toContainText(/Frühlingsernte|entfernt/);
    expect(await apiRequest(page, 'GET', `/planting-plans/${plans.autumn}/`)).toMatchObject({
      bed: null, historical_area: false,
    });

    // A permitted reassignment ends the historical entry.
    await selectPlanSeason(page, seasons.current);
    await bedCell.dblclick();
    const moved = planSaved(page, plans.spring);
    await beds(page).getByRole('option', { name: /Südbeet/ }).click();
    expect((await moved).status()).toBe(200);
    await expect(bedCell).toContainText('Südbeet');
    await expect(bedCell).not.toContainText('(entfernt)');
    await bedCell.dblclick();
    await expect(historicalEntry(page)).toHaveCount(0);
    await expect(beds(page).getByRole('option', { selected: true })).toContainText('Südbeet');
    await expect(beds(page).getByRole('option').filter({ hasText: /Frühlingsernte|Kräuterbeet/ })).toHaveCount(0);
    await picker(page).press('Escape');
    expect(await apiRequest(page, 'GET', `/planting-plans/${plans.spring}/`)).toMatchObject({
      bed: area.south, historical_area: false,
    });
    expect(await apiRequest(page, 'GET', `/harvests/${harvest}/`)).toMatchObject({
      allocations: [expect.objectContaining({ planting_plan: plans.spring })],
    });
  });

  test('keeps a long removed name and its suffix inside the cell', async ({ page, request }, testInfo) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    const name = 'Beet mit Frühlingsernte und sehr langer Bezeichnung am Südrand des Gartens';
    const { seasons, plans } = await seedRemovedBed(page, request, 'bed-picker-removed-long', name);
    const writes = recordPlanWrites(page, plans.spring);
    await selectPlanSeason(page, seasons.current);
    const bedCell = planBedCell(page, plans.spring);
    const suffix = bedCell.getByText('(entfernt)');
    await expect(suffix).toBeVisible();
    const [cellBox, suffixBox] = await Promise.all([bedCell.boundingBox(), suffix.boundingBox()]);
    expect(suffixBox!.x + suffixBox!.width).toBeLessThanOrEqual(cellBox!.x + cellBox!.width);
    await page.screenshot({ path: testInfo.outputPath('removed-bed-long-grid-1024.png'), animations: 'disabled' });
    await bedCell.dblclick();
    await expect(historicalEntry(page)).toContainText(`${name} (entfernt)`);
    await page.screenshot({ path: testInfo.outputPath('removed-bed-long-picker-1024.png'), animations: 'disabled' });
    await picker(page).press('Escape');
    expect(writes).toEqual([]);
  });
});

test.describe('touch removed bed of a plan (#2130)', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });

  test('a tap on the historical entry keeps the picker open and assigns nothing', async ({ page, request }) => {
    const { seasons, plans } = await seedRemovedBed(page, request, 'bed-picker-removed-touch');
    const writes = recordPlanWrites(page, plans.spring);
    await selectPlanSeason(page, seasons.current);
    await planBedCell(page, plans.spring).tap();
    await expect(historicalEntry(page)).toBeVisible();
    expect((await historicalEntry(page).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await historicalEntry(page).tap({ force: true });
    await expect(picker(page)).toBeVisible();
    await expectOnlyActiveBeds(page);
    expect(writes).toEqual([]);
  });
});

test('phone form shows the removed bed as the current, non-selectable value', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const { seasons, beds: area, plans } = await seedRemovedBed(page, request, 'bed-picker-removed-mobile');
  await removeBed(page, area.herbs, seasons.current);
  const writes = recordPlanWrites(page, plans.spring);
  await selectPlanSeason(page, seasons.current);
  const card = page.locator(`[data-mobile-card-id="${plans.spring}"]`);
  await expect(card).toContainText(`${HARVESTED} (entfernt)`);
  await page.screenshot({ path: testInfo.outputPath('removed-bed-cards-375.png'), animations: 'disabled' });

  await page.goto(`/app/planting-plans?planId=${plans.spring}&edit=true`);
  const form = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
  const bedSelect = form.getByRole('combobox').filter({ hasText: HARVESTED });
  await expect(bedSelect).toContainText(`${HARVESTED} (entfernt)`);
  await page.screenshot({ path: testInfo.outputPath('removed-bed-form-375.png'), animations: 'disabled' });
  await bedSelect.click();
  const current = page.getByRole('option', { name: new RegExp(`${HARVESTED} \\(entfernt\\)`) });
  await expect(current).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('option', { name: /Südbeet/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /Kräuterbeet/ })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('removed-bed-form-options-375.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await form.getByRole('textbox', { name: 'Notizen' }).fill('Gewogen');
  const saved = planSaved(page, plans.spring);
  await form.getByRole('button', { name: 'Speichern' }).click();
  expect((await saved).status()).toBe(200);
  expect(writes).toEqual([expect.objectContaining({ bed: area.harvested })]);
  await expect(form).toBeHidden();
  await expect(card).toContainText(`${HARVESTED} (entfernt)`);
  expect(await apiRequest(page, 'GET', `/planting-plans/${plans.spring}/`)).toMatchObject({
    bed: area.harvested, historical_area: true,
  });

  // A copy is a new plan: it starts without the removed bed.
  await card.getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
  await page.getByRole('menuitem', { name: 'Duplizieren' }).click();
  const copy = page.getByRole('dialog', { name: 'Anbauplan hinzufügen' });
  await expect(copy).toBeVisible();
  await expect(copy.getByRole('combobox').filter({ hasText: HARVESTED })).toHaveCount(0);
  await copy.getByRole('button', { name: 'Abbrechen' }).click();
});
