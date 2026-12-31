import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Bed, PlantingPlan } from '../api/types';
import { indexBedCultivations, projectBedCultivation, type CropReference } from '../pages/graphicalCultivation';
import { useBedCapacityNotices } from '../pages/useBedCapacityNotices';
import { bedCapacitySummary, capacityWindow, firmAreaExceeded, firmAreaShortage } from '../planting-plans/bedCapacityStatus';
import { shiftedOccupancyPlan } from '../planting-plans/calendarMoveCapacity';

const bed: Bed = { id: 8, name: 'Overfull bed', field: 1, width_m: 1.2, length_m: 5, area_sqm: 6 };
const plan = (id: number, area: number | null, period: NonNullable<PlantingPlan['bed_layout_period']>,
  changes?: Partial<PlantingPlan>): PlantingPlan => ({
  id, crop: 1, bed: bed.id!, planting_date: period.start, area_usage_sqm: area, bed_layout_period: period, ...changes,
});
const may = { start: '2026-05-01', end: '2026-05-31' };

describe('bed capacity status (#2313)', () => {
  it('reports a genuine firm excess with its dates and amounts', () => {
    const plans = [
      plan(1, 4, { start: '2026-05-01', end: '2026-06-15' }),
      plan(2, 4, { start: '2026-05-10', end: '2026-07-01' }),
    ];
    expect(bedCapacitySummary(plans, bed, may)).toEqual({ kind: 'overAllocated', excess: {
      start: '2026-05-10', end: '2026-06-15', requiredSqm: 8, availableSqm: 6, excessSqm: 2,
    } });
  });

  it('treats a follow-up in the soft harvest stage as permitted succession, not an error', () => {
    const plans = [
      plan(1, 6, { start: '2026-03-01', end: '2026-05-09', occupied_end: '2026-05-31' }),
      plan(2, 6, { start: '2026-05-10', end: '2026-07-31' }),
    ];
    expect(bedCapacitySummary(plans, bed, may)).toEqual({ kind: 'succession', excess: {
      start: '2026-05-10', end: '2026-05-31', requiredSqm: 12, availableSqm: 6, excessSqm: 6,
    } });
    expect(firmAreaExceeded(plans, 6, { start: '2026-03-01', end: '2026-07-31' })).toBe(false);
  });

  it('accepts an exact fit and inclusive hand-over on consecutive days', () => {
    const plans = [
      plan(1, 3, { start: '2026-05-01', end: '2026-05-31' }),
      plan(2, 3, { start: '2026-05-01', end: '2026-05-15' }),
      plan(3, 3, { start: '2026-05-16', end: '2026-05-31' }),
    ];
    expect(bedCapacitySummary(plans, bed, may)).toBeNull();
    expect(bedCapacitySummary([...plans, plan(4, 0.01, { start: '2026-05-15', end: '2026-05-15' })], bed, may))
      .toMatchObject({ kind: 'overAllocated', excess: { start: '2026-05-15', end: '2026-05-15' } });
  });

  it('fills a bed of 250 ft² with five plans of 50 ft² (#3231)', () => {
    const footBed: Bed = { ...bed, length_m: 30.48, width_m: 0.762, area_sqm: 23.22576 };
    const plans = [1, 2, 3, 4, 5].map(id => plan(id, 4.645152, may));
    expect(bedCapacitySummary(plans, footBed, may)).toBeNull();
    expect(firmAreaShortage(plans, footBed, 5)).toBeNull();
    // One more square foot is too much.
    expect(bedCapacitySummary([...plans, plan(6, 0.09290304, may)], footBed, may))
      .toMatchObject({ kind: 'overAllocated', excess: { requiredSqm: 23.31866304, availableSqm: 23.22576 } });
  });

  it('accepts a plan that was rounded up to the area of a metric bed', () => {
    expect(bedCapacitySummary([plan(1, 3.34, may)], { ...bed, area_sqm: 3.336 }, may)).toBeNull();
  });

  it('uses side precision when a metric bed area rounded down, matching the server (#3405)', () => {
    const cases: Array<[number, number | null, number | null, number]> = [
      [1.4, 1.2, 1.2, 1.44],
      [0.9, 1.25, 0.75, 0.94],
      [13.7, 18.3, 0.75, 13.73],
      [14.0, 18.7, 0.75, 14.03],
      [14.3, 19.1, 0.75, 14.33],
      [1.4, 2.9, 0.5, 1.45],
      [2.9, 1.2, 2.4, 2.9],
      [13.9, 18.5, 0.75, 13.9],
      [12.0, 1.2, 10.0, 12.0],
      [10.0, null, null, 10.0],
      [23.22576, 30.48, 0.762, 23.22576],
      [5.0, 10.0, 1.0, 5.0],
    ];
    for (const [stored, length, width, expected] of cases) {
      const candidate: Bed = { ...bed, area_sqm: stored, length_m: length, width_m: width };
      expect(bedCapacitySummary([plan(1, expected, may)], candidate, may)).toBeNull();
      expect(firmAreaShortage([plan(1, expected, may)], candidate, 1)).toBeNull();
      const over = Number((expected + 0.01).toFixed(10));
      expect(bedCapacitySummary([plan(1, over, may)], candidate, may)).toMatchObject({
        kind: 'overAllocated',
        excess: { requiredSqm: over, availableSqm: expected, excessSqm: 0.01 },
      });
      expect(firmAreaShortage([plan(1, over, may)], candidate, 1)).toBe(0.01);
    }
  });

  it('never counts unknown areas or stems as zero-risk proof or as claimed ground', () => {
    const stems = plan(3, 9, { start: '2026-05-01', end: '2026-05-31' }, { placement_mode: 'individual_bed' });
    const unknown = plan(4, null, { start: '2026-05-01', end: '2026-05-31' });
    expect(bedCapacitySummary([plan(1, 5, may), stems, unknown], bed, may)).toBeNull();
    expect(bedCapacitySummary([plan(1, 5, may), plan(2, 2, may), stems, unknown], bed, may))
      .toMatchObject({ kind: 'overAllocated', excess: { requiredSqm: 7, excessSqm: 1 } });
  });

  it('counts a plan listed twice once and ignores other beds and plans without a period', () => {
    const own = plan(1, 4, may);
    const elsewhere = plan(2, 4, may, { bed: 99 });
    const undated = plan(3, 4, may, { bed_layout_period: null });
    expect(bedCapacitySummary([own, own, elsewhere, undated], bed, may)).toBeNull();
  });

  it('limits the check to the window and the dates of the recorded size', () => {
    const plans = [plan(1, 4, { start: '2026-07-01', end: '2026-07-31' }), plan(2, 4, { start: '2026-07-01', end: '2026-07-31' })];
    expect(bedCapacitySummary(plans, bed, may)).toBeNull();
    const shown = plan(5, 1, { start: '2026-05-01', end: '2026-07-10' });
    expect(capacityWindow(may, [shown])).toEqual({ start: '2026-05-01', end: '2026-07-10' });
    expect(bedCapacitySummary([...plans, shown], bed, capacityWindow(may, [shown]))).toMatchObject({ kind: 'overAllocated' });
    const resized = { ...bed, geometry: { effective_from: '2026-01-01', next_effective_from: '2026-07-01', status: 'active', reference: false } as Bed['geometry'] };
    expect(bedCapacitySummary([...plans, shown], resized, { start: '2026-05-01', end: '2026-07-31' })).toBeNull();
    expect(bedCapacitySummary(plans, { ...bed, geometry: { reference: true } as Bed['geometry'] }, { start: '2026-07-01', end: '2026-07-31' })).toBeNull();
  });
});

