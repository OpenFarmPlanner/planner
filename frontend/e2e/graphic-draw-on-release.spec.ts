import { expect, test, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import { apiRequest, individualPlantsPanel, openAddIndividualPlants, placementTool } from './utils';
import {
  alongLongerSide, at, drag, layoutToolbar, nestedHierarchy, openCustomRowTool, plansOf, screenRect, seasonYear, setUp, settledTarget,
} from './graphic-planting-helpers';

// Rows and areas are saved on release (#2670) and single plants as they are placed (#2716).

const status = (page: Page) => page.getByTestId('graphical-drawing-status');
const done = (page: Page) => page.getByRole('button', { name: 'Fertig', exact: true });
const cancel = (page: Page) => page.getByRole('button', { name: 'Abbrechen', exact: true });
const header = (page: Page) => page.getByTestId('graphical-sidebar-header');
const planParts = (plan: PlantingPlan) => plan.layout?.parts?.length ?? 1;
const plantCount = (plan: PlantingPlan) => plan.individual_positions?.length ?? 0;

test('starts Add plants with a neutral hint instead of a warning (#2715)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'draw-release-hint');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await page.getByRole('button', { name: 'Pflanzen hinzufügen', exact: true }).first().click();
  const panel = individualPlantsPanel(page);
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('placement-crop-hint')).toHaveText('Wähle zuerst eine Kultur.');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  // Single has no Save either: Cancel sits in the sidebar header, like for rows and areas (#2716).
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(cancel(page)).toBeVisible();
});

test('draws several rows into one plan that is saved on every release, with per-row Undo and Redo (#2670)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-rows');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Reihe').click();
  // Nothing is drawn yet: the header names the task and offers Cancel, a text button, until the first row (#2715).
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(done(page)).toHaveCount(0);
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(header(page).getByRole('button', { name: 'Abbrechen', exact: true })).toBeVisible();
  await expect(cancel(page)).toHaveClass(/MuiButton-text/);
  // The parcel is measured again for every row: the sidebar and camera change while the plan is created.
  const drawRow = async (x: number, length: number) => {
    const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
    await drag(page, at(parcel, x, 0.1), at(parcel, x, 0.1 + length));
  };
  const rows = async () => (await plansOf(page, lettuce.id)).map(plan => [plan.id, planParts(plan)]);

  const creation = page.waitForResponse(response => new URL(response.url()).pathname === '/api/planting-plans/'
    && response.request().method() === 'POST');
  await drawRow(0.2, 0.6);
  expect((await creation).status()).toBe(201);
  await expect.poll(async () => (await rows()).length).toBe(1);
  const [[planId]] = await rows();
  const toolbar = layoutToolbar(page);
  await expect(toolbar.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(cancel(page)).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: 'Weitere Reihe zeichnen', exact: true })).toHaveCount(0);
  await expect(done(page)).toBeInViewport();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  await expect(status(page)).toHaveText('Gespeichert');
  await expect(status(page)).toBeInViewport();

  await drawRow(0.35, 0.4);
  await expect.poll(async () => await rows()).toEqual([[planId, 2]]);
  await drawRow(0.5, 0.8);
  await expect.poll(async () => await rows()).toEqual([[planId, 3]]);
  await expect(toolbar.getByTestId('crop-layout-rows')).toContainText('3 Reihen');
  await expect(status(page)).toHaveAttribute('data-status', 'saved');

  const history = page.getByTestId('graphical-history-tools');
  const undo = async () => {
    const reverted = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
    await history.getByRole('button', { name: 'Rückgängig' }).click();
    expect((await reverted).status()).toBe(200);
  };
  const redo = async () => {
    const reverted = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
    await history.getByRole('button', { name: 'Wiederholen' }).click();
    expect((await reverted).status()).toBe(200);
  };
  await undo();
  await expect.poll(async () => await rows()).toEqual([[planId, 2]]);
  await undo();
  await expect.poll(async () => await rows()).toEqual([[planId, 1]]);
  await undo();
  await expect.poll(async () => await rows()).toEqual([]);
  // Undo removed the last layout of the session: the header shows Add plants and Cancel again (#2715).
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(cancel(page)).toBeVisible();
  await expect(cancel(page)).toHaveClass(/MuiButton-text/);
  await expect(done(page)).toHaveCount(0);
  await redo();
  await expect.poll(async () => await rows()).toEqual([[planId, 1]]);
  // Redo restored the session's plan: the header shows the crop name and outlined Done again (#2771).
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toBeInViewport();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await expect(cancel(page)).toHaveCount(0);
  await expect(toolbar.getByTestId('crop-layout-rows')).toContainText('1 Reihe');
  await redo();
  await expect.poll(async () => await rows()).toEqual([[planId, 2]]);
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toBeVisible();
  await redo();
  await expect.poll(async () => await rows()).toEqual([[planId, 3]]);
  await expect(toolbar.getByTestId('crop-layout-rows')).toContainText('3 Reihen');

  // Undoing back to nothing switches back to Cancel again (#2771).
  await undo();
  await undo();
  await undo();
  await expect.poll(async () => await rows()).toEqual([]);
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(cancel(page)).toBeVisible();
  await expect(done(page)).toHaveCount(0);
  await redo();
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await redo();
  await redo();
  await expect.poll(async () => await rows()).toEqual([[planId, 3]]);

  // Drawing is usable after Undo.
  await undo();
  await drawRow(0.65, 0.3);
  await expect.poll(async () => await rows()).toEqual([[planId, 3]]);

  await done(page).click();
  await expect(toolbar).toHaveCount(0);
  await page.reload();
  const [restored] = await plansOf(page, lettuce.id);
  expect(restored.id).toBe(planId);
  for (const part of [0, 1, 2]) await screenRect(page, `crop-layout-region-${restored.id}-part-${part}`);
});

