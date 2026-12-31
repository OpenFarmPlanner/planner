import { openPlanningDestination } from './planning-navigation';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type Konva from 'konva';
import type { LocationLayoutsResponse, PaginatedResponse, YoungPlantDemand } from '../src/api/types';
import {
  activateCanvasTool, apiRequest, canvasInteractionPoint, continueIndividualPlacement, expandCompactCanvasTools, graphicWorkspaceToolbar, individualPlantsPanel, loginWithDeterministicProject, openAddIndividualPlants, pausePlacement, placementTool, selectGraphicDisplay, toggleGraphicEdit, waitForGraphicWriteIdle,
} from './utils';
import { at, drag, screenRect, settledTarget } from './graphic-planting-helpers';

type Stem = { id: string; x_m: number; y_m: number };
type Plan = {
  id: number; parcel: number | null; parcel_location_id: number; bed: number | null;
  site?: number | null;
  placement_mode: 'area' | 'individual_bed' | 'individual_parcel' | 'individual_site';
  individual_positions: Stem[]; plants_count: number; estimated_canopy_diameter_m: string;
  season: number; updated_at: string;
};

async function shape(page: Page, testId: string) {
  return page.evaluate(testId => {
    const konva = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva;
    const stage = konva?.stages.find(item => item.container()?.isConnected);
    const node = stage?.find('Circle, Ellipse, Rect, Group')
      .find(item => item.getAttr('data-testid') === testId);
    if (!stage || !node) return null;
    const bounds = node.getClientRect();
    const container = stage.container().getBoundingClientRect();
    return {
      world: node.getAbsolutePosition(stage),
      screen: { x: bounds.x + container.x, y: bounds.y + container.y, width: bounds.width, height: bounds.height },
      x_m: node.getAttr('data-x-m') as number | undefined,
      y_m: node.getAttr('data-y-m') as number | undefined,
      listened: node.listening(),
      movable: node.getParent()?.draggable(),
    };
  }, testId);
}

async function graphicalHit(page: Page, point: { x: number; y: number }) {
  return page.evaluate(({ x, y }) => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
      .find(item => item.container().isConnected)!;
    const bounds = stage.getContent().getBoundingClientRect();
    return stage.getIntersection({ x: Math.round(x - bounds.x), y: Math.round(y - bounds.y) })
      ?.getAttr('data-graphical-object-key') ?? null;
  }, point);
}

async function individualPlans(page: Page, locationId: number) {
  const data = await apiRequest<{ results: Plan[] }>(
    page, 'GET', `/planting-plans/?individual_location=${locationId}`,
  );
  return data.results;
}

async function openStemDraft(page: Page, stemId: string) {
  await page.locator(`[data-graphical-object-target="plant:${stemId}"]`).press('Enter');
  await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' }).click();
  const panel = individualPlantsPanel(page);
  await expect(panel).toHaveAccessibleName('Positionen bearbeiten');
  return panel;
}

function waitForStemTranslation(page: Page) {
  return page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/graphic-translation/'));
}

async function distanceGuide(page: Page) {
  return page.evaluate(() => {
    const konva = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva;
    const stage = konva?.stages.find(item => item.container()?.isConnected);
    const guide = stage?.findOne(node => node.getAttr('data-testid') === 'individual-distance-guide');
    return guide ? { snapped: guide.getAttr('data-snapped'), label: guide.findOne<Konva.Text>('Text')?.text() } : null;
  });
}

test('saves single plants into the one matching plan and asks once when several plans match', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const year = new Date().getFullYear();
  await page.clock.setFixedTime(new Date(year, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'graphic-append-individuals', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { length_m: 12, width_m: 10 });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Parzelle für neue Pflanzen', location: site.id, length_m: 8, width_m: 6,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: `${year}-01-01`, end_date: `${year}-12-31`,
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Einzelpflanzen zum Ergänzen', life_cycle: 'annual', growth_duration_days: 60,
    cultivation_types: ['direct_sowing'],
  });
  const existing = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, parcel: parcel.id, planting_date: `${year}-05-15`,
    cultivation_type: 'direct_sowing', individual_count: 5,
    individual_positions: [{ x_m: 1, y_m: 1 }, { x_m: 2, y_m: 1 }, { x_m: 3, y_m: 1 }],
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  const panel = individualPlantsPanel(page);
  const question = panel.getByRole('combobox', { name: /Zu welchem Anbauplan\?/ });
  const click = async (positions: number[]) => {
    await openAddIndividualPlants(page, 'Einzelpflanzen zum Ergänzen');
    await activateCanvasTool(page, 'Alles einpassen');
    const plotId = `field-rect-${parcel.id}`;
    await expect.poll(() => shape(page, plotId)).not.toBeNull();
    const { screen } = (await shape(page, plotId))!;
    for (const fraction of positions) {
      const at = { x: screen.x + screen.width * fraction, y: screen.y + screen.height * 0.62 };
      await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, at)).toBe('CANVAS');
      await page.mouse.move(at.x, at.y);
      await expect(panel.getByRole('status').filter({ hasText: 'Anbaufläche · Parzelle für neue Pflanzen' })).toBeVisible();
      await page.mouse.click(at.x, at.y);
    }
  };
  const writes: string[] = [];
  page.on('response', response => {
    if (response.request().method() === 'POST' && response.url().endsWith('/graphic-placement/')) writes.push(response.url());
  });

  // One matching plan: every plant joins it at once, with one checked write each and no Save step.
  await click([0.3, 0.5, 0.7]);
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fertig', exact: true })).toBeEnabled();
  await expect.poll(async () => (await individualPlans(page, site.id))[0].individual_positions.length).toBe(6);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  const [updated] = await individualPlans(page, site.id);
  expect(updated).toMatchObject({ id: existing.id, plants_count: 8, pending_plants_count: 2 });
  expect(updated.individual_positions.slice(0, 3)).toEqual(existing.individual_positions);
  expect(writes).toHaveLength(3);

  // Several matching plans: the first plant waits unsaved until the grower answers once.
  const second = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, parcel: parcel.id, planting_date: `${year}-05-15`,
    cultivation_type: 'direct_sowing', individual_count: 2, individual_positions: [{ x_m: 1, y_m: 4 }],
  });
  await page.reload();
  writes.length = 0;
  await click([0.38]);
  await expect(question).toBeVisible();
  await expect(page.getByRole('button', { name: 'Abbrechen', exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  await question.click();
  await expect(page.getByRole('option', { name: 'Neuen Anbauplan anlegen' })).toBeVisible();
  await page.getByRole('option', { name: 'Neuen Anbauplan anlegen' }).click();
  await expect(question).toHaveCount(0);
  await expect.poll(async () => (await individualPlans(page, site.id)).length).toBe(3);
  const created = (await individualPlans(page, site.id)).find(item => ![existing.id, second.id].includes(item.id))!;
  expect(created.individual_positions).toHaveLength(1);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();

  await click([0.57]);
  await expect(question).toBeVisible();
  await question.click();
  await page.getByRole('option').filter({ hasText: `Anbauplan Nr. ${new Intl.NumberFormat('de-DE').format(created.id)} ·` }).click();
  await expect.poll(async () => (await individualPlans(page, site.id)).find(item => item.id === created.id)
    ?.individual_positions.length).toBe(2);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await activateCanvasTool(page, 'Rückgängig');
  await expect.poll(async () => (await individualPlans(page, site.id)).find(item => item.id === created.id)
    ?.individual_positions.length).toBe(1);
  await page.reload();
  const after = await individualPlans(page, site.id);
  expect(after).toHaveLength(3);
  expect(after.find(item => item.id === existing.id)?.individual_positions).toEqual(updated.individual_positions);
  expect(after.find(item => item.id === second.id)?.individual_positions).toHaveLength(1);
});

test('snaps and moves an individual stem with centimetre precision at the metric limit', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'deep-metric-plant-placement', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { length_m: 12, width_m: 10, snap_to_path_spacing: true });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    name: 'Kleine Parzelle', location: site.id, length_m: 3, width_m: 2,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    name: 'Pflanzbeet', field: parcel.id, length_m: 1.2, width_m: 1,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Zentimetergenaue Kultur', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['direct_sowing'],
    distance_within_row_cm: 20, row_spacing_cm: 20, estimated_canopy_diameter_m: 0.25,
  });
  const reference = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, placement_mode: 'individual_bed', planting_date: '2026-05-01',
    cultivation_type: 'direct_sowing', individual_positions: [{ x_m: 0.5, y_m: 0.4 }],
  });
  const [anchor] = reference.individual_positions;
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  const bedTarget = page.getByRole('button', { name: 'Beet · Pflanzbeet' });
  const focusBed = async () => {
    await bedTarget.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Auf Auswahl zoomen', exact: true }).press('Enter');
    const collapse = await expandCompactCanvasTools(page);
    await expect(page.getByRole('button', { name: 'Hineinzoomen', exact: true })).toBeDisabled();
    await collapse?.click();
  };
  await focusBed();
  await openAddIndividualPlants(page, 'Zentimetergenaue Kultur');
  const panel = individualPlantsPanel(page);
  await page.getByTestId('graphical-canvas-tools').getByRole('button', {
    name: /^(Alles einpassen|Weitere Grafikwerkzeuge)$/,
  }).first().focus();
  const referenceShape = `individual-stem-${anchor.id}`;
  await expect.poll(() => shape(page, referenceShape)).not.toBeNull();
  const center = centre((await shape(page, referenceShape))!.screen);
  const probe = { x: center.x + 103, y: center.y };
  await expect.poll(() => page.evaluate(({ x, y }) => {
    if (document.elementFromPoint(x, y)?.tagName !== 'CANVAS') return null;
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    if (!stage) return null;
    const canvas = stage.getContent().getBoundingClientRect();
    return stage.getIntersection({ x: x - canvas.x, y: y - canvas.y })?.getAttr('data-testid');
  }, probe)).toBe('individual-free-placement-surface');
  // The pointer rests on the drawing after the Add plants dialog closes (#1993); approach the probe like a real hover.
  await page.mouse.move(probe.x, probe.y, { steps: 4 });
  await expect.poll(() => distanceGuide(page)).toMatchObject({ snapped: true });
  await page.keyboard.down('Shift');
  await expect.poll(() => distanceGuide(page)).toMatchObject({ snapped: false });
  await page.keyboard.up('Shift');
  // The plant saves as soon as it is placed (#2716).
  const save = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/graphic-placement/'));
  await page.mouse.click(probe.x, probe.y);
  const response = await save;
  expect(response.status(), await response.text()).toBe(200);
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  const { plans: [placed] } = await response.json() as { plans: Plan[] };
  expect(placed.bed).toBe(bed.id);
  const [stem] = placed.individual_positions;
  expect(Math.hypot(stem.x_m - anchor.x_m, stem.y_m - anchor.y_m)).toBeCloseTo(0.2, 2);
  await page.reload();
  await openStemDraft(page, stem.id);
  const start = await canvasInteractionPoint(page, `individual-stem-${stem.id}`);
  await page.keyboard.down('Shift');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 15, start.y, { steps: 3 });
  await page.mouse.move(start.x + 5, start.y, { steps: 2 });
  const translation = waitForStemTranslation(page);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const moved = await translation;
  expect(moved.status(), await moved.text()).toBe(200);
  const updated = await apiRequest<Plan>(page, 'GET', `/planting-plans/${placed.id}/`);
  const [next] = updated.individual_positions;
  expect(updated.bed).toBe(bed.id);
  expect(Math.hypot(next.x_m - stem.x_m, next.y_m - stem.y_m)).toBeCloseTo(0.01, 3);
  await page.screenshot({ path: testInfo.outputPath('individual-stem-centimetre-zoom.png') });
});

test('places stems at three actual parents as three plans and lets a dragged stem join the matching plan', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'graphic-free-placement', {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  const { results: fields } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/fields/');
  const { results: beds } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/beds/');
  const site = locations.find(location => location.name === 'Hofgarten')!;
  const parcel = fields.find(field => field.name === 'Frühbeete Nord')!;
  const bed = beds.find(bed => bed.name === 'Salat 1')!;
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Einzelpflanzen für freie Platzierung', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Hofgarten', exact: true }).click();
  await openAddIndividualPlants(page, 'Einzelpflanzen für freie Platzierung');
  const panel = individualPlantsPanel(page);
  const placed: Plan[] = [];
  page.on('response', async response => {
    if (response.request().method() !== 'POST' || !response.url().endsWith('/graphic-placement/')) return;
    placed.push(...(await response.json() as { plans: Plan[] }).plans);
  });
  const scenePoint = async (id: string, relativeX: number, relativeY: number) => {
    await expect.poll(() => shape(page, id)).not.toBeNull();
    const { screen } = (await shape(page, id))!;
    return { x: screen.x + screen.width * relativeX, y: screen.y + screen.height * relativeY };
  };
  for (const [key, name, x, y] of [
    [`location-boundary-${site.id}`, site.name, 0.50, 0.90],
    [`field-rect-${parcel.id}`, parcel.name, 0.25, 0.72],
    [`bed-rect-${bed.id}`, bed.name, 0.50, 0.50],
  ] as const) {
    const at = await scenePoint(key, x, y);
    await expect.poll(() => page.evaluate(point => document.elementFromPoint(point.x, point.y)?.tagName, at)).toBe('CANVAS');
    await page.mouse.move(at.x, at.y);
    await expect(panel.getByRole('status').filter({ hasText: `Anbaufläche · ${name}` })).toBeVisible();
    await page.mouse.click(at.x, at.y);
  }
  // Every growing area gets its own plan with one checked write for its plant (#2716).
  await expect.poll(() => placed).toHaveLength(3);
  expect(placed.map(plan => plan.placement_mode)).toEqual(['individual_site', 'individual_parcel', 'individual_bed']);
  const plans = placed;
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(panel).toHaveCount(0);
  const original = plans[0];
  const stem = original.individual_positions[0];
  await openStemDraft(page, stem.id);
  await activateCanvasTool(page, 'Alles einpassen');
  const from = await scenePoint(`individual-stem-${stem.id}`, 0.5, 0.5);
  const to = await scenePoint(`field-rect-${parcel.id}`, 0.25, 0.72);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  const moved = page.waitForResponse(/\/graphic-move\/$/);
  await page.mouse.up();
  const response = await moved;
  expect(response.ok()).toBe(true);
  // The parcel already holds the matching plan of the same placement, so the plant joins it (#2126).
  const { plans: [merged], retired_plans: retired } = await response.json() as { plans: Plan[]; retired_plans: number[] };
  expect(retired).toEqual([original.id]);
  const updated = await apiRequest<Plan>(page, 'GET', `/planting-plans/${plans[1].id}/`);
  expect(updated).toMatchObject({ id: merged.id, placement_mode: 'individual_parcel', parcel: parcel.id, plants_count: 2 });
  expect(updated.individual_positions.map(item => item.id)).toEqual([plans[1].individual_positions[0].id, stem.id]);
  await page.reload();
  await expect.poll(() => shape(page, `individual-stem-${stem.id}`)).not.toBeNull();
});

