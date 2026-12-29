import { expect, test } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, resetE2EScenario } from './utils';

test.use({ hasTouch: true });

interface TimingWindowFinding {
  kind: string;
  date: string;
  environment: string | null;
}

test('tunnel windows guide plans in a tunnel parcel and narrow the sowing-month filter', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 375, height: 812 });
  const scenario = `environment-timing-windows-${info.workerIndex}`;
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
    const create = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const crop = await create('/crops/', {
      name: 'Synthetic tunnel lettuce', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
      timing_windows: [{
        kind: 'direct_sowing', unit: 'decade', start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late',
        start_week: null, end_week: null,
      }],
    });

    // Add a tunnel window to the general one, with the keyboard on a phone.
    await page.goto(`/app/crops?cropId=${crop.id}&action=edit`);
    const dialog = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
    const group = dialog.getByRole('group', { name: 'Direktsaatfenster' });
    await group.getByRole('button', { name: /^Hinzufügen ·/ }).tap();
    const row = group.getByTestId('timing-window-row').last();
    await expect(row.getByLabel('Anbauumgebung', { exact: true })).toHaveValue('');
    await row.getByLabel('Anbauumgebung', { exact: true }).selectOption('polytunnel');
    await row.getByLabel('Von: Monatsdrittel', { exact: true }).selectOption('early');
    await row.getByLabel('Von: Monat', { exact: true }).selectOption('2');
    await row.getByLabel('Bis: Monatsdrittel', { exact: true }).selectOption('late');
    await row.getByLabel('Bis: Monat', { exact: true }).selectOption('3');
    await expectNoHorizontalPageOverflow(page);
    await page.screenshot({ path: info.outputPath('environment-editor-375.png'), animations: 'disabled' });
    await row.getByRole('button', { name: 'Fertig' }).press('Enter');
    await expect(group.getByRole('button', { name: /Bearbeiten · Direktsaatfenster 2 · Folientunnel: Februar bis März/ }))
      .toBeFocused();
    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await apiRequest(page, 'GET', `/crops/${crop.id}/`)).toMatchObject({
      timing_windows: [
        { kind: 'direct_sowing', start_month: 4, environment: null },
        { kind: 'direct_sowing', start_month: 2, environment: 'polytunnel' },
      ],
    });

    // The details list each environment on its own line, general first.
    await page.goto(`/app/crops?cropId=${crop.id}`);
    await expect(page.getByText('April bis Mai', { exact: true })).toBeVisible();
    await expect(page.getByText('Folientunnel: Februar bis März', { exact: true })).toBeVisible();
    await expectNoHorizontalPageOverflow(page);

    // A plan in a tunnel parcel is checked against the tunnel window; moving
    // the parcel to the open field changes the hint, never the date.
    const year = new Date().getFullYear();
    const season = await create('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const location = await create('/locations/', { name: 'Synthetic site' });
    const field = await create('/fields/', {
      name: 'Synthetic tunnel', location: location.id, cultivation_environment: 'polytunnel',
    });
    const bed = await create('/beds/', { name: 'Synthetic bed', field: field.id, area_sqm: 12 });
    const plan = await apiRequest<{ id: number; timing_window_findings: TimingWindowFinding[] }>(page, 'POST', '/planting-plans/', {
      crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-03-10`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 2,
    });
    expect(plan.timing_window_findings).toEqual([]);
    await apiRequest(page, 'PATCH', `/fields/${field.id}/`, { cultivation_environment: 'open_field' });
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
      planting_date: `${year}-03-10`,
      timing_window_findings: [{ kind: 'direct_sowing', date: `${year}-03-10`, environment: null }],
    });

    // The sowing-month filter narrowed to an environment uses the same windows.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app/crops');
    const list = page.getByRole('listbox', { name: 'Kulturen', exact: true });
    const option = list.getByRole('option', { name: /^Synthetic tunnel lettuce/ });
    await expect(option).toBeVisible();
    // The open popover hides the list from the accessibility tree; close it to read the list.
    const filterButton = page.getByRole('button', { name: 'Erweiterte Filter öffnen', exact: true });
    const choose = async (filter: string, value: string) => {
      await filterButton.click();
      await page.getByRole('combobox', { name: filter }).click();
      await page.getByRole('option', { name: value, exact: true }).click();
      await page.keyboard.press('Escape');
      await expect(filterButton).toHaveAttribute('aria-expanded', 'false');
    };
    await filterButton.click();
    await expect(page.getByRole('combobox', { name: 'Aussaat möglich im Monat' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Anbauumgebung' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await choose('Aussaat möglich im Monat', 'Februar');
    await expect(option).toBeVisible();
    await choose('Anbauumgebung', 'Freiland');
    await expect(option).toHaveCount(0);
    await choose('Anbauumgebung', 'Folientunnel');
    await expect(option).toBeVisible();
  } finally {
    await resetE2EScenario(request, scenario);
  }
});

test.describe('orange advisory timing-window warnings (#2504)', () => {
  test.use({ hasTouch: false });

  test('shows orange advisory warnings across table, dialog, and mobile cards without blocking saves when parcel environment changes (#2504)', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const scenario = `env-timing-warnings-2504-${info.workerIndex}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
    const create = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const year = new Date().getFullYear();
    const season = await create('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const location = await create('/locations/', { name: 'Standort Warnung' });
    const parcel = await create('/fields/', {
      name: 'Parzelle Test', location: location.id, length_m: 10, width_m: 5, cultivation_environment: 'polytunnel',
    });
    const bed = await create('/beds/', { name: 'Beet 1', field: parcel.id, length_m: 4, width_m: 1 });
    const crop = await create('/crops/', {
      name: 'Kopfsalat Warnung',
      life_cycle: 'annual',
      cultivation_types: ['direct_sowing'],
      timing_windows: [
        { kind: 'direct_sowing', unit: 'decade', start_month: 4, start_decade: 'early', end_month: 5, end_decade: 'late', start_week: null, end_week: null, environment: null },
        { kind: 'direct_sowing', unit: 'decade', start_month: 2, start_decade: 'early', end_month: 3, end_decade: 'late', start_week: null, end_week: null, environment: 'polytunnel' },
        { kind: 'direct_sowing', unit: 'decade', start_month: 5, start_decade: 'early', end_month: 6, end_decade: 'late', start_week: null, end_week: null, environment: 'open_field' },
      ],
    });
    const tunnelOnlyCrop = await create('/crops/', {
      name: 'Nur Tunnel Kultur',
      life_cycle: 'annual',
      cultivation_types: ['direct_sowing'],
      timing_windows: [
        { kind: 'direct_sowing', unit: 'decade', start_month: 2, start_decade: 'early', end_month: 3, end_decade: 'late', start_week: null, end_week: null, environment: 'polytunnel' },
      ],
    });

    const plan = await create('/planting-plans/', {
      crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-03-10`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 2,
    });
    const tunnelOnlyPlan = await create('/planting-plans/', {
      crop: tunnelOnlyCrop.id, bed: bed.id, season: season.id, planting_date: `${year}-03-10`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 1,
    });

    // Valid for polytunnel: no outside-window warning on the date cell.
    await page.goto('/app/planting-plans');
    const planRow = page.locator(`[role="row"][data-id="${plan.id}"]`);
    await expect(planRow).toBeVisible();
    await expect(planRow.getByTestId('timing-window-warning-icon')).toHaveCount(0);

    // Switch parcel to Open field -> saved dates stay unchanged, orange warning names Open field window,
    // and the tunnel-only crop gets no speculative warning.
    await apiRequest(page, 'PATCH', `/fields/${parcel.id}/`, { cultivation_environment: 'open_field' });
    await page.reload();
    await expect(planRow).toBeVisible();
    const sowingDateCell = planRow.locator('[data-field="sowing_date"]');
    await expect(sowingDateCell).toContainText(new RegExp(`10\\.0?3\\.${year}`));
    await expect(sowingDateCell.getByTestId('timing-window-date')).toHaveAttribute('data-severity', 'warning');
    await expect(sowingDateCell.getByTestId('timing-window-warning-icon')).toHaveClass(/MuiSvgIcon-colorWarning/);
    await sowingDateCell.click();
    await expect(page.getByRole('tooltip').filter({ hasText: 'Freiland: Mai bis Juni' })).toBeVisible();

    const tunnelOnlyRow = page.locator(`[role="row"][data-id="${tunnelOnlyPlan.id}"]`);
    await expect(tunnelOnlyRow.getByTestId('timing-window-warning-icon')).toHaveCount(0);

    // Clear parcel environment -> falls back to General window (April to May, no environment prefix).
    await apiRequest(page, 'PATCH', `/fields/${parcel.id}/`, { cultivation_environment: null });
    await page.reload();
    await expect(planRow).toBeVisible();
    await planRow.locator('[data-field="sowing_date"]').click();
    await expect(page.getByRole('tooltip').filter({ hasText: '(April bis Mai)' })).toBeVisible();

    // Switch back to Open field and check compact mobile card, expanded warning, landscape, and non-blocking dialog save.
    await apiRequest(page, 'PATCH', `/fields/${parcel.id}/`, { cultivation_environment: 'open_field' });
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/app/planting-plans');
    const card = page.locator(`[data-mobile-card-id="${plan.id}"]`);
    await expect(card).toBeVisible();
    const mobileIcon = card.getByTestId('timing-window-icon');
    await expect(mobileIcon).toHaveAttribute('data-severity', 'warning');
    await expect(mobileIcon).toHaveClass(/MuiSvgIcon-colorWarning/);

    // Progressive disclosure: expanding card reveals the orange warning alert.
    await card.getByRole('button', { expanded: false }).first().click();
    const cardAlert = card.getByTestId('timing-window-alert');
    await expect(cardAlert).toBeVisible();
    await expect(cardAlert).toHaveClass(/MuiAlert-colorWarning/);
    await expect(cardAlert).toContainText('Freiland: Mai bis Juni');
    await expectNoHorizontalPageOverflow(page);

    // Phone landscape preserves compact mobile card presentation without overflow.
    await page.setViewportSize({ width: 800, height: 375 });
    await expect(card.getByTestId('timing-window-alert')).toBeVisible();
    await expectNoHorizontalPageOverflow(page);

    // Open mobile edit dialog -> orange warning alert is shown, saving still succeeds without confirmation.
    await page.setViewportSize({ width: 375, height: 800 });
    await card.getByRole('button', { name: /Aktionen/ }).click();
    await page.getByRole('menuitem', { name: 'Bearbeiten', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const dialogAlert = dialog.getByTestId('timing-window-alert');
    await expect(dialogAlert).toBeVisible();
    await expect(dialogAlert).toHaveClass(/MuiAlert-colorWarning/);
    await expect(dialogAlert).toContainText('Freiland: Mai bis Juni');

    await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
      planting_date: `${year}-03-10`,
    });
  } finally {
    await resetE2EScenario(request, scenario);
  }
  });
});

test('the recommended period is shown at the planned date being edited (#3209)', async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const scenario = `recommended-period-3209-${info.workerIndex}`;
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
    const create = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const year = new Date().getFullYear();
    const season = await create('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const location = await create('/locations/', { name: 'Standort Zeitraum' });
    const openField = await create('/fields/', { name: 'Freiland', location: location.id, cultivation_environment: 'open_field' });
    const tunnel = await create('/fields/', { name: 'Tunnel', location: location.id, cultivation_environment: 'polytunnel' });
    await create('/beds/', { name: 'Außenbeet', field: openField.id, area_sqm: 12 });
    const tunnelBed = await create('/beds/', { name: 'Tunnelbeet', field: tunnel.id, area_sqm: 12 });
    const decade = (kind: string, start: number, end: number, environment: string | null = null) => ({
      kind, unit: 'decade', start_month: start, start_decade: 'early', end_month: end, end_decade: 'late',
      start_week: null, end_week: null, environment,
    });
    const tomato = await create('/crops/', {
      name: 'Tomate Zeitraum', cultivation_types: ['pre_cultivation'], propagation_duration_days: 40,
      timing_windows: [
        decade('pre_cultivation', 2, 3), decade('planting', 5, 6), decade('planting', 3, 4, 'polytunnel'),
      ],
    });
    const bare = await create('/crops/', { name: 'Ohne Zeitraum', cultivation_types: ['direct_sowing'] });
    await create('/crops/', {
      name: 'Salat Zeitraum', cultivation_types: ['direct_sowing'],
      timing_windows: [decade('direct_sowing', 4, 5), decade('direct_sowing', 2, 3, 'polytunnel')],
    });
    const plan = await create('/planting-plans/', {
      crop: tomato.id, bed: tunnelBed.id, season: season.id, planting_date: `${year}-04-20`,
      cultivation_type: 'pre_cultivation', area_usage_sqm: 2,
    });
    const barePlan = await create('/planting-plans/', {
      crop: bare.id, bed: tunnelBed.id, season: season.id, planting_date: `${year}-04-20`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 2,
    });

    await page.goto('/app/planting-plans');
    const row = page.locator(`[role="row"][data-id="${plan.id}"]`);
    await row.locator('[data-field="sowing_date"]').dblclick();
    const sowing = row.locator('[data-field="sowing_date"] input[type="text"]');
    const planting = row.locator('[data-field="planting_date"] input[type="text"]');
    const hint = page.getByTestId('date-edit-hint');
    await expect(sowing).toBeFocused();
    await expect(sowing).toHaveAccessibleDescription('Empfohlen: Februar bis März');
    await expect(hint).toHaveText('Empfohlen: Februar bis März');
    const rowBox = await row.boundingBox();
    await sowing.press('Tab');
    await expect(planting).toBeFocused();
    await expect(planting).toHaveAccessibleDescription('Empfohlen: Folientunnel: März bis April');
    await expect(hint).toHaveText('Empfohlen: Folientunnel: März bis April');
    expect((await row.boundingBox())?.height).toBe(rowBox?.height);
    await planting.press('Escape');
    await expect(hint).toHaveCount(0);

    // Without a window the editor is unchanged.
    const bareCell = page.locator(`[role="row"][data-id="${barePlan.id}"] [data-field="sowing_date"]`);
    await bareCell.dblclick();
    await expect(bareCell.locator('input[type="text"]')).toBeFocused();
    await expect(hint).toHaveCount(0);
    await expect(bareCell.locator('input[type="text"]')).not.toHaveAttribute('aria-describedby');

    // A new row shows the period before any date, for the crop and bed as entered.
    await page.goto('/app/planting-plans');
    await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
    const newRow = page.locator('.MuiDataGrid-row--editing');
    await newRow.locator('[data-field="crop"] input').fill('Salat Zeitraum');
    await page.getByRole('option', { name: /^Salat Zeitraum/ }).click();
    const newSowing = newRow.locator('[data-field="sowing_date"] input[type="text"]');
    await newSowing.click();
    await expect(newSowing).toHaveValue('');
    await expect(hint).toHaveText('Empfohlen: April bis Mai');
    await newRow.locator('[data-field="bed"]').dblclick();
    await page.getByRole('option', { name: /^Tunnelbeet/ }).click();
    await newSowing.click();
    await expect(hint).toHaveText('Empfohlen: Folientunnel: Februar bis März');

    // On a phone the plan form carries the same text under each date field.
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/app/planting-plans');
    const card = page.locator(`[data-mobile-card-id="${plan.id}"]`);
    await card.getByRole('button', { name: /Aktionen/ }).click();
    await page.getByRole('menuitem', { name: 'Bearbeiten', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('textbox', { name: 'Aussaattermin' }))
      .toHaveAccessibleDescription('Empfohlen: Februar bis März');
    await expect(dialog.getByRole('textbox', { name: 'Pflanztermin' }))
      .toHaveAccessibleDescription(/^Empfohlen: Folientunnel: März bis April /);
    await dialog.getByRole('combobox', { name: 'Beet' }).click();
    await page.getByRole('option', { name: /Außenbeet/ }).click();
    await expect(dialog.getByText('Empfohlen: Mai bis Juni', { exact: true })).toBeVisible();
    await expectNoHorizontalPageOverflow(page);
  } finally {
    await resetE2EScenario(request, scenario);
  }
});
