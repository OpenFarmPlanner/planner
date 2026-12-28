import { expect, test } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject } from './utils';

test('keeps the original perennial visible and edits its removal date in the planting season', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'perennial-plan-occupancy', {
    demoProject: true, loginAsAdmin: true, demoYear: 2026,
  });

  await page.goto('/app/planting-plans');
  const search = page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' });
  const rows = page.locator('[role="row"][data-id]');
  await search.fill('Rhabarber');
  const rhubarb = rows.filter({ hasText: 'Rhabarber' });
  await expect(rhubarb.getByRole('button', { name: 'Läuft weiter aus Saison 2024. Planungsdaten schreibgeschützt, Notizen und Fotos bearbeitbar.' })).toBeVisible();
  const planId = await rhubarb.getAttribute('data-id');
  await expect(page.getByRole('columnheader', { name: 'Saisonstatus' })).toHaveCount(0);

  await search.fill('');
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('group', { name: 'Belegung' })
    .getByRole('button', { name: 'Weiterlaufende Kulturen' }).click();
  await page.keyboard.press('Escape');
  await expect(rows.filter({ hasText: 'Knoblauch' }).first()).toBeVisible();
  await expect(rhubarb).toBeVisible();
  await expect(rows.filter({ hasText: 'Tomate' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Saisonstatus' }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('columnheader', { name: 'Saisonstatus' })).toHaveCount(1);

  await page.goto('/app/gantt-chart?view=field');
  await page.getByRole('textbox', { name: 'Suche nach Kultur, Beet, Parzelle oder Standort…' }).fill('Rhabarber');
  const bar = page.getByTestId(`task-plan-${planId}-occupancy`);
  await expect(bar).toHaveAttribute('aria-label', /Rhabarber.*Läuft weiter aus Saison 2024/);
  await expect(page.getByTestId(`task-plan-${planId}-harvest`)).toHaveCount(0);
  await bar.hover();
  await expect(page.getByText('Räumungsdatum: 12.3.2030', { exact: true })).toBeVisible();

  await page.goto(`/app/planting-plans/${planId}`);
  await expect(page.getByText('Standzeit und Räumung', { exact: true })).toBeVisible();
  await expect(page.getByText('6 Jahre', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Räumungsdatum ändern' })).toHaveCount(0);
  await page.getByRole('button', { name: 'In ursprünglicher Saison öffnen' }).click();
  await expect(page.getByRole('button', { name: 'Aktive Saison wechseln' })).toContainText('2024');
  await expect(page).toHaveURL(new RegExp(`/planting-plans/${planId}$`));
  await page.getByRole('button', { name: 'Räumungsdatum ändern' }).click();
  await page.getByLabel('Räumungsdatum', { exact: true }).fill('2029-03-16');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText(/16\.0?3\.2029/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/16\.0?3\.2029/)).toBeVisible();
});

test('shows the localized reason when the table rejects a perennial planting date (#2471)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'perennial-save-rejection', { loginAsAdmin: true });
  const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
  const withProject = (data: Record<string, unknown>) => ({ ...data, project: projectId });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', withProject({
    start_date: '2026-01-01', end_date: '2026-12-31',
  }));
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', withProject({ name: 'Räumungshof' }));
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', withProject({
    name: 'Räumungsfeld', location: location.id,
  }));
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', withProject({
    name: 'Räumungsbeet', field: field.id, area_sqm: 20,
  }));
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', withProject({
    name: 'Räumungsspargel', life_cycle: 'perennial', standing_time_years: 8,
  }));
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', withProject({
    bed: bed.id, crop: crop.id, season: season.id,
    planting_date: '2026-04-01', clearing_date: '2026-04-15', area_usage_sqm: 2,
  }));
  const incidents: string[] = [];
  page.on('request', sent => {
    if (new URL(sent.url()).pathname.endsWith('/api/client-errors/application/')) incidents.push(sent.url());
  });

  await page.goto('/app/planting-plans');
  await page.getByRole('button', { name: /^Terminansicht / }).click();
  await page.getByRole('menuitemradio', { name: 'Geplant', exact: true }).click();
  const cell = page.locator(`[role="row"][data-id="${plan.id}"] [data-field="planting_date"]`);
  await expect(cell).toHaveText('1.4.2026');
  await cell.dblclick();
  const input = cell.getByRole('textbox');
  await expect(input).toBeFocused();
  await input.fill('01.05.2026');
  const rejected = page.waitForResponse(response =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await input.press('Enter');
  expect((await rejected).status()).toBe(400);

  await expect(page.getByRole('alert').filter({
    hasText: 'Räumungsdatum: Gib ein Datum ab dem Pflanztermin ein.',
  })).toBeVisible();
  await expect(page.getByText('Ein unerwarteter Fehler ist aufgetreten')).toHaveCount(0);
  await expect(page.getByText('Speichern fehlgeschlagen.')).toHaveCount(0);
  expect(incidents).toEqual([]);
});

