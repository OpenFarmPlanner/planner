import { describe, expect, it } from 'vitest';
import type { Crop, PlanCultivationType, PlantingPlan } from '../api/types';
import { GROWTH_DURATION_FIELDS } from '../crops/growthDurations';
import {
  getHarvestDatesFromPlantingDate, getHarvestEndFromHarvestStart, getPlanPropagationInfo, getPlanSowingSchedule,
  getPlantingDateFromHarvestStart, getPlantingDateFromSowingDate,
} from '../pages/planSowingDate';
import harvestFixture from '../../../tests/fixtures/plan_harvest_dates.json';

const anzuchtCrop: Crop = {
  id: 1,
  name: 'Tomate',
  cultivation_types: ['pre_cultivation'],
  propagation_duration_days: 28,
};

const directCrop: Crop = {
  id: 2,
  name: 'Karotte',
  cultivation_types: ['direct_sowing'],
};

const anzuchtCropWithoutDuration: Crop = {
  id: 3,
  name: 'Mystery-Anzucht',
  cultivation_types: ['pre_cultivation'],
};

describe('getPlanSowingSchedule', () => {
  it('returns null when the plan has no planting date yet', () => {
    const plan: PlantingPlan = { crop: 1, planting_date: null };
    expect(getPlanSowingSchedule(plan, anzuchtCrop)).toBeNull();
  });

  it('computes the sowing date for Anzucht as planting date minus propagation duration', () => {
    const plan: PlantingPlan = { crop: 1, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation' };
    const schedule = getPlanSowingSchedule(plan, anzuchtCrop);
    expect(schedule).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: 28,
      sowingDate: '2026-04-03',
    });
  });

  it('tolerates planting_date still being a Date object, as a DataGrid row mid-edit can hold', () => {
    const plan = {
      crop: 1,
      planting_date: new Date('2026-05-01T00:00:00Z'),
      cultivation_type: 'pre_cultivation',
    } as unknown as PlantingPlan;
    const schedule = getPlanSowingSchedule(plan, anzuchtCrop);
    expect(schedule).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: 28,
      sowingDate: '2026-04-03',
    });
  });

  it('equates sowing date and planting date for direct sowing', () => {
    const plan: PlantingPlan = { crop: 2, planting_date: '2026-05-01', cultivation_type: 'direct_sowing' };
    const schedule = getPlanSowingSchedule(plan, directCrop);
    expect(schedule).toEqual({
      isPreCultivation: false,
      isPurchasedTransplant: false,
      propagationDurationDays: null,
      sowingDate: '2026-05-01',
    });
  });

  it('cannot compute a sowing date for Anzucht without an effective propagation duration', () => {
    const plan: PlantingPlan = { crop: 3, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation' };
    const schedule = getPlanSowingSchedule(plan, anzuchtCropWithoutDuration);
    expect(schedule).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: null,
      sowingDate: null,
    });
  });

  it('resolves a Sorte\'s propagation duration from its Kultur via effective_values', () => {
    const sorte: Crop = {
      id: 4,
      name: 'San Marzano',
      parent_crop: 1,
      cultivation_types: ['pre_cultivation'],
      effective_values: { propagation_duration_days: 28, cultivation_types: ['pre_cultivation'] },
    };
    const plan: PlantingPlan = { crop: 4, planting_date: '2026-05-01', cultivation_type: 'pre_cultivation' };
    const schedule = getPlanSowingSchedule(plan, sorte);
    expect(schedule).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: 28,
      sowingDate: '2026-04-03',
    });
  });

  it('falls back to the plan row\'s denormalized crop fields when the crop itself is unavailable', () => {
    const plan: PlantingPlan = {
      crop: 1,
      planting_date: '2026-05-01',
      cultivation_type: 'pre_cultivation',
      crop_propagation_duration_days: 14,
    };
    const schedule = getPlanSowingSchedule(plan, undefined);
    expect(schedule).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: 14,
      sowingDate: '2026-04-17',
    });
  });
});

describe('bought-in plants (purchased_transplant)', () => {
  const plan: PlantingPlan = { crop: 1, planting_date: '2026-05-01', cultivation_type: 'purchased_transplant' };

  it('has no Anzucht and no sowing date, even for a crop with a propagation duration', () => {
    expect(getPlanSowingSchedule(plan, anzuchtCrop)).toEqual({
      isPreCultivation: false,
      isPurchasedTransplant: true,
      propagationDurationDays: null,
      sowingDate: null,
    });
  });

  it('reports itself as bought in without a planting date', () => {
    expect(getPlanPropagationInfo({ ...plan, planting_date: null }, anzuchtCrop)).toEqual({
      isPreCultivation: false,
      isPurchasedTransplant: true,
      propagationDurationDays: null,
    });
  });
});