test('joins a row drawn while the plan is still created to that plan and never creates a second one (#2670)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-delayed');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  let created = 0;
  await page.route(url => url.pathname === '/api/planting-plans/', async route => {
    if (route.request().method() === 'POST') {
      created += 1;
      await new Promise(resolve => setTimeout(resolve, 2500));
    }
    await route.continue();
  });
  const drawRow = async (x: number, length: number) => {
    const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
    await drag(page, at(parcel, x, 0.1), at(parcel, x, 0.1 + length));
  };
  await drawRow(0.2, 0.6);
  await drawRow(0.35, 0.4);
  await drawRow(0.5, 0.8);
  await expect(done(page)).toBeDisabled();
  await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('3 Reihen');
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts), { timeout: 20_000 }).toEqual([3]);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  expect(created).toBe(1);
  await expect(done(page)).toBeEnabled();
  expect(await plansOf(page, lettuce.id)).toHaveLength(1);
});

test('keeps a layout that failed to save visible as unsaved and offers retry and discard (#2670)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-failure');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const drawRow = async (x: number, length: number) => {
    const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
    await drag(page, at(parcel, x, 0.1), at(parcel, x, 0.1 + length));
  };
  let failCreation = true;
  await page.route(url => url.pathname === '/api/planting-plans/', route => (
    failCreation && route.request().method() === 'POST'
      ? route.fulfill({ status: 500, json: { detail: 'The server is unavailable.' } }) : route.continue()));
  await drawRow(0.2, 0.6);
  const toolbar = layoutToolbar(page);
  const creationAlert = toolbar.getByRole('alert');
  await expect(creationAlert).toBeVisible();
  await expect(creationAlert).toContainText('Die Anordnung konnte nicht gespeichert werden.');
  await expect(creationAlert).toContainText('Auf dem Server ist ein Fehler aufgetreten.');
  await expect(creationAlert).not.toContainText('500');
  await expect(creationAlert).not.toContainText('The server is unavailable.');
  // The error box replaces the quiet status (#2715).
  await expect(status(page)).toHaveCount(0);
  await expect(done(page)).toBeDisabled();
  expect(await plansOf(page, lettuce.id)).toEqual([]);
  // The layout is still shown, and drawing further waits for a decision.
  await screenRect(page, 'crop-layout-region--1');
  await drawRow(0.4, 0.4);
  await expect(toolbar.getByRole('alert').filter({ hasText: 'noch nicht gespeichert' })).toBeVisible();
  failCreation = false;
  await toolbar.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');

  // A rejected extra row keeps the saved plan and is dropped with Discard.
  let failSave = true;
  await page.route(url => /\/api\/planting-plans\/\d+\/layout-placement\/$/.test(url.pathname), async route => {
    if (failSave && route.request().postData()?.includes('confirmed_allocation')) {
      await route.fulfill({ status: 500, json: { detail: 'The server is unavailable.' } });
    } else await route.continue();
  });
  await drawRow(0.4, 0.4);
  await expect(toolbar.getByRole('alert')).toBeVisible();
  await expect(status(page)).toHaveCount(0);
  await expect(toolbar.getByTestId('crop-layout-rows')).toContainText('2 Reihen');
  expect((await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
  await toolbar.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(toolbar.getByTestId('crop-layout-rows')).toContainText('1 Reihe');
  await expect(toolbar.getByRole('alert')).toHaveCount(0);
  await drawRow(0.4, 0.4);
  await expect(toolbar.getByRole('alert')).toBeVisible();
  failSave = false;
  await toolbar.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([2]);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  await done(page).click();
  await expect(toolbar).toHaveCount(0);
});

