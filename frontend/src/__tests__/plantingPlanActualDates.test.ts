import { describe, expect, it } from 'vitest';
import type { Crop, PlantingPlan, Season } from '../api/types';
import {
  actualFieldStartFields, actualFieldStartPayload, displayedPlanDate, displayedPlanDates, getPlanDateReadOnlyReason,
  PLANTING_PLAN_DATE_COLUMNS, getDetailHarvestDates, getHarvestStartLock, getPlanActivityDates, getPlanColumnDates,
  hasInformativeDateComparison, isFutureActualDate, isRecordablePlannedStart, plannedDatesFromColumn,
  planDateDeviation, plantingDateActivity, readPendingActualStart, showsActualOnlyHint, withLinkedHarvestDates,
} from '../planting-plans/plantingPlanActualDates';

const plan: PlantingPlan = {
  crop: 1, bed: 2, planting_date: '2026-04-04', harvest_date: '2026-05-04',
  harvest_end_date: '2026-05-14', actual_harvest_end_date: '2026-05-12',
  cultivation_type: 'pre_cultivation', crop_propagation_duration_days: 21,
  actual_propagation_start_date: '2026-03-14', actual_transplanting_date: '2026-04-06',
};

describe('planting plan date editability', () => {
  const occurrence = {
    year: 2027,
    planned_start_date: '2027-09-01',
    planned_end_date: '2027-10-15',
    actual_start_date: null,
    actual_end_date: null,
  };
  const seasonalHarvest = { periods: [], actual_start_date: null, actual_end_date: null };
  const annual: PlantingPlan = {
    ...plan, actual_propagation_start_date: null, actual_transplanting_date: null, actual_harvest_end_date: null,
  };
  const carriedAnnual = { ...annual, carried_over: true, harvest_actual_occurrences: [{ ...occurrence, year: null }] };
  const perennial = { ...annual, seasonal_harvest: seasonalHarvest, harvest_actual_occurrences: [occurrence] };
  const carriedPerennial = { ...perennial, carried_over: true };
  const nonbearing = { ...carriedPerennial, harvest_actual_occurrences: [] };
  const purchased = { ...annual, cultivation_type: 'purchased_transplant' as const };
  const missingPropagation = { ...annual, crop_propagation_duration_days: null };

  const ownPlanned = [null, null, 'calculated', 'calculated'];
  const ownActual = [null, null, null, null];
  const carriedPlanned = ['originSeason', 'originSeason', 'calculated', 'calculated'];
  const nonbearingPlanned = ['originSeason', 'originSeason', 'noPlannedHarvest', 'noPlannedHarvest'];
  const carriedActual = ['originSeason', 'originSeason', null, null];

  it.each([
    ['own annual', annual, ownPlanned, ownActual],
    ['carried annual', carriedAnnual, carriedPlanned, carriedActual],
    ['own perennial', perennial, ownPlanned, ownActual],
    ['carried perennial', carriedPerennial, carriedPlanned, carriedActual],
    ['nonbearing perennial', nonbearing, nonbearingPlanned, ['originSeason', 'originSeason', 'noHarvestOccurrence', 'noHarvestOccurrence']],
    ['purchased plants', purchased, ['noOwnPropagation', ...ownPlanned.slice(1)], ['noOwnPropagation', ...ownActual.slice(1)]],
    ['missing propagation duration', missingPropagation, ['missingPropagationDuration', ...ownPlanned.slice(1)], ownActual],
  ])('resolves every field in each mode for %s', (_label, row, planned, actual) => {
    const reasons = (mode: 'planned' | 'actual' | 'combined') =>
      PLANTING_PLAN_DATE_COLUMNS.map(field => getPlanDateReadOnlyReason(row, field, mode, true));
    expect(reasons('planned')).toEqual(planned);
    expect(reasons('actual')).toEqual(actual);
    expect(reasons('combined')).toEqual(actual);
  });

  it('returns noPlannedHarvest instead of calculated when a harvest field has no planned date (#2770)', () => {
    const historyRow: PlantingPlan = {
      ...annual, planting_date: null, harvest_date: null, harvest_end_date: null, actual_transplanting_date: '2026-03-20',
    };
    const missingEndOnly: PlantingPlan = { ...annual, harvest_end_date: null };
    expect(getPlanDateReadOnlyReason(historyRow, 'harvest_date', 'planned', true)).toBe('noPlannedHarvest');
    expect(getPlanDateReadOnlyReason(historyRow, 'harvest_end_date', 'planned', true)).toBe('noPlannedHarvest');
    expect(getPlanDateReadOnlyReason(missingEndOnly, 'harvest_date', 'planned', true)).toBe('calculated');
    expect(getPlanDateReadOnlyReason(missingEndOnly, 'harvest_end_date', 'planned', true)).toBe('noPlannedHarvest');
    expect(getPlanDateReadOnlyReason({ ...historyRow, isNew: true }, 'harvest_date', 'planned', true)).toBe('noPlannedHarvest');
  });

  it('requires an active season for occurrence edits', () => {
    expect(getPlanDateReadOnlyReason(carriedPerennial, 'harvest_end_date', 'combined', false)).toBe('noHarvestOccurrence');
  });

  it('keeps new rows on planned controls in Planned mode', () => {
    expect(getPlanDateReadOnlyReason({ ...annual, isNew: true }, 'harvest_date', 'planned', true)).toBe('calculated');
    expect(getPlanDateReadOnlyReason({ ...annual, isNew: true }, 'planting_date', 'planned', true)).toBeNull();
    expect(getPlanDateReadOnlyReason({ ...missingPropagation, isNew: true }, 'sowing_date', 'planned', true))
      .toBe('missingPropagationDuration');
  });

  it('lets a new row record only its actual field start in Actual and Combined mode (#2371)', () => {
    for (const mode of ['actual', 'combined'] as const) {
      expect(getPlanDateReadOnlyReason({ ...annual, isNew: true }, 'planting_date', mode, true)).toBeNull();
      expect(getPlanDateReadOnlyReason({ ...annual, isNew: true }, 'harvest_date', mode, true)).toBe('afterSaving');
      expect(getPlanDateReadOnlyReason({ ...missingPropagation, isNew: true }, 'sowing_date', mode, true))
        .toBe('afterSaving');
    }
    expect(getPlanDateReadOnlyReason({ ...annual, isNew: true, cultivation_type: 'purchased_transplant' },
      'sowing_date', 'actual', true)).toBe('noOwnPropagation');
  });
});

