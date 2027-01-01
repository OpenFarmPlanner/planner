import { describe, expect, it } from 'vitest';
import type { PlantingPlan } from '../api/types';
import {
  cropDateOffset, getCropReference, indexBedCultivations, isCropRangeInSeason, plantingLabels, plantingLabelText,
  projectBedCultivation, readCropDateSelection, stepCropDate,
} from '../pages/graphicalCultivation';

const season = { start_date: '2025-10-01', end_date: '2026-09-30' };
const plan = (changes: Partial<PlantingPlan> = {}): PlantingPlan => ({
  id: 1, bed: 20, crop: 3, crop_name: 'Lettuce', planting_date: '2026-02-15',
  harvest_date: '2026-04-07', harvest_end_date: '2026-05-03', occupancy_end_date: '2026-05-03',
  ...changes,
});

const project = (plans: PlantingPlan[], date: string) => projectBedCultivation(indexBedCultivations(plans).get(20) ?? [],
  { kind: 'date', date, today: false }, season);
const projectRange = (plans: PlantingPlan[], start: string, end: string) =>
  projectBedCultivation(indexBedCultivations(plans).get(20) ?? [], { kind: 'range', start, end }, season);

describe('crop reference dates', () => {
  it('uses local today only inside the selected season and keeps valid explicit dates', () => {
    expect(getCropReference(null, season, '2026-02-01')).toEqual({ kind: 'date', date: '2026-02-01', today: true });
    expect(getCropReference({ kind: 'today' }, season, '2027-05-01')).toEqual({ kind: 'season' });
    expect(getCropReference({ kind: 'date', date: '2026-03-31' }, season, '2026-02-01')).toEqual({
      kind: 'date', date: '2026-03-31', today: false,
    });
    expect(getCropReference({ kind: 'date', date: '2024-03-31' }, season, '2026-02-01')).toEqual({
      kind: 'date', date: '2026-02-01', today: true,
    });
    expect(getCropReference({ kind: 'season' }, season, '2027-05-01')).toEqual({ kind: 'season' });
    expect(stepCropDate('2025-12-31', 1, season)).toBe('2026-01-01');
    expect(stepCropDate(season.end_date, 1, season)).toBe(season.end_date);
  });

  it.each([
    ['a future season', '2025-09-30'],
    ['a past season', '2026-10-01'],
  ])('shows the entire season by default in %s (#3329)', (_, today) => {
    expect(getCropReference(null, season, today)).toEqual({ kind: 'season' });
    // A day the user chose inside the season still wins.
    expect(getCropReference({ kind: 'date', date: '2026-05-01' }, season, today))
      .toEqual({ kind: 'date', date: '2026-05-01', today: false });
  });

  it('opens on today from the first to the last day of the season (#3329)', () => {
    for (const day of [season.start_date, season.end_date]) {
      expect(getCropReference(null, season, day)).toEqual({ kind: 'date', date: day, today: true });
    }
  });

  it('counts inclusive season positions over a leap day and keeps only valid custom selections', () => {
    const crossYear = { start_date: '2023-12-31', end_date: '2024-03-01' };
    const range = { kind: 'range', start: '2023-12-31', end: '2024-02-29' } as const;
    expect(readCropDateSelection(range)).toEqual(range);
    expect(readCropDateSelection({ kind: 'range', start: '2023-12-31', end: 4 })).toBeNull();
    expect(cropDateOffset(crossYear.start_date, crossYear.end_date)).toBe(61);
    expect(stepCropDate(crossYear.start_date, 60, crossYear)).toBe('2024-02-29');
    expect(stepCropDate(crossYear.start_date, 62, crossYear)).toBe(crossYear.end_date);
    expect(getCropReference(range, crossYear, '2024-01-15')).toEqual(range);
    expect(getCropReference(range, season, '2027-05-01')).toEqual({ kind: 'season' });
    expect(isCropRangeInSeason('2024-02-29', '2024-02-29', crossYear)).toBe(true);
    expect(isCropRangeInSeason('2024-02-29', '2024-02-28', crossYear)).toBe(false);
    expect(isCropRangeInSeason('2024-01-01', '2024-02-30', crossYear)).toBe(false);
    expect(isCropRangeInSeason('', crossYear.end_date, crossYear)).toBe(false);
  });
});

