import { expect, test, type Page } from '@playwright/test';
import { apiRequest, loginWithDeterministicProject, selectProjectUnits } from './utils';

// US customary units (#3231, docs/units.md) for harvests, the yield overview and
// the crop calendar.

type Id = { id: number };
type SavedHarvest = Id & {
  quantity: string; unallocated_quantity: string;
  allocations: { planting_plan: number; quantity: string; harvested_area_sqm: string | null }[];
};

const LB = 0.45359237;
/** Whole ft² in m², without the binary noise that the API would refuse. */
const sqft = (value: number) => Number((value * 0.09290304).toFixed(10));
const post = <T extends Id = Id>(page: Page, path: string, data: Record<string, unknown>) => (
  apiRequest<T>(page, 'POST', path, data)
);

/** Three beds of 250 ft² with a plan of 50 ft² each, expected yield 1 lb/ft². */
async function seedFarm(page: Page, year = 2026) {
  const season = await post(page, '/seasons/', { start_date: `${year}-01-01`, end_date: `${year}-12-31` });
  const location = await post(page, '/locations/', { name: 'Pound Farm' });
  const field = await post(page, '/fields/', { name: 'East Field', location: location.id });
  const crop = await post(page, '/crops/', {
    name: 'Pound Squash', default_harvest_unit: 'kg', growth_duration_days: 60, harvest_duration_days: 30,
    cultivation_type: 'direct_sowing', expected_yield: 4.882, harvest_method: 'per_sqm',
  });
  const beds: Id[] = [];
  const plans: Id[] = [];
  for (const name of ['Bed A', 'Bed B', 'Bed C']) {
    const bed = await post(page, '/beds/', { name, field: field.id, area_sqm: sqft(250) });
    beds.push(bed);
    plans.push(await post(page, '/planting-plans/', {
      crop: crop.id, bed: bed.id, season: season.id, cultivation_type: 'direct_sowing',
      planting_date: `${year}-05-01`, area_usage_sqm: sqft(50),
    }));
  }
  await selectProjectUnits(page, 'us_customary');
  return { crop, plans, beds, season };
}

test('three shares of 1 lb fill a harvest of 3 lb and read back as typed', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-harvest', { loginAsAdmin: true });
  const { plans } = await seedFarm(page);
  await page.goto('/app/harvests');
  await page.getByRole('button', { name: 'Ernte hinzufügen' }).click();
  const form = page.getByRole('dialog', { name: 'Ernte hinzufügen' });
  await form.getByRole('combobox', { name: 'Kultur', exact: true }).fill('Pound Squash');
  await page.getByRole('option', { name: 'Pound Squash', exact: true }).click();
  await form.getByLabel('Erntedatum', { exact: true }).fill('2026-07-10');
  await expect(form.getByRole('combobox', { name: 'Einheit' })).toHaveText('Pfund (lb)');
  await form.getByRole('textbox', { name: 'Erntemenge' }).fill('3');
  for (const [index, bed] of ['Bed A', 'Bed B', 'Bed C'].entries()) {
    await form.getByRole('button', { name: 'Anbauplan zuordnen' }).click();
    await form.getByRole('combobox', { name: `Anbauplan ${index + 1}`, exact: true }).click();
    await page.getByRole('option', { name: new RegExp(bed) }).click();
    await form.getByRole('textbox', { name: 'Zugeordnete Menge' }).nth(index).fill('1');
  }
  await expect(form.getByText(/Übrig 0\slb/)).toBeVisible();
  const saved = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/harvests/'));
  await form.getByRole('button', { name: 'Speichern' }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const harvest = await response.json() as SavedHarvest;
  expect(Number(harvest.quantity)).toBe(1.36077711);
  expect(Number(harvest.unallocated_quantity)).toBe(0);
  expect(harvest.allocations.map(row => row.planting_plan).sort()).toEqual(plans.map(plan => plan.id).sort());
  expect(harvest.allocations.map(row => Number(row.quantity))).toEqual([LB, LB, LB]);
  await expect(form).toBeHidden();

  await page.reload();
  await expect(page.getByText(/Erfasste Gesamtmenge · 3\slb/)).toBeVisible();
  await page.getByRole('button', { name: /Ernteaktionen für Pound Squash/ }).click();
  await page.getByRole('menuitem', { name: 'Ernte bearbeiten' }).click();
  const edit = page.getByRole('dialog', { name: 'Ernte bearbeiten' });
  await expect(edit.getByRole('textbox', { name: 'Erntemenge' })).toHaveValue('3');
  for (const index of [0, 1, 2]) {
    await expect(edit.getByRole('textbox', { name: 'Zugeordnete Menge' }).nth(index)).toHaveValue('1');
  }
});

