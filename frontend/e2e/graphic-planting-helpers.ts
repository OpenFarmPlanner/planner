import { openPlanningDestination } from './planning-navigation';
import type Konva from 'konva';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { PlantingPlan } from '../src/api/types';
import {
  apiRequest, graphicSelectionKeys, individualPlantsPanel, loginWithDeterministicProject, openAddIndividualPlants, placementTool,
} from './utils';

// Shared helpers of the Graphic row and area drawing specs (#2117, #2670).

// Graphic saves no placement in a season that has ended, so the season must be the running one.
export const seasonYear = new Date().getFullYear();

export type ScreenRect = { x: number; y: number; width: number; height: number };

export async function screenRect(page: Page, testId: string): Promise<ScreenRect> {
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

export const at = (rect: ScreenRect, x: number, y: number) => ({ x: rect.x + rect.width * x, y: rect.y + rect.height * y });

export async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

export async function setUp(page: Page, request: APIRequestContext, scenario: string) {
  await page.clock.setFixedTime(new Date(seasonYear, 4, 15, 12));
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
    start_date: `${seasonYear}-01-01`, end_date: `${seasonYear}-12-31`,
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

export const plansOf = async (page: Page, crop: number) => (await apiRequest<{ results: PlantingPlan[] }>(
  page, 'GET', '/planting-plans/?page_size=200')).results.filter(plan => plan.crop === crop);

export async function settledTarget(page: Page, testId: string) {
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

export const layoutToolbar = (page: Page) => page.getByTestId('graphical-crop-layout');
/** The inspector editing a selected saved layout (#2349). */
export const layoutInspector = (page: Page) => page.getByTestId('graphical-object-preview').getByTestId('graphical-crop-layout-inspector');

/**
 * A location → parcel → bed hierarchy with nonzero offsets on every level and nothing selected (#2351).
 * Earlier tests always selected the target first or drew in free location space, so they never asked
 * which area a row on a parcel or bed joins when Add plants starts from the location.
 */
export async function nestedHierarchy(page: Page, request: APIRequestContext, scenario: string) {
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

export async function openCustomRowTool(page: Page, input: 'mouse' | 'touch' = 'mouse') {
  await openAddIndividualPlants(page, 'Zeilenkultur', input);
  const panel = individualPlantsPanel(page);
  await placementTool(panel, 'Reihe')[input === 'touch' ? 'tap' : 'click']();
  const spacing = panel.getByRole('textbox', { name: 'Pflanzabstand (m)' });
  await spacing.fill('0,30');
  await spacing.blur();
  return panel;
}

export const targetName = (page: Page) => individualPlantsPanel(page).getByTestId('planting-target');
export const toolLabel = (page: Page) => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
  .find(stage => stage.container().isConnected)?.findOne<Konva.Text>((node: Konva.Node) => node.getAttr('data-testid') === 'planting-tool-label')?.text() ?? '');
export const outlineCount = (page: Page) => page.evaluate(() => (window as unknown as { Konva: { stages: Konva.Stage[] } }).Konva.stages
  .find(stage => stage.container().isConnected)!.find((node: Konva.Node) => node.getAttr('data-testid') === 'planting-target-outline').length);

export async function expectOutlined(page: Page, rect: ScreenRect) {
  const outline = await screenRect(page, 'planting-target-outline');
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(outline[key] - rect[key])).toBeLessThan(2);
}

export const contains = (outer: ScreenRect, inner: ScreenRect) => inner.x >= outer.x - 1 && inner.y >= outer.y - 1
  && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;

export const inside = (rect: ScreenRect, point: { x: number; y: number }) => point.x >= rect.x && point.y >= rect.y
  && point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
/** A row across most of the longer side of a target, from `start` to `end` as fractions of it. */
export const alongLongerSide = (rect: ScreenRect, start: number, end: number) => rect.width > rect.height
  ? [{ x: start, y: 0.5 }, { x: end, y: 0.5 }] : [{ x: 0.5, y: start }, { x: 0.5, y: end }];
