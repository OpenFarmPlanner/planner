import { expect, test, type Page } from '@playwright/test';
import { activateCanvasTool, apiRequest, loginWithDeterministicProject, resetE2EScenario } from './utils';
import { openPlanningDestination } from './planning-navigation';

test.use({ serviceWorkers: 'block' });

async function expectToolbarOrder(page: Page) {
  const toolbar = page.getByTestId('graphical-workspace-controls');
  const mode = toolbar.getByTestId('graphical-mode-selector');
  const name = toolbar.getByTestId('graphical-location-name');
  await expect(mode).toBeVisible();
  await expect(name).toBeVisible();
  await expect.poll(async () => {
    const [modeBox, nameBox] = await Promise.all([mode.boundingBox(), name.boundingBox()]);
    return Boolean(modeBox && nameBox && modeBox.x + modeBox.width <= nameBox.x
      && nameBox.y >= modeBox.y - 2 && nameBox.y < modeBox.y + modeBox.height);
  }).toBe(true);
}

test('opens the selected parcel in Graphic and preserves its draft on cancelled Back', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-planning-area-origin', { loginAsAdmin: true });
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Südgarten', width_m: 20, length_m: 30,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Kräuter', width_m: 5, length_m: 8,
  });
  await page.goto(`/app/fields-beds/fields/${field.id}`);
  await page.getByRole('button', { name: 'Grafisch bearbeiten' }).click();
  await expect(page).toHaveTitle(/^Grafische Anbauplanung/);
  const toolbar = page.getByTestId('graphical-workspace-controls');
  await expect(toolbar.getByRole('button', { name: 'Flächen bearbeiten' })).toHaveAttribute('aria-pressed', 'true');
  await expect(toolbar.getByTestId('graphical-location-name')).toHaveText('Südgarten');
  await expectToolbarOrder(page);
  const width = page.getByRole('region', { name: 'Abmessungen von „Kräuter“' }).getByRole('textbox', { name: 'Breite (m)' });
  await expect(width).toHaveValue('5');
  await page.locator(`[data-graphical-object-target="field:${field.id}"]`).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Abmessungen bearbeiten' }).click();
  await expect(page.getByRole('textbox', { name: 'Länge (m)' })).toBeFocused();
  await width.fill('6');
  await expect(width).toHaveValue('6');
  await page.evaluate(() => history.back());
  const discard = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
  await expect(discard).toBeVisible();
  await discard.getByRole('button', { name: 'Weiter bearbeiten' }).click();
  await expect(width).toHaveValue('6');
  await page.evaluate(() => history.back());
  await discard.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/fields-beds/fields/${field.id}$`));
  expect(await apiRequest(page, 'GET', `/fields/${field.id}/`)).toMatchObject({ width_m: 5 });
  await page.goForward();
  await expect(width).toHaveValue('5');
  await openPlanningDestination(page, 'graphic-planning');
  await expect(toolbar.getByRole('button', { name: 'Anbauplanung', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

/** A single location has no control in the toolbar: nothing follows the mode but the workspace tools (#2352). */
async function expectNoLocationControl(page: Page, width: number, fullscreen = false) {
  const toolbar = page.getByTestId('graphical-workspace-controls');
  const mode = toolbar.getByTestId('graphical-mode-selector');
  await expect(mode).toBeVisible();
  await expect(toolbar.getByTestId('graphical-location-name')).toHaveCount(0);
  await expect(toolbar.getByRole('combobox')).toHaveCount(0);
  await expect(toolbar.getByTestId('LocationOnOutlinedIcon')).toHaveCount(0);
  // Undo and Redo leave the toolbar for the canvas in fullscreen and on narrow toolbars.
  if (width < 1200 || fullscreen) return;
  // No space stays reserved between the mode and the Undo/Redo group.
  const tools = toolbar.getByTestId('graphical-history-tools');
  await expect.poll(async () => {
    const [modeBox, toolsBox] = await Promise.all([mode.boundingBox(), tools.boundingBox()]);
    return modeBox && toolsBox ? Math.round(toolsBox.x - (modeBox.x + modeBox.width)) : null;
  }).toBeLessThanOrEqual(8);
}

for (const width of [1440, 375]) {
  test(`hides a single location, keeps a choice beside the mode at ${width}px and remembers an explicit switch`, async ({
    page, request,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await loginWithDeterministicProject(page, request, `graphic-planning-site-${width}`, { loginAsAdmin: true });
    const { results: [only] } = await apiRequest<{ results: { name: string }[] }>(page, 'GET', '/locations/');
    const original = only.name;
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    const toolbar = page.getByTestId('graphical-workspace-controls');
    const name = toolbar.getByTestId('graphical-location-name');
    await expectNoLocationControl(page, width);
    await toolbar.getByRole('button', { name: 'Flächen bearbeiten' }).click();
    await expectNoLocationControl(page, width);
    await toolbar.getByRole('button', { name: 'Anbauplanung', exact: true }).click();
    await activateCanvasTool(page, 'Vollbild öffnen');
    await expect.poll(() => toolbar.evaluate(node => document.fullscreenElement?.contains(node))).toBe(true);
    await expectNoLocationControl(page, width, true);
    await activateCanvasTool(page, 'Vollbild schließen');
    await apiRequest(page, 'POST', '/locations/', { name: 'Am langen Felsenweg' });
    await page.reload();
    await expect(name).toHaveText(original);
    await expectToolbarOrder(page);
    await toolbar.getByRole('button', { name: 'Flächen bearbeiten' }).click();
    await toolbar.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Am langen Felsenweg' }).click();
    await expect(toolbar.getByRole('button', { name: 'Flächen bearbeiten' })).toHaveAttribute('aria-pressed', 'true');
    await expectToolbarOrder(page);
    await page.reload();
    await expect(name).toHaveText('Am langen Felsenweg');
    await expect(toolbar.getByRole('button', { name: 'Anbauplanung', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await toolbar.getByRole('combobox').click();
    await page.getByRole('option', { name: original, exact: true }).click();
    await expect(name).toHaveText(original);
    await activateCanvasTool(page, 'Vollbild öffnen');
    await expect.poll(() => toolbar.evaluate(node => document.fullscreenElement?.contains(node))).toBe(true);
    await expectToolbarOrder(page);
    await toolbar.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Am langen Felsenweg' }).click();
    await expect(name).toHaveText('Am langen Felsenweg');
    await expect.poll(() => toolbar.evaluate(node => document.fullscreenElement?.contains(node))).toBe(true);
    await activateCanvasTool(page, 'Vollbild schließen');
  });
}

test('remembers a separate Graphic location for each project', async ({ page, request }) => {
  const scenario = 'graphic-project-locations';
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  await page.goto('/app/graphic-planning');
  const switcher = page.getByRole('button', { name: 'Aktives Projekt wechseln', exact: true });
  const firstName = await switcher.locator('.project-switcher-label').innerText();
  const secondName = `Grafik Zweithof ${Date.now()}`;
  const name = page.getByTestId('graphical-location-name');
  const chooseProject = async (project: string) => {
    await switcher.click();
    await Promise.all([
      page.waitForEvent('domcontentloaded'),
      page.getByRole('menuitem', { name: project, exact: true }).click(),
    ]);
    await expect(switcher).toContainText(project);
  };
  await apiRequest(page, 'POST', '/locations/', { name: 'Zusatzfläche West' });
  await page.reload();
  await page.getByRole('combobox', { name: /^Standort/ }).click();
  await page.getByRole('option', { name: 'Zusatzfläche West' }).click();
  await expect(name).toHaveText('Zusatzfläche West');

  const second = await apiRequest<{ slug: string }>(page, 'POST', '/projects/', { name: secondName });
  try {
    // Creating a project makes it active and gives it an initial location.
    await page.reload();
    await expect(switcher).toContainText(secondName);
    // Its only location is selected and named by the canvas, not the toolbar (#2352).
    await expect(page.getByRole('region', { name: `Standort: ${secondName}`, exact: true })).toBeVisible();
    await expect(name).toHaveCount(0);
    await apiRequest(page, 'POST', '/locations/', { name: 'Zusatzfläche Ost' });
    await page.reload();
    await page.getByRole('combobox', { name: /^Standort/ }).click();
    await page.getByRole('option', { name: 'Zusatzfläche Ost' }).click();
    await expect(name).toHaveText('Zusatzfläche Ost');

    await chooseProject(firstName);
    await expect(name).toHaveText('Zusatzfläche West');
    await chooseProject(secondName);
    await expect(name).toHaveText('Zusatzfläche Ost');
  } finally {
    await resetE2EScenario(request, second.slug);
  }
});

test('cycles through every navigation leaf in both directions and keeps the selected bed on return', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-planning-cycle', { loginAsAdmin: true });
  const routes = ['dashboard', 'fields-beds', 'crops', 'crop-library', 'planting-plans', 'gantt-chart',
    'graphic-planning', 'yield-overview', 'harvests', 'seed-demand', 'young-plant-demand', 'suppliers'];
  await page.goto('/app/dashboard');
  for (const [key, order] of [['ArrowDown', [...routes.slice(1), routes[0]]],
    ['ArrowUp', [...routes.slice(1).reverse(), routes[0]]]] as const) {
    for (const route of order) {
      await page.getByRole('banner').click({ position: { x: 2, y: 2 } });
      await page.keyboard.press(`Control+Shift+${key}`);
      await expect(page).toHaveURL(url => url.pathname === `/app/${route}`);
      await expect(page.locator(`a[href="/app/${route}"][aria-current="page"]`)).toHaveCount(1);
    }
  }
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Westgarten', width_m: 20, length_m: 20,
  });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Gemüse', width_m: 10, length_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: field.id, name: 'Bohnenbeet', width_m: 2, length_m: 4,
  });
  await page.goto(`/app/fields-beds?highlight=bed:${bed.id}`);
  const row = page.locator(`[role="row"][data-id="${bed.id}"]`);
  await row.getByText('Bohnenbeet').click();
  await page.getByRole('button', { name: 'Grafisch bearbeiten' }).click();
  await expect(page.getByTestId('graphical-location-name')).toHaveText('Westgarten');
  const dimensions = page.getByRole('region', { name: 'Abmessungen von „Bohnenbeet“' });
  await expect(dimensions).toBeVisible();
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Beetdetails' }).click();
  await expect(page).toHaveURL(url => url.pathname.endsWith(`/beds/${bed.id}`));
  await page.goBack();
  await expect(dimensions).toBeVisible();
  await page.goBack();
  await expect(row).toBeVisible();
  // Reopen without selecting again: the table kept its own selection through both Back steps.
  await page.getByRole('button', { name: 'Grafisch bearbeiten' }).click();
  await expect(dimensions).toBeVisible();
});

test('restores a pre-migration Graphic history entry with its original crop date', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'graphic-planning-legacy-history', { loginAsAdmin: true });
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Historischer Garten' });
  const year = new Date().getFullYear();
  await apiRequest(page, 'POST', '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  await page.goto('/app/fields-beds');
  await page.evaluate(({ id, year }) => {
    const key = 'legacy-graphic-entry';
    window.history.replaceState({ ...window.history.state, key }, '');
    sessionStorage.setItem(`growingAreaDetailOrigin.${localStorage.getItem('activeProjectId')}`, JSON.stringify({
      key, workspace: { view: 'graphic', locationId: id, cropDate: { kind: 'date', date: `${year}-04-09` } },
    }));
  }, { id: site.id, year });
  await page.reload();
  await expect(page).toHaveURL(url => url.pathname === '/app/graphic-planning');
  await expect(page.getByTestId('graphical-location-name')).toHaveText('Historischer Garten');
  await expect(page.getByTestId('graphical-crop-date')).toHaveAccessibleName(new RegExp(`0?9\\.0?4\\.${year}`));
});

test('migrates the former graphic preference once and keeps Growing Areas in the table afterwards', async ({ page, request }) => {
  await loginWithDeterministicProject(page, request, 'graphic-planning-legacy-preference', { loginAsAdmin: true });
  await page.goto('/app/dashboard');
  await page.evaluate(() => localStorage.setItem('fieldsBedsViewMode', 'graphical'));
  await page.goto('/app/fields-beds');
  await expect(page).toHaveURL(url => url.pathname === '/app/graphic-planning');
  await expect(page.getByTestId('graphical-workspace-controls')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('fieldsBedsViewMode'))).toBeNull();
  await openPlanningDestination(page, 'fields-beds');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Anbauflächen', exact: true })).toBeVisible();
});
