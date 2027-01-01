import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import {
  buildOccupancyTooltipDetails,
  clipCarriedOverOccupancyTask,
  clipPerennialOccupancyTask,
  buildFieldOccupancyHierarchy,
  buildFieldOccupancyTaskGroups,
  buildSeedlingTaskGroups,
  buildSeedlingTooltipDetails,
  createGanttTaskLabels,
  formatCropDisplayLabel,
  formatGanttDate,
  getOccupancyCalendarRange,
  getMovedPlanDates,
  getOccupancyTaskPhase,
  getSeedlingCalendarRange,
  getOmittedPropagationPlans,
  getHarvestCutShort,
} from '../pages/ganttChartUtils';
import theme from '../theme';
import type { PlantingPlan } from '../api/types';
import { getGanttPhaseColors } from '../utils/colorContrast';
import { parseIsoDate } from '../utils/isoDate';
import { toOperationalPlan } from '../planting-plans/operationalDates';
import { testMeasurements } from './helpers/measurements';

const locations = [{ id: 1, name: 'Hof' }];
const fields = [{ id: 10, name: 'Nordfeld', location: 1 }];
const beds = [{ id: 100, name: 'Beet A', field: 10 }];
const labels = createGanttTaskLabels(i18n.getFixedT('de'));

describe('getOccupancyTaskPhase', () => {
  it('identifies growth tasks by id suffix', () => {
    expect(getOccupancyTaskPhase({ id: 'plan-1-growth' })).toBe('growth');
  });

  it('identifies harvest tasks by id suffix', () => {
    expect(getOccupancyTaskPhase({ id: 'plan-1-harvest' })).toBe('harvest');
  });
});

describe('getMovedPlanDates', () => {
  const plan = {
    planting_date: '2026-04-01',
    harvest_date: '2026-05-20',
    harvest_end_date: '2026-06-10',
  };

  it('shifts all plan dates by the days the growth bar moved', () => {
    expect(getMovedPlanDates(plan, {
      id: 'plan-1-growth',
      startDate: parseIsoDate('2026-04-11')!,
    })).toEqual({
      planting_date: '2026-04-11',
      harvest_date: '2026-05-30',
      harvest_end_date: '2026-06-20',
    });
  });

  it('shifts all plan dates by the days the harvest bar moved', () => {
    expect(getMovedPlanDates(plan, {
      id: 'plan-1-harvest',
      startDate: parseIsoDate('2026-05-13')!,
    })).toEqual({
      planting_date: '2026-03-25',
      harvest_date: '2026-05-13',
      harvest_end_date: '2026-06-03',
    });
  });

  it('ignores a time-of-day offset below half a day, e.g. a local-midnight drop position', () => {
    const localMidnight = new Date(parseIsoDate('2026-04-11')!.getTime() - 2 * 60 * 60 * 1000);
    expect(getMovedPlanDates(plan, { id: 'plan-1-growth', startDate: localMidnight })?.planting_date)
      .toBe('2026-04-11');
  });

  it('keeps an occupancy bar fixed when an actual planting date anchors the harvest', () => {
    const perennial = {
      planting_date: '2027-09-10', clearing_date: '2028-12-31',
      seasonal_harvest: {
        periods: [{ start_date: '2027-09-01', end_date: '2027-09-05' }],
        planting_recorded: true,
        actual_start_date: null, actual_end_date: null,
      },
    };
    expect(getMovedPlanDates(perennial, {
      id: 'plan-1-occupancy', startDate: parseIsoDate('2027-09-03')!,
    })).toBeNull();
  });

  it('keeps a missing harvest end empty and rejects plans without a schedule', () => {
    expect(getMovedPlanDates(
      { ...plan, harvest_end_date: null },
      { id: 'plan-1-growth', startDate: parseIsoDate('2026-04-02')! },
    )?.harvest_end_date).toBeNull();
    expect(getMovedPlanDates(
      { ...plan, harvest_date: null },
      { id: 'plan-1-growth', startDate: parseIsoDate('2026-04-02')! },
    )).toBeNull();
  });
});

describe('buildOccupancyTooltipDetails', () => {
  const storedTask = {
    startDate: parseIsoDate('2026-04-01')!,
    endDate: parseIsoDate('2026-05-20')!,
    harvestStartDate: parseIsoDate('2026-05-20')!,
    harvestEndDate: parseIsoDate('2026-06-10')!,
  };
  const valueOf = (details: ReturnType<typeof buildOccupancyTooltipDetails>, key: string) => (
    details.find((detail) => detail.labelKey === key)?.value
  );
  const formatted = (iso: string) => formatGanttDate(parseIsoDate(iso)!);

  it('shows the area in the units of the project', () => {
    const task = { ...storedTask, id: 'plan-1-growth', areaUsage: 23.22576 };
    expect(valueOf(buildOccupancyTooltipDetails(task, testMeasurements()), 'areaUsage')).toBe('23,23 m²');
    expect(valueOf(buildOccupancyTooltipDetails(task, testMeasurements('us_customary', 'en-US')), 'areaUsage')).toBe('250 ft²');
  });

  it('describes the plan at its previewed position while the growth bar is dragged', () => {
    const details = buildOccupancyTooltipDetails({
      ...storedTask,
      id: 'plan-1-growth',
      startDate: parseIsoDate('2026-04-11')!,
      endDate: parseIsoDate('2026-05-30')!,
    }, testMeasurements());

    expect(valueOf(details, 'plantingDate')).toBe(formatted('2026-04-11'));
    expect(valueOf(details, 'firstHarvest')).toBe(formatted('2026-05-30'));
    expect(valueOf(details, 'lastHarvest')).toBe(formatted('2026-06-20'));
  });

  it('describes the plan at its previewed position while the harvest bar is dragged', () => {
    const details = buildOccupancyTooltipDetails({
      ...storedTask,
      id: 'plan-1-harvest',
      startDate: parseIsoDate('2026-05-13')!,
      endDate: parseIsoDate('2026-06-03')!,
    }, testMeasurements());

    expect(valueOf(details, 'firstHarvest')).toBe(formatted('2026-05-13'));
    expect(valueOf(details, 'lastHarvest')).toBe(formatted('2026-06-03'));
  });

  it('shows the stored dates when the bar is not moved', () => {
    const details = buildOccupancyTooltipDetails({ ...storedTask, id: 'plan-1-growth' }, testMeasurements());

    expect(valueOf(details, 'firstHarvest')).toBe(formatted('2026-05-20'));
    expect(valueOf(details, 'lastHarvest')).toBe(formatted('2026-06-10'));
    expect(valueOf(details, 'plannedStart')).toBeUndefined();
  });

  it.each([
    ['direct_sowing', 'sowingDate'],
    ['pre_cultivation', 'plantingDate'],
    ['purchased_transplant', 'plantingDate'],
    ['', 'plantingDate'],
  ])('names the start date of a "%s" plan %s, also while its bar is moved (#3356)', (cultivationType, labelKey) => {
    const [task] = buildFieldOccupancyTaskGroups({
      labels, locations, fields, beds, crops: [],
      plantingPlans: [{
        id: 5, crop: 7, crop_name: 'Pastinake', bed: 100, planting_date: '2026-05-10',
        harvest_date: '2026-09-01', harvest_end_date: '2026-10-01',
        cultivation_type: cultivationType as PlantingPlan['cultivation_type'],
      }],
    })[0].tasks;
    const moved = { ...task, startDate: parseIsoDate('2026-05-14')!, endDate: parseIsoDate('2026-09-05')! };

    const start = buildOccupancyTooltipDetails(moved, testMeasurements())[0];
    expect(start).toEqual({ labelKey, value: formatGanttDate(moved.startDate) });
  });

  it('calls the start of a direct-sown perennial a sowing date (#3356)', () => {
    const [task] = buildFieldOccupancyTaskGroups({
      labels, locations, fields, beds, crops: [],
      plantingPlans: [{
        id: 6, crop: 7, crop_name: 'Spargel', bed: 100, planting_date: '2026-05-10',
        clearing_date: '2028-12-31', cultivation_type: 'direct_sowing',
      }],
    })[0].tasks;

    expect(buildOccupancyTooltipDetails(task, testMeasurements())[0].labelKey).toBe('sowingDate');
  });

  it('names the planned start beside a recorded one (#2371)', () => {
    const details = buildOccupancyTooltipDetails({
      ...storedTask,
      id: 'plan-1-growth',
      positionLocked: true,
      marker: { date: parseIsoDate('2026-04-04')!, label: 'Geplanter Beginn: 4.4.2026' },
    }, testMeasurements());

    expect(details.map(detail => detail.labelKey).slice(0, 2)).toEqual(['plantingDate', 'plannedStart']);
    expect(valueOf(details, 'plantingDate')).toBe(formatted('2026-04-01'));
    expect(valueOf(details, 'plannedStart')).toBe('4.4.2026');
    expect(details.find(detail => detail.labelKey === 'plannedStart')?.deviationDays).toBe(-3);
  });
});