test('snaps to an occupied neighbouring bed, previews its parent and supports Shift bypass', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'graphic-stem-spacing', {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  const { results: sites } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  const site = sites.find(item => item.name === 'Hofgarten')!;
  const { results: beds } = await apiRequest<{ results: { id: number; name: string; field: number }[] }>(page, 'GET', '/beds/');
  const bed = beds.find(item => item.name === 'Salat 1')!;
  const { results: seasons } = await apiRequest<PaginatedResponse<{ id: number; start_date: string }>>(page, 'GET', '/seasons/');
  const season = seasons.find(item => item.start_date === '2026-01-01')!;
  const anchorCrop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Mehrjährige Referenzpflanze', life_cycle: 'perennial', standing_time_years: 10,
    cultivation_types: ['direct_sowing'],
  });
  const anchor = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: anchorCrop.id, bed: bed.id, placement_mode: 'individual_bed', planting_date: '2026-05-01',
    cultivation_type: 'direct_sowing', individual_positions: [{ x_m: 0.37, y_m: 2.3 }],
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Kultur mit Pflanzabstand', life_cycle: 'annual', growth_duration_days: 30,
    cultivation_types: ['direct_sowing'], distance_within_row_cm: 210, row_spacing_cm: 90,
    estimated_canopy_diameter_m: 4.8,
  });
  await page.goto(`/app/fields-beds?individualPlan=${anchor.id}&locationId=${site.id}`);
  await expect(page.getByTestId('graphical-object-preview')).toBeVisible();
  await page.keyboard.press('Escape');
  const panel = individualPlantsPanel(page);
  await openAddIndividualPlants(page, 'Kultur mit Pflanzabstand');
  await activateCanvasTool(page, 'Alles einpassen');
  const status = panel.getByRole('status').filter({ hasText: 'Anbaufläche ·' });
  const stemTestId = `individual-stem-${anchor.individual_positions[0].id}`;
  await expect.poll(() => shape(page, stemTestId)).not.toBeNull();
  const nearBed = async () => {
    const stem = centre((await shape(page, stemTestId))!.screen);
    const bedShape = (await shape(page, `bed-rect-${bed.id}`))!.screen;
    const along = bedShape.width > bedShape.height ? 'x' : 'y';
    const longEdge = Math.max(bedShape.width, bedShape.height);
    const direction = Math.sign(stem[along] - centre(bedShape)[along]);
    return { ...stem, [along]: stem[along] + direction * 2.38 * longEdge / 12 };
  };
  let pointer = await nearBed();
  await page.mouse.move(pointer.x, pointer.y);
  await expect(status).toContainText('Salat 1');
  await expect.poll(() => distanceGuide(page)).toEqual({ snapped: true, label: '2,1 m' });
  await page.keyboard.down('Shift');
  await expect(status).toContainText('Frühbeete Nord');
  await expect.poll(() => distanceGuide(page)).toMatchObject({ snapped: false });
  await page.keyboard.up('Shift');
  await expect(status).toContainText('Salat 1');
  await expect.poll(() => distanceGuide(page)).toEqual({ snapped: true, label: '2,1 m' });
  await testInfo.attach('stem-spacing-parent-preview', { body: await page.screenshot(), contentType: 'image/png' });
  pointer = await nearBed();
  await expect.poll(() => page.evaluate(point => document.elementFromPoint(point.x, point.y)?.tagName, pointer)).toBe('CANVAS');
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await expect(status).toContainText('Salat 1');
  const save = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/graphic-placement/'));
  await page.mouse.up();
  const saved = await save;
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect.poll(() => distanceGuide(page)).toBeNull();
  expect(saved.status(), await saved.text()).toBe(200);
  const { plans: [placed] } = await saved.json() as { plans: Plan[] };
  expect(placed).toMatchObject({ crop: crop.id, bed: bed.id });
  const [point] = placed.individual_positions;
  expect(Math.hypot(point.x_m - 0.37, point.y_m - 2.3)).toBeCloseTo(2.1, 2);
  await page.reload();
  const persisted = await apiRequest<Plan>(page, 'GET', `/planting-plans/${placed.id}/`);
  expect(persisted.individual_positions).toEqual([point]);

  await openStemDraft(page, point.id);
  await activateCanvasTool(page, 'Alles einpassen');
  const placedTestId = `individual-stem-${point.id}`;
  const original = await canvasInteractionPoint(page, placedTestId);
  const parcel = (await shape(page, `field-rect-${bed.field}`))!.screen;
  const free = { x: parcel.x + 0.25 * parcel.width, y: parcel.y + 0.65 * parcel.height };
  const movingOff = page.waitForResponse(/\/graphic-move\/$/);
  await dragScreen(page, original, { x: free.x - original.x, y: free.y - original.y });
  const firstResponse = await movingOff;
  expect((await firstResponse.json()).plans[0]).toMatchObject({ parcel: bed.field, bed: null });
  await openStemDraft(page, point.id);
  await activateCanvasTool(page, 'Alles einpassen');
  const movedStem = await canvasInteractionPoint(page, placedTestId);
  pointer = await nearBed();
  await page.mouse.move(movedStem.x, movedStem.y);
  await page.mouse.down();
  await page.mouse.move(pointer.x, pointer.y, { steps: 12 });
  await expect.poll(() => distanceGuide(page)).toEqual({ snapped: true, label: '2,1 m' });
  await expectCanopyCentered(page, point.id);
  const movingBack = page.waitForResponse(/\/graphic-move\/$/);
  await page.mouse.up();
  const secondResponse = await movingBack;
  const movedBack = (await secondResponse.json()).plans[0] as Plan;
  expect(movedBack).toMatchObject({ id: placed.id, bed: bed.id, parcel: null, plants_count: 1 });
  const [afterDrag] = movedBack.individual_positions;
  expect(afterDrag.id).toBe(point.id);
  expect(Math.hypot(afterDrag.x_m - 0.37, afterDrag.y_m - 2.3)).toBeCloseTo(2.1, 2);
  await expect.poll(() => distanceGuide(page)).toBeNull();
  const untouched = await apiRequest<Plan>(page, 'GET', `/planting-plans/${anchor.id}/`);
  expect(untouched.individual_positions).toEqual(anchor.individual_positions);
});

test('creates a count-only plan from a location row and shows its pending count in List', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'location-row-individual-count', {
    demoProject: true, demoYear: 2026, loginAsAdmin: true,
  });
  const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
  const site = locations.find(location => location.name === 'Hofgarten')!;
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Standortpflanze aus der Liste', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  await page.goto('/app/fields-beds');
  const location = page.locator(`[role="row"][data-id="location-${site.id}"]`);
  await location.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Einzelpflanzen hinzufügen', exact: true }).click();
  const panel = individualPlantsPanel(page);
  await panel.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true }).click();
  await page.getByRole('option', { name: 'Standortpflanze aus der Liste', exact: true }).click();
  // Save stays enabled without a count and leads to the field (#2711).
  const count = panel.getByRole('textbox', { name: 'Genaue Pflanzenanzahl' });
  await expect(count).toHaveAttribute('aria-invalid', 'false');
  await panel.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(count).toBeFocused();
  await expect(count).toHaveAccessibleDescription('Gib eine Pflanzenanzahl ein oder setze mindestens eine Pflanze.');
  await count.fill('4');
  await expect(count).toHaveAttribute('aria-invalid', 'false');
  const saved = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/planting-plans/');
  await panel.getByRole('button', { name: 'Speichern', exact: true }).click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  const plan = await response.json() as Plan;
  expect(plan).toMatchObject({ crop: crop.id, site: site.id, bed: null, parcel: null, plants_count: 4,
    individual_positions: [], pending_plants_count: 4 });
  await openPlanningDestination(page, 'fields-beds');
  await expect(page.locator(`[role="row"][data-id="individual-plan-${plan.id}"]`)).toContainText('4 noch nicht positioniert');
  await page.goBack();
  await expect(page.getByTestId('graphical-workspace-controls')).toBeVisible();
  await expect(panel.getByRole('combobox', { name: 'Kultur (Sorte)' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('graphical-workspace-controls')).toBeVisible();
  await expect(panel.getByRole('combobox', { name: 'Kultur (Sorte)' })).toHaveCount(0);
});

test('places a pending stem in a measured parcel of an unmeasured location', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-placement-legacy-location', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: null, length_m: null });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Gemessene Parzelle', width_m: 14, length_m: 20,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Pflanze in gemessener Parzelle', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  const plan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, parcel: parcel.id, planting_date: '2026-05-01', cultivation_type: 'direct_sowing',
    individual_count: 2, individual_positions: [],
  });
  await page.goto(`/app/fields-beds?individualPlan=${plan.id}&locationId=${site.id}`);
  // A plan without positioned plants opens straight in its position editor, ready to place.
  const panel = individualPlantsPanel(page);
  await expect(panel).toHaveAccessibleName('Positionen bearbeiten');
  await expect(panel.getByRole('button', { name: 'Ganze Fläche füllen' })).toBeEnabled();
  await expect.poll(() => shape(page, 'individual-free-placement-surface')).not.toBeNull();
  const { screen } = (await shape(page, `field-rect-${parcel.id}`))!;
  await page.mouse.click(screen.x + screen.width / 2, screen.y + screen.height / 2);
  await expect(panel.getByText('1 noch nicht positioniert', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(panel).toHaveCount(0);
  const placed = await apiRequest<Plan>(page, 'GET', `/planting-plans/${plan.id}/`);
  expect(placed).toMatchObject({
    parcel: parcel.id, site: null, plants_count: 2, positioned_plants_count: 1, pending_plants_count: 1,
  });
  // Clearing only the position from the inspector keeps the plant planned and pending.
  const marker = await canvasInteractionPoint(page, `individual-stem-${placed.individual_positions[0].id}`);
  await page.mouse.click(marker.x, marker.y);
  const inspector = page.getByTestId('graphical-object-preview');
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('1 von 2 positioniert · 1 noch nicht positioniert');
  await inspector.getByRole('button', { name: 'Pflanze entfernen', exact: true }).click();
  const removal = page.getByRole('dialog', { name: 'Pflanze entfernen' });
  await removal.getByRole('radio', { name: /^Nur Position entfernen/ }).check();
  await removal.getByRole('button', { name: 'Nur Position entfernen', exact: true }).click();
  await expect.poll(async () => (await apiRequest<Plan>(page, 'GET', `/planting-plans/${plan.id}/`)).individual_positions).toEqual([]);
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({
    plants_count: 2, pending_plants_count: 2,
  });
});

const SIZE_MISSING = 'Pflanze nicht speicherbar: Dem Standort fehlen Länge und Breite. Trage beide unter „Anbauflächen“ in der Liste beim Standort ein.';

/** A measured parcel and bed at a location without length and width, the planting editor open on the bed (#3304). */
async function openUnsizedBedPlacement(page: Page, request: APIRequestContext, scenario: string, input: 'mouse' | 'touch') {
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: null, length_m: null });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Gemessene Parzelle', width_m: 6, length_m: 8,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: parcel.id, name: 'Gemessenes Beet', width_m: 1.2, length_m: 6,
  });
  await apiRequest(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Salat ohne Standortmaße', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 30, row_spacing_cm: 30,
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Salat ohne Standortmaße', input);
  const panel = individualPlantsPanel(page);
  await expect(placementTool(panel, 'Einzeln')).toHaveAttribute('aria-pressed', 'true');
  return { site, bed, crop, panel };
}

async function plansOfCrop(page: Page, crop: number) {
  const data = await apiRequest<{ results: (Plan & { crop: number })[] }>(page, 'GET', '/planting-plans/?page_size=200');
  return data.results.filter(plan => plan.crop === crop);
}

test('names the missing location size instead of keeping an unsaved single plant', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, crop, panel } = await openUnsizedBedPlacement(page, request, 'graphic-unsized-location', 'mouse');
  await expect(panel.getByText(SIZE_MISSING)).toHaveCount(0);

  await screenRect(page, 'individual-free-placement-surface');
  const { rect } = await settledTarget(page, `bed-rect-${bed.id}`);
  const inside = at(rect, 0.5, 0.5);
  await page.mouse.click(inside.x, inside.y);

  await expect(panel.getByText(SIZE_MISSING)).toBeVisible();
  await expect(panel.getByText('0 Einzelpflanzen', { exact: true })).toBeVisible();
  expect(await plansOfCrop(page, crop.id)).toEqual([]);

  // Outside the bed the click is answered too, and the message stays when the pointer leaves.
  await page.reload();
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Salat ohne Standortmaße');
  await screenRect(page, 'individual-free-placement-surface');
  const outside = at((await settledTarget(page, `bed-rect-${bed.id}`)).rect, 0.5, 1.6);
  // Konva hit-tests the newly mounted placement surface from its first drawn frame; the cursor dot shows it.
  await expect(async () => {
    await page.mouse.move(outside.x, outside.y);
    await page.mouse.move(outside.x + 1, outside.y);
    await screenRect(page, 'planting-cursor-dot');
  }).toPass();
  await page.mouse.click(outside.x, outside.y);
  await panel.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true }).hover();
  await expect(panel.getByText(SIZE_MISSING)).toHaveCount(1);
  await expect(panel.getByText(SIZE_MISSING)).toBeVisible();
  expect(await plansOfCrop(page, crop.id)).toEqual([]);

  // A row needs no location frame and is still saved in the measured bed.
  await placementTool(panel, 'Reihe').click();
  await expect(panel.getByText(SIZE_MISSING)).toHaveCount(0);
  const row = (await settledTarget(page, `bed-rect-${bed.id}`)).rect;
  await drag(page, at(row, 0.1, 0.5), at(row, 0.6, 0.5));
  await expect.poll(async () => (await plansOfCrop(page, crop.id)).length).toBe(1);
});