test('explains offline, missing permission and timeout with idempotent retry while drawing (#2777)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-causes');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const drawRow = async (x: number, length: number) => {
    const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
    await drag(page, at(parcel, x, 0.1), at(parcel, x, 0.1 + length));
  };

  // 1. Timeout where the server actually committed the first drawn layout:
  // the message does not claim nothing was saved, and Retry replays the same request_id without creating a second plan.
  let mode: 'timeout-after-commit' | 'offline' | 'forbidden' | 'pass' = 'timeout-after-commit';
  let postCount = 0;
  await page.route(url => url.pathname === '/api/planting-plans/', async route => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    postCount += 1;
    if (mode === 'timeout-after-commit') {
      mode = 'pass';
      const upstream = await route.fetch();
      expect(upstream.status()).toBe(201);
      await route.fulfill({ status: 504, json: { detail: '504 Gateway Time-out' } });
      return;
    }
    if (mode === 'offline') {
      mode = 'pass';
      await route.abort('internetdisconnected');
      return;
    }
    await route.continue();
  });

  await drawRow(0.2, 0.6);
  const toolbar = layoutToolbar(page);
  const alert = toolbar.getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Das Speichern der Anordnung wurde nicht bestätigt.');
  await expect(alert).not.toContainText('konnte nicht gespeichert werden');
  await expect(alert).toContainText('Die Antwort hat zu lange gedauert.');
  await expect(alert).not.toContainText('504');
  // Exactly one live-region error announcement: no duplicate text in top-bar status.
  await expect(page.getByTestId('graphical-save-status').locator('[role="status"]')).toHaveText('');
  await expect(alert.getByRole('button', { name: 'Erneut versuchen', exact: true })).toBeVisible();
  await expect(alert.getByRole('button', { name: 'Verwerfen', exact: true })).toBeVisible();

  await alert.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  expect(postCount).toBe(2);
  // Backend replayed the first creation instead of creating a duplicate planting plan.
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);

  // 2. Missing permission (403) on an added row: offers ONLY Discard, never Try again.
  let placementMode: 'forbidden' | 'offline' | 'pass' = 'forbidden';
  await page.route(url => /\/api\/planting-plans\/\d+\/layout-placement\/$/.test(url.pathname), async route => {
    if (placementMode === 'forbidden') {
      placementMode = 'pass';
      await route.fulfill({ status: 403, json: { detail: 'You do not have permission to perform this action.' } });
      return;
    }
    if (placementMode === 'offline') {
      placementMode = 'pass';
      await route.abort('internetdisconnected');
      return;
    }
    await route.continue();
  });

  await drawRow(0.4, 0.4);
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Die Anordnung konnte nicht gespeichert werden.');
  await expect(alert).toContainText('Dir fehlt die Berechtigung dafür.');
  await expect(alert).not.toContainText('403');
  await expect(alert).not.toContainText('permission to perform');
  await expect(alert.getByRole('button', { name: 'Erneut versuchen', exact: true })).toHaveCount(0);
  await expect(alert.getByRole('button', { name: 'Verwerfen', exact: true })).toBeVisible();
  await alert.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(alert).toHaveCount(0);
  await expect(toolbar.getByTestId('crop-layout-rows')).toContainText('1 Reihe');

  // 3. Offline draw + reconnect retry: explains no connection and succeeds on Retry.
  placementMode = 'offline';
  await drawRow(0.4, 0.4);
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('Die Anordnung konnte nicht gespeichert werden.');
  await expect(alert).toContainText('Keine Verbindung zum Server.');
  await expect(alert.getByRole('button', { name: 'Erneut versuchen', exact: true })).toBeVisible();
  await alert.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([2]);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  await done(page).click();
  await expect(toolbar).toHaveCount(0);
});

