import { openPlanningDestination } from './planning-navigation';
import type Konva from 'konva';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import {
  activateCanvasTool, apiRequest, graphicSelectionKeys, individualPlantsPanel, loginWithDeterministicProject,
  openAddIndividualPlants, placementTool, toggleGraphicEdit,
} from './utils';

// The direct Single, Row and Area tools of the Graphic planting editor (#2117).
test.use({ serviceWorkers: 'block' });

type ScreenRect = { x: number; y: number; width: number; height: number };

async function screenRect(page: Page, testId: string): Promise<ScreenRect> {
  await expect.poll(() => page.evaluate(id => Boolean((window as unknown as { Konva?: { stages: Konva.Stage[] } }).Konva?.stages
    .find(item => item.container()?.isConnected)?.findOne((node: Konva.Node) => node.getAttr('data-testid') === id)), testId))
    .toBe(true);
  return page.evaluate(id => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container()?.isConnected)!;
    const rect = stage.findOne((item: Konva.Node) => item.getAttr('data-testid') === id)!.getClientRect({ skipStroke: true });
    const box = stage.container().getBoundingClientRect();
    return { x: box.x + rect.x, y: box.y + rect.y, width: rect.width, height: rect.height };
  }, testId);
}

const at = (rect: ScreenRect, x: number, y: number) => ({ x: rect.x + rect.width * x, y: rect.y + rect.height * y });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

async function setUp(page: Page, request: APIRequestContext, scenario: string) {
  await page.clock.setFixedTime(new Date(2026, 4, 15, 12));
  await loginWithDeterministicProject(page, request, scenario, { loginAsAdmin: true });
  const { results: [location] } = await apiRequest<{ results: { id: number }[] }>(page, 'GET', '/locations/');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { width_m: 24, length_m: 30 });
  const meadow = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Obstwiese', width_m: 12, length_m: 10,
  });
  const garden = await apiRequest<{ id: number }>(page, 'POST', '/fields/', {
    location: location.id, name: 'Gemüsegarten', width_m: 6, length_m: 8,
  });
  const bed = await apiRequest<{ id: number }>(page, 'POST', '/beds/', {
    field: garden.id, name: 'Salatbeet', width_m: 1.2, length_m: 6,
  });
  const season = await apiRequest<{ id: number }>(page, 'POST', '/seasons/', {
    start_date: '2026-01-01', end_date: '2026-12-31',
  });
  const lettuce = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Kopfsalat', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 50, row_spacing_cm: 50,
  });
  const currant = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Johannisbeere', life_cycle: 'perennial', standing_time_years: 12, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 150, row_spacing_cm: 200, estimated_canopy_diameter_m: 1.2,
  });
  await page.goto('/app/fields-beds');
  await openPlanningDestination(page, 'graphic-planning');
  await expect(page.locator(`[data-graphical-object-target="field:${meadow.id}"]`)).toBeAttached();
  return { location, meadow, garden, bed, season, lettuce, currant };
}

const plansOf = async (page: Page, crop: number) => (await apiRequest<{ results: PlantingPlan[] }>(
  page, 'GET', '/planting-plans/?page_size=200')).results.filter(plan => plan.crop === crop);
const plantCount = (page: Page) => individualPlantsPanel(page).getByText(/^\d+ Einzelpflanzen?$/);

const camera = (page: Page) => page.evaluate(() => {
  const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container()?.isConnected)!;
  return { scale: stage.scaleX(), x: stage.x(), y: stage.y() };
});

/** Wait for the camera and canvas to settle before using the target's screen coordinates. */
async function settledTarget(page: Page, testId: string) {
  let previous = '';
  let result: { rect: ScreenRect; canvas: ScreenRect } | null = null;
  await expect.poll(async () => {
    const rect = await screenRect(page, testId);
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    const settled = JSON.stringify([rect, canvas]) === previous;
    previous = JSON.stringify([rect, canvas]);
    result = { rect, canvas };
    return settled && rect.x >= canvas.x - 1 && rect.y >= canvas.y - 1
      && rect.x + rect.width <= canvas.x + canvas.width + 1 && rect.y + rect.height <= canvas.y + canvas.height + 1;
  }).toBe(true);
  return result!;
}

async function fittedTarget(page: Page, testId: string) {
  const result = await settledTarget(page, testId);
  // The sheet lies below the canvas, so all of the canvas stays visible (#2145).
  const sheet = (await individualPlantsPanel(page).boundingBox())!;
  expect(result.canvas.y + result.canvas.height).toBeLessThanOrEqual(sheet.y + 1);
  return result;
}

async function scaleBarMeters(page: Page) {
  const text = await page.getByTestId('graphical-scale-indicator').innerText();
  const [, value, unit] = /([\d,]+)\s*(cm|m)/.exec(text)!;
  return Number(value.replace(',', '.')) / (unit === 'cm' ? 100 : 1);
}

const layoutToolbar = (page: Page) => page.getByTestId('graphical-crop-layout');
/** The inspector editing a selected saved layout (#2349). */
const layoutInspector = (page: Page) => page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');

async function saveNewLayout(page: Page) {
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/planting-plans/'
    && response.request().method() === 'POST');
  await layoutToolbar(page).getByRole('button', { name: 'Speichern', exact: true }).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  return await response.json() as PlantingPlan;
}

test('snaps an apple draft to orchard edges on move and resize and releases with Shift', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow } = await setUp(page, request, 'planting-tools-snap-orchard');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { snap_to_path_spacing: true });
  const apple = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Apfelbaum Raster', life_cycle: 'perennial', standing_time_years: 12, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 200, row_spacing_cm: 200, estimated_canopy_diameter_m: 1,
  });
  await page.reload();
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Apfelbaum Raster');
  await placementTool(individualPlantsPanel(page), 'Bereich').click();
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  await drag(page, at(parcel, 0.25, 0.25), at(parcel, 0.65, 0.65));
  const draft = () => screenRect(page, 'crop-layout-drag-proxy');
  const original = await draft();
  const from = at(original, 0.5, 0.5);
  const natural = { x: parcel.x + original.width / 2 + 5, y: parcel.y + original.height / 2 + 5 };
  const guides = () => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
    .find(stage => stage.container().isConnected)!.find(node => node.getAttr('data-testid') === 'planting-layout-snap-guide').length);
  const offsets = async () => {
    const rect = await draft();
    return [Math.round(rect.x - parcel.x), Math.round(rect.y - parcel.y)];
  };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(natural.x, natural.y, { steps: 8 });
  await expect.poll(offsets).toEqual([0, 0]);
  await expect.poll(guides).toBe(2);
  await page.keyboard.down('Shift');
  await expect.poll(guides).toBe(0);
  await expect.poll(offsets).toEqual([5, 5]);
  await page.keyboard.up('Shift');
  await expect.poll(offsets).toEqual([0, 0]);
  await page.mouse.up();
  await expect.poll(guides).toBe(0);
  await expect.poll(offsets).toEqual([0, 0]);

  const before = await draft();
  await drag(page, at(before, 1, 1), { x: parcel.x + parcel.width - 5, y: before.y + before.height });
  const rightOffset = async () => {
    const rect = await draft();
    return Math.round(parcel.x + parcel.width - rect.x - rect.width);
  };
  await expect.poll(rightOffset).toBe(0);
  expect((await draft()).height).toBeCloseTo(before.height, 0);
  await expect.poll(guides).toBe(0);
  const saved = await saveNewLayout(page);
  expect(Number(saved.layout!.x_m)).toBe(0);
  expect(Number(saved.layout!.y_m)).toBe(0);
  expect(saved).toMatchObject({ parcel: meadow.id, individual_positions: [], layout: { kind: 'rows' } });
  await page.reload();
  await expect.poll(async () => (await plansOf(page, apple.id))[0].layout).toEqual(saved.layout);
  await screenRect(page, `crop-layout-region-${saved.id}`);
});

test('moves a planting draft freely when the existing snapping preference is off', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, lettuce } = await setUp(page, request, 'planting-tools-snap-off');
  await apiRequest(page, 'PATCH', `/locations/${location.id}/`, { snap_to_path_spacing: false });
  await page.reload();
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Bereich').click();
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  await drag(page, at(parcel, 0.25, 0.25), at(parcel, 0.65, 0.65));
  const draft = () => screenRect(page, 'crop-layout-drag-proxy');
  const before = await draft();
  await drag(page, at(before, 0.5, 0.5), {
    x: parcel.x + before.width / 2 + 5, y: parcel.y + before.height / 2 + 5,
  });
  const moved = await draft();
  expect(Math.round(moved.x - parcel.x)).toBe(5);
  expect(Math.round(moved.y - parcel.y)).toBe(5);
  await layoutToolbar(page).getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(layoutToolbar(page)).toHaveCount(0);
  expect(await plansOf(page, lettuce.id)).toEqual([]);
});

