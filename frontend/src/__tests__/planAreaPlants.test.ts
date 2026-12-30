import { describe, expect, it } from 'vitest';
import fixture from '../../../tests/fixtures/plan_method_change.json';
import type { Crop, PlanCultivationType } from '../api/types';
import { planFormAreaAndPlants, planFormHarvestStart, planFormSavedPlanningType } from '../pages/planFormRules';
import { getHarvestDatesFromPlantingDate, getPlanSowingSchedule } from '../pages/planSowingDate';
import { createEmptyMobileCreateForm, type PlantingPlanRow } from '../pages/plantingPlansUtils';
import {
  derivePlanAreaSqm, enteredPlanArea, fittingPlanArea, getLinkedAreaOrPlants, planAreaInput, readPlanArea,
  type AreaPlantsField,
} from '../planting-plans/planAreaPlants';
import { planPlantDensity } from '../planting-plans/plantDensity';
import { testMeasurements } from './helpers/measurements';

const crop = {
  id: 1,
  cultivation_types: ['direct_sowing', 'pre_cultivation'],
  effective_growing_methods: fixture.crop.methods.map((method, index) => ({
    ...method, id: index + 1, name: method.key, timing_windows: [], inherited: false,
  })),
} as unknown as Crop;
const methodId = (key: string): number => fixture.crop.methods.findIndex((method) => method.key === key) + 1;

interface Start { method: string; area?: number; plants?: number }

/** The plan as the server serves it after saving the case's starting values. */
function savedPlan(from: Start): { area: number; plants: number; quantity: number | null } {
  const density = planPlantDensity(crop, methodId(from.method))!;
  return from.plants !== undefined
    ? { area: density.areaFor(from.plants), plants: from.plants, quantity: from.plants }
    : { area: from.area!, plants: density.plantsFor(from.area!), quantity: null };
}

// The backend saves the same cases in farm/tests/test_plan_method_change.py.
describe('a plan that gets another growing method (#3227)', () => {
  it.each(fixture.cases)('$name', ({ from, to, entered, planting_date: plantingDate, expected }) => {
    const saved = savedPlan(from);
    const plan = {
      planting_date: plantingDate,
      cultivation_type: to.cultivation_type as PlanCultivationType,
      growing_method: methodId(to.method),
    };

    const harvest = getHarvestDatesFromPlantingDate(plantingDate, plan, crop);
    const linked = getLinkedAreaOrPlants(
      { ...plan, area_m2: saved.area, plants_count: saved.plants, quantity: saved.quantity },
      crop, entered as AreaPlantsField, 'de-DE',
    );

    expect({
      sowing_date: getPlanSowingSchedule(plan, crop)?.sowingDate ?? null,
      ...harvest,
      area: saved.area, plants: saved.plants, ...{
        ...(linked.area_m2 !== undefined ? { area: linked.area_m2 } : {}),
        ...(linked.plants_count !== undefined ? { plants: linked.plants_count } : {}),
      },
    }).toEqual(expected);
  });

  const form = (values: Record<string, string>) => ({
    ...createEmptyMobileCreateForm(), crop: '1', growing_method: String(methodId('young_plants')), ...values,
  });

  it.each([
    ['the area that was entered', 'area_m2' as const, { area_m2: '5,00', plants_count: '200' }, { plants_count: '100' }],
    ['the count that was entered', 'plants_count' as const, { area_m2: '5,00', plants_count: '200' }, { area_m2: '10' }],
    ['the area of an untouched plan', null, { area_m2: '5,00', plants_count: '200' }, { plants_count: '100' }],
    ['a count typed into an empty form', null, { area_m2: '', plants_count: '30' }, { area_m2: '1,5' }],
    ['the largest free area, known on save only', null, { area_m2: 'max', plants_count: '200' }, { plants_count: '' }],
    ['an empty form', null, { area_m2: '', plants_count: '' }, {}],
  ])('lets the plan form keep %s', (_name, lastEdited, values, expected) => {
    expect(planFormAreaAndPlants(form(values), crop, undefined, lastEdited, testMeasurements())).toEqual(expected);
  });

  it('shows no area or count for a method without spacing', () => {
    const untimed = { growing_method: String(methodId('untimed')) };
    const values = { ...untimed, area_m2: '5', plants_count: '200' };

    expect(planFormAreaAndPlants(form(values), crop, undefined, null, testMeasurements())).toEqual({ plants_count: '' });
    expect(planFormAreaAndPlants(form(values), crop, undefined, 'plants_count', testMeasurements())).toEqual({ area_m2: '' });
  });

  it('keeps a saved harvest in the form only for the crop and method it was calculated for', () => {
    const plan = { crop: 1, growing_method: methodId('untimed'), planting_date: '2026-04-01', harvest_date: '2026-08-29' };
    const saved = { growing_method: String(methodId('untimed')) };

    expect(planFormHarvestStart(form(saved), crop, plan, 'de')?.value).toBe('29.08.2026');
    expect(planFormHarvestStart(form(saved), crop, { ...plan, growing_method: methodId('seed_onion') }, 'de')?.value).toBe('');
  });

  it('returns the saved planning type in the form with the saved crop only (#3227)', () => {
    const plan = { crop: 1, planning_type: 'perennial' as const, planting_date: '2026-04-01' };

    expect(planFormSavedPlanningType(form({}), plan)).toEqual({ planning_type: 'perennial' });
    expect(planFormSavedPlanningType(form({ crop: '2' }), plan)).toEqual({});
    // A type picked in the form stays.
    expect(planFormSavedPlanningType(form({ planning_type: 'single_cycle' }), plan)).toEqual({});
    expect(planFormSavedPlanningType(form({}), undefined)).toEqual({});
  });

  it('does not fail on the NaN an empty count cell of a new row holds', () => {
    const density = planPlantDensity(crop, methodId('seed_onion'))!;
    const draft = { id: -1, crop: 1, plants_count: Number.NaN } as PlantingPlanRow;

    expect(derivePlanAreaSqm(draft, density)).toBeNaN();
    expect(density.plantsFor(Number.NaN)).toBeNaN();
    expect(density.areaFor(Number.POSITIVE_INFINITY)).toBeNaN();
  });
});

