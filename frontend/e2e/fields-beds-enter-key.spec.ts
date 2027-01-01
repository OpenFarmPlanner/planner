import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  apiRequest, loginWithDeterministicProject, selectProjectUnits, startNewFieldFromLocationRow, tabSaveHierarchyRow as tabSaveRow,
} from './utils';

const gridRow = (page: Page, name: string) => page.locator('[role="row"][data-id]').filter({ hasText: name }).first();

const expectRejectedCell = async (page: Page, field: 'length_m' | 'width_m', message: string): Promise<void> => {
  const cell = page.locator(`.MuiDataGrid-row--editing [data-field="${field}"]`);
  await expect(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
  await expect(cell).toHaveClass(/ofp-cell-save-error/);
  await expect(cell.locator('input')).toHaveAttribute('aria-invalid', 'true');
  await expect(cell.locator('input')).toBeFocused();
  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1);
};

const collectGrowingAreaWrites = (page: Page): { bodies: Record<string, unknown>[] } => {
  const writes: { bodies: Record<string, unknown>[] } = { bodies: [] };
  page.on('request', (request) => {
    if (['PUT', 'PATCH'].includes(request.method()) && /\/api\/(fields|beds|locations)\//.test(request.url())) {
      writes.bodies.push(request.postDataJSON() as Record<string, unknown>);
    }
  });
  return writes;
};

