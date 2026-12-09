import { describe, expect, it } from 'vitest';
import type { PlantingPlan } from '../api/types';
import {
  hasRecordedFieldStart,
  movedOperationalDates,
  plannedStartDeviation,
  toOperationalPlan,
} from '../planting-plans/operationalDates';

const planned: PlantingPlan = {
  crop: 1, bed: 2, cultivation_type: 'direct_sowing',
  planting_date: '2026-04-04', harvest_date: '2026-06-03', harvest_end_date: '2026-06-13',
  operational_start_date: '2026-04-04',
  operational_harvest_start_date: '2026-06-03', operational_harvest_end_date: '2026-06-13',
};

describe('toOperationalPlan', () => {
  it('moves the bar to the recorded start and keeps the planned start for the marker', () => {
    const later = toOperationalPlan({
      ...planned, actual_sowing_date: '2026-04-14', operational_start_date: '2026-04-14',
      operational_harvest_start_date: '2026-06-13', operational_harvest_end_date: '2026-06-23',
    });

    expect(later).toMatchObject({
      planting_date: '2026-04-14', harvest_date: '2026-06-13', harvest_end_date: '2026-06-23',
      planned_planting_date: '2026-04-04',
    });
    expect(plannedStartDeviation(later)).toBe('2026-04-04');
    expect(hasRecordedFieldStart(later)).toBe(true);
  });

  it('shows an actual-only plan without inventing a planned start', () => {
    const actualOnly = toOperationalPlan({
      ...planned, planting_date: null, harvest_date: null, harvest_end_date: null,
      actual_sowing_date: '2026-04-10', operational_start_date: '2026-04-10',
      operational_harvest_start_date: '2026-06-09', operational_harvest_end_date: '2026-06-19',
    });

    expect(actualOnly.planting_date).toBe('2026-04-10');
    expect(actualOnly.planned_planting_date).toBeNull();
    expect(plannedStartDeviation(actualOnly)).toBeNull();
    expect(hasRecordedFieldStart(actualOnly)).toBe(true);
  });

  it('marks nothing when the plan alone anchors the bar', () => {
    const plan = toOperationalPlan(planned);

    expect(plan.planting_date).toBe('2026-04-04');
    expect(plannedStartDeviation(plan)).toBeNull();
    expect(hasRecordedFieldStart(plan)).toBe(false);
  });

  it('keeps the planned dates of a row the server has not scheduled yet', () => {
    const draft = toOperationalPlan({ ...planned, operational_start_date: undefined });

    expect(draft.planting_date).toBe('2026-04-04');
    expect(draft.harvest_date).toBe('2026-06-03');
  });
});

describe('hasRecordedFieldStart', () => {
  it('locks a start recorded on the planned day, but not a nursery sowing on that day', () => {
    expect(hasRecordedFieldStart({ ...planned, actual_sowing_date: '2026-04-04' })).toBe(true);
    expect(hasRecordedFieldStart({
      ...planned, cultivation_type: 'pre_cultivation', actual_sowing_date: '2026-04-04',
    })).toBe(false);
    expect(hasRecordedFieldStart({
      ...planned, cultivation_type: 'purchased_transplant', actual_transplanting_date: '2026-04-04',
    })).toBe(true);
  });
});

describe('movedOperationalDates', () => {
  const moved = { planting_date: '2026-04-11', harvest_date: '2026-06-10', harvest_end_date: '2026-06-20' };

  it('moves the estimated harvest with the start', () => {
    expect(movedOperationalDates(planned, moved)).toEqual({
      operational_start_date: '2026-04-11',
      operational_harvest_start_date: '2026-06-10',
      operational_harvest_end_date: '2026-06-20',
    });
  });

  it('keeps a recorded one-off harvest where it was recorded', () => {
    expect(movedOperationalDates({ ...planned, actual_harvest_start_date: '2026-06-05' }, moved)).toEqual({
      operational_start_date: '2026-04-11',
      operational_harvest_start_date: '2026-06-03',
      operational_harvest_end_date: '2026-06-13',
    });
  });
});
