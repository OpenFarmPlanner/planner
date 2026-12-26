import { openPlanningDestination } from './planning-navigation';
import { expect, test, type Page } from '@playwright/test';
import type Konva from 'konva';
import { GLOBAL_SNACKBAR_EVENT, type GlobalSnackbarDetail } from '../src/utils/globalSnackbar';
import { activateCanvasTool, apiRequest, canvasInteractionPoint, expandCompactCanvasTools, loginWithDeterministicProject, toggleGraphicEdit } from './utils';

test.use({ hasTouch: true, colorScheme: 'light' });

function bedHeight(page: Page, bedId: number) {
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
      .find(item => item.container().isConnected);
    return stage?.find('Rect').find(shape => shape.getAttr('data-testid') === `bed-rect-${id}`)?.height();
  }, bedId);
}

test('replays a saved bed resize quietly from desktop, shortcuts and touch, and reports a stale undo', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-history-feedback', { loginAsAdmin: true });
  const { id: location } = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Verlaufshof', length_m: 25, width_m: 18,
  });
  const { id: field } = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location, name: 'Verlaufsparzelle', length_m: 16, width_m: 10,
  });
  const { id: bed } = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field, name: 'Verlaufsbeet', length_m: 5, width_m: 2,
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort/ }).click();
  await page.getByRole('option', { name: 'Verlaufshof' }).click();
  await toggleGraphicEdit(page);
  const desktop = page.getByTestId('graphical-history-tools');
  const compact = page.getByTestId('graphical-canvas-tools');
  const undo = (toolbar: typeof desktop) => toolbar.getByRole('button', { name: 'Rückgängig', exact: true });
  const redo = (toolbar: typeof desktop) => toolbar.getByRole('button', { name: 'Wiederholen', exact: true });
  await expect(undo(desktop)).toBeDisabled();
  await expect(redo(desktop)).toBeDisabled();

  const point = await canvasInteractionPoint(page, `bed-rect-${bed}`);
  const original = await bedHeight(page, bed);
  expect(original).toBeGreaterThan(0);
  await page.mouse.click(point.x, point.y);
  const panel = page.getByTestId('graphical-area-dimensions');
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  await width.fill('3');
  await width.press('Enter');
  await expect(undo(desktop)).toBeEnabled();
  await expect.poll(() => bedHeight(page, bed)).toBeGreaterThan(original!);
  const resized = await bedHeight(page, bed);
  await width.press('Escape');
  await expect(panel).toBeHidden();

  // Include short-lived notifications that might disappear while the canvas refreshes.
  const messages = await page.evaluateHandle(eventName => {
    const seen: string[] = [];
    window.addEventListener(eventName, event => seen.push((event as CustomEvent<GlobalSnackbarDetail>).detail.message));
    return seen;
  }, GLOBAL_SNACKBAR_EVENT);
  const alert = page.locator('.MuiSnackbar-root').getByRole('alert');
  const checkGeometry = async (reversed: boolean, toolbar: typeof desktop) => {
    await expect(reversed ? redo(toolbar) : undo(toolbar)).toBeEnabled();
    await expect(reversed ? undo(toolbar) : redo(toolbar)).toBeDisabled();
    await expect.poll(() => bedHeight(page, bed)).toBe(reversed ? original : resized);
    expect(await apiRequest(page, 'GET', `/beds/${bed}/`)).toMatchObject({ width_m: reversed ? 2 : 3 });
    expect(await messages.jsonValue()).toEqual([]);
    await expect(alert).toBeHidden();
  };
  await undo(desktop).click();
  await checkGeometry(true, desktop);
  await redo(desktop).click();
  await checkGeometry(false, desktop);
  const target = page.locator(`[data-graphical-object-target="bed:${bed}"]`);
  await target.press('ControlOrMeta+z');
  await checkGeometry(true, desktop);
  await target.press('ControlOrMeta+y');
  await checkGeometry(false, desktop);
  await page.screenshot({ path: info.outputPath('quiet-desktop.png'), animations: 'disabled' });

  for (const viewport of [{ width: 375, height: 800 }, { width: 667, height: 320 }]) {
    await page.setViewportSize(viewport);
    await activateCanvasTool(page, 'Alles einpassen', 'touch');
    await expandCompactCanvasTools(page, 'touch');
    await undo(compact).tap();
    await checkGeometry(true, compact);
    await redo(compact).tap();
    await checkGeometry(false, compact);
    await page.screenshot({ path: info.outputPath(`quiet-touch-${viewport.width}.png`), animations: 'disabled' });
  }

  // Another committed edit makes this session's latest inverse stale.
  const current = await apiRequest<{ geometry: { version_id: number; revision: number } }>(page, 'GET', `/beds/${bed}/`);
  const preview = await apiRequest<{ token: string }>(page, 'POST', '/growing-area-geometry/preview/', {
    kind: 'bed', id: bed, action: 'correction', width_m: 4,
    version_id: current.geometry.version_id, revision: current.geometry.revision,
  });
  await apiRequest(page, 'POST', '/growing-area-geometry/confirm/', { token: preview.token, request_id: crypto.randomUUID() });
  const rejected = page.waitForResponse(response => response.url().endsWith('/revert/'));
  await undo(compact).tap();
  expect((await rejected).status()).toBe(409);
  await expect(alert).toHaveText('Die Änderung lässt sich nicht mehr rückgängig machen, weil danach weiter geändert wurde.');
  await expect(undo(compact)).toBeDisabled();
  await expect(redo(compact)).toBeDisabled();
  expect(await apiRequest(page, 'GET', `/beds/${bed}/`)).toMatchObject({ width_m: 4 });
});

