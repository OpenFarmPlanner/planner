import { openPlanningDestination } from './planning-navigation';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type Konva from 'konva';
import type { Crop, Field, IndividualPlantPosition, PaginatedResponse, PlantingPlan, Task } from '../src/api/types';
import {
  apiRequest, canvasInteractionPoint, graphicZoom, individualPlantsPanel, loginWithDeterministicProject, pausePlacement, placementTool, selectGraphicDisplay,
} from './utils';

test.use({ serviceWorkers: 'block' });

const overdueTitle = 'Einzelpflanzen vereinzeln';
const upcomingTitle = 'Einzelpflanzen mulchen';
const unlinkedTitle = 'Parzellenweg pflegen';
const date = '2026-05-15';
const stemTarget = (page: Page, id: string) => page.locator(`[data-graphical-object-target="plant:${id}"]`);
const preview = (page: Page) => page.getByTestId('graphical-object-preview');
type SavedPlantPlan = PlantingPlan & { id: number; individual_positions: IndividualPlantPosition[] };

async function fixture(page: Page, request: APIRequestContext, scenario: string, withTasks = false) {
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, scenario, { demoProject: true, demoYear: 2026, loginAsAdmin: true });
  const { results: fields } = await apiRequest<PaginatedResponse<Field>>(page, 'GET', '/fields/');
  const parcel = fields.find(field => field.name === 'Frühbeete Nord')!;
  const { results: individual } = await apiRequest<PaginatedResponse<SavedPlantPlan>>(page, 'GET', `/planting-plans/?individual_location=${parcel.location}`);
  const orchard = individual.find(plan => plan.parcel === parcel.id)!;
  const { results: crops } = await apiRequest<PaginatedResponse<Crop>>(page, 'GET', '/crops/');
  const annual = crops.find(crop => crop.name === 'Rote Rübe') ?? crops.find(crop => crop.name === 'Karotte')!;
  const areaCrop = crops.find(crop => crop.name === 'Kopfsalat')!;
  const bed = await apiRequest<{ id: number; name: string }>(page, 'POST', '/beds/', {
    field: parcel.id, name: 'Mischbeet für Einzelpflanzen', width_m: 4, length_m: 6,
  });
  const area = await apiRequest<SavedPlantPlan>(page, 'POST', '/planting-plans/', {
    bed: bed.id, crop: areaCrop.id, season: orchard.season, planting_date: '2026-05-01',
    cultivation_type: 'direct_sowing', area_usage_sqm: 4,
  });
  const plan = await apiRequest<SavedPlantPlan>(page, 'POST', '/planting-plans/', {
    bed: bed.id, crop: annual.id, season: orchard.season, placement_mode: 'individual_bed',
    planting_date: '2026-05-01', harvest_date: '2026-06-02', harvest_end_date: '2026-06-20',
    cultivation_type: 'direct_sowing', individual_positions: [{ x_m: 1.2, y_m: 1.4 }, { x_m: 2.8, y_m: 4.7 }],
  });
  if (withTasks) {
    for (const id of [plan.id, area.id]) {
      const { results } = await apiRequest<PaginatedResponse<Task>>(page, 'GET', `/tasks/?planting_plan=${id}`);
      for (const task of results.filter(task => task.planting_plan === id && ['pending', 'in_progress'].includes(task.status))) {
        await apiRequest(page, 'PATCH', `/tasks/${task.id}/`, { status: 'completed' });
      }
    }
    for (const [title, due_date, planting_plan, status] of [
      [overdueTitle, '2026-05-12', plan.id, 'pending'],
      [upcomingTitle, '2026-05-17', plan.id, 'pending'],
      ['Einzelpflanzen bewässern', '2026-05-13', plan.id, 'completed'],
      [unlinkedTitle, '2026-05-11', null, 'pending'],
    ] as const) {
      await apiRequest(page, 'POST', '/tasks/', { title, due_date, planting_plan, status,
        field: planting_plan ? null : parcel.id, season: orchard.season, description: '', assigned_to: null });
    }
  }
  return { orchard, bed, plan, area };
}