test('keeps pattern actions visible and edits the whole rectangle with numeric fields', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 660 });
  const { meadow, currant } = await setUp(page, request, 'planting-tools-property-sidebar');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Johannisbeere');
  await placementTool(individualPlantsPanel(page), 'Bereich').click();
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  await drag(page, at(parcel, 0.26, 0.26), at(parcel, 0.67, 0.67));
  const editor = layoutToolbar(page);
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  const cancel = editor.getByRole('button', { name: 'Abbrechen', exact: true });
  const x = editor.getByRole('textbox', { name: 'X (m)', exact: true });
  await expect(editor.getByTestId('planting-target')).toHaveText('Ziel: Obstwiese');
  await expect(editor.getByRole('button', { name: /^Pflanzen \(/ })).toHaveCount(0);
  const before = await screenRect(page, 'crop-layout-drag-proxy');
  await x.fill('2,');
  await expect(save).toBeDisabled();
  const still = await screenRect(page, 'crop-layout-drag-proxy');
  expect(still).toEqual(before);
  await x.fill('2');
  await expect.poll(async () => await screenRect(page, 'crop-layout-drag-proxy')).not.toEqual(before);
  await editor.getByRole('button', { name: 'Weitere Optionen' }).click();
  const content = editor.getByTestId('graphic-planting-properties');
  await expect.poll(() => content.evaluate(node => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0);
  const header = (await save.boundingBox())!;
  await content.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect.poll(() => content.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  expect((await save.boundingBox())?.y).toBeCloseTo(header.y, 0);
  await expect(save).toBeInViewport();
  await expect(cancel).toBeInViewport();
  await page.screenshot({ path: info.outputPath('desktop-pattern-properties.png'), animations: 'disabled' });
  expect(await plansOf(page, currant.id)).toEqual([]);
  const saved = await saveNewLayout(page);
  expect(Number(saved.layout!.x_m)).toBe(2);
  expect(saved).toMatchObject({ parcel: meadow.id, layout: { kind: 'rows' }, individual_positions: [] });
});

test('changes apple spacing independently of diameter and retains a capped layout after resizing', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'planting-tools-apple-spacing');
  const cropInput = {
    name: 'Apfelbaum Test', life_cycle: 'perennial', standing_time_years: 12, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 400, row_spacing_cm: 400, estimated_canopy_diameter_m: 4,
  };
  const apple = await apiRequest<{ id: number }>(page, 'POST', '/crops/', cropInput);
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, cropInput.name);
  const panel = individualPlantsPanel(page);
  await expect(panel.getByText('Empfohlener Pflanzabstand: 4 m')).toBeVisible();
  const canopy = panel.getByRole('textbox', { name: 'Pflanzendurchmesser (m)' });
  await canopy.fill('1');
  await canopy.blur();
  await panel.getByRole('button', { name: 'Ganze Fläche füllen' }).click();

  const editor = layoutToolbar(page);
  const preview = editor.getByTestId('crop-layout-rows');
  await expect(preview).toContainText('6 Pflanzen');
  await editor.getByRole('button', { name: 'Weitere Optionen' }).click();
  const spacing = editor.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  const margin = editor.getByRole('textbox', { name: 'Seitlicher Rand (m)' });
  const cap = editor.getByRole('textbox', { name: 'Höchstzahl neuer Pflanzen' });
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  await expect(spacing).toHaveValue('4,00');
  await expect(margin).toHaveValue('2');
  await spacing.fill('0');
  await spacing.blur();
  await expect(save).toBeDisabled();
  await spacing.fill('2');
  await spacing.blur();
  await expect(preview).toContainText('30 Pflanzen');
  await expect(margin).toHaveValue('1');
  await margin.fill('0');
  await margin.blur();
  await editor.getByRole('button', { name: 'Abstände auf Empfehlung zurücksetzen' }).click();
  await expect(spacing).toHaveValue('4,00');
  await expect(margin).toHaveValue('0');
  await editor.getByRole('button', { name: 'Automatische Ränder verwenden' }).click();
  await expect(margin).toHaveValue('2');
  await spacing.fill('2');
  await spacing.blur();
  await cap.fill('13');
  await cap.blur();
  await expect(preview).toContainText('13 Pflanzen');
  await expect(editor.getByText('Platz für 30 Pflanzen · Höchstzahl 13')).toBeVisible();

  const saved = await saveNewLayout(page);
  expect(saved).toMatchObject({ parcel: meadow.id, plants_count: 13, planned_row_metres: 26,
    layout: { plant_limit: 13 }, individual_positions: [] });
  expect(Number(saved.layout!.plant_diameter_m)).toBe(1);
  expect(Number(saved.in_row_spacing_m)).toBe(2);
  expect(Number(saved.row_spacing_m)).toBe(2);
  const crop = await apiRequest<typeof cropInput>(page, 'GET', `/crops/${apple.id}/`);
  expect([Number(crop.distance_within_row_cm), Number(crop.row_spacing_cm), Number(crop.estimated_canopy_diameter_m)])
    .toEqual([400, 400, 4]);

  await page.reload();
  // Click only once the restored camera has settled, so the click lands on the layout.
  const region = at((await settledTarget(page, `crop-layout-region-${saved.id}`)).rect, 0.5, 0.5);
  await page.mouse.click(region.x, region.y);
  await screenRect(page, `graphical-layout-selection-${saved.id}`);
  const direct = layoutInspector(page);
  await direct.getByRole('button', { name: 'Weitere Optionen' }).click();
  await expect(direct.getByRole('textbox', { name: 'Pflanzabstand (m)' })).toHaveValue('2,00');
  await expect(direct.getByRole('textbox', { name: 'Höchstzahl neuer Pflanzen' })).toHaveValue('13');
  const length = direct.getByRole('textbox', { name: 'Länge (m)' });
  await length.fill('8');
  await length.press('Enter');
  await expect.poll(async () => Number((await plansOf(page, apple.id))[0].layout!.length_m)).toBe(8);
  const plans = await plansOf(page, apple.id);
  expect(plans).toHaveLength(1);
  expect(plans[0]).toMatchObject({ plants_count: 13, planned_row_metres: 26,
    layout: { plant_limit: 13 }, individual_positions: [] });
});

test('explains why a narrow planting pattern does not fit and respects zero margins and a cap', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'planting-tools-clearance-diagnostic');
  const apple = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Apfel mit großem Durchmesser', life_cycle: 'perennial', standing_time_years: 15, cultivation_types: ['pre_cultivation'],
    distance_within_row_cm: 400, row_spacing_cm: 600, estimated_canopy_diameter_m: 10,
  });
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Apfel mit großem Durchmesser');
  await individualPlantsPanel(page).getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  const editor = layoutToolbar(page);
  const status = editor.getByTestId('graphic-planting-status');
  const notice = editor.getByTestId('planting-spacing-notice');
  const save = editor.getByRole('button', { name: 'Speichern', exact: true });
  const preview = editor.getByTestId('crop-layout-rows');
  await expect(preview).toContainText('1 Pflanze');
  await expect(notice).toHaveCount(0);
  const width = editor.getByRole('textbox', { name: 'Breite (m)', exact: true });
  await width.fill('5');
  await width.blur();
  await expect(status).toContainText('Die Breite beträgt 5 m. Die Ränder benötigen zusammen 10 m.');
  await expect(preview).toHaveCount(0);
  await expect(save).toBeDisabled();
  await editor.getByRole('button', { name: 'Weitere Optionen' }).click();
  const side = editor.getByRole('textbox', { name: 'Seitlicher Rand (m)', exact: true });
  const end = editor.getByRole('textbox', { name: 'Rand an den Kopfenden (m)', exact: true });
  await expect(side).toHaveValue('5');
  await expect(end).toHaveValue('5');
  await side.fill('0');
  await side.blur();
  await end.fill('0');
  await end.blur();
  await expect(preview).toContainText('3 Pflanzen');
  await expect(notice).toContainText('Pflanzen überlappen sich.');
  await expect(notice).not.toContainText('enger als empfohlen');
  await expect(save).toBeEnabled();
  await notice.getByRole('button', { name: 'Abstandsdetails' }).click();
  await expect(notice.getByRole('definition')).toHaveText(['4 m', '4 m', '10 m']);
  const limit = editor.getByRole('textbox', { name: 'Höchstzahl neuer Pflanzen', exact: true });
  await limit.fill('1');
  await limit.blur();
  await expect(notice).toHaveCount(0);
  await expect(editor.getByText('Platz für 3 Pflanzen · Höchstzahl 1')).toBeVisible();
  const saved = await saveNewLayout(page);
  expect(saved).toMatchObject({ crop: apple.id, plants_count: 1, individual_positions: [], layout: { kind: 'rows' } });
  expect(Number(saved.layout!.margin_width_m)).toBe(0);
  expect(Number(saved.layout!.margin_length_m)).toBe(0);
});

test('switches crops without retaining overrides and previews explicit spacing without a recommendation', async ({
  page, request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, currant } = await setUp(page, request, 'planting-tools-custom-spacing');
  const cropInput = { name: 'Birnbaum Test', life_cycle: 'perennial', standing_time_years: 12,
    cultivation_types: ['pre_cultivation'] };
  const pear = await apiRequest<{ id: number }>(page, 'POST', '/crops/', cropInput);
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Johannisbeere');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Bereich').click();
  const spacing = panel.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  const rows = panel.getByRole('textbox', { name: 'Reihenabstand (m)' });
  await expect(spacing).toHaveValue('1,50');
  await spacing.fill('1');
  await expect(rows).toHaveValue('2,00');
  await panel.getByRole('combobox', { name: 'Kultur' }).click();
  await page.getByRole('option', { name: cropInput.name, exact: true }).click();
  await expect(spacing).toHaveValue('');
  await expect(rows).toHaveValue('');
  await expect(rows).toHaveAttribute('aria-invalid', 'true');
  await spacing.fill('2');
  await expect(rows).toHaveValue('');
  await rows.fill('2');
  await panel.getByRole('button', { name: 'Ganze Fläche füllen' }).click();
  await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('30 Pflanzen');
  await layoutToolbar(page).getByRole('button', { name: 'Abbrechen', exact: true }).click();
  await expect(layoutToolbar(page)).toHaveCount(0);
  expect(await plansOf(page, currant.id)).toEqual([]);
  expect(await plansOf(page, pear.id)).toEqual([]);
});