describe('getHarvestCutShort', () => {
  const harvestStart = parseIsoDate('2026-05-01')!;
  const harvestEnd = parseIsoDate('2026-07-01')!;

  it('fades the harvest a follow-up crop cuts short and names the actual end', () => {
    const cut = getHarvestCutShort({ actual_harvest_end_date: '2026-06-15' }, harvestStart, harvestEnd);

    expect(cut.actualHarvestEndDate).toEqual(parseIsoDate('2026-06-15'));
    // 16 of the 61 harvest days are cut short.
    expect(cut.fadedTailFraction).toBeCloseTo(16 / 61);
    const details = buildOccupancyTooltipDetails({
      id: 'plan-1-harvest', startDate: harvestStart, endDate: harvestEnd,
      harvestStartDate: harvestStart, harvestEndDate: harvestEnd, ...cut,
    }, testMeasurements());
    expect(details.find((detail) => detail.labelKey === 'actualHarvestEnd')?.value)
      .toBe(formatGanttDate(parseIsoDate('2026-06-15')!));
  });

  it('leaves the bar alone without an overlap or outside the harvest phase', () => {
    expect(getHarvestCutShort({ actual_harvest_end_date: null }, harvestStart, harvestEnd)).toEqual({});
    expect(getHarvestCutShort({ actual_harvest_end_date: '2026-07-01' }, harvestStart, harvestEnd)).toEqual({});
    expect(getHarvestCutShort({ actual_harvest_end_date: '2026-04-01' }, harvestStart, harvestEnd)).toEqual({});
  });
});

describe('clipPerennialOccupancyTask', () => {
  const axis = { start: parseIsoDate('2026-12-01')!, end: parseIsoDate('2027-04-30')! };
  const task = {
    id: 'plan-1-occupancy', name: 'Rhubarb',
    startDate: parseIsoDate('2024-05-01')!, endDate: parseIsoDate('2030-09-30')!,
    plantingAnchor: parseIsoDate('2024-05-01')!, clearingDate: parseIsoDate('2030-09-30')!,
    readOnly: true, useCalendarDateScale: true,
    phaseBands: [{
      startDate: parseIsoDate('2027-03-12')!, endDate: parseIsoDate('2027-04-09')!, color: '#54843a',
    }],
  };

  it('clips at the calendar edges while keeping the source dates and the next year harvest', () => {
    const visible = clipPerennialOccupancyTask(task, axis);
    expect(visible).toMatchObject({
      startDate: axis.start, endDate: axis.end, phaseBands: task.phaseBands,
      plantingAnchor: task.plantingAnchor, clearingDate: task.clearingDate,
    });
  });

  it('keeps a harvest on the last occupied day and excludes days after clearing', () => {
    const clearingDate = parseIsoDate('2027-03-12')!;
    const visible = clipPerennialOccupancyTask({ ...task, endDate: clearingDate, clearingDate }, axis);
    expect(visible?.endDate).toEqual(clearingDate);
    expect(visible?.phaseBands).toEqual([{ ...task.phaseBands[0], endDate: clearingDate }]);
    expect(clipPerennialOccupancyTask({ ...task, endDate: parseIsoDate('2026-11-30')! }, axis)).toBeNull();
  });

  it('keeps legacy occupancy without presenting an old one-time harvest as current', () => {
    const visible = clipPerennialOccupancyTask({
      ...task, phaseBands: undefined, harvestStartDate: parseIsoDate('2025-03-12')!,
      harvestEndDate: parseIsoDate('2025-04-09')!,
    }, axis);
    expect(visible).toMatchObject({ startDate: axis.start, endDate: axis.end });
    expect(visible?.phaseBands).toBeUndefined();
    expect(visible?.harvestStartDate).toBeUndefined();
  });
});

