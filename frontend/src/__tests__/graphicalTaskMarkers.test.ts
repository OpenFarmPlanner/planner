import { describe, expect, it } from 'vitest';
import type { PlantingPlan } from '../api/types';
import { placeIndividualPlantObjects, projectIndividualPlants, type GraphicalIndividualPlant } from '../pages/graphicalIndividualPlants';
import { planTaskMarkers, taskMarkerBounds, type TaskMarkerOptions } from '../pages/graphicalTaskMarkers';

const season = { start_date: '2026-01-01', end_date: '2026-12-31' };
const surface = { x: 150, y: 80, width: 200, height: 100 };
const dimensions = { width_m: 10, length_m: 5 };
const measureText = (value: string) => value.length * 7;

function plantsOf(planId: number, positions: Array<[number, number]>, extra: Partial<PlantingPlan> = {}): GraphicalIndividualPlant[] {
  const plan: PlantingPlan = {
    id: planId, bed: 20, crop: 3, crop_name: 'Melon', placement_mode: 'individual_bed', planting_date: '2026-02-15',
    harvest_date: '2026-04-07', harvest_end_date: '2026-05-03', occupancy_end_date: '2026-05-03',
    individual_positions: positions.map(([x_m, y_m], index) => ({ id: `${planId}-${index}`, x_m, y_m })), ...extra,
  };
  const projection = projectIndividualPlants([plan], { kind: 'season' }, season, null).get('bed:20')![0];
  return placeIndividualPlantObjects(projection, dimensions, surface, 0, 'Melon', null);
}

const options = (overrides: Partial<TaskMarkerOptions> = {}): TaskMarkerOptions => ({
  tasksOnly: false, zoom: 1, selectedStemIds: new Set(),
  summaries: new Map([[1, { outstanding: 14, urgency: 'overdue' }], [2, { outstanding: 3, urgency: 'upcoming' }]]),
  measureText, ...overrides,
});

describe('task-count markers of individual plantings', () => {
  it('has one marker per plan, at its first visible plant, with the measured screen size', () => {
    const plants = [...plantsOf(1, [[1, 1], [2, 1], [3, 1]]), ...plantsOf(2, [[4, 2]])];
    const markers = planTaskMarkers(plants, options({ viewport: { x: 0, y: 0, width: 1000, height: 1000 } }));
    expect(markers.map(({ planId, stemId, aggregate }) => [planId, stemId, aggregate])).toEqual([
      [1, '1-0', false], [2, '2-0', false],
    ]);
    // The text is "symbol count": a two-digit count is wider than a one-digit one.
    expect(markers[0].size.width).toBeGreaterThan(markers[1].size.width);
    expect(taskMarkerBounds(markers[1], { x: 100, y: 50 })).toEqual({
      x: 100 - markers[1].size.width / 2, y: 50 - markers[1].size.height / 2, ...markers[1].size,
    });
  });

  it('leaves out plans without open tasks, a plan being placed and plants outside the visible area', () => {
    const plants = [...plantsOf(1, [[1, 1], [8, 4]]), ...plantsOf(2, [[4, 2]]), ...plantsOf(3, [[1, 1]])];
    const summaries = new Map([[1, { outstanding: 2, urgency: 'overdue' as const }], [2, { outstanding: 0, urgency: null }],
      [3, { outstanding: 1, urgency: 'later' as const }]]);
    const visible = planTaskMarkers(plants, options({ summaries, draftPlanId: 3, viewport: { x: 250, y: 0, width: 500, height: 500 } }));
    expect(visible.map(marker => marker.stemId)).toEqual(['1-1']);
  });

  it('draws one centred group marker per plan in the Tasks view, but a plain count for a dense plan elsewhere', () => {
    const plants = plantsOf(1, [[1, 1], [3, 1]]);
    const tasks = planTaskMarkers(plants, options({ tasksOnly: true }));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ planId: 1, aggregate: true });
    const first = plants[0].rect;
    const second = plants[1].rect;
    expect(tasks[0].point).toEqual({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 });
    // A dense plan outside the Tasks view is a count circle, which no label has to avoid as a task marker.
    const dense = plantsOf(1, Array.from({ length: 14 }, (_, index) => [1 + index * 0.1, 1] as [number, number]));
    expect(planTaskMarkers(dense, options({ zoom: 0.1 }))).toEqual([]);
    expect(planTaskMarkers(dense, options({ zoom: 0.1, selectedStemIds: new Set(['1-3']) }))).toHaveLength(1);
  });

  it('keeps individual markers for plants with a canopy in the Tasks view', () => {
    const plants = plantsOf(1, [[1, 1], [3, 1]], { estimated_canopy_diameter_m: 2 });
    expect(planTaskMarkers(plants, options({ tasksOnly: true })).map(marker => marker.aggregate)).toEqual([false]);
  });
});