describe('planting-plan dates', () => {
  it('displays only dates from the chosen mode and falls back to plan only in Combined', () => {
    const dates = getPlanColumnDates(plan, 'planting_date');
    expect(displayedPlanDate(dates, 'planned')).toBe('2026-04-04');
    expect(displayedPlanDate(dates, 'actual')).toBe('2026-04-06');
    expect(displayedPlanDate(dates, 'combined')).toBe('2026-04-06');

    const cleared = getPlanColumnDates({ ...plan, actual_transplanting_date: null }, 'planting_date');
    expect(displayedPlanDate(cleared, 'actual')).toBeNull();
    expect(displayedPlanDate(cleared, 'combined')).toBe('2026-04-04');
  });

  it('relates the sowing column to propagation for home-raised plants and sowing for direct planting', () => {
    expect(getPlanColumnDates(plan, 'sowing_date')).toEqual({
      activity: 'propagation', planned: '2026-03-14', actual: '2026-03-14',
    });
    const direct = { ...plan, cultivation_type: 'direct_sowing' as const, actual_sowing_date: '2026-04-02' };
    expect(getPlanColumnDates(direct, 'planting_date')).toEqual({
      activity: 'sowing', planned: '2026-04-04', actual: '2026-04-02',
    });
    expect(getPlanActivityDates(direct).find(date => date.activity === 'transplanting')?.planned).toBeNull();
  });

  it('keeps the calculated succession boundary separate from recorded harvest end', () => {
    const harvestEnd = getPlanActivityDates(plan).find(date => date.activity === 'harvestEnd');
    expect(harvestEnd).toEqual({ activity: 'harvestEnd', planned: '2026-05-14', actual: null });
    expect(getPlanColumnDates({ ...plan, recorded_harvest_end_date: '2026-05-16' }, 'harvest_end_date').actual)
      .toBe('2026-05-16');
  });

  it('uses each clipped perennial period and only the season’s own actual dates', () => {
    const recurring = {
      ...plan,
      actual_harvest_start_date: '2026-05-04',
      recorded_harvest_end_date: '2026-05-12',
      seasonal_harvest: {
        periods: [
          { start_date: '2027-01-01', end_date: '2027-01-10' },
          { start_date: '2027-12-20', end_date: '2027-12-31' },
        ],
        actual_start_date: '2027-01-03',
        actual_end_date: null,
      },
    };
    const start = getPlanColumnDates(recurring, 'harvest_date');
    const end = getPlanColumnDates(recurring, 'harvest_end_date');
    expect(displayedPlanDates(start, 'planned')).toEqual(['2027-01-01', '2027-12-20']);
    expect(displayedPlanDates(start, 'actual')).toEqual(['2027-01-03']);
    expect(displayedPlanDates(start, 'combined')).toEqual(['2027-01-03']);
    expect(displayedPlanDates(end, 'combined')).toEqual(['2027-01-10', '2027-12-31']);
    expect(displayedPlanDates(end, 'actual')).toEqual([]);
    expect(planDateDeviation(start)).toBeNull();
    expect(getPlanColumnDates(recurring, 'planting_date')).toEqual(getPlanColumnDates(plan, 'planting_date'));
  });

  it('shows no harvest dates for a nonbearing season and preserves one-off plans', () => {
    const nonbearing = {
      ...plan,
      seasonal_harvest: { periods: [], actual_start_date: null, actual_end_date: null },
    };
    expect(displayedPlanDates(getPlanColumnDates(nonbearing, 'harvest_date'), 'combined')).toEqual([]);
    expect(displayedPlanDates(getPlanColumnDates(nonbearing, 'harvest_end_date'), 'planned')).toEqual([]);
    expect(displayedPlanDates(getPlanColumnDates({ ...plan, seasonal_harvest: null }, 'harvest_date'), 'combined'))
      .toEqual(['2026-05-04']);
  });

  it('shows the selected part of a one-off harvest and includes actual dates on the boundaries', () => {
    const season: Season = {
      id: 3, project: 1, start_date: '2026-09-01', end_date: '2027-08-31', custom_label: '',
      label: '26/27', computed_label: '26/27', planting_plan_count: 0, created_at: '', updated_at: '',
    };
    expect(getDetailHarvestDates({
      ...plan, harvest_date: '2026-08-28', harvest_end_date: '2026-09-05',
      actual_harvest_start_date: '2026-09-01', recorded_harvest_end_date: '2027-08-31',
    }, season)).toEqual([
      { activity: 'harvestStart', planned: '2026-09-01', actual: '2026-09-01' },
      { activity: 'harvestEnd', planned: '2026-09-05', actual: '2027-08-31' },
    ]);
    expect(getDetailHarvestDates({
      ...plan, actual_harvest_start_date: '2026-08-31', recorded_harvest_end_date: '2027-09-01',
    }, season)).toEqual([
      { activity: 'harvestStart', planned: null, actual: null },
      { activity: 'harvestEnd', planned: null, actual: null },
    ]);
  });

  it('displays copied supplemental activities and leaves their new actual dates empty', () => {
    const copied: PlantingPlan = {
      crop: 1, bed: 2, cultivation_type: 'pre_cultivation',
      planting_date: '2027-04-07', crop_propagation_duration_days: 21,
      planned_propagation_start_date: '2027-03-12', planned_sowing_date: '2027-03-13',
    };
    expect(getPlanColumnDates(copied, 'sowing_date')).toEqual({
      activity: 'propagation', planned: '2027-03-12', actual: null,
    });
    const activities = getPlanActivityDates(copied);
    expect(activities.find(date => date.activity === 'sowing')).toEqual({
      activity: 'sowing', planned: '2027-03-13', actual: null,
    });
    expect(activities.find(date => date.activity === 'transplanting')).toEqual({
      activity: 'transplanting', planned: '2027-04-07', actual: null,
    });
  });

  it('compares calendar days across daylight-saving changes with a signed difference', () => {
    expect(planDateDeviation({ activity: 'sowing', planned: '2026-03-28', actual: '2026-03-30' })).toBe(2);
    expect(planDateDeviation({ activity: 'sowing', planned: '2026-03-30', actual: '2026-03-28' })).toBe(-2);
    expect(planDateDeviation({ activity: 'sowing', planned: '2026-03-30', actual: '2026-03-30' })).toBe(0);
    expect(planDateDeviation({ activity: 'sowing', planned: '2026-03-30', actual: null })).toBeNull();
  });
});