test('retains a drawn row for a custom crop with only within-row spacing', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'custom-single-row-spacing');
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Zeilenkultur', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['pre_cultivation'],
  });
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Zeilenkultur');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Reihe').click();
  const spacing = panel.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  const between = panel.getByRole('textbox', { name: 'Reihenabstand (m)' });
  const label = () => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
    .find(stage => stage.container().isConnected)?.findOne<Konva.Text>(node => node.getAttr('data-testid') === 'planting-tool-label')?.text() ?? '');
  const drawToEndpoint = async () => {
    const { rect } = await settledTarget(page, `field-rect-${meadow.id}`);
    const first = at(rect, 0.2, 0.25), last = at(rect, 0.656, 0.30);
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    await page.mouse.move(last.x, last.y, { steps: 6 });
  };
  await drawToEndpoint();
  const missingPreview = await label();
  await page.mouse.up();
  await expect(layoutToolbar(page)).toHaveCount(0);
  expect(missingPreview).toBe('');
  await expect(spacing).toBeVisible();
  await expect(spacing).toHaveAttribute('aria-invalid', 'true');
  await expect(between).toHaveCount(0);
  await spacing.scrollIntoViewIfNeeded();
  await panel.screenshot({ path: info.outputPath('custom-row-spacing.png'), animations: 'disabled' });
  await spacing.fill('0');
  await expect(spacing).toHaveAttribute('aria-invalid', 'true');
  await spacing.fill('0,30');
  await panel.getByRole('button', { name: 'Weitere Optionen' }).click();
  const ends = panel.getByRole('textbox', { name: 'Rand an den Kopfenden (m)' });
  await ends.fill('3');
  await ends.blur();
  await drawToEndpoint();
  await page.mouse.up();
  await expect(panel.getByTestId('graphic-planting-status')).toContainText('Die Ränder benötigen zusammen 6 m.');
  await expect(layoutToolbar(page)).toHaveCount(0);
  await expect(spacing).toHaveValue('0,30');
  await ends.fill('0,15');
  await ends.blur();
  await drawToEndpoint();
  const preview = await label();
  expect(preview).toMatch(/[1-9]\d* Pflanzen/);
  const count = Number(preview.match(/(\d+) Pflanzen/)![1]);
  await page.mouse.up();
  const toolbar = layoutToolbar(page);
  const summary = toolbar.getByTestId('crop-layout-rows');
  await expect(summary).toContainText(`${count} Pflanzen`);
  const editSpacing = toolbar.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  await expect(toolbar.getByRole('textbox', { name: 'Reihenabstand (m)' })).toHaveCount(0);
  await editSpacing.fill('0,6');
  await editSpacing.blur();
  await expect(summary).not.toContainText(`${count} Pflanzen`);
  await toolbar.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(summary).toContainText(`${count} Pflanzen`);
  await toolbar.getByRole('button', { name: 'Wiederholen', exact: true }).click();
  await expect(editSpacing).toHaveValue('0,60');
  await toolbar.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  const saved = await saveNewLayout(page);
  expect(saved).toMatchObject({ crop: crop.id, parcel: meadow.id, row_count: 1, plants_count: count, individual_positions: [] });
  await page.reload();
  await expect.poll(async () => (await plansOf(page, crop.id))[0]?.plants_count).toBe(count);
});

for (const target of ['location', 'bed'] as const) {
  test(`draws a reversed custom row directly on a ${target}`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { location, meadow, garden, bed } = await setUp(page, request, `custom-row-${target}`);
    const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
      name: 'Zeilenkultur', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['pre_cultivation'],
    });
    if (target === 'location') {
      await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
        location_boundary: { x: 0, y: 0 },
        field_layouts: [{ field: meadow.id, x: 0, y: 0 }, { field: garden.id, x: 252, y: 0 }], bed_layouts: [],
      });
      await page.reload();
    } else await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Zeilenkultur');
    const panel = individualPlantsPanel(page);
    await placementTool(panel, 'Reihe').click();
    await panel.getByRole('textbox', { name: 'Pflanzabstand (m)' }).fill('0,30');
    const rect = await screenRect(page, target === 'location' ? `location-boundary-${location.id}` : `bed-rect-${bed.id}`);
    const alongX = target === 'location' || rect.width > rect.height;
    const start = target === 'location' ? at(rect, 0.30, 0.30) : at(rect, alongX ? 0.85 : 0.5, alongX ? 0.5 : 0.85);
    const end = target === 'location' ? at(rect, 0.13, 0.30) : at(rect, alongX ? 0.15 : 0.5, alongX ? 0.5 : 0.15);
    await page.mouse.click(start.x, start.y);
    await page.mouse.click(end.x, end.y);
    const saved = await saveNewLayout(page);
    expect(saved).toMatchObject({ crop: crop.id, [target === 'location' ? 'site' : 'bed']: target === 'location' ? location.id : bed.id,
      row_count: 1, individual_positions: [] });
    expect(saved.plants_count).toBeGreaterThan(1);
    expect(await apiRequest(page, 'GET', `/crops/${crop.id}/`)).toMatchObject({ distance_within_row_cm: null, row_spacing_cm: null });
    await page.reload();
    await screenRect(page, `crop-layout-region-${saved.id}`);
  });
}

test('resumes outstanding plants in another bed from Single and hides them while drawing rows', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, bed, season, lettuce } = await setUp(page, request, 'resume-pending-from-parcel');
  await apiRequest(page, 'POST', '/planting-plans/', {
    season: season.id, crop: lettuce.id, bed: bed.id, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation',
    placement_mode: 'individual_bed', individual_count: 2, individual_positions: [],
  });
  await page.reload();
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  const pending = panel.getByRole('button', { name: 'Noch nicht positionierte Pflanzen (1)' });
  await expect(pending).toBeVisible();
  await placementTool(panel, 'Reihe').click();
  await expect(pending).toHaveCount(0);
  await placementTool(panel, 'Einzeln').click();
  await pending.click();
  await panel.getByRole('button', { name: 'Pflanzen positionieren' }).click();
  await expect(panel.getByTestId('planting-target')).toHaveText('Ziel: Salatbeet');
  await expect(panel.getByText('2 noch nicht positioniert', { exact: true })).toBeVisible();
});

test('snaps a diagonal gesture on a parcel and lets the row turn and extend after reloading', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'planting-tools-parcel');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(panel.getByTestId('planting-target')).toHaveText('Ziel: Obstwiese');
  await placementTool(panel, 'Reihe').click();
  await expect(panel.getByRole('textbox', { name: 'Pflanzabstand (m)' })).toHaveValue('0,50');
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  const first = at(parcel, 0.2, 0.25);
  const last = at(parcel, 0.55, 0.5);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  await page.mouse.move(last.x, last.y, { steps: 6 });
  const preview = await screenRect(page, 'planting-tool-row');
  expect(Math.min(preview.width, preview.height)).toBeLessThan(0.5);
  expect(Math.max(preview.width, preview.height)).toBeGreaterThan(30);
  await page.mouse.up();
  await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('Pflanzen');
  const row = await saveNewLayout(page);
  expect(row).toMatchObject({ parcel: meadow.id, bed: null, placement_mode: 'area', row_count: 1, individual_positions: [] });
  expect([0, 90]).toContain(Number(row.layout!.angle_deg));
  expect(Number(row.layout!.length_m)).toBeGreaterThan(3);
  expect(await plansOf(page, lettuce.id)).toHaveLength(1);

  await page.reload();
  await expect(page).toHaveURL(/\/app\/graphic-planning/);
  const region = at((await settledTarget(page, `crop-layout-region-${row.id}`)).rect, 0.5, 0.5);
  await page.mouse.click(region.x, region.y);
  await screenRect(page, `graphical-layout-selection-${row.id}`);
  // The direction saves at once; a length typed meanwhile is saved after it (#2349).
  const alternateAngle = Number(row.layout!.angle_deg) === 0 ? 90 : 0;
  await layoutInspector(page).getByLabel('Reihenrichtung').selectOption(alternateAngle === 0 ? 'along_length' : 'across_width');
  const length = layoutInspector(page).getByRole('textbox', { name: 'Länge (m)' });
  await length.fill('6');
  await length.press('Enter');
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].plants_count).toBe(12);
  const [extended] = await plansOf(page, lettuce.id);
  expect(Number(extended.layout!.angle_deg)).toBe(alternateAngle);
  expect(extended.layout!.width_m).toBe(row.layout!.width_m);
  expect(extended.individual_positions).toEqual([]);
  await page.reload();
  const reloaded = at((await settledTarget(page, `crop-layout-region-${row.id}`)).rect, 0.5, 0.5);
  await page.mouse.click(reloaded.x, reloaded.y);
  await screenRect(page, `graphical-layout-selection-${row.id}`);
  // Dragging a selected row's end lengthens it and saves on release.
  const start = at(await screenRect(page, 'crop-layout-row-handle-0'), 0.5, 0.5);
  const end = at(await screenRect(page, 'crop-layout-row-handle-1'), 0.5, 0.5);
  await drag(page, end, { x: end.x + (end.x - start.x) * 0.18, y: end.y + (end.y - start.y) * 0.18 });
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].plants_count).toBeGreaterThan(12);
  await expect.poll(async () => Number((await length.inputValue()).replace(',', '.'))).toBeGreaterThan(6);
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].plants_count).toBe(12);
  await page.getByRole('button', { name: 'Wiederholen', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].plants_count).toBeGreaterThan(12);
});

test('keeps an existing diagonal row until a direction is explicitly chosen', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, garden, bed, season, lettuce } = await setUp(page, request, 'planting-tools-legacy-angle');
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [{ field: meadow.id, x: 0, y: 0 }, { field: garden.id, x: 252, y: 0 }],
    bed_layouts: [{ bed: bed.id, x: 0, y: 0 }],
  });
  const row = await apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    parcel: meadow.id, crop: lettuce.id, planting_date: '2026-05-15', cultivation_type: 'pre_cultivation',
    placement_mode: 'area', layout: { kind: 'rows', procedural: true, x_m: 3, y_m: 2,
      width_m: 1, length_m: 4, angle_deg: 30, direction: 'along_length' },
    graphic_scene: {
      location: location.id, origin_x: 0, origin_y: 0, footprints: [
        { kind: 'field', id: meadow.id, x: 0, y: 0, width: 12, height: 10 },
        { kind: 'field', id: garden.id, x: 14, y: 0, width: 6, height: 8 },
        { kind: 'bed', id: bed.id, x: 14, y: 0, width: 1.2, height: 6 },
      ],
    },
  }, season.id);
  await apiRequest(page, 'PATCH', `/crops/${lettuce.id}/`, { row_spacing_cm: null });
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].layout_spacing).toBeNull();
  await page.reload();
  await screenRect(page, `crop-layout-region-${row.id}`);
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  const point = at((await settledTarget(page, `crop-layout-region-${row.id}`)).rect, 0.5, 0.5);
  await page.mouse.click(point.x, point.y);
  await screenRect(page, `graphical-layout-selection-${row.id}`);
  const toolbar = layoutInspector(page);
  await expect(toolbar.getByRole('textbox', { name: 'Pflanzabstand (m)' })).toHaveValue('0,50');
  await expect(toolbar.getByRole('textbox', { name: 'Reihenabstand (m)' })).toHaveCount(0);
  const direction = toolbar.getByLabel('Reihenrichtung');
  await expect(direction).toHaveValue('existing');
  const readLayout = async () => (await plansOf(page, lettuce.id))[0].layout;
  expect(await readLayout()).toEqual(row.layout);
  // Choosing a direction is the explicit choice that replaces the angle; it saves at once (#2349).
  await direction.selectOption('along_length');
  await expect.poll(async () => Number((await readLayout())!.angle_deg)).toBe(0);
  await expect.poll(async () => Number((await plansOf(page, lettuce.id))[0].row_spacing_m)).toBe(0.5);
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect.poll(readLayout).toEqual(row.layout);
});