test('cancels rejected planting-plan edits with Escape after blur or Discard changes, and keeps nested popup Escape ownership (#2499)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'planting-plan-escape-cancel-2499', { loginAsAdmin: true });
  const projectId = Number(await page.evaluate(() => window.localStorage.getItem('activeProjectId')));
  const withProject = (data: Record<string, unknown>) => ({ ...data, project: projectId });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', withProject({
    start_date: '2026-01-01', end_date: '2026-12-31',
  }));
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', withProject({ name: 'Escape-Hof' }));
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', withProject({
    name: 'Escape-Feld', location: location.id,
  }));
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', withProject({
    name: 'Escape-Beet', field: field.id, area_sqm: 20,
  }));
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', withProject({
    name: 'Escape-Spargel', life_cycle: 'perennial', standing_time_years: 8,
  }));
  const plan = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', withProject({
    bed: bed.id, crop: crop.id, season: season.id,
    planting_date: '2026-04-01', clearing_date: '2026-04-15', area_usage_sqm: 2,
  }));

  let putCount = 0;
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname === `/api/planting-plans/${plan.id}/` && sent.method() === 'PUT') {
      putCount += 1;
    }
  });

  await page.goto('/app/planting-plans');
  await page.getByRole('button', { name: /^Terminansicht / }).click();
  await page.getByRole('menuitemradio', { name: 'Geplant', exact: true }).click();

  const row = page.locator(`[role="row"][data-id="${plan.id}"]`);
  const plantingCell = row.locator('[data-field="planting_date"]');
  const blankPageHeading = page.getByRole('heading', { level: 1 });
  const errorAlert = page.getByRole('alert').filter({
    hasText: 'Räumungsdatum: Gib ein Datum ab dem Pflanztermin ein.',
  });
  const discardButton = page.getByTestId('grid-edit-discard-changes');

  // 1. Exact reported sequence: reject -> click blank space -> Escape cancels without another PUT.
  await expect(plantingCell).toHaveText('1.4.2026');
  await plantingCell.dblclick();
  const dateInput = plantingCell.getByRole('textbox');
  await expect(dateInput).toBeFocused();
  await dateInput.fill('01.05.2026');
  const firstReject = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await dateInput.press('Enter');
  expect((await firstReject).status()).toBe(400);
  await expect(errorAlert).toBeVisible();
  await expect(discardButton).toBeVisible();

  // Clicking blank space outside the table must retain the unsaved draft and error feedback.
  const clickAwayReject = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await blankPageHeading.click();
  expect((await clickAwayReject).status()).toBe(400);
  await expect(row).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(plantingCell.getByRole('textbox')).toHaveValue('01.05.2026');
  await expect(errorAlert).toBeVisible();
  const putsBeforeEscape = putCount;

  // Pressing Escape after focus has left the row cancels the edit without another save attempt.
  await page.keyboard.press('Escape');
  await expect(row).not.toHaveClass(/MuiDataGrid-row--editing/);
  await expect(plantingCell).toHaveText('1.4.2026');
  await expect(errorAlert).toHaveCount(0);
  await expect(discardButton).toHaveCount(0);
  expect(putCount).toBe(putsBeforeEscape);

  // 2. Discard changes button via keyboard/click performs the same cancellation without extra PUT.
  await plantingCell.dblclick();
  await plantingCell.getByRole('textbox').fill('02.05.2026');
  const secondReject = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await plantingCell.getByRole('textbox').press('Enter');
  expect((await secondReject).status()).toBe(400);
  await expect(discardButton).toBeVisible();
  const putsBeforeDiscard = putCount;

  await discardButton.click();
  await expect(row).not.toHaveClass(/MuiDataGrid-row--editing/);
  await expect(plantingCell).toHaveText('1.4.2026');
  await expect(errorAlert).toHaveCount(0);
  expect(putCount).toBe(putsBeforeDiscard);

  // 3. Nested popup & unrelated editor Escape ownership: open menu gets Escape first.
  await plantingCell.dblclick();
  await plantingCell.getByRole('textbox').fill('03.05.2026');
  const thirdReject = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await plantingCell.getByRole('textbox').press('Enter');
  expect((await thirdReject).status()).toBe(400);
  await expect(errorAlert).toBeVisible();

  // Open the Date Mode menu: first Escape closes only the menu, leaving the row edit active.
  await page.getByRole('button', { name: /^Terminansicht / }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(row).toHaveClass(/MuiDataGrid-row--editing/);
  await expect(errorAlert).toBeVisible();

  // Focus an unrelated search input: Escape there does not cancel the edited row.
  const search = page.getByRole('searchbox', { name: 'Anbaupläne durchsuchen' });
  await search.click();
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(row).toHaveClass(/MuiDataGrid-row--editing/);

  // Clicking blank space and pressing Escape cancels the edit now that no popup/unrelated editor owns Escape.
  await blankPageHeading.click();
  await page.keyboard.press('Escape');
  await expect(row).not.toHaveClass(/MuiDataGrid-row--editing/);
  await expect(plantingCell).toHaveText('1.4.2026');

  // 4. Identifiable field error highlights the offending cell, keeps accessible invalid state,
  //    and clears cleanly when corrected and committed via valid click-away.
  await plantingCell.dblclick();
  const outOfSeasonInput = plantingCell.getByRole('textbox');
  await expect(outOfSeasonInput).toBeFocused();
  await outOfSeasonInput.fill('01.04.2025');
  const dateReject = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await outOfSeasonInput.press('Enter');
  expect((await dateReject).status()).toBe(400);

  await expect(plantingCell).toHaveClass(/ofp-cell-save-error/);
  await expect(plantingCell).toHaveAttribute('aria-invalid', 'true');
  await expect(outOfSeasonInput).toHaveAttribute('aria-invalid', 'true');
  const describedBy = await outOfSeasonInput.getAttribute('aria-describedby');
  expect(describedBy).toBeTruthy();
  await expect(page.locator(`#${describedBy!}`)).toBeVisible();

  await outOfSeasonInput.fill('03.04.2026');
  const validSave = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/planting-plans/${plan.id}/` && response.request().method() === 'PUT',
  );
  await blankPageHeading.click();
  expect((await validSave).status()).toBe(200);

  await expect(row).not.toHaveClass(/MuiDataGrid-row--editing/);
  await expect(plantingCell).not.toHaveClass(/ofp-cell-save-error/);
  await expect(page.getByTestId('grid-edit-discard-changes')).toHaveCount(0);
  await expect(plantingCell).toHaveText('3.4.2026');
});