test('draws into a second area without saving first, returns to the first area and undoes in order (#2670)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, bed, crop } = await nestedHierarchy(page, request, 'draw-release-areas');
  await openCustomRowTool(page);
  const row = async (testId: string, start: number, end: number, across = 0) => {
    const { rect } = await settledTarget(page, testId);
    const [from, to] = alongLongerSide(rect, start, end).map(point => at(rect, rect.width > rect.height
      ? point.x : Math.min(point.x + across, 0.9), rect.width > rect.height ? Math.min(point.y + across, 0.9) : point.y));
    await drag(page, from, to);
  };
  const plans = async () => (await plansOf(page, crop.id)).map(plan => ({ parcel: plan.parcel, bed: plan.bed, parts: planParts(plan) }));
  await row(`field-rect-${meadow.id}`, 0.1, 0.6);
  await expect.poll(plans).toEqual([{ parcel: meadow.id, bed: null, parts: 1 }]);

  // The target follows the hovered area before the next layout; no Save or Cancel comes first.
  const { rect: bedRect } = await settledTarget(page, `bed-rect-${bed.id}`);
  await page.mouse.move(bedRect.x + bedRect.width / 2, bedRect.y + bedRect.height / 2);
  await expect(layoutToolbar(page).getByTestId('planting-target')).toHaveText('Ziel: Salatbeet');
  await row(`bed-rect-${bed.id}`, 0.1, 0.9);
  await expect.poll(async () => (await plans()).length).toBe(2);
  const [first, second] = await plansOf(page, crop.id);
  expect(second).toMatchObject({ bed: bed.id, crop: crop.id, planting_date: first.planting_date });
  await expect(layoutToolbar(page).getByTestId('planting-target')).toBeVisible();

  // Back in the first area, a further row continues its plan.
  await row(`field-rect-${meadow.id}`, 0.1, 0.5, 0.3);
  await expect.poll(async () => (await plans()).map(plan => plan.parts)).toEqual([2, 1]);
  expect(await plansOf(page, crop.id)).toHaveLength(2);
  await expect(page.getByTestId('graphical-drawing-status')).toHaveAttribute('data-status', 'saved');

  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await plans()).map(plan => plan.parts)).toEqual([1, 1]);
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await plans()).map(plan => plan.parts)).toEqual([1]);
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => (await plans()).map(plan => plan.parts)).toEqual([1, 1]);
});

test('resumes drawing into a saved plan and says why it is unavailable where the plan has recorded work (#2670)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-resume');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const drawRow = async (x: number, length: number) => {
    const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
    await drag(page, at(parcel, x, 0.1), at(parcel, x, 0.1 + length));
  };
  await drawRow(0.2, 0.6);
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
  await done(page).click();
  await expect(layoutToolbar(page)).toHaveCount(0);
  const [plan] = await plansOf(page, lettuce.id);

  const selectPlan = async (part = '') => {
    const region = await screenRect(page, `crop-layout-region-${plan.id}${part}`);
    await page.mouse.click(region.x + region.width / 2, region.y + region.height / 2);
    await expect(page.getByTestId('graphical-crop-layout-inspector')).toBeVisible();
  };
  await selectPlan();
  await page.getByRole('button', { name: 'Weitere Reihe zeichnen', exact: true }).click();
  await expect(done(page)).toBeVisible();
  // Nothing of this form is saved yet, so it does not repeat the earlier plan's saved status (#3507).
  await expect(status(page)).toHaveCount(0);
  await expect(layoutToolbar(page).getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await drawRow(0.4, 0.5);
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([2]);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  expect(await plansOf(page, lettuce.id)).toHaveLength(1);
  const [resumed] = await plansOf(page, lettuce.id);
  expect(resumed).toMatchObject({ id: plan.id, crop: lettuce.id, planting_date: plan.planting_date });
  await done(page).click();

  // Recorded work protects the plan: the action stays visible with its reason.
  await apiRequest(page, 'PATCH', `/planting-plans/${plan.id}/`, { actual_sowing_date: `${seasonYear}-01-01` });
  await page.reload();
  await selectPlan('-part-0');
  const more = page.getByRole('button', { name: 'Weitere Reihe zeichnen', exact: true });
  await expect(more).toBeDisabled();
  await page.getByLabel('Für diesen Plan sind bereits Arbeiten erfasst.').hover();
  await expect(page.getByRole('tooltip')).toContainText('Arbeiten erfasst');
});