test('draws on a rotated canvas exactly where the area preview shows it', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'planting-tools-rotated');
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Johannisbeere');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Bereich').click();
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  const from = at(parcel, 0.1, 0.1);
  const to = at(parcel, 0.6, 0.5);
  await drag(page, from, to);
  const area = await screenRect(page, 'crop-layout-region--1');
  // Centimetre snapping moves the corners by less than a few pixels.
  expect(Math.abs(area.x - from.x)).toBeLessThan(4);
  expect(Math.abs(area.y - from.y)).toBeLessThan(4);
  expect(Math.abs(area.x + area.width - to.x)).toBeLessThan(4);
  expect(Math.abs(area.y + area.height - to.y)).toBeLessThan(4);
  await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('Pflanzen');
});

test('draws one editable layout directly on a location and explicitly converts it', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, garden, lettuce } = await setUp(page, request, 'planting-tools-location');
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [{ field: meadow.id, x: 0, y: 0 }, { field: garden.id, x: 252, y: 0 }],
    bed_layouts: [],
  });
  await page.reload();
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Bereich').click();
  const boundary = await screenRect(page, `location-boundary-${location.id}`);
  await drag(page, at(boundary, 0.13, 0.2), at(boundary, 0.27, 0.43));
  const saved = await saveNewLayout(page);
  expect(saved).toMatchObject({ site: location.id, placement_mode: 'area', bed: null, individual_positions: [] });
  expect(saved.plants_count).toBeGreaterThan(10);
  await page.reload();
  const region = await screenRect(page, `crop-layout-region-${saved.id}`);
  await screenRect(page, `crop-layout-label-${saved.id}`);
  const centre = at(region, 0.5, 0.5);
  await page.mouse.click(centre.x, centre.y);
  await screenRect(page, `graphical-layout-selection-${saved.id}`);
  const inspector = page.getByTestId('graphical-object-preview');
  await expect(inspector.getByRole('button', { name: 'In Einzelpflanzen umwandeln' })).toHaveCount(0);
  await inspector.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
  await page.getByRole('menuitem', { name: 'In Einzelpflanzen umwandeln', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'In Einzelpflanzen umwandeln' });
  await expect(dialog.getByText(/Pflanzen erhalten einzeln bearbeitbare Positionen/)).toBeVisible();
  await dialog.getByRole('button', { name: 'In Einzelpflanzen umwandeln', exact: true }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].individual_positions?.length).toBe(saved.plants_count);
  const [converted] = await plansOf(page, lettuce.id);
  expect(converted).toMatchObject({ id: saved.id, layout: null, placement_mode: 'individual_site' });
  const stemIds = (converted.individual_positions ?? []).map(stem => stem.id);
  const undoButton = page.getByRole('button', { name: 'Rückgängig', exact: true });
  const redoButton = page.getByRole('button', { name: 'Wiederholen', exact: true });
  await undoButton.click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].individual_positions?.length).toBe(0);
  await screenRect(page, `crop-layout-region-${saved.id}`);
  // Redo converts the same plan again with the same stem IDs (#2303).
  await redoButton.click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].individual_positions?.map(stem => stem.id))
    .toEqual(stemIds);
  await expect(undoButton).toBeEnabled();
  await undoButton.click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0].individual_positions?.length).toBe(0);
  expect((await plansOf(page, lettuce.id))[0]).toMatchObject({ id: saved.id, layout: saved.layout });
  await screenRect(page, `crop-layout-region-${saved.id}`);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/app/planting-plans?planId=${saved.id}`);
  const card = page.locator(`[data-mobile-card-id="${saved.id}"]`);
  await card.getByRole('button', { name: /Aktionen für Anbauplan/ }).click();
  await page.getByRole('menuitem', { name: 'Bearbeiten', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Anbauplan bearbeiten' });
  await editor.getByRole('textbox', { name: 'Notizen' }).fill('Pflanzmuster auf dem Standort');
  await editor.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(editor).toBeHidden();
  const [updated] = await plansOf(page, lettuce.id);
  expect(updated).toMatchObject({
    site: location.id, placement_mode: 'area', notes: 'Pflanzmuster auf dem Standort',
    layout: saved.layout, individual_positions: [],
  });
});

test('stores one vegetable layout in a bed and keeps an explicitly placed shrub individual', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, meadow, lettuce, currant } = await setUp(page, request, 'planting-tools-bed');
  const target = page.locator(`[data-graphical-object-target="bed:${bed.id}"]`);
  await target.press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await expect(panel.getByTestId('planting-target')).toHaveText('Ziel: Salatbeet');
  await placementTool(panel, 'Bereich').click();
  const rect = await screenRect(page, `bed-rect-${bed.id}`);
  await drag(page, at(rect, 0.02, 0.1), at(rect, 0.98, 0.9));
  // One editable group: the bed-bound crop layout editor takes over, nothing is saved yet.
  const toolbar = page.getByTestId('graphical-crop-layout');
  await expect(toolbar).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect(await plansOf(page, lettuce.id)).toEqual([]);
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/planting-plans/'
    && response.request().method() === 'POST');
  await toolbar.getByRole('button', { name: 'Speichern' }).click();
  const response = await created;
  expect(response.status(), await response.text()).toBe(201);
  const [layoutPlan] = await plansOf(page, lettuce.id);
  expect(layoutPlan).toMatchObject({ bed: bed.id, layout: expect.objectContaining({ kind: 'rows' }) });
  expect(layoutPlan.individual_positions ?? []).toEqual([]);

  // Single remains available for a shrub and writes an independent plant position.
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Johannisbeere');
  const single = placementTool(panel, 'Einzeln');
  await expect(single).toHaveAttribute('aria-pressed', 'true');
  await single.click();
  await expect(single).toHaveAttribute('aria-pressed', 'false');
  await single.click();
  await screenRect(page, 'individual-free-placement-surface');
  const shrub = at((await settledTarget(page, `field-rect-${meadow.id}`)).rect, 0.5, 0.5);
  await page.mouse.move(shrub.x, shrub.y);
  await expect(panel.getByText('Anbaufläche · Obstwiese')).toBeVisible();
  await page.mouse.click(shrub.x, shrub.y);
  await expect(plantCount(page)).toHaveText('1 Einzelpflanze');
  const save = page.waitForResponse(response => response.url().endsWith('/graphic-placement/') && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Speichern', exact: true }).click();
  expect((await save).ok()).toBe(true);
  const [shrubs] = await plansOf(page, currant.id);
  expect(shrubs).toMatchObject({ parcel: meadow.id, layout: null });
  expect(shrubs.individual_positions).toHaveLength(1);
});

test('draws several rows into one plan, edits them separately and saves them together (#2299)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, lettuce } = await setUp(page, request, 'planting-tools-multiple-rows');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const { rect: parcel } = await settledTarget(page, `field-rect-${meadow.id}`);
  const drawRow = (x: number, length: number) => drag(page, at(parcel, x, 0.1), at(parcel, x, 0.1 + length));
  await drawRow(0.2, 0.6);
  const toolbar = layoutToolbar(page);
  const drawing = toolbar.getByRole('button', { name: 'Weitere Reihe zeichnen', exact: true });
  await expect(drawing).toHaveAttribute('aria-pressed', 'true');
  await expect(individualPlantsPanel(page)).toHaveCount(0);
  // The tool stays on: further rows join the same draft without saving in between.
  await drawRow(0.35, 0.4);
  await drawRow(0.5, 0.8);
  const summary = toolbar.getByTestId('crop-layout-rows');
  await expect(summary).toContainText('3 Reihen');
  await toolbar.getByRole('button', { name: 'Pflanzmuster (3)', exact: true }).click();
  const item = (name: RegExp) => toolbar.getByRole('button', { name });
  await expect(item(/^Reihe 3 · /)).toHaveAttribute('aria-current', 'true');

  // A press on another layout selects it, even while the tool is on.
  const second = await screenRect(page, `crop-layout-region-${-1}-part-1`);
  await page.mouse.click(second.x + second.width / 2, second.y + second.height / 2);
  await expect(item(/^Reihe 2 · /)).toHaveAttribute('aria-current', 'true');
  const length = toolbar.getByRole('textbox', { name: 'Länge (m)', exact: true });
  await length.fill('5');
  await length.blur();
  await expect(item(/^Reihe 2 · 5 m$/)).toBeVisible();
  await toolbar.getByRole('button', { name: 'Reihe 3 entfernen', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Pflanzmuster (2)', exact: true })).toBeVisible();
  await toolbar.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(toolbar.getByRole('button', { name: 'Pflanzmuster (3)', exact: true })).toBeVisible();
  await drawRow(0.65, 0.3);
  await expect(summary).toContainText('4 Reihen');

  // Escape leaves the tool and never discards the drawn rows.
  await page.keyboard.press('Escape');
  await expect(drawing).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape');
  await expect(toolbar.getByRole('button', { name: 'Pflanzmuster (4)', exact: true })).toBeVisible();
  const total = Number((await summary.innerText()).match(/(\d+) Pflanzen/)![1]);
  expect(await plansOf(page, lettuce.id)).toEqual([]);
  const saved = await saveNewLayout(page);
  expect(saved).toMatchObject({ parcel: meadow.id, row_count: 4, plants_count: total, individual_positions: [] });
  expect(saved.layout?.parts).toHaveLength(4);
  expect(Number(saved.layout?.parts?.[1].length_m)).toBe(5);
  expect(await plansOf(page, lettuce.id)).toHaveLength(1);

  const undo = page.waitForResponse(item => item.request().method() === 'POST' && item.url().endsWith('/revert/'));
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Rückgängig' }).click();
  expect((await undo).status()).toBe(200);
  await expect.poll(async () => (await plansOf(page, lettuce.id)).length).toBe(0);
  await page.getByTestId('graphical-history-tools').getByRole('button', { name: 'Wiederholen' }).click();
  await expect.poll(async () => (await plansOf(page, lettuce.id))[0]?.layout?.parts?.length).toBe(4);

  await page.reload();
  const [restored] = await plansOf(page, lettuce.id);
  for (const part of [0, 1, 2, 3]) await screenRect(page, `crop-layout-region-${restored.id}-part-${part}`);
});

/**
 * A location → parcel → bed hierarchy with nonzero offsets on every level and nothing selected (#2351).
 * Earlier tests always selected the target first or drew in free location space, so they never asked
 * which area a row on a parcel or bed joins when Add plants starts from the location.
 */
async function nestedHierarchy(page: Page, request: APIRequestContext, scenario: string) {
  const setup = await setUp(page, request, scenario);
  const { location, meadow, garden, bed } = setup;
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 36, y: 18 },
    field_layouts: [{ field: meadow.id, x: 54, y: 54 }, { field: garden.id, x: 306, y: 72 }],
    bed_layouts: [{ bed: bed.id, x: 27, y: 18 }],
  });
  const crop = await apiRequest<{ id: number }>(page, 'POST', '/crops/', {
    name: 'Zeilenkultur', life_cycle: 'annual', growth_duration_days: 60, cultivation_types: ['pre_cultivation'],
  });
  const { name } = await apiRequest<{ name: string }>(page, 'GET', `/locations/${location.id}/`);
  await page.reload();
  await expect(page.locator(`[data-graphical-object-target="bed:${bed.id}"]`)).toBeAttached();
  expect(await graphicSelectionKeys(page)).toEqual([]);
  return { ...setup, crop, locationName: name };
}

async function openCustomRowTool(page: Page, input: 'mouse' | 'touch' = 'mouse') {
  await openAddIndividualPlants(page, 'Zeilenkultur', input);
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Reihe')[input === 'touch' ? 'tap' : 'click']();
  const spacing = panel.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  await spacing.fill('0,30');
  await spacing.blur();
  return panel;
}

const targetName = (page: Page) => individualPlantsPanel(page).getByTestId('planting-target');
const toolLabel = (page: Page) => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
  .find(stage => stage.container().isConnected)?.findOne<Konva.Text>((node: Konva.Node) => node.getAttr('data-testid') === 'planting-tool-label')?.text() ?? '');
const outlineCount = (page: Page) => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
  .find(stage => stage.container().isConnected)!.find((node: Konva.Node) => node.getAttr('data-testid') === 'planting-target-outline').length);

async function expectOutlined(page: Page, rect: ScreenRect) {
  const outline = await screenRect(page, 'planting-target-outline');
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(outline[key] - rect[key])).toBeLessThan(2);
}

const contains = (outer: ScreenRect, inner: ScreenRect) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;

const inside = (rect: ScreenRect, point: { x: number; y: number }) => point.x >= rect.x && point.y >= rect.y
  && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
/** A row across most of the longer side of a target, from `start` to `end` as fractions of it. */
const alongLongerSide = (rect: ScreenRect, start: number, end: number) => rect.width > rect.height
  ? [{ x: start, y: 0.5 }, { x: end, y: 0.5 }] : [{ x: 0.5, y: start }, { x: 0.5, y: end }];

/** Expects a drawn draft where it was drawn: inside its target, centred between the drawn fractions. */
async function expectDraftAt(page: Page, testId: string, fractions: { x: number; y: number }[]) {
  // Creating a layout in a bed fits the bed, as for a selected bed, so the target is measured again.
  const { rect } = await settledTarget(page, testId);
  const draft = await screenRect(page, 'crop-layout-region--1');
  expect(contains(rect, draft)).toBe(true);
  const middle = { x: (draft.x + draft.width / 2 - rect.x) / rect.width, y: (draft.y + draft.height / 2 - rect.y) / rect.height };
  expect(Math.abs(middle.x - (fractions[0].x + fractions[1].x) / 2)).toBeLessThan(0.05);
  expect(Math.abs(middle.y - (fractions[0].y + fractions[1].y) / 2)).toBeLessThan(0.05);
}

for (const target of ['location', 'parcel', 'bed'] as const) {
  test(`draws a row into the ${target} it starts on when nothing is selected (#2351)`, async ({ page, request }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const { location, meadow, garden, bed, crop, locationName } = await nestedHierarchy(page, request, `row-target-${target}`);
    await openCustomRowTool(page);
    const testId = { location: `location-boundary-${location.id}`, parcel: `field-rect-${meadow.id}`, bed: `bed-rect-${bed.id}` }[target];
    const { rect } = await settledTarget(page, testId);
    // The parcels lie in one half of the location, so free location space is in the other.
    const fractions = target === 'location' ? [{ x: 0.1, y: 0.5 }, { x: 0.4, y: 0.5 }] : alongLongerSide(rect, 0.85, 0.15);
    const [from, to] = fractions.map(point => at(rect, point.x, point.y));
    if (target === 'location') {
      for (const parcel of [meadow, garden]) {
        const area = await screenRect(page, `field-rect-${parcel.id}`);
        expect(inside(area, from) || inside(area, to)).toBe(false);
      }
    }
    const name = { location: locationName, parcel: 'Obstwiese', bed: 'Salatbeet' }[target];

    await page.mouse.move(from.x, from.y);
    await expectOutlined(page, rect);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await expect(targetName(page)).toHaveText(`Ziel: ${name}`);
    await expectOutlined(page, rect);
    await expect.poll(() => toolLabel(page)).toMatch(/[1-9]\d* Pflanzen/);
    const count = Number((await toolLabel(page)).match(/(\d+) Pflanzen/)![1]);
    await page.mouse.up();
    await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText(`${count} Pflanzen`);
    await expectDraftAt(page, testId, fractions);

    const saved = await saveNewLayout(page);
    const assignment = { location: { site: location.id, parcel: null, bed: null }, parcel: { parcel: meadow.id, bed: null },
      bed: { bed: bed.id } }[target];
    expect(saved).toMatchObject({ crop: crop.id, ...assignment, row_count: 1, plants_count: count, individual_positions: [] });

    const history = page.getByTestId('graphical-history-tools');
    await history.getByRole('button', { name: 'Rückgängig' }).click();
    await expect.poll(async () => (await plansOf(page, crop.id)).length).toBe(0);
    await history.getByRole('button', { name: 'Wiederholen' }).click();
    await expect.poll(async () => (await plansOf(page, crop.id))[0]?.plants_count).toBe(count);
    await page.reload();
    const [restored] = await plansOf(page, crop.id);
    expect(restored).toMatchObject(assignment);
    const region = await screenRect(page, `crop-layout-region-${restored.id}`);
    expect(contains(await screenRect(page, testId), region)).toBe(true);
  });
}