async function openGraphic(page: Page) {
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await page.getByRole('combobox', { name: /^Standort(?: · .+)?$/ }).click();
  await page.getByRole('option', { name: 'Hofgarten', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Standort: Hofgarten' })).toBeVisible();
}

async function shape(page: Page, key: string) {
  return page.evaluate(key => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const node = stage?.find('Circle, Ellipse, Rect, Group').find(item => item.getAttr('data-testid') === key);
    if (!stage || !node) return null;
    const bounds = node.getClientRect();
    const canvas = stage.container().getBoundingClientRect();
    return {
      x: bounds.x + canvas.x + bounds.width / 2,
      y: bounds.y + canvas.y + bounds.height / 2,
      world: node.getAbsolutePosition(stage),
      radius: node.getAttr('radius') ?? null,
      urgency: node.getAttr('data-task-urgency') ?? null,
      taskCount: node.getAttr('data-task-count') ?? null,
      count: node.getAttr('data-count') ?? null,
      phase: node.getAttr('data-crop-phase') ?? null,
      fill: node.getAttr('fill') ?? null,
      listening: node.listening(),
    };
  }, key);
}

const stem = (page: Page, id: string) => shape(page, `individual-stem-${id}`);

async function point(page: Page, id: string) {
  return canvasInteractionPoint(page, `individual-stem-${id}`);
}

async function clickStem(page: Page, id: string, button: 'left' | 'right' = 'left') {
  const { x, y } = await point(page, id);
  await page.mouse.click(x, y, { button });
}

async function setCropDate(page: Page, value: string) {
  await page.getByRole('button', { name: /^Stichtag für Kulturen · / }).click();
  const dialog = page.getByRole('dialog', { name: 'Stichtag für Kulturen' });
  await dialog.getByRole('button', { name: 'Stichtag', exact: true }).click();
  await dialog.locator('input[type="date"]').fill(value);
  await page.keyboard.press('Escape');
}

test('shows phases and shared plan tasks on orchard and mixed-bed markers in all modes', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { orchard, bed, plan, area } = await fixture(page, request, 'individual-display-tasks', true);
  const [first, second] = plan.individual_positions;
  const [apple] = orchard.individual_positions;
  await openGraphic(page);
  await selectGraphicDisplay(page, 'Kulturen');
  await page.getByRole('button', { name: /^Stichtag für Kulturen · / }).click();
  await page.getByRole('button', { name: 'Ganze Saison', exact: true }).click();
  await expect.poll(() => stem(page, first.id)).toMatchObject({ urgency: null, phase: null, listening: true });
  const neutral = (await stem(page, first.id))!.fill;
  expect(await shape(page, `individual-canopy-${first.id}`)).toBeNull();
  await expect.poll(() => shape(page, `individual-canopy-${apple.id}`)).toMatchObject({ listening: false });
  const canopy = (await shape(page, `individual-canopy-${apple.id}`))!;
  const appleShape = (await stem(page, apple.id))!;
  const appleParcel = (await shape(page, `field-rect-${orchard.parcel}`))!;
  const bedShape = (await shape(page, `bed-rect-${bed.id}`))!;
  const firstShape = (await stem(page, first.id))!;
  expect(canopy.radius).toBeCloseTo(Number(orchard.estimated_canopy_diameter_m) * 18 / 2);
  expect(canopy.world).toEqual(appleShape.world);
  expect(appleShape.world.y - appleParcel.world.y).toBeCloseTo(Number(apple.x_m) * 18);
  expect(firstShape.world.y - bedShape.world.y).toBeCloseTo(Number(first.x_m) * 18);
  expect(firstShape.world.x - bedShape.world.x).toBeCloseTo((6 - Number(first.y_m)) * 18);
  await setCropDate(page, date);
  await expect.poll(() => stem(page, first.id)).toMatchObject({ phase: 'growth', urgency: null });
  expect((await stem(page, first.id))!.fill).not.toBe(neutral);
  await setCropDate(page, '2026-04-25');
  await expect(stemTarget(page, first.id)).toHaveCount(0);
  expect(plan.harvest_date).toBeTruthy();
  await setCropDate(page, plan.harvest_date!);
  await expect.poll(() => stem(page, first.id)).toMatchObject({ phase: 'harvest', urgency: null });
  await page.getByRole('button', { name: /^Stichtag für Kulturen · / }).click();
  await page.getByRole('button', { name: 'Ganze Saison', exact: true }).click();
  await expect.poll(() => stem(page, first.id)).toMatchObject({ phase: null, urgency: null });

  await selectGraphicDisplay(page, 'Aufgaben');
  await expect.poll(() => shape(page, `individual-aggregate-${plan.id}`))
    .toMatchObject({ phase: null, urgency: 'overdue', count: 2, taskCount: 2 });
  await expect.poll(() => shape(page, `bed-rect-${bed.id}`)).toMatchObject({ urgency: null });
  expect(await stem(page, first.id)).toBeNull();
  expect(await stem(page, second.id)).toBeNull();
  expect(await stem(page, apple.id)).toBeNull();
  const overdueFill = (await shape(page, `individual-aggregate-marker-${plan.id}`))!.fill;
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await setCropDate(page, date);
  await expect.poll(() => stem(page, first.id))
    .toMatchObject({ phase: 'growth', urgency: 'overdue', fill: overdueFill, taskCount: 2 });
  await expect.poll(() => stem(page, second.id))
    .toMatchObject({ phase: 'growth', fill: overdueFill, taskCount: null });
  const taskPill = await page.evaluate(planId => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const node = stage?.findOne((item: Konva.Node) => item.getAttr('data-testid') === `individual-task-count-${planId}`) as Konva.Text | null;
    if (!node) return null;
    const rect = node.getClientRect();
    return {
      text: node.text(),
      lines: (node as unknown as { textArr: { text: string }[] }).textArr.map(line => line.text),
      fontSize: node.fontSize(),
      height: Math.round(rect.height),
      width: Math.round(rect.width),
    };
  }, plan.id);
  expect(taskPill).not.toBeNull();
  expect(taskPill!.fontSize).toBe(13);
  expect(taskPill!.height).toBeGreaterThanOrEqual(20);
  expect(taskPill!.height).toBeLessThanOrEqual(22);
  expect(taskPill!.lines).toEqual([taskPill!.text]);
  const position = await point(page, first.id);
  await page.mouse.move(position.x, position.y);
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toHaveCount(0);
  await clickStem(page, first.id);
  const selected = preview(page);
  await expect(selected).toContainText(`Pflanze 1 von 2 · ${bed.name}`);
  await expect(selected).toContainText('Geplantes Wachstum');
  await expect(selected.getByText(overdueTitle, { exact: true })).toHaveCount(1);
  await expect(selected.getByRole('listitem').filter({ hasText: overdueTitle })).toContainText(/Überfällig.*12.5.2026/);
  await expect(selected.getByRole('listitem').filter({ hasText: upcomingTitle })).toContainText('in 2 Tagen');
  await expect(selected).not.toContainText(unlinkedTitle);
  await expect(tooltip).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('individual-selected-tasks.png') });
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'PATCH' && new URL(request.url()).pathname.includes('/tasks/')) writes.push(request.url());
  });
  await preview(page).getByRole('checkbox', { name: new RegExp(overdueTitle) }).click();
  await expect.poll(() => stem(page, first.id)).toMatchObject({ urgency: 'upcoming', taskCount: 1 });
  const upcomingFill = (await stem(page, first.id))!.fill;
  await expect.poll(() => stem(page, second.id)).toMatchObject({ fill: upcomingFill, taskCount: null });
  await preview(page).getByRole('checkbox', { name: new RegExp(upcomingTitle) }).click();
  await expect.poll(() => stem(page, first.id)).toMatchObject({ urgency: null, fill: neutral });
  await expect.poll(() => shape(page, `bed-rect-${bed.id}`)).toMatchObject({ urgency: null });
  expect(writes).toHaveLength(2);
  await page.keyboard.press('Escape');
  await expect.poll(() => stem(page, first.id)).toMatchObject({ phase: 'growth', urgency: null, fill: neutral });
  await page.reload();
  await expect.poll(() => stem(page, first.id)).toMatchObject({ phase: 'growth', urgency: null, fill: neutral });
  // Collapse the sidebar so the zoomed drawing keeps both plantings in view (#1993).
  await page.getByTestId('graphical-sidebar-toggle').click();
  await expect(page.getByTestId('graphical-sidebar')).toHaveAttribute('data-expanded', 'false');
  const anchor = await point(page, apple.id);
  await page.mouse.move(anchor.x, anchor.y);
  for (let index = 0; index < 5; index += 1) await page.mouse.wheel(0, -140);
  const hasLabel = async (positions: IndividualPlantPosition[]) => (await Promise.all(positions.map(position =>
    shape(page, `individual-label-${position.id}`)))).some(label => label?.listening === false);
  await expect.poll(() => hasLabel(orchard.individual_positions)).toBe(true);
  await expect.poll(() => hasLabel(plan.individual_positions)).toBe(true);
  const labelTexts = await page.evaluate(() => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    return (stage?.find('Group') ?? [])
      .filter(group => String(group.getAttr('data-testid') ?? '').startsWith('individual-label-'))
      .map(group => (group as Konva.Group).find('Text').map(node => ({
        text: (node as Konva.Text).text(),
        fontSize: (node as Konva.Text).fontSize(),
        // The lines Konva draws: one complete line means the name was neither cut nor ellipsized (#2347).
        lines: (node as unknown as { textArr: { text: string }[] }).textArr.map(line => line.text),
      })));
  });
  expect(labelTexts.length).toBeGreaterThan(0);
  for (const texts of labelTexts) {
    expect(texts).toHaveLength(1);
    expect(texts[0].text).not.toMatch(/Geplante|Geplantes|Ernte|Wachstum|Belegung/);
    expect(texts[0].fontSize).toBeGreaterThanOrEqual(11);
    expect(texts[0].fontSize).toBeLessThanOrEqual(14);
    expect(texts[0].lines).toEqual([texts[0].text]);
  }
  await page.screenshot({ path: info.outputPath('individual-crop-labels-zoom.png') });
  expect(await apiRequest(page, 'GET', `/planting-plans/${area.id}/`)).toMatchObject({ placement_mode: 'area' });
});