test('applies Planning clicked while an Undo request is still in flight (#2390)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-switch-while-saving', { loginAsAdmin: true });
  const { id: location } = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Schalthof', length_m: 25, width_m: 18,
  });
  const { id: field } = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location, name: 'Schaltparzelle', length_m: 16, width_m: 10,
  });
  const { id: bed } = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field, name: 'Schaltbeet', length_m: 5, width_m: 2,
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort/ }).click();
  await page.getByRole('option', { name: 'Schalthof' }).click();
  await toggleGraphicEdit(page);

  const desktop = page.getByTestId('graphical-history-tools');
  const undo = desktop.getByRole('button', { name: 'Rückgängig', exact: true });
  const point = await canvasInteractionPoint(page, `bed-rect-${bed}`);
  await page.mouse.click(point.x, point.y);
  const panel = page.getByTestId('graphical-area-dimensions');
  const width = panel.getByRole('textbox', { name: 'Breite (m)' });
  await width.fill('3');
  await width.press('Enter');
  await expect(undo).toBeEnabled();
  await width.press('Escape');
  const areasMode = page.getByRole('button', { name: 'Flächen bearbeiten', exact: true });
  const planningMode = page.getByRole('button', { name: 'Anbauplanung', exact: true });
  await expect(areasMode).toHaveAttribute('aria-pressed', 'true');

  let releaseRevert!: () => void;
  const revertHeld = new Promise<void>(resolve => { releaseRevert = resolve; });
  let revertIntercepted!: () => void;
  const sawRevert = new Promise<void>(resolve => { revertIntercepted = resolve; });
  await page.route('**/revert/', async route => {
    revertIntercepted();
    await revertHeld;
    await route.continue();
  }, { times: 1 });

  await undo.click();
  await sawRevert;
  await planningMode.click();
  // Still waiting on the in-flight undo response; mode must switch once it finishes.
  await expect(planningMode).toHaveAttribute('aria-pressed', 'false');
  releaseRevert();
  await expect(planningMode).toHaveAttribute('aria-pressed', 'true');
  await expect(areasMode).toHaveAttribute('aria-pressed', 'false');
  expect(await apiRequest(page, 'GET', `/beds/${bed}/`)).toMatchObject({ width_m: 2 });
});