test('joins further rows to the bed of the first and refuses a start outside it (#2299, #2351)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed, crop } = await nestedHierarchy(page, request, 'row-target-continue');
  await openCustomRowTool(page);
  const testId = `bed-rect-${bed.id}`;
  const first = await settledTarget(page, testId);
  const [from, to] = alongLongerSide(first.rect, 0.1, 0.9).map(point => at(first.rect, point.x, point.y));
  await drag(page, from, to);
  const toolbar = layoutToolbar(page);
  await expect(toolbar.getByRole('button', { name: 'Weitere Reihe zeichnen', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const { rect } = await settledTarget(page, testId);
  const across = rect.width > rect.height ? { x: 0, y: 0.3 } : { x: 0.3, y: 0 };
  const [next, nextEnd] = alongLongerSide(rect, 0.1, 0.6)
    .map(point => at(rect, Math.min(point.x + across.x, 0.9), Math.min(point.y + across.y, 0.9)));
  await drag(page, next, nextEnd);
  const summary = toolbar.getByTestId('crop-layout-rows');
  await expect(summary).toContainText('2 Reihen');
  // While further rows join the bed, the bed stays outlined, also over its parcel around it.
  const parcelPoint = rect.width > rect.height ? { x: rect.x + rect.width / 2, y: rect.y - 30 }
    : { x: rect.x - 30, y: rect.y + rect.height / 2 };
  await page.mouse.move(parcelPoint.x, parcelPoint.y);
  await expectOutlined(page, rect);
  await drag(page, parcelPoint, { x: parcelPoint.x + (rect.width > rect.height ? 80 : 0), y: parcelPoint.y + (rect.width > rect.height ? 0 : 80) });
  await expect(toolbar.getByTestId('graphic-planting-status').getByRole('alert'))
    .toContainText(/Der Entwurf gehört zu Salatbeet\. Speichere oder brich zuerst ab/);
  await expect(summary).toContainText('2 Reihen');
  const saved = await saveNewLayout(page);
  expect(saved).toMatchObject({ crop: crop.id, bed: bed.id, row_count: 2 });
});

test('keeps an explicitly selected parcel and its bed exclusion (#2117, #2351)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { garden, bed, crop } = await nestedHierarchy(page, request, 'row-target-explicit');
  await page.locator(`[data-graphical-object-target="field:${garden.id}"]`).press('Enter');
  const panel = await openCustomRowTool(page);
  await expect(targetName(page)).toHaveText('Ziel: Gemüsegarten');
  const { rect: parcel, canvas } = await settledTarget(page, `field-rect-${garden.id}`);
  const bedRect = await screenRect(page, `bed-rect-${bed.id}`);
  // The selected parcel stays the target over its bed.
  await page.mouse.move(at(bedRect, 0.5, 0.5).x, at(bedRect, 0.5, 0.5).y);
  await expectOutlined(page, parcel);
  await expect(targetName(page)).toHaveText('Ziel: Gemüsegarten');
  // A start beside the selected parcel is not clamped into it.
  const beside = parcel.x - canvas.x > 40 ? { x: parcel.x - 20, y: parcel.y + parcel.height / 2 }
    : { x: parcel.x + parcel.width + 20, y: parcel.y + parcel.height / 2 };
  expect(inside(canvas, beside)).toBe(true);
  await drag(page, beside, { x: beside.x, y: beside.y + 40 });
  await expect(panel).toContainText('Das Pflanzmuster muss innerhalb seiner Anbaufläche liegen.');
  await expect(layoutToolbar(page)).toHaveCount(0);
  // A row from the parcel across its bed stays out of the bed's space.
  const [from, to] = bedRect.width > bedRect.height
    ? [{ x: bedRect.x + bedRect.width / 2, y: parcel.y + 10 }, { x: bedRect.x + bedRect.width / 2, y: parcel.y + parcel.height - 10 }]
    : [{ x: parcel.x + 10, y: bedRect.y + bedRect.height / 2 }, { x: parcel.x + parcel.width - 10, y: bedRect.y + bedRect.height / 2 }];
  await drag(page, from, to);
  await expect(panel).toContainText('Zeichne das Pflanzmuster außerhalb der untergeordneten Anbauflächen.');
  await expect(layoutToolbar(page)).toHaveCount(0);
  // Beside the bed, the row joins the selected parcel.
  const free = bedRect.width > bedRect.height
    ? [at(parcel, 0.15, 0.95), at(parcel, 0.85, 0.95)] : [at(parcel, 0.95, 0.15), at(parcel, 0.95, 0.85)];
  expect(free.some(point => inside(bedRect, point))).toBe(false);
  await drag(page, free[0], free[1]);
  expect(await saveNewLayout(page)).toMatchObject({ crop: crop.id, parcel: garden.id, bed: null });
});

test('syncs hover target header for Row and Area before first layout and keeps bound target fixed afterwards (#2500)', async ({
  page, request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, bed, locationName } = await nestedHierarchy(page, request, 'hover-target-header-sync');
  const panel = await openCustomRowTool(page);
  const { rect: locRect } = await settledTarget(page, `location-boundary-${location.id}`);
  const meadowRect = await screenRect(page, `field-rect-${meadow.id}`);
  const bedRect = await screenRect(page, `bed-rect-${bed.id}`);
  const freeStart = at(locRect, 0.12, 0.78);
  const freeMid = at(locRect, 0.32, 0.78);
  expect(inside(meadowRect, freeStart) || inside(meadowRect, freeMid)).toBe(false);

  // Before any layout is drawn, hovering syncs Target: header, outline and lower area indicator (bed > parcel > location).
  await page.mouse.move(at(bedRect, 0.5, 0.5).x, at(bedRect, 0.5, 0.5).y);
  await expect(targetName(page)).toHaveText('Ziel: Salatbeet');
  await expect(panel.getByText('Anbaufläche · Salatbeet')).toBeVisible();
  await expectOutlined(page, bedRect);

  await page.mouse.move(at(meadowRect, 0.5, 0.5).x, at(meadowRect, 0.5, 0.5).y);
  await expect(targetName(page)).toHaveText('Ziel: Obstwiese');
  await expect(panel.getByText('Anbaufläche · Obstwiese')).toBeVisible();
  await expectOutlined(page, meadowRect);

  await page.mouse.move(freeStart.x, freeStart.y);
  await expect(targetName(page)).toHaveText(`Ziel: ${locationName}`);
  await expect(panel.getByText(`Anbaufläche · ${locationName}`)).toBeVisible();
  await expectOutlined(page, locRect);

  // Switching to Area also syncs Target: on hover before any layout is drawn.
  await placementTool(panel, 'Bereich').click();
  await page.mouse.move(at(bedRect, 0.5, 0.5).x, at(bedRect, 0.5, 0.5).y);
  await expect(targetName(page)).toHaveText('Ziel: Salatbeet');
  await page.mouse.move(at(meadowRect, 0.5, 0.5).x, at(meadowRect, 0.5, 0.5).y);
  await expect(targetName(page)).toHaveText('Ziel: Obstwiese');
  await placementTool(panel, 'Reihe').click();

  // After drawing the first row in free location space, Target stays visibly fixed on the bound location.
  await drag(page, freeStart, freeMid);
  const toolbar = layoutToolbar(page);
  await expect(toolbar.getByTestId('planting-target')).toHaveText(`Ziel: ${locationName}`);
  await page.mouse.move(at(bedRect, 0.5, 0.5).x, at(bedRect, 0.5, 0.5).y);
  await expect(toolbar.getByTestId('planting-target')).toHaveText(`Ziel: ${locationName}`);
  await expectOutlined(page, locRect);
  await page.mouse.move(at(meadowRect, 0.5, 0.5).x, at(meadowRect, 0.5, 0.5).y);
  await expect(toolbar.getByTestId('planting-target')).toHaveText(`Ziel: ${locationName}`);
  await expectOutlined(page, locRect);
});

test('rejects excluded child areas immediately, flags crossing previews live, and draws on bed/parcel after saving (#2500)', async ({
  page, request,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, bed, lettuce, locationName } = await nestedHierarchy(page, request, 'bound-draft-excluded-preview');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const { rect: locRect } = await settledTarget(page, `location-boundary-${location.id}`);
  const meadowRect = await screenRect(page, `field-rect-${meadow.id}`);
  const bedRect = await screenRect(page, `bed-rect-${bed.id}`);
  const freeStart = at(locRect, 0.12, 0.78);
  const freeMid = at(locRect, 0.35, 0.78);
  expect(inside(meadowRect, freeStart) || inside(meadowRect, freeMid)).toBe(false);

  const previewNodeState = (testId: string) => page.evaluate(id => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container()?.isConnected);
    const node = stage?.findOne((item: Konva.Node) => item.getAttr('data-testid') === id);
    return node ? { present: true, invalid: node.getAttr('data-invalid') ?? null } : { present: false, invalid: null };
  }, testId);

  // 1. Draw first row in free location space: draft binds to location.
  await drag(page, freeStart, freeMid);
  const toolbar = layoutToolbar(page);
  const summary = toolbar.getByTestId('crop-layout-rows');
  const status = toolbar.getByTestId('graphic-planting-status');
  await expect(toolbar.getByTestId('planting-target')).toHaveText(`Ziel: ${locationName}`);
  await expect(summary).toContainText('1 Reihe');

  // 2. Attempting a second row starting inside excluded child bed is rejected immediately (never a blue preview).
  const bedStart = at(bedRect, 0.5, 0.2);
  const bedEnd = at(bedRect, 0.5, 0.8);
  await page.mouse.move(bedStart.x, bedStart.y);
  await expect.poll(() => previewNodeState('planting-cursor-dot')).toEqual({ present: true, invalid: 'true' });
  await page.mouse.down();
  await page.mouse.move(bedEnd.x, bedEnd.y, { steps: 6 });
  expect(await previewNodeState('planting-tool-row')).toEqual({ present: false, invalid: null });
  expect(await toolLabel(page)).toBe('');
  await expect(status.getByRole('alert')).toContainText(
    `Der Entwurf gehört zu ${locationName}. Speichere oder brich zuerst ab, um auf Salatbeet zu zeichnen.`,
  );
  await page.mouse.up();
  await expect(summary).toContainText('1 Reihe');
  await expect(toolbar.getByRole('button', { name: 'Speichern', exact: true })).toBeInViewport();
  await expect(toolbar.getByRole('button', { name: 'Abbrechen', exact: true })).toBeInViewport();
  await expect(toolbar.getByTestId('graphic-planting-summary')).toBeInViewport();

  // 3. Starting in free location space and crossing into excluded parcel marks live preview invalid before mouseup.
  const crossStart = { x: meadowRect.x + meadowRect.width * 0.5, y: meadowRect.y + meadowRect.height + 40 };
  const crossValid = { x: crossStart.x, y: crossStart.y - 22 };
  const crossInside = at(meadowRect, 0.5, 0.5);
  expect(inside(locRect, crossStart) && !inside(meadowRect, crossStart)).toBe(true);
  await page.mouse.move(crossStart.x, crossStart.y);
  await page.mouse.down();
  await page.mouse.move(crossValid.x, crossValid.y, { steps: 4 });
  await expect.poll(() => previewNodeState('planting-tool-row')).toEqual({ present: true, invalid: null });
  await expect.poll(() => toolLabel(page)).toMatch(/[1-9]\d* Pflanzen?/);
  await page.mouse.move(crossInside.x, crossInside.y, { steps: 6 });
  await expect.poll(() => previewNodeState('planting-tool-row')).toEqual({ present: true, invalid: 'true' });
  await expect.poll(() => toolLabel(page)).toBe('Überlappt untergeordnete Fläche');
  await page.mouse.up();
  await expect(status.getByRole('alert')).toContainText(
    `Der Entwurf gehört zu ${locationName}. Speichere oder brich zuerst ab, um auf Obstwiese zu zeichnen.`,
  );
  await expect(summary).toContainText('1 Reihe');

  // 4. After saving the location row, drawing directly on the bed and parcel works cleanly.
  const savedLocation = await saveNewLayout(page);
  expect(savedLocation).toMatchObject({ crop: lettuce.id, site: location.id, parcel: null, bed: null, row_count: 1 });

  await page.keyboard.press('Escape');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const bedAfter = (await settledTarget(page, `bed-rect-${bed.id}`)).rect;
  const [bedFrom, bedTo] = alongLongerSide(bedAfter, 0.2, 0.8).map(point => at(bedAfter, point.x, point.y));
  await page.mouse.move(bedFrom.x, bedFrom.y);
  await expect(targetName(page)).toHaveText('Ziel: Salatbeet');
  await drag(page, bedFrom, bedTo);
  expect(await saveNewLayout(page)).toMatchObject({ crop: lettuce.id, bed: bed.id, row_count: 1 });

  await page.keyboard.press('Escape');
  await activateCanvasTool(page, 'Alles einpassen');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await placementTool(individualPlantsPanel(page), 'Reihe').click();
  const parcelAfter = (await settledTarget(page, `field-rect-${meadow.id}`)).rect;
  const [parcelFrom, parcelTo] = alongLongerSide(parcelAfter, 0.2, 0.8).map(point => at(parcelAfter, point.x, point.y));
  await page.mouse.move(parcelFrom.x, parcelFrom.y);
  await expect(targetName(page)).toHaveText('Ziel: Obstwiese');
  await drag(page, parcelFrom, parcelTo);
  expect(await saveNewLayout(page)).toMatchObject({ crop: lettuce.id, parcel: meadow.id, bed: null, row_count: 1 });
});