/** The task-count marker and the drawn text of every bed label of one bed, in the canvas's pixels (#2665). */
async function markerAndBedLabels(page: Page, planId: number, bedId: number) {
  return page.evaluate(({ planId, bedId }) => {
    const stage = (window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
      .find(item => item.container()?.isConnected);
    const texts = (stage?.find('Text') ?? []) as Konva.Text[];
    const box = (node: Konva.Text, drawnWidth: boolean) => {
      const rect = node.getClientRect();
      const scale = node.getAbsoluteScale().x;
      return { x: rect.x, y: rect.y, width: drawnWidth ? Math.min(rect.width, node.getTextWidth() * scale) : rect.width, height: rect.height };
    };
    const marker = texts.find(node => node.getAttr('data-testid') === `individual-task-count-${planId}`);
    const labels = texts.filter(node => new RegExp(`^bed-(label|crop-label|task-label|more-tasks-label|task-due|task-icon)-${bedId}(-|$)`)
      .test(String(node.getAttr('data-testid') ?? '')));
    return {
      marker: marker ? box(marker, false) : null,
      labels: labels.map(node => ({ id: String(node.getAttr('data-testid')), text: node.text(), ...box(node, true) })),
    };
  }, { planId, bedId });
}

/** The issue's bed: five melons, one near the top next to the bed label, and 14 open tasks (#2665). */
async function melonBedFixture(page: Page, request: APIRequestContext, scenario: string) {
  const { orchard } = await fixture(page, request, scenario, true);
  const species = await apiRequest<PaginatedResponse<{ id: number }>>(page, 'GET', '/crop-species/?page_size=1');
  const melon = await apiRequest<Crop>(page, 'POST', '/crops/', {
    name: 'Wassermelone', variety: 'Crimson Sweet', crop_species: species.results[0].id,
    cultivation_types: ['direct_sowing'], growth_duration_days: 60, harvest_duration_days: 20,
  });
  const bed = await apiRequest<{ id: number; name: string }>(page, 'POST', '/beds/', {
    field: orchard.parcel, name: 'Melonenbeet', width_m: 4, length_m: 6,
  });
  const plan = await apiRequest<SavedPlantPlan>(page, 'POST', '/planting-plans/', {
    bed: bed.id, crop: melon.id, season: orchard.season, placement_mode: 'individual_bed',
    planting_date: '2026-05-01', harvest_date: '2026-06-02', harvest_end_date: '2026-06-20', cultivation_type: 'direct_sowing',
    individual_positions: [{ x_m: 0.5, y_m: 3 }, { x_m: 1.6, y_m: 5 }, { x_m: 2.2, y_m: 1 }, { x_m: 3, y_m: 3.5 }, { x_m: 3.6, y_m: 5.5 }],
  });
  const { results: open } = await apiRequest<PaginatedResponse<Task>>(page, 'GET', `/tasks/?planting_plan=${plan.id}`);
  for (const task of open) await apiRequest(page, 'PATCH', `/tasks/${task.id}/`, { status: 'completed' });
  for (let index = 0; index < 14; index += 1) {
    await apiRequest(page, 'POST', '/tasks/', { title: `Melonen pflegen ${index + 1}`, due_date: '2026-05-12', planting_plan: plan.id,
      status: 'pending', field: null, season: orchard.season, description: '', assigned_to: null });
  }
  return { plan, bed };
}

const scaleBarMeters = (text: string) => {
  const [, value, unit] = /([\d,]+)\s*(cm|m)/.exec(text)!;
  return Number(value.replace(',', '.')) / (unit === 'cm' ? 100 : 1);
};

/** Zooms around the bed until the scale bar reads `target`. */
async function zoomToScaleBar(page: Page, bedId: number, target: string) {
  const bar = page.getByTestId('graphical-scale-indicator');
  const read = async () => (await bar.innerText()).replace(/\s+/g, ' ').trim();
  for (let step = 0; step < 60 && await read() !== target; step += 1) {
    const before = await graphicZoom(page);
    const anchor = (await shape(page, `bed-rect-${bedId}`))!;
    await page.mouse.move(anchor.x, anchor.y);
    await page.mouse.wheel(0, scaleBarMeters(target) < scaleBarMeters(await read()) ? -140 : 140);
    await expect.poll(() => graphicZoom(page)).not.toBe(before);
  }
  await expect.poll(read).toBe(target);
  await page.waitForTimeout(300);
}

async function expectMarkerClearOfBedLabels(page: Page, planId: number, bedId: number, step: string) {
  const { marker, labels } = await markerAndBedLabels(page, planId, bedId);
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  if (marker) for (const label of labels) {
    expect(overlaps(marker, label), `${step}: ${label.id} "${label.text}" covers the marker`).toBe(false);
  }
  return { marker, labels };
}

const markerLabelScales = ['2 m', '50 cm', '5 m'];

test('keeps bed labels and the task-count marker of an individual planting clear of each other at every zoom (#2665)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan, bed } = await melonBedFixture(page, request, 'individual-marker-label-obstacle');
  await openGraphic(page);
  await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
  await expect.poll(async () => (await markerAndBedLabels(page, plan.id, bed.id)).marker).not.toBeNull();
  await page.getByTestId('graphical-sidebar-toggle').click();
  await expect(page.getByTestId('graphical-sidebar')).toHaveAttribute('data-expanded', 'false');
  let labelsSeen = 0;
  for (const scale of markerLabelScales) {
    await zoomToScaleBar(page, bed.id, scale);
    const { labels } = await expectMarkerClearOfBedLabels(page, plan.id, bed.id, scale);
    labelsSeen += labels.length;
    await page.screenshot({ path: info.outputPath(`marker-label-${scale.replace(' ', '')}.png`) });
  }
  expect(labelsSeen).toBeGreaterThan(0);
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } });

  test('keeps bed labels and the task-count marker clear of each other (#2665)', async ({ page, request }, info) => {
    const { plan, bed } = await melonBedFixture(page, request, 'individual-marker-label-obstacle-phone');
    await openGraphic(page);
    await selectGraphicDisplay(page, 'Kulturen & Aufgaben');
    await expect.poll(async () => (await markerAndBedLabels(page, plan.id, bed.id)).marker).not.toBeNull();
    for (const scale of markerLabelScales) {
      await zoomToScaleBar(page, bed.id, scale);
      await expectMarkerClearOfBedLabels(page, plan.id, bed.id, scale);
      await page.screenshot({ path: info.outputPath(`marker-label-phone-${scale.replace(' ', '')}.png`) });
    }
  });
});

