import {
  expect,
  expectNoBrokenValues,
  expectNoHorizontalPageOverflow,
  expectWithinViewport,
  FIXTURE_PROJECT_NAME,
  gotoAppPage,
  isMobileProject,
  loginToFixtureProject,
  test,
} from './fixtures';

test.describe('app shell', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    await loginToFixtureProject(page, testInfo);
  });

  test('logs in with the fixture project and its current season selected', async ({ page }, testInfo) => {
    const banner = page.getByRole('banner');
    await expect(banner.getByRole('heading', { name: 'Übersicht', level: 1 })).toBeVisible();

    const seasonButton = banner.getByRole('button', { name: 'Aktive Saison wechseln' });
    await expect(seasonButton).toHaveText(/2026/);

    if (isMobileProject(testInfo)) {
      // Mobile moves the project switcher out of the topbar into the overflow menu.
      await banner.getByRole('button', { name: 'Mehr' }).click();
      await expect(page.getByRole('menu').getByRole('menuitem', { name: /Aktives Projekt wechseln/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toBeHidden();
    } else {
      await expect(banner.getByRole('button', { name: 'Aktives Projekt wechseln' })).toContainText(FIXTURE_PROJECT_NAME);
    }

    // Both fixture seasons are selectable.
    await seasonButton.click();
    const seasonMenu = page.getByRole('menu');
    await expect(seasonMenu.getByRole('menuitem', { name: /2025/ })).toBeVisible();
    await expect(seasonMenu.getByRole('menuitem', { name: /2026/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(seasonMenu).toBeHidden();

    await expectNoHorizontalPageOverflow(page);
    await expectNoBrokenValues(page);
    // The dashboard now displays persisted tasks instead of deriving event dates.
    await expect(page.getByRole('heading', { name: 'Aufgaben', exact: true })).toBeVisible();
    for (const status of ['Offen', 'In Arbeit', 'Erledigt']) {
      await expect(page.getByRole('region', { name: status, exact: true })).toBeVisible();
    }
  });

  test('main navigation is reachable and navigates', async ({ page }, testInfo) => {
    if (isMobileProject(testInfo)) {
      await page.getByRole('banner').getByRole('button', { name: 'Menü öffnen' }).click();
    }
    // The navigation is a list of links; the app also renders a separate
    // single "Anbaupläne" link outside it, which is not under test here.
    const navigationLink = page.getByRole('list').getByRole('link', { name: 'Anbauplanung · Tabelle', exact: true })
      .locator('visible=true');
    await expect(navigationLink).toBeVisible();
    // The mobile drawer slides in; measure once it has arrived.
    await expect.poll(async () => (await navigationLink.boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
    await expectWithinViewport(page, navigationLink, 'Anbaupläne navigation link');
    await navigationLink.click();
    await expect(page).toHaveURL(/\/app\/planting-plans/);
    await expect(page.getByRole('banner').getByRole('heading', { name: 'Anbaupläne', level: 1 })).toBeVisible();
    await expectNoHorizontalPageOverflow(page);
  });

  test('planting-plan editors fit the viewport', async ({ page }, testInfo) => {
    await gotoAppPage(page, '/app/planting-plans', 'Anbaupläne');

    if (!isMobileProject(testInfo)) {
      await page.locator('[role="gridcell"][data-field="bed"]').first().dblclick();
      const picker = page.getByRole('combobox', { name: 'Standort, Parzelle, Beet suchen' });
      await expect(picker).toBeFocused();
      const options = page.getByRole('listbox', { name: 'Anbauflächen' });
      await expect(options.getByRole('option').first()).toBeVisible();
      await expectWithinViewport(page, picker, 'bed search');
      await expectWithinViewport(page, options, 'bed options');
      const option = await options.getByRole('option').first().boundingBox();
      expect(option?.height).toBeGreaterThanOrEqual(44);
      return;
    }
    await page.getByRole('button', { name: /^Anbauplan hinzufügen/ }).first().click();
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    await page.waitForLoadState('networkidle');

    // MUI puts role="dialog" on the Paper, so the locator is the visible dialog box.
    await expectWithinViewport(page, dialog, 'dialog');
    const contentOverflow = await dialog.locator('.MuiDialogContent-root')
      .evaluate((element) => element.scrollWidth - element.clientWidth);
    expect(contentOverflow, 'dialog content scrolls horizontally').toBeLessThanOrEqual(1);
    const actions = dialog.locator('.MuiDialogActions-root').getByRole('button');
    expect(await actions.count()).toBeGreaterThan(0);
    for (const action of await actions.all()) {
      await expectWithinViewport(page, action, `dialog action "${await action.innerText()}"`);
      if (await action.isEnabled()) {
        await action.click({ trial: true });
      }
    }
  });
});