test('creates, drags and edits stems with the keyboard and keeps the parcel offsets', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-plants-desktop', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { width_m: 24, length_m: 30 });
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Obstparzelle', width_m: 14, length_m: 20, light_condition: 'shade',
  });
  const adjacentBed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: plot.id, name: 'Gemüsebeet', width_m: 1.2, length_m: 6,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const apple = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Apfel', life_cycle: 'perennial', standing_time_years: 15,
    distance_within_row_cm: 400, row_spacing_cm: 450, estimated_canopy_diameter_m: 3.8,
    cultivation_types: ['pre_cultivation'], light_requirement: ['full_sun'],
  });
  const rhubarb = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Rhabarber', life_cycle: 'perennial', standing_time_years: 8, cultivation_types: ['pre_cultivation'],
  });
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Rote Bete', life_cycle: 'annual', growth_duration_days: 70, cultivation_types: ['direct_sowing'],
    distance_within_row_cm: 12, row_spacing_cm: 40,
  });
  const otherPlan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: rhubarb.id, parcel: plot.id, planting_date: '2026-05-01',
    cultivation_type: 'pre_cultivation', individual_positions: [{ x_m: 10, y_m: 15 }],
  });
  const projectId = await page.evaluate(() => localStorage.getItem('activeProjectId'));
  expect(projectId).toBeTruthy();
  // Share only the session cookie with the browser. Read from the API with explicit scope.
  const readBackend = async <T>(path: string): Promise<T> => {
    const response = await page.request.get(`/api${path}`, {
      headers: { 'X-Project-Id': String(projectId), 'X-Season-Id': String(season.id) },
    });
    expect(response.ok(), `GET ${path} returned ${response.status()}`).toBeTruthy();
    return response.json();
  };
  const appleDemand = async () => (await readBackend<PaginatedResponse<YoungPlantDemand>>('/young-plant-demand/'))
    .results.find(row => row.crop_id === apple.id);

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  const panel = individualPlantsPanel(page);
  const plotTarget = page.locator(`[data-graphical-object-target="field:${plot.id}"]`);
  await plotTarget.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Pflanzen hinzufügen', exact: true }).press('Enter');
  await continueIndividualPlacement(page, 'Rhabarber');
  // Shared plan inputs have their own section in the planting inspector.
  await expect(panel).toHaveAccessibleName('Pflanzen hinzufügen');
  await expect(panel.getByTestId('individual-plants-parcel')).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Anbauplan', level: 3 })).toBeVisible();
  await expect(panel.getByText(/Der Punkt zeigt die Stammposition/)).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Platzierung', level: 3 })).toBeVisible();
  // The plant diameter is directly editable (#2116), without a disclosure or an estimate action.
  // Rhubarb has neither a diameter nor a within-row spacing, so the field starts empty without a reset.
  const diameter = panel.getByRole('textbox', { name: 'Pflanzendurchmesser (m)', exact: true });
  const resetDiameter = panel.getByRole('button', { name: /^Auf Standardwert zurücksetzen/ });
  await expect(diameter).toHaveValue('');
  await expect(resetDiameter).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /angeben \(optional\)|Schätzwert/ })).toHaveCount(0);
  const picker = panel.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true });
  await picker.click();
  await page.getByRole('option', { name: 'Rote Bete', exact: true }).click();
  // Without a diameter, the 12 cm within-row spacing is the rough default; the 40 cm row spacing never is.
  await expect(diameter).toHaveValue('0,12');
  await expect(resetDiameter).toHaveCount(0);
  await diameter.fill('0,2');
  await diameter.blur();
  await expect(diameter).toHaveValue('0,20');
  await expect(resetDiameter).toHaveAccessibleName('Auf Standardwert zurücksetzen (0,12 m)');
  await resetDiameter.click();
  await expect(diameter).toHaveValue('0,12');
  await expect(resetDiameter).toHaveCount(0);
  await diameter.fill('');
  await diameter.blur();
  await expect(diameter).toHaveValue('');
  await expect(resetDiameter).toBeVisible();
  // A deliberate crop change refreshes the default; an explicit diameter wins over the spacing.
  await picker.click();
  await page.getByRole('option', { name: 'Apfel', exact: true }).click();
  await expect(diameter).toHaveValue('3,80');
  await expect(resetDiameter).toHaveCount(0);
  await expect(placementTool(panel, 'Einzeln')).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByText('0 Einzelpflanzen', { exact: true })).toBeVisible();

  const emptyList = panel.getByRole('button', { name: 'Pflanzen (0)' });
  await expect(emptyList).toHaveCount(0);
  await expect(panel.getByRole('textbox', { name: 'X (m)', exact: true })).toBeVisible();
  const previewPoint = panel.getByRole('button', { name: 'Am Vorschaupunkt platzieren' });
  await previewPoint.press('ArrowRight');
  // Every plant is saved when it is placed (#2716); the first one creates the plan.
  const [hintUpdate, firstWrite] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/auth/account/hints/'
      && response.request().postDataJSON().hint === 'graphic-plant-placement'),
    page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === '/api/planting-plans/graphic-placement/'),
    previewPoint.press('Enter'),
  ]);
  expect(hintUpdate.ok()).toBe(true);
  expect(firstWrite.status()).toBe(200);
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(panel.getByText('1 Einzelpflanze', { exact: true })).toBeVisible();
  await activateCanvasTool(page, 'Rückgängig');
  await expect(panel.getByText('0 Einzelpflanzen', { exact: true })).toBeVisible();
  await expect.poll(async () => (await individualPlans(page, location.id)).length).toBe(1);

  for (const [index, coordinates] of [['3,5', '3'], ['3,5', '6,4']].entries()) {
    if (index) await panel.getByRole('button', { name: 'Weitere Pflanze setzen' }).click();
    await panel.getByRole('textbox', { name: 'X (m)', exact: true }).fill(coordinates[0]);
    await panel.getByRole('textbox', { name: 'Y (m)', exact: true }).fill(coordinates[1]);
    const addPos = panel.getByRole('button', { name: 'Position hinzufügen' });
    await addPos.focus();
    await expect(addPos).toBeFocused();
    await addPos.press('Enter');
    await expect(panel.getByText(index === 0 ? '1 Einzelpflanze' : '2 Einzelpflanzen', { exact: true })).toBeVisible();
  }
  await expect(panel.getByTestId('planting-spacing-notice')).toContainText('Pflanzen überlappen sich und stehen enger als empfohlen.');
  await expect(panel.getByText('2 Einzelpflanzen', { exact: true })).toBeVisible();
  const planOfSession = async () => (await individualPlans(page, location.id)).find(plan => plan.id !== otherPlan.id);
  await expect.poll(async () => (await planOfSession())?.individual_positions.length).toBe(2);
  const [firstPlaced] = (await planOfSession())!.individual_positions;
  const firstStem = `individual-stem-${firstPlaced.id}`;
  await expect.poll(() => shape(page, firstStem)).not.toBeNull();
  await panel.getByRole('button', { name: 'Pflanzen (2)', exact: true }).click();
  const firstRow = panel.getByRole('button', { name: 'Pflanze 1', exact: true });
  await firstRow.click();
  await expect(firstRow).toHaveAttribute('aria-pressed', 'true');
  const properties = panel.getByTestId('selected-plant-properties');
  await expect(properties).toHaveAccessibleName('Pflanze 1');
  await expect(properties).toContainText('Relativ zu Obstparzelle');
  const x = properties.getByRole('textbox', { name: 'X (m)', exact: true });
  // An incomplete value writes nothing; a complete one moves the saved plant like an edit of a saved plan.
  await x.fill('3,');
  await x.blur();
  await expect.poll(async () => (await shape(page, firstStem))?.x_m).toBe(3.5);
  await expect(properties.getByRole('button', { name: 'Position übernehmen' })).toHaveCount(0);
  const coordinateWrite = waitForStemTranslation(page);
  await x.fill('3,75');
  await x.press('Enter');
  expect((await coordinateWrite).status()).toBe(200);
  await expect.poll(async () => (await shape(page, firstStem))?.x_m).toBe(3.75);
  await activateCanvasTool(page, 'Rückgängig');
  await expect.poll(async () => (await shape(page, firstStem))?.x_m).toBe(3.5);
  await panel.getByRole('button', { name: 'Pflanze 2', exact: true }).click();
  await expect(properties.getByRole('textbox', { name: 'Y (m)', exact: true })).toHaveValue('6,4');
  await expect(x).toBeInViewport({ ratio: 0.9 });
  await page.screenshot({ path: testInfo.outputPath('selected-apple-properties.png'), animations: 'disabled' });
  const inspector = page.getByTestId('graphical-object-preview');
  const editPositions = inspector.getByRole('button', { name: 'Positionen bearbeiten' });
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(panel).toHaveCount(0);
  const saveButton = panel.getByRole('button', { name: 'Speichern', exact: true });
  const { id: planId } = (await planOfSession())!;
  const planPath = `/planting-plans/${planId}/`;
  const created = await readBackend<Plan>(planPath);
  expect(created).toMatchObject({ id: planId, season: season.id, parcel: plot.id, bed: null, plants_count: 2 });
  expect(created.individual_positions).toMatchObject([
    { id: expect.any(String), x_m: 3.5, y_m: 3 },
    { id: expect.any(String), x_m: 3.5, y_m: 6.4 },
  ]);
  expect(await appleDemand()).toMatchObject({ plant_count: 2, plans: [{ plan_id: planId, plant_count: 2 }] });
  const [first, second] = created.individual_positions;
  await expect.poll(() => shape(page, `individual-canopy-${first.id}`)).toMatchObject({ listened: false });
  const fieldPath = `/fields/${plot.id}/`;
  const bedPath = `/beds/${adjacentBed.id}/`;
  const layoutsPath = `/locations/${location.id}/layouts/`;
  const otherPlanPath = `/planting-plans/${otherPlan.id}/`;
  const fieldBefore = await readBackend(fieldPath);
  const bedBefore = await readBackend(bedPath);
  const layoutsBefore = await readBackend<LocationLayoutsResponse>(layoutsPath);
  const otherPlanBefore = await readBackend(otherPlanPath);

  // The fixed test clock makes Konva treat a repeated click on the same marker as a double-click,
  // so inspections open the marker's keyboard target instead.
  const inspectStem = async (stemId: string) => {
    await page.locator(`[data-graphical-object-target="plant:${stemId}"]`).press('Enter');
    await expect(inspector).toBeVisible();
  };
  await inspectStem(first.id);
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('2 von 2 positioniert');
  await expect(inspector.getByTestId('site-suitability-hints')).toContainText('Für die Parzelle');
  await page.keyboard.press('Escape');

  // After saving, the next draft starts from its own crop's default, not the previous value.
  await openAddIndividualPlants(page, 'Rhabarber');
  await expect(panel.getByRole('textbox', { name: 'Pflanzendurchmesser (m)', exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(panel).toHaveCount(0);

  await inspectStem(first.id);
  await editPositions.click();
  await expect(panel).toHaveAccessibleName('Positionen bearbeiten');
  await expect(panel.getByTestId('individual-plants-plan')).toContainText('Apfel');
  // Editing zooms to the parcel; with the editor beside the canvas this tree sits under the tool strip.
  await activateCanvasTool(page, 'Alles einpassen');
  const dragFrom = await settledCanvasPoint(page, `individual-stem-${first.id}`);
  await page.mouse.move(dragFrom.x, dragFrom.y);
  await page.mouse.down();
  await page.mouse.move(dragFrom.x + 42, dragFrom.y + 25, { steps: 6 });
  await expectCanopyCentered(page, first.id);
  const translation = waitForStemTranslation(page);
  await page.mouse.up();
  const translated = await translation;
  expect(translated.status(), await translated.text()).toBe(200);
  const { plan: movedPlan } = await translated.json() as { plan: Plan };
  await expect.poll(async () => (await shape(page, `individual-stem-${first.id}`))?.x_m ?? first.x_m).not.toBe(first.x_m);
  const movedStem = await shape(page, `individual-stem-${first.id}`);
  expect(movedStem).toMatchObject({ x_m: expect.any(Number), y_m: expect.any(Number) });
  const { x_m, y_m } = movedStem!;
  expect(x_m).not.toBe(first.x_m);
  expect(y_m).not.toBe(first.y_m);
  const expectedPositions = [{ id: first.id, x_m, y_m }];
  await panel.getByRole('button', { name: 'Pflanzen (2)' }).click();
  await panel.getByRole('button', { name: 'Position entfernen · Pflanze 2', exact: true }).click();
  // The count reflects the draft already. A failed save keeps the draft available for retry.
  const placementPath = `/api${planPath}individual-placement/`;
  await page.route(url => url.pathname === placementPath, route => route.fulfill({ status: 500, json: {} }), { times: 1 });
  await saveButton.click();
  await expect(panel.getByText('Die Einzelpflanzen konnten nicht gespeichert werden.')).toBeVisible();
  await expect(saveButton).toBeEnabled();
  await expect(panel.getByText('1 Einzelpflanze', { exact: true })).toBeVisible();
  expect(await readBackend<Plan>(planPath)).toMatchObject({
    individual_positions: movedPlan.individual_positions, plants_count: 2, updated_at: movedPlan.updated_at,
  });

  const [placement] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'PATCH'
      && new URL(response.url()).pathname === placementPath),
    saveButton.click(),
  ]);
  expect(placement.status()).toBe(200);
  expect(placement.request().postDataJSON()).toMatchObject({
    placement_updated_at: movedPlan.updated_at, individual_positions: expectedPositions,
  });
  await expect(panel).toHaveCount(0);
  const saved = await readBackend<Plan>(planPath);
  const savedPlacement = {
    id: planId, parcel: plot.id, season: season.id, plants_count: 1, individual_positions: expectedPositions,
  };
  expect(await placement.json()).toMatchObject(savedPlacement);
  expect(saved).toMatchObject(savedPlacement);
  expect(saved.updated_at).not.toBe(created.updated_at);
  expect(await appleDemand()).toMatchObject({ plant_count: 1, plans: [{ plan_id: planId, plant_count: 1 }] });
  expect(await readBackend(otherPlanPath)).toEqual(otherPlanBefore);
  expect(await readBackend(fieldPath)).toEqual(fieldBefore);
  expect(await readBackend(bedPath)).toEqual(bedBefore);
  expect(await readBackend(layoutsPath)).toEqual(layoutsBefore);
  await expect.poll(() => shape(page, `individual-stem-${second.id}`)).toBeNull();
  await testInfo.attach('individual-plants-desktop', { body: await page.screenshot(), contentType: 'image/png' });

  await inspectStem(first.id);
  await inspector.getByRole('button', { name: 'Anbauplan öffnen' }).click();
  await expect(page).toHaveURL(new RegExp(`/planting-plans/${saved.id}$`));
  await expect(page.getByTestId('site-suitability-hints')).toContainText('Für die Parzelle');
  await page.getByRole('link', { name: 'In der Grafik öffnen' }).click();
  await expect(page).toHaveURL(new RegExp(`individualPlan=${saved.id}`));
  await page.reload();
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('1 von 1 positioniert');
  await expect.poll(() => shape(page, `individual-stem-${first.id}`)).toMatchObject({ x_m, y_m });
  await expect.poll(() => shape(page, `individual-stem-${second.id}`)).toBeNull();
  await inspector.getByRole('button', { name: 'Schließen', exact: true }).click();
  await expect(inspector).toHaveCount(0);

  const bareStem = otherPlan.individual_positions[0];
  const barePanel = await openStemDraft(page, bareStem.id);
  await activateCanvasTool(page, 'Alles einpassen');
  expect(await shape(page, `individual-canopy-${bareStem.id}`)).toBeNull();
  const bareStart = await settledCanvasPoint(page, `individual-stem-${bareStem.id}`);
  const bareTranslation = waitForStemTranslation(page);
  await dragScreen(page, bareStart, { x: 22, y: 14 });
  const bareMoved = await bareTranslation;
  expect(bareMoved.status(), await bareMoved.text()).toBe(200);
  expect((await readBackend<Plan>(otherPlanPath)).individual_positions[0].x_m).not.toBe(bareStem.x_m);
  expect(await shape(page, `individual-canopy-${bareStem.id}`)).toBeNull();
  await barePanel.getByRole('button', { name: 'Schließen', exact: true }).click();

  await toggleGraphicEdit(page);
  let lastRootScreen: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const current = (await shape(page, `field-rect-${plot.id}`))?.screen ?? null;
    if (!current) {
      lastRootScreen = null;
      return false;
    }
    const stable = lastRootScreen !== null
      && Math.abs(lastRootScreen.x - current.x) <= 0.5
      && Math.abs(lastRootScreen.y - current.y) <= 0.5
      && Math.abs(lastRootScreen.width - current.width) <= 0.5
      && Math.abs(lastRootScreen.height - current.height) <= 0.5;
    lastRootScreen = current;
    return stable;
  }).toBe(true);
  const root = await shape(page, `field-rect-${plot.id}`);
  const oldStem = await shape(page, `individual-stem-${first.id}`);
  const oldBed = await shape(page, `bed-rect-${adjacentBed.id}`);
  expect(root && oldStem && oldBed).toBeTruthy();
  const start = { x: root!.screen.x + root!.screen.width * 0.4, y: root!.screen.y + 1 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 45, start.y + 35, { steps: 7 });
  const layoutWrite = page.waitForResponse(response => response.request().method() === 'PATCH'
    && new URL(response.url()).pathname === `/api${layoutsPath}`);
  await page.mouse.up();
  expect((await layoutWrite).ok()).toBeTruthy();
  await expect.poll(async () => (await shape(page, `field-rect-${plot.id}`))?.world).not.toEqual(root!.world);
  await expect.poll(async () => {
    const moved = (await shape(page, `field-rect-${plot.id}`))?.world;
    const newStem = (await shape(page, `individual-stem-${first.id}`))?.world;
    const newBed = (await shape(page, `bed-rect-${adjacentBed.id}`))?.world;
    if (!moved || !newStem || !newBed) return false;
    const dx = moved.x - root!.world.x;
    const dy = moved.y - root!.world.y;
    return Math.abs((newStem.x - oldStem!.world.x) - dx) < 0.01
      && Math.abs((newStem.y - oldStem!.world.y) - dy) < 0.01
      && Math.abs((newBed.x - oldBed!.world.x) - dx) < 0.01
      && Math.abs((newBed.y - oldBed!.world.y) - dy) < 0.01;
  }).toBe(true);
  const layoutsAfter = await readBackend<LocationLayoutsResponse>(layoutsPath);
  expect(layoutsAfter.field_layouts).not.toEqual(layoutsBefore.field_layouts);
  expect(layoutsAfter.bed_layouts).toEqual(layoutsBefore.bed_layouts);
  expect((await readBackend<Plan>(planPath)).individual_positions).toEqual(saved.individual_positions);

  await page.goto('/app/gantt-chart');
  await expect(page.getByText('Einzelpflanzen', { exact: true })).toBeVisible();
  await expect(page.locator(`[data-task-id="plan-${saved.id}-occupancy"]`)).toBeVisible();
});

