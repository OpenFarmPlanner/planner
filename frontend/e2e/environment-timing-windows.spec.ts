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