describe('getOccupancyCalendarRange', () => {
  it('spans the earliest planting date and the latest harvest end across all plans', () => {
    const range = getOccupancyCalendarRange([
      { id: 1, bed: 100, planting_date: '2026-04-10', harvest_date: '2026-06-01', harvest_end_date: '2026-06-20' },
      { id: 2, bed: 101, planting_date: '2026-02-15', harvest_date: '2026-05-01' },
      // Reaches past the season end (Dec) into the next year.
      { id: 3, bed: 102, planting_date: '2026-11-20', harvest_date: '2027-01-10', harvest_end_date: '2027-02-05' },
    ]);

    expect(range?.start.toISOString()).toContain('2026-02-15');
    expect(range?.end.toISOString()).toContain('2027-02-05');
  });

  it('falls back to the harvest date when no harvest end date is set', () => {
    const range = getOccupancyCalendarRange([
      { id: 1, bed: 100, planting_date: '2026-04-10', harvest_date: '2026-09-30' },
    ]);

    expect(range?.start.toISOString()).toContain('2026-04-10');
    expect(range?.end.toISOString()).toContain('2026-09-30');
  });

  describe('planned starts of late plans (#3349)', () => {
    const sown = (id: number, planned: string, actual: string, extra: Partial<PlantingPlan> = {}) => toOperationalPlan({
      id, bed: 100, planting_date: planned, operational_start_date: actual,
      operational_harvest_start_date: '2027-06-09', operational_harvest_end_date: '2027-06-29', ...extra,
    } as PlantingPlan);
    const startOf = (...plans: PlantingPlan[]) => getOccupancyCalendarRange(plans, '2027-01-01', '2027-12-31')?.start;

    it('starts at the planned start of a late first plan, where its outline begins', () => {
      expect(startOf(sown(1, '2027-04-01', '2027-05-10'))).toEqual(parseIsoDate('2027-04-01'));
    });

    it('keeps the outline whole next to a plan that starts earlier', () => {
      expect(startOf(sown(1, '2027-03-20', '2027-05-10'), sown(2, '2027-04-01', '2027-04-01')))
        .toEqual(parseIsoDate('2027-03-20'));
    });

    it('ignores the planned start of an early plan, which has no outline', () => {
      expect(startOf(sown(1, '2027-07-01', '2027-05-10'))).toEqual(parseIsoDate('2027-05-10'));
    });

    it('starts no earlier than the season for a bar that is clipped to it', () => {
      expect(startOf(sown(1, '2026-12-20', '2027-01-10', { carried_over: true })))
        .toEqual(parseIsoDate('2027-01-01'));
    });

    it('ignores the planned start of a plan that has no bar', () => {
      const unplaced = sown(1, '2027-02-01', '2027-03-01', { bed: undefined });
      const gone = sown(2, '2026-02-01', '2026-03-01', {
        carried_over: true, operational_harvest_start_date: '2026-06-01', operational_harvest_end_date: '2026-06-30',
      });

      expect(startOf(unplaced, gone, sown(3, '2027-05-10', '2027-05-10'))).toEqual(parseIsoDate('2027-05-10'));
    });
  });

  it('limits the visible perennial occupancy to the selected season', () => {
    const range = getOccupancyCalendarRange([{
      id: 1, crop: 7, bed: 100, planting_date: '2024-04-10', carried_over: true,
      harvest_date: '2025-04-15', harvest_end_date: '2025-05-16', clearing_date: '2030-04-10',
    }], '2026-09-01', '2027-08-31');

    expect(range?.start.toISOString()).toContain('2026-09-01');
    expect(range?.end.toISOString()).toContain('2027-08-31');
    expect(getMovedPlanDates({ planting_date: '2024-04-10', clearing_date: '2030-04-10' }, {
      id: 'plan-1-occupancy', startDate: parseIsoDate('2024-04-13')!,
    })).toMatchObject({ planting_date: '2024-04-13', clearing_date: '2030-04-13' });
  });

  it('starts a planting recorded before its season at the season start (#2700)', () => {
    const perennial = toOperationalPlan({
      id: 1, crop: 7, bed: 100, planting_date: null, cultivation_type: 'purchased_transplant',
      actual_transplanting_date: '2006-01-01', operational_start_date: '2006-01-01',
      operational_harvest_start_date: null, operational_harvest_end_date: null, clearing_date: '2035-12-31',
    });
    const annual = toOperationalPlan({
      id: 2, crop: 8, bed: 101, planting_date: null, cultivation_type: 'direct_sowing',
      actual_sowing_date: '2025-10-15', operational_start_date: '2025-10-15',
      operational_harvest_start_date: '2026-06-12', operational_harvest_end_date: '2026-06-26',
    });
    const range = getOccupancyCalendarRange([perennial, annual], '2026-01-01', '2026-12-31');
    expect(range).toEqual({ start: parseIsoDate('2026-01-01'), end: parseIsoDate('2026-12-31') });

    const growth = { id: 'plan-2-growth', name: 'Garlic', percent: 100,
      startDate: parseIsoDate('2025-10-15')!, endDate: parseIsoDate('2026-06-12')! };
    expect(clipCarriedOverOccupancyTask(growth, range!.start)).toMatchObject({
      startDate: parseIsoDate('2026-01-01'), endDate: parseIsoDate('2026-06-12'),
    });
    expect(clipCarriedOverOccupancyTask(
      { ...growth, endDate: parseIsoDate('2025-12-01')! }, range!.start,
    )).toBeNull();
  });

  it('returns null when the season has no scheduled plans', () => {
    expect(getOccupancyCalendarRange([])).toBeNull();
    expect(getOccupancyCalendarRange([{ id: 1, bed: 100, planting_date: null }])).toBeNull();
  });

  it('includes a continuing individual plant plan in the occupancy date range', () => {
    const range = getOccupancyCalendarRange([{
      id: 7, bed: null, parcel: 10, planting_date: '2026-04-01',
      clearing_date: '2040-04-01', carried_over: true,
    }], '2027-01-01', '2027-12-31');
    expect(range?.start.toISOString()).toContain('2027-01-01');
    expect(range?.end.toISOString()).toContain('2027-12-31');
  });

  it('keeps a late recorded harvest out of the next season’s occupancy range', () => {
    const range = getOccupancyCalendarRange([{
      id: 1, bed: 100, carried_over: true,
      planting_date: '2025-10-02', harvest_end_date: '2026-06-20', occupancy_end_date: '2026-06-20',
      actual_harvest_start_date: '2026-06-25', recorded_harvest_end_date: '2026-07-05',
    }], '2026-07-01', '2026-12-31');
    expect(range).toBeNull();
  });
});

