import { describe, expect, it } from 'vitest';
import type { Bed, PlantingPlan } from '../api/types';
import { automaticBedLayouts } from '../planting-plans/automaticBedLayouts';

const bed: Bed = { id: 8, name: 'South', field: 1, width_m: 1.2, length_m: 10 };
const plan = (id: number, area: number, changes?: Partial<PlantingPlan>): PlantingPlan => ({
  id, crop: 1, bed: bed.id!, planting_date: '2026-04-01', area_usage_sqm: area,
  bed_layout_period: { start: '2026-04-01', end: '2026-06-01' }, ...changes,
});
const strip = (y: number, depth: number) => ({
  layout: { kind: 'area', x_m: 0, y_m: y, width_m: 1.2, length_m: depth },
});
describe('automatic bed layouts', () => {
  it('fills one measured bed deterministically and reuses the space after the last occupied day', () => {
    const plans = [plan(2, 3), plan(1, 6), plan(3, 3), plan(4, 12, {
      bed_layout_period: { start: '2026-06-02', end: '2026-07-30' },
    })];
    const original = structuredClone(plans);
    const arranged = automaticBedLayouts(plans, [bed]);
    expect([...arranged.values()]).toEqual([strip(0, 5), strip(5, 2.5), strip(7.5, 2.5), strip(0, 10)]);
    expect(automaticBedLayouts(plans.reverse(), [bed])).toEqual(arranged);
    expect(plans.reverse()).toEqual(original);
  });

  it('keeps explicit footprints and stems fixed and ignores canopy diameter', () => {
    const fixed = plan(3, 1, { layout: { kind: 'rows', x_m: 0, y_m: 3, width_m: 1, length_m: 1 } });
    const stem = plan(4, 0, { placement_mode: 'individual_bed', individual_positions: [{ id: 's', x_m: 0.3, y_m: 1 }],
      estimated_canopy_diameter_m: 10 });
    const arranged = automaticBedLayouts([plan(1, 3), fixed, stem, plan(9, 1, { row_count: 2 })], [bed]);
    expect([...arranged]).toEqual([[1, strip(4, 2.5)]]);
  });

  it('distinguishes capacity from fragmented space and incomplete geometry, dates or area (#2313)', () => {
    const fixed = plan(2, 1, { layout: { kind: 'area', x_m: 0, y_m: 4, width_m: 1, length_m: 1 } });
    expect(automaticBedLayouts([fixed, plan(1, 7)], [bed]).get(1)).toEqual({ reason: 'fragmented' });
    expect(automaticBedLayouts([fixed, plan(1, 12)], [bed]).get(1)).toEqual({ reason: 'capacity' });
    expect(automaticBedLayouts([plan(1, 1)], [{ ...bed, width_m: null }]).get(1)).toEqual({ reason: 'missing' });
    expect(automaticBedLayouts([plan(1, 1)], [{ ...bed, geometry: { reference: true } as Bed['geometry'] }]).get(1))
      .toEqual({ reason: 'missing' });
    expect(automaticBedLayouts([plan(1, 1, { bed_layout_period: null })], [bed]).get(1)).toEqual({ reason: 'missing' });
    expect(automaticBedLayouts([plan(1, 0, { area_usage_sqm: null })], [bed]).get(1)).toEqual({ reason: 'missing' });
    expect(automaticBedLayouts([plan(1, 1)], [bed]).get(1)).toEqual(strip(0, 0.833333333));
  });

  it('counts only firm stages and never stems as exclusive area (#2313)', () => {
    const harvest = plan(1, 12, { bed_layout_period: { start: '2026-04-01', end: '2026-05-14', occupied_end: '2026-06-30' } });
    const follow = plan(2, 12, { bed_layout_period: { start: '2026-05-15', end: '2026-07-30' } });
    expect([...automaticBedLayouts([harvest, follow], [bed]).values()]).toEqual([strip(0, 10), strip(0, 10)]);
    const stems = plan(3, 12, { placement_mode: 'individual_bed', individual_positions: [{ id: 's', x_m: 0.3, y_m: 9.5 }] });
    expect(automaticBedLayouts([plan(4, 6), stems], [bed]).get(4)).toEqual(strip(0, 5));
  });

  it('uses the recorded bed area as capacity', () => {
    expect(automaticBedLayouts([plan(1, 6)], [{ ...bed, area_sqm: 5 }]).get(1)).toEqual({ reason: 'capacity' });
  });

  it('arranges plans that fill a bed whose stored metric area rounded down (#3405)', () => {
    const squareBed: Bed = { ...bed, width_m: 1.2, length_m: 1.2, area_sqm: 1.4 };
    expect(automaticBedLayouts([plan(1, 1.44)], [squareBed]).get(1)).toEqual({
      layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 1.2, length_m: 1.2 },
    });
    expect(automaticBedLayouts([plan(1, 1.45)], [squareBed]).get(1)).toEqual({ reason: 'capacity' });

    const longBed: Bed = { ...bed, width_m: 0.75, length_m: 18.3, area_sqm: 13.7 };
    expect(automaticBedLayouts([plan(1, 13.73)], [longBed]).get(1)).toEqual({
      layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 0.75, length_m: 18.3 },
    });
    expect(automaticBedLayouts([plan(1, 6.87), plan(2, 6.86)], [longBed])).toEqual(new Map([
      [1, { layout: { kind: 'area', x_m: 0, y_m: 0, width_m: 0.75, length_m: 9.16 } }],
      [2, { layout: { kind: 'area', x_m: 0, y_m: 9.16, width_m: 0.75, length_m: 9.14 } }],
    ]));
    expect(automaticBedLayouts([plan(1, 13.74)], [longBed]).get(1)).toEqual({ reason: 'capacity' });
  });
});