describe('operational harvest estimate (#2371)', () => {
  const later: PlantingPlan = {
    ...plan, actual_harvest_end_date: null,
    operational_harvest_start_date: '2026-05-06', operational_harvest_end_date: '2026-05-16',
  };

  it('shows the estimate only in Combined mode and never as an actual date', () => {
    const start = getPlanColumnDates(later, 'harvest_date');

    expect(start).toMatchObject({ planned: '2026-05-04', actual: null, estimate: '2026-05-06' });
    expect(displayedPlanDate(start, 'planned')).toBe('2026-05-04');
    expect(displayedPlanDate(start, 'actual')).toBeNull();
    expect(displayedPlanDate(start, 'combined')).toBe('2026-05-06');
  });

  it('prefers a recorded harvest and omits an estimate equal to the plan', () => {
    expect(getPlanColumnDates({ ...later, actual_harvest_start_date: '2026-05-08' }, 'harvest_date').estimate)
      .toBeUndefined();
    expect(getPlanColumnDates({ ...later, operational_harvest_start_date: '2026-05-04' }, 'harvest_date').estimate)
      .toBeUndefined();
  });

  it('derives the single recorded basis for expected harvest dates (#2770)', () => {
    expect(getPlanColumnDates(later, 'harvest_date').estimateBasis).toEqual({
      activity: 'transplanting', date: '2026-04-06',
    });
    expect(getPlanColumnDates(later, 'harvest_end_date').estimateBasis).toEqual({
      activity: 'transplanting', date: '2026-04-06',
    });

    const directHistory: PlantingPlan = {
      crop: 1, bed: 2, cultivation_type: 'direct_sowing',
      planting_date: null, harvest_date: null, harvest_end_date: null,
      actual_sowing_date: '2026-07-01',
      operational_harvest_start_date: '2026-10-09', operational_harvest_end_date: '2026-10-23',
    };
    expect(getPlanColumnDates(directHistory, 'harvest_date').estimateBasis).toEqual({
      activity: 'sowing', date: '2026-07-01',
    });
    expect(getPlanColumnDates(directHistory, 'harvest_end_date').estimateBasis).toEqual({
      activity: 'sowing', date: '2026-07-01',
    });

    const purchasedHistory: PlantingPlan = {
      ...directHistory, cultivation_type: 'purchased_transplant',
      actual_sowing_date: null, actual_transplanting_date: '2026-03-20',
    };
    expect(getPlanColumnDates(purchasedHistory, 'harvest_date').estimateBasis).toEqual({
      activity: 'transplanting', date: '2026-03-20',
    });

    const fromHarvestStart: PlantingPlan = {
      ...later, actual_transplanting_date: null, actual_harvest_start_date: '2026-05-08',
      operational_harvest_start_date: '2026-05-08', operational_harvest_end_date: '2026-05-18',
    };
    expect(getPlanColumnDates(fromHarvestStart, 'harvest_end_date').estimateBasis).toEqual({
      activity: 'harvestStart', date: '2026-05-08',
    });

    const historyFromHarvestStart: PlantingPlan = {
      ...purchasedHistory, actual_harvest_start_date: '2026-05-25',
      operational_harvest_start_date: '2026-05-25', operational_harvest_end_date: '2026-06-08',
    };
    expect(getPlanColumnDates(historyFromHarvestStart, 'harvest_end_date').estimateBasis).toEqual({
      activity: 'harvestStart', date: '2026-05-25',
    });
  });

  it('omits estimateBasis when no single recorded date explains the expected date (#2770)', () => {
    // Expected harvest start capped by a recorded harvest end (with or without transplanting shift).
    const cappedWithoutShift: PlantingPlan = {
      ...later, actual_transplanting_date: null,
      recorded_harvest_end_date: '2026-04-28', operational_harvest_start_date: '2026-04-28',
    };
    expect(getPlanColumnDates(cappedWithoutShift, 'harvest_date').estimateBasis).toBeUndefined();

    const cappedWithShift: PlantingPlan = {
      ...later,
      recorded_harvest_end_date: '2026-05-01', operational_harvest_start_date: '2026-05-01',
    };
    expect(getPlanColumnDates(cappedWithShift, 'harvest_date').estimateBasis).toBeUndefined();

    // Recorded harvest end after the expected start does not cap it: basis stays transplanting.
    const uncappedWithRecordedEnd: PlantingPlan = {
      ...later,
      recorded_harvest_end_date: '2026-05-20', operational_harvest_start_date: '2026-05-06',
    };
    expect(getPlanColumnDates(uncappedWithRecordedEnd, 'harvest_date').estimateBasis).toEqual({
      activity: 'transplanting', date: '2026-04-06',
    });

    // Nursery sowing alone is not a field start for pre_cultivation.
    const nurseryOnly: PlantingPlan = {
      ...later, actual_transplanting_date: null, actual_sowing_date: '2026-03-10',
    };
    expect(getPlanColumnDates(nurseryOnly, 'harvest_date').estimateBasis).toBeUndefined();

    // Explicit harvest_end_date without harvest_date is not shifted from actual_harvest_start_date.
    const noPlannedStartHarvest: PlantingPlan = {
      ...later, harvest_date: null, actual_harvest_start_date: '2026-05-08',
      operational_harvest_end_date: '2026-05-18',
    };
    expect(getPlanColumnDates(noPlannedStartHarvest, 'harvest_end_date').estimateBasis).toBeUndefined();
  });
});

