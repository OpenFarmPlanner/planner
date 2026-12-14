import {
  expect,
  findPlantingPlan,
  getPlantingPlan,
  gotoAppPage,
  isMobileProject,
  loginToFixtureProject,
  test,
} from './fixtures';

// Entering a Pflanztermin through the real UI must store exactly that ISO
// date. This is where engines differ: Safari and Firefox parse and format
// dates differently from Chrome, and a date picker shifted by the time zone
// lands one day off. The fixture's Gurke (Arola) plan is planted on 10 May 2026.
const FIXTURE_PLANTING_DATE = '2026-05-10';

test('a Pflanztermin entered in the UI is stored as the same calendar day', async ({ page }, testInfo) => {
  await loginToFixtureProject(page, testInfo);
  const plan = await findPlantingPlan(page, FIXTURE_PLANTING_DATE);
  await gotoAppPage(page, '/app/planting-plans', 'Anbaupläne');

  if (!isMobileProject(testInfo)) {
    const mode = page.getByRole('button', { name: /^Terminansicht / });
    const selectMode = async (name: string) => {
      await mode.click();
      await page.getByRole('menuitemradio', { name, exact: true }).click();
    };
    await selectMode('Geplant');
    const row = page.locator(`[role="row"][data-id="${plan.id}"]`);
    const cell = row.locator('[data-field="planting_date"]');
    await expect(cell).toContainText('10.5.2026');
    await cell.dblclick();
    const input = cell.locator('input[type="text"]');
    await expect(input).toBeFocused();
    await input.fill('15.06.2026');
    await input.press('Enter');
    await expect(page.locator('.MuiDataGrid-row--editing')).toHaveCount(0);
    await expect(cell).toContainText('15.6.2026');
    await expect.poll(async () => (await getPlantingPlan(page, plan.id)).planting_date).toBe('2026-06-15');

    await selectMode('Tatsächlich');
    await expect(cell).toHaveText('—');
    await cell.dblclick();
    await expect(cell.getByRole('textbox', { name: 'Ist-Pflanztermin' })).toHaveValue('15.06.2026');
    await cell.locator('input[type="date"]').fill('2026-06-20');
    await expect(cell).toHaveText('20.6.2026');
    expect(await getPlantingPlan(page, plan.id)).toMatchObject({
      planting_date: '2026-06-15', actual_transplanting_date: '2026-06-20',
    });
    return;
  }

  const openEditDialog = async () => {
    await page.getByRole('button', { name: 'Aktionen für Anbauplan Gurke (Arola)' }).click();
    await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
    await expect(dialog).toBeVisible();
    return dialog;
  };

  // Typed text entry.
  let dialog = await openEditDialog();
  const plantingDate = dialog.getByRole('textbox', { name: 'Pflanztermin' });
  await expect(plantingDate).toHaveValue('10.05.2026');
  await plantingDate.fill('15.06.2026');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await getPlantingPlan(page, plan.id)).planting_date).toBe('2026-06-15');

  // The native date picker behind "Kalender öffnen" (each engine's own
  // input[type=date] value parsing).
  dialog = await openEditDialog();
  await expect(dialog.getByRole('textbox', { name: 'Pflanztermin' })).toHaveValue('15.06.2026');
  const nativePicker = dialog.getByRole('textbox', { name: 'Pflanztermin' })
    .locator('xpath=ancestor::div[contains(@class, "MuiFormControl-root")][1]/following-sibling::input[@type="date"][1]');
  await nativePicker.fill('2026-06-20');
  await expect(dialog.getByRole('textbox', { name: 'Pflanztermin' })).toHaveValue('20.06.2026');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await getPlantingPlan(page, plan.id)).planting_date).toBe('2026-06-20');
});

// Reopening a plan right after a save must show the acknowledged date even
// while the collection refresh is still on its way (#2017).
test.describe('reopening a saved plan before the refresh arrives', () => {
  // A service worker would answer the collection GET out of reach of page.route().
  test.use({ serviceWorkers: 'block' });

  test('a saved Pflanztermin is shown when the plan is reopened before the refresh arrives', async ({ page }, testInfo) => {
    test.skip(!isMobileProject(testInfo), 'The card list and its action menu are mobile-only.');
    await loginToFixtureProject(page, testInfo);
    const plan = await findPlantingPlan(page, FIXTURE_PLANTING_DATE);
    await gotoAppPage(page, '/app/planting-plans', 'Anbaupläne');

    let releaseRefresh: () => void = () => undefined;
    let markRefreshIntercepted: () => void = () => undefined;
    let holdRefresh = false;
    const refreshGate = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const refreshIntercepted = new Promise<void>((resolve) => { markRefreshIntercepted = resolve; });
    await page.route(/\/api\/planting-plans\/(\?.*)?$/, async (route) => {
      if (holdRefresh && route.request().method() === 'GET') {
        markRefreshIntercepted();
        await refreshGate;
      }
      await route.continue();
    });

    const actions = page.getByRole('button', { name: 'Aktionen für Anbauplan Gurke (Arola)' });
    const editDialog = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
    await actions.click();
    await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
    await editDialog.getByRole('textbox', { name: 'Pflanztermin' }).fill('15.06.2026');
    holdRefresh = true;
    await editDialog.getByRole('button', { name: 'Speichern', exact: true }).click();
    await expect(editDialog).toBeHidden();
    await expect.poll(async () => (await getPlantingPlan(page, plan.id)).planting_date).toBe('2026-06-15');

    // Menu opened and Edit chosen while the refresh is still pending.
    await actions.click();
    await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
    await expect(editDialog.getByRole('textbox', { name: 'Pflanztermin' })).toHaveValue('15.06.2026');
    await editDialog.getByRole('button', { name: 'Abbrechen' }).click();

    // Menu opened before the refresh arrives, Edit chosen after it.
    await refreshIntercepted;
    await actions.click();
    const refreshResponse = page.waitForResponse(
      (response) =>
        /\/api\/planting-plans\/(\?.*)?$/.test(response.url()) &&
        response.request().method() === 'GET',
    );
    holdRefresh = false;
    releaseRefresh();
    const completedRefresh = await refreshResponse;
    expect(completedRefresh.ok()).toBe(true);
    expect(await completedRefresh.finished()).toBeNull();
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    );
    await page.getByRole('menuitem', { name: /Bearbeiten/ }).click();
    await expect(editDialog.getByRole('textbox', { name: 'Pflanztermin' })).toHaveValue('15.06.2026');
  });
});