async function settledCanvasPoint(page: Page, id: string) {
  let last: { x: number; y: number } | null = null;
  let settled: { x: number; y: number } | null = null;
  await expect.poll(async () => {
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const current = await canvasInteractionPoint(page, id);
    const stable = last !== null && Math.abs(last.x - current.x) <= 0.5 && Math.abs(last.y - current.y) <= 0.5;
    last = current;
    if (stable) settled = current;
    return stable;
  }).toBe(true);
  return settled!;
}

async function dragScreen(page: Page, from: { x: number; y: number }, by: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
  await page.mouse.up();
}

const centre = (box: { x: number; y: number; width: number; height: number }) => (
  { x: box.x + box.width / 2, y: box.y + box.height / 2 });

async function expectCanopyCentered(page: Page, stemId: string) {
  const stem = await shape(page, `individual-stem-${stemId}`);
  const canopy = await shape(page, `individual-canopy-${stemId}`);
  expect(stem && canopy).toBeTruthy();
  const marker = centre(stem!.screen);
  const outline = centre(canopy!.screen);
  expect(outline.x).toBeCloseTo(marker.x, 5);
  expect(outline.y).toBeCloseTo(marker.y, 5);
  return marker;
}

test('distinguishes actual apple spacing, overlap and a genuine shortfall in the Graphic inspector', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'graphic-apple-spacing-diagnostic', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 24, length_m: 30 });
  const parcel = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Apfelwiese', width_m: 14, length_m: 20,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Apfel', life_cycle: 'perennial', standing_time_years: 15, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 400, row_spacing_cm: 600, estimated_canopy_diameter_m: 10,
  });
  await apiRequest(page, 'POST', '/crops/', {
    name: 'Birne mit Reihenabstand', life_cycle: 'perennial', standing_time_years: 15, cultivation_types: ['pre_cultivation'],
    row_spacing_cm: 600,
  });
  const early = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Frühe Vorkultur', life_cycle: 'annual', growth_duration_days: 10, cultivation_types: ['direct_sowing'],
  });
  const earlyPlan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: early.id, parcel: parcel.id, planting_date: '2026-01-15',
    harvest_end_date: '2026-02-01', clearing_date: '2026-02-01', cultivation_type: 'direct_sowing',
    individual_positions: [{ x_m: 2, y_m: 2 }], estimated_canopy_diameter_m: 16,
  });

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.locator(`[data-graphical-object-target="field:${parcel.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Birne mit Reihenabstand');
  const panel = individualPlantsPanel(page);
  const notice = panel.getByTestId('planting-spacing-notice');
  const diameter = panel.getByRole('textbox', { name: 'Pflanzendurchmesser (m)', exact: true });
  await expect(panel.getByText('Empfohlener Reihenabstand: 6 m', { exact: true })).toBeVisible();
  await expect(diameter).toHaveValue('');
  await panel.getByRole('combobox', { name: 'Kultur (Sorte)', exact: true }).click();
  await page.getByRole('option', { name: 'Apfel', exact: true }).click();
  await expect(diameter).toHaveValue('10,00');
  await expect(panel.getByRole('button', { name: 'Pflanzen (0)', exact: true })).toHaveCount(0);
  for (const [index, x] of ['0,1', '4,1'].entries()) {
    if (index) await panel.getByRole('button', { name: 'Weitere Pflanze setzen', exact: true }).click();
    await panel.getByRole('textbox', { name: 'X (m)', exact: true }).fill(x);
    await panel.getByRole('textbox', { name: 'Y (m)', exact: true }).fill('2');
    await panel.getByRole('button', { name: 'Position hinzufügen' }).click();
    await expect(panel.getByText(index === 0 ? '1 Einzelpflanze' : '2 Einzelpflanzen', { exact: true })).toBeVisible();
    if (!index) await expect(notice).toHaveCount(0);
  }
  await expect(notice).toContainText('Pflanzen überlappen sich.');
  await expect(notice).not.toContainText('enger als empfohlen');
  const details = notice.getByRole('button', { name: 'Abstandsdetails' });
  await details.click();
  await expect(notice.getByRole('definition')).toHaveText(['4 m', '4 m', '10 m']);
  await expect(notice).not.toContainText('Frühe Vorkultur');
  await details.click();

  const waitPlacementPatch = () => page.waitForResponse(response => response.request().method() === 'PATCH'
    && response.url().endsWith('/individual-placement/'));
  const selected = panel.getByTestId('selected-plant-properties');
  const xSaved1 = waitForStemTranslation(page);
  await selected.getByRole('textbox', { name: 'X (m)', exact: true }).fill('0,36');
  await selected.getByRole('textbox', { name: 'X (m)', exact: true }).press('Enter');
  expect((await xSaved1).status()).toBe(200);
  const ySaved1 = waitForStemTranslation(page);
  await selected.getByRole('textbox', { name: 'Y (m)', exact: true }).fill('5,99');
  await selected.getByRole('textbox', { name: 'Y (m)', exact: true }).press('Enter');
  expect((await ySaved1).status()).toBe(200);
  const diameterSaved = waitPlacementPatch();
  await diameter.fill('3');
  await diameter.blur();
  expect((await diameterSaved).status()).toBe(200);
  await expect(notice).toContainText('Pflanzen stehen enger als empfohlen.');
  await details.click();
  await expect(notice.getByRole('definition')).toHaveText(['3,998 m', '4 m', '3 m']);
  await details.click();
  // The coordinates and the diameter are checked writes of the saved plan (#2716): set the position back by hand.
  const xSaved2 = waitForStemTranslation(page);
  await selected.getByRole('textbox', { name: 'X (m)', exact: true }).fill('4,1');
  await selected.getByRole('textbox', { name: 'X (m)', exact: true }).press('Enter');
  expect((await xSaved2).status()).toBe(200);
  const ySaved2 = waitForStemTranslation(page);
  await selected.getByRole('textbox', { name: 'Y (m)', exact: true }).fill('2');
  await selected.getByRole('textbox', { name: 'Y (m)', exact: true }).press('Enter');
  expect((await ySaved2).status()).toBe(200);
  await expect(notice).toHaveCount(0);
  const diameterSaved2 = waitPlacementPatch();
  await diameter.fill('10');
  await diameter.blur();
  expect((await diameterSaved2).status()).toBe(200);
  await page.setViewportSize({ width: 375, height: 700 });
  const done = page.getByRole('button', { name: 'Fertig', exact: true });
  const content = panel.getByTestId('graphic-planting-properties');
  await content.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(notice).toContainText('Pflanzen überlappen sich.');
  await expect(notice).toBeInViewport();
  await expect(done).toBeInViewport();
  await expect(done).toBeEnabled();
  await page.screenshot({ path: info.outputPath('mobile-spacing-notice.png'), animations: 'disabled' });
  await done.click();
  await expect(panel).toHaveCount(0);
  const planWithEarly = await individualPlans(page, site.id);
  const saved = planWithEarly.find(plan => plan.id !== earlyPlan.id)!;
  expect(saved).toMatchObject({ plants_count: 2, estimated_canopy_diameter_m: '10.00' });
  expect(saved.individual_positions[1].x_m).toBe(4.1);

  await page.setViewportSize({ width: 1440, height: 900 });
  // The write API prevents creating an undated stem plan. Model the read of an existing legacy plan.
  await page.route(url => url.pathname === '/api/planting-plans/' && url.searchParams.has('individual_location'), async route => {
    const response = await route.fetch();
    const payload = await response.json() as PaginatedResponse<Plan>;
    const results = payload.results.map(plan => plan.id === earlyPlan.id
      ? {
        ...plan, planting_date: null, seasonal_harvest: null, actual_sowing_date: null, actual_transplanting_date: null,
        operational_start_date: null, operational_harvest_start_date: null, operational_harvest_end_date: null,
      } : plan);
    await route.fulfill({ response, json: { ...payload, results } });
  });
  await page.goto(`/app/fields-beds?individualPlan=${saved.id}&locationId=${site.id}`);
  await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' }).click();
  await expect(notice).toContainText('Pflanzen überlappen sich.');
  await notice.getByRole('button', { name: 'Abstandsdetails' }).click();
  await expect(notice).toContainText('Frühe Vorkultur');
  await expect(notice.getByRole('definition')).toHaveText(['1,9 m', '13 m']);
});

test('places annual beans in a mixed bed and moves the bed separately from parcel-direct stems', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-plants-bed', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 24, length_m: 26 });
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Gemüseparzelle', width_m: 18, length_m: 18,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: plot.id, name: 'Mischbeet', width_m: 5, length_m: 8,
  });
  const singleBed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: plot.id, name: 'Einzelbeet', width_m: 3, length_m: 4,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const beans = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Stangenbohne', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
    estimated_canopy_diameter_m: 1.25, growth_duration_days: 45,
  });
  const carrots = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Karotte', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  const custom = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Hofsortenmischung',
  });
  const plantingDate = '2026-05-15';
  await apiRequest(page, 'POST', '/planting-plans/', {
    season: season.id, crop: carrots.id, bed: bed.id, planting_date: plantingDate,
    cultivation_type: 'direct_sowing', area_usage_sqm: 10,
  });
  const direct = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: custom.id, parcel: plot.id, planting_date: plantingDate,
    placement_mode: 'individual_parcel', cultivation_type: 'purchased_transplant',
    individual_positions: [{ x_m: 4.5, y_m: 3.5 }],
  });
  const single = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: custom.id, bed: singleBed.id, planting_date: plantingDate,
    placement_mode: 'individual_bed', cultivation_type: 'purchased_transplant',
    individual_positions: [{ x_m: 1, y_m: 1 }],
  });
  const directId = direct.individual_positions[0].id;
  const singleId = single.individual_positions[0].id;

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  const target = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await target.press('Enter');
  const surfaceId = 'individual-free-placement-surface';
  const panel = individualPlantsPanel(page);
  await expect(panel).toHaveCount(0);
  expect(await shape(page, surfaceId)).toBeNull();
  // Add plants sits once in the sidebar and starts on the selected bed (#2124).
  await page.getByTestId('graphical-sidebar').getByRole('button', { name: 'Pflanzen hinzufügen', exact: true }).click();
  // The editor opens directly (#2117); nothing can be placed before a crop is chosen.
  await expect(panel).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await shape(page, surfaceId)).toBeNull();
  await continueIndividualPlacement(page, 'Stangenbohne');
  await expect(panel).toHaveAccessibleName('Pflanzen hinzufügen');
  await expect.poll(() => shape(page, surfaceId)).not.toBeNull();
  const box = (await shape(page, `bed-rect-${bed.id}`))!.screen;
  const point = (left: number, top: number) => ({
    x: box.x + box.width * left, y: box.y + box.height * top,
  });
  for (const position of [point(0.35, 0.32), point(0.72, 0.65)]) {
    await expect.poll(() => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, position)).toBe('CANVAS');
    await page.mouse.click(position.x, position.y);
  }
  await expect(panel.getByText('2 Einzelpflanzen', { exact: true })).toBeVisible();
  await dragScreen(page, point(0.2, 0.6), { x: 35, y: 16 });
  await expect(panel.getByText('2 Einzelpflanzen', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await individualPlans(page, site.id)).find(item => item.bed === bed.id)
    ?.individual_positions.length).toBe(2);
  const plan = (await individualPlans(page, site.id)).find(item => item.bed === bed.id)!;
  expect(plan).toMatchObject({
    crop: beans.id, bed: bed.id, parcel: null, plants_count: 2, placement_mode: 'individual_bed',
  });
  const [first] = plan.individual_positions;
  await expect(panel).toHaveCount(0);

  const savedMarker = await canvasInteractionPoint(page, `individual-stem-${first.id}`);
  await page.mouse.click(savedMarker.x, savedMarker.y);
  await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' }).click();
  const draftMarker = await expectCanopyCentered(page, first.id);
  await page.mouse.move(draftMarker.x, draftMarker.y);
  await page.mouse.down();
  await page.mouse.move(draftMarker.x - 16, draftMarker.y + 23, { steps: 4 });
  expect(await expectCanopyCentered(page, first.id)).not.toEqual(draftMarker);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await panel.getByRole('button', { name: 'Schließen', exact: true }).click();
  await expect.poll(async () => (await shape(page, `individual-stem-${first.id}`))?.x_m).toBe(first.x_m);
  await testInfo.attach('mixed-bed-individual-plants-desktop', { body: await page.screenshot(), contentType: 'image/png' });
  await expect(panel).toHaveCount(0);
  // Editing positions zooms to the plan's bed; fit the whole location again for the layout drag.
  await activateCanvasTool(page, 'Alles einpassen');

  await page.getByRole('button', { name: 'Flächen bearbeiten', exact: true }).click();
  const testId = `bed-rect-${bed.id}`;
  const before = (await shape(page, testId))!;
  const stemBefore = (await shape(page, `individual-stem-${first.id}`))!.world;
  const directBefore = (await shape(page, `individual-stem-${directId}`))!.world;
  const secondBedBefore = (await shape(page, `individual-stem-${singleId}`))!.world;
  const origin = { x: before.screen.x + 10, y: before.screen.y + 15 };
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.down();
  await page.mouse.move(origin.x + 44, origin.y + 28, { steps: 6 });
  await expectCanopyCentered(page, first.id);
  const liveBed = (await shape(page, testId))!.world;
  const liveStem = (await shape(page, `individual-stem-${first.id}`))!.world;
  expect(liveBed).not.toEqual(before.world);
  expect(liveStem.x - stemBefore.x).toBeCloseTo(liveBed.x - before.world.x);
  expect(liveStem.y - stemBefore.y).toBeCloseTo(liveBed.y - before.world.y);
  expect((await shape(page, `individual-stem-${directId}`))!.world).toEqual(directBefore);
  expect((await shape(page, `individual-stem-${singleId}`))!.world).toEqual(secondBedBefore);

  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(async () => (await shape(page, testId))?.world).toEqual(before.world);
  await expect.poll(async () => (await shape(page, `individual-stem-${first.id}`))?.world).toEqual(stemBefore);

  const layoutPath = `/api/locations/${site.id}/layouts/`;
  await page.route(url => url.pathname === layoutPath, route => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 500, json: {} }) : route.continue(), { times: 1 });
  const write = async (by: { x: number; y: number }) => {
    const current = (await shape(page, testId))!.screen;
    const response = page.waitForResponse(item => item.request().method() === 'PATCH' && new URL(item.url()).pathname === layoutPath);
    await dragScreen(page, { x: current.x + 10, y: current.y + 15 }, by);
    return response;
  };
  const recovered = page.waitForResponse(item => item.request().method() === 'GET' && new URL(item.url()).pathname === layoutPath);
  expect((await write({ x: 44, y: 28 })).ok()).toBe(false);
  await expect.poll(async () => (await shape(page, testId))?.world).toEqual(before.world);
  await expect.poll(async () => (await shape(page, `individual-stem-${first.id}`))?.world).toEqual(stemBefore);
  await recovered;
  await expect.poll(() => page.evaluate(testId => {
    const stage = (window as unknown as { Konva: { stages: import('konva/lib/Stage').Stage[] } }).Konva.stages
      .find(item => item.container()?.isConnected);
    return stage?.findOne(node => node.getAttr('data-testid') === testId)?.getParent()?.draggable();
  }, testId)).toBe(true);
  expect((await write({ x: 44, y: 28 })).ok()).toBe(true);
  const persisted = (await shape(page, testId))!.world;
  expect(persisted).not.toEqual(before.world);
  await page.goto(`/app/fields-beds?individualPlan=${plan.id}&locationId=${site.id}`);
  await expect(page.getByTestId('graphical-object-preview').getByTestId('individual-plant-counts')).toHaveText('2 von 2 positioniert');
  await expect.poll(async () => (await shape(page, testId))?.world).toEqual(persisted);
  await expectCanopyCentered(page, first.id);
  const savedPlans = await individualPlans(page, site.id);
  expect(savedPlans.find(item => item.id === plan.id)?.individual_positions).toEqual(plan.individual_positions);
  expect(savedPlans.find(item => item.id === direct.id)?.individual_positions).toEqual(direct.individual_positions);
});

test('moves the exact saved stem in Edit graphic and in Edit positions', async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-plants-stem-drag', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Obstparzelle', width_m: 14, length_m: 20,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: plot.id, name: 'Gemüsebeet', width_m: 1.2, length_m: 6,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Apfel', life_cycle: 'perennial', standing_time_years: 15,
    distance_within_row_cm: 400, estimated_canopy_diameter_m: 3.8, cultivation_types: ['pre_cultivation'],
  });
  const created = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, placement_mode: 'individual_bed', planting_date: '2026-05-01', cultivation_type: 'pre_cultivation',
    estimated_canopy_diameter_m: 3.8, individual_positions: [{ x_m: 0.6, y_m: 1 }, { x_m: 0.6, y_m: 3 }],
  });
  const [neighbor, tree] = created.individual_positions;
  const stemId = `individual-stem-${tree.id}`;
  const bedId = `bed-rect-${bed.id}`;
  const parcelId = `field-rect-${plot.id}`;
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await toggleGraphicEdit(page);
  await activateCanvasTool(page, 'Alles einpassen');
  const start = await canvasInteractionPoint(page, stemId);
  const bedBefore = (await shape(page, bedId))!.world;
  const parcelBefore = (await shape(page, parcelId))!.world;
  const neighborBeforeGraphic = (await shape(page, `individual-stem-${neighbor.id}`))!.world;
  const writing = /\/(individual-placement|graphic-placement|graphic-move|graphic-translation|layouts)\/$/;
  let placementWrites = 0;
  page.on('request', request => {
    if (request.method() !== 'GET' && writing.test(request.url())) placementWrites += 1;
  });
  await page.mouse.move(start.x, start.y);
  await expect(page.locator('.konvajs-content').locator('..')).toHaveCSS('cursor', 'move');
  await page.mouse.click(start.x, start.y);
  await expect(page.locator(`[data-graphical-object-target="plant:${tree.id}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('graphical-area-dimensions')).toHaveCount(0);

  const bedBoxGraphic = (await shape(page, bedId))!.screen;
  const dy = bedBoxGraphic.height > bedBoxGraphic.width ? 22 : 0;
  const dx = dy ? 0 : 22;
  const dragGraphic = async () => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + dx, start.y + dy, { steps: 6 });
  };
  await dragGraphic();
  expect(await expectCanopyCentered(page, tree.id)).not.toEqual(start);
  expect((await shape(page, bedId))!.world).toEqual(bedBefore);
  expect((await shape(page, parcelId))!.world).toEqual(parcelBefore);
  expect((await shape(page, `individual-stem-${neighbor.id}`))!.world).toEqual(neighborBeforeGraphic);
  expect(placementWrites).toBe(0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => shape(page, stemId)).toMatchObject({ x_m: tree.x_m, y_m: tree.y_m });
  expect(placementWrites).toBe(0);

  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/graphic-translation/', async route => {
    await hold;
    await route.continue();
  });
  await dragGraphic();
  const pendingPreview = await expectCanopyCentered(page, tree.id);
  const savedGraphic = waitForStemTranslation(page);
  await page.mouse.up();
  try {
    await expect.poll(() => placementWrites).toBe(1);
    const dropPreview = await expectCanopyCentered(page, tree.id);
    expect(dropPreview.x).toBeCloseTo(pendingPreview.x, 0);
    expect(dropPreview.y).toBeCloseTo(pendingPreview.y, 0);
  } finally { release(); }
  const graphicResponse = await savedGraphic;
  expect(graphicResponse.status(), await graphicResponse.text()).toBe(200);
  const savedBeforeUndo = (await individualPlans(page, location.id))[0];
  expect(savedBeforeUndo.individual_positions[0]).toEqual(neighbor);
  expect(savedBeforeUndo.individual_positions[1]).not.toEqual(tree);
  expect(graphicResponse.request().postDataJSON()).toMatchObject({ stems: [tree.id] });
  expect((await shape(page, bedId))!.world).toEqual(bedBefore);
  expect((await shape(page, parcelId))!.world).toEqual(parcelBefore);
  await page.unroute('**/graphic-translation/');
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
  const undo = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
  await page.keyboard.press('Control+z');
  const undone = await undo;
  expect(undone.status(), await undone.text()).toBe(200);
  await expect.poll(() => shape(page, stemId)).toMatchObject({ x_m: tree.x_m, y_m: tree.y_m });
  // Graphic refreshes the location after the step; object input made meanwhile is lost (#2322).
  // Redo is enabled again once that refresh is done.
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  placementWrites = 0;
  await toggleGraphicEdit(page);

  await openStemDraft(page, tree.id);
  await activateCanvasTool(page, 'Alles einpassen');
  const bedAfter = (await shape(page, bedId))!.world;
  const neighborBefore = (await shape(page, `individual-stem-${neighbor.id}`))!.world;
  const origin = await canvasInteractionPoint(page, stemId);
  const bedBox = (await shape(page, bedId))!.screen;
  const by = bedBox.height > bedBox.width ? { x: 0, y: 25 } : { x: 25, y: 0 };
  const drag = async () => {
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(origin.x + by.x, origin.y + by.y, { steps: 6 });
  };
  await drag();
  expect(await expectCanopyCentered(page, tree.id)).not.toEqual(origin);
  await testInfo.attach('canopy-in-position-draft', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect.poll(() => shape(page, stemId)).toMatchObject({ x_m: tree.x_m, y_m: tree.y_m });
  expect(placementWrites).toBe(0);

  await drag();
  const translation = waitForStemTranslation(page);
  await page.mouse.up();
  const moved = await translation;
  expect(moved.status(), await moved.text()).toBe(200);
  expect((await shape(page, bedId))?.world).toEqual(bedAfter);
  expect((await shape(page, parcelId))?.world).toEqual(parcelBefore);
  expect((await shape(page, `individual-stem-${neighbor.id}`))?.world).toEqual(neighborBefore);
  const saved = (await individualPlans(page, location.id))[0];
  expect(saved).toMatchObject({ id: created.id, bed: bed.id, plants_count: 2 });
  expect(saved.individual_positions[0]).toEqual(neighbor);
  expect(saved.individual_positions[1]).not.toEqual(tree);
  expect(placementWrites).toBe(1);
  await page.reload();
  await expect.poll(() => shape(page, stemId)).toMatchObject({
    x_m: saved.individual_positions[1].x_m, y_m: saved.individual_positions[1].y_m,
  });
  await expectCanopyCentered(page, tree.id);
});