test('flags narrow bed edge overhang live before release (#2500)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { bed } = await nestedHierarchy(page, request, 'narrow-bed-edge-preview');
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Reihe').click();
  const { rect } = await settledTarget(page, `bed-rect-${bed.id}`);
  // 0.50m spacing produces a 0.50m-wide row footprint; starting 5% inside a 1.2m bed clips the edge.
  const [edgeStart, edgeEnd] = rect.width > rect.height
    ? [at(rect, 0.2, 0.05), at(rect, 0.8, 0.05)] : [at(rect, 0.05, 0.2), at(rect, 0.05, 0.8)];
  await page.mouse.move(edgeStart.x, edgeStart.y);
  await page.mouse.down();
  await page.mouse.move(edgeEnd.x, edgeEnd.y, { steps: 6 });
  await expect.poll(() => page.evaluate(() => {
    const stage = (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages.find(item => item.container()?.isConnected);
    return stage?.findOne((item: Konva.Node) => item.getAttr('data-testid') === 'planting-tool-row')?.getAttr('data-invalid') ?? null;
  })).toBe('true');
  await expect.poll(() => toolLabel(page)).toBe('Außerhalb der Zielfläche');
  await page.mouse.up();
  await expect(panel.getByTestId('graphic-planting-status').getByRole('alert'))
    .toContainText('Das Pflanzmuster muss innerhalb seiner Anbaufläche liegen.');
  await expect(layoutToolbar(page)).toHaveCount(0);
});