describe('actualFieldStartPayload (#2371)', () => {
  it('saves a new row\'s field start as the date of its establishment activity', () => {
    const draft = { ...plan, actual_transplanting_date: null, actual_field_start_draft: '2026-04-09' };

    expect(actualFieldStartPayload(draft)).toEqual({ actual_transplanting_date: '2026-04-09' });
    expect(actualFieldStartPayload({ ...draft, cultivation_type: 'purchased_transplant' }))
      .toEqual({ actual_transplanting_date: '2026-04-09' });
    expect(actualFieldStartPayload({ ...draft, cultivation_type: 'direct_sowing' }))
      .toEqual({ actual_sowing_date: '2026-04-09' });
    expect(actualFieldStartPayload({ ...draft, actual_field_start_draft: null })).toEqual({});
  });
});

describe('hasInformativeDateComparison (#2373)', () => {
  const sowing = (planned: string | null, actual: string | null, extra = {}) => ({ activity: 'sowing' as const, planned, actual, ...extra });

  it.each([
    ['a plan without a recorded date', sowing('2026-03-30', null), false, false],
    ['equal planned and recorded dates', sowing('2026-03-30', '2026-03-30'), false, false],
    ['a recorded date that differs from the plan', sowing('2026-03-28', '2026-03-30'), true, true],
    ['a recorded date without a plan', sowing(null, '2026-03-30'), true, false],
    ['a recorded date against several planned dates', sowing(null, '2026-03-30', { plannedDates: ['2026-03-28', '2026-04-11'] }), true, true],
    ['an expected harvest', { activity: 'harvestEnd' as const, planned: '2026-06-01', actual: null, estimate: '2026-06-03' }, true, true],
  ])('treats %s as planned %s / actual %s', (_label, dates, planned, actual) => {
    expect(hasInformativeDateComparison(dates, 'planned')).toBe(planned);
    expect(hasInformativeDateComparison(dates, 'actual')).toBe(actual);
  });
});