test('opens exact plan actions by keyboard and removes the selected plant directly from Graphic', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan } = await fixture(page, request, 'individual-display-context');
  const [first, second] = plan.individual_positions;
  await openGraphic(page);
  await expect(stemTarget(page, first.id)).toHaveAccessibleName(/Pflanze 1 von 2/);
  await stemTarget(page, first.id).focus();
  await page.keyboard.press('ArrowRight');
  await expect(stemTarget(page, second.id)).toBeFocused();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu');
  const labels = [
    'Anbauplan-Details', 'Zur Kultur', 'Ausfall erfassen', 'Einzelpflanzen bearbeiten', 'Weitere Pflanze setzen',
    'Mehrere auswählen', 'Pflanze entfernen',
  ];
  await expect(menu.getByRole('menuitem')).toHaveText(labels);
  await page.keyboard.press('Escape');
  const read = () => apiRequest<SavedPlantPlan>(page, 'GET', `/planting-plans/${plan.id}/`);

  // Delete (Entf) on the focused marker opens the same validated removal; a held key does nothing more.
  await stemTarget(page, second.id).focus();
  await page.keyboard.press('Delete');
  const removal = page.getByRole('dialog', { name: 'Pflanze entfernen' });
  await expect(removal.getByRole('radio', { name: /^Pflanze entfernen/ })).toBeChecked();
  await expect(removal).toContainText('Die geplante Anzahl sinkt von 2 auf 1.');
  await removal.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(removal).toBeHidden();
  expect((await read()).individual_positions).toEqual(plan.individual_positions);

  await clickStem(page, second.id);
  const inspector = page.getByTestId('graphical-object-preview');
  await expect(inspector.getByTestId('individual-plant-counts')).toHaveText('2 von 2 positioniert');
  await inspector.getByRole('button', { name: 'Pflanze entfernen', exact: true }).click();
  await removal.getByRole('button', { name: 'Pflanze entfernen', exact: true }).click();
  await expect.poll(async () => (await read()).individual_positions).toEqual([first]);
  expect(await read()).toMatchObject({ plants_count: 1, pending_plants_count: 0 });
  await expect(stemTarget(page, second.id)).toHaveCount(0);

  // The last plant of a plan cannot be removed; clearing its position keeps it planned.
  await clickStem(page, first.id, 'right');
  await menu.getByRole('menuitem', { name: 'Pflanze entfernen' }).click();
  await expect(removal.getByRole('radio', { name: /^Pflanze entfernen/ })).toBeDisabled();
  await expect(removal.getByRole('radio', { name: /^Nur Position entfernen/ })).toBeChecked();
  await expect(removal).toContainText('Ein Anbauplan behält mindestens eine Pflanze.');
  await removal.getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(removal).toBeHidden();
  await clickStem(page, first.id, 'right');
  await menu.getByRole('menuitem', { name: 'Weitere Pflanze setzen' }).click();
  const panel = individualPlantsPanel(page);
  await pausePlacement(panel);
  await expect(placementTool(panel, 'Einzeln')).toHaveAttribute('aria-pressed', 'false');
  // The plan already exists, so the session ends with Done; nothing was added (#2716).
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(panel).toHaveCount(0);
  expect((await read()).individual_positions).toEqual([first]);
  await page.reload();
  await expect(stemTarget(page, first.id)).toHaveAccessibleName(/Pflanze 1 von 1/);
  await expect(stemTarget(page, second.id)).toHaveCount(0);
  await clickStem(page, first.id);
  await expect(page.getByTestId('graphical-object-preview').getByTestId('individual-plant-counts'))
    .toHaveText('1 von 1 positioniert');
  await page.keyboard.press('Escape');
  await stemTarget(page, first.id).press('Shift+F10');
  await menu.getByRole('menuitem', { name: 'Anbauplan-Details' }).click();
  await expect(page).toHaveURL(new RegExp(`/app/planting-plans/${plan.id}$`));
});