test.describe('fields-beds Enter key behavior', () => {
  test.beforeEach(async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-enter-key-0');
    await page.goto('/app/fields-beds');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
  });

  test('Enter on new field (no beds, no dimensions) saves without opening next row', async ({ page }) => {
    await startNewFieldFromLocationRow(page);
    await page.waitForTimeout(400);

    const nameInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(nameInput).toBeVisible({ timeout: 5000 });
    await nameInput.fill('Feld-Test-1');
    await page.waitForTimeout(100);

    expect(await page.locator('.MuiDataGrid-row--editing').count()).toBe(1);

    // Enter saves the new row and exits edit mode. A second Enter would act on
    // the newly focused persisted row and start a fresh edit.
    await nameInput.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
    await expect(page.getByText('Feld-Test-1')).toBeVisible({ timeout: 5000 });
  });

  test('Enter on existing field (no dimensions) saves without staying in edit mode', async ({ page }) => {
    // Create field with no dimensions using Tab-save
    await startNewFieldFromLocationRow(page);
    await page.waitForTimeout(400);
    const createInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(createInput).toBeVisible({ timeout: 5000 });
    await createInput.fill('FeldOhneMasse');
    await tabSaveRow(page);
    await page.waitForTimeout(800);
    await expect(page.getByText('FeldOhneMasse')).toBeVisible({ timeout: 5000 });

    // Double-click the field name to edit it
    const fieldRow = page.locator('[role="row"][data-id]').filter({ hasText: 'FeldOhneMasse' }).first();
    await fieldRow.locator('[data-field="name"]').dblclick();
    await page.waitForTimeout(400);

    const editInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(editInput).toBeVisible({ timeout: 3000 });

    // Press Enter — should save (Bug A was: throws "area must be positive")
    await editInput.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
  });

  test('Enter on field with dimensions and a bed below does not reopen field (ping-pong bug)', async ({ page }) => {
    // Create a field with dimensions using Tab-save
    await startNewFieldFromLocationRow(page);
    await page.waitForTimeout(400);
    const fieldInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(fieldInput).toBeVisible({ timeout: 5000 });
    await fieldInput.fill('FeldMitMasse');
    // MUI's cell-edit commit is internally debounced; tabbing away immediately
    // (faster than a human would type/tab) can lose the name edit before it's
    // flushed into the row's tracked edit state.
    await page.waitForTimeout(100);
    // Tab to length
    await page.keyboard.press('Tab');
    await page.keyboard.press('1');
    // Tab to width
    await page.keyboard.press('Tab');
    await page.keyboard.press('1');
    // Tab past width (to the non-editable notes cell), then blur to actually commit the row
    await page.keyboard.press('Tab');
    await page.waitForTimeout(200);
    await page.locator('h1', { hasText: 'Anbauflächen' }).click();
    await expect(page.getByText('FeldMitMasse')).toBeVisible({ timeout: 5000 });

    // Add a bed via context menu
    const fieldRow = page.locator('[role="row"][data-id]').filter({ hasText: 'FeldMitMasse' }).first();
    await fieldRow.click({ button: 'right' });
    await page.waitForTimeout(300);
    await page.getByRole('menuitem', { name: /Beet/i }).first().click();
    await page.waitForTimeout(400);

    const bedInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(bedInput).toBeVisible({ timeout: 5000 });
    await bedInput.fill('TestBeet');
    await tabSaveRow(page);
    await page.waitForTimeout(800);
    await expect(page.getByText('TestBeet')).toBeVisible({ timeout: 5000 });

    // Confirm the hierarchy: 3 data rows (location + field + bed, #1190)
    const totalRows = await page.locator('[role="row"][data-id]').count();
    console.log('Total data rows:', totalRows);
    expect(totalRows).toBe(3);

    // Double-click the field's name cell to enter edit mode
    await page.locator('[role="row"][data-id]').filter({ hasText: 'FeldMitMasse' }).first()
      .locator('[data-field="name"]').dblclick();
    await page.waitForTimeout(400);

    const editInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(editInput).toBeVisible({ timeout: 3000 });
    expect(await editInput.inputValue()).toBe('FeldMitMasse');

    // First Enter: should save field and move focus to bed (but NOT open bed for editing)
    await editInput.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });

    // Second Enter (on focused bed cell in view mode):
    // Bug B was: areas.edit shortcut fired → field re-opened for editing (ping-pong)
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);

    const afterSecondEnter = await page.locator('.MuiDataGrid-row--editing').count();
    console.log('Editing rows after 2nd Enter (on focused bed):', afterSecondEnter);

    // After the second Enter the bed should be in edit mode (MUI native behavior), not the field
    if (afterSecondEnter > 0) {
      const editingInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
      const value = await editingInput.inputValue();
      console.log('Editing row value:', value);
      // If a row entered edit mode, it must be the BED (not the field)
      expect(value).toBe('TestBeet');
    }
  });

  const createFieldWithoutDimensions = async (page: Page, name: string): Promise<void> => {
    await startNewFieldFromLocationRow(page);
    await page.waitForTimeout(400);
    const createInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(createInput).toBeVisible({ timeout: 5000 });
    await createInput.fill(name);
    await tabSaveRow(page);
    await expect(page.getByText(name)).toBeVisible({ timeout: 5000 });
  };

  test('Ctrl+Enter saves the edited row from a text editor', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'FeldStrgEnter');
    await page.locator('[role="row"][data-id]').filter({ hasText: 'FeldStrgEnter' }).first()
      .locator('[data-field="name"]').dblclick();
    const editInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(editInput).toBeVisible({ timeout: 3000 });
    await editInput.fill('FeldStrgEnterNeu');
    await page.waitForTimeout(100);

    await editInput.press('Control+Enter');

    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
    await expect(page.getByText('FeldStrgEnterNeu')).toBeVisible({ timeout: 5000 });
  });

  const showLightColumn = async (page: Page): Promise<void> => {
    await page.evaluate(() => window.localStorage.setItem('tableColumns.fieldsBedsHierarchy', '{"light_condition":true}'));
    await page.reload();
    await expect(page.locator('[role="row"][data-id] [data-field="light_condition"]').first()).toBeVisible();
  };

  const ways: Array<{ way: string; leave: (page: Page) => Promise<void> }> = [
    { way: 'Enter', leave: (page) => page.keyboard.press('Enter') },
    { way: 'Tab', leave: (page) => page.keyboard.press('Tab') },
    { way: 'Shift+Tab', leave: (page) => page.keyboard.press('Shift+Tab') },
    { way: 'Ctrl+Enter', leave: (page) => page.keyboard.press('Control+Enter') },
    { way: 'a click on another row', leave: (page) => page.locator('[role="row"][data-id^="location-"] [data-field="name"]').click() },
    { way: 'a click on another cell of the row', leave: (page) => page.locator('.MuiDataGrid-row--editing [data-field="name"]').click() },
    { way: 'a click on the calculated area', leave: (page) => page.locator('.MuiDataGrid-row--editing [data-field="area_sqm"]').click() },
    {
      way: 'a click outside the table',
      leave: async (page) => {
        const viewport = page.viewportSize()!;
        await page.mouse.click(viewport.width - 5, viewport.height - 5);
      },
    },
  ];

  for (const { way, leave } of ways) {
    test(`an unreadable length is reported at its cell after ${way} (#3458)`, async ({ page }) => {
      await createFieldWithoutDimensions(page, 'ParzelleZahl');
      const writes = collectGrowingAreaWrites(page);
      await gridRow(page, 'ParzelleZahl').locator('[data-field="length_m"]').dblclick();
      const input = page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input');
      await expect(input).toBeFocused();
      await page.keyboard.press('Control+a');
      await page.keyboard.type('12abc');

      await leave(page);

      await expectRejectedCell(page, 'length_m', 'Länge muss eine gültige Zahl sein.');
      expect(writes.bodies).toEqual([]);

      await page.keyboard.press('Control+a');
      await page.keyboard.type('12');
      await page.keyboard.press('Enter');

      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
      await expect(page.getByRole('alert').filter({ hasText: 'Länge muss' })).toHaveCount(0);
      await expect.poll(() => writes.bodies.at(-1)?.length_m).toBe(12);
    });
  }

  test('an invalid width of a new bed is reported, and Escape removes the message (#3458)', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'ParzelleBreite');
    const fieldRow = gridRow(page, 'ParzelleBreite');
    await fieldRow.hover();
    await fieldRow.getByRole('button', { name: 'Beet für diese Parzelle hinzufügen' }).click();
    const editingRow = page.locator('.MuiDataGrid-row--editing');
    await expect(editingRow.locator('[data-field="name"] input')).toBeFocused();
    await page.keyboard.type('Beet-Breite');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.type('-5');
    await page.keyboard.press('Enter');

    await expectRejectedCell(page, 'width_m', 'Breite muss größer oder gleich 0 sein.');

    await page.keyboard.press('Escape');
    await expect(editingRow).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: 'Breite muss' })).toHaveCount(0);
  });

  test('a second Tab leaves the reported cell, and each invalid value names its own cell (#3458)', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'ParzelleZwei');
    await gridRow(page, 'ParzelleZwei').locator('[data-field="name"]').dblclick();
    const editingRow = page.locator('.MuiDataGrid-row--editing');
    await editingRow.locator('[data-field="name"] input').fill('');
    await page.keyboard.press('Tab');
    await page.keyboard.type('abc');
    await page.keyboard.press('Tab');
    await expectRejectedCell(page, 'length_m', 'Länge muss eine gültige Zahl sein.');

    await page.keyboard.press('Tab');
    await expect(editingRow.locator('[data-field="width_m"] input')).toBeFocused();
    await page.keyboard.type('xyz');
    await page.keyboard.press('Enter');
    // The empty name comes first on a submit.
    await expect(page.getByRole('alert').filter({ hasText: 'Name ist ein Pflichtfeld' })).toBeVisible();
    await expect(editingRow.locator('[data-field="name"] input')).toBeFocused();
    await expect(editingRow.locator('.ofp-cell-save-error')).toHaveCount(1);

    await page.keyboard.type('ParzelleZwei');
    await page.keyboard.press('Enter');
    await expectRejectedCell(page, 'length_m', 'Länge muss eine gültige Zahl sein.');
    await expect(editingRow.locator('.ofp-cell-save-error')).toHaveCount(1);
  });

  test('an invalid location length is reported in the table (#3458)', async ({ page }) => {
    const writes = collectGrowingAreaWrites(page);
    await page.locator('[role="row"][data-id^="location-"] [data-field="length_m"]').first().dblclick();
    await expect(page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input')).toBeFocused();
    await page.keyboard.type('-5');
    await page.keyboard.press('Enter');

    await expectRejectedCell(page, 'length_m', 'Länge und Breite des Standorts müssen größer als 0 sein.');
    expect(writes.bodies).toEqual([]);
  });

  // Enter opens the list, ArrowDown highlights an option, Ctrl+Enter accepts it and saves the row.
  const ctrlEnterFromOpenList = async (page: Page): Promise<void> => {
    const select = page.locator('.MuiDataGrid-row--editing [role="combobox"]').first();
    await expect(select).toBeVisible();
    const listbox = page.getByRole('listbox');
    await expect(async () => {
      await select.focus();
      await expect(select).toBeFocused({ timeout: 1000 });
      if (!(await listbox.isVisible())) {
        await page.keyboard.press('Enter');
      }
      await expect(listbox).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 10_000 });
    await expect(listbox.locator('[role="option"]:focus')).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.down('Control');
    // Ctrl stays held, as when the shortcut is pressed twice in a row.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Control');
  };

  for (const [entryPath, entryField] of [['the dropdown cell', 'light_condition'], ['the name cell', 'name']] as const) {
    test(`Ctrl+Enter from an open option list saves the highlighted value once (edit entered from ${entryPath})`, async ({ page }) => {
      const name = `FeldStrgEnterSelect${entryField === 'name' ? 'N' : 'D'}`;
      await createFieldWithoutDimensions(page, name);
      await showLightColumn(page);
      const writes = collectGrowingAreaWrites(page);
      const fieldRow = page.locator('[role="row"][data-id]').filter({ hasText: name }).first();
      await fieldRow.locator(`[data-field="${entryField}"]`).dblclick();
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(1, { timeout: 3000 });

      await ctrlEnterFromOpenList(page);

      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
      await expect(page.getByRole('listbox')).toHaveCount(0);
      await expect.poll(() => writes.bodies.length).toBe(1);
      const savedLight = writes.bodies[0].light_condition;
      expect(typeof savedLight).toBe('string');
      expect(savedLight).not.toBe('');

      // Holding Ctrl keeps producing Enter events; the row stays saved exactly once.
      await page.waitForTimeout(500);
      expect(writes.bodies).toHaveLength(1);

      await page.reload();
      const reloadedRow = page.locator('[role="row"][data-id]').filter({ hasText: name }).first();
      await expect(reloadedRow.locator('[data-field="light_condition"]')).not.toHaveText('', { timeout: 5000 });
      await expect(reloadedRow.locator('[data-field="light_condition"]')).toContainText(/\S/);
    });
  }

  test('Enter without a name on a new parcel keeps the row open with an error and preserves the location (#3316)', async ({ page }) => {
    const locationRow = page.locator('[role="row"][data-id^="location-"]').first();
    const originalLocationName = (await locationRow.locator('[data-testid="hierarchy-name-text"]').innerText()).trim();
    expect(originalLocationName).not.toBe('');
    const writes = collectGrowingAreaWrites(page);

    await startNewFieldFromLocationRow(page);
    const editingRow = page.locator('.MuiDataGrid-row--editing');
    const nameCell = editingRow.locator('[data-field="name"]');
    const nameInput = nameCell.locator('input');
    await expect(nameInput).toBeFocused({ timeout: 5000 });

    await page.keyboard.press('Enter');

    await expect(editingRow).toHaveCount(1);
    await expect(nameCell).toHaveClass(/ofp-cell-save-error/);
    await expect(nameCell).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert').filter({ hasText: 'Name ist ein Pflichtfeld' })).toBeVisible();
    await expect(nameInput).toBeFocused();

    await page.keyboard.type('Nordfeld');
    await page.keyboard.press('Enter');

    await expect(editingRow).toHaveCount(0, { timeout: 5000 });
    await expect(page.getByRole('alert').filter({ hasText: 'Name ist ein Pflichtfeld' })).toHaveCount(0);
    await expect(page.locator('[role="row"][data-id^="field-"]').filter({ hasText: 'Nordfeld' })).toHaveCount(1, { timeout: 5000 });
    await expect(locationRow.locator('[data-testid="hierarchy-name-text"]')).toHaveText(originalLocationName);
    expect(writes.bodies).toEqual([]);
  });

  test('Enter without a name on a new bed keeps the row open with an error and preserves the parcel (#3316)', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'ParzelleOhneBeet');
    const fieldRow = page.locator('[role="row"][data-id^="field-"]').filter({ hasText: 'ParzelleOhneBeet' }).first();
    const writes = collectGrowingAreaWrites(page);

    await fieldRow.hover();
    await fieldRow.getByRole('button', { name: 'Beet für diese Parzelle hinzufügen' }).click();
    const editingRow = page.locator('.MuiDataGrid-row--editing');
    const nameCell = editingRow.locator('[data-field="name"]');
    const nameInput = nameCell.locator('input');
    await expect(nameInput).toBeFocused({ timeout: 5000 });

    await page.keyboard.press('Enter');

    await expect(editingRow).toHaveCount(1);
    await expect(nameCell).toHaveClass(/ofp-cell-save-error/);
    await expect(nameCell).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert').filter({ hasText: 'Name ist ein Pflichtfeld' })).toBeVisible();
    await expect(nameInput).toBeFocused();

    await page.keyboard.type('Beet-Neu-1');
    await page.keyboard.press('Enter');

    await expect(editingRow).toHaveCount(0, { timeout: 5000 });
    await expect(page.getByRole('alert').filter({ hasText: 'Name ist ein Pflichtfeld' })).toHaveCount(0);
    await expect(page.locator('[role="row"][data-id]').filter({ hasText: 'Beet-Neu-1' })).toHaveCount(1, { timeout: 5000 });
    await expect(fieldRow.locator('[data-testid="hierarchy-name-text"]')).toHaveText('ParzelleOhneBeet');
    expect(writes.bodies).toEqual([]);
  });

  test('Escape discards a new parcel row and typing afterwards does not edit the location (#3316)', async ({ page }) => {
    const locationRow = page.locator('[role="row"][data-id^="location-"]').first();
    const originalLocationName = (await locationRow.locator('[data-testid="hierarchy-name-text"]').innerText()).trim();
    const rowCountBefore = await page.locator('[role="row"][data-id]').count();
    const writes = collectGrowingAreaWrites(page);

    await startNewFieldFromLocationRow(page);
    await expect(page.locator('.MuiDataGrid-row--editing input[type="text"]').first()).toBeFocused({ timeout: 5000 });

    await page.keyboard.press('Escape');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator('[role="row"][data-id]')).toHaveCount(rowCountBefore);

    // Wait a tick for MUI's debounced rowsSet focus cleanup, then type as if naming the parcel.
    await page.waitForTimeout(100);
    await page.keyboard.type('Nordfeld');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);

    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await expect(locationRow.locator('[data-testid="hierarchy-name-text"]')).toHaveText(originalLocationName);
    await expect(page.locator('[role="row"][data-id]')).toHaveCount(rowCountBefore);
    expect(writes.bodies).toEqual([]);
  });

  test('Escape discards a new bed row and typing afterwards does not edit the parcel (#3316)', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'ParzelleBleibt');
    const fieldRow = page.locator('[role="row"][data-id^="field-"]').filter({ hasText: 'ParzelleBleibt' }).first();
    const rowCountBefore = await page.locator('[role="row"][data-id]').count();
    const writes = collectGrowingAreaWrites(page);

    await fieldRow.hover();
    await fieldRow.getByRole('button', { name: 'Beet für diese Parzelle hinzufügen' }).click();
    await expect(page.locator('.MuiDataGrid-row--editing input[type="text"]').first()).toBeFocused({ timeout: 5000 });

    await page.keyboard.press('Escape');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
    await expect(page.locator('[role="row"][data-id]')).toHaveCount(rowCountBefore);

    await page.waitForTimeout(100);
    await page.keyboard.type('Beet-Verworfen');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);

    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await expect(fieldRow.locator('[data-testid="hierarchy-name-text"]')).toHaveText('ParzelleBleibt');
    await expect(page.locator('[role="row"][data-id]')).toHaveCount(rowCountBefore);
    expect(writes.bodies).toEqual([]);
  });

  const rowNames = async (page: Page): Promise<string[]> => (
    page.locator('[role="row"][data-id] [data-testid="hierarchy-name-text"]').allInnerTexts()
  );

  // The new row's create request is held back, so that the keys typed right after
  // Enter arrive while it is still running.
  const delayCreate = async (page: Page, collection: 'fields' | 'beds'): Promise<{ count: number }> => {
    const creates = { count: 0 };
    await page.route(`**/api/${collection}/`, async (route) => {
      if (route.request().method() === 'POST') {
        creates.count += 1;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      await route.continue();
    });
    return creates;
  };

  const saveAndTypeOn = async (page: Page, collection: 'fields' | 'beds', name: string): Promise<void> => {
    const namesBefore = await rowNames(page);
    const creates = await delayCreate(page, collection);
    const writes = collectGrowingAreaWrites(page);
    const editingRow = page.locator('.MuiDataGrid-row--editing');
    await editingRow.locator('[data-field="name"] input').fill(name);
    await page.waitForTimeout(100);

    await page.keyboard.press('Enter');
    await page.keyboard.type('Sofort');
    await page.keyboard.press('Enter');

    const savedNameCell = page
      .locator('[role="row"][data-id]')
      .filter({ hasText: name })
      .locator('[data-field="name"]');
    await expect(savedNameCell).toBeFocused({ timeout: 5000 });
    await expect(editingRow).toHaveCount(0);
    expect(creates.count).toBe(1);
    expect(writes.bodies).toEqual([]);

    // A new row stays ahead of its siblings, so another row follows it.
    const namesSaved = await rowNames(page);
    expect(namesSaved.filter((entry) => entry !== name)).toEqual(namesBefore);
    expect(namesSaved.indexOf(name)).toBeLessThan(namesSaved.length - 1);

    // Typing on edits the saved row and no other one.
    await page.keyboard.type('Umbenannt');
    await page.keyboard.press('Enter');
    await expect(editingRow).toHaveCount(0, { timeout: 5000 });
    await expect.poll(() => writes.bodies.length).toBe(1);
    expect(writes.bodies[0].name).toBe('Umbenannt');
    await expect.poll(async () => (await rowNames(page)).sort())
      .toEqual(namesSaved.map((entry) => (entry === name ? 'Umbenannt' : entry)).sort());
  };

  const sortByName = async (page: Page): Promise<void> => {
    await page.getByRole('columnheader', { name: 'Name' }).click();
    await expect(page.getByRole('columnheader', { name: 'Name' })).toHaveAttribute('aria-sort', 'ascending');
  };

  test('typing on after saving a new parcel stays on the saved parcel (#3453)', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'Acker');
    await createFieldWithoutDimensions(page, 'Zelge');
    await sortByName(page);
    await startNewFieldFromLocationRow(page);
    await expect(page.locator('.MuiDataGrid-row--editing input[type="text"]').first()).toBeFocused();

    await saveAndTypeOn(page, 'fields', 'Mitte');
  });

  test('typing on after saving a new bed stays on the saved bed (#3453)', async ({ page }) => {
    await createFieldWithoutDimensions(page, 'Beetparzelle');
    const fieldRow = page.locator('[role="row"][data-id^="field-"]').filter({ hasText: 'Beetparzelle' });
    const addBed = async (): Promise<void> => {
      await fieldRow.hover();
      await fieldRow.getByRole('button', { name: 'Beet für diese Parzelle hinzufügen' }).click();
      await expect(page.locator('.MuiDataGrid-row--editing input[type="text"]').first()).toBeFocused();
    };
    for (const bedName of ['Anfang', 'Zuletzt']) {
      await addBed();
      await page.locator('.MuiDataGrid-row--editing [data-field="name"] input').fill(bedName);
      await page.waitForTimeout(100);
      await tabSaveRow(page);
      await expect(page.locator('[role="row"][data-id]').filter({ hasText: bedName })).toHaveCount(1);
      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    }
    await sortByName(page);
    await addBed();

    await saveAndTypeOn(page, 'beds', 'Mittelbeet');
  });

  const startParcelBetweenTwo = async (page: Page): Promise<void> => {
    await createFieldWithoutDimensions(page, 'Acker');
    await createFieldWithoutDimensions(page, 'Zelge');
    // Working in the table first activates its arrow keys and selection focus.
    await page.locator('[role="row"][data-id^="location-"] [data-field="name"]').first().click();
    await startNewFieldFromLocationRow(page);
    const nameInput = page.locator('.MuiDataGrid-row--editing input[type="text"]').first();
    await expect(nameInput).toBeFocused();
    await nameInput.fill('Mitte');
    await page.waitForTimeout(100);
  };

  const nameCellOf = (page: Page, name: string) => (
    page.locator('[role="row"][data-id]').filter({ hasText: name }).locator('[data-field="name"]')
  );

  test('a row reached with the arrow keys while a new parcel saves keeps selection and focus (#3453)', async ({ page }) => {
    await startParcelBetweenTwo(page);
    await delayCreate(page, 'fields');
    const writes = collectGrowingAreaWrites(page);

    await page.keyboard.press('Enter');
    // The saving row is still an edit row, so the table's arrow keys do not leave it.
    const draftRow = page.locator('.MuiDataGrid-row--editing');
    await page.keyboard.press('ArrowDown');
    await expect(draftRow.locator('[data-field="name"]')).toBeFocused();
    // They work from a row clicked while the request is still running.
    await nameCellOf(page, 'Zelge').click();
    await page.keyboard.press('ArrowDown');
    await expect(nameCellOf(page, 'Acker')).toBeFocused();
    await expect(draftRow).toHaveCount(1);

    await expect(draftRow).toHaveCount(0, { timeout: 5000 });
    await page.waitForTimeout(500);
    await expect(nameCellOf(page, 'Acker')).toBeFocused();

    await page.keyboard.type('Umbenannt');
    await page.keyboard.press('Enter');
    await expect.poll(() => writes.bodies.length).toBe(1);
    expect(writes.bodies[0].name).toBe('Umbenannt');
    await expect.poll(async () => (await rowNames(page)).slice(1).sort()).toEqual(['Mitte', 'Umbenannt', 'Zelge']);
  });

  for (const shortcut of ['Control+Enter', 'Control+s']) {
    test(`${shortcut} while a new parcel saves does not create it a second time (#3453)`, async ({ page }) => {
      await startParcelBetweenTwo(page);
      const creates = await delayCreate(page, 'fields');

      await page.keyboard.press('Enter');
      await page.keyboard.press(shortcut);

      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
      await page.waitForTimeout(500);
      expect(creates.count).toBe(1);
      expect((await rowNames(page)).slice(1).sort()).toEqual(['Acker', 'Mitte', 'Zelge']);
      await expect(nameCellOf(page, 'Mitte')).toBeFocused();
    });
  }

  for (const [way, leaveTable] of [
    ['F6', (page: Page) => page.keyboard.press('F6')],
    ['a click into the page search', (page: Page) => page.getByRole('searchbox', { name: 'Anbauflächen durchsuchen' }).click()],
  ] as const) {
    test(`focus moved out of the table with ${way} while a new parcel saves stays there (#3453)`, async ({ page }) => {
      await startParcelBetweenTwo(page);
      await delayCreate(page, 'fields');

      await page.keyboard.press('Enter');
      await leaveTable(page);
      const focusedElement = await page.evaluateHandle(() => document.activeElement);
      expect(await focusedElement.evaluate((element) => Boolean(element?.closest('[role="grid"]')))).toBe(false);

      await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0, { timeout: 5000 });
      await page.waitForTimeout(500);
      expect(await focusedElement.evaluate((element) => element === document.activeElement)).toBe(true);
    });
  }
});

