import { expect, test, type Locator } from '@playwright/test';
import { apiRequest, expectNoHorizontalPageOverflow, loginWithDeterministicProject, resetE2EScenario } from './utils';

test.use({ hasTouch: true });

async function setMonthWindow(group: Locator, start: number, end: number) {
  await group.getByRole('button', { name: /^Hinzufügen ·/ }).click();
  const row = group.getByTestId('timing-window-row').last();
  await row.getByLabel('Von: Monatsdrittel', { exact: true }).selectOption('early');
  await row.getByLabel('Von: Monat', { exact: true }).selectOption(String(start));
  await row.getByLabel('Bis: Monatsdrittel', { exact: true }).selectOption('late');
  await row.getByLabel('Bis: Monat', { exact: true }).selectOption(String(end));
}

test('annual harvest reference remains separate from the plan on a narrow phone', async ({ page, request }, info) => {
  test.setTimeout(75_000);
  await page.setViewportSize({ width: 375, height: 812 });
  const scenario = `annual-harvest-reference-${info.workerIndex}`;
  try {
    await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true, languageCode: 'de' });
    const create = (path: string, data: Record<string, unknown>) => apiRequest<{ id: number }>(page, 'POST', path, data);
    const crop = await create('/crops/', {
      name: 'Synthetic annual harvest', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
    });
    const cropEditor = `/app/crops?cropId=${crop.id}&action=edit`;
    await page.goto(cropEditor);
    const dialog = page.getByRole('dialog', { name: 'Kultur bearbeiten' });
    const harvest = dialog.getByRole('group', { name: 'Erntefenster' });
    const cropSave = dialog.getByRole('button', { name: 'Speichern', exact: true });
    await dialog.getByRole('button', { name: 'Saisonale Zeiträume', exact: true }).click();
    await setMonthWindow(dialog.getByRole('group', { name: 'Direktsaatfenster' }), 3, 5);
    await setMonthWindow(harvest, 7, 9);
    await harvest.getByRole('button', { name: /^Hinzufügen ·/ }).tap();
    const weeks = harvest.getByTestId('timing-window-row').last();
    await weeks.getByRole('button', { name: 'KW', exact: true }).press('Enter');
    await weeks.getByLabel('Von: Kalenderwoche').selectOption('50');
    await weeks.getByLabel('Bis: Kalenderwoche').selectOption('2');
    await expect(weeks.getByText('Über den Jahreswechsel')).toBeVisible();
    await cropSave.click();
    await expect(dialog).toBeHidden();

    await page.goto(`/app/crops?cropId=${crop.id}`);
    await expect(page.getByRole('heading', { name: 'Saisonale Zeiträume', exact: true })).toBeVisible();
    await expect(page.getByTestId('timing-window-lane-harvest').getByText('Ernte', { exact: true })).toBeVisible();
    await expect(page.getByTestId('timing-window-lane-computed-harvest')).toHaveCount(0);
    // Direct sowing violet, harvest green, also for both pieces of KW 50 bis 2.
    const segments = (kind: string) => page.getByTestId(`timing-window-lane-${kind}`).getByTestId('timing-window-segment');
    await expect(segments('direct_sowing')).toHaveCSS('background-color', 'rgb(142, 68, 173)');
    await expect(segments('harvest')).toHaveCount(3);
    for (const segment of await segments('harvest').all()) {
      await expect(segment).toHaveCSS('background-color', 'rgb(46, 125, 50)');
    }
    await expectNoHorizontalPageOverflow(page);
    await page.goto(cropEditor);
    await expect(harvest.getByTestId('timing-window-row')).toHaveCount(2);
    const editWeeks = weeks.getByRole('button', { name: /Bearbeiten · Erntefenster 2 · KW 50 bis 2/ });
    await editWeeks.tap();
    await expect(weeks.getByLabel('Von: Kalenderwoche')).toHaveValue('50');
    await weeks.getByLabel('Von: Kalenderwoche').selectOption('47');
    await weeks.getByRole('button', { name: 'Fertig' }).press('Enter');
    await expect(weeks.getByRole('button', { name: /Bearbeiten · Erntefenster 2 · KW 47 bis 2/ })).toBeFocused();
    await dialog.getByRole('button', { name: 'Abbrechen', exact: true }).click();
    await page.getByRole('button', { name: 'Verwerfen', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.goto(cropEditor);
    await expect(editWeeks).toBeVisible();
    await weeks.getByRole('button', { name: /^Zeitraum entfernen ·/ }).click();
    await cropSave.click();
    await expect(dialog).toBeHidden();
    expect(await apiRequest(page, 'GET', `/crops/${crop.id}/`)).toMatchObject({
      growth_duration_days: null, harvest_duration_days: null,
      timing_windows: [{ kind: 'direct_sowing' }, { kind: 'harvest', start_month: 7, end_month: 9 }],
    });

    const year = new Date().getFullYear();
    const season = await create('/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
    const location = await create('/locations/', { name: 'Synthetic site' });
    const field = await create('/fields/', { name: 'Synthetic field', location: location.id });
    const bed = await create('/beds/', { name: 'Synthetic bed', field: field.id, area_sqm: 12 });
    const plan = await create('/planting-plans/', {
      crop: crop.id, bed: bed.id, season: season.id, planting_date: `${year}-04-10`,
      cultivation_type: 'direct_sowing', area_usage_sqm: 2,
    });
    expect(plan).toMatchObject({ harvest_date: null, harvest_end_date: null });
    await page.evaluate(id => localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id)), season.id);
    await page.goto(`/app/planting-plans/${plan.id}`);
    const edit = page.getByRole('button', { name: 'Erntetermine bearbeiten' });
    await edit.tap();
    const start = page.getByLabel('Erntebeginn', { exact: true });
    const end = page.getByLabel('Ernteende', { exact: true });
    await expect(start).toHaveValue('');
    await start.fill(`${year}-08-15`);
    await end.fill(`${year}-09-01`);
    const save = page.waitForResponse(response => response.url().includes(`/api/planting-plans/${plan.id}/`)
      && response.request().method() === 'PATCH', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Speichern', exact: true }).click();
    const response = await save;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      harvest_date: `${year}-08-15`, harvest_end_date: `${year}-09-01`,
      harvest_date_is_explicit: true, harvest_end_date_is_explicit: true,
    });
    // The harvest task of the plan follows without reloading the page (#3455).
    await expect(page.getByRole('listitem').filter({ hasText: 'Ernte beginnen' })).toContainText(`15.8.${year}`);
    await page.reload();
    const plannedDates = page.getByRole('heading', { name: 'Erntetermine', exact: true }).locator('..');
    await expect(plannedDates).toContainText(`15.8.${year}`);
    await expect(plannedDates).toContainText(`1.9.${year}`);
    await edit.click();
    await expect(start).toHaveValue(`${year}-08-15`);
    await expect(end).toHaveValue(`${year}-09-01`);
    await start.press('Escape');
    await expect(edit).toBeFocused();
    await expectNoHorizontalPageOverflow(page);
  } finally {
    await resetE2EScenario(request, scenario);
  }
});