describe('getPlanPropagationInfo', () => {
  it('works without a planting date, for Anzucht with a resolvable duration', () => {
    const plan = { crop: 1, cultivation_type: 'pre_cultivation' as const };
    expect(getPlanPropagationInfo(plan, anzuchtCrop)).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: 28,
    });
  });

  it('reports no propagation duration for Anzucht without one, independent of planting date', () => {
    const plan = { crop: 3, cultivation_type: 'pre_cultivation' as const };
    expect(getPlanPropagationInfo(plan, anzuchtCropWithoutDuration)).toEqual({
      isPreCultivation: true,
      isPurchasedTransplant: false,
      propagationDurationDays: null,
    });
  });

  it('reports direct sowing without a propagation duration', () => {
    const plan = { crop: 2, cultivation_type: 'direct_sowing' as const };
    expect(getPlanPropagationInfo(plan, directCrop)).toEqual({
      isPreCultivation: false,
      isPurchasedTransplant: false,
      propagationDurationDays: null,
    });
  });
});

describe('getPlantingDateFromSowingDate', () => {
  it('shifts the sowing date forward by the propagation duration for Anzucht', () => {
    const plan: PlantingPlan = { crop: 1, planting_date: null, cultivation_type: 'pre_cultivation' };
    expect(getPlantingDateFromSowingDate('2026-04-03', plan, anzuchtCrop)).toBe('2026-05-01');
  });

  it('is the identity for direct sowing', () => {
    const plan: PlantingPlan = { crop: 2, planting_date: null, cultivation_type: 'direct_sowing' };
    expect(getPlantingDateFromSowingDate('2026-05-01', plan, directCrop)).toBe('2026-05-01');
  });

  it('is the identity when the propagation duration cannot be resolved', () => {
    const plan: PlantingPlan = { crop: 3, planting_date: null, cultivation_type: 'pre_cultivation' };
    expect(getPlantingDateFromSowingDate('2026-05-01', plan, anzuchtCropWithoutDuration)).toBe('2026-05-01');
  });
});

describe('planning from the harvest start (#3212)', () => {
  // The backend saves the same cases in farm/tests/test_plan_harvest_dates.py.
  it.each(harvestFixture.cases.map((entry) => [entry.name, entry] as const))('derives the dates: %s', (_name, entry) => {
    const cultivationType = entry.cultivation_type as PlanCultivationType;
    const crop = {
      id: 1, name: 'Crop', ...entry.crop,
      [GROWTH_DURATION_FIELDS[cultivationType === 'direct_sowing' ? 'direct_sowing' : 'pre_cultivation']]:
        entry.crop.growth_duration_days,
      effective_growing_methods: entry.method ? [{ id: 7, name: 'Method', ...entry.method }] : [],
    } as unknown as Crop;
    const plan = { crop: 1, cultivation_type: cultivationType, growing_method: entry.method ? 7 : null };

    const planting = getPlantingDateFromHarvestStart(entry.harvest_date, plan, crop);
    expect(planting).toBe(entry.planting_date);
    expect(getHarvestDatesFromPlantingDate(planting!, plan, crop))
      .toEqual({ harvest_date: entry.harvest_date, harvest_end_date: entry.harvest_end_date });
    expect(getHarvestEndFromHarvestStart(entry.harvest_date, plan, crop)).toBe(entry.harvest_end_date);
    const schedule = getPlanSowingSchedule({ ...plan, planting_date: planting }, crop);
    const sowing = cultivationType === 'direct_sowing' ? planting : schedule?.sowingDate ?? null;
    expect(sowing).toBe(entry.sowing_date);
  });

  it('computes nothing without a growth duration or a valid date', () => {
    const plan = { crop: 1, cultivation_type: 'direct_sowing' as const };
    expect(getPlantingDateFromHarvestStart('2026-08-10', plan, directCrop)).toBeNull();
    expect(getPlantingDateFromHarvestStart('2026-08-10', plan, undefined)).toBeNull();
    expect(getPlantingDateFromHarvestStart('10.', plan, { ...directCrop, growth_duration_direct_sowing_days: 60 })).toBeNull();
    expect(getHarvestDatesFromPlantingDate('2026-08-10', plan, directCrop))
      .toEqual({ harvest_date: null, harvest_end_date: null });
    expect(getHarvestEndFromHarvestStart('2026-08-10', plan, directCrop)).toBeNull();
    expect(getHarvestEndFromHarvestStart('2026-08-10', plan, undefined)).toBeNull();
    expect(getHarvestEndFromHarvestStart('10.', plan, { ...directCrop, harvest_duration_days: 14 })).toBeNull();
    expect(getHarvestEndFromHarvestStart('2026-08-10', plan, { ...directCrop, harvest_duration_days: 14 }))
      .toBe('2026-08-24');
  });
});