describe('bed capacity notices (#2313)', () => {
  const season = { start_date: '2026-01-01', end_date: '2026-12-31' };
  const date = (value: string): CropReference => ({ kind: 'date', date: value, today: false });
  const entries = (plans: PlantingPlan[], reference: CropReference, targetBed: Bed = bed) =>
    new Map([[targetBed.id!, projectBedCultivation(indexBedCultivations(plans).get(targetBed.id!) ?? [], reference, season)]]);
  const notices = (plans: PlantingPlan[], reference: CropReference, enabled = true, targetBed: Bed = bed) => renderHook(() => useBedCapacityNotices({
    plans, beds: [targetBed], shown: entries(plans, reference, targetBed), reference, season, enabled,
  })).result.current;
  const firm = [
    plan(1, 4, { start: '2026-05-01', end: '2026-06-15' }, { harvest_date: '2026-06-01', harvest_end_date: '2026-06-30' }),
    plan(2, 4, { start: '2026-05-10', end: '2026-07-01' }, { harvest_date: '2026-06-20', harvest_end_date: '2026-07-10' }),
  ];

  it('words a firm excess with its dates and amounts in the active language', () => {
    expect(notices(firm, date('2026-05-20')).get(bed.id!)).toEqual({
      kind: 'overAllocated',
      text: 'Beet überbelegt (10.5.2026 bis 15.6.2026): 8 m² geplant, 6 m² verfügbar, 2 m² zu viel.',
    });
  });

  it('stays silent on exact fills and reports coherent numbers when 0.01 m² over (#3405)', () => {
    const squareBed: Bed = { ...bed, width_m: 1.2, length_m: 1.2, area_sqm: 1.4 };
    const longBed: Bed = { ...bed, width_m: 0.75, length_m: 18.3, area_sqm: 13.7 };
    const exactSquare = [plan(1, 1.44, may, { harvest_date: '2026-05-20', harvest_end_date: '2026-05-31' })];
    const exactLong = [plan(2, 13.73, may, { harvest_date: '2026-05-20', harvest_end_date: '2026-05-31' })];
    expect(notices(exactSquare, date('2026-05-15'), true, squareBed).size).toBe(0);
    expect(notices(exactLong, date('2026-05-15'), true, longBed).size).toBe(0);

    const overSquare = [plan(3, 1.45, may, { harvest_date: '2026-05-20', harvest_end_date: '2026-05-31' })];
    expect(notices(overSquare, date('2026-05-15'), true, squareBed).get(squareBed.id!)).toEqual({
      kind: 'overAllocated',
      text: 'Beet überbelegt (1.5.2026 bis 31.5.2026): 1,45 m² geplant, 1,44 m² verfügbar, 0,01 m² zu viel.',
    });

    const overLong = [plan(4, 13.74, may, { harvest_date: '2026-05-20', harvest_end_date: '2026-05-31' })];
    expect(notices(overLong, date('2026-05-15'), true, longBed).get(longBed.id!)).toEqual({
      kind: 'overAllocated',
      text: 'Beet überbelegt (1.5.2026 bis 31.5.2026): 13,74 m² geplant, 13,73 m² verfügbar, 0,01 m² zu viel.',
    });
  });

  it('extends a date to the shown plantings, ignores later dates and stays silent outside crop modes', () => {
    expect(notices(firm, date('2026-05-05')).get(bed.id!)?.kind).toBe('overAllocated');
    expect(notices(firm, date('2026-08-01')).size).toBe(0);
    expect(notices(firm, date('2026-05-20'), false).size).toBe(0);
  });
});

