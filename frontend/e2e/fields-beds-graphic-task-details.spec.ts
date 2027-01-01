import { openPlanningDestination } from './planning-navigation';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PaginatedResponse, PlantingPlan, Task } from '../src/api/types';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, emptyCanvasPoint, graphicSelectionKeys, graphicZoom,
  loginWithDeterministicProject, selectGraphicDisplay,
} from './utils';

const layoutTask = 'Alle äußeren Blätter der Jungpflanzen auf Veränderungen kontrollieren';
const stemTask = 'Stammposition prüfen';
const undatedTask = 'Mulch nachlegen';
// Graphic offers no layout in a season that has ended.
const year = new Date().getFullYear();

async function seed(page: Page, request: APIRequestContext, scenario: string) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  await page.clock.setFixedTime(new Date(year, 4, 15, 12));
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const site = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Aufgabengarten' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Nordparzelle', location: site.id, width_m: 8, length_m: 10,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: field.id, name: 'Mischbeet', width_m: 4, length_m: 6,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Blattgemüse', cultivation_type: 'direct_sowing', growth_duration_days: 60,
  });
  const plan = { bed: bed.id, season: season.id, crop: crop.id, cultivation_type: 'direct_sowing', planting_date: `${year}-05-01` };
  const layout = await apiRequest<{ id: number }>(page, 'POST', '/planting-plans/', {
    ...plan, layout: { kind: 'area', x_m: 0.3, y_m: 0.4, width_m: 1, length_m: 1.5 },
  });
  const stem = await apiRequest<PlantingPlan & { id: number }>(page, 'POST', '/planting-plans/', {
    ...plan, placement_mode: 'individual_bed', individual_positions: [{ x_m: 3, y_m: 4 }],
  });
  for (const id of [layout.id, stem.id]) {
    const { results } = await apiRequest<PaginatedResponse<Task>>(page, 'GET', `/tasks/?planting_plan=${id}`);
    for (const task of results.filter(task => task.planting_plan === id && task.status === 'pending')) {
      await apiRequest(page, 'PATCH', `/tasks/${task.id}/`, { status: 'completed' });
    }
  }
  for (const [title, due_date, planting_plan] of [
    [layoutTask, `${year}-05-15`, layout.id], ['Ernte beginnen', `${year + 1}-01-29`, layout.id],
    [stemTask, `${year}-05-16`, stem.id], [undatedTask, null, layout.id],
  ]) {
    await apiRequest(page, 'POST', '/tasks/', { title, due_date, planting_plan, season: season.id });
  }
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Aufgabengarten', exact: true }).click();
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  return { bed: bed.id, layout: layout.id, stemPlan: stem.id, stem: stem.individual_positions![0].id };
}