test('draws areas on release and keeps Single without Save and Cancel (#2670, #2716)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-area');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Einzeln').click();
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(cancel(page)).toBeVisible();
  await placementTool(panel, 'Bereich').click();
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  const drawArea = async (from: [number, number], to: [number, number]) => {
    const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
    await drag(page, at(parcel, ...from), at(parcel, ...to));
  };
  await drawArea([0.1, 0.1], [0.4, 0.5]);
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  // Undo removes the drawn area back to Cancel; Redo restores the crop name and outlined Done (#2771).
  const history = page.getByTestId('graphical-history-tools');
  const revert = async (name: 'Rückgängig' | 'Wiederholen') => {
    const reverted = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
    await history.getByRole('button', { name }).click();
    expect((await reverted).status()).toBe(200);
  };
  await revert('Rückgängig');
  await expect.poll(async () => await plansOf(page, lettuce.id)).toEqual([]);
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(cancel(page)).toBeVisible();
  await expect(done(page)).toHaveCount(0);
  await revert('Wiederholen');
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await expect(cancel(page)).toHaveCount(0);

  await drawArea([0.55, 0.1], [0.9, 0.5]);
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([2]);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  await done(page).click();
  await expect(layoutToolbar(page)).toHaveCount(0);
  const [plan] = await plansOf(page, lettuce.id);
  expect(plan).toMatchObject({ parcel: meadow.id, individual_positions: [] });
  expect(plan.layout?.parts).toHaveLength(2);
});