describe('getSeedlingCalendarRange', () => {
  const seedlingCrops = [
    { id: 7, name: 'Tomate', propagation_duration_days: 21, cultivation_type: 'pre_cultivation' },
  ];

  it('spans the earliest propagation start and the latest transplant date', () => {
    const range = getSeedlingCalendarRange(
      [
        { id: 1, crop: 7, planting_date: '2026-05-10', cultivation_type: 'pre_cultivation' },
        { id: 2, crop: 7, planting_date: '2026-03-01', cultivation_type: 'pre_cultivation' },
      ],
      seedlingCrops,
    );

    // 2026-03-01 minus 21 days of propagation.
    expect(range?.start.toISOString()).toContain('2026-02-08');
    expect(range?.end.toISOString()).toContain('2026-05-10');
  });

  it('returns null when there are no pre-cultivation plans', () => {
    const range = getSeedlingCalendarRange(
      [{ id: 1, crop: 7, planting_date: '2026-05-10', cultivation_type: 'direct_sowing' }],
      seedlingCrops,
    );
    expect(range).toBeNull();
  });
});

describe('getOmittedPropagationPlans', () => {
  const omissionCrops = [
    { id: 7, name: 'Tomate', propagation_duration_days: 21, cultivation_type: 'pre_cultivation' },
    { id: 8, name: 'Lauch', cultivation_type: 'pre_cultivation' },
  ];
  const omitted = (plans: Parameters<typeof getOmittedPropagationPlans>[0]) => (
    getOmittedPropagationPlans(plans, omissionCrops, (id) => `#${id}`)
      .map(({ plan, reason }) => [plan.id, reason])
  );

  it('names the missing value of every home-raised transplant it cannot draw', () => {
    expect(omitted([
      { id: 1, crop: 7, planting_date: null },
      { id: 2, crop: 8, planting_date: '2026-05-10' },
    ])).toEqual([[1, 'plantingDate'], [2, 'duration']]);
  });

  it('counts a plan missing both values once, under the planting date', () => {
    expect(omitted([{ id: 3, crop: 8, planting_date: null }])).toEqual([[3, 'plantingDate']]);
  });

  it('leaves out drawn plans, direct sowings and bought-in plants', () => {
    expect(omitted([
      { id: 1, crop: 7, planting_date: '2026-05-10' },
      { id: 2, crop: 8, planting_date: '2026-05-10', planned_propagation_start_date: '2026-04-01' },
      { id: 3, crop: 8, planting_date: null, cultivation_type: 'direct_sowing' },
      { id: 4, crop: 8, planting_date: null, cultivation_type: 'purchased_transplant' },
    ])).toEqual([]);
  });

  it('keeps the plan when its crop cannot be resolved, without a crop to edit', () => {
    const [entry] = getOmittedPropagationPlans(
      [{ id: 5, crop: 99, crop_name: 'Sellerie', planting_date: '2026-05-10', cultivation_type: 'pre_cultivation' }],
      omissionCrops,
      (id) => `#${id}`,
    );
    expect(entry).toMatchObject({ reason: 'duration', cropLabel: 'Sellerie', cropId: undefined });
  });
});

