import { expect, test } from '@playwright/test';
import type { Bed, Crop, Field, Location, PlantingPlan, Season } from '../src/api/types';
import { apiRequest, loginWithDeterministicProject } from './utils';

test.use({ serviceWorkers: 'block' });

test('projects all planting patterns and preserves season totals when the List is filtered or collapsed', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await loginWithDeterministicProject(page, request, 'growing-area-planned-counts', {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  const { results: seasons } = await apiRequest<{ results: Season[] }>(page, 'GET', '/seasons/');
  const season = seasons.find(item => item.start_date <= '2026-05-15' && item.end_date >= '2026-05-15')!;
  const site = await apiRequest<Location>(page, 'POST', '/locations/', { name: 'A1 Zählgarten' });
  const field = await apiRequest<Field>(page, 'POST', '/fields/', {
    name: 'Zählparzelle', location: site.id, width_m: 20, length_m: 20,
  });
  const bed = await apiRequest<Bed>(page, 'POST', '/beds/', {
    name: 'Zählbeet', field: field.id, width_m: 2, length_m: 8,
  });
  const crop = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: 'Zählmöhre', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
    row_spacing_m: 0.25, distance_within_row_m: 0.4, growth_duration_days: 50,
  });
  const createPlan = (fields: Partial<PlantingPlan>) => apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    crop: crop.id, season: season.id, planting_date: '2026-05-15', cultivation_type: 'direct_sowing', ...fields,
  }, season.id);
  const orchard = await createPlan({ site: site.id, placement_mode: 'individual_site', individual_count: 176 });
  const parcel = await createPlan({ parcel: field.id, placement_mode: 'individual_parcel', individual_count: 20 });
  const rectangle = await createPlan({
    bed: bed.id, layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1, length_m: 4, procedural: true },
  });
  const individual = await createPlan({
    bed: bed.id, placement_mode: 'individual_bed', individual_positions: [{ x_m: 1.5, y_m: 5 }, { x_m: 1.5, y_m: 6 }],
  });
  expect(rectangle.plants_count).toBe(40);

  await page.goto('/app/fields-beds');
  const grid = page.getByRole('grid');
  const row = (id: string | number) => grid.locator(`[role="row"][data-id="${id}"]`);
  const planRow = (plan: PlantingPlan) => row(`individual-plan-${plan.id}`);
  const count = (id: string | number) => row(id).locator('[data-field="individualPlantCount"]');
  const siteRow = row(`location-${site.id}`);
  const fieldRow = row(`field-${field.id}`);
  const bedRow = row(bed.id!);
  const countHeader = grid.locator('[role="columnheader"][data-field="individualPlantCount"]');
  await expect(siteRow).toBeVisible();
  await expect(countHeader).toHaveCount(0);
  await page.getByRole('button', { name: 'Spalten', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Pflanzen', exact: true }).check();
  const search = page.getByRole('searchbox', { name: 'Anbauflächen durchsuchen' });
  await search.click();
  await expect(count(`location-${site.id}`)).toHaveText('≈ 238');
  const collapse = siteRow.getByRole('button', { name: 'Eintrag zuklappen', exact: true });
  if (await collapse.isVisible()) await collapse.click();
  await expect(fieldRow).toHaveCount(0);
  await expect(planRow(rectangle)).toHaveCount(0);
  await search.fill('Zählmöhre');
  await expect(count(`location-${site.id}`)).toHaveText('≈ 238');
  await expect(count(`field-${field.id}`)).toHaveText('≈ 62');
  await expect(count(bed.id!)).toHaveText('≈ 42');
  for (const [plan, expected] of [[orchard, '176'], [parcel, '20'], [rectangle, '≈ 40'], [individual, '2']] as const) {
    await expect(planRow(plan).getByRole('img', { name: 'Kultur', exact: true })).toBeVisible();
    await expect(count(`individual-plan-${plan.id}`)).toHaveText(expected);
    await expect(planRow(plan).locator('[data-field="area_sqm"]')).toHaveText('');
  }
  await expect(planRow(orchard)).toContainText('176 noch nicht positioniert');
  await planRow(rectangle).locator('[data-field="name"]').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Einzelpflanzen bearbeiten' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Löschen', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await search.clear();
  await page.reload();
  await expect(countHeader).toBeVisible();
  await expect(count(`location-${site.id}`)).toHaveText('≈ 238');

  for (const parent of [siteRow, fieldRow, bedRow]) {
    await expect(parent).toBeVisible();
    const expand = parent.getByRole('button', { name: 'Eintrag aufklappen', exact: true });
    if (await expand.isVisible()) await expand.click();
  }
  await expect(planRow(rectangle)).toBeVisible();

  // The rectangle remains one row after a normal layout update.
  const resized = await apiRequest<PlantingPlan>(page, 'PATCH', `/planting-plans/${rectangle.id}/`, {
    layout: { ...rectangle.layout, width_m: 1.5 },
  }, season.id);
  expect(resized.plants_count).toBe(60);
  await page.reload();
  await search.fill('Zählmöhre');
  await expect(planRow(rectangle)).toHaveCount(1);
  await expect(count(`location-${site.id}`)).toHaveText('≈ 258');
  await expect(count(bed.id!)).toHaveText('≈ 62');

  await page.setViewportSize({ width: 375, height: 850 });
  await search.fill('Zählmöhre');
  const mobileSite = page.locator(`[data-hierarchy-mobile-row-id="location-${site.id}"]`);
  const mobilePlan = page.locator(`[data-hierarchy-mobile-row-id="individual-plan-${rectangle.id}"]`);
  await expect(mobileSite).toContainText('Geplante Pflanzen ≈ 258');
  await expect(mobilePlan.getByRole('img', { name: 'Kultur', exact: true })).toBeVisible();
  await expect(mobilePlan).toContainText('Geplante Pflanzen ≈ 60');
});

