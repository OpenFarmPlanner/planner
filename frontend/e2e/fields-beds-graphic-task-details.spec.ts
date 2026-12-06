import { openPlanningDestination } from './planning-navigation';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PaginatedResponse, PlantingPlan, Task } from '../src/api/types';
import { apiRequest, canvasInteractionPoint, loginWithDeterministicProject, selectGraphicDisplay } from './utils';

test.use({ serviceWorkers: 'block' });

const layoutTask = 'Alle äußeren Blätter der Jungpflanzen auf Veränderungen kontrollieren';
const stemTask = 'Stammposition prüfen';
const undatedTask = 'Mulch nachlegen';

async function seed(page: Page, request: APIRequestContext, scenario: string) {
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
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
  const plan = { bed: bed.id, season: season.id, crop: crop.id, cultivation_type: 'direct_sowing', planting_date: '2026-05-01' };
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
    [layoutTask, '2026-05-15', layout.id], ['Ernte beginnen', '2027-01-29', layout.id],
    [stemTask, '2026-05-16', stem.id], [undatedTask, null, layout.id],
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
          await expect(rows.filter({ hasText: 'Ernte beginnen' })).toContainText('29.1.2027');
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
      await plantings.getByRole('button', { name: new RegExp(`Anbauplan ${fixture.layout}\\b`) }).press('Enter');
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: stemTask })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(target).toBeFocused();
      // The date filters cultivation phases. A layout with tasks can still be selected outside that period.
      await page.getByRole('button', { name: /^Stichtag für Kulturen · / }).click();
      const dialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
      await dialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
      await dialog.locator('input[type="date"]').fill('2026-03-01');
      await page.keyboard.press('Escape');
      await target.press('Enter');
      await preview.getByRole('button', { name: new RegExp(`Anbauplan ${fixture.layout}\\b`) }).press('Enter');
      await expect(rows).toHaveCount(2);
      await expect(rows.filter({ hasText: layoutTask })).toContainText('Heute');
    });
  });
}