test('names overlapping parcels at the start instead of drawing into the location (#2351)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, garden, crop } = await nestedHierarchy(page, request, 'row-target-ambiguous');
  // The left half of the garden lies on the meadow.
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 36, y: 18 },
    field_layouts: [{ field: meadow.id, x: 54, y: 54 }, { field: garden.id, x: 216, y: 72 }], bed_layouts: [],
  });
  await page.reload();
  const panel = await openCustomRowTool(page);
  const { rect } = await settledTarget(page, `field-rect-${garden.id}`);
  const meadowRect = await screenRect(page, `field-rect-${meadow.id}`);
  const points = [0.1, 0.25, 0.75, 0.9].flatMap(x => [0.1, 0.25, 0.75, 0.9].map(y => at(rect, x, y)));
  const shared = points.filter(point => inside(meadowRect, point));
  const own = points.filter(point => !inside(meadowRect, point));
  expect(shared.length).toBeGreaterThan(1);
  expect(own.length).toBeGreaterThan(1);
  await page.mouse.move(shared[0].x, shared[0].y);
  expect(await outlineCount(page)).toBe(0);
  await drag(page, shared[0], shared[1]);
  await expect(panel).toContainText('Der Punkt liegt in überlappenden Anbauflächen. Wähle eine eindeutige Position.');
  await expect(layoutToolbar(page)).toHaveCount(0);
  // A start on the garden alone still draws into it.
  const [start, end] = [own[0], own[own.length - 1]];
  await page.mouse.move(start.x, start.y);
  await expectOutlined(page, rect);
  await drag(page, start, end);
  expect(await saveNewLayout(page)).toMatchObject({ crop: crop.id, parcel: garden.id });
});

test('fills an area in the parcel it starts on, on a rotated canvas and without a selection (#2351)', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow, crop } = await nestedHierarchy(page, request, 'area-target-rotated');
  await activateCanvasTool(page, 'Ansicht um 90° nach rechts drehen');
  await openAddIndividualPlants(page, 'Zeilenkultur');
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Bereich').click();
  for (const name of ['Pflanzabstand (m)', 'Reihenabstand (m)']) {
    await panel.getByRole('textbox', { name }).fill('0,30');
    await panel.getByRole('textbox', { name }).blur();
  }
  const { rect } = await settledTarget(page, `field-rect-${meadow.id}`);
  const from = at(rect, 0.2, 0.2), to = at(rect, 0.6, 0.7);
  await page.mouse.move(from.x, from.y);
  await expectOutlined(page, rect);
  await drag(page, from, to);
  const area = await screenRect(page, 'crop-layout-region--1');
  expect(Math.abs(area.x - Math.min(from.x, to.x))).toBeLessThan(4);
  expect(Math.abs(area.y - Math.min(from.y, to.y))).toBeLessThan(4);
  expect(Math.abs(area.width - Math.abs(to.x - from.x))).toBeLessThan(6);
  expect(Math.abs(area.height - Math.abs(to.y - from.y))).toBeLessThan(6);
  expect(await saveNewLayout(page)).toMatchObject({ crop: crop.id, parcel: meadow.id, bed: null });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true });

  test('sets and saves a row with two taps', async ({ page, request }, info) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { meadow } = await setUp(page, request, 'planting-tools-phone');
    await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
    const panel = individualPlantsPanel(page);
    await placementTool(panel, 'Reihe').tap();
    await expect(panel.getByText('Anfang und Ende der Reihe setzen: ziehen oder zweimal klicken bzw. tippen.')).toBeVisible();
    const directSpacing = panel.getByRole('textbox', { name: 'Pflanzabstand (m)' });
    await directSpacing.scrollIntoViewIfNeeded();
    await expect(directSpacing).toHaveValue('0,50');
    await expect(panel.getByRole('textbox', { name: 'Reihenabstand (m)' })).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Abbrechen', exact: true })).toBeInViewport();
    await panel.screenshot({ path: info.outputPath('phone-row-spacing.png'), animations: 'disabled' });
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    // Inside the visible part of the parcel, above the bottom sheet.
    const parcel = await screenRect(page, `field-rect-${meadow.id}`);
    const canvas = (await page.locator('.konvajs-content').boundingBox())!;
    const left = Math.max(parcel.x, canvas.x) + 10;
    const top = Math.max(parcel.y, canvas.y) + canvas.height * 0.4;
    const start = { x: left, y: top };
    const end = { x: Math.min(parcel.x + parcel.width, canvas.x + canvas.width) - 60,
      y: Math.min(top + 18, parcel.y + parcel.height - 10) };
    await page.touchscreen.tap(start.x, start.y);
    await expect(panel.getByText('0 Pflanzen', { exact: true })).toBeVisible();
    await page.touchscreen.tap(end.x, end.y);
    await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('Pflanzen');
    await layoutToolbar(page).getByRole('button', { name: 'Weitere Optionen' }).tap();
    const spacing = layoutToolbar(page).getByRole('textbox', { name: 'Pflanzabstand (m)' });
    await expect(spacing).toHaveValue('0,50');
    await spacing.fill('0,25');
    await spacing.blur();
    await page.setViewportSize({ width: 375, height: 480 });
    await expect(layoutToolbar(page).getByRole('button', { name: 'Speichern', exact: true })).toBeInViewport();
    await expect(layoutToolbar(page).getByRole('button', { name: 'Abbrechen', exact: true })).toBeInViewport();
    await page.setViewportSize({ width: 375, height: 800 });
    const row = await saveNewLayout(page);
    expect(row).toMatchObject({ parcel: meadow.id, row_count: 1, individual_positions: [] });
    expect(Number(row.in_row_spacing_m)).toBe(0.25);
    expect(Number(row.row_spacing_m)).toBe(0.25);
    expect([0, 90]).toContain(Number(row.layout!.angle_deg));
    await page.screenshot({ path: info.outputPath('phone-row.png'), animations: 'disabled' });
  });

  test('sets a row in the bed it starts on with two taps and nothing selected (#2351)', async ({ page, request }) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { bed, crop } = await nestedHierarchy(page, request, 'row-target-phone');
    const panel = await openCustomRowTool(page, 'touch');
    const { rect } = await fittedTarget(page, `bed-rect-${bed.id}`);
    const [start, end] = alongLongerSide(rect, 0.2, 0.8).map(point => at(rect, point.x, point.y));
    await page.touchscreen.tap(start.x, start.y);
    await expect(targetName(page)).toHaveText('Ziel: Salatbeet');
    await expect(panel.getByText('0 Pflanzen', { exact: true })).toBeVisible();
    await page.touchscreen.tap(end.x, end.y);
    await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('Pflanzen');
    expect(await saveNewLayout(page)).toMatchObject({ crop: crop.id, bed: bed.id, row_count: 1 });
  });

  // The sheet shortens the canvas; the camera fits the target into what remains above it (#2145).
  for (const viewport of [{ width: 375, height: 800 }, { width: 320, height: 700 }]) {
    test(`fits the selected parcel above the sheet at ${viewport.width} × ${viewport.height} for a two-tap row`, async ({
      page, request,
    }, info) => {
      test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
      await page.setViewportSize(viewport);
      const { meadow, lettuce } = await setUp(page, request, `planting-fit-portrait-${viewport.width}`);
      await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
      await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
      const panel = individualPlantsPanel(page);
      await placementTool(panel, 'Reihe').tap();
      const { rect: parcel } = await fittedTarget(page, `field-rect-${meadow.id}`);
      await page.touchscreen.tap(at(parcel, 0.15, 0.5).x, at(parcel, 0.15, 0.5).y);
      await page.touchscreen.tap(at(parcel, 0.85, 0.5).x, at(parcel, 0.85, 0.5).y);
      await expect(layoutToolbar(page).getByTestId('crop-layout-rows')).toContainText('Pflanzen');
      await expect(layoutToolbar(page).getByRole('button', { name: 'Speichern', exact: true })).toBeInViewport();
      await expect(layoutToolbar(page).getByRole('button', { name: 'Abbrechen', exact: true })).toBeInViewport();
      // Fitting the target and drawing the row leave the layout unsaved.
      expect(await plansOf(page, lettuce.id)).toEqual([]);
      await page.screenshot({ path: info.outputPath(`phone-fit-${viewport.width}.png`), animations: 'disabled' });
    });
  }

  for (const viewport of [{ width: 667, height: 375 }, { width: 800, height: 375 }, { width: 844, height: 390 }]) {
    test(`fits the whole location above the sheet in ${viewport.width} × ${viewport.height} landscape`, async ({
      page, request,
    }, info) => {
      test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
      await page.setViewportSize(viewport);
      const { location } = await setUp(page, request, `planting-fit-landscape-${viewport.width}`);
      await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
      const { rect, canvas } = await fittedTarget(page, `location-boundary-${location.id}`);
      // A 24 × 30 m location under a scale bar of its own size, not a dot under hundreds of metres.
      expect(rect.height).toBeGreaterThan(canvas.height / 2);
      expect(await scaleBarMeters(page)).toBeLessThanOrEqual(20);
      await page.screenshot({ path: info.outputPath(`phone-fit-${viewport.width}.png`), animations: 'disabled' });
    });
  }

  test('fits the target again as the sheet resizes or the phone rotates, until the grower pinches or pans', async ({ page, request }) => {
    test.skip(test.info().project.name !== 'chromium', 'Touch input uses Chromium.');
    const { meadow } = await setUp(page, request, 'planting-fit-rotation');
    await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
    await openAddIndividualPlants(page, 'Kopfsalat', 'touch');
    const panel = individualPlantsPanel(page);
    const target = `field-rect-${meadow.id}`;
    const expanded = await fittedTarget(page, target);
    // Collapsing the sheet gives the canvas its height back, and the parcel grows with it.
    const disclosure = panel.getByRole('button', { name: 'Pflanzen hinzufügen', exact: true });
    await disclosure.tap();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    const collapsed = await fittedTarget(page, target);
    expect(collapsed.canvas.height).toBeGreaterThan(expanded.canvas.height);
    expect(collapsed.rect.height).toBeGreaterThan(expanded.rect.height);
    await page.setViewportSize({ width: 800, height: 375 });
    await fittedTarget(page, target);
    expect(await scaleBarMeters(page)).toBeLessThanOrEqual(10);
    await page.setViewportSize({ width: 375, height: 800 });
    const { canvas } = await fittedTarget(page, target);

    // A pinch or pan is the grower's camera: a taller sheet no longer refits it.
    const before = await camera(page);
    const center = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
    const fingers = (separation: number) => [{ id: 0, x: center.x - separation, y: center.y },
      { id: 1, x: center.x + separation, y: center.y }];
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(20) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(35) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(50) });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => (await camera(page)).scale).toBeGreaterThan(before.scale * 1.3);
    // One finger still pans; neither gesture places a plant.
    const pinched = await camera(page);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    for (const dx of [10, 20, 30]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: center.x + dx, y: center.y }] });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Math.round((await camera(page)).x - pinched.x)).toBe(30);
    await expect(plantCount(page)).toHaveText('0 Einzelpflanzen');
    const zoomed = await camera(page);
    await disclosure.tap();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(async () => (await page.locator('.konvajs-content').boundingBox())!.height).toBeLessThan(canvas.height);
    expect(await camera(page)).toEqual(zoomed);
  });
});