test('drops a started row with the first Escape and ends drawing with the next, keeping saved rows (#2670)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'draw-release-escape');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  await drag(page, at(parcel, 0.2, 0.1), at(parcel, 0.2, 0.7));
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
  const { rect } = await settledTarget(page, `field-rect-${meadow.id}`);
  // A first point without a second one is a started row.
  await page.mouse.click(at(rect, 0.5, 0.2).x, at(rect, 0.5, 0.2).y);
  await page.keyboard.press('Escape');
  await expect(done(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(layoutToolbar(page)).toHaveCount(0);
  await expect(individualPlantsPanel(page)).toHaveCount(0);
  expect((await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
});

/** Clicks one plant into a field, measuring it again because the sidebar and camera change while a plan is created. */
async function placePlant(page: Page, fieldId: number, x: number, y: number) {
  await screenRect(page, 'individual-free-placement-surface');
  const { rect } = await settledTarget(page, `field-rect-${fieldId}`);
  const point = at(rect, x, y);
  // The canvas can still be covered while the sidebar settles; only a pointer over it starts the hover preview.
  await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, point)).toBe('CANVAS');
  await page.mouse.move(point.x, point.y, { steps: 3 });
  await expect(individualPlantsPanel(page).getByText(/^Anbaufläche · /)).toBeVisible();
  await page.mouse.click(point.x, point.y);
}

test('saves single plants into one plan with per-plant Undo and Redo and ends with Done or Escape (#2716)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'single-direct-save');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await expect(placementTool(panel, 'Einzeln')).toHaveAttribute('aria-pressed', 'true');
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(cancel(page)).toBeVisible();
  const counts = async () => (await plansOf(page, lettuce.id)).map(plantCount);
  const creation = page.waitForResponse(response => response.url().endsWith('/graphic-placement/')
    && response.request().method() === 'POST');
  await placePlant(page, meadow.id, 0.2, 0.3);
  expect((await creation).status()).toBe(200);
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toBeVisible();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await expect(cancel(page)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(status(page)).toHaveAttribute('data-status', 'saved');
  await expect(status(page)).toHaveText('Gespeichert');
  await placePlant(page, meadow.id, 0.5, 0.3);
  await expect.poll(counts).toEqual([2]);
  await placePlant(page, meadow.id, 0.8, 0.3);
  await expect.poll(counts).toEqual([3]);
  const [plan] = await plansOf(page, lettuce.id);

  const history = page.getByTestId('graphical-history-tools');
  const revert = async (name: 'Rückgängig' | 'Wiederholen') => {
    const reverted = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
    await history.getByRole('button', { name }).click();
    expect((await reverted).status()).toBe(200);
  };
  await revert('Rückgängig');
  await expect.poll(counts).toEqual([2]);
  await revert('Rückgängig');
  await expect.poll(counts).toEqual([1]);
  await revert('Rückgängig');
  await expect.poll(counts).toEqual([]);
  // The first plant of the plan took the plan with it: the session is back at Add plants and Cancel.
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(cancel(page)).toBeVisible();
  await expect(cancel(page)).toHaveClass(/MuiButton-text/);
  await expect(done(page)).toHaveCount(0);
  await revert('Wiederholen');
  await expect.poll(counts).toEqual([1]);
  // Redo restored the session's plan: the header shows the crop name and outlined Done again (#2771).
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toBeVisible();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await expect(cancel(page)).toHaveCount(0);
  await revert('Wiederholen');
  await expect.poll(counts).toEqual([2]);
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toBeVisible();
  await revert('Wiederholen');
  await expect.poll(counts).toEqual([3]);
  expect((await plansOf(page, lettuce.id)).map(item => item.id)).toEqual([plan.id]);

  // Undoing back to nothing switches back to Cancel again (#2771).
  await revert('Rückgängig');
  await revert('Rückgängig');
  await revert('Rückgängig');
  await expect.poll(counts).toEqual([]);
  await expect(header(page).getByRole('heading', { name: 'Pflanzen hinzufügen' })).toBeVisible();
  await expect(cancel(page)).toBeVisible();
  await expect(done(page)).toHaveCount(0);
  await revert('Wiederholen');
  await expect(header(page).getByRole('heading', { name: 'Kopfsalat' })).toBeVisible();
  await expect(done(page)).toHaveClass(/MuiButton-outlined/);
  await revert('Wiederholen');
  await revert('Wiederholen');
  await expect.poll(counts).toEqual([3]);

  // Drawing continues after Undo, and Escape ends the session like Done; the saved plants stay.
  await revert('Rückgängig');
  await placePlant(page, meadow.id, 0.65, 0.6);
  await expect.poll(counts).toEqual([3]);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await page.reload();
  const [restored] = await plansOf(page, lettuce.id);
  expect(restored).toMatchObject({ id: plan.id, parcel: meadow.id, layout: null });
  expect(plantCount(restored)).toBe(3);
});

test('gives another growing area its own plan and continues it when returning (#2716)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, garden, lettuce } = await setUp(page, request, 'single-direct-areas');
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [{ field: meadow.id, x: 54, y: 54 }, { field: garden.id, x: 306, y: 72 }], bed_layouts: [],
  });
  await page.reload();
  await expect(page.locator(`[data-graphical-object-target="field:${garden.id}"]`)).toBeAttached();
  await openAddIndividualPlants(page, 'Kopfsalat');
  const counts = async () => (await plansOf(page, lettuce.id)).map(plan => [plan.parcel, plantCount(plan)])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  await placePlant(page, meadow.id, 0.3, 0.3);
  await expect.poll(counts).toEqual([[meadow.id, 1]]);
  await placePlant(page, garden.id, 0.5, 0.5);
  await expect.poll(counts).toEqual([[meadow.id, 1], [garden.id, 1]].sort((a, b) => a[0] - b[0]));
  await placePlant(page, meadow.id, 0.6, 0.6);
  await expect.poll(counts).toEqual([[meadow.id, 2], [garden.id, 1]].sort((a, b) => a[0] - b[0]));
  expect(await plansOf(page, lettuce.id)).toHaveLength(2);
});