describe('buildSeedlingTaskGroups', () => {

  it('formats the visible label as crop and variety', () => {
    expect(formatCropDisplayLabel('Tomate', 'Resibella')).toBe('Tomate (Resibella)');
    expect(formatCropDisplayLabel('Tomate', '')).toBe('Tomate');
  });

  it('builds tooltip details only for available values', () => {
    const details = buildSeedlingTooltipDetails({
      propagationStartDate: new Date(2026, 3, 15),
      transplantDate: new Date(2026, 4, 10),
      propagationDurationDays: 25,
      plantsCount: 40,
      plantingPlanCount: 3,
    });

    expect(details).toEqual([
      { labelKey: 'propagationStart', value: '15.4.2026' },
      { labelKey: 'transplantDate', value: '10.5.2026' },
      { labelKey: 'propagationDuration', value: '25' },
      { labelKey: 'totalPlantsCount', value: '40' },
      { labelKey: 'plantingPlanCount', value: '3' },
    ]);

    const reducedDetails = buildSeedlingTooltipDetails({
      plantingPlanCount: 1,
    });

    expect(reducedDetails).toEqual([{ labelKey: 'plantingPlanCount', value: '1' }]);
  });

  it('builds propagation windows grouped by crop', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        {
          id: 7,
          name: 'Tomate',
          variety: 'Resibella',
          propagation_duration_days: 21,
          cultivation_type: 'pre_cultivation',
          display_color: '#ff0000',
        },
      ],
      plantingPlans: [
        {
          id: 5,
          crop: 7,
          crop_name: 'Tomate',
          bed: 100,
          bed_name: 'Beet A',
          planting_date: '2026-05-10',
          cultivation_type: 'pre_cultivation',
          area_usage_sqm: 12,
          plants_count: 18,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe('Tomate (Resibella)');
    expect(groups[0].tasks).toHaveLength(1);
    expect(groups[0].tasks[0].startDate.toISOString()).toContain('2026-04-19');
    expect(groups[0].tasks[0].endDate.toISOString()).toContain('2026-05-10');
    expect(groups[0].tasks[0].targetBedName).toBeUndefined();
    expect(groups[0].tasks[0].targetFieldName).toBeUndefined();
    expect(groups[0].tasks[0].targetLocationName).toBeUndefined();
    expect(groups[0].tasks[0].targetAreaUsage).toBeUndefined();
    expect(groups[0].tasks[0].plantsCount).toBe(18);
    expect(groups[0].tasks[0].plantingPlanCount).toBe(1);
  });

  it('leaves bought-in plants out of the propagation calendar', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        { id: 7, name: 'Tomate', propagation_duration_days: 21, cultivation_types: ['pre_cultivation'] },
      ],
      plantingPlans: [
        {
          id: 5,
          crop: 7,
          bed: 100,
          planting_date: '2026-05-10',
          cultivation_type: 'purchased_transplant',
        },
      ],
    });

    expect(groups).toEqual([]);
  });

  it('starts the occupancy bar of bought-in plants at the planting date', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        { id: 7, name: 'Tomate', propagation_duration_days: 21, cultivation_types: ['pre_cultivation'] },
      ],
      plantingPlans: [
        {
          id: 5,
          crop: 7,
          crop_name: 'Tomate',
          bed: 100,
          planting_date: '2026-05-10',
          harvest_date: '2026-07-01',
          harvest_end_date: '2026-08-01',
          cultivation_type: 'purchased_transplant',
        },
      ],
    });

    expect(groups[0].tasks[0].startDate.toISOString()).toContain('2026-05-10');
  });

  it('builds a propagation window from timing a Sorte inherits from its general Kultur', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        {
          id: 9,
          name: 'Tomate',
          variety: 'Berner Rose',
          crop_species: 4,
          general_crop: 8,
          inherited_fields: ['propagation_duration_days', 'cultivation_type'],
          effective_values: {
            propagation_duration_days: 21,
            cultivation_type: 'pre_cultivation',
          },
          display_color: '#ff0000',
        },
      ],
      plantingPlans: [
        {
          id: 6,
          crop: 9,
          crop_name: 'Tomate',
          bed: 100,
          bed_name: 'Beet A',
          planting_date: '2026-05-10',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].tasks).toHaveLength(1);
    expect(groups[0].tasks[0].startDate.toISOString()).toContain('2026-04-19');
    expect(groups[0].tasks[0].endDate.toISOString()).toContain('2026-05-10');
  });

  it('aggregates seedling requirements by crop, start date and transplant date independent of beds', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations: [
        { id: 1, name: 'Hof' },
        { id: 2, name: 'Pacht' },
      ],
      fields: [
        { id: 10, name: 'Nordfeld', location: 1 },
        { id: 20, name: 'Südfeld', location: 2 },
      ],
      beds: [
        { id: 100, name: 'Beet A', field: 10 },
        { id: 200, name: 'Beet B', field: 20 },
      ],
      crops: [
        {
          id: 7,
          name: 'Gurke',
          variety: 'RS-Gu-01.25',
          propagation_duration_days: 28,
          cultivation_type: 'pre_cultivation',
        },
      ],
      plantingPlans: [
        {
          id: 1,
          crop: 7,
          crop_name: 'Gurke',
          bed: 100,
          planting_date: '2026-02-20',
          cultivation_type: 'pre_cultivation',
          plants_count: 20,
        },
        {
          id: 2,
          crop: 7,
          crop_name: 'Gurke',
          bed: 200,
          planting_date: '2026-02-20',
          cultivation_type: 'pre_cultivation',
          plants_count: 34,
        },
        {
          id: 3,
          crop: 7,
          crop_name: 'Gurke',
          bed: 100,
          planting_date: '2026-02-27',
          cultivation_type: 'pre_cultivation',
          plants_count: 12,
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe('Gurke (RS-Gu-01.25)');
    expect(groups[0].description).toBeUndefined();
    expect(groups[0].tasks).toHaveLength(2);
    expect(groups[0].tasks[0]).toMatchObject({
      plantsCount: 54,
      plantingPlanCount: 2,
    });
    expect(groups[0].tasks[0].name).toBe('Gurke (RS-Gu-01.25)');
    expect(groups[0].tasks[0].targetBedName).toBeUndefined();
    expect(groups[0].tasks[0].targetFieldName).toBeUndefined();
    expect(groups[0].tasks[0].targetLocationName).toBeUndefined();
    expect(groups[0].tasks[1]).toMatchObject({
      plantsCount: 12,
      plantingPlanCount: 1,
    });
  });



  it('falls back to planting plan payload when the crop list is incomplete', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 9,
          crop: 77,
          crop_name: 'Salat',
          crop_variety: 'Bijella',
          crop_display_color: '#00aa44',
          crop_propagation_duration_days: 25,
          crop_cultivation_types: ['pre_cultivation', 'direct_sowing'],
          bed: 100,
          bed_name: 'Beet A',
          planting_date: '2026-05-10',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe('Salat (Bijella)');
    expect(groups[0].tasks[0].color).toBe('#00aa44');
    expect(groups[0].tasks[0].startDate.toISOString()).toContain('2026-04-15');
  });

  it('prefers localized planting plan crop names in seedling labels', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        {
          id: 77,
          name: 'Karotte',
          variety: 'Nantaise 2',
          propagation_duration_days: 21,
          cultivation_type: 'pre_cultivation',
        },
      ],
      plantingPlans: [
        {
          id: 9,
          crop: 77,
          crop_name: 'Karotte',
          crop_display_name: 'Carrot',
          crop_variety: 'Nantaise 2',
          bed: 100,
          planting_date: '2026-05-10',
          cultivation_type: 'pre_cultivation',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe('Carrot (Nantaise 2)');
    expect(groups[0].tasks[0].name).toBe('Carrot (Nantaise 2)');
    expect(groups[0].tasks[0].cropName).toBe('Carrot');
  });

  it('ignores direct sowings and incomplete propagation data', () => {
    const groups = buildSeedlingTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        {
          id: 7,
          name: 'Möhre',
          propagation_duration_days: 0,
          cultivation_type: 'direct_sowing',
        },
        {
          id: 8,
          name: 'Salat',
          propagation_duration_days: 14,
          cultivation_type: 'pre_cultivation',
        },
      ],
      plantingPlans: [
        {
          id: 1,
          crop: 7,
          crop_name: 'Möhre',
          bed: 100,
          planting_date: '2026-04-01',
          cultivation_type: 'direct_sowing',
        },
        {
          id: 2,
          crop: 8,
          crop_name: 'Salat',
          bed: 100,
          planting_date: '2026-04-20',
          cultivation_type: 'direct_sowing',
        },
      ],
    });

    expect(groups).toEqual([]);
  });

  it('shows variety in occupancy task labels', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 21,
          crop: 42,
          crop_name: 'Salat',
          crop_variety: 'Bijella',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].tasks).toHaveLength(2);
    expect(groups[0].tasks[0].name).toBe('Salat (Bijella)');
  });

  it('links the growth and harvest bars of a plan so they are dragged together', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 21,
          crop: 42,
          crop_name: 'Salat',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    expect(groups[0].tasks.map((task) => task.linkGroupId)).toEqual(['plan-21', 'plan-21']);
  });

  it('prefers localized planting plan crop names in occupancy labels', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 21,
          crop: 42,
          crop_name: 'Karotte',
          crop_display_name: 'Carrot',
          crop_variety: 'Nantaise 2',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].tasks[0].name).toBe('Carrot (Nantaise 2)');
    expect(groups[0].tasks[0].cropName).toBe('Carrot');
    expect(groups[0].tasks[1].name).toBe('Carrot (Nantaise 2) (Ernte)');
  });

  it('omits location level in occupancy hierarchy when only one used location exists', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 23,
          crop: 13,
          crop_name: 'Kohl',
          bed: 100,
          planting_date: '2026-03-10',
          harvest_date: '2026-04-20',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].name).toBe('Nordfeld / Beet A');
    expect(groups[0].description).toBe('Nordfeld / Beet A');
    expect(groups[0].hierarchyPath).toEqual(['Nordfeld', 'Beet A']);
  });

  it('includes location level in occupancy hierarchy when multiple used locations exist', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations: [
        { id: 1, name: 'Hof' },
        { id: 2, name: 'Pacht' },
      ],
      fields: [
        { id: 10, name: 'Nordfeld', location: 1 },
        { id: 20, name: 'Südfeld', location: 2 },
      ],
      beds: [
        { id: 100, name: 'Beet A', field: 10 },
        { id: 200, name: 'Beet B', field: 20 },
      ],
      crops: [],
      plantingPlans: [
        {
          id: 24,
          crop: 7,
          crop_name: 'Salat',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
        {
          id: 25,
          crop: 8,
          crop_name: 'Tomate',
          bed: 200,
          planting_date: '2026-05-01',
          harvest_date: '2026-07-01',
          harvest_end_date: '2026-07-15',
        },
      ],
    });

    expect(groups).toHaveLength(2);
    expect(groups[0].hierarchyPath).toEqual(['Hof', 'Nordfeld', 'Beet A']);
    expect(groups[0].name).toBe('Hof / Nordfeld / Beet A');
    expect(groups[0].description).toBe('Hof / Nordfeld / Beet A');
    expect(groups[1].hierarchyPath).toEqual(['Pacht', 'Südfeld', 'Beet B']);
    expect(groups[1].name).toBe('Pacht / Südfeld / Beet B');
    expect(groups[1].description).toBe('Pacht / Südfeld / Beet B');
  });

  it('shows variety in occupancy harvest labels', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 22,
          crop: 42,
          crop_name: 'Salat',
          crop_variety: 'Bijella',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0].tasks).toHaveLength(2);
    expect(groups[0].tasks[1].name).toBe('Salat (Bijella) (Ernte)');
    expect(groups[0].tasks[1].notes).toBeUndefined();
  });

  it('keeps the original plan note in growth and harvest tooltips', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [{
        id: 23,
        crop: 42,
        crop_name: 'Salat',
        bed: 100,
        planting_date: '2026-03-01',
        harvest_date: '2026-04-15',
        harvest_end_date: '2026-04-30',
        notes: 'Morgens ernten',
      }],
    });

    expect(groups[0].tasks.map((task) => task.notes)).toEqual([
      'Morgens ernten',
      'Morgens ernten',
    ]);
  });

  it('keeps the growth task but omits the harvest period without a computed harvest end date', () => {
    const args = {
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 26,
          crop: 42,
          crop_name: 'Salat',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: null,
        },
      ],
    };
    const groups = buildFieldOccupancyTaskGroups(args);
    const treeTasks = buildFieldOccupancyHierarchy(args).flatMap(node => node.tasks);

    expect(groups).toHaveLength(1);
    expect(groups[0].tasks).toHaveLength(1);
    expect(groups[0].tasks[0]).toMatchObject({
      id: 'plan-26-growth',
      startDate: new Date('2026-03-01T00:00:00.000Z'),
      endDate: new Date('2026-04-15T00:00:00.000Z'),
      harvestStartDate: new Date('2026-04-15T00:00:00.000Z'),
      harvestEndDate: new Date('2026-04-15T00:00:00.000Z'),
    });
    expect(groups[0].tasks[0]).not.toHaveProperty('endDateIsExclusive');
    expect(treeTasks).toStrictEqual([{ ...groups[0].tasks[0], endDateIsExclusive: false }]);
  });
});