describe('calendar move shortage (#1519)', () => {
  const bed30: Bed = { id: 8, name: 'Bed 30', field: 1, area_sqm: 30 };

  it('reports the shortage at the tightest day of the moved firm stage, excluding the plan itself', () => {
    const plans = [
      plan(1, 20, { start: '2026-04-10', end: '2026-06-02', occupied_end: '2026-06-09' }),
      plan(2, 12, { start: '2026-03-20', end: '2026-05-12' }),
      plan(3, 6, { start: '2026-05-20', end: '2026-07-01' }),
      plan(4, 6, { start: '2026-03-20', end: '2026-04-05' }),
    ];
    expect(firmAreaShortage(plans, bed30, 1)).toBe(2);
    expect(firmAreaShortage([plans[0], plans[2], plans[3]], bed30, 1)).toBeNull();
  });

  it('fits exactly, follows a soft harvest stage and counts a listed plan once', () => {
    const neighbour = plan(2, 10, { start: '2026-03-01', end: '2026-04-09', occupied_end: '2026-04-30' });
    const moved = plan(1, 20, { start: '2026-04-01', end: '2026-05-01' });
    expect(firmAreaShortage([moved, neighbour, neighbour], bed30, 1)).toBeNull();
    const following = plan(3, 30, { start: '2026-03-01', end: '2026-04-09', occupied_end: '2026-04-30' });
    expect(firmAreaShortage([plan(1, 30, { start: '2026-04-10', end: '2026-05-01' }), following], bed30, 1)).toBeNull();
  });

  it('claims nothing for unknown areas, individual plants or a bed without a size', () => {
    const neighbour = plan(2, 30, { start: '2026-04-01', end: '2026-05-01' });
    expect(firmAreaShortage([plan(1, null, { start: '2026-04-01', end: '2026-05-01' }), neighbour], bed30, 1)).toBeNull();
    expect(firmAreaShortage([plan(1, 5, { start: '2026-04-01', end: '2026-05-01' }, { placement_mode: 'individual_bed' }), neighbour], bed30, 1)).toBeNull();
    expect(firmAreaShortage([plan(1, 5, { start: '2026-04-01', end: '2026-05-01' }), neighbour], { ...bed30, area_sqm: null }, 1)).toBeNull();
  });

  it('shifts every occupancy date of a moved plan by whole days', () => {
    const shifted = shiftedOccupancyPlan(plan(1, 5, { start: '2026-04-01', end: '2026-04-20', occupied_end: '2026-04-30' }, {
      harvest_date: '2026-04-10', harvest_end_date: '2026-04-30', occupancy_end_date: '2026-04-30',
    }), 3);
    expect(shifted).toMatchObject({
      planting_date: '2026-04-04', harvest_date: '2026-04-13', harvest_end_date: '2026-05-03',
      occupancy_end_date: '2026-05-03',
      bed_layout_period: { start: '2026-04-04', end: '2026-04-23', occupied_end: '2026-05-03' },
    });
  });
});