describe('bed cultivation projection', () => {
  it('shows growth and harvest in the bed only after planting and through the occupancy end', () => {
    const nursery = plan({ cultivation_type: 'pre_cultivation', actual_propagation_start_date: '2025-11-15',
      actual_sowing_date: '2025-12-01', actual_transplanting_date: '2026-02-17' });
    expect(project([nursery], '2026-02-16')).toEqual([]);
    expect(project([nursery], '2026-03-01')).toMatchObject([{ phase: 'growth', recordedHarvest: false, plan: { planted: '2026-02-17' } }]);
    expect(project([nursery], '2026-04-07')).toMatchObject([{ phase: 'harvest', recordedHarvest: false }]);
    expect(project([nursery], '2026-05-03')).toHaveLength(1);
    expect(project([nursery], '2026-05-04')).toEqual([]);
  });

  it('shows occupancy between the end of harvest and an explicit later clearing date', () => {
    const standing = plan({ clearing_date: '2026-06-09', occupancy_end_date: '2026-06-09' });
    expect(project([standing], '2026-05-15')).toMatchObject([{ phase: 'occupancy' }]);
  });

  it('shows simultaneous partial crops, then sorts the whole-season sequence without assigning phases', () => {
    const previous = plan({ id: 2, planting_date: '2025-08-21', harvest_date: '2025-09-30',
      harvest_end_date: '2025-10-22', occupancy_end_date: '2025-10-22', carried_over: true });
    const simultaneous = plan({ id: 3, planting_date: '2026-04-01', harvest_date: '2026-05-10',
      harvest_end_date: '2026-05-28', occupancy_end_date: '2026-05-28', area_usage_sqm: 2 });
    const parcel = plan({ id: 4, bed: null, parcel: 30 });
    expect(project([previous, simultaneous, plan(), parcel], '2026-04-13').map(entry => entry.phase))
      .toEqual(['harvest', 'growth']);
    const indexed = indexBedCultivations([simultaneous, plan(), previous, parcel]);
    const wholeSeason = projectBedCultivation(indexed.get(20)!, { kind: 'season' }, season);
    expect(wholeSeason.map(item => [item.plan.id, item.phase])).toEqual([[2, null], [1, null], [3, null]]);
  });

  it('uses the calendar’s harvest date as the last day when no harvest duration is supplied', () => {
    const shortHarvest = plan({ harvest_end_date: null, occupancy_end_date: '2026-04-07' });
    expect(project([shortHarvest], '2026-04-07')).toMatchObject([{ phase: 'harvest' }]);
    expect(project([shortHarvest], '2026-04-08')).toEqual([]);
  });

  it('keeps an incomplete bed allocation uncertain after its planned start', () => {
    const unreliable = plan({ id: 5, harvest_date: null, harvest_end_date: null, occupancy_end_date: '2026-02-15' });
    expect(project([unreliable], '2026-08-01')).toMatchObject([{ phase: null, plan: { end: null } }]);
    expect(project([unreliable], '2026-02-01')).toEqual([]);
    expect(project([plan({ crop: null })], '2026-03-10')).toMatchObject([{ phase: null }]);
  });

  it('keeps recorded harvests visible beyond the forecast without inventing occupancy in the gap', () => {
    const harvested = plan({
      planting_date: '2025-06-01', harvest_date: '2025-07-01',
      harvest_end_date: '2025-08-12', occupancy_end_date: '2025-08-12',
      harvest_actual_occurrences: [{
        year: null, planned_start_date: null, planned_end_date: null,
        actual_start_date: '2025-10-04', actual_end_date: '2025-10-06',
      }],
    });
    expect(project([harvested], '2025-10-03')).toEqual([]);
    expect(project([harvested], '2025-10-05')).toMatchObject([{ phase: 'harvest', recordedHarvest: true }]);
    expect(projectBedCultivation(indexBedCultivations([harvested]).get(20)!, { kind: 'season' }, season))
      .toMatchObject([{ phase: null, recordedPeriods: [{ start_date: '2025-10-04', end_date: '2025-10-06' }] }]);
  });

  it('uses supplied recurring windows and recorded harvests, keeping the perennial until clearing', () => {
    const perennial = plan({ planting_date: '2022-09-10', clearing_date: '2026-07-18',
      occupancy_end_date: '2026-07-18', crop_life_cycle: 'perennial',
      seasonal_harvest: { occupancy_start_date: '2022-09-08', actual_start_date: null, actual_end_date: null,
        periods: [{ start_date: '2026-06-06', end_date: '2026-06-22' }] },
      harvest_actual_occurrences: [{
        year: 2026, planned_start_date: '2026-06-06', planned_end_date: '2026-06-22',
        actual_start_date: '2026-06-15', actual_end_date: '2026-06-16',
      }],
    });
    expect(project([perennial], '2026-03-21')).toMatchObject([{ phase: 'occupancy', recordedHarvest: false }]);
    expect(project([perennial], '2026-06-10')).toMatchObject([{ phase: 'harvest', recordedHarvest: false }]);
    expect(project([perennial], '2026-06-16')).toMatchObject([{ phase: 'harvest', recordedHarvest: true }]);
    expect(project([perennial], '2026-07-19')).toEqual([]);
  });

  it('includes overlapping, consecutive, carried and uncertain occupations in order without inventing a phase', () => {
    const carried = plan({ id: 3, carried_over: true, planting_date: '2025-09-20',
      harvest_date: '2025-10-01', harvest_end_date: '2025-10-10', occupancy_end_date: '2025-10-10' });
    const perennial = plan({ id: 2, crop_life_cycle: 'perennial', planting_date: '2024-03-05',
      clearing_date: '2026-04-03', occupancy_end_date: '2026-04-03' });
    const next = plan({ id: 4, planting_date: '2026-05-04', harvest_date: '2026-05-23',
      harvest_end_date: '2026-06-01', occupancy_end_date: '2026-06-01' });
    const nursery = plan({ id: 5, cultivation_type: 'pre_cultivation', actual_sowing_date: '2026-04-01',
      actual_transplanting_date: '2026-05-05', harvest_date: '2026-07-01', occupancy_end_date: '2026-07-01' });
    const uncertain = plan({ id: 6, planting_date: null, harvest_date: null, harvest_end_date: null, occupancy_end_date: null });
    const projection = projectRange([next, nursery, uncertain, plan(), carried, perennial], '2025-10-10', '2026-05-04');
    expect(projection.map(({ plan, phase }) => [plan.id, phase])).toEqual([[2, null], [3, null], [1, null], [4, null], [6, null]]);
    expect(projection[4].plan).toMatchObject({ start: null, end: null });
    expect(projectRange([plan()], '2026-05-04', '2026-05-05')).toEqual([]);
  });

  it('agrees with a specific date for a one-day range and keeps recorded harvests disjoint', () => {
    const recorded = plan({ id: 2, harvest_actual_occurrences: [{
      year: null, planned_start_date: null, planned_end_date: null,
      actual_start_date: '2026-05-09', actual_end_date: '2026-05-10',
    }] });
    expect(projectRange([plan(), recorded], '2026-04-07', '2026-04-07')).toEqual(project([plan(), recorded], '2026-04-07'));
    expect(projectRange([recorded], '2026-05-04', '2026-05-08')).toEqual([]);
    expect(projectRange([recorded], '2026-05-08', '2026-05-09')).toMatchObject([{
      phase: null, recordedPeriods: [{ start_date: '2026-05-09', end_date: '2026-05-10' }],
    }]);
  });
});

describe('planting labels', () => {
  const t = (key: string, options: { id: number | string }) => `${key}:${options.id}`;

  it('names each planting by its crop and adds the plan number only where two would look alike (#2124)', () => {
    const labels = plantingLabels(indexBedCultivations([
      plan({ id: 7, crop_name: 'Carrot' }), plan({ id: 3, crop_name: 'Carrot', planting_date: '2026-03-01' }),
      plan({ id: 5, crop_name: 'Carrot', crop_variety: 'Nantaise' }), plan({ id: 9, crop_name: 'Lettuce' }),
    ]).get(20) ?? [], t);
    expect([...labels].sort(([a], [b]) => a - b)).toEqual([
      [3, { name: 'Carrot', planNumber: 'fields:graphical.cropLayout.planNumber:3' }],
      [5, { name: 'Carrot (Nantaise)', planNumber: null }],
      [7, { name: 'Carrot', planNumber: 'fields:graphical.cropLayout.planNumber:7' }],
      [9, { name: 'Lettuce', planNumber: null }],
    ]);
    expect(plantingLabelText(labels.get(7)!)).toBe('Carrot · fields:graphical.cropLayout.planNumber:7');
    expect(plantingLabelText(labels.get(9)!)).toBe('Lettuce');
  });
});