describe('showsActualOnlyHint (#2659)', () => {
  const dates = { activity: 'sowing' as const, planned: null, actual: '2026-04-17' };
  const purchased = { ...plan, cultivation_type: 'purchased_transplant' as const };
  const noDuration = { ...plan, crop_propagation_duration_days: null };

  it('hints an actual-only date where the activity applies', () => {
    expect(showsActualOnlyHint(dates, getPlanDateReadOnlyReason(plan, 'sowing_date', 'planned', true))).toBe(true);
    expect(showsActualOnlyHint(dates, 'calculated')).toBe(true);
    expect(showsActualOnlyHint({ ...dates, actual: null }, null)).toBe(false);
    expect(showsActualOnlyHint({ ...dates, planned: '2026-04-01' }, null)).toBe(false);
  });

  it('leaves a not-applicable sowing cell without the hint', () => {
    expect(showsActualOnlyHint(dates, getPlanDateReadOnlyReason(purchased, 'sowing_date', 'planned', true))).toBe(false);
    expect(showsActualOnlyHint(dates, getPlanDateReadOnlyReason(noDuration, 'sowing_date', 'planned', true))).toBe(false);
  });
});

describe('recording a planned start before the season (#2772)', () => {
  const season = '2026-01-01';

  it.each([
    ['before the season and in the past', '2025-12-19', true],
    ['the last day before the season', '2025-12-31', true],
    ['inside the season', '2026-03-01', false],
    ['after the season', '2027-05-01', false],
    ['unset', null, false],
  ])('treats a planned start %s as recordable: %s', (_label, planned, recordable) => {
    expect(isRecordablePlannedStart(planned, season, '2026-12-18')).toBe(recordable);
  });

  it('does not offer a start before the season that is still in the future', () => {
    expect(isRecordablePlannedStart('2025-12-19', '2090-01-01', '2026-12-18')).toBe(true);
    expect(isRecordablePlannedStart('2089-12-19', '2090-01-01', '2026-12-18')).toBe(false);
    expect(isRecordablePlannedStart('2026-12-18', '2027-01-01', '2026-12-18')).toBe(true);
    expect(isRecordablePlannedStart('2026-12-19', '2027-01-01', '2026-12-18')).toBe(false);
  });

  it('needs a season start', () => {
    expect(isRecordablePlannedStart('2025-12-19', null, '2026-12-18')).toBe(false);
  });

  it('records the start under the activity the planting-date column plans', () => {
    const direct = { ...plan, cultivation_type: 'direct_sowing' as const };
    expect(plantingDateActivity(direct)).toBe('sowing');
    expect(plantingDateActivity(plan)).toBe('transplanting');
    expect(actualFieldStartFields(direct, undefined, '2025-12-19')).toEqual({ actual_sowing_date: '2025-12-19' });
    expect(actualFieldStartFields(plan, undefined, '2025-12-19')).toEqual({ actual_transplanting_date: '2025-12-19' });
    expect(actualFieldStartFields(plan, undefined, null)).toEqual({});
  });
});