test('marks partial totals and recomputes them on a season switch with a continuing plan', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await loginWithDeterministicProject(page, request, 'growing-area-partial-plant-counts', {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  const { results: seasons } = await apiRequest<{ results: Season[] }>(page, 'GET', '/seasons/');
  const season = seasons.find(item => item.start_date <= '2026-05-15' && item.end_date >= '2026-05-15')!;
  const following = seasons.find(item => item.start_date > season.end_date)!;
  const site = await apiRequest<Location>(page, 'POST', '/locations/', { name: 'Saisonbeispiel' });
  const parcel = await apiRequest<Field>(page, 'POST', '/fields/', { name: 'Nord', location: site.id, width_m: 20, length_m: 20 });
  const bed = await apiRequest<Bed>(page, 'POST', '/beds/', { name: 'Mengenbeet', field: parcel.id, width_m: 2, length_m: 8 });
  const knownCrop = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: 'Messkarotte', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
    row_spacing_m: 0.25, distance_within_row_m: 0.4, growth_duration_days: 30,
  });
  const unknownCrop = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: 'Kultur ohne Abstände', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  const perennial = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: 'Mehrjähriger Zählbaum', life_cycle: 'perennial', standing_time_years: 3, cultivation_types: ['pre_cultivation'],
  });
  const createPlan = (input: Partial<PlantingPlan>) => apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    season: season.id, bed: bed.id, crop: knownCrop.id, cultivation_type: 'direct_sowing', ...input,
  }, season.id);
  const area = await createPlan({ area_usage_sqm: 2, planting_date: '2026-03-15' });
  const rows = await createPlan({
    planting_date: '2026-06-15', layout: { kind: 'rows', x_m: 0, y_m: 0, width_m: 1, length_m: 2 },
  });
  const unknown = await createPlan({ crop: unknownCrop.id, area_usage_sqm: 2, planting_date: '2026-09-15' });
  const continued = await createPlan({
    bed: null, site: site.id, placement_mode: 'individual_site', crop: perennial.id, cultivation_type: 'pre_cultivation',
    planting_date: '2026-04-15', individual_count: 3,
  });
  expect(area.plants_count).toBe(20);
  expect(rows.plants_count).toBeGreaterThan(0);
  expect(unknown.plants_count).toBeNull();
  await page.goto('/app/fields-beds');
  await page.evaluate(() => localStorage.setItem('tableColumns.fieldsBedsHierarchy', JSON.stringify({ individualPlantCount: true })));
  await page.reload();
  await page.getByRole('searchbox', { name: 'Anbauflächen durchsuchen' }).fill('Saisonbeispiel');
  const grid = page.getByRole('grid');
  const count = (id: string) => grid.locator(`[role="row"][data-id="${id}"] [data-field="individualPlantCount"]`);
  const siteCount = count(`location-${site.id}`);
  await expect(siteCount).toHaveText(`≈ ${23 + rows.plants_count!} + …`);
  await expect(count(`individual-plan-${area.id}`)).toHaveText('≈ 20');
  await expect(count(`individual-plan-${rows.id}`)).toHaveText(String(rows.plants_count));
  await expect(count(`individual-plan-${unknown.id}`)).toHaveText('—');

  await page.evaluate(id => localStorage.setItem(`activeSeasonId:${localStorage.getItem('activeProjectId')}`, String(id)), following.id);
  await page.reload();
  await page.getByRole('searchbox', { name: 'Anbauflächen durchsuchen' }).fill('Saisonbeispiel');
  await expect(siteCount).toHaveText('3');
  await expect(count(`individual-plan-${continued.id}`)).toHaveText('3');
  await expect(count(`individual-plan-${rows.id}`)).toHaveCount(0);
});