test('selects plants across plans with Shift and removes them in one validated batch', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan, orchard } = await fixture(page, request, 'individual-multi-select');
  const [first, second] = plan.individual_positions;
  const [tree] = orchard.individual_positions;
  await openGraphic(page);
  await expect.poll(() => stem(page, first.id)).not.toBeNull();
  // Wait for the demo plan's tasks as well as its marker before comparing the full rendering after Undo.
  await expect.poll(async () => (await stem(page, first.id))?.urgency).toBe('overdue');
  const positionBeforeUndo = await stem(page, first.id);
  const cropDate = page.getByRole('button', { name: /^Stichtag für Kulturen · / });
  const dateBeforeUndo = await cropDate.textContent();
  const bar = page.getByTestId('individual-plant-selection');
  const read = (id: number) => apiRequest<SavedPlantPlan>(page, 'GET', `/planting-plans/${id}/`);
  const removals: string[] = [];
  page.on('request', item => { if (item.url().endsWith('/individual-removal/')) removals.push(item.method()); });

  await page.keyboard.down('Shift');
  await clickStem(page, first.id);
  await clickStem(page, tree.id);
  await page.keyboard.up('Shift');
  await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');
  await expect(page.getByTestId('graphical-object-preview')).toHaveCount(0);
  await expect(stemTarget(page, first.id)).toHaveAttribute('aria-pressed', 'true');
  await bar.getByRole('button', { name: 'Pflanzen entfernen' }).click();
  const removal = page.getByRole('dialog', { name: '2 Pflanzen entfernen' });
  await expect(removal.getByRole('listitem')).toHaveCount(2);
  // A loss recorded after the dialog opened is only seen by the server's check: it rejects the
  // whole batch, and neither plan changes. Recorded earlier, a reload of Graphic may already
  // show it and offer only position removal.
  await apiRequest(page, 'POST', '/crop-losses/', {
    planting_plan: orchard.id, date: '2026-05-10', loss_type: 'partial', cause: 'frost',
  });
  const orchardBefore = await read(orchard.id);
  await removal.getByRole('button', { name: 'Pflanzen entfernen' }).click();
  await expect(page.getByText('Für einen der Anbaupläne sind Ernten oder Ausfälle erfasst. Es wurde nichts entfernt.')).toBeVisible();
  expect((await read(plan.id)).individual_positions).toEqual(plan.individual_positions);
  expect((await read(orchard.id)).individual_positions).toEqual(orchardBefore.individual_positions);
  await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');
  await bar.getByRole('button', { name: 'Pflanzen entfernen' }).click();
  await removal.getByRole('radio', { name: /^Nur Positionen entfernen/ }).check();
  await removal.getByRole('button', { name: 'Nur Positionen entfernen' }).click();
  await expect.poll(async () => (await read(plan.id)).individual_positions).toEqual([second]);
  expect(await read(orchard.id)).toMatchObject({
    plants_count: orchardBefore.plants_count,
    individual_positions: orchardBefore.individual_positions.filter(item => item.id !== tree.id),
  });
  expect(removals).toEqual(['POST', 'POST']);
  await expect(bar).toHaveCount(0);

  const positionToast = page.getByRole('alert').filter({ hasText: 'Pflanzenpositionen entfernt.' });
  await positionToast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(async () => (await read(plan.id)).individual_positions).toEqual(plan.individual_positions);
  expect((await read(orchard.id)).individual_positions).toEqual(orchardBefore.individual_positions);
  await expect(stemTarget(page, first.id)).toBeVisible();
  await expect.poll(() => stem(page, first.id)).toEqual(positionBeforeUndo);
  await expect(cropDate).toHaveText(dateBeforeUndo!);

  // Delete inside the selection removes the selected plant itself; Escape clears a selection.
  // One Shift-selected plant shows its details, as a click does (#2336).
  const inspector = page.getByTestId('graphical-object-preview');
  await page.keyboard.down('Shift');
  await clickStem(page, second.id);
  await page.keyboard.up('Shift');
  await expect(inspector.getByRole('heading', { level: 2 })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Schließen', exact: true }).focus();
  await page.keyboard.press('Delete');
  const single = page.getByRole('dialog', { name: 'Pflanze entfernen' });
  await expect(single).toContainText('Die geplante Anzahl sinkt von 2 auf 1.');
  await single.getByRole('button', { name: 'Pflanze entfernen' }).click();
  await expect.poll(async () => (await read(plan.id)).plants_count).toBe(1);
  expect(await read(plan.id)).toMatchObject({ individual_positions: [first], pending_plants_count: 0 });
  const plantToast = page.getByRole('alert').filter({ hasText: 'Einzelpflanzen entfernt.' });
  await plantToast.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(async () => (await read(plan.id)).individual_positions).toEqual(plan.individual_positions);
  await expect(stemTarget(page, second.id)).toBeVisible();

  const [other] = (await read(orchard.id)).individual_positions;
  await page.keyboard.down('Shift');
  await clickStem(page, other.id);
  await page.keyboard.up('Shift');
  await expect(inspector).toBeVisible();
  await expect(stemTarget(page, other.id)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(inspector).toHaveCount(0);
  await expect(stemTarget(page, other.id)).toHaveAttribute('aria-pressed', 'false');
  await expect(bar).toHaveCount(0);
});