test('keeps a plant that could not be saved visible and offers Retry and Discard (#2716)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'single-direct-failure');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await page.route(url => url.pathname === '/api/planting-plans/graphic-placement/',
    route => route.fulfill({ status: 500, json: {} }), { times: 2 });
  await placePlant(page, meadow.id, 0.3, 0.3);
  const error = panel.getByRole('alert');
  await expect(error).toContainText('Die Einzelpflanzen konnten nicht gespeichert werden.');
  await expect(panel.getByText('1 Einzelpflanze', { exact: true })).toBeVisible();
  expect(await plansOf(page, lettuce.id)).toHaveLength(0);
  await expect(done(page)).toHaveCount(0);
  await error.getByRole('button', { name: 'Verwerfen', exact: true }).click();
  await expect(error).toHaveCount(0);
  await expect(panel.getByText('0 Einzelpflanzen', { exact: true })).toBeVisible();

  await placePlant(page, meadow.id, 0.4, 0.4);
  await expect(error).toContainText('Die Einzelpflanzen konnten nicht gespeichert werden.');
  await error.getByRole('button', { name: 'Erneut versuchen', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id)).map(plantCount)).toEqual([1]);
  await expect(error).toHaveCount(0);
  await expect(done(page)).toBeEnabled();
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

  test('saves two tapped rows and keeps Done and the status in view (#2670)', async ({ page, request }, info) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { meadow, lettuce } = await setUp(page, request, 'draw-release-phone');
    await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
    const panel = individualPlantsPanel(page);
    await placementTool(panel, 'Reihe').tap();
    // Before the first row the sheet offers Cancel, with the title leading (#2715).
    await expect(cancel(page)).toBeInViewport();
    await expect(done(page)).toHaveCount(0);
    const tapRow = async (y: number) => {
      const parcel = await screenRect(page, `field-rect-${meadow.id}`);
      const canvas = (await page.locator('.konvajs-content').boundingBox())!;
      const left = Math.max(parcel.x, canvas.x) + 10;
      const top = Math.max(parcel.y, canvas.y) + canvas.height * y;
      const right = Math.min(parcel.x + parcel.width, canvas.x + canvas.width) - 60;
      await page.touchscreen.tap(left, top);
      await page.touchscreen.tap(right, top + 6);
    };
    await tapRow(0.35);
    await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([1]);
    await expect(done(page)).toBeInViewport();
    await expect(status(page)).toBeInViewport();
    await expect(layoutToolbar(page).getByTestId('graphic-planting-summary')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('phone-draw-portrait.png'), animations: 'disabled' });
    await tapRow(0.15);
    await expect.poll(async () => (await plansOf(page, lettuce.id)).map(planParts)).toEqual([2]);
    await page.setViewportSize({ width: 667, height: 375 });
    await expect(done(page)).toBeInViewport();
    await expect(status(page)).toBeInViewport();
    await page.screenshot({ path: info.outputPath('phone-draw-landscape.png'), animations: 'disabled' });
    await done(page).tap();
    await expect(layoutToolbar(page)).toHaveCount(0);
  });

  test('saves a tapped single plant and keeps Done in view (#2716)', async ({ page, request }, info) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { meadow, lettuce } = await setUp(page, request, 'single-direct-phone');
    await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
    await expect(cancel(page)).toBeInViewport();
    const tapPlant = async (x: number, y: number) => {
      const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
      const canvas = (await page.locator('.konvajs-content').boundingBox())!;
      const left = Math.max(parcel.x, canvas.x);
      const top = Math.max(parcel.y, canvas.y);
      const right = Math.min(parcel.x + parcel.width, canvas.x + canvas.width);
      const bottom = Math.min(parcel.y + parcel.height, canvas.y + canvas.height);
      const point = { x: left + (right - left) * x, y: top + (bottom - top) * y };
      await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, point)).toBe('CANVAS');
      await page.touchscreen.tap(point.x, point.y);
    };
    await tapPlant(0.3, 0.2);
    await expect.poll(async () => (await plansOf(page, lettuce.id)).map(plantCount)).toEqual([1]);
    await tapPlant(0.6, 0.2);
    await expect.poll(async () => (await plansOf(page, lettuce.id)).map(plantCount)).toEqual([2]);
    await expect(done(page)).toBeInViewport();
    await expect(individualPlantsPanel(page).getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('phone-single-portrait.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 667, height: 375 });
    await expect(done(page)).toBeInViewport();
    await page.screenshot({ path: info.outputPath('phone-single-landscape.png'), animations: 'disabled' });
    await done(page).tap();
    await expect(individualPlantsPanel(page)).toHaveCount(0);
  });
});