describe('entered plan areas (#3231)', () => {
  const us = testMeasurements('us_customary', 'en-US');

  it('sends 0.01 m² as before and exact areas with all their decimals', () => {
    expect(planAreaInput(2.5, false)).toEqual({ area_input_value: 2.5, area_input_unit: 'M2' });
    expect(planAreaInput(2.5, true)).toEqual({ area_input_value: 2.5, area_input_unit: 'M2' });
    // The server explains a metric entry with too many decimals.
    expect(planAreaInput(10.123, false)).toEqual({ area_input_value: 10.123, area_input_unit: 'M2' });
    expect(planAreaInput(23.22576, true)).toEqual({ area_usage_sqm: 23.22576 });
  });

  it('reads an unchanged text as the area it stands for', () => {
    expect(readPlanArea('107.64', [10], us)).toBe(10);
    expect(readPlanArea('250', [10], us)).toBe(23.22576);
    expect(readPlanArea('max', [10], us)).toBeNull();
    const metric = testMeasurements();
    expect(readPlanArea('23,23', [23.22576], metric)).toBe(23.22576);
    expect(readPlanArea('23,23', [], metric)).toBe(23.23);
  });

  it('never offers more than the free area and rounds in a metric project only', () => {
    expect(fittingPlanArea(3.336, 'metric')).toBe(3.33);
    expect(fittingPlanArea(10.12, 'metric')).toBe(10.12);
    expect(fittingPlanArea(23.22576, 'metric')).toBe(23.22576);
    expect(fittingPlanArea(3.336, 'us_customary')).toBe(3.336);
    expect(enteredPlanArea(3.336, 'metric')).toBe(3.34);
    expect(enteredPlanArea(3.336, 'us_customary')).toBe(3.336);
  });

  it('calculates the count of 250 ft² with 10 x 4 in as in a metric project', () => {
    const inchCrop = { id: 2, plants_per_m2: 38.75, row_spacing_cm: 25.4, distance_within_row_cm: 10.16 } as unknown as Crop;
    const density = planPlantDensity(inchCrop, null)!;
    expect(density.plantsFor(23.22576)).toBe(900);
    expect(density.areaFor(900)).toBe(23.22576);
    const values = { ...createEmptyMobileCreateForm(), crop: '2', area_m2: '250' };
    expect(planFormAreaAndPlants(values, inchCrop, undefined, 'area_m2', us)).toEqual({ plants_count: '900' });
    expect(planFormAreaAndPlants({ ...values, plants_count: '900' }, inchCrop, undefined, 'plants_count', us))
      .toEqual({ area_m2: '250' });
  });
});