describe('a future actual date taken over as planned (#3205)', () => {
  const transplant: PlantingPlan = {
    crop: 1, bed: 2, planting_date: '', cultivation_type: 'pre_cultivation', crop_propagation_duration_days: 21,
  };
  const direct: PlantingPlan = { ...transplant, cultivation_type: 'direct_sowing' };

  it('counts only days after the local today', () => {
    expect(isFutureActualDate('2027-01-01', '2026-12-31')).toBe(true);
    expect(isFutureActualDate('2026-12-31', '2026-12-31')).toBe(false);
    expect(isFutureActualDate('2026-12-30', '2026-12-31')).toBe(false);
    expect(isFutureActualDate(null, '2026-12-31')).toBe(false);
  });

  it('links sowing and planting date as the Planned view does', () => {
    expect(plannedDatesFromColumn(transplant, 'planting_date', '2027-04-22'))
      .toEqual({ planting_date: '2027-04-22', sowing_date: '2027-04-01' });
    expect(plannedDatesFromColumn(transplant, 'sowing_date', '2027-04-01'))
      .toEqual({ planting_date: '2027-04-22', sowing_date: '2027-04-01' });
    expect(plannedDatesFromColumn(direct, 'planting_date', '2027-04-22'))
      .toEqual({ planting_date: '2027-04-22', sowing_date: '2027-04-22' });
  });

  it('keeps an explicit propagation start independent of the planting date', () => {
    const explicit = { ...transplant, planned_propagation_start_date: '2027-02-01' };
    expect(plannedDatesFromColumn(explicit, 'planting_date', '2027-04-22')).toEqual({ planting_date: '2027-04-22' });
    expect(plannedDatesFromColumn(explicit, 'sowing_date', '2027-03-01'))
      .toEqual({ sowing_date: '2027-03-01', planned_propagation_start_date: '2027-03-01' });
  });
});

describe('direct sowing: one date, one column (#3208)', () => {
  const direct: PlantingPlan = { crop: 1, bed: 2, planting_date: '2026-04-04', cultivation_type: 'direct_sowing' };
  const reasons = (row: PlantingPlan & { isNew?: boolean }, mode: 'planned' | 'actual' | 'combined', sowingVisible: boolean) => (
    (['sowing_date', 'planting_date'] as const)
      .map(field => getPlanDateReadOnlyReason(row, field, mode, true, undefined, sowingVisible))
  );

  it.each(['planned', 'actual', 'combined'] as const)('locks Planting only beside Sowing in %s', (mode) => {
    expect(reasons(direct, mode, true)).toEqual([null, 'directSowingUnderSowing']);
    expect(reasons(direct, mode, false)).toEqual([null, null]);
    expect(reasons({ ...direct, isNew: true }, mode, true)).toEqual([null, 'directSowingUnderSowing']);
    expect(reasons({ ...direct, isNew: true }, mode, false)).toEqual([null, null]);
  });

  it('keeps naming the originating season of a carried-over plan', () => {
    const carried = { ...direct, carried_over: true };
    expect(reasons(carried, 'planned', true)).toEqual(['originSeason', 'originSeason']);
    expect(reasons(carried, 'actual', true)).toEqual(['originSeason', 'originSeason']);
  });

  it('leaves a row without a cultivation type as it is', () => {
    const untyped = { ...direct, cultivation_type: '' as const, isNew: true };
    expect(reasons(untyped, 'planned', true)).toEqual([null, null]);
    expect(reasons(untyped, 'actual', true)).toEqual(['afterSaving', null]);
  });
});

