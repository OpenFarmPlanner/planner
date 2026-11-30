import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, selectGraphicDisplay } from './utils';

// A placed crop layout (#1582) appears in its bed: Planting details draws the
// generated rows at their spacing, the crop modes only the region.

test.use({ serviceWorkers: 'block' });

const shapes = (page: Page, prefix: string) => page.evaluate(start => {
  const stage = (window as unknown as { Konva?: { stages: Array<{ container(): HTMLElement; find(selector: string): Array<{
    getAttr(name: string): unknown; getClientRect(): { x: number; y: number; width: number; height: number };
  }> }> } }).Konva?.stages.find(item => item.container()?.isConnected);
  return (stage?.find('Rect, Line') ?? [])
    .filter(node => String(node.getAttr('data-testid') ?? '').startsWith(start))
    .map(node => ({ id: String(node.getAttr('data-testid')), kind: node.getAttr('data-layout-kind'), ...node.getClientRect() }));
}, prefix);

test('draws a generated row layout at its spacing in Planting details', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-crop-layouts', { loginAsAdmin: true });
  const year = new Date().getFullYear();
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', { name: 'Reihenhof' });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Reihenparzelle', location: location.id, length_m: 6, width_m: 4,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Reihenbeet', field: field.id, length_m: 3, width_m: 1.2,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Reihenmöhre', cultivation_type: 'direct_sowing', growth_duration_days: 300,
    row_spacing_m: 0.25, distance_within_row_m: 0.04,
  });
  const plan = await apiRequest<{ id: number; plants_count: number }>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: crop.id, planting_date: `${year}-01-02`, cultivation_type: 'direct_sowing',
    layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1.2, length_m: 3 },
  });
  expect(plan.plants_count).toBe(300);

  await page.clock.setFixedTime(new Date(year, 3, 1, 12));
  await page.goto('/app/fields-beds');
  await page.getByRole('button', { name: 'Grafik', exact: true }).click();
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Reihenhof', exact: true }).click();
  await selectGraphicDisplay(page, 'Pflanzdetails');
  await expect.poll(async () => (await shapes(page, `crop-layout-row-${plan.id}`)).length).toBe(4);
  const [region] = await shapes(page, `crop-layout-region-${plan.id}`);
  expect(region.kind).toBe('rows');
  const rows = await shapes(page, `crop-layout-row-${plan.id}`);
  // Four rows 25 cm apart across a 1.2 m wide bed, each 75 plants × 4 cm = 3 m long.
  const across = rows.map(row => (region.width > region.height ? row.y : row.x)).sort((a, b) => a - b);
  const gaps = across.slice(1).map((value, index) => value - across[index]);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1);

  await selectGraphicDisplay(page, 'Kulturen');
  // The crop modes load their own plans: wait for the simplified region, then check it has no rows.
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`)).length).toBe(1);
  expect(await shapes(page, `crop-layout-row-${plan.id}`)).toHaveLength(0);
  await selectGraphicDisplay(page, 'Aufgaben');
  await expect.poll(async () => (await shapes(page, `crop-layout-region-${plan.id}`)).length).toBe(0);
});