describe('buildFieldOccupancyHierarchy', () => {
  const multiLocationLocations = [
    { id: 1, name: 'Hof' },
    { id: 2, name: 'Pacht' },
  ];
  const multiLocationFields = [
    { id: 10, name: 'Nordfeld', location: 1 },
    { id: 20, name: 'Südfeld', location: 2 },
  ];
  const multiLocationBeds = [
    { id: 100, name: 'Beet A', field: 10 },
    { id: 101, name: 'Beet A2', field: 10 },
    { id: 200, name: 'Beet B', field: 20 },
  ];

  it('places an individual perennial on its own plot row with recurring harvest bands', () => {
    const labelSet = { ...labels, individualPlants: 'Einzelpflanzen' };
    const nodes = buildFieldOccupancyHierarchy({
      locations: multiLocationLocations, fields: multiLocationFields, beds: multiLocationBeds,
      labels: labelSet, crops: [],
      plantingPlans: [{
        id: 7, crop: 5, crop_name: 'Apfel', bed: null, parcel: 10,
        planting_date: '2026-04-01', clearing_date: '2040-04-01', carried_over: true,
        seasonal_harvest: {
          periods: [{ start_date: '2027-08-01', end_date: '2027-08-31' }],
          actual_start_date: null, actual_end_date: null,
        },
      }],
    });
    expect(nodes.find(node => node.id === 'field-10')).toMatchObject({ planCount: 1, occupiedBedCount: 0 });
    const individual = nodes.find(node => node.type === 'individual');
    expect(individual).toMatchObject({
      parentId: 'field-10', name: 'Einzelpflanzen', bedCount: 0, occupiedBedCount: 0,
      tasks: [{ plantingPlanId: 7, readOnly: true, cropName: 'Apfel', phaseBands: [{ startDate: parseIsoDate('2027-08-01') }] }],
    });
  });

  it('includes dated annual and perennial individual plans directly under their location', () => {
    const annual = {
      id: 8, crop: 2, crop_name: 'Bean', bed: null, site: 1, individual_count: 5,
      planting_date: '2026-03-01', harvest_date: '2026-05-01', harvest_end_date: '2026-05-15',
    };
    const perennial = {
      id: 9, crop: 5, crop_name: 'Apple', bed: null, site: 1,
      planting_date: '2026-09-01', clearing_date: '2028-09-01',
    };
    const plantingPlans = [annual, perennial];
    const nodes = buildFieldOccupancyHierarchy({
      locations: multiLocationLocations, fields: [], beds: [], plantingPlans,
      labels: { ...labels, individualPlants: 'Einzelpflanzen' }, crops: [],
    });
    expect(nodes.find(node => node.id === 'location-1')).toMatchObject({ planCount: 2, occupiedBedCount: 0 });
    expect(nodes.find(node => node.id === 'individual-location-1')).toMatchObject({
      parentId: 'location-1', name: 'Einzelpflanzen', planCount: 2,
      tasks: [{ id: 'plan-8-growth' }, { id: 'plan-8-harvest' }, { id: 'plan-9-occupancy' }],
    });
    expect(getOccupancyCalendarRange(plantingPlans, '2026-01-01', '2026-12-31')).toEqual({
      start: parseIsoDate('2026-03-01'), end: parseIsoDate('2026-12-31'),
    });
  });

  it('draws a recorded start on one bar with a planned-start marker and locks its shift (#2371)', () => {
    const base = {
      crop: 2, crop_name: 'Salat', bed: 100, cultivation_type: 'direct_sowing' as const,
      planting_date: '2026-04-04', harvest_date: '2026-06-03', harvest_end_date: '2026-06-13',
    };
    const plantingPlans = [
      toOperationalPlan({
        ...base, id: 21, actual_sowing_date: '2026-04-14', operational_start_date: '2026-04-14',
        operational_harvest_start_date: '2026-06-13', operational_harvest_end_date: '2026-06-23',
      }),
      toOperationalPlan({
        ...base, id: 22, operational_start_date: '2026-04-04',
        operational_harvest_start_date: '2026-06-03', operational_harvest_end_date: '2026-06-13',
      }),
      toOperationalPlan({
        ...base, id: 23, planting_date: null, harvest_date: null, harvest_end_date: null,
        actual_sowing_date: '2026-04-10', operational_start_date: '2026-04-10',
        operational_harvest_start_date: '2026-06-09', operational_harvest_end_date: '2026-06-19',
      }),
    ];
    const args = {
      locations: multiLocationLocations, fields: multiLocationFields, beds: multiLocationBeds,
      labels, crops: [], plantingPlans,
    };
    const tasks = buildFieldOccupancyHierarchy(args).flatMap(node => node.tasks);
    const flat = buildFieldOccupancyTaskGroups(args)[0].tasks;
    const growth = (id: number) => tasks.find(task => task.id === `plan-${id}-growth`);

    expect(flat.slice(0, 2)).toMatchObject([
      { id: 'plan-21-growth', startDate: parseIsoDate('2026-04-14'), endDate: parseIsoDate('2026-06-13') },
      { id: 'plan-21-harvest', startDate: parseIsoDate('2026-06-13'), endDate: parseIsoDate('2026-06-23') },
    ]);
    expect(tasks.slice(0, 2)).toStrictEqual([{ ...flat[0], endDateIsExclusive: true }, flat[1]]);
    expect(growth(21)).toMatchObject({
      startDate: parseIsoDate('2026-04-14'), positionLocked: true,
      marker: { date: parseIsoDate('2026-04-04'), label: 'Geplanter Beginn: 4.4.2026' },
    });
    expect(growth(22)?.marker).toBeUndefined();
    expect(growth(22)?.positionLocked).toBeFalsy();
    expect(growth(23)).toMatchObject({ startDate: parseIsoDate('2026-04-10'), positionLocked: true });
    expect(growth(23)?.marker).toBeUndefined();
  });

  it('uses the carried annual occupancy end in both formats and marks only tree tasks read-only', () => {
    const args = {
      locations, fields, beds, labels, crops: [],
      plantingPlans: [{
        id: 27, crop: 42, bed: 100, season: 7, origin_season_label: '2025', carried_over: true,
        planting_date: '2025-11-01', harvest_date: '2026-02-01', occupancy_end_date: '2026-02-15',
      }],
    };
    const flat = buildFieldOccupancyTaskGroups(args)[0].tasks;
    const tree = buildFieldOccupancyHierarchy(args).flatMap(node => node.tasks);
    expect(flat).toMatchObject([
      {
        id: 'plan-27-growth', linkGroupId: 'plan-27',
        startDate: parseIsoDate('2025-11-01'), endDate: parseIsoDate('2026-02-01'),
      },
      {
        id: 'plan-27-harvest', linkGroupId: 'plan-27',
        startDate: parseIsoDate('2026-02-01'), endDate: parseIsoDate('2026-02-15'),
      },
    ]);
    for (const task of flat) {
      expect(task).not.toHaveProperty('endDateIsExclusive');
      expect(task).not.toHaveProperty('readOnly');
      expect(task).not.toHaveProperty('originSeasonId');
      expect(task).not.toHaveProperty('originSeasonLabel');
    }
    const origin = { readOnly: true, originSeasonId: 7, originSeasonLabel: '2025' };
    expect(tree).toStrictEqual([
      { ...flat[0], endDateIsExclusive: true, ...origin },
      { ...flat[1], ...origin },
    ]);
  });

  it('always builds a location node and a field node, even for a single location', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [],
    });

    const locationNode = nodes.find((n) => n.type === 'location');
    const fieldNode = nodes.find((n) => n.type === 'field');
    expect(locationNode?.name).toBe('Hof');
    expect(locationNode?.parentId).toBeNull();
    expect(fieldNode?.name).toBe('Nordfeld');
    expect(fieldNode?.parentId).toBe(locationNode?.id);
  });

  it('includes beds without any planting plan as empty leaf nodes', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [],
    });

    const bedNode = nodes.find((n) => n.type === 'bed');
    expect(bedNode).toBeDefined();
    expect(bedNode?.tasks).toEqual([]);
    expect(bedNode?.occupiedBedCount).toBe(0);
  });

  it('sets parentId references forming a Standort -> Parzelle -> Beet chain', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations: multiLocationLocations,
      fields: multiLocationFields,
      beds: multiLocationBeds,
      crops: [],
      plantingPlans: [],
    });

    const bedA = nodes.find((n) => n.type === 'bed' && n.name === 'Beet A');
    const fieldNord = nodes.find((n) => n.type === 'field' && n.name === 'Nordfeld');
    const locationHof = nodes.find((n) => n.type === 'location' && n.name === 'Hof');

    expect(bedA?.parentId).toBe(fieldNord?.id);
    expect(fieldNord?.parentId).toBe(locationHof?.id);
    expect(locationHof?.parentId).toBeNull();
  });

  it('aggregates bed/occupied-bed/plan counts up through field and location nodes', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations: multiLocationLocations,
      fields: multiLocationFields,
      beds: multiLocationBeds,
      crops: [],
      plantingPlans: [
        {
          id: 1,
          crop: 1,
          crop_name: 'Salat',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
        {
          id: 2,
          crop: 2,
          crop_name: 'Kohl',
          bed: 101,
          planting_date: '2026-03-05',
          harvest_date: '2026-04-20',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    const fieldNord = nodes.find((n) => n.type === 'field' && n.name === 'Nordfeld');
    const locationHof = nodes.find((n) => n.type === 'location' && n.name === 'Hof');
    const locationPacht = nodes.find((n) => n.type === 'location' && n.name === 'Pacht');

    expect(fieldNord?.bedCount).toBe(2);
    expect(fieldNord?.occupiedBedCount).toBe(2);
    expect(fieldNord?.planCount).toBe(2);
    expect(locationHof?.bedCount).toBe(2);
    expect(locationHof?.occupiedBedCount).toBe(2);
    expect(locationPacht?.bedCount).toBe(1);
    expect(locationPacht?.occupiedBedCount).toBe(0);
  });

  it('builds growth and harvest tasks for occupied beds the same way as buildFieldOccupancyTaskGroups', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 21,
          crop: 42,
          crop_name: 'Salat',
          crop_variety: 'Bijella',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    const bedNode = nodes.find((n) => n.type === 'bed');
    expect(bedNode?.tasks).toHaveLength(2);
    expect(bedNode?.tasks[0].name).toBe('Salat (Bijella)');
    expect(bedNode?.tasks[1].name).toBe('Salat (Bijella) (Ernte)');
  });

  it('keeps both harvest periods inside one read-only occupancy task', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels, locations, fields, beds, crops: [],
      plantingPlans: [{
        id: 21, crop: 42, crop_name: 'Apfel', bed: 100, carried_over: true,
        planting_date: '2025-03-15', clearing_date: '2030-12-31',
        harvest_date: '2025-04-15', harvest_end_date: '2025-04-30',
        seasonal_harvest: {
          periods: [
            { start_date: '2027-01-01', end_date: '2027-01-10' },
            { start_date: '2027-12-20', end_date: '2027-12-31' },
          ],
          actual_start_date: null, actual_end_date: null,
        },
      }],
    });
    const tasks = nodes.find(node => node.type === 'bed')?.tasks;
    expect(tasks).toHaveLength(1);
    const task = tasks![0];
    expect(task).toMatchObject({
      id: 'plan-21-occupancy', plantingPlanId: 21, readOnly: true,
      startDate: parseIsoDate('2025-03-15'), endDate: parseIsoDate('2030-12-31'),
      phaseBands: [
        expect.objectContaining({ startDate: parseIsoDate('2027-01-01'), endDate: parseIsoDate('2027-01-10') }),
        expect.objectContaining({ startDate: parseIsoDate('2027-12-20'), endDate: parseIsoDate('2027-12-31') }),
      ],
    });
    expect(buildOccupancyTooltipDetails(task, testMeasurements())).toContainEqual({
      labelKey: 'seasonalHarvest', value: '1.1.2027 – 10.1.2027 · 20.12.2027 – 31.12.2027',
    });
    expect(buildOccupancyTooltipDetails(task, testMeasurements()).map(detail => detail.labelKey)).not.toContain('firstHarvest');
  });

  it('prefers localized planting plan crop names in hierarchy task labels', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [
        {
          id: 21,
          crop: 42,
          crop_name: 'Karotte',
          crop_display_name: 'Carrot',
          crop_variety: 'Nantaise 2',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    const bedNode = nodes.find((n) => n.type === 'bed');
    expect(bedNode?.tasks[0].name).toBe('Carrot (Nantaise 2)');
    expect(bedNode?.tasks[1].name).toBe('Carrot (Nantaise 2) (Ernte)');
  });

  it('returns an empty list when there are no locations', () => {
    const nodes = buildFieldOccupancyHierarchy({
      labels,
      locations: [],
      fields,
      beds,
      crops: [],
      plantingPlans: [],
    });

    expect(nodes).toEqual([]);
  });

  it('renders growth and harvest phase colors without alpha blending', () => {
    const baseColor = '#93c5fd';
    const groups = buildFieldOccupancyTaskGroups({
      labels,
      locations,
      fields,
      beds,
      crops: [
        {
          id: 42,
          name: 'Kohlrabi',
          display_color: baseColor,
        },
      ],
      plantingPlans: [
        {
          id: 30,
          crop: 42,
          crop_name: 'Kohlrabi',
          bed: 100,
          planting_date: '2026-03-01',
          harvest_date: '2026-04-15',
          harvest_end_date: '2026-04-30',
        },
      ],
    });

    const [growthTask, harvestTask] = groups[0].tasks;
    expect(growthTask.color).not.toBe(baseColor);
    expect(growthTask.color).not.toBe(harvestTask.color);
    expect(harvestTask.color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('keeps crop-identity colours for growth, harvest and propagation bars, not the timing-window activity colours', () => {
    const baseColor = '#93c5fd';
    const crops = [{ id: 42, name: 'Kohlrabi', display_color: baseColor, propagation_duration_days: 21 }];
    const plan = {
      id: 30, crop: 42, crop_name: 'Kohlrabi', bed: 100, cultivation_type: 'pre_cultivation',
      planting_date: '2026-03-01', harvest_date: '2026-04-15', harvest_end_date: '2026-04-30',
    };
    const [growthTask, harvestTask] = buildFieldOccupancyTaskGroups({
      labels, locations, fields, beds, crops, plantingPlans: [plan],
    })[0].tasks;
    const [seedlingTask] = buildSeedlingTaskGroups({
      labels, locations, fields, beds, crops, plantingPlans: [plan],
    })[0].tasks;

    expect({ growth: growthTask.color, harvest: harvestTask.color }).toEqual(getGanttPhaseColors(baseColor));
    expect(seedlingTask.color).toBe(baseColor);
    const activityColors = Object.values(theme.palette.cropActivity);
    expect(activityColors).not.toContain(harvestTask.color);
    expect(activityColors).not.toContain(seedlingTask.color);
  });
});

describe('createGanttTaskLabels', () => {
  const plan = {
    id: 21,
    crop: 42,
    crop_name: 'Salat',
    bed: 100,
    planting_date: '2026-03-01',
    harvest_date: '2026-04-15',
    harvest_end_date: '2026-04-30',
  };

  it.each([
    ['de', 'Salat (Ernte)'],
    ['en', 'Salat (harvest)'],
    ['fr', 'Salat (récolte)'],
    ['es', 'Salat (cosecha)'],
  ])('names the harvest task in %s', (language, expectedName) => {
    const groups = buildFieldOccupancyTaskGroups({
      labels: createGanttTaskLabels(i18n.getFixedT(language)),
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [plan],
    });

    expect(groups[0].tasks[1].name).toBe(expectedName);
  });

  it('falls back to a localized crop name when the plan carries none', () => {
    const groups = buildFieldOccupancyTaskGroups({
      labels: createGanttTaskLabels(i18n.getFixedT('fr')),
      locations,
      fields,
      beds,
      crops: [],
      plantingPlans: [{ ...plan, crop_name: undefined }],
    });

    expect(groups[0].tasks[0].name).toBe('Culture 42');
    expect(groups[0].tasks[1].name).toBe('Culture 42 (récolte)');
  });
});