test('nudges and drags compatible saved stems together in browsing mode', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { plan } = await fixture(page, request, 'individual-selected-moves');
  const [a, b] = plan.individual_positions;
  await openGraphic(page);
  await selectGraphicDisplay(page, 'Kulturen');
  const read = () => apiRequest<SavedPlantPlan>(page, 'GET', `/planting-plans/${plan.id}/`);
  const path = /\/graphic-translation\/$/;
  const requests: string[][] = [];
  page.on('request', request => { if (path.test(request.url())) requests.push(request.postDataJSON().stems); });
  const bar = page.getByTestId('individual-plant-selection');
  const inspector = page.getByTestId('graphical-object-preview');
  await page.keyboard.down('Shift');
  await clickStem(page, a.id);
  await page.keyboard.up('Shift');
  // One selected plant shows its details; a second one switches to the group (#2336).
  await expect(inspector).toBeVisible();
  await expect(bar).toHaveCount(0);
  await page.keyboard.down('Control');
  await clickStem(page, b.id);
  await page.keyboard.up('Control');
  await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');
  await expect(inspector).toHaveCount(0);
  expect(requests).toEqual([]);
  await bar.getByRole('button', { name: 'Auswahl aufheben' }).focus();
  const before = (await stem(page, a.id))!.world;
  await page.keyboard.down('ArrowRight');
  await expect.poll(async () => (await stem(page, a.id))!.world).not.toEqual(before);
  await bar.getByRole('button', { name: 'Auswahl aufheben' }).click();
  await expect(bar).toHaveCount(0);
  await page.keyboard.up('ArrowRight');
  await expect.poll(async () => (await stem(page, a.id))!.world).toEqual(before);
  expect(requests).toEqual([]);
  await page.keyboard.down('Shift');
  await clickStem(page, a.id);
  await expect(inspector).toBeVisible();
  await clickStem(page, b.id);
  await page.keyboard.up('Shift');
  await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');
  await bar.getByRole('button', { name: 'Auswahl aufheben' }).focus();
  let save = page.waitForResponse(path);
  await page.keyboard.press('ArrowRight');
  expect((await save).ok()).toBe(true);
  const nudged = await read();
  const position = await point(page, b.id);
  save = page.waitForResponse(path);
  await page.mouse.move(position.x, position.y);
  await page.mouse.down();
  await page.mouse.move(position.x + 8, position.y + 16, { steps: 8 });
  await page.mouse.up();
  expect((await save).ok()).toBe(true);
  expect(requests).toEqual([[a.id, b.id], [a.id, b.id]]);
  const moved = await read();
  expect(moved.individual_positions.map(p => p.id)).toEqual([a.id, b.id]);
  expect(moved.plants_count).toBe(plan.plants_count);
  const [first, second] = moved.individual_positions;
  expect(second.x_m - first.x_m).toBeCloseTo(b.x_m - a.x_m);
  expect(second.y_m - first.y_m).toBeCloseTo(b.y_m - a.y_m);
  await bar.getByRole('button', { name: 'Auswahl aufheben' }).focus();
  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(async () => (await read()).individual_positions).toEqual(nudged.individual_positions);
  await expect(page.getByRole('button', { name: 'Wiederholen', exact: true })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+Z');
  await expect.poll(async () => (await read()).individual_positions).toEqual(moved.individual_positions);
  await page.reload();
  expect((await read()).individual_positions).toEqual(moved.individual_positions);
});