test('keeps the desktop camera of the planting editor when the window resizes', async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { meadow } = await setUp(page, request, 'planting-fit-desktop');
  await page.locator(`[data-graphical-object-target="field:${meadow.id}"]`).press('Enter');
  await openAddIndividualPlants(page, 'Kopfsalat');
  await expect(individualPlantsPanel(page).getByTestId('planting-target')).toHaveText('Ziel: Obstwiese');
  const canvas = (await page.locator('.konvajs-content').boundingBox())!;
  const before = await camera(page);
  // The docked sidebar takes no height from the drawing: only the phone sheet refits the target (#2145).
  await page.setViewportSize({ width: 1280, height: 860 });
  await expect.poll(async () => (await page.locator('.konvajs-content').boundingBox())!.width).toBeLessThan(canvas.width);
  expect(await camera(page)).toEqual(before);
});

test('outlines only the selected placement, never its bed, parcel or location (#2305)', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { location, meadow, garden, bed, season, lettuce, currant } = await setUp(page, request, 'planting-tools-exact-selection');
  await apiRequest(page, 'PUT', `/locations/${location.id}/layouts/`, {
    location_boundary: { x: 0, y: 0 },
    field_layouts: [{ field: meadow.id, x: 0, y: 0 }, { field: garden.id, x: 252, y: 0 }],
    bed_layouts: [{ bed: bed.id, x: 0, y: 0 }],
  });
  const graphic_scene = {
    location: location.id, origin_x: 0, origin_y: 0, footprints: [
      { kind: 'field', id: meadow.id, x: 0, y: 0, width: 12, height: 10 },
      { kind: 'field', id: garden.id, x: 14, y: 0, width: 6, height: 8 },
      { kind: 'bed', id: bed.id, x: 14, y: 0, width: 1.2, height: 6 },
    ],
  };
  const plan = (placement: Record<string, unknown>) => apiRequest<PlantingPlan>(page, 'POST', '/planting-plans/', {
    crop: lettuce.id, planting_date: '2026-05-15', cultivation_type: 'pre_cultivation', ...placement,
  }, season.id);
  const stemPlan = await plan({ crop: currant.id, bed: bed.id, placement_mode: 'individual_bed', individual_positions: [{ x_m: 0.6, y_m: 3 }] });
  const stemId = stemPlan.individual_positions![0].id!;
  const inBed = await plan({ bed: bed.id, layout: { kind: 'area', x_m: 0.2, y_m: 0.5, width_m: 0.8, length_m: 1.5 } });
  const onParcel = await plan({ parcel: meadow.id, placement_mode: 'area', graphic_scene,
    layout: { kind: 'area', x_m: 3, y_m: 2, width_m: 2, length_m: 3 } });
  const onLocation = await plan({ site: location.id, placement_mode: 'area', graphic_scene,
    layout: { kind: 'area', x_m: 3, y_m: 16, width_m: 3, length_m: 3 } });
  await page.reload();
  const writes: string[] = [];
  page.on('request', item => {
    if (item.method() !== 'GET' && /\/api\/(planting-plans|beds|fields|locations|history)\//.test(item.url())) writes.push(item.url());
  });
  const region = (id: number) => `crop-layout-region-${id}`;
  const target = (key: string) => page.locator(`[data-graphical-object-target="${key}"]`);
  const preview = page.getByTestId('graphical-object-preview');
  const groupOutline = () => page.evaluate(() => Boolean((window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
    .find(item => item.container()?.isConnected)!.findOne((node: Konva.Node) => node.getAttr('data-testid') === 'graphical-selection-group-outline')));
  const outlinesOnly = async (keys: string[], unpressed: string[]) => {
    await expect.poll(() => graphicSelectionKeys(page)).toEqual([...keys].sort());
    for (const key of unpressed) await expect(target(key)).toHaveAttribute('aria-pressed', 'false');
  };
  const parents = [`bed:${bed.id}`, `field:${garden.id}`, `field:${meadow.id}`, `location:${location.id}`];

  // A single placement outlines only itself; its bed, parcel or location stays named as context.
  for (const [placed, parent] of [[onParcel, 'Obstwiese'], [onLocation, 'E2E Project planting-tools-exact-selection'],
    [inBed, 'Salatbeet']] as const) {
    const point = at(await screenRect(page, region(placed.id)), 0.5, 0.5);
    await page.mouse.click(point.x, point.y);
    await expect(preview).toContainText('Kopfsalat');
    await expect(preview).toContainText(`Pflanzmuster · ${parent}`);
    await outlinesOnly([`layout:${placed.id}`], parents);
  }
  // A saved plant in the bed outlines only its stem.
  const stemPoint = at(await screenRect(page, `individual-stem-${stemId}`), 0.5, 0.5);
  await page.mouse.click(stemPoint.x, stemPoint.y);
  await expect(preview).toContainText('Johannisbeere');
  await outlinesOnly([`stem:${stemId}`], parents);
  const inBedPoint = at(await screenRect(page, region(inBed.id)), 0.5, 0.5);
  await page.mouse.click(inBedPoint.x, inBedPoint.y);
  await outlinesOnly([`layout:${inBed.id}`], parents);

  // Zooming keeps the exact selection (#2300).
  await page.mouse.move(inBedPoint.x, inBedPoint.y);
  for (let step = 0; step < 4; step++) await page.mouse.wheel(0, -120);
  await outlinesOnly([`layout:${inBed.id}`], parents);
  await page.screenshot({ path: info.outputPath('exact-layout-selection.png'), animations: 'disabled' });
  await activateCanvasTool(page, 'Alles einpassen');
  await outlinesOnly([`layout:${inBed.id}`], parents);

  // The context menu of a placement outlines the placement too.
  await page.keyboard.press('Escape');
  await outlinesOnly([], parents);
  const menuPoint = at(await screenRect(page, region(inBed.id)), 0.5, 0.5);
  await page.mouse.click(menuPoint.x, menuPoint.y, { button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await outlinesOnly([`layout:${inBed.id}`], parents);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  // Selecting the bed itself outlines the bed, and only the bed.
  const bedRect = await screenRect(page, `bed-rect-${bed.id}`);
  const occupied = [await screenRect(page, region(inBed.id)), await screenRect(page, `individual-stem-${stemId}`)];
  const clear = (point: { x: number; y: number }) => occupied.every(rect => point.x < rect.x - 16
    || point.x > rect.x + rect.width + 16 || point.y < rect.y - 16 || point.y > rect.y + rect.height + 16);
  const bedPoint = [0.95, 0.9, 0.05, 0.1, 0.7, 0.3].flatMap(f => [at(bedRect, 0.5, f), at(bedRect, f, 0.5)]).find(clear)!;
  await page.mouse.click(bedPoint.x, bedPoint.y);
  await expect(preview).toContainText('Salatbeet');
  await outlinesOnly([`bed:${bed.id}`], parents.filter(key => key !== `bed:${bed.id}`));
  await expect(target(`bed:${bed.id}`)).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');

  // Several placements across parents: each is outlined with a group outline, no parent is.
  for (const placed of [inBed, onParcel]) {
    const point = at(await screenRect(page, region(placed.id)), 0.5, 0.5);
    await page.keyboard.down('Shift');
    await page.mouse.click(point.x, point.y);
    await page.keyboard.up('Shift');
  }
  await expect(page.getByRole('region', { name: 'Ausgewählte Pflanzmuster' })).toContainText('2 Pflanzmuster ausgewählt');
  await outlinesOnly([`layout:${inBed.id}`, `layout:${onParcel.id}`], parents);
  expect(await groupOutline()).toBe(true);
  await page.keyboard.press('Escape');
  await outlinesOnly([], parents);
  expect(writes).toEqual([]);

  // Edit areas: a nested bed outlines only itself, not its parcel; the parcel only itself.
  await toggleGraphicEdit(page, true);
  await page.locator(`[data-graphical-object-target="bed:${bed.id}"]`).press('Enter');
  await outlinesOnly([`bed:${bed.id}`], [`field:${garden.id}`, `location:${location.id}`]);
  await page.keyboard.press('Escape');
  await page.locator(`[data-graphical-object-target="field:${garden.id}"]`).press('Enter');
  await outlinesOnly([`field:${garden.id}`], [`bed:${bed.id}`, `location:${location.id}`]);
  expect(writes).toEqual([]);
});