test('keeps a long-bed drag on the bed inside its parcel', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginWithDeterministicProject(page, request, 'graphic-exact-nested-bed', { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { width_m: 24, length_m: 24 });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Wurzelgemüse', width_m: 10, length_m: 11,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: field.id, name: 'Karotten 2', width_m: 0.9, length_m: 7,
  });
  const layoutPath = `/locations/${location.id}/layouts/`;
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await toggleGraphicEdit(page);
  await activateCanvasTool(page, 'Alles einpassen');
  const marker = `bed-rect-${bed.id}`;
  const before = await apiRequest<LocationLayoutsResponse>(page, 'GET', layoutPath);
  const storedField = (await shape(page, `field-rect-${field.id}`))!.world;
  const dragBed = async (selectFirst: boolean) => {
    const start = await canvasInteractionPoint(page, marker);
    if (selectFirst) {
      const current = await apiRequest(page, 'GET', layoutPath);
      await page.mouse.click(start.x, start.y);
      await expect(page.getByTestId('graphical-area-dimensions')).toContainText('Karotten 2');
      const tiny = await canvasInteractionPoint(page, marker);
      await dragScreen(page, tiny, { x: 2, y: 0 });
      expect(await apiRequest(page, 'GET', layoutPath)).toEqual(current);
    }
    const origin = await canvasInteractionPoint(page, marker);
    const saved = page.waitForResponse(item => item.request().method() === 'PATCH' && item.url().endsWith(layoutPath));
    await dragScreen(page, origin, { x: selectFirst ? -40 : 40, y: 24 });
    const response = await saved;
    expect(response.status(), await response.text()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({ kind: 'bed', ids: [bed.id] });
    expect((await shape(page, `field-rect-${field.id}`))!.world).toEqual(storedField);
    return response.json() as Promise<LocationLayoutsResponse>;
  };
  const first = await dragBed(false);
  expect(first.bed_layouts).not.toEqual(before.bed_layouts);
  const second = await dragBed(true);
  expect(second.bed_layouts).not.toEqual(first.bed_layouts);
});

async function setUpOrchard(page: Page, request: APIRequestContext, scenario: string) {
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 30, length_m: 28 });
  const field = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, width_m: 12, length_m: 14, name: 'Obstparzelle',
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: field.id, width_m: 2, length_m: 7, name: 'Langes Beet',
  });
  const layoutPath = `/locations/${site.id}/layouts/`;
  await apiRequest(page, 'PUT', layoutPath, {
    location_boundary: { x: 100, y: 100 }, field_layouts: [{ field: field.id, x: 140, y: 140 }],
    bed_layouts: [{ bed: bed.id, x: 20, y: 20 }],
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Obst am Standort', life_cycle: 'perennial', standing_time_years: 15, cultivation_types: ['pre_cultivation'],
  });
  const plan = { season: season.id, crop: crop.id, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation' };
  const sitePlan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    ...plan, site: site.id, estimated_canopy_diameter_m: 6, individual_positions: [{ x_m: 24, y_m: 22 }],
  });
  const fieldPlan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    ...plan, parcel: field.id, individual_positions: [{ x_m: 9, y_m: 10 }],
  });
  return { site, field, bed, layoutPath, sitePlan, fieldPlan, season };
}

test('Delete on a mouse-selected saved plant matches the inspector and supports checked Undo and Redo', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { sitePlan, season } = await setUpOrchard(page, request, 'graphic-delete-saved-stem');
  const initial = await apiRequest<Plan>(page, 'PATCH', `/planting-plans/${sitePlan.id}/individual-placement/`, {
    individual_count: 2, individual_positions: [...sitePlan.individual_positions, { x_m: 25, y_m: 15 }],
    placement_updated_at: sitePlan.updated_at,
  }, season.id);
  const read = () => apiRequest<Plan>(page, 'GET', `/planting-plans/${sitePlan.id}/`);
  const stemId = initial.individual_positions[0].id;
  const select = async () => {
    const point = await canvasInteractionPoint(page, `individual-stem-${stemId}`);
    await page.mouse.click(point.x, point.y);
  };
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectGraphicDisplay(page, 'Kulturen');
  await activateCanvasTool(page, 'Alles einpassen');
  await select();
  const inspector = page.getByTestId('graphical-object-preview');
  const dialog = page.getByRole('dialog', { name: 'Pflanze entfernen' });
  await inspector.getByRole('button', { name: 'Pflanze entfernen', exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.id = 'graphic-delete-guard';
    document.querySelector('[data-graphical-workspace]')?.append(input);
    input.focus();
  });
  await page.keyboard.press('Delete');
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => document.getElementById('graphic-delete-guard')?.remove());

  await select();
  await page.keyboard.press('Delete');
  await expect(dialog).toBeVisible();
  const applied = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/individual-removal/'));
  await dialog.getByRole('button', { name: 'Pflanze entfernen', exact: true }).click();
  const response = await applied;
  expect(response.status(), await response.text()).toBe(200);
  expect(response.request().postDataJSON().plans).toEqual([
    expect.objectContaining({ plan: sitePlan.id, stems: [stemId] }),
  ]);
  await expect.poll(async () => (await read()).plants_count).toBe(1);
  const history = page.getByTestId('graphical-history-tools');
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(async () => (await read()).individual_positions).toEqual(initial.individual_positions);
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => (await read()).individual_positions).toEqual(initial.individual_positions.slice(1));
});