for (const phone of [false, true]) {
  const size = phone ? 'phone' : 'desktop';
  test.describe(`Graphic task details on ${size}`, () => {
    test.use({ hasTouch: phone, viewport: phone ? { width: 375, height: 800 } : { width: 1440, height: 900 } });
    test('keeps canvas hover quiet and opens tasks for the exact bed, layout and plant', async ({ page, request }, info) => {
      const fixture = await seed(page, request, `graphic-task-details-${size}`);
      const preview = page.getByTestId('graphical-object-preview');
      const rows = preview.getByRole('listitem').filter({ has: page.getByRole('checkbox', { name: /als erledigt markieren/ }) });
      for (const [kind, shape, count, header] of [
        ['bed', `bed-rect-${fixture.bed}`, 3, ['Mischbeet', 'Beet · Nordparzelle', '4 × 6 m · 24 m²']],
        ['layout', `crop-layout-region-${fixture.layout}`, 3, ['Blattgemüse', 'Pflanzmuster · Mischbeet', '1 × 1,5 m']],
        ['plant', `individual-stem-${fixture.stem}`, 1, ['Blattgemüse', 'Pflanze 1 von 1 · Mischbeet']],
      ] as const) {
        const { x, y } = await canvasInteractionPoint(page, shape);
        await page.mouse.move(x, y, { steps: 4 });
        await expect(page.getByRole('tooltip')).toHaveCount(0);
        await expect(preview).toHaveCount(0);
        if (phone) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        await expect(rows).toHaveCount(count);
        // The selection's name, then its kind and parent, then its size (#2124).
        await expect(preview.getByRole('heading', { level: 2 })).toHaveText(header[0]);
        for (const line of header.slice(1)) await expect(preview).toContainText(line);
        if (kind !== 'layout') await expect(rows.filter({ hasText: stemTask })).toContainText('Morgen');
        if (kind !== 'plant') {
          await expect(rows.filter({ hasText: layoutTask })).toContainText('Heute');
          await expect(rows.filter({ hasText: 'Ernte beginnen' })).toContainText(`29.1.${year + 1}`);
        }
        // The checkbox comes first and the due date last in each row.
        const order = await rows.first().evaluate(row => [
          row.firstElementChild?.querySelector('input[type="checkbox"]') !== null,
          row.lastElementChild?.querySelector('time') !== null,
        ]);
        expect(order).toEqual([true, true]);
        await rows.first().scrollIntoViewIfNeeded();
        expect(await preview.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath(`${size}-selected-${kind}.png`) });
        await preview.getByRole('button', { name: 'Schließen', exact: true }).click();
      }
      const target = page.locator(`[data-graphical-object-target="bed:${fixture.bed}"]`);
      await target.press('Enter');
      // Two plantings of the same crop stay apart by their plan number, in the list and on each task.
      const plantings = preview.getByRole('region', { name: 'Pflanzungen' });
      await expect(plantings.getByRole('button', { name: new RegExp(`Blattgemüse ?· Anbauplan ${fixture.layout}\\b`) })).toBeVisible();
      await expect(rows.filter({ hasText: stemTask })).toContainText(`Blattgemüse · Anbauplan ${fixture.stemPlan}`);
      await expect(rows.filter({ hasText: layoutTask })).toContainText(`Blattgemüse · Anbauplan ${fixture.layout}`);
      await expect(preview.getByRole('button', { name: 'Pflanzen hinzufügen' })).toHaveCount(0);
      await expect(preview.getByRole('button', { name: 'Mehrere auswählen' })).toHaveCount(0);
      // The rest of the open tasks expand in place, and completing one keeps the count and rows in step.
      const url = page.url();
      await expect(preview.getByRole('status')).toHaveText('4 offene Aufgaben');
      await preview.getByRole('button', { name: '+1 weitere Aufgabe' }).click();
      await expect(rows).toHaveCount(4);
      await expect(rows.last()).toContainText(undatedTask);
      await expect(page).toHaveURL(url);
      await rows.filter({ hasText: undatedTask }).getByRole('checkbox').click();
      await expect(preview.getByRole('status')).toHaveText('3 offene Aufgaben');
      await expect(rows).toHaveCount(3);
      await expect(preview.getByRole('button', { name: /weitere Aufgabe|Weniger Aufgaben/ })).toHaveCount(0);
      // Completed group opens with the just-completed task listed first, ticked, and unticking reopens it (#2710).
      const completedToggle = preview.getByRole('button', { name: /erledigte Aufgabe/ });
      await expect(completedToggle).toHaveAttribute('aria-expanded', 'true');
      const completedList = preview.getByRole('list', { name: /erledigte Aufgabe/ });
      await expect(completedList.getByRole('listitem').first()).toContainText(undatedTask);
      const reopenBox = completedList.getByRole('checkbox', { name: `„${undatedTask}“ wieder öffnen` });
      await expect(reopenBox).toBeChecked();
      await reopenBox.hover();
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await reopenBox.click();
      await expect(preview.getByRole('status')).toHaveText('4 offene Aufgaben');
      await expect(rows).toHaveCount(4);
      await rows.filter({ hasText: undatedTask }).getByRole('checkbox').click();
      await expect(preview.getByRole('status')).toHaveText('3 offene Aufgaben');
      await plantings.getByRole('button', { name: new RegExp(`Anbauplan ${fixture.layout}\\b`) }).press('Enter');
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: stemTask })).toHaveCount(0);
      // Switching selection collapses the completed group by default (#2710).
      await expect(preview.getByRole('button', { name: /erledigte Aufgabe/ })).toHaveAttribute('aria-expanded', 'false');
      await page.keyboard.press('Escape');
      await expect(target).toBeFocused();
      // The date filters cultivation phases. A layout with tasks can still be selected outside that period.
      await page.getByRole('button', { name: /^Stichtag für Kulturen · / }).click();
      const dialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
      await dialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
      await dialog.locator('input[type="date"]').fill(`${year}-03-01`);
      await page.keyboard.press('Escape');
      await target.press('Enter');
      await preview.getByRole('button', { name: new RegExp(`Anbauplan ${fixture.layout}\\b`) }).press('Enter');
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: layoutTask })).toContainText('Heute');
    });
  });
}

/** The drawn screen rectangle of a canvas shape. */
const screenRect = (page: Page, testId: string) => page.evaluate(id => {
  const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
    .find(item => item.container().isConnected)!;
  const node = stage.findOne((item: import('konva').default.Node) => item.getAttr('data-testid') === id)!;
  const box = stage.container().getBoundingClientRect();
  const rect = node.getClientRect();
  return { x: box.x + rect.x, y: box.y + rect.y, width: rect.width, height: rect.height };
}, testId);