test('the yield overview shows lb and lb/ft²', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-yield', { loginAsAdmin: true });
  const { crop, plans } = await seedFarm(page);
  await post(page, '/harvests/', {
    crop: crop.id, unit: 'kg', date: '2026-07-10', quantity: String(100 * LB), note: '',
    allocations: [{ planting_plan: plans[0].id, quantity: String(100 * LB), harvested_area_sqm: String(sqft(50)) }],
  });

  await page.goto('/app/yield-overview');
  const plot = page.getByTestId('yield-chart-plot');
  await expect(plot).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pound Squash 150 lb$/ })).toBeVisible();
  await expect(page.getByText('0 lb', { exact: true })).toBeVisible();

  await page.getByRole('tab', { name: 'Saisons vergleichen' }).or(page.getByRole('button', { name: 'Saisonen vergleichen' })).first().click();
  await expect(page.getByText('150 ft²', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ertrag pro ft² nach Kultur' })).toBeVisible();
  await expect(page.getByRole('cell', { name: /^2 lb\/ft²/ })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/\bkg\b|\d m²/);
});

test('the calendar reports the capacity of a bed in ft² and accepts its free area', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'us-units-calendar', { loginAsAdmin: true });
  // Beds exist from today on, so the calendar knows their size only in a season that has not ended.
  const year = new Date().getFullYear();
  // The calendar opens at today: fix it so that both dragged bars are on screen.
  await page.clock.setFixedTime(new Date(year, 6, 15, 12));
  const { crop, beds, season } = await seedFarm(page, year);
  const later = await post(page, '/planting-plans/', {
    crop: crop.id, bed: beds[0].id, season: season.id, cultivation_type: 'direct_sowing',
    planting_date: `${year}-09-01`, area_usage_sqm: sqft(225),
  });

  await page.goto('/app/gantt-chart?view=field');
  const bar = page.locator(`[data-rmg-component="task"][data-task-id="plan-${later.id}-growth"]`);
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await page.getByRole('checkbox', { name: 'Flächenauslastung anzeigen' }).check();
  await page.getByRole('button', { name: 'Flächenverfügbarkeit für Bed A' }).click();
  const details = page.getByRole('dialog');
  await expect(details).toContainText('200 ft² frei von 250 ft² · 50 ft² belegt');
  await expect(details).not.toContainText(/\d m²/);
  await page.keyboard.press('Escape');
  await expect(details).toHaveCount(0);

  await page.locator('h1').first().click();
  await page.keyboard.press('Alt+e');
  await expect(page.getByRole('button', { name: 'Zeitraum verschieben' })).toHaveAttribute('aria-pressed', 'true');
  const first = page.locator('[data-rmg-component="task"][data-task-id$="-growth"]').first();
  const [from, to] = [await bar.boundingBox(), await first.boundingBox()];
  const [x, y] = [from!.x + from!.width / 2, from!.y + from!.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (to!.x - from!.x) / 2, y, { steps: 5 });
  await page.mouse.move(x + (to!.x - from!.x), y, { steps: 5 });
  await expect(page.getByRole('status').filter({ hasText: '25 ft² zu wenig verfügbar' })).toBeAttached();
  await page.mouse.up();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Verfügbare Restfläche: 200 ft²');
  await dialog.getByRole('button', { name: 'Restfläche übernehmen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => Number((
    await apiRequest<Id & { area_usage_sqm: string }>(page, 'GET', `/planting-plans/${later.id}/`)
  ).area_usage_sqm)).toBeCloseTo(sqft(200), 9);
});