test('keeps canopy hits on their area and moves saved parcel and location stems by exact ID', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { site, fieldPlan, sitePlan, bed, layoutPath } = await setUpOrchard(page, request, 'individual-plants-exact-graphic-targets');
  const [tree] = sitePlan.individual_positions;
  const [bare] = fieldPlan.individual_positions;
  const siteMarker = `individual-stem-${tree.id}`;
  const bareMarker = `individual-stem-${bare.id}`;
  const bedMarker = `bed-rect-${bed.id}`;
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await toggleGraphicEdit(page);
  await activateCanvasTool(page, 'Alles einpassen');
  const origin = await canvasInteractionPoint(page, siteMarker);
  const canopy = (await shape(page, `individual-canopy-${tree.id}`))!;
  expect(canopy.listened).toBe(false);
  const outline = { x: canopy.screen.x + canopy.screen.width - 1, y: origin.y };
  const inside = { x: origin.x + canopy.screen.width / 4, y: origin.y };
  expect(await graphicalHit(page, outline)).toBe(`location:${site.id}`);
  expect(await graphicalHit(page, inside)).toBe(`location:${site.id}`);
  await page.mouse.click(inside.x, inside.y);
  const dimensions = page.getByTestId('graphical-area-dimensions');
  await expect(dimensions).toBeVisible();
  const layouts = await apiRequest(page, 'GET', layoutPath);

  const barePoint = await canvasInteractionPoint(page, bareMarker);
  const bareTarget = page.locator(`[data-graphical-object-target="plant:${bare.id}"]`);
  await page.mouse.click(barePoint.x, barePoint.y, { button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { includeHidden: true })).toHaveCount(0);
  const bareClick = await canvasInteractionPoint(page, bareMarker);
  await page.mouse.click(bareClick.x, bareClick.y);
  await expect(bareTarget).toHaveAttribute('aria-pressed', 'true');
  expect(await shape(page, `individual-canopy-${bare.id}`)).toBeNull();
  const bareOrigin = await canvasInteractionPoint(page, bareMarker);
  await page.route('**/graphic-translation/', route =>
    route.fulfill({ status: 409, json: { code: 'individual_geometry_changed' } }));
  const rejected = waitForStemTranslation(page);
  await dragScreen(page, bareOrigin, { x: 20, y: 5 });
  expect((await rejected).status()).toBe(409);
  await expect.poll(() => shape(page, bareMarker)).toMatchObject({ x_m: bare.x_m, y_m: bare.y_m, movable: true });
  await page.unroute('**/graphic-translation/');
  const translated = waitForStemTranslation(page);
  await dragScreen(page, await canvasInteractionPoint(page, bareMarker), { x: 20, y: 5 });
  const accepted = await translated;
  expect(accepted.status(), await accepted.text()).toBe(200);
  expect(accepted.request().postDataJSON()).toMatchObject({ stems: [bare.id] });
  const confirmedBare = await apiRequest<Plan>(page, 'GET', `/planting-plans/${fieldPlan.id}/`);
  expect(confirmedBare.individual_positions[0]).not.toEqual(bare);
  expect(await apiRequest(page, 'GET', layoutPath)).toEqual(layouts);

  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await activateCanvasTool(page, 'Hineinzoomen');
  const from = await canvasInteractionPoint(page, siteMarker);
  const to = await canvasInteractionPoint(page, bedMarker);
  const before = (await shape(page, siteMarker))!.world;
  const writes = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/graphic-move/'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  expect((await shape(page, siteMarker))!.world).not.toEqual(before);
  await expectCanopyCentered(page, tree.id);
  await page.mouse.up();
  const reparented = await writes;
  expect(reparented.status(), await reparented.text()).toBe(200);
  expect(reparented.request().postDataJSON()).toMatchObject({ stem: tree.id, point: { parent: { kind: 'bed', id: bed.id } } });
  const saved = await apiRequest<Plan>(page, 'GET', `/planting-plans/${sitePlan.id}/`);
  expect(saved).toMatchObject({ bed: bed.id, site: null, individual_positions: [{ id: tree.id }] });
  expect(await apiRequest(page, 'GET', `/planting-plans/${fieldPlan.id}/`)).toEqual(confirmedBare);
  expect(await apiRequest(page, 'GET', layoutPath)).toEqual(layouts);
  await expect(page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
  const undo = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  expect((await undo).ok()).toBe(true);
  await page.reload();
  await activateCanvasTool(page, 'Alles einpassen');
  await expect.poll(() => shape(page, siteMarker)).toMatchObject({ x_m: tree.x_m, y_m: tree.y_m });
});

test('nudges an entire annual plan across the bed boundary with its original ID', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, field, season } = await setUpOrchard(page, request, 'plant-move-whole-selection');
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Bohnenreihe', life_cycle: 'annual', cultivation_types: ['direct_sowing'],
  });
  const plan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, placement_mode: 'individual_bed',
    planting_date: '2026-05-01', cultivation_type: 'direct_sowing', estimated_canopy_diameter_m: 5,
    individual_positions: [{ x_m: 1.98, y_m: 1 }, { x_m: 1.98, y_m: 5 }],
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await selectGraphicDisplay(page, 'Kulturen');
  await activateCanvasTool(page, 'Alles einpassen');
  await page.keyboard.down('Shift');
  for (const { id } of plan.individual_positions) {
    const point = await canvasInteractionPoint(page, `individual-stem-${id}`);
    await page.mouse.click(point.x, point.y);
  }
  await page.keyboard.up('Shift');
  const bar = page.getByTestId('individual-plant-selection');
  await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');
  await bar.getByRole('button', { name: 'Auswahl aufheben' }).focus();
  const [first, second] = await Promise.all(plan.individual_positions.map(stem =>
    canvasInteractionPoint(page, `individual-stem-${stem.id}`)));
  // The canvas can rotate to fit. Nudge across the bed's positive width edge.
  const dx = second.y - first.y;
  const dy = first.x - second.x;
  const key = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft')
    : (dy > 0 ? 'ArrowDown' : 'ArrowUp');
  const writing = page.waitForResponse(/\/graphic-move\/$/);
  await page.keyboard.press(key);
  const written = await writing;
  expect(written.status(), await written.text()).toBe(200);
  const { plans } = await written.json() as { plans: Plan[] };
  expect(plans).toHaveLength(1);
  const [whole] = plans;
  expect(whole).toMatchObject({ id: plan.id, bed: null, parcel: field.id, plants_count: 2 });
  expect(whole.individual_positions.map(p => p.id)).toEqual(plan.individual_positions.map(p => p.id));
  expect(whole.individual_positions[1].y_m - whole.individual_positions[0].y_m).toBeCloseTo(4, 8);
  await page.reload();
  expect(await apiRequest(page, 'GET', `/planting-plans/${plan.id}/`)).toMatchObject({ parcel: field.id, bed: null });
});

for (const touch of [false, true]) {
  test.describe(touch ? 'touch plant moves in Planning' : 'mouse plant moves in Planning', () => {
    test.use({ hasTouch: touch, viewport: touch ? { width: 375, height: 800 } : { width: 1440, height: 900 } });
    test('splits on drop with harvest shares by plant count and merges back through undo and redo (#2126)', async ({ page, request }, info) => {
      const { site, sitePlan, bed, season } = await setUpOrchard(page, request, `plant-move-planning-${touch}`);
      const plan = await apiRequest<Plan & { crop: number }>(page, 'PATCH', `/planting-plans/${sitePlan.id}/individual-placement/`, {
        individual_count: 3, individual_positions: [...sitePlan.individual_positions, { x_m: 24, y_m: 15 }],
        placement_updated_at: sitePlan.updated_at,
      }, season.id);
      const harvest = await apiRequest<{ id: number }>(page, 'POST', '/harvests/', {
        date: '2026-05-10', crop: plan.crop, quantity: '6', unit: 'kg',
        allocations: [{ planting_plan: plan.id, quantity: '5' }],
      });
      const shares = async () => {
        const record = await apiRequest<{ quantity: string; allocations: { planting_plan: number; quantity: string }[] }>(
          page, 'GET', `/harvests/${harvest.id}/`);
        expect(record.quantity).toBe('6.000');
        return record.allocations.map(row => [row.planting_plan, row.quantity]).sort(([a], [b]) => Number(a) - Number(b));
      };
      const read = () => apiRequest<Plan>(page, 'GET', `/planting-plans/${plan.id}/`);
      const readHierarchy = async () => (await apiRequest<{
        results: { id: number; bed: number | null; site: number | null; plants_count: number }[];
      }>(page, 'GET', '/planting-plans/?growing_area_hierarchy=true', undefined, season.id)).results;
      const tree = plan.individual_positions[0].id;
      const marker = `individual-stem-${tree}`;
      const target = page.locator(`[data-graphical-object-target="plant:${tree}"]`);
      const writes: string[] = [];
      page.on('request', item => {
        if (item.method() === 'POST' && /\/graphic-(move|translation)\/$/.test(item.url())) writes.push(item.url());
      });
      const openPlanning = async () => {
        await openPlanningDestination(page, 'graphic-planning');
        await selectGraphicDisplay(page, 'Kulturen');
        if (touch) await activateCanvasTool(page, 'Vollbild öffnen', 'touch');
        await activateCanvasTool(page, 'Alles einpassen', touch ? 'touch' : 'mouse');
      };
      const touchDrag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
        const session = await page.context().newCDPSession(page);
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
        for (let step = 1; step <= 12; step += 1) {
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
            x: from.x + (to.x - from.x) * step / 12, y: from.y + (to.y - from.y) * step / 12,
          }] });
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await session.detach();
      };
      // On touch a drag pans across plants; only the selected plant moves (#2126).
      const selectOnTouch = async () => {
        if (!touch || await target.getAttribute('aria-pressed') === 'true') return;
        const point = await canvasInteractionPoint(page, marker);
        await page.touchscreen.tap(point.x, point.y);
        await expect(target).toHaveAttribute('aria-pressed', 'true');
      };
      type Point = { x: number; y: number };
      // Resolve the drop point after selecting: the phone inspector changes the canvas size.
      const drag = async (destination: () => Promise<Point>) => {
        await selectOnTouch();
        const to = await destination();
        const from = await canvasInteractionPoint(page, marker);
        if (touch) await touchDrag(from, to);
        else await dragScreen(page, from, { x: to.x - from.x, y: to.y - from.y });
      };
      const intoBed = () => canvasInteractionPoint(page, `bed-rect-${bed.id}`);
      const move = async (to: () => Promise<Point>) => {
        const written = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/graphic-move/'));
        await drag(to);
        const response = await written;
        expect(response.status(), await response.text()).toBe(200);
        return response.json() as Promise<{ plans: Plan[]; retired_plans: number[]; undo_batch_id: number;
          reassignment: { split: boolean; merged: boolean; harvest_shares: boolean } }>;
      };
      const step = (label: string) => activateCanvasTool(page, label, touch ? 'touch' : 'mouse');

      await page.goto('/app/fields-beds');
      await openPlanning();
      if (touch) {
        const from = await canvasInteractionPoint(page, marker);
        await touchDrag(from, { x: from.x + 40, y: from.y + 10 });
        await expect(target).toHaveAttribute('aria-pressed', 'false');
        expect(writes).toEqual([]);
      }
      // The tree returns to its place beside the other positioned tree of its plan.
      const sibling = `individual-stem-${plan.individual_positions[1].id}`;
      await selectOnTouch();
      const [start, neighbour] = [await canvasInteractionPoint(page, marker), await canvasInteractionPoint(page, sibling)];
      const home = async () => {
        const point = await canvasInteractionPoint(page, sibling);
        return { x: point.x + start.x - neighbour.x, y: point.y + start.y - neighbour.y };
      };
      const split = await move(intoBed);
      expect(split.reassignment).toEqual({ split: true, merged: false, harvest_shares: true });
      const [source, created] = split.plans;
      expect(source).toMatchObject({ id: plan.id, plants_count: 2, individual_positions: [plan.individual_positions[1]] });
      expect(created).toMatchObject({ bed: bed.id, plants_count: 1, individual_positions: [{ id: tree }] });
      expect(await readHierarchy()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: plan.id, site: site.id, plants_count: 2 }),
        expect.objectContaining({ id: created.id, bed: bed.id, plants_count: 1 }),
      ]));
      const notice = page.getByRole('alert').filter({ hasText: 'Anbauplan aufgeteilt. Ernteanteile wurden nach Pflanzenzahl verteilt.' });
      await expect(notice).toBeVisible();
      expect(await notice.evaluate(element => document.fullscreenElement?.contains(element) ?? true)).toBe(true);
      await page.screenshot({ path: info.outputPath('plant-move-notice.png'), animations: 'disabled' });
      expect(await shares()).toEqual([[plan.id, '3.333'], [created.id, '1.667']]);

      await step('Rückgängig');
      await expect.poll(async () => (await read()).individual_positions).toEqual(plan.individual_positions);
      expect((await individualPlans(page, site.id)).map(item => item.id)).not.toContain(created.id);
      expect(await shares()).toEqual([[plan.id, '5.000']]);
      await step('Wiederholen');
      await expect.poll(async () => (await read()).plants_count).toBe(2);
      expect(await apiRequest(page, 'GET', `/planting-plans/${created.id}/`)).toMatchObject({
        bed: bed.id, individual_positions: [{ id: tree }],
      });
      expect(await shares()).toEqual([[plan.id, '3.333'], [created.id, '1.667']]);

      // Redo reloads the plans; the plant can be dragged again once they are current. `movable` alone
      // is already true on the stale marker, so also wait for the redone bed position and a quiet network.
      const [redone] = created.individual_positions;
      await expect.poll(() => shape(page, marker))
        .toMatchObject({ x_m: redone.x_m, y_m: redone.y_m, movable: true });
      await page.waitForLoadState('networkidle');
      const back = await move(home);
      expect(back.reassignment).toEqual({ split: false, merged: true, harvest_shares: false });
      expect(back.retired_plans).toEqual([created.id]);
      expect(back.plans).toMatchObject([{ id: plan.id, plants_count: 3 }]);
      expect((await readHierarchy()).filter(row => row.id === plan.id || row.id === created.id)).toEqual([
        expect.objectContaining({ id: plan.id, site: site.id, plants_count: 3 }),
      ]);
      await expect(page.getByRole('alert').filter({ hasText: 'Pflanzen dem passenden Anbauplan hinzugefügt.' })).toBeVisible();
      expect(await shares()).toEqual([[plan.id, '5.000']]);

      await apiRequest(page, 'POST', '/crop-losses/', {
        planting_plan: plan.id, date: '2026-05-12', loss_type: 'partial', cause: 'frost', extent_unit: 'percent', extent_value: 50,
      });
      const merged = await read();
      await page.reload();
      await openPlanning();
      writes.length = 0;
      await drag(intoBed);
      const dialog = page.getByRole('dialog', { name: 'Pflanzen nicht verschoben' });
      await expect(dialog).toContainText('1 von 3 Pflanzen');
      await expect(dialog).toContainText('Dieser Verlust lässt sich nicht auf die getrennten Pflanzen aufteilen.');
      await expect(dialog.getByRole('link', { name: 'Anbauplan öffnen' })).toHaveAttribute('href', new RegExp(`/${plan.id}$`));
      await page.screenshot({ path: info.outputPath('plant-move-blocked.png'), animations: 'disabled' });
      if (touch) {
        await page.setViewportSize({ width: 800, height: 375 });
        await expect(dialog.getByRole('button', { name: 'Schließen' })).toBeInViewport();
        await page.screenshot({ path: info.outputPath('plant-move-blocked-landscape.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 375, height: 800 });
      }
      await dialog.getByRole('button', { name: 'Schließen' }).click();
      await expect(dialog).toBeHidden();
      expect(writes).toHaveLength(1);
      expect(await read()).toEqual(merged);
    });
  });
}