/** Whether a press at a screen point starts a selection box: free canvas, not an object that drags itself. */
const startsBox = (page: Page, point: { x: number; y: number }) => page.evaluate(({ x, y }) => {
  const stage = (window as unknown as { Konva: { stages: import('konva').default.Stage[] } }).Konva.stages
    .find(item => item.container().isConnected)!;
  const box = stage.container().getBoundingClientRect();
  if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') return false;
  for (let node = stage.getIntersection({ x: x - box.x, y: y - box.y }) as import('konva').default.Node | null;
    node && node !== stage; node = node.getParent()) {
    if (node.draggable()) return false;
  }
  return true;
}, point);

/** A plain mouse drag from free canvas that encloses only the given shape. */
async function boxAround(page: Page, testId: string) {
  const rect = await screenRect(page, testId);
  for (const margin of [6, 10, 14, 18]) {
    const from = { x: rect.x - margin, y: rect.y - margin };
    const to = { x: rect.x + rect.width + margin, y: rect.y + rect.height + margin };
    if (!await startsBox(page, from)) continue;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    return;
  }
  throw new Error(`No free canvas around ${testId}`);
}

/** Everything the inspector shows and offers, to compare selection gestures (#2336). */
async function inspected(page: Page, tasks: number) {
  const preview = page.getByTestId('graphical-object-preview');
  await expect(preview.getByRole('listitem').filter({ has: page.getByRole('checkbox') })).toHaveCount(tasks);
  return preview.evaluate(node => ({
    text: (node as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
    actions: [...node.querySelectorAll('button, a, input')].map(item => item.getAttribute('aria-label')
      || item.textContent?.trim() || item.getAttribute('type')),
  }));
}

test.describe('the same Graphic details for one object however it was selected (#2336)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('shows one layout or plant alike after a click, a box, a modifier or the keyboard', async ({ page, request }, info) => {
    const fixture = await seed(page, request, 'graphic-selection-inspector');
    const layout = `crop-layout-region-${fixture.layout}`;
    const plant = `individual-stem-${fixture.stem}`;
    const preview = page.getByTestId('graphical-object-preview');
    const group = page.getByRole('region', { name: 'Ausgewählte Pflanzmuster' });
    const plantBar = page.getByTestId('individual-plant-selection');
    const writes: string[] = [];
    page.on('request', item => {
      if (item.method() !== 'GET' && item.url().includes('/api/')) writes.push(`${item.method()} ${item.url()}`);
    });
    const click = async (testId: string, modifier?: 'ControlOrMeta' | 'Shift') => {
      const { x, y } = await canvasInteractionPoint(page, testId);
      if (modifier) await page.keyboard.down(modifier);
      await page.mouse.click(x, y);
      if (modifier) await page.keyboard.up(modifier);
    };
    const nothingSelected = async () => {
      await expect(preview).toHaveCount(0);
      await expect(group).toHaveCount(0);
      await expect(plantBar).toHaveCount(0);
      await expect.poll(() => graphicSelectionKeys(page)).toEqual([]);
    };

    // A click shows the layout's facts, tasks and actions.
    await click(layout);
    const clickedLayout = await inspected(page, 3);
    // The inspector edits the saved layout directly, without an edit command (#2349).
    expect(clickedLayout.actions).not.toContain('Pflanzmuster bearbeiten');
    expect(clickedLayout.text).toContain('Anbauwerte');
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${fixture.layout}`]);
    await preview.getByRole('button', { name: 'Schließen', exact: true }).click();
    await nothingSelected();

    // A box around only that layout shows exactly the same, not a summary of one.
    await boxAround(page, layout);
    expect(await inspected(page, 3)).toEqual(clickedLayout);
    await expect(group).toHaveCount(0);
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${fixture.layout}`]);
    await page.screenshot({ path: info.outputPath('layout-by-box-1440.png'), animations: 'disabled' });
    // Camera moves keep it.
    const zoom = await graphicZoom(page);
    await activateCanvasTool(page, 'Hineinzoomen');
    await expect.poll(() => graphicZoom(page)).toBeGreaterThan(zoom);
    await activateCanvasTool(page, 'Alles einpassen');
    expect(await inspected(page, 3)).toEqual(clickedLayout);

    // Adding the plant switches to the group summary; removing it again restores the layout's details.
    await click(plant, 'ControlOrMeta');
    await expect(group).toBeVisible();
    await expect(group).toContainText('1 Pflanzmuster');
    await expect(group).toContainText('1 Einzelpflanze');
    await expect(preview).toHaveCount(0);
    await click(plant, 'ControlOrMeta');
    await expect(group).toHaveCount(0);
    expect(await inspected(page, 3)).toEqual(clickedLayout);
    // Closing it ends the whole selection, like closing a clicked layout.
    await page.keyboard.press('Escape');
    await nothingSelected();

    // Ctrl/Cmd+click on the layout alone shows the same details as a plain click.
    await click(layout, 'ControlOrMeta');
    expect(await inspected(page, 3)).toEqual(clickedLayout);
    // A plain click elsewhere replaces it.
    await click(plant);
    const clickedPlant = await inspected(page, 1);
    await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Blattgemüse');
    await expect(preview).toContainText('Pflanze 1 von 1 · Mischbeet');
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([`stem:${fixture.stem}`]);
    await preview.getByRole('button', { name: 'Schließen', exact: true }).click();
    await nothingSelected();

    // The plant alike: a box around it, Shift+click, and Shift+Enter from the keyboard.
    await boxAround(page, plant);
    expect(await inspected(page, 1)).toEqual(clickedPlant);
    await expect(plantBar).toHaveCount(0);
    // A click on empty canvas closes it like a clicked plant.
    const empty = await emptyCanvasPoint(page);
    await page.mouse.click(empty.x, empty.y);
    await nothingSelected();
    await click(plant, 'Shift');
    expect(await inspected(page, 1)).toEqual(clickedPlant);
    await page.keyboard.press('Escape');
    await nothingSelected();
    await page.locator(`[data-graphical-object-target="plant:${fixture.stem}"]`).press('Shift+Enter');
    expect(await inspected(page, 1)).toEqual(clickedPlant);
    await page.keyboard.press('Escape');
    await nothingSelected();
    expect(writes).toEqual([]);

    // Another language shows the same rule.
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'en' });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await canvasInteractionPoint(page, layout);
    await boxAround(page, layout);
    await expect(preview.getByRole('heading', { level: 2 })).toHaveText('Blattgemüse');
    await expect(preview.getByRole('region', { name: 'Planting allocation' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Selected planting layouts' })).toHaveCount(0);
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'de' });
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

    test('shows the tapped layout alike when a touch selection holds only it', async ({ browserName, page, request }, info) => {
      test.skip(browserName !== 'chromium', 'The long press uses Chromium CDP.');
      const fixture = await seed(page, request, 'graphic-selection-inspector-phone');
      const layout = `crop-layout-region-${fixture.layout}`;
      const preview = page.getByTestId('graphical-object-preview');
      const group = page.getByRole('region', { name: 'Ausgewählte Pflanzmuster' });
      const layoutPoint = await canvasInteractionPoint(page, layout);
      await page.touchscreen.tap(layoutPoint.x, layoutPoint.y);
      const tapped = await inspected(page, 3);
      await preview.getByRole('button', { name: 'Schließen', exact: true }).tap();
      await expect(preview).toHaveCount(0);

      // Start a touch selection from the long-press menu: one layout shows its details in the same sheet.
      const touch = await page.context().newCDPSession(page);
      const start = await canvasInteractionPoint(page, layout);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      const menu = page.getByRole('menu', { name: 'Blattgemüse' });
      await expect(menu).toBeVisible();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await menu.getByRole('menuitem', { name: 'Mehrere auswählen' }).tap();
      expect(await inspected(page, 3)).toEqual(tapped);
      await expect(group).toHaveCount(0);
      await page.screenshot({ path: info.outputPath('layout-by-touch-selection-375.png'), animations: 'disabled' });

      // A tap adds the plant to the group; another tap removes it and the layout's details return.
      const plant = await canvasInteractionPoint(page, `individual-stem-${fixture.stem}`);
      await page.touchscreen.tap(plant.x, plant.y);
      await expect(group).toBeVisible();
      await expect(preview).toHaveCount(0);
      const again = await canvasInteractionPoint(page, `individual-stem-${fixture.stem}`);
      await page.touchscreen.tap(again.x, again.y);
      await expect(group).toHaveCount(0);
      expect(await inspected(page, 3)).toEqual(tapped);
      await expect.poll(() => graphicSelectionKeys(page)).toEqual([`layout:${fixture.layout}`]);

      // Closing the details ends the touch selection: the next tap selects only the plant.
      await preview.getByRole('button', { name: 'Schließen', exact: true }).tap();
      await expect(preview).toHaveCount(0);
      await expect.poll(() => graphicSelectionKeys(page)).toEqual([]);
      const last = await canvasInteractionPoint(page, `individual-stem-${fixture.stem}`);
      await page.touchscreen.tap(last.x, last.y);
      await expect(preview).toContainText('Pflanze 1 von 1 · Mischbeet');
      await expect(group).toHaveCount(0);
    });
  });
});
