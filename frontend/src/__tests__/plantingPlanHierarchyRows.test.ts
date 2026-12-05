import { describe, expect, it } from 'vitest';
import type { Bed, Field, GrowingAreaPlanSummary, Location } from '../api/types';
import {
  indexPlantingPlanHierarchy, projectPlantingPlanHierarchyRows,
} from '../components/hierarchy/utils/plantingPlanHierarchyRows';
import type { HierarchyRow } from '../components/hierarchy/utils/types';

const locations = [{ id: 1, name: 'Hofgarten' }, { id: 2, name: 'Acker am Bach' }] as Location[];
const fields = [{ id: 3, name: 'Nord', location: 1 }] as Field[];
const beds = [{ id: 4, name: 'Beet', field: 3 }] as Bed[];
const plan = (id: number, patch: Partial<GrowingAreaPlanSummary>): GrowingAreaPlanSummary => ({
  id, bed: null, crop_display_name: 'Karotte', placement_mode: 'area', plant_count_method: 'area',
  plants_count: null, ...patch,
});

describe('Growing Areas planting plan rows and counts', () => {
  it('sums exact and estimated plans once on their actual ancestors', () => {
    const orchard = plan(10, {
      site: 1, placement_mode: 'individual_site', plant_count_method: 'individual', plants_count: 176,
      pending_plants_count: 16, carried_over: true,
    });
    const parcel = plan(11, {
      parcel: 3, placement_mode: 'individual_parcel', plant_count_method: 'individual', plants_count: 20,
    });
    const rectangle = plan(12, { bed: 4, plants_count: 40 });
    const bed = plan(13, { bed: 4, placement_mode: 'individual_bed', plant_count_method: 'individual', plants_count: 2 });
    const projection = indexPlantingPlanHierarchy([orchard, parcel, rectangle, bed, rectangle], locations, fields, beds);

    expect(projection.rows.map(({ id, parentId, level }) => [id, parentId, level])).toEqual([
      ['individual-plan-10', 'location-1', 1], ['individual-plan-11', 'field-3', 2],
      ['individual-plan-12', 4, 3], ['individual-plan-13', 4, 3],
    ]);
    expect(projection.rows[0]).toMatchObject({ individualPendingCount: 16, plantingPlanCarriedOver: true });
    expect(projection.rows[2]).toMatchObject({ isIndividualPlan: false });
    expect(projection.counts.get(4)).toEqual({ quantity: 42, estimated: true, hasUnknown: false });
    expect(projection.counts.get('field-3')).toEqual({ quantity: 62, estimated: true, hasUnknown: false });
    expect(projection.counts.get('location-1')).toEqual({ quantity: 238, estimated: true, hasUnknown: false });
  });

  it('keeps an unknown quantity distinct from a known zero and a partial sum', () => {
    const missing = plan(10, { bed: 4 });
    const rows = plan(11, { parcel: 3, plant_count_method: 'rows', plants_count: 20 });
    const zero = plan(12, { site: 2, plant_count_method: 'rows', plants_count: 0 });
    const unassigned = plan(13, { plants_count: 100 });
    const removed = plan(14, { bed: 99, plants_count: 100 });
    const projection = indexPlantingPlanHierarchy([missing, rows, zero, unassigned, removed], locations, fields, beds);
    expect(projection.rows).toHaveLength(3);
    expect(projection.counts.get(4)).toEqual({ quantity: null, estimated: false, hasUnknown: true });
    expect(projection.counts.get('field-3')).toEqual({ quantity: 20, estimated: false, hasUnknown: true });
    expect(projection.counts.get('location-2')).toEqual({ quantity: 0, estimated: false, hasUnknown: false });
  });

  it('keeps the same totals with collapsed children and counts successive plans for the same crop', () => {
    const projection = indexPlantingPlanHierarchy([
      plan(10, { site: 1, plants_count: 5 }), plan(11, { site: 1, plants_count: 6 }),
    ], locations, fields, beds);
    const area: HierarchyRow = { id: 'location-1', type: 'location', level: 0 };
    const collapsed = projectPlantingPlanHierarchyRows([area], projection, new Set());
    const expanded = projectPlantingPlanHierarchyRows([area], projection, new Set([area.id]));
    expect(collapsed).toHaveLength(1);
    expect(expanded).toHaveLength(3);
    expect(collapsed[0].plannedPlantCount).toEqual({ quantity: 11, estimated: true, hasUnknown: false });
    expect(expanded[0].plannedPlantCount).toEqual(collapsed[0].plannedPlantCount);
  });
});