test.describe('individual plants on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true });

  test('shows the missing location size after a tap in a measured bed', async ({ page, request }) => {
    const { bed, crop, panel } = await openUnsizedBedPlacement(page, request, 'graphic-unsized-location-phone', 'touch');

    await screenRect(page, 'individual-free-placement-surface');
    const point = at((await settledTarget(page, `bed-rect-${bed.id}`)).rect, 0.5, 0.5);
    await page.touchscreen.tap(point.x, point.y);

    await expect(panel.getByText(SIZE_MISSING)).toBeInViewport();
    expect(await plansOfCrop(page, crop.id)).toEqual([]);
  });

  test('taps and drags a saved site stem in Edit graphic without retargeting on touch cancellation', async ({ page, request }) => {
    await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
    await loginWithDeterministicProject(page, request, 'individual-plants-edit-graphic-touch', { loginAsAdmin: true });
    const { results: [site] } = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/locations/');
    await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 12, length_m: 12 });
    const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Apfel am Standort', life_cycle: 'perennial', standing_time_years: 15, cultivation_types: ['pre_cultivation'],
    });
    const plan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
      season: season.id, crop: crop.id, site: site.id, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation',
      estimated_canopy_diameter_m: 3, individual_positions: [{ x_m: 6, y_m: 6 }],
    });
    const [stem] = plan.individual_positions;
    const marker = `individual-stem-${stem.id}`;
    const url = `/planting-plans/${plan.id}/`;
    await page.goto('/app/fields-beds');
    await openPlanningDestination(page, 'graphic-planning');
    await toggleGraphicEdit(page, 'touch');
    await activateCanvasTool(page, 'Alles einpassen', 'touch');
    const start = await canvasInteractionPoint(page, marker);
    await page.touchscreen.tap(start.x, start.y);
    await expect(page.locator(`[data-graphical-object-target="plant:${stem.id}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('graphical-area-dimensions')).toHaveCount(0);
    expect((await apiRequest<Plan>(page, 'GET', url)).individual_positions).toEqual([stem]);

    const touch = await page.context().newCDPSession(page);
    const drag = async () => {
      const origin = await canvasInteractionPoint(page, marker);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
      for (const x of [12, 24, 38]) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: origin.x + x, y: origin.y - 10 }],
        });
      }
      expect(await expectCanopyCentered(page, stem.id)).not.toEqual(origin);
    };
    let writes = 0;
    page.on('request', request => {
      if (request.method() !== 'GET' && /\/(layouts|graphic-move|graphic-translation)\/$/.test(request.url())) writes += 1;
    });
    await drag();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect.poll(() => shape(page, marker)).toMatchObject({ x_m: stem.x_m, y_m: stem.y_m, movable: true });
    expect(writes).toBe(0);
    await drag();
    const saved = waitForStemTranslation(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const response = await saved;
    expect(response.status(), await response.text()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({ stems: [stem.id] });
    const confirmed = await apiRequest<Plan>(page, 'GET', url);
    expect(confirmed.individual_positions[0]).not.toEqual(stem);
    expect(writes).toBe(1);
  });

  test('keeps the orchard canopy centered during touch drag, cancellation and reload', async ({ page, request }, testInfo) => {
    await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
    await loginWithDeterministicProject(page, request, 'individual-plants-live-canopy', {
      demoProject: true, demoYear: 2026, loginAsAdmin: true,
    });
    const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
    const site = locations.find(location => location.name === 'Hofgarten')!;
    const orchard = (await individualPlans(page, site.id)).find(plan => plan.placement_mode === 'individual_parcel')!;
    const [stem] = orchard.individual_positions;
    await page.goto(`/app/fields-beds?individualPlan=${orchard.id}&locationId=${site.id}`);
    const panel = individualPlantsPanel(page);
    const banner = page.getByRole('banner');
    const addLocation = banner.getByRole('button', { name: /^Standort hinzufügen/ });
    await expect(addLocation).toHaveCount(0);
    const headerHeight = async () => (await banner.boundingBox())?.height;
    const editPositions = page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' });
    await editPositions.scrollIntoViewIfNeeded();
    const browseHeaderHeight = await headerHeight();
    await editPositions.tap();
    await expect(panel).toHaveAccessibleName('Positionen bearbeiten');
    await expect(graphicWorkspaceToolbar(page).getByRole('button', { name: 'Flächen bearbeiten', exact: true })).toBeDisabled();
    await expect(addLocation).toHaveCount(0);
    await expect.poll(headerHeight).toEqual(browseHeaderHeight);

    await activateCanvasTool(page, 'Alles einpassen', 'touch');
    const touch = await page.context().newCDPSession(page);
    const dragStart = async (snapping: boolean) => {
      const origin = await canvasInteractionPoint(page, `individual-stem-${stem.id}`);
      const before = await expectCanopyCentered(page, stem.id);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
      // The legacy orchard stem overlaps a bed. Finish beyond the bed ends, in the same parcel.
      for (const step of [10, 40, 80]) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: origin.x - step, y: origin.y }],
        });
        const next = await expectCanopyCentered(page, stem.id);
        if (step === 10 && snapping) {
          await expect.poll(() => distanceGuide(page)).toMatchObject({ snapped: true });
          expect(next).not.toEqual(before);
        } else {
          expect(Math.hypot(next.x - before.x, next.y - before.y)).toBeGreaterThan(6);
        }
        if (!snapping) expect(await distanceGuide(page)).toBeNull();
      }
      return before;
    };
    let writes = 0;
    page.on('request', request => {
      if (request.method() !== 'GET' && /\/(individual-placement|graphic-placement|graphic-move|graphic-translation)\/$/.test(request.url())) writes += 1;
    });
    const original = await dragStart(true);
    await testInfo.attach('canopy-during-touch-drag', { body: await page.screenshot(), contentType: 'image/png' });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    expect(await expectCanopyCentered(page, stem.id)).toEqual(original);
    await expect.poll(() => distanceGuide(page)).toBeNull();
    expect(writes).toBe(0);

    await graphicWorkspaceToolbar(page).getByRole('button', { name: 'Grafikeinstellungen', exact: true }).tap();
    const spacing = page.getByRole('dialog', { name: 'Grafikeinstellungen', exact: true });
    const snap = spacing.getByRole('checkbox', { name: 'Pflanzen und Flächen an Abständen einrasten' });
    await expect(snap).toBeChecked();
    await snap.tap();
    await spacing.getByRole('button', { name: 'Übernehmen', exact: true }).tap();
    await expect(spacing).toBeHidden();
    await dragStart(false);
    expect(writes).toBe(0);
    const translation = waitForStemTranslation(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const response = await translation;
    expect(response.status(), await response.text()).toBe(200);
    const persisted = (await individualPlans(page, site.id)).flatMap(plan => plan.individual_positions);
    const moved = persisted.find(position => position.id === stem.id)!;
    expect(moved).not.toEqual(stem);
    expect(persisted.filter(position => position.id === stem.id)).toHaveLength(1);
    expect(persisted).toEqual(expect.arrayContaining(orchard.individual_positions.slice(1)));
    expect(writes).toBe(1);
    await page.reload();
    await expect.poll(async () => (await shape(page, `individual-stem-${stem.id}`))?.y_m).toBe(moved.y_m);
    await expectCanopyCentered(page, stem.id);
  });

  test('moves and adds demo stems through explicit touch actions', async ({ page, request }, testInfo) => {
    await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
    await loginWithDeterministicProject(page, request, 'individual-plants-phone', {
      demoProject: true, demoYear: 2026, loginAsAdmin: true,
    });
    const { results: locations } = await apiRequest<{ results: { id: number; name: string }[] }>(page, 'GET', '/locations/');
    const site = locations.find(location => location.name === 'Hofgarten')!;
    const orchard = (await individualPlans(page, site.id)).find(plan => plan.placement_mode === 'individual_parcel')!;
    expect(orchard).toMatchObject({ bed: null, plants_count: 3, estimated_canopy_diameter_m: '3.80' });
    await page.goto(`/app/fields-beds?individualPlan=${orchard.id}&locationId=${site.id}`);
    const panel = individualPlantsPanel(page);
    const inspector = page.getByTestId('graphical-object-preview');
    await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('3 von 3 positioniert');
    await inspector.getByRole('button', { name: 'Positionen bearbeiten' }).tap();
    await expect(panel.getByText('3 Einzelpflanzen', { exact: true })).toBeVisible();
    await activateCanvasTool(page, 'Alles einpassen', 'touch');
    expect(await shape(page, 'individual-free-placement-surface')).toBeNull();
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(panel.getByRole('button', { name: 'In der Grafik verschieben' })).toHaveCount(0);
    const surfaceId = 'individual-free-placement-surface';
    const [first] = orchard.individual_positions;
    const origin = await canvasInteractionPoint(page, `individual-stem-${first.id}`);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [origin] });
    // The demo tree starts over a bed. Drag past the bed end within its original parcel.
    for (const step of [10, 40, 80]) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: origin.x - step, y: origin.y }],
      });
    }
    await expectCanopyCentered(page, first.id);
    const [move] = await Promise.all([
      waitForStemTranslation(page),
      touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
    ]);
    expect(move.status(), await move.text()).toBe(200);
    await expect(panel.getByText('3 Einzelpflanzen', { exact: true })).toBeVisible();
    const sheet = panel.locator('button[aria-controls][aria-expanded]').first();
    await sheet.tap();
    await placementTool(panel, 'Einzeln').tap();
    await sheet.tap();
    await expect.poll(() => shape(page, surfaceId)).not.toBeNull();
    await page.locator('.konvajs-content').scrollIntoViewIfNeeded();
    const add = (await shape(page, `field-rect-${orchard.parcel}`))!.screen;
    await page.touchscreen.tap(add.x + add.width * 0.25, add.y + add.height * 0.7);
    await expect(panel.getByText('4 Einzelpflanzen', { exact: true })).toBeVisible();
    await sheet.tap();
    await pausePlacement(panel, 'touch');
    await testInfo.attach('individual-plants-phone', { body: await panel.screenshot(), contentType: 'image/png' });
    await panel.getByRole('button', { name: 'Speichern', exact: true }).tap();
    await expect(panel).toHaveCount(0);
    const changed = (await individualPlans(page, site.id)).find(plan => plan.id === orchard.id)!;
    expect(changed.individual_positions.slice(0, 3).map(stem => stem.id)).toEqual(orchard.individual_positions.map(stem => stem.id));
    expect(changed.individual_positions).toHaveLength(4);
    expect(changed.individual_positions[0]).not.toEqual(orchard.individual_positions[0]);

    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: 'fr' });
    await page.goto(`/app/fields-beds?individualPlan=${orchard.id}&locationId=${site.id}`);
    const frenchInspector = page.getByTestId('graphical-object-preview');
    await expect(frenchInspector.getByTestId('individual-plant-counts')).toHaveText('4 sur 4 positionnés');
    expect(await frenchInspector.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await testInfo.attach('individual-plant-inspector-phone-french', { body: await frenchInspector.screenshot(), contentType: 'image/png' });
    await frenchInspector.getByRole('button', { name: 'Modifier les positions' }).tap();
    const french = page.getByRole('region', { name: 'Modifier les positions', exact: true });
    await expect(french.getByText('4 plantes individuelles', { exact: true })).toBeVisible();
    const frenchSheet = french.locator('button[aria-controls][aria-expanded]').first();
    await expect(frenchSheet).toHaveAttribute('aria-expanded', 'false');
    await frenchSheet.tap();
    await expect(french.getByRole('textbox', { name: 'Diamètre de la plante (m)' })).toHaveValue('3,80');
    expect(await french.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await testInfo.attach('individual-plants-phone-french', { body: await french.screenshot(), contentType: 'image/png' });
    await page.setViewportSize({ width: 800, height: 375 });
    // The selected plant has its own collapsed coordinate help, even in landscape.
    await expect(french.getByText(/Depuis le coin supérieur gauche/)).toBeHidden();
    await french.getByRole('button', { name: 'Plants (4)' }).tap();
    const frenchProperties = french.getByTestId('selected-plant-properties');
    await expect(frenchProperties).toHaveAccessibleName('Plant 1');
    await expect(frenchProperties.getByText(/Depuis le coin supérieur gauche/)).toBeHidden();
    await frenchProperties.getByRole('button', { name: 'Aide sur les coordonnées' }).tap();
    await expect(frenchProperties.getByText(/Depuis le coin supérieur gauche/)).toBeVisible();
    expect(await french.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
});

test('keeps a pending stem in place and handles failed direct and draft edits', async ({ page, request, context }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-plants-drop-continuity', { loginAsAdmin: true });
  const location = await apiRequest<{ id: number }>(page, 'POST', '/locations/', {
    name: 'Obsthof', length_m: 40, width_m: 30,
  });
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Obstwiese', width_m: 14, length_m: 20,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', { start_date: '2026-01-01', end_date: '2026-12-31' });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Apfel', life_cycle: 'perennial', standing_time_years: 15,
    distance_within_row_cm: 400, estimated_canopy_diameter_m: 3.8, cultivation_types: ['pre_cultivation'],
  });
  const created = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, parcel: plot.id, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation',
    estimated_canopy_diameter_m: 3.8, individual_positions: [{ x_m: 4, y_m: 4 }],
  });
  const [tree] = created.individual_positions;
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Obsthof', exact: true }).click();
  const panel = await openStemDraft(page, tree.id);
  await activateCanvasTool(page, 'Alles einpassen');

  // Hold the successful save until the positions have been checked.
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  const translationEndpoint = /\/planting-plans\/\d+\/graphic-translation\/$/;
  await page.route(translationEndpoint, async route => {
    await held;
    await route.continue();
  });
  const start = await expectCanopyCentered(page, tree.id);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 40, { steps: 6 });
  const translation = waitForStemTranslation(page);
  await page.mouse.up();
  expect((await individualPlans(page, location.id))[0].individual_positions[0]).toEqual(tree);
  await expect(panel.getByRole('button', { name: 'Schließen', exact: true })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Abbrechen', exact: true })).toHaveCount(0);
  for (let frame = 0; frame < 5; frame += 1) {
    const marker = await expectCanopyCentered(page, tree.id);
    expect(Math.abs(marker.x - (start.x + 60))).toBeLessThan(4);
    expect(Math.abs(marker.y - (start.y + 40))).toBeLessThan(4);
    await page.waitForTimeout(100);
  }
  release();
  const response = await translation;
  expect(response.status(), await response.text()).toBe(200);
  await expect.poll(async () => (await individualPlans(page, location.id))[0].individual_positions[0].x_m)
    .not.toBe(tree.x_m);
  await expect(panel.getByRole('button', { name: 'Schließen', exact: true })).toBeEnabled();
  await expectCanopyCentered(page, tree.id);
  await page.unroute(translationEndpoint);
  const stored = (await individualPlans(page, location.id))[0].individual_positions[0];
  await page.reload();
  await expect.poll(async () => (await shape(page, `individual-stem-${tree.id}`))?.x_m).toBe(stored.x_m);

  // A failed checked move restores the confirmed coordinates immediately.
  await openStemDraft(page, tree.id);
  await activateCanvasTool(page, 'Alles einpassen');
  await page.route(translationEndpoint, route => route.fulfill({
    status: 500, contentType: 'application/json', body: '{}',
  }));
  const before = await expectCanopyCentered(page, tree.id);
  await page.mouse.move(before.x, before.y);
  await page.mouse.down();
  await page.mouse.move(before.x - 50, before.y + 30, { steps: 6 });
  const failure = waitForStemTranslation(page);
  await page.mouse.up();
  expect((await failure).status()).toBe(500);
  await expect(panel.getByRole('alert')).toContainText('Die Einzelpflanzen konnten nicht gespeichert werden.');
  await expect.poll(() => shape(page, `individual-stem-${tree.id}`)).toMatchObject({
    x_m: stored.x_m, y_m: stored.y_m,
  });
  await expectCanopyCentered(page, tree.id);
  expect((await individualPlans(page, location.id))[0].individual_positions[0]).toMatchObject(stored);

  await page.unroute(translationEndpoint);
  const secondTab = await context.newPage();
  await secondTab.goto('/app/fields-beds');
  await page.bringToFront();
  const detail = `/planting-plans/${created.id}/`;
  const winBefore = async (notes: string) => apiRequest<Plan>(secondTab, 'PATCH', detail, { notes });
  await page.route(translationEndpoint, async route => {
    await winBefore('In the second tab before the move');
    await route.continue();
  }, { times: 1 });
  const samePosition = await expectCanopyCentered(page, tree.id);
  await page.mouse.move(samePosition.x, samePosition.y);
  await page.mouse.down();
  await page.mouse.move(samePosition.x - 35, samePosition.y + 25, { steps: 6 });
  const staleMove = waitForStemTranslation(page);
  await page.mouse.up();
  const move = await staleMove;
  expect(move.status()).toBe(409);
  expect(await move.json()).toMatchObject({ conflict: { subject: 'planting_plan', actor: 'self' } });
  const moveAlert = page.getByRole('alert').filter({ hasText: 'Die Verschiebung wurde nicht gespeichert.' });
  await expect(moveAlert).toContainText('über dein Benutzerkonto geändert, möglicherweise in einem anderen Fenster');
  await expect(moveAlert).not.toContainText('Entwurf');
  await expect.poll(() => shape(page, `individual-stem-${tree.id}`)).toMatchObject({
    x_m: stored.x_m, y_m: stored.y_m,
  });
  await moveAlert.getByRole('button', { name: 'Aktuelle Daten laden' }).click();
  await page.screenshot({ path: info.outputPath('direct-plant-conflict.png'), animations: 'disabled' });

  const canopy = panel.getByRole('textbox', { name: 'Pflanzendurchmesser (m)', exact: true });
  await canopy.fill('4,2');
  const legacyPlacement = /\/planting-plans\/\d+\/individual-placement\/$/;
  await page.route(legacyPlacement, async route => {
    await winBefore('In the second tab before the draft save');
    await route.continue();
  }, { times: 1 });
  const [staleDraft] = await Promise.all([
    page.waitForResponse(response => legacyPlacement.test(new URL(response.url()).pathname)),
    panel.getByRole('button', { name: 'Speichern', exact: true }).click(),
  ]);
  expect(staleDraft.status()).toBe(409);
  const draftAlert = panel.getByRole('alert');
  await expect(moveAlert).toBeHidden();
  await expect(draftAlert).toContainText('Dein Entwurf bleibt geöffnet.');
  // Metres show centimetre precision (#2116).
  await expect(canopy).toHaveValue('4,20');
  await canopy.fill('4,3');
  await expect(draftAlert).toContainText('Dein Entwurf bleibt geöffnet.');
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toBeDisabled();
  expect((await apiRequest<Plan>(secondTab, 'GET', detail)).estimated_canopy_diameter_m).toBe(created.estimated_canopy_diameter_m);
  await page.screenshot({ path: info.outputPath('draft-plant-conflict.png'), animations: 'disabled' });
  await draftAlert.getByRole('button', { name: 'Neu laden und Entwurf verwerfen' }).click();
  await expect(panel).toBeHidden();
  await secondTab.close();
});

test('commits several selected stems together on arrow key release in Edit positions (#1873)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-plants-batch-nudge', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 24, length_m: 26 });
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Stammparzelle', width_m: 18, length_m: 18,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: plot.id, name: 'Stammbeet', width_m: 5, length_m: 8,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Stammkultur' });
  const plan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, bed: bed.id, planting_date: '2026-05-15',
    placement_mode: 'individual_bed', cultivation_type: 'purchased_transplant',
    individual_positions: [{ x_m: 1, y_m: 2 }, { x_m: 2, y_m: 4 }, { x_m: 3, y_m: 6 }],
  });
  const [first, second, third] = plan.individual_positions;

  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await activateCanvasTool(page, 'Alles einpassen');
  const firstMarker = await canvasInteractionPoint(page, `individual-stem-${first.id}`);
  await page.mouse.click(firstMarker.x, firstMarker.y);
  await page.getByTestId('graphical-object-preview').getByRole('button', { name: 'Positionen bearbeiten' }).click();
  const panel = individualPlantsPanel(page);
  await expect(panel).toHaveAccessibleName('Positionen bearbeiten');

  const click = async (id: string, additive = false) => {
    const marker = await canvasInteractionPoint(page, `individual-stem-${id}`);
    if (additive) await page.keyboard.down('Shift');
    await page.mouse.click(marker.x, marker.y);
    if (additive) await page.keyboard.up('Shift');
  };
  await click(first.id);
  await click(second.id, true);
  const coordinates = async (id: string) => {
    const node = (await shape(page, `individual-stem-${id}`))!;
    return { x: Number(node.x_m), y: Number(node.y_m) };
  };
  const before = await Promise.all([first.id, second.id, third.id].map(coordinates));
  let writes = 0;
  page.on('request', request => { if (request.url().endsWith('/graphic-translation/')) writes += 1; });
  await page.keyboard.down('Shift');
  await page.keyboard.down('ArrowRight');
  await page.keyboard.up('Shift');
  await page.keyboard.down('ArrowRight');
  await expect.poll(async () => {
    const now = await coordinates(first.id);
    return Math.abs(now.x - before[0].x) + Math.abs(now.y - before[0].y);
  }).toBeGreaterThan(0.9);
  expect(writes).toBe(0);
  const translation = waitForStemTranslation(page);
  await page.keyboard.up('ArrowRight');
  const moved = await translation;
  expect(moved.status(), await moved.text()).toBe(200);
  expect(writes).toBe(1);
  await expect(panel.getByRole('button', { name: 'Speichern', exact: true })).toHaveCount(0);
  // Saved history lives in the workspace toolbar (#1993).
  const history = page.getByTestId('graphical-history-tools');
  await expect(history.getByRole('button', { name: 'Rückgängig' })).toBeEnabled();
  const after = await Promise.all([first.id, second.id, third.id].map(coordinates));
  // One common delta for the selected stems; the third stays.
  expect(after[1].x - before[1].x).toBeCloseTo(after[0].x - before[0].x, 2);
  expect(after[1].y - before[1].y).toBeCloseTo(after[0].y - before[0].y, 2);
  expect(after[2]).toEqual(before[2]);

  // The step is one history entry: Ctrl/⌘+Z restores both stems, Ctrl/⌘+Shift+Z and the toolbar redo it (#1780).
  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => coordinates(first.id)).toEqual(before[0]);
  expect(await coordinates(second.id)).toEqual(before[1]);
  await expect(history.getByRole('button', { name: 'Wiederholen' })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(() => coordinates(first.id)).toEqual(after[0]);
  await history.getByRole('button', { name: 'Rückgängig' }).click();
  await expect.poll(() => coordinates(second.id)).toEqual(before[1]);
  await waitForGraphicWriteIdle(page, 'redo');
  await history.getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(() => coordinates(second.id)).toEqual(after[1]);
  await waitForGraphicWriteIdle(page, 'undo');

  const stored = (await individualPlans(page, site.id)).find(item => item.id === plan.id)!;
  const storedById = new Map(stored.individual_positions.map(stem => [stem.id, stem]));
  expect(storedById.get(first.id)).toMatchObject({ x_m: after[0].x, y_m: after[0].y });
  expect(storedById.get(second.id)).toMatchObject({ x_m: after[1].x, y_m: after[1].y });
  expect(storedById.get(third.id)).toMatchObject({ x_m: third.x_m, y_m: third.y_m });

  // Fit the site so neither selected stem sits under the zoom controls after nudging.
  await activateCanvasTool(page, 'Alles einpassen');
  // Drag either selected stem to move both. The companion previews the same delta before release.
  const marker = await canvasInteractionPoint(page, `individual-stem-${first.id}`);
  await page.mouse.move(marker.x, marker.y);
  await page.mouse.down();
  await page.mouse.move(marker.x - 24, marker.y, { steps: 4 });
  await expect.poll(() => coordinates(second.id)).not.toEqual(after[1]);
  expect(writes).toBe(1);
  const dragTranslation = waitForStemTranslation(page);
  await page.mouse.up();
  const dragged = await dragTranslation;
  expect(dragged.status(), await dragged.text()).toBe(200);
  expect(writes).toBe(2);
  const { plan: draggedPlan } = await dragged.json() as { plan: Plan };
  const [draggedFirst, draggedSecond, unchanged] = draggedPlan.individual_positions;
  expect(draggedFirst.x_m - after[0].x).toBeCloseTo(draggedSecond.x_m - after[1].x, 2);
  expect(draggedFirst.y_m - after[0].y).toBeCloseTo(draggedSecond.y_m - after[1].y, 2);
  expect(unchanged).toEqual(third);
});

test('selects the plants whose stems lie inside a Shift+drag box (#1779)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, 'individual-plants-box-select', { loginAsAdmin: true });
  const { results: [site] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${site.id}/`, { width_m: 24, length_m: 26 });
  const plot = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: site.id, name: 'Rahmenparzelle', width_m: 18, length_m: 18,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', { name: 'Rahmenkultur' });
  const plan = await apiRequest<Plan>(page, 'POST', '/planting-plans/', {
    season: season.id, crop: crop.id, parcel: plot.id, planting_date: '2026-05-15',
    placement_mode: 'individual_parcel', cultivation_type: 'purchased_transplant',
    individual_positions: [{ x_m: 3, y_m: 3 }, { x_m: 5, y_m: 4 }, { x_m: 14, y_m: 14 }],
  });
  const [first, second, third] = plan.individual_positions;
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await canvasInteractionPoint(page, `individual-stem-${first.id}`);
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await activateCanvasTool(page, 'Alles einpassen');
  await activateCanvasTool(page, 'Hineinzoomen');
  const marker = async (id: string) => (await shape(page, `individual-stem-${id}`))!.screen;
  const [a, b, c] = [await marker(first.id), await marker(second.id), await marker(third.id)];
  const parcel = (await shape(page, `field-rect-${plot.id}`))!.screen;
  const right = Math.max(a.x + a.width, b.x + b.width) + 10;
  const top = Math.min(a.y, b.y) - 10;
  const bottom = Math.max(a.y + a.height, b.y + b.height) + 10;
  // The box starts left of the parcel, in the free space of the location.
  const from = { x: parcel.x - 8, y: top };
  expect(c.x > right || c.y > bottom || c.y + c.height < top || c.x + c.width < from.x).toBe(true);
  const writes: string[] = [];
  page.on('request', req => {
    if (req.url().includes('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push(req.url());
  });
  const canvas = (await page.locator('.konvajs-content:visible').boundingBox())!;
  const sidebar = (await page.getByTestId('graphical-sidebar').boundingBox())!;
  await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(sidebar.x + sidebar.width / 2, bottom, { steps: 4 });
  await expect.poll(async () => {
    const rect = (await shape(page, 'graphical-selection-box'))?.screen;
    return rect ? Math.abs(rect.x + rect.width - canvas.x - canvas.width) : Infinity;
  }).toBeLessThan(2);
  await page.mouse.move(right, bottom, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const bar = page.getByTestId('individual-plant-selection');
  await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');

  // Extend the selection by enclosing only the third stem and releasing over the sidebar.
  const last = await marker(third.id);
  const updatedParcel = (await shape(page, `field-rect-${plot.id}`))!.screen;
  await page.keyboard.down('Shift');
  await page.mouse.move(updatedParcel.x - 8, last.y - 5);
  await page.mouse.down();
  await page.mouse.move(sidebar.x + sidebar.width / 2, last.y + last.height + 5, { steps: 5 });
  const clickCount = await page.evaluateHandle(() => {
    const clicks = { count: 0 };
    document.addEventListener('click', () => { clicks.count++; }, { once: true });
    return clicks;
  });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(bar.getByRole('status')).toHaveText('3 Pflanzen ausgewählt');
  expect(await clickCount.evaluate(clicks => clicks.count)).toBe(0);
  expect(writes).toEqual([]);
});
