import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { submitLoginFormAndAwaitApp } from './utils';

const backendPort = process.env.BACKEND_PORT ?? '8000';
const e2eToken = process.env.E2E_TEST_TOKEN || 'openfarmplanner-e2e-token';
const apiBase = `http://127.0.0.1:${backendPort}/api`;

type FieldsBedsFixture = {
  bedA: { id: number };
  bedB: { id: number };
  bedC: { id: number };
  bedD: { id: number };
};

type FocusedGridCell = {
  field: string | null;
  rowId: string | null;
  rowText: string;
};

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') {
      return;
    }
    const text = message.text();
    if (text.includes('Failed to load resource')) {
      return;
    }
    errors.push(`console.error: ${text}`);
  });
  page.on('pageerror', (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  return errors;
}

async function loginWithFreshProject(
  page: Page,
  request: APIRequestContext,
  scenarioPrefix: string,
): Promise<void> {
  const scenario = `${scenarioPrefix}-${Date.now()}`;
  const setupResponse = await request.post(`${apiBase}/__e2e__/invite-flow/`, {
    headers: { 'X-E2E-Token': e2eToken },
    data: { action: 'setup', scenario_id: scenario, invitation_state: 'pending' },
  });
  const setupText = await setupResponse.text();
  expect(setupResponse.ok(), `fixture setup -> ${setupResponse.status()}: ${setupText}`).toBeTruthy();
  const setup = JSON.parse(setupText) as { admin: { email: string; password: string } };

  await page.goto('/login');
  await page.getByLabel('E-Mail').fill(setup.admin.email);
  await page.locator('input[type="password"]').fill(setup.admin.password);
  await submitLoginFormAndAwaitApp(page);
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('activeProjectId'))).toBeTruthy();
}