// Typing over a selected, not yet edited name cell: every key must end up in
// the editor, at any speed (#3504).
test.describe('fields-beds typing over a selected name cell', () => {
  type Level = 'locations' | 'fields' | 'beds';
  type Seeded = Record<Level, { id: number; name: string }>;

  const nameText = (page: Page, name: string): Locator =>
    page.locator('[role="row"][data-id] [data-testid="hierarchy-name-text"]').getByText(name, { exact: true });

  const seedRows = async (page: Page): Promise<Seeded> => {
    const locations = await apiRequest<{ results: Array<{ id: number; name: string }> }>(page, 'GET', '/locations/');
    const location = locations.results[0]
      ?? await apiRequest<{ id: number; name: string }>(page, 'POST', '/locations/', { name: 'Tipphof' });
    const field = await apiRequest<{ id: number; name: string }>(page, 'POST', '/fields/', {
      name: 'Tippparzelle', location: location.id,
    });
    const bed = await apiRequest<{ id: number; name: string }>(page, 'POST', '/beds/', {
      name: 'Tippbeet', field: field.id, length_m: 10, width_m: 1.2,
    });
    await page.reload();
    await expect(nameText(page, bed.name)).toBeVisible();
    return { locations: location, fields: field, beds: bed };
  };

  /** Types over the selected name cell and returns the name the server holds after a reload. */
  const typeOverName = async (
    page: Page,
    level: Level,
    row: { id: number; name: string },
    type: () => Promise<void>,
  ): Promise<string> => {
    const saved = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/${level}/${row.id}/` && response.request().method() === 'PUT'
    ));
    const rowId = await page.locator('[role="row"][data-id]').filter({ has: page.getByText(row.name, { exact: true }) })
      .getAttribute('data-id');
    await nameText(page, row.name).click();
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await type();
    await page.keyboard.press('Enter');
    expect((await saved).status()).toBe(200);
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await page.reload();
    const stored = await apiRequest<{ name: string }>(page, 'GET', `/${level}/${row.id}/`);
    await expect(page.locator(`[role="row"][data-id="${rowId}"] [data-testid="hierarchy-name-text"]`))
      .toHaveText(stored.name);
    return stored.name;
  };

  test.beforeEach(async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, 'fields-enter-key-typing', { loginAsAdmin: true });
    await page.goto('/app/fields-beds');
    await page.waitForLoadState('networkidle');
  });

  for (const delay of [0, 30, 60, 100]) {
    test(`keeps the space of "Beet 7" typed with ${delay} ms per key (#3504)`, async ({ page }) => {
      const rows = await seedRows(page);
      // Bottom-up, so that no renamed row carries the name the next step looks for.
      for (const level of ['beds', 'fields', 'locations'] as const) {
        expect(await typeOverName(page, level, rows[level], () => page.keyboard.type('Beet 7', { delay })), level)
          .toBe('Beet 7');
      }
    });
  }

  test('keeps a Backspace correction typed with 80 ms per key (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    const stored = await typeOverName(page, 'beds', rows.beds, async () => {
      await page.keyboard.type('Beer', { delay: 80 });
      await page.keyboard.press('Backspace', { delay: 80 });
      await page.keyboard.type('t', { delay: 80 });
    });
    expect(stored).toBe('Beet');
  });

  test('keeps corrections made with a moved caret and Delete at full speed (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    const stored = await typeOverName(page, 'beds', rows.beds, async () => {
      await page.keyboard.type('xBeet7');
      await page.keyboard.press('Home');
      await page.keyboard.press('Delete');
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.type(' Nr ');
    });
    expect(stored).toBe('Beet Nr 7');
  });

  test('loses no character of a name without spaces at full speed (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    const stored = await typeOverName(page, 'beds', rows.beds, () => page.keyboard.type('Hochbeet-Nordost-12'));
    expect(stored).toBe('Hochbeet-Nordost-12');
  });

  test('keeps a decimal number typed at full speed over a selected dimension (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    const saved = page.waitForResponse((response) => (
      new URL(response.url()).pathname === `/api/beds/${rows.beds.id}/` && response.request().method() === 'PUT'
    ));
    await page.locator('[role="row"][data-id]').filter({ hasText: rows.beds.name })
      .locator('[data-field="length_m"]').click();
    await page.keyboard.type('12,5');
    await page.keyboard.press('Enter');
    expect((await saved).status()).toBe(200);
    expect(Number((await apiRequest<{ length_m: string }>(page, 'GET', `/beds/${rows.beds.id}/`)).length_m)).toBe(12.5);
  });

  test('Tab right after typing keeps the name and moves to the next editor (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    const stored = await typeOverName(page, 'beds', rows.beds, async () => {
      await page.keyboard.type('Beet 7');
      await page.keyboard.press('Tab');
      await expect(page.locator('.MuiDataGrid-row--editing [data-field="length_m"] input')).toBeFocused();
    });
    expect(stored).toBe('Beet 7');
  });

  test('Escape right after typing discards the typed name (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    await nameText(page, rows.beds.name).click();
    await page.keyboard.type('Verworfen 1');
    await page.keyboard.press('Escape');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await expect(nameText(page, rows.beds.name)).toBeVisible();
  });

  test('Space alone on a selected parcel folds and unfolds it (#3504)', async ({ page }) => {
    const rows = await seedRows(page);
    await nameText(page, rows.fields.name).click();
    await page.keyboard.press('Space');
    await expect(nameText(page, rows.beds.name)).toHaveCount(0);
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await page.keyboard.press('Space');
    await expect(nameText(page, rows.beds.name)).toBeVisible();
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  });
});

test.describe('fields-beds dimension errors in US customary units (#3458)', () => {
  test.beforeEach(async ({ page, request }) => {
    await loginWithDeterministicProject(page, request, 'fields-enter-key-units', { loginAsAdmin: true });
  });

  test('a US customary project reports the typed feet and saves the corrected value (#3458)', async ({ page }) => {
    const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Feet Farm' });
    await apiRequest(page, 'POST', '/fields/', { name: 'ParzelleFuss', location: location.id });
    await selectProjectUnits(page, 'us_customary');
    await page.goto('/app/fields-beds');
    const writes = collectGrowingAreaWrites(page);
    await gridRow(page, 'ParzelleFuss').locator('[data-field="width_m"]').dblclick();
    const input = page.locator('.MuiDataGrid-row--editing [data-field="width_m"] input');
    await expect(input).toBeFocused();
    await page.keyboard.type('abc');
    await page.keyboard.press('Enter');

    await expectRejectedCell(page, 'width_m', 'Breite muss eine gültige Zahl sein.');

    await page.keyboard.press('Control+a');
    await page.keyboard.type('10');
    await page.keyboard.press('Enter');
    await expect.poll(() => writes.bodies.at(-1)?.width_m).toBeCloseTo(3.048, 3);
  });
});