describe('planning from the harvest start (#3212)', () => {
  const crop = {
    id: 1, name: 'Salat', growth_duration_pre_cultivation_days: 60, harvest_duration_days: 14, propagation_duration_days: 28,
    effective_growing_methods: [{ id: 7, name: 'Lang', growth_duration_days: 90 }],
  } as unknown as Crop;
  const editable: PlantingPlan = {
    crop: 1, cultivation_type: 'pre_cultivation', planting_date: '2026-04-01',
    harvest_date: '2026-05-31', harvest_end_date: '2026-06-14',
  };
  const lockOf = (row: PlantingPlan & { isNew?: boolean }, rowCrop: Crop | undefined = crop) => (
    getPlanDateReadOnlyReason(row, 'harvest_date', 'planned', true, rowCrop)
  );

  it('opens the start, but never the end, of a planned harvest', () => {
    expect(lockOf(editable)).toBeNull();
    expect(lockOf({ ...editable, isNew: true, planting_date: null, harvest_date: null })).toBeNull();
    expect(lockOf({ ...editable, harvest_end_date_is_explicit: true })).toBeNull();
    expect(lockOf({ ...editable, actual_harvest_start_date: '2026-06-02' })).toBeNull();
    expect(getPlanDateReadOnlyReason(editable, 'harvest_end_date', 'planned', true, crop)).toBe('calculated');
  });

  it.each([
    ['no crop yet', { crop: 0 }, undefined, 'noCrop'],
    ['no growth duration', { harvest_date: null }, { ...crop, growth_duration_pre_cultivation_days: null }, 'missingGrowthDuration'],
    ['a fixed harvest date', { harvest_date_is_explicit: true }, crop, 'fixedHarvestDate'],
    ['a recorded propagation', { actual_propagation_start_date: '2026-03-04' }, crop, 'recordedFieldStart'],
    ['a recorded sowing', { actual_sowing_date: '2026-04-01' }, crop, 'recordedFieldStart'],
    ['a recorded planting', { actual_transplanting_date: '2026-04-01' }, crop, 'recordedFieldStart'],
    ['a perennial', { planning_type: 'perennial' }, crop, 'calculated'],
    ['an earlier season', { carried_over: true }, crop, 'calculated'],
  ] as const)('locks the start for %s', (_label, values, rowCrop, reason) => {
    expect(lockOf({ ...editable, ...values }, rowCrop as Crop | undefined)).toBe(reason);
  });

  it("uses the growing method's growth duration and the crop's planning type for a new row", () => {
    const withoutDuration = { ...crop, growth_duration_pre_cultivation_days: null };
    expect(lockOf({ ...editable, growing_method: 7 }, withoutDuration)).toBeNull();
    expect(lockOf({ ...editable, isNew: true }, { ...crop, planning_type: 'perennial' } as Crop)).toBe('calculated');
  });

  it('lets a copy that is not saved yet drop the fixed date of its source', () => {
    expect(getHarvestStartLock({ ...editable, harvest_date_is_explicit: true, isNew: true }, crop)).toBeNull();
  });

  it('moves sowing, planting and harvest start together, without a fixed harvest date', () => {
    expect(plannedDatesFromColumn(editable, 'harvest_date', '2026-08-10', crop))
      .toEqual({ harvest_date: '2026-08-10', planting_date: '2026-06-11', sowing_date: '2026-05-14' });
    expect(plannedDatesFromColumn(editable, 'planting_date', '2026-06-11', crop))
      .toEqual({ harvest_date: '2026-08-10', planting_date: '2026-06-11', sowing_date: '2026-05-14' });
    expect(plannedDatesFromColumn(editable, 'sowing_date', '2026-05-14', crop))
      .toEqual({ harvest_date: '2026-08-10', planting_date: '2026-06-11', sowing_date: '2026-05-14' });
    expect(plannedDatesFromColumn({ ...editable, growing_method: 7 }, 'harvest_date', '2026-08-10', crop))
      .toMatchObject({ planting_date: '2026-05-12' });
  });

  it('leaves a locked harvest start alone when the planting date moves', () => {
    expect(plannedDatesFromColumn({ ...editable, harvest_date_is_explicit: true }, 'planting_date', '2026-06-11', crop))
      .toEqual({ planting_date: '2026-06-11', sowing_date: '2026-05-14' });
  });

  it('derives an unfixed harvest end from a fixed harvest start while editing (#3370)', () => {
    const fixedStart: PlantingPlan = {
      ...editable,
      planting_date: '2026-03-28',
      harvest_date: '2026-06-01',
      harvest_date_is_explicit: true,
      harvest_end_date: '2026-06-05',
      harvest_end_date_is_explicit: false,
    };
    expect(withLinkedHarvestDates(fixedStart, crop)).toMatchObject({
      harvest_date: '2026-06-01',
      harvest_end_date: '2026-06-15',
    });

    const methodCrop = {
      ...crop,
      effective_growing_methods: [{ id: 7, name: 'Lang', growth_duration_days: 90, harvest_duration_days: 30 }],
    } as unknown as Crop;
    expect(withLinkedHarvestDates({ ...fixedStart, growing_method: 7 }, methodCrop)).toMatchObject({
      harvest_date: '2026-06-01',
      harvest_end_date: '2026-07-01',
    });

    // Missing growth duration still derives end from fixed start when harvest duration is known.
    expect(withLinkedHarvestDates(fixedStart, { ...crop, growth_duration_pre_cultivation_days: null } as unknown as Crop))
      .toMatchObject({ harvest_date: '2026-06-01', harvest_end_date: '2026-06-15' });

    // Missing harvest duration yields null end.
    expect(withLinkedHarvestDates(fixedStart, { ...crop, harvest_duration_days: null } as unknown as Crop))
      .toMatchObject({ harvest_date: '2026-06-01', harvest_end_date: null });

    // Explicit harvest end, perennial, carried-over, and unloaded crop keep the stored harvest end.
    expect(withLinkedHarvestDates({ ...fixedStart, harvest_end_date_is_explicit: true }, crop))
      .toMatchObject({ harvest_date: '2026-06-01', harvest_end_date: '2026-06-05' });
    expect(withLinkedHarvestDates({ ...fixedStart, planning_type: 'perennial' }, crop))
      .toMatchObject({ harvest_date: '2026-06-01', harvest_end_date: '2026-06-05' });
    expect(withLinkedHarvestDates({ ...fixedStart, carried_over: true }, crop))
      .toMatchObject({ harvest_date: '2026-06-01', harvest_end_date: '2026-06-05' });
    expect(withLinkedHarvestDates(fixedStart, undefined))
      .toMatchObject({ harvest_date: '2026-06-01', harvest_end_date: '2026-06-05' });

    // A new (duplicated) row drops the source's fixed start and recalculates both from planting date.
    expect(withLinkedHarvestDates({ ...fixedStart, isNew: true }, crop)).toMatchObject({
      harvest_date: '2026-05-27',
      harvest_end_date: '2026-06-10',
    });
  });
});

describe('readPendingActualStart (#3252)', () => {
  const read = (text: string | undefined, key = '7:sowing_date') => (
    readPendingActualStart(new Map([[key, { text }]]), 7, 'de')
  );

  it('reads the date typed in either field-start column of that row', () => {
    expect(read('10.04.2026')).toEqual({ field: 'sowing_date', value: '2026-04-10' });
    expect(read('10.04.2026', '7:planting_date')).toEqual({ field: 'planting_date', value: '2026-04-10' });
    expect(read('10.04.2026', '8:planting_date')).toBeNull();
  });

  it('takes an emptied editor as no date and an untouched suggestion as nothing entered', () => {
    expect(read('')).toEqual({ field: 'sowing_date', value: null });
    expect(read(undefined)).toBeNull();
  });

  it('refuses text that is no date and a date in the future', () => {
    expect(read('31.02.2026')).toEqual({ field: 'sowing_date', value: null, refusal: 'invalid' });
    expect(read('01.01.2999')).toEqual({ field: 'sowing_date', value: '2999-01-01', refusal: 'future' });
  });
});