async function postApi<T>(
  page: Page,
  path: string,
  data: Record<string, unknown>,
): Promise<T> {
  const projectId = await page.evaluate(() => window.localStorage.getItem('activeProjectId'));
  expect(projectId).toBeTruthy();
  const csrfToken = await page.evaluate(() =>
    document.cookie.split('; ').find((row) => row.startsWith('csrftoken='))?.split('=')[1] ?? '');

  const result = await page.evaluate(async ({ requestPath, requestData, requestProjectId, requestCsrfToken }) => {
    const response = await fetch(`/api${requestPath}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRFToken': requestCsrfToken,
        'X-Project-Id': requestProjectId,
      },
      body: JSON.stringify({ ...requestData, project: Number(requestProjectId) }),
    });
    const text = await response.text();
    return { ok: response.ok, status: response.status, text };
  }, {
    requestPath: path,
    requestData: data,
    requestProjectId: projectId,
    requestCsrfToken: csrfToken,
  });

  expect(result.ok, `${path} -> ${result.status}: ${result.text}`).toBeTruthy();
  return JSON.parse(result.text) as T;
}

async function createFieldsBedsFixture(page: Page): Promise<FieldsBedsFixture> {
  const location = await postApi<{ id: number }>(page, '/locations/', { name: 'Keyboard Focus Standort' });
  const field = await postApi<{ id: number }>(page, '/fields/', {
    name: 'Keyboard Focus Parzelle',
    location: location.id,
  });

  const createBed = (name: string) => postApi<{ id: number }>(page, '/beds/', {
    name,
    field: field.id,
    length_m: 10,
    width_m: 1,
    area_sqm: 10,
  });

  return {
    bedA: await createBed('Keyboard Focus Beet A'),
    bedB: await createBed('Keyboard Focus Beet B'),
    bedC: await createBed('Keyboard Focus Beet C'),
    bedD: await createBed('Keyboard Focus Beet D'),
  };
}

async function readFocusedGridCell(page: Page): Promise<FocusedGridCell> {
  return page.evaluate(() => {
    const activeElement = document.activeElement as HTMLElement | null;
    const cell = activeElement?.closest('[role="gridcell"]') as HTMLElement | null;
    const row = activeElement?.closest('[role="row"][data-id]') as HTMLElement | null;
    return {
      field: cell?.getAttribute('data-field') ?? null,
      rowId: row?.getAttribute('data-id') ?? null,
      rowText: row?.textContent ?? '',
    };
  });
}

async function expectFocusedCell(page: Page, rowId: number, text: string): Promise<void> {
  await expect.poll(() => readFocusedGridCell(page)).toMatchObject({
    field: 'name',
    rowId: String(rowId),
    rowText: expect.stringContaining(text),
  });
}

async function editBedNameWithEnter(page: Page, currentName: string, nextName: string): Promise<void> {
  const row = page.locator('[role="row"][data-id]').filter({ hasText: currentName }).first();
  await expect(row).toBeVisible();
  await row.locator('[data-field="name"]').dblclick();

  const input = page.locator('.MuiDataGrid-row--editing [data-field="name"] input').first();
  await expect(input).toBeVisible();
  await input.fill(nextName);
  await input.press('Enter');

  await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
  await expect(page.locator('[role="row"][data-id]').filter({ hasText: nextName })).toBeVisible();
}

test.describe('fields-beds keyboard focus after Enter save', () => {
  test('keeps the first numeric key when tabbing through a new bed row', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await loginWithFreshProject(page, request, 'fields-new-bed-keyboard-edit');
    await createFieldsBedsFixture(page);

    await page.goto('/app/fields-beds');
    const fieldRow = page.locator('[role="row"][data-id]').filter({
      hasText: 'Keyboard Focus Parzelle',
    }).first();
    await expect(fieldRow).toBeVisible();
    await fieldRow.hover();
    await fieldRow.getByRole('button', {
      name: 'Beet für diese Parzelle hinzufügen',
    }).click();

    const editRow = page.locator('.MuiDataGrid-row--editing').first();
    const nameInput = editRow.locator('[data-field="name"] input');
    const lengthInput = editRow.locator('[data-field="length_m"] input');
    const widthInput = editRow.locator('[data-field="width_m"] input');

    await expect(nameInput).toBeFocused();
    await page.keyboard.type('Keyboard New Bed');
    await expect(nameInput).toHaveValue('Keyboard New Bed');

    await page.keyboard.press('Tab');
    await expect(lengthInput).toBeFocused();
    await page.keyboard.press('1');
    await expect(lengthInput).toHaveValue('1');
    await expect(nameInput).toHaveValue('Keyboard New Bed');

    await page.keyboard.press('Tab');
    await expect(widthInput).toBeFocused();
    await page.keyboard.press('2');
    await expect(widthInput).toHaveValue('2');

    await page.keyboard.press('Shift+Tab');
    await expect(lengthInput).toBeFocused();
    await page.keyboard.press('3');
    await expect(lengthInput).toHaveValue('13');

    await widthInput.click();
    await expect(widthInput).toBeFocused();
    await page.keyboard.press('4');
    await expect(widthInput).toHaveValue('24');
    await expect(editRow.locator('[data-field="area_sqm"] input')).toHaveCount(0);

    const createResponsePromise = page.waitForResponse((response) => (
      response.url().includes('/api/beds/')
      && response.request().method() === 'POST'
      && response.status() === 201
    ));
    await page.keyboard.press('Enter');
    await createResponsePromise;
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);

    await page.reload();
    const savedRow = page.locator('[role="row"][data-id]').filter({
      hasText: 'Keyboard New Bed',
    }).first();
    await expect(savedRow.locator('[data-field="length_m"]')).toHaveText('13');
    await expect(savedRow.locator('[data-field="width_m"]')).toHaveText('24');
    await expect(savedRow.locator('[data-field="area_sqm"]')).toHaveText('312');
    expect(errors).toEqual([]);
  });

  test('keeps the first ArrowUp relative to the post-Enter focused bed', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await loginWithFreshProject(page, request, 'fields-keyboard-focus-up');
    const fixture = await createFieldsBedsFixture(page);

    await page.goto('/app/fields-beds');
    await expect(page.getByText('Keyboard Focus Beet D')).toBeVisible();

    await editBedNameWithEnter(page, 'Keyboard Focus Beet B', 'Keyboard Focus Beet B edited');
    await expectFocusedCell(page, fixture.bedC.id, 'Keyboard Focus Beet C');

    await page.keyboard.press('ArrowUp');
    await expectFocusedCell(page, fixture.bedB.id, 'Keyboard Focus Beet B edited');

    await page.keyboard.press('ArrowDown');
    await expectFocusedCell(page, fixture.bedC.id, 'Keyboard Focus Beet C');
    expect(errors).toEqual([]);
  });

  test('keeps the first ArrowDown relative to the post-Enter focused bed', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await loginWithFreshProject(page, request, 'fields-keyboard-focus-down');
    const fixture = await createFieldsBedsFixture(page);

    await page.goto('/app/fields-beds');
    await expect(page.getByText('Keyboard Focus Beet D')).toBeVisible();

    await editBedNameWithEnter(page, 'Keyboard Focus Beet B', 'Keyboard Focus Beet B edited');
    await expectFocusedCell(page, fixture.bedC.id, 'Keyboard Focus Beet C');

    await page.keyboard.press('ArrowDown');
    await expectFocusedCell(page, fixture.bedD.id, 'Keyboard Focus Beet D');
    expect(errors).toEqual([]);
  });
});

test.describe('fields-beds Tab and F6 around the hierarchy table', () => {
  const focusIsIn = (page: Page, selector: string): Promise<boolean> =>
    page.evaluate((target) => Boolean(document.activeElement?.closest(target)), selector);

  test('Tab enters the table after the header toggle and Shift+Tab leaves it again', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, 'fields-keyboard-tab-header');
    await createFieldsBedsFixture(page);

    await page.goto('/app/fields-beds');
    await expect(page.getByText('Keyboard Focus Beet D')).toBeVisible();
    const headerToggle = page.getByRole('button', { name: 'Eine Hierarchieebene ausblenden' });
    const firstRowId = await page.locator('[role="row"][data-id]').first().getAttribute('data-id');
    await headerToggle.focus();

    await page.keyboard.press('Tab');
    await expect.poll(() => readFocusedGridCell(page)).toMatchObject({ field: 'name', rowId: firstRowId });

    await page.keyboard.press('Shift+Tab');
    await expect(headerToggle).toBeFocused();

    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('button', { name: 'Tabelle exportieren' })).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('arrow keys stay with the region F6 moved focus to', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, 'fields-keyboard-f6-tree');
    const fixture = await createFieldsBedsFixture(page);

    await page.goto('/app/fields-beds');
    await expect(page.getByText('Keyboard Focus Beet D')).toBeVisible();
    await page.locator(`[role="row"][data-id="${fixture.bedB.id}"] [data-field="name"]`).click();
    await expectFocusedCell(page, fixture.bedB.id, 'Keyboard Focus Beet B');

    await page.keyboard.press('F6');
    await expect.poll(() => focusIsIn(page, 'aside')).toBe(true);
    const sidebarControl = await page.evaluate(() => document.activeElement?.textContent ?? '');

    await page.keyboard.press('ArrowDown');
    await expect.poll(() => focusIsIn(page, 'aside')).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.textContent ?? '')).toBe(sidebarControl);
    expect((await readFocusedGridCell(page)).field).toBeNull();
    expect(errors).toEqual([]);
  });
});

test.describe('fields-beds fast bed creation', () => {
  test('"Beet hinzufügen" prefills the last bed\'s dimensions and counts its name up', async ({ page, request }) => {
    await loginWithFreshProject(page, request, 'fields-bed-prefill');
    await createFieldsBedsFixture(page);
    await page.goto('/app/fields-beds');

    const fieldRow = page.locator('[role="row"][data-id]').filter({ hasText: 'Keyboard Focus Parzelle' }).first();
    await fieldRow.hover();
    await fieldRow.getByRole('button', { name: 'Beet für diese Parzelle hinzufügen' }).click();

    const editRow = page.locator('.MuiDataGrid-row--editing').first();
    const nameInput = editRow.locator('[data-field="name"] input');
    await expect(nameInput).toBeFocused();
    await expect(nameInput).toHaveValue('Keyboard Focus Beet D 2');
    await expect(editRow.locator('[data-field="length_m"] input')).toHaveValue('10');
    await expect(editRow.locator('[data-field="width_m"] input')).toHaveValue('1');

    const createResponsePromise = page.waitForResponse((response) => (
      response.url().includes('/api/beds/') && response.request().method() === 'POST' && response.status() === 201
    ));
    await page.keyboard.press('Enter');
    await createResponsePromise;
    await expect(page.locator('[role="row"][data-id]').filter({ hasText: 'Keyboard Focus Beet D 2' })).toHaveCount(1);
  });

  test('duplicates a bed from its menu and with Ctrl+D, copying only the dimensions', async ({ page, request }) => {
    await loginWithFreshProject(page, request, 'fields-bed-duplicate');
    const fixture = await createFieldsBedsFixture(page);
    await page.goto('/app/fields-beds');

    const bedRow = page.locator(`[role="row"][data-id="${fixture.bedB.id}"]`);
    await bedRow.click({ button: 'right' });
    const duplicateItem = page.getByRole('menuitem', { name: /^Beet duplizieren/ });
    await expect(duplicateItem).toContainText('Strg+D');
    await duplicateItem.click();
    const duplicateRow = page.locator('[role="row"][data-id]').filter({ hasText: 'Keyboard Focus Beet B 2' });
    await expect(duplicateRow).toHaveCount(1);
    await expect(duplicateRow.locator('[data-field="length_m"]')).toHaveText('10');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);

    // The duplicate is now the active row; Ctrl+D duplicates it again
    // instead of opening the browser's bookmark dialog.
    await expect(page.locator(`[role="row"][data-id] [role="gridcell"]:focus`)).toHaveCount(1);
    await page.evaluate(() => {
      window.addEventListener('keydown', (event) => {
        if (event.key === 'd') {
          setTimeout(() => {
            (window as unknown as { lastDuplicatePrevented?: boolean }).lastDuplicatePrevented = event.defaultPrevented;
          });
        }
      });
    });
    await page.keyboard.press('Control+d');
    await expect(page.locator('[role="row"][data-id]').filter({ hasText: 'Keyboard Focus Beet B 3' })).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { lastDuplicatePrevented?: boolean }).lastDuplicatePrevented)).toBe(true);
  });

  test('"Mehrere Beete anlegen" creates a name series in one step', async ({ page, request }) => {
    await loginWithFreshProject(page, request, 'fields-bed-bulk');
    await createFieldsBedsFixture(page);
    await page.goto('/app/fields-beds');

    const fieldRow = page.locator('[role="row"][data-id]').filter({ hasText: 'Keyboard Focus Parzelle' }).first();
    await fieldRow.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Mehrere Beete anlegen' }).click();

    const dialog = page.getByRole('dialog', { name: 'Mehrere Beete anlegen in Keyboard Focus Parzelle' });
    await expect(dialog).toBeVisible();
    // The field has no dimensions: no orientation choice, the last bed's size.
    await expect(dialog.getByRole('textbox', { name: 'Länge (m)' })).toBeFocused();
    await expect(dialog.getByRole('textbox', { name: 'Länge (m)' })).toHaveValue('10');
    await expect(dialog.getByRole('textbox', { name: 'Breite (m)', exact: true })).toHaveValue('1');
    await expect(dialog.getByRole('radio')).toHaveCount(0);
    await expect(dialog.getByLabel('Name des ersten Beets')).toHaveValue('Keyboard Focus Beet D 2');

    await dialog.getByRole('spinbutton', { name: 'Anzahl Beete' }).fill('6');
    await dialog.getByLabel('Name des ersten Beets').fill('R 1');
    await expect(dialog.getByRole('list', { name: 'Namen der neuen Beete' })).toContainText('R 6');
    await expect(dialog.getByText('6 Beete, je 10 m², gesamt 60 m²')).toBeVisible();

    await dialog.getByRole('button', { name: '6 Beete anlegen' }).click();
    await expect(dialog).not.toBeVisible();
    for (const name of ['R 1', 'R 3', 'R 6']) {
      await expect(page.locator('[role="row"][data-id]').filter({ hasText: name })).toHaveCount(1);
    }
  });

  test('cancels rejected hierarchy bed edits with Escape after blur or Discard changes (#2499)', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, 'fields-rejected-escape-2499');
    const fixture = await createFieldsBedsFixture(page);

    let bedPutCount = 0;
    page.on('request', (sent) => {
      if (new URL(sent.url()).pathname === `/api/beds/${fixture.bedB.id}/` && sent.method() === 'PUT') {
        bedPutCount += 1;
      }
    });

    await page.goto('/app/fields-beds');
    const bedRow = page.locator(`[role="row"][data-id="${fixture.bedB.id}"]`);
    const nameCell = bedRow.locator('[data-field="name"]');
    const heading = page.getByRole('heading', { level: 1 });
    const duplicateAlert = page.getByRole('alert').filter({
      hasText: 'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.',
    });
    const discardButton = page.getByTestId('grid-edit-discard-changes');

    // 1. Duplicate bed name rejection -> click blank space -> Escape cancels and clears error.
    await nameCell.dblclick();
    const nameInput = nameCell.locator('input');
    await expect(nameInput).toBeFocused();
    await nameInput.fill('Keyboard Focus Beet A');
    await nameInput.press('Enter');

    await expect(duplicateAlert).toBeVisible();
    await expect(discardButton).toBeVisible();
    await expect(nameCell).toHaveClass(/ofp-cell-save-error/);
    await expect(nameCell).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');

    // Click outside the table: draft and error stay visible so the user can fix or discard.
    await heading.click();
    await expect(bedRow).toHaveClass(/MuiDataGrid-row--editing/);
    await expect(nameCell.locator('input')).toHaveValue('Keyboard Focus Beet A');
    await expect(duplicateAlert).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(bedRow).not.toHaveClass(/MuiDataGrid-row--editing/);
    await expect(nameCell).toContainText('Keyboard Focus Beet B');
    await expect(duplicateAlert).toHaveCount(0);
    await expect(discardButton).toHaveCount(0);
    expect(bedPutCount).toBe(0);

    // 2. Discard changes button cancels without triggering a save.
    await nameCell.dblclick();
    await nameCell.locator('input').fill('Keyboard Focus Beet A');
    await nameCell.locator('input').press('Enter');
    await expect(discardButton).toBeVisible();

    await discardButton.click();
    await expect(bedRow).not.toHaveClass(/MuiDataGrid-row--editing/);
    await expect(nameCell).toContainText('Keyboard Focus Beet B');
    await expect(duplicateAlert).toHaveCount(0);
    expect(bedPutCount).toBe(0);

    // 3. Correcting the rejected name and clicking outside commits cleanly.
    await nameCell.dblclick();
    await nameCell.locator('input').fill('Keyboard Focus Beet A');
    await nameCell.locator('input').press('Enter');
    await expect(duplicateAlert).toBeVisible();

    await nameCell.locator('input').fill('Keyboard Focus Beet B korrigiert');
    const validSave = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `/api/beds/${fixture.bedB.id}/` && response.request().method() === 'PUT',
    );
    await heading.click();
    expect((await validSave).status()).toBe(200);

    await expect(bedRow).not.toHaveClass(/MuiDataGrid-row--editing/);
    await expect(duplicateAlert).toHaveCount(0);
    await expect(nameCell).toContainText('Keyboard Focus Beet B korrigiert');
    expect(errors.filter((message) => !message.includes('Row update error:'))).toEqual([]);
  });

  test('reaches the error alert Discard changes button with Tab and Shift+Tab on a rejected hierarchy edit (#2844)', async ({ page, request }) => {
    const errors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithFreshProject(page, request, 'fields-rejected-tab-alert-2844');
    const fixture = await createFieldsBedsFixture(page);

    let bedPutCount = 0;
    page.on('request', (sent) => {
      if (new URL(sent.url()).pathname === `/api/beds/${fixture.bedB.id}/` && sent.method() === 'PUT') {
        bedPutCount += 1;
      }
    });

    await page.goto('/app/fields-beds');
    const bedRow = page.locator(`[role="row"][data-id="${fixture.bedB.id}"]`);
    const nameCell = bedRow.locator('[data-field="name"]');
    const duplicateAlert = page.getByRole('alert').filter({
      hasText: 'Ein Beet mit diesem Namen existiert in dieser Parzelle bereits.',
    });
    const discardButton = page.getByTestId('grid-edit-discard-changes');

    await nameCell.dblclick();
    const nameInput = nameCell.locator('input');
    await expect(nameInput).toBeFocused();
    await nameInput.fill('Keyboard Focus Beet A');
    await nameInput.press('Enter');

    await expect(duplicateAlert).toBeVisible();
    await expect(discardButton).toBeVisible();
    expect(bedPutCount).toBe(0);

    // Tab through the remaining cells of the row to notes, then once more -> focus on Discard changes.
    await page.keyboard.press('Tab');
    await expect(bedRow.locator('[data-field="length_m"] input')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(bedRow.locator('[data-field="width_m"] input')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect.poll(() => readFocusedGridCell(page)).toMatchObject({ field: 'notes', rowId: String(fixture.bedB.id) });
    await page.keyboard.press('Tab');

    await expect(discardButton).toBeFocused();
    await expect(bedRow).toHaveClass(/MuiDataGrid-row--editing/);
    await expect(nameCell.locator('input')).toHaveValue('Keyboard Focus Beet A');
    expect(bedPutCount).toBe(0);

    // Shift+Tab from the first cell (name) also moves focus to Discard changes without saving.
    await nameCell.locator('input').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(discardButton).toBeFocused();
    await expect(bedRow).toHaveClass(/MuiDataGrid-row--editing/);
    expect(bedPutCount).toBe(0);

    // Enter on Discard changes cancels cleanly and restores the original name.
    await page.keyboard.press('Enter');
    await expect(bedRow).not.toHaveClass(/MuiDataGrid-row--editing/);
    await expect(duplicateAlert).toHaveCount(0);
    await expect(nameCell).toContainText('Keyboard Focus Beet B');
    expect(bedPutCount).toBe(0);
    expect(errors.filter((message) => !message.includes('Row update error:'))).toEqual([]);
  });
});