test.describe('plant multi-selection by touch', () => {
  test.use({ hasTouch: true });

  test('starts a selection from the long-press menu and toggles plants by tapping', async ({ page, request }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    const { plan } = await fixture(page, request, 'individual-multi-select-touch');
    const [first, second] = plan.individual_positions;
    await openGraphic(page);
    await stemTarget(page, first.id).press('Enter');
    const inspector = page.getByTestId('graphical-object-preview');
    // The inspector does not repeat the selection start; the long-press menu offers it (#2124).
    await expect(inspector.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Mehrere auswählen' })).toHaveCount(0);
    await inspector.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(inspector).toHaveCount(0);

    const bar = page.getByTestId('individual-plant-selection');
    const firstPoint = await point(page, first.id);
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [firstPoint] });
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await menu.getByRole('menuitem', { name: 'Mehrere auswählen' }).tap();
    // One plant of a touch selection shows its details; taps keep adding and removing (#2336).
    await expect(inspector.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(bar).toHaveCount(0);
    const target = await point(page, second.id);
    await page.touchscreen.tap(target.x, target.y);
    await expect(bar.getByRole('status')).toHaveText('2 Pflanzen ausgewählt');
    await expect(inspector).toHaveCount(0);
    // The bar is lower than the details sheet it replaces, so the drawing grows and the plant moves.
    const moved = await point(page, second.id);
    await page.touchscreen.tap(moved.x, moved.y);
    await expect(inspector.getByRole('heading', { level: 2 })).toBeVisible();
    await expect(stemTarget(page, first.id)).toHaveAttribute('aria-pressed', 'true');
    await expect(bar).toHaveCount(0);
    await inspector.getByRole('button', { name: 'Schließen', exact: true }).tap();
    await expect(inspector).toHaveCount(0);
    await expect(stemTarget(page, first.id)).toHaveAttribute('aria-pressed', 'false');
    await expect(bar).toHaveCount(0);
  });
});

test('labels the orchard marker and accessible preview in all seven languages', async ({ page, request }) => {
  await page.setViewportSize({ width: 1024, height: 800 });
  const { orchard } = await fixture(page, request, 'individual-display-locales');
  const [apple] = orchard.individual_positions;
  await openGraphic(page);
  await selectGraphicDisplay(page, 'Kulturen');
  for (const [locale, expected] of Object.entries({
    de: 'Pflanze 1 von 3', en: 'Plant 1 of 3', es: 'Planta 1 de 3', fr: 'Plant 1 sur 3',
    it: 'Pianta 1 di 3', nl: 'Plant 1 van 3', pt: 'Planta 1 de 3',
  })) {
    await apiRequest(page, 'PUT', '/auth/account/language/', { ui_language: locale });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(stemTarget(page, apple.id)).toHaveAccessibleName(new RegExp(expected));
    await stemTarget(page, apple.id).press('Enter');
    await expect(preview(page)).toContainText(expected);
    await page.keyboard.press('Escape');
  }
});

test.describe('on a touch phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 800 } });

  test('refreshes a stale removal and lets touch users retry against the saved plan', async ({ page, request }, info) => {
    const { orchard } = await fixture(page, request, 'individual-removal-stale-touch');
    const [apple] = orchard.individual_positions;
    const detail = `/planting-plans/${orchard.id}/`;
    await openGraphic(page);
    const openRemoval = async () => {
      if (!(await preview(page).isVisible())) {
        const hit = await point(page, apple.id);
        await page.touchscreen.tap(hit.x, hit.y);
      }
      await preview(page).getByRole('button', { name: 'Pflanze entfernen', exact: true }).tap();
      return page.getByRole('dialog', { name: 'Pflanze entfernen', exact: true });
    };
    const endpoint = '**/planting-plans/individual-removal/';
    await page.route(endpoint, async route => {
      await apiRequest(page, 'PATCH', detail, { notes: 'Saved while the removal dialog was open' });
      await route.continue();
    }, { times: 1 });
    const removal = await openRemoval();
    const [stale] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/individual-removal/')),
      removal.getByRole('button', { name: 'Pflanze entfernen', exact: true }).tap(),
    ]);
    expect(stale.status()).toBe(409);
    const alert = page.getByRole('alert').filter({ hasText: 'Das Entfernen wurde nicht gespeichert.' });
    await expect(alert).toBeVisible();
    await expect(alert).not.toContainText('Entwurf');
    expect((await apiRequest<SavedPlantPlan>(page, 'GET', detail)).individual_positions).toEqual(orchard.individual_positions);
    await page.screenshot({ path: info.outputPath('plant-removal-conflict-phone.png'), animations: 'disabled' });
    const [refreshed] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).searchParams.has('individual_location')),
      alert.getByRole('button', { name: 'Aktuelle Daten laden' }).tap(),
    ]);
    expect(refreshed.ok()).toBeTruthy();
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(page, apple.id)] });
    const menuItem = page.getByRole('menuitem', { name: 'Pflanze entfernen', exact: true });
    await expect(menuItem).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await menuItem.tap();
    const retry = page.getByRole('dialog', { name: 'Pflanze entfernen', exact: true });
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/individual-removal/')),
      retry.getByRole('button', { name: 'Pflanze entfernen', exact: true }).tap(),
    ]);
    expect(saved.status()).toBe(200);
    expect((await apiRequest<SavedPlantPlan>(page, 'GET', detail)).individual_positions).toEqual(orchard.individual_positions.slice(1));
  });

  test('opens the orchard preview on tap and the grouped actions on a long press', async ({ page, request }, info) => {
    const { orchard } = await fixture(page, request, 'individual-display-touch');
    await openGraphic(page);
    const [apple] = orchard.individual_positions;
    const tap = await point(page, apple.id);
    await page.touchscreen.tap(tap.x, tap.y);
    await expect(preview(page)).toContainText('Pflanze 1 von 3');
    await expect(preview(page)).toHaveAccessibleName(/Apfel.*Topaz/);
    await expect(preview(page)).toContainText('Keine offenen Aufgaben für diesen Anbauplan.');
    await page.screenshot({ path: info.outputPath('individual-orchard-preview-phone.png') });
    await preview(page).getByRole('button', { name: 'Schließen', exact: true }).tap();
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await point(page, apple.id)] });
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: 'Einzelpflanzen bearbeiten', exact: true })).toBeVisible();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(menu.getByRole('menuitem', { name: 'Anbauplan-Details' })).toBeVisible();
    await expect(preview(page)).toHaveCount(0);
  });
});
